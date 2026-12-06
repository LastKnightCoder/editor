import { createHash, randomUUID } from "node:crypto";
import { open, opendir } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import type {
  MediaFolderScanEntry,
  MediaFolderScanResult,
  MediaNoteKind,
} from "@/types/media-note";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".m4a", ".wav", ".ogg", ".flac", ".aac", ".opus"]);

const hashCache = new Map<string, string>();

export async function mediaFileHash(
  filePath: string,
  options: { signal?: AbortSignal; available?: () => boolean } = {}
): Promise<string> {
  const assertAvailable = () => {
    options.signal?.throwIfAborted();
    if (options.available && !options.available()) throw new Error("资料库连接已关闭");
  };
  assertAvailable();
  const file = await open(filePath, "r");
  try {
    const before = await file.stat({ bigint: true });
    assertAvailable();
    if (!before.isFile()) throw new Error("所选路径不是普通文件");
    const key = `${filePath}:${before.dev}:${before.ino}:${before.size}:${before.mtimeNs}:${before.ctimeNs}`;
    const cached = hashCache.get(key);
    if (cached) return cached;
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(256 * 1024);
    for (;;) {
      assertAvailable();
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    const after = await file.stat({ bigint: true });
    assertAvailable();
    if (
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      throw new Error("文件在读取期间发生变化，请重试");
    const result = `sha256:${hash.digest("hex")}`;
    const oldest = hashCache.keys().next().value;
    if (hashCache.size >= 2048 && oldest !== undefined) hashCache.delete(oldest);
    hashCache.set(key, result);
    return result;
  } finally {
    await file.close();
  }
}

type ScanStep = {
  entry?: Omit<MediaFolderScanEntry, "contentHash" | "duplicate">;
  unreadable?: boolean;
};
interface ScanSession {
  root: string;
  iterator: AsyncGenerator<ScanStep>;
  seen: Set<string>;
  touchedAt: number;
  running: boolean;
  controller: AbortController;
}
const scans = new WeakMap<object, Map<string, ScanSession>>();

async function* walk(root: string, dir = root): AsyncGenerator<ScanStep> {
  try {
    const directory = await opendir(dir);
    for await (const item of directory) {
      if (item.name.startsWith(".")) {
        yield {};
        continue;
      }
      const path = join(dir, item.name);
      if (item.isDirectory()) {
        yield {};
        yield* walk(root, path);
      } else if (item.isFile()) {
        const extension = extname(item.name).toLowerCase();
        const kind: MediaNoteKind | undefined = VIDEO_EXTS.has(extension)
          ? "video"
          : AUDIO_EXTS.has(extension)
            ? "audio"
            : undefined;
        if (!kind) {
          yield {};
          continue;
        }
        const relativeDir = relative(root, dir).replace(/\\/g, "/");
        yield {
          entry: {
            filePath: path,
            fileName: item.name,
            kind,
            relativeDir,
            mappedTags: relativeDir ? [relativeDir] : [],
          },
        };
      } else yield {};
    }
  } catch {
    yield { unreadable: true };
  }
}

export async function cancelMediaFolderScan(owner: object, cursor: string): Promise<void> {
  const sessions = scans.get(owner);
  const session = sessions?.get(cursor);
  sessions?.delete(cursor);
  session?.controller.abort();
  await session?.iterator.return(undefined);
}

export async function scanMediaFolder(
  owner: object,
  request: { dirPath: string; cursor?: string; scanId?: string; maxFiles?: number },
  duplicate: (hash: string, filePath: string, signal: AbortSignal) => Promise<boolean>,
  available: () => boolean = () => true
): Promise<MediaFolderScanResult> {
  let sessions = scans.get(owner);
  if (!sessions) scans.set(owner, (sessions = new Map()));
  const expired = [...sessions]
    .filter(([, session]) => !session.running && Date.now() - session.touchedAt > 5 * 60_000)
    .map(([cursor]) => cursor);
  const root = resolve(request.dirPath);
  const cursor = request.cursor ?? request.scanId ?? randomUUID();
  if (request.cursor && expired.includes(cursor)) {
    await cancelMediaFolderScan(owner, cursor);
    throw new Error("目录扫描已结束，请重新扫描");
  }
  let session = sessions.get(cursor);
  if (request.cursor && (!session || session.root !== root))
    throw new Error("目录扫描已结束，请重新扫描");
  if (!session) {
    if (sessions.size - expired.length >= 8)
      throw new Error("同时扫描的目录过多，请先关闭其他导入窗口");
    session = {
      root,
      iterator: walk(root),
      seen: new Set(),
      touchedAt: Date.now(),
      running: false,
      controller: new AbortController(),
    };
    sessions.set(cursor, session);
  }
  if (session.running) throw new Error("目录正在扫描");
  session.running = true;
  const limit = Math.min(1000, Math.max(1, Math.floor(request.maxFiles ?? 300)));
  const items: MediaFolderScanEntry[] = [];
  let skipped = 0;
  try {
    for (const previous of expired) {
      if (previous !== cursor) await cancelMediaFolderScan(owner, previous);
    }
    for (let visited = 0; visited < 2000 && items.length < limit; visited++) {
      session.controller.signal.throwIfAborted();
      if (!available()) throw new Error("资料库连接已关闭");
      const step = await session.iterator.next();
      session.controller.signal.throwIfAborted();
      if (!available()) throw new Error("资料库连接已关闭");
      if (step.done) {
        sessions.delete(cursor);
        return { items, skipped };
      }
      if (step.value.unreadable) skipped++;
      const entry = step.value.entry;
      if (!entry) continue;
      try {
        const contentHash = await mediaFileHash(entry.filePath, {
          signal: session.controller.signal,
          available,
        });
        const exists =
          session.seen.has(contentHash) ||
          (await duplicate(contentHash, entry.filePath, session.controller.signal));
        session.controller.signal.throwIfAborted();
        if (!available()) throw new Error("资料库连接已关闭");
        session.seen.add(contentHash);
        items.push({ ...entry, contentHash, duplicate: exists });
      } catch (error) {
        if (session.controller.signal.aborted || !available()) throw error;
        skipped++;
      }
    }
    session.controller.signal.throwIfAborted();
    return { items, skipped, cursor };
  } catch (error) {
    await cancelMediaFolderScan(owner, cursor);
    throw error;
  } finally {
    session.running = false;
    session.touchedAt = Date.now();
  }
}
