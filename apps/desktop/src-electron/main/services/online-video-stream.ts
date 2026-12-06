import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { WebContents } from "electron";
import Express, { type Request, type Response } from "express";
import log from "electron-log";
import type { VideoStream } from "@tau/plugins";
import { resolveCorsOrigin, resolveDevServerOrigin } from "../modules/server-access";
import { rewriteHlsPlaylist } from "./online-video-hls";
import {
  requestVideoStream,
  videoStreamUrl,
  VideoStreamRequestError,
  type VideoStreamFetch,
  type VideoStreamResponse,
} from "./online-video-stream-request";

const DEFAULT_STREAM_PORT = 24678;
const MAIN_OWNER = -1;
const MAX_RESOURCES_PER_SESSION = 50_000;
const MAX_PLAYLIST_BYTES = 10 * 1024 * 1024;
const PROACTIVE_REFRESH_MARGIN_MS = 15_000;
const REFRESH_COOLDOWN_MS = 10_000;

const STRIPPED_UPSTREAM_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);

const HLS_MIME_RE = /(?:application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)/i;

export interface RefreshedStream {
  stream: VideoStream;
  mimeType?: string;
  expiresAt?: number;
}

export type StreamRefreshFn = (signal: AbortSignal) => Promise<RefreshedStream | null>;

export interface OpenVideoStreamOptions {
  owner?: WebContents | null;
  providerId?: string;
  kind: "stream" | "hls";
  stream: VideoStream;
  mimeType?: string;
  expiresAt?: number;
  refresh?: StreamRefreshFn;
}

export interface OpenedVideoStream {
  sessionId: string;
  mode: "stream" | "hls";
  url: string;
}

interface ResourceEntry {
  id: string;
  url: string;
  playlist: boolean;
  parent?: ResourceEntry;
  depth: number;
  version: number;
  loadedVersion: number;
}

interface StreamSession {
  token: string;
  ownerId: number;
  providerId?: string;
  kind: "stream" | "hls";
  stream: VideoStream;
  mimeType?: string;
  expiresAt?: number;
  refresh?: StreamRefreshFn;
  refreshInFlight?: Promise<boolean>;
  lastRefreshedAt: number;
  version: number;
  resources: Map<string, ResourceEntry>;
  resourceKeys: Map<string, string>;
  root: ResourceEntry;
  playlistLoads: Map<string, Promise<void>>;
  nextResourceId: number;
  inFlight: Set<AbortController>;
  closed: boolean;
}

export function isHttpVideoUrl(value: string): boolean {
  try {
    videoStreamUrl(value);
    return true;
  } catch {
    return false;
  }
}

function buildUpstreamHeaders(stream: VideoStream, req: Request, url: URL): Record<string, string> {
  const headers: Record<string, string> = {};
  if (stream.headers && url.origin === new URL(stream.url).origin) {
    for (const [key, value] of Object.entries(stream.headers)) {
      if (!STRIPPED_UPSTREAM_HEADERS.has(key.toLowerCase())) headers[key.toLowerCase()] = value;
    }
  }
  const range = req.headers.range;
  if (typeof range === "string" && range) headers.range = range;
  const ifRange = req.headers["if-range"];
  if (typeof ifRange === "string" && ifRange) headers["if-range"] = ifRange;
  headers["accept-encoding"] = "identity";
  return headers;
}

function applyStreamCorsHeaders(req: Request, res: Response, devServerOrigin: string | null) {
  const origin = req.headers.origin;
  if (!origin) return;
  res.setHeader("Vary", "Origin");
  // 打包版 file:// 下 <video crossOrigin="anonymous"> 与 hls.js XHR 会发 Origin: null 或 file://
  const allowOrigin =
    origin === "null" || origin === "file://" ? origin : resolveCorsOrigin(origin, devServerOrigin);
  if (!allowOrigin) return;
  res.setHeader("Access-Control-Allow-Origin", allowOrigin);
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, If-Range");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
}

