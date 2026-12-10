/**
 * 后台的消息枢纽：内容脚本端口 ↔ Tau 连接。
 * - 端口按标签页登记当前页 URL，Tau 反向请求页面工具时按 URL 找到对应标签页；
 * - 对话事件按 runId 只回给发起那一轮的标签页，连接状态与外观变化广播给所有标签页。
 */
import {
  COMPANION_MAX_FRAME_BYTES,
  COMPANION_METHODS,
  type PdfImportParams,
  type PdfImportResult,
  type AnnotationToCardParams,
  type CompanionRunStartResult,
} from "@tau/shared/browser-companion";
import type { AiRunEventNotification, AiRunStateResult } from "@tau/shared/chat-core";
import {
  pageKeyOf,
  type BackgroundToContent,
  type ContentToBackground,
  type ConnectionStatus,
  type FetchedImageResult,
  type OpenPageOption,
} from "../shared/messages";
import { NoteQueue } from "./note-queue";
import { downloadPdfBase64 } from "./pdf";
import { pdfHandoffKey, type PdfHandoffState } from "../shared/pdf-handoff-state";
import { storageGet } from "../shared/chrome-storage";
import type { PendingExcerpt } from "../shared/note-storage";
import type { Descendant } from "slate";
import type { AnnotationStore } from "./annotation-store";
import type { CompanionConnection } from "./connection";

/** 内容脚本可透传给 Tau 的方法；其余（握手、配对）只由后台自己发 */
const RPC_PASSTHROUGH = new Set<string>([
  COMPANION_METHODS.runStart,
  COMPANION_METHODS.runAbort,
  COMPANION_METHODS.runState,
  COMPANION_METHODS.runApprove,
  COMPANION_METHODS.runAnswer,
  COMPANION_METHODS.chatHistory,
  COMPANION_METHODS.chatSessions,
  COMPANION_METHODS.chatSession,
  COMPANION_METHODS.chatDelete,
  COMPANION_METHODS.chatOpen,
  COMPANION_METHODS.modelsList,
  COMPANION_METHODS.annotationsToCard,
  COMPANION_METHODS.flashcardsDecks,
  COMPANION_METHODS.flashcardsCreate,
  COMPANION_METHODS.noteSave,
  COMPANION_METHODS.noteOpen,
  COMPANION_METHODS.noteContext,
  COMPANION_METHODS.clipTargets,
  COMPANION_METHODS.clipUploadImage,
  COMPANION_METHODS.clipStart,
  COMPANION_METHODS.clipOpen,
  COMPANION_METHODS.pdfInspect,
  COMPANION_METHODS.pdfImport,
  COMPANION_METHODS.pdfOpen,
  COMPANION_METHODS.videoInspect,
  COMPANION_METHODS.videoImport,
  COMPANION_METHODS.videoOpen,
  COMPANION_METHODS.pluginsOpen,
  COMPANION_METHODS.notebookList,
  COMPANION_METHODS.notebookBatchImport,
]);

export type ExtensionPage = "note" | "library" | "handoff";

/** 扩展自己的页面可经 runtime.sendMessage 调用的方法：Tau 方法透传，annotations.load 走本机缓存 */
const EXTENSION_PAGE_METHODS: Readonly<Record<ExtensionPage, ReadonlySet<string>>> = {
  note: new Set([
    "note.commitPending",
    "note.clearSavedDraft",
    COMPANION_METHODS.noteSave,
    COMPANION_METHODS.noteOpen,
    COMPANION_METHODS.noteContext,
  ]),
  library: new Set([
    COMPANION_METHODS.libraryPages,
    COMPANION_METHODS.librarySites,
    COMPANION_METHODS.libraryFeed,
    COMPANION_METHODS.libraryRename,
    COMPANION_METHODS.libraryNotes,
    COMPANION_METHODS.noteContext,
    COMPANION_METHODS.annotationsToCard,
    COMPANION_METHODS.noteOpen,
    COMPANION_METHODS.clipOpen,
    COMPANION_METHODS.notebookList,
    COMPANION_METHODS.notebookBatchImport,
    "note.append",
    "annotations.load",
  ]),
  handoff: new Set([
    COMPANION_METHODS.pdfInspect,
    COMPANION_METHODS.pdfImport,
    COMPANION_METHODS.pdfOpen,
    "pdf.importState",
    "connect",
    "connect.after-launch",
    "library.open",
  ]),
};