async function readBoundedText(response: VideoStreamResponse, limit: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("HLS 清单超过大小上限");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error("HLS 清单超过大小上限");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const merged = Buffer.concat(
    chunks.map(chunk => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
  );
  return merged.toString("utf-8");
}

export class OnlineVideoStreamService {
  private readonly sessions = new Map<string, StreamSession>();
  private readonly watched = new WeakSet<WebContents>();
  private readonly fetchImpl: VideoStreamFetch;
  private readonly port: number;
  private readonly now: () => number;

  constructor(options: { fetchImpl?: VideoStreamFetch; port?: number; now?: () => number } = {}) {
    this.fetchImpl = options.fetchImpl ?? requestVideoStream;
    this.port = options.port ?? DEFAULT_STREAM_PORT;
    this.now = options.now ?? (() => Date.now());
  }

  openStream(options: OpenVideoStreamOptions): OpenedVideoStream {
    if (!isHttpVideoUrl(options.stream.url)) {
      throw new VideoStreamRequestError("destination");
    }
    const token = randomBytes(24).toString("base64url");
    const owner = options.owner ?? null;
    const ownerId = owner ? owner.id : MAIN_OWNER;
    if (owner) this.watchOwner(owner);

    const session: StreamSession = {
      token,
      ownerId,
      providerId: options.providerId,
      kind: options.kind,
      stream: {
        url: options.stream.url,
        ...(options.stream.headers ? { headers: { ...options.stream.headers } } : {}),
      },
      mimeType: options.mimeType,
      expiresAt: options.expiresAt,
      refresh: options.refresh,
      lastRefreshedAt: 0,
      version: 0,
      resources: new Map(),
      resourceKeys: new Map(),
      root: {
        id: "root",
        url: options.stream.url,
        playlist: options.kind === "hls",
        depth: 0,
        version: 0,
        loadedVersion: -1,
      },
      playlistLoads: new Map(),
      nextResourceId: 0,
      inFlight: new Set(),
      closed: false,
    };
    this.sessions.set(token, session);

    const suffix = options.kind === "hls" ? "master.m3u8" : "media";
    return {
      sessionId: token,
      mode: options.kind,
      url: `http://127.0.0.1:${this.port}/video-stream/${token}/${suffix}`,
    };
  }

  close(sessionId: string, ownerId?: number): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (ownerId !== undefined && session.ownerId !== ownerId) return false;
    this.destroySession(session);
    return true;
  }

  closeOwner(ownerId: number): void {
    for (const session of this.sessions.values()) {
      if (session.ownerId === ownerId) this.destroySession(session);
    }
  }

  closeProvider(providerId: string): void {
    for (const session of this.sessions.values()) {
      if (session.providerId === providerId) this.destroySession(session);
    }
  }

  closeAll(): void {
    for (const session of [...this.sessions.values()]) this.destroySession(session);
  }

  get size(): number {
    return this.sessions.size;
  }

  private destroySession(session: StreamSession): void {
    session.closed = true;
    this.sessions.delete(session.token);
    for (const controller of session.inFlight) controller.abort();
    session.inFlight.clear();
    session.resources.clear();
    session.resourceKeys.clear();
    session.playlistLoads.clear();
  }

  private watchOwner(contents: WebContents): void {
    if (this.watched.has(contents)) return;
    this.watched.add(contents);
    const id = contents.id;
    const cleanup = () => this.closeOwner(id);
    contents.once("destroyed", cleanup);
    contents.on("did-navigate", cleanup);
    contents.on("render-process-gone", cleanup);
  }

  private registerResource(
    session: StreamSession,
    parent: ResourceEntry,
    resolvedUrl: string,
    playlist: boolean,
    key: string,
    aliases: Map<string, string>
  ): string {
    const url = videoStreamUrl(resolvedUrl);
    if (session.closed || parent.depth >= 16) throw new VideoStreamRequestError("playlist");
    const resourceKey = `${parent.id}\0${key}`;
    const previousId = session.resourceKeys.get(resourceKey);
    if (!previousId && session.resourceKeys.size >= MAX_RESOURCES_PER_SESSION)
      throw new VideoStreamRequestError("playlist");
    let id = aliases.get(url.href) ?? previousId;
    if (!id) {
      if (session.resources.size >= MAX_RESOURCES_PER_SESSION)
        throw new VideoStreamRequestError("playlist");
      id = String(++session.nextResourceId);
      session.resources.set(id, {
        id,
        url: url.href,
        playlist,
        parent,
        depth: parent.depth + 1,
        version: session.version,
        loadedVersion: -1,
      });
    } else {
      const entry = session.resources.get(id);
      if (!entry) throw new VideoStreamRequestError("playlist");
      entry.url = url.href;
      entry.playlist = playlist;
      entry.version = session.version;
    }
    if (previousId && previousId !== id) {
      const previous = session.resources.get(previousId);
      if (previous) {
        previous.url = url.href;
        previous.version = session.version;
      }
    }
    aliases.set(url.href, id);
    session.resourceKeys.set(resourceKey, id);
    const extension = playlist
      ? ".m3u8"
      : (/\.(ts|m4s|mp4|aac|mp3|vtt|key)$/i.exec(url.pathname)?.[0] ?? "");
    return `/video-stream/${session.token}/res/${id}${extension}`;
  }

  private rewritePlaylist(
    session: StreamSession,
    entry: ResourceEntry,
    text: string,
    baseUrl: string,
    version: number
  ): string {
    if (session.closed || version !== session.version)
      throw new VideoStreamRequestError("playlist");
    const aliases = new Map<string, string>();
    const rewritten = rewriteHlsPlaylist(text, baseUrl, (url, playlist, key) =>
      this.registerResource(session, entry, url, playlist, key, aliases)
    );
    entry.loadedVersion = version;
    return rewritten;
  }

  private async resourceUrl(
    session: StreamSession,
    entry: ResourceEntry,
    req: Request
  ): Promise<string> {
    if (!entry.parent) return session.stream.url;
    if (entry.version !== session.version) {
      await this.loadCurrentPlaylist(session, entry.parent, req);
      if (entry.version !== session.version) throw new VideoStreamRequestError("playlist");
    }
    return entry.url;
  }

  private async loadCurrentPlaylist(
    session: StreamSession,
    entry: ResourceEntry,
    req: Request
  ): Promise<void> {
    if (entry.loadedVersion === session.version) return;
    const key = `${session.version}\0${entry.id}`;
    const pending = session.playlistLoads.get(key);
    if (pending) return pending;
    const controller = new AbortController();
    session.inFlight.add(controller);
    const task = (async () => {
      const { response, version } = await this.fetchWithSilentRefresh(
        session,
        entry,
        req,
        controller,
        true
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new VideoStreamRequestError("playlist");
      }
      const text = await readBoundedText(response, MAX_PLAYLIST_BYTES);
      controller.signal.throwIfAborted();
      this.rewritePlaylist(session, entry, text, response.url || entry.url, version);
    })().finally(() => {
      session.inFlight.delete(controller);
      session.playlistLoads.delete(key);
    });
    session.playlistLoads.set(key, task);
    return task;
  }

  private async fetchUpstream(
    session: StreamSession,
    value: string,
    req: Request,
    controller: AbortController,
    playlist = false
  ): Promise<VideoStreamResponse> {
    let url = videoStreamUrl(value);
    for (let redirects = 0; redirects <= 5; redirects++) {
      controller.signal.throwIfAborted();
      const headers = buildUpstreamHeaders(session.stream, req, url);
      if (playlist) {
        delete headers.range;
        delete headers["if-range"];
      }
      const response = await this.fetchImpl(url.href, {
        method: playlist ? "GET" : req.method === "HEAD" ? "HEAD" : "GET",
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        return {
          status: response.status,
          ok: response.ok,
          headers: response.headers,
          body: response.body,
          url: url.href,
        };
      }
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location) throw new VideoStreamRequestError("redirect");
      const next = videoStreamUrl(location, url.href);
      if (url.protocol === "https:" && next.protocol !== "https:")
        throw new VideoStreamRequestError("destination");
      url = next;
    }
    throw new VideoStreamRequestError("redirect");
  }

  /** 上游地址到期或鉴权失败时在后台静默刷新一次播放源，失败不抛异常交由原错误响应回落。 */
  private async triggerRefresh(session: StreamSession): Promise<boolean> {
    if (!session.refresh || session.closed) return false;
    if (session.refreshInFlight) return session.refreshInFlight;
    if (session.lastRefreshedAt && this.now() - session.lastRefreshedAt < REFRESH_COOLDOWN_MS) {
      return false;
    }

    const controller = new AbortController();
    session.inFlight.add(controller);
    const task = (async () => {
      try {
        const next = await session.refresh?.(controller.signal);
        if (!next || session.closed || !isHttpVideoUrl(next.stream.url)) return false;
        session.stream = {
          url: next.stream.url,
          ...(next.stream.headers ? { headers: { ...next.stream.headers } } : {}),
        };
        if (next.mimeType !== undefined) session.mimeType = next.mimeType;
        session.expiresAt = next.expiresAt;
        session.lastRefreshedAt = this.now();
        session.version += 1;
        session.root.url = next.stream.url;
        session.root.version = session.version;
        return true;
      } catch (error) {
        if (!controller.signal.aborted) {
          log.warn("[online-video-stream] 刷新播放源失败", {
            providerId: session.providerId,
            error: error instanceof VideoStreamRequestError ? error.code : "upstream",
          });
        }
        return false;
      } finally {
        session.inFlight.delete(controller);
        session.refreshInFlight = undefined;
      }
    })();
    session.refreshInFlight = task;
    return task;
  }

  private async fetchWithSilentRefresh(
    session: StreamSession,
    entry: ResourceEntry,
    req: Request,
    controller: AbortController,
    playlist = false
  ): Promise<{ response: VideoStreamResponse; version: number }> {
    if (
      session.refresh &&
      session.expiresAt !== undefined &&
      this.now() >= session.expiresAt - PROACTIVE_REFRESH_MARGIN_MS
    ) {
      await this.triggerRefresh(session);
      controller.signal.throwIfAborted();
    }

    const send = async () => {
      const url = await this.resourceUrl(session, entry, req);
      controller.signal.throwIfAborted();
      const version = session.version;
      return {
        response: await this.fetchUpstream(session, url, req, controller, playlist),
        version,
      };
    };
    let result = await send();
    const status = result.response.status;
    if (
      ((status === 401 || status === 403) && session.refresh) ||
      result.version !== session.version
    ) {
      await result.response.body?.cancel().catch(() => undefined);
      const refreshed = result.version !== session.version || (await this.triggerRefresh(session));
      controller.signal.throwIfAborted();
      if (refreshed) result = await send();
      else return { response: new Response(null, { status }), version: session.version };
    }
    return result;
  }

  createRouter(
    devServerOrigin = resolveDevServerOrigin(process.env.VITE_DEV_SERVER_URL)
  ): Express.Router {
    const router = Express.Router();

    router.use((req: Request, res: Response, next) => {
      applyStreamCorsHeaders(req, res, devServerOrigin);
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.status(405).end();
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      next();
    });

    router.all("/:token/media", (req: Request, res: Response) => {
      const session = this.sessions.get(req.params.token);
      if (!session || session.closed || session.kind !== "stream") {
        res.status(404).end("Stream not found");
        return;
      }
      void this.proxyBinary(session, session.root, req, res);
    });

    router.all("/:token/master.m3u8", (req: Request, res: Response) => {
      const session = this.sessions.get(req.params.token);
      if (!session || session.closed || session.kind !== "hls") {
        res.status(404).end("Stream not found");
        return;
      }
      void this.proxyPlaylist(session, session.root, req, res);
    });

    router.all("/:token/res/:resourceFile", (req: Request, res: Response) => {
      const session = this.sessions.get(req.params.token);
      if (!session || session.closed || session.kind !== "hls") {
        res.status(404).end("Stream not found");
        return;
      }
      const rawId = /^(\d+)(?:\.[a-z0-9]+)?$/i.exec(req.params.resourceFile)?.[1];
      const entry = rawId ? session.resources.get(rawId) : undefined;
      if (!entry) {
        res.status(404).end("Resource not found");
        return;
      }
      if (entry.playlist) {
        void this.proxyPlaylist(session, entry, req, res);
      } else {
        void this.proxyBinary(session, entry, req, res);
      }
    });

    return router;
  }

  private bindController(session: StreamSession, res: Response): AbortController {
    const controller = new AbortController();
    session.inFlight.add(controller);
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    return controller;
  }

  private async proxyPlaylist(
    session: StreamSession,
    entry: ResourceEntry,
    req: Request,
    res: Response
  ): Promise<void> {
    const controller = this.bindController(session, res);
    try {
      const { response: upstream, version } = await this.fetchWithSilentRefresh(
        session,
        entry,
        req,
        controller
      );
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => undefined);
        if (!res.headersSent) res.status(upstream.status).end();
        return;
      }
      if (req.method === "HEAD") {
        await upstream.body?.cancel().catch(() => undefined);
        res.status(200);
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.end();
        return;
      }
      const text = await readBoundedText(upstream, MAX_PLAYLIST_BYTES);
      const rewritten = this.rewritePlaylist(session, entry, text, upstream.url, version);
      const payload = Buffer.from(rewritten, "utf-8");
      if (res.writableEnded || controller.signal.aborted) {
        if (!res.writableEnded && !res.destroyed) {
          if (!res.headersSent) res.status(session.closed ? 410 : 499).end();
          else res.destroy();
        }
        return;
      }
      res.status(200);
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
      res.setHeader("Content-Length", String(payload.byteLength));
      res.end(payload);
    } catch (error) {
      if (!controller.signal.aborted) {
        log.warn("[online-video-stream] 拉取 HLS 清单失败", {
          providerId: session.providerId,
          error: error instanceof VideoStreamRequestError ? error.code : "upstream",
        });
      }
      if (!res.writableEnded && !res.destroyed) {
        if (!res.headersSent) res.status(session.closed ? 410 : 502).end();
        else res.destroy();
      }
    } finally {
      session.inFlight.delete(controller);
    }
  }

  private async proxyBinary(
    session: StreamSession,
    entry: ResourceEntry,
    req: Request,
    res: Response
  ): Promise<void> {
    const controller = this.bindController(session, res);
    try {
      const { response: upstream, version } = await this.fetchWithSilentRefresh(
        session,
        entry,
        req,
        controller
      );
      const contentType = upstream.headers.get("content-type");
      if (
        upstream.ok &&
        session.kind === "hls" &&
        contentType &&
        HLS_MIME_RE.test(contentType) &&
        req.method === "GET"
      ) {
        const text = await readBoundedText(upstream, MAX_PLAYLIST_BYTES);
        const rewritten = this.rewritePlaylist(session, entry, text, upstream.url, version);
        const payload = Buffer.from(rewritten, "utf-8");
        if (res.writableEnded || controller.signal.aborted) return;
        res.status(200);
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.setHeader("Content-Length", String(payload.byteLength));
        res.end(payload);
        return;
      }

      if (res.writableEnded || controller.signal.aborted) {
        await upstream.body?.cancel().catch(() => undefined);
        if (!res.writableEnded && !res.destroyed) {
          if (!res.headersSent) res.status(session.closed ? 410 : 499).end();
          else res.destroy();
        }
        return;
      }

      res.status(upstream.status);
      const resolvedType = contentType || session.mimeType;
      if (resolvedType) res.setHeader("Content-Type", resolvedType);
      const contentEncoding = upstream.headers.get("content-encoding");
      if (contentEncoding) res.setHeader("Content-Encoding", contentEncoding);
      const contentLength = upstream.headers.get("content-length");
      if (contentLength) res.setHeader("Content-Length", contentLength);
      const contentRange = upstream.headers.get("content-range");
      if (contentRange) res.setHeader("Content-Range", contentRange);
      const acceptRanges = upstream.headers.get("accept-ranges");
      if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
      else if (contentRange) res.setHeader("Accept-Ranges", "bytes");
      const etag = upstream.headers.get("etag");
      if (etag) res.setHeader("ETag", etag);
      const lastModified = upstream.headers.get("last-modified");
      if (lastModified) res.setHeader("Last-Modified", lastModified);

      if (req.method === "HEAD" || !upstream.body) {
        await upstream.body?.cancel().catch(() => undefined);
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(
        upstream.body as import("node:stream/web").ReadableStream
      );
      await pipeline(nodeStream, res, { signal: controller.signal });
    } catch (error) {
      if (!controller.signal.aborted) {
        log.warn("[online-video-stream] 代理媒体流失败", {
          providerId: session.providerId,
          error: error instanceof VideoStreamRequestError ? error.code : "upstream",
        });
      }
      if (!res.writableEnded && !res.destroyed) {
        if (!res.headersSent) res.status(session.closed ? 410 : 502).end();
        else res.destroy();
      }
    } finally {
      session.inFlight.delete(controller);
    }
  }
}

export const onlineVideoStreamService = new OnlineVideoStreamService();