const EXTENSION_PAGE_PATHS: Record<string, ExtensionPage> = {
  "/note.html": "note",
  "/library.html": "library",
  "/handoff.html": "handoff",
};

/** 认出发消息的是本扩展的哪个页面；内容脚本的 sender.url 是网页地址，扩展页面才是扩展协议 */
export const extensionPageOf = (
  sender: { id?: string; url?: string },
  extensionId: string
): ExtensionPage | null => {
  if (sender.id !== extensionId || !sender.url) return null;
  try {
    const url = new URL(sender.url);
    if (url.protocol !== "chrome-extension:" && url.protocol !== "moz-extension:") return null;
    return EXTENSION_PAGE_PATHS[url.pathname] ?? null;
  } catch {
    return null;
  }
};

/** 伴读库标签页：开着就切过去，没有就新开 */
export interface LibraryOpener {
  open(page?: string): Promise<void>;
}

const PAGE_TOOL_TIMEOUT_MS = 90_000;
const PAGE_EXCERPT_TIMEOUT_MS = 12_000;
const IMAGE_FETCH_TIMEOUT_MS = 120_000;
const ALLOWED_IMAGE_MIME = /^image\/(?:png|jpeg|jpg|webp|gif)$/i;
/** 对话可能很长（模型思考 + 工具），start 只等受理，不等回答 */
const RPC_TIMEOUT_MS = 60_000;
/** 剪藏上传与快速提取在长文时耗时略久 */
const CLIP_RPC_TIMEOUT_MS = 95_000;

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(""));
}

async function fetchImageDataUrl(rawUrl: string): Promise<FetchedImageResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("图片地址无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("只支持 http(s) 图片地址");
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, IMAGE_FETCH_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(parsed.href, {
      credentials: "include",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`拉取图片失败（HTTP ${response.status}）`);
    const rawMime = (response.headers.get("content-type") ?? "")
      .split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    if (!mimeType || !ALLOWED_IMAGE_MIME.test(mimeType)) {
      throw new Error("暂不支持该图片格式");
    }
    const prefix = `data:${mimeType};base64,`;
    const maxBytes = Math.floor((COMPANION_MAX_FRAME_BYTES - prefix.length) / 4) * 3;
    const tooLarge = () => new Error("图片数据超出伴读的传输容量，请缩小图片后重试");
    if (Number(response.headers.get("content-length")) > maxBytes) throw tooLarge();
    if (!response.body) throw new Error("图片内容为空");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw tooLarge();
      chunks.push(value);
    }
    if (!length) throw new Error("图片内容为空");
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { dataUrl: `${prefix}${bytesToBase64(bytes)}`, mimeType, bytes: length };
  } catch (error) {
    controller.abort();
    if (timedOut) throw new Error("拉取图片超时，请重试");
    throw error;
  } finally {
    clearTimeout(timer);
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
  }
}

export interface PortLike {
  postMessage(message: BackgroundToContent): void;
  onMessage: {
    addListener(listener: (message: ContentToBackground) => void): void;
  };
  onDisconnect: { addListener(listener: () => void): void };
}

interface PortState {
  tabId: number | undefined;
  url: string;
  title: string;
  lastActive: number;
}

export class CompanionHub {
  private readonly ports = new Map<PortLike, PortState>();
  private readonly runs = new Map<string, PortLike>();
  private readonly pageTools = new Map<
    string,
    {
      resolve: (content: string) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly noteQueue = new NoteQueue();
  private readonly pdfImports = new Map<string, Promise<PdfImportResult>>();
  private readonly pdfStateOwners = new Map<string, string>();
  private toolSeq = 0;
  private connection!: CompanionConnection;
  private annotations!: AnnotationStore;
  private library!: LibraryOpener;
  private beforeReady: Promise<unknown> = Promise.resolve();

  bind(
    connection: CompanionConnection,
    annotations: AnnotationStore,
    library: LibraryOpener,
    beforeReady?: Promise<unknown>
  ): void {
    this.connection = connection;
    this.annotations = annotations;
    this.library = library;
    if (beforeReady) this.beforeReady = beforeReady.catch(() => undefined);
  }

  attach(port: PortLike, tabId: number | undefined): void {
    this.ports.set(port, { tabId, url: "", title: "", lastActive: Date.now() });
    port.onDisconnect.addListener(() => {
      this.ports.delete(port);
      this.releaseRuns(port);
    });
    port.onMessage.addListener(message => void this.onMessage(port, message));
    port.postMessage({ kind: "status", status: this.connection.current });
  }

  private releaseRuns(port: PortLike): void {
    for (const [runId, owner] of this.runs) if (owner === port) this.runs.delete(runId);
  }

  /** 扩展页面的请求：笔记页保存 / 打开卡片，伴读库读页面与标注、改名 */
  async handleExtensionPage(
    page: ExtensionPage,
    method: string,
    params: unknown
  ): Promise<unknown> {
    if (!EXTENSION_PAGE_METHODS[page].has(method)) throw new Error(`不支持的方法：${method}`);
    await this.beforeReady;
    if (method === "note.append") return this.appendNote(params);
    if (method === "note.clearSavedDraft") {
      const { url, expected } = params as { url: string; expected: Descendant[] };
      return this.noteQueue.clearSavedDraft(url, expected);
    }
    if (method === "note.commitPending") {
      const { url, expected, draft, title } = params as {
        url: string;
        title: string;
        expected: PendingExcerpt[];
        draft: Descendant[];
      };
      return this.noteQueue.commit(url, expected, draft, title);
    }
    if (method === "annotations.load")
      return this.annotations.load((params as { url: string }).url);
    if (method === "pdf.importState") return this.pdfImportState(params);
    if (method === COMPANION_METHODS.pdfImport) return this.importPdf(params);
    if (method === "connect") return this.connection.connect();
    if (method === "connect.after-launch") return this.connection.connectAfterLaunch();
    if (method === "library.open")
      return this.library.open((params as { page?: string } | undefined)?.page);
    if (method === COMPANION_METHODS.annotationsToCard) return this.toCard(params);
    const timeout =
      method === COMPANION_METHODS.pdfImport || method === COMPANION_METHODS.videoImport
        ? CLIP_RPC_TIMEOUT_MS
        : RPC_TIMEOUT_MS;
    return this.connection.request(method, params, timeout);
  }

  private async pdfImportState(raw: unknown): Promise<PdfHandoffState | null> {
    const url = (raw as { url: string }).url;
    const key = pdfHandoffKey(url);
    const stored = await storageGet<PdfHandoffState>(key);
    if (
      stored?.state === "running" &&
      !this.pdfImports.has(`${stored.connectionId}:${pageKeyOf(url)}`)
    ) {
      const failed: PdfHandoffState = { state: "failed", error: "扩展后台已重启，请重新操作" };
      await chrome.storage.local.set({ [key]: failed });
      return failed;
    }
    return stored ?? null;
  }

  private importPdf(raw: unknown): Promise<PdfImportResult> {
    const params = raw as PdfImportParams;
    const identity = `${params.connectionId}:${pageKeyOf(params.url)}`;
    const existing = this.pdfImports.get(identity);
    if (existing) return existing;
    const key = pdfHandoffKey(params.url);
    this.pdfStateOwners.set(key, identity);
    const writeState = async (state: PdfHandoffState) => {
      if (this.pdfStateOwners.get(key) !== identity) return;
      await chrome.storage.local
        .set({ [key]: state })
        .catch(error => console.warn("[browser-companion] 保存 PDF 交接状态失败", error));
    };
    const pending = (async () => {
      try {
        await writeState({ state: "running", connectionId: params.connectionId });
        const dataBase64 =
          params.mode === "upload" ? await downloadPdfBase64(params.url) : undefined;
        const result = await this.connection.request<PdfImportResult>(
          COMPANION_METHODS.pdfImport,
          { ...params, dataBase64 },
          CLIP_RPC_TIMEOUT_MS
        );
        await writeState({ state: "done", result });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await writeState({ state: "failed", error: message });
        throw error;
      } finally {
        this.pdfImports.delete(identity);
        if (this.pdfStateOwners.get(key) === identity) this.pdfStateOwners.delete(key);
      }
    })();
    this.pdfImports.set(identity, pending);
    return pending;
  }

  private appendNote(raw: unknown) {
    const { url, markdown } = raw as { url: string; markdown: string };
    if (!markdown.trim()) return;
    return this.noteQueue.append(url, markdown);
  }

  private async toCard(raw: unknown) {
    const params = raw as AnnotationToCardParams;
    const result = await this.annotations.toCard(params);
    const url = pageKeyOf(params.url);
    for (const [port, page] of this.ports) {
      if (pageKeyOf(page.url) !== url) continue;
      try {
        port.postMessage({
          kind: "notify",
          method: "annotations.cardCreated",
          data: { url, annotationId: params.annotationId, ...result },
        });
      } catch (error) {
        console.debug("标注页已断开，重新载入时从缓存恢复", error);
      }
    }
    return result;
  }

  /** 快捷键 / 工具栏按钮：切换该标签页的面板 */
  toggle(tabId: number | undefined): void {
    for (const [port, state] of this.ports) {
      if (state.tabId === tabId) port.postMessage({ kind: "toggle" });
    }
  }

  broadcastStatus(status: ConnectionStatus): void {
    for (const port of this.ports.keys()) port.postMessage({ kind: "status", status });
  }

  onNotification(method: string, data: unknown): void {
    if (method === COMPANION_METHODS.runEvent) {
      const notification = data as AiRunEventNotification;
      const port = this.runs.get(notification.runId);
      port?.postMessage({ kind: "notify", method, data });
      if (notification.event.type === "settled") this.runs.delete(notification.runId);
      return;
    }
    for (const port of this.ports.keys()) port.postMessage({ kind: "notify", method, data });
  }

  private runPortTool(
    port: PortLike,
    name: string,
    args: unknown,
    timeoutMs: number
  ): Promise<string> {
    const id = `t${++this.toolSeq}`;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pageTools.delete(id);
        reject(new Error("页面工具超时"));
      }, timeoutMs);
      this.pageTools.set(id, { resolve, reject, timer });
      port.postMessage({ kind: "pageTool", id, name, args });
    });
  }

  private findPortByUrl(pageUrl: string): [PortLike, PortState] | null {
    const key = pageKeyOf(pageUrl);
    const candidates = [...this.ports].filter(([, state]) => pageKeyOf(state.url) === key);
    candidates.sort((a, b) => b[1].lastActive - a[1].lastActive);
    return candidates[0] ?? null;
  }

  private listOpenPages(caller: PortLike, raw: unknown): OpenPageOption[] {
    const excludeRaw = (raw as { excludeUrl?: string } | undefined)?.excludeUrl;
    const callerState = this.ports.get(caller);
    const excludeKey = excludeRaw
      ? pageKeyOf(excludeRaw)
      : callerState?.url
        ? pageKeyOf(callerState.url)
        : "";
    const byKey = new Map<string, OpenPageOption>();
    for (const [, state] of this.ports) {
      if (!state.url || !/^https?:\/\//i.test(state.url)) continue;
      const key = pageKeyOf(state.url);
      if (excludeKey && key === excludeKey) continue;
      let host = "";
      try {
        host = new URL(key).hostname;
      } catch {
        continue;
      }
      const existing = byKey.get(key);
      if (existing && existing.lastActive >= state.lastActive) continue;
      byKey.set(key, {
        url: key,
        title: state.title.trim() || host,
        host,
        lastActive: state.lastActive,
      });
    }
    return [...byKey.values()].sort((a, b) => b.lastActive - a.lastActive);
  }

  private async readPageExcerpt(
    raw: unknown
  ): Promise<{ url: string; title: string; text: string }> {
    const { url, maxChars } = (raw ?? {}) as { url?: string; maxChars?: number };
    if (!url) throw new Error("缺少网页地址");
    const hit = this.findPortByUrl(url);
    if (!hit) throw new Error("这个网页已经关闭");
    const [targetPort, targetState] = hit;
    const text = await this.runPortTool(
      targetPort,
      "read_excerpt",
      { maxChars: typeof maxChars === "number" ? maxChars : 6000 },
      PAGE_EXCERPT_TIMEOUT_MS
    );
    return {
      url: pageKeyOf(targetState.url),
      title: targetState.title.trim() || pageKeyOf(targetState.url),
      text,
    };
  }

  /** Tau 反向请求：在发起对话的页面上执行页面工具 */
  async onRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== COMPANION_METHODS.pageTool) throw new Error(`扩展不支持：${method}`);
    const { pageUrl, name, args } = params as {
      pageUrl: string;
      name: string;
      args: unknown;
    };
    const hit = this.findPortByUrl(pageUrl);
    if (!hit) throw new Error("这个网页已经关闭");
    const content = await this.runPortTool(hit[0], name, args, PAGE_TOOL_TIMEOUT_MS);
    return { content };
  }

  private async onMessage(port: PortLike, message: ContentToBackground): Promise<void> {
    const state = this.ports.get(port);
    if (!state) return;
    state.lastActive = Date.now();
    if (message.kind === "chatSelection") {
      this.ports.set(port, { ...state });
      this.releaseRuns(port);
      return;
    }
    if (message.kind === "page") {
      const nextTitle = typeof message.title === "string" ? message.title : state.title;
      if (pageKeyOf(state.url) !== pageKeyOf(message.url)) {
        this.ports.set(port, { ...state, url: message.url, title: nextTitle });
        this.releaseRuns(port);
      } else {
        state.url = message.url;
        if (typeof message.title === "string") state.title = message.title;
      }
      return;
    }
    if (message.kind === "pageToolResult") {
      const entry = this.pageTools.get(message.id);
      if (!entry) return;
      this.pageTools.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error));
      else entry.resolve(message.content ?? "");
      return;
    }
    if (message.kind !== "call") return;
    try {
      const result = await this.call(port, message.method, message.params);
      port.postMessage({ kind: "result", id: message.id, result });
    } catch (error) {
      port.postMessage({
        kind: "result",
        id: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async call(port: PortLike, method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "status":
        return this.connection.current;
      case "connect":
        return this.connection.connect();
      case "connect.after-launch":
        return this.connection.connectAfterLaunch();
      case "note.append":
        await this.beforeReady;
        return this.appendNote(params);
      case "annotations.load":
        await this.beforeReady;
        return this.annotations.load((params as { url: string }).url);
      case "annotations.save": {
        await this.beforeReady;
        const { url, title, items } = params as {
          url: string;
          title: string;
          items: never[];
        };
        return this.annotations.save(url, title, items);
      }
      case "library.open":
        return this.library.open((params as { page?: string } | undefined)?.page);
      case "pdf.importState":
        return this.pdfImportState(params);
      case "image.fetch":
        return fetchImageDataUrl((params as { url: string }).url);
      case "pages.listOpen":
        return this.listOpenPages(port, params);
      case "pages.readExcerpt":
        return this.readPageExcerpt(params);
      case "rpc": {
        const request = params as { method: string; params?: unknown };
        if (!RPC_PASSTHROUGH.has(request.method))
          throw new Error(`不支持的方法：${request.method}`);
        if (request.method === COMPANION_METHODS.annotationsToCard)
          return this.toCard(request.params);
        if (request.method === COMPANION_METHODS.pdfImport) return this.importPdf(request.params);
        // 先登记 runId 再发起，避免漏掉最早的事件
        const runId = (request.params as { runId?: unknown } | undefined)?.runId;
        const starting = request.method === COMPANION_METHODS.runStart && typeof runId === "string";
        if (starting) {
          if (this.runs.has(runId)) throw new Error("运行已存在");
          this.runs.set(runId, port);
        }
        const page = this.ports.get(port);
        try {
          const timeout =
            request.method === COMPANION_METHODS.clipStart ||
            request.method === COMPANION_METHODS.clipUploadImage ||
            request.method === COMPANION_METHODS.pdfImport ||
            request.method === COMPANION_METHODS.videoImport
              ? CLIP_RPC_TIMEOUT_MS
              : RPC_TIMEOUT_MS;
          const result = await this.connection.request(request.method, request.params, timeout);
          if (request.method === COMPANION_METHODS.runState) {
            const resumed = (result as AiRunStateResult | null)?.runId;
            if (resumed) {
              const owner = this.runs.get(resumed);
              if ((owner && owner !== port) || this.ports.get(port) !== page)
                return { running: true } satisfies AiRunStateResult;
              this.runs.set(resumed, port);
            }
          }
          const startResult = result as CompanionRunStartResult | null;
          if (
            starting &&
            startResult &&
            "missingSession" in startResult &&
            this.runs.get(runId) === port
          )
            this.runs.delete(runId);
          return result;
        } catch (error) {
          if (starting && this.runs.get(runId) === port) this.runs.delete(runId);
          throw error;
        }
      }
      default:
        throw new Error(`未知方法：${method}`);
    }
  }
}
