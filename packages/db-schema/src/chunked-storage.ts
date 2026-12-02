import protocol from "../storage-protocol.json";
export const STORAGE_PROTOCOL = Object.freeze(protocol);
export const CHUNK_BYTES = protocol.chunkBytes;
export const MANIFEST_BYTES = protocol.manifestBytes;
export const RESOURCE_OBJECT_PREFIX = `${protocol.namespace}/resources/`;
export type Digest = (bytes: Uint8Array) => Promise<string>;
export interface Chunk {
  size: number;
  sha256: string;
}
export interface ChunkManifest {
  format: string;
  version: number;
  size: number;
  rootHash: string;
  name: string;
  chunks: Chunk[];
}
export interface ObjectStorage {
  fileExists?(name: string): Promise<boolean>;
  uploadFile(name: string, bytes: Uint8Array): Promise<boolean>;
  downloadFile(name: string): Promise<Uint8Array>;
}
export interface ChunkDownloadOptions {
  expectedName?: string;
  manifest?: ChunkManifest;
  readLocalChunk?(offset: number, length: number): Promise<Uint8Array | null>;
  onProgress?(completedBytes: number, totalBytes: number, reusedBytes: number): void;
}
export const chunkObject = (hash: string) =>
  `${protocol.namespace}/chunks/${hash.slice(0, 2)}/${hash.slice(2)}.bin`;
export async function resourceManifestObject(name: string, digest: Digest): Promise<string> {
  const hash = await digest(new TextEncoder().encode(name));
  return `${RESOURCE_OBJECT_PREFIX}${hash.slice(0, 2)}/${hash.slice(2)}.json`;
}
const sha = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function assertFileName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !name || name === "." || name === "..")
    throw new Error("同步文件名无效");
  for (const character of name) {
    const code = character.charCodeAt(0);
    if (character === "/" || character === "\\" || code <= 31 || (code >= 127 && code <= 159))
      throw new Error("同步文件名无效");
  }
}
export function rootPayload(manifest: Pick<ChunkManifest, "name" | "size" | "chunks">): Uint8Array {
  return new TextEncoder().encode(
    `${protocol.format}:${protocol.version}\n${manifest.name}\n${manifest.size}\n${manifest.chunks.map(chunk => `${chunk.size}:${chunk.sha256}\n`).join("")}`
  );
}
export async function decodeChunkManifest(
  bytes: Uint8Array,
  digest: Digest
): Promise<ChunkManifest> {
  if (bytes.length > MANIFEST_BYTES) throw new Error("同步文件清单过大");
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const manifest = readChunkManifest(value);
  if ((await digest(rootPayload(manifest))) !== manifest.rootHash)
    throw new Error("同步清单长度或校验值不匹配");
  return manifest;
}

export function readChunkManifest(value: unknown): ChunkManifest {
  if (!value || typeof value !== "object") throw new Error("同步文件清单格式无效");
  const raw = value as Record<string, unknown>;
  if (
    raw.format !== protocol.format ||
    raw.version !== protocol.version ||
    !Number.isSafeInteger(raw.size) ||
    Number(raw.size) < 0 ||
    !sha(raw.rootHash) ||
    !Array.isArray(raw.chunks)
  )
    throw new Error("同步文件清单格式无效");
  assertFileName(raw.name);
  let size = 0;
  const chunks: Chunk[] = [];
  for (let index = 0; index < raw.chunks.length; index++) {
    const input: unknown = raw.chunks[index];
    if (!input || typeof input !== "object") throw new Error("同步分块描述无效");
    const chunk = input as Record<string, unknown>;
    if (
      !chunk ||
      !Number.isSafeInteger(chunk.size) ||
      Number(chunk.size) <= 0 ||
      Number(chunk.size) > CHUNK_BYTES ||
      (index < raw.chunks.length - 1 && chunk.size !== CHUNK_BYTES) ||
      !sha(chunk.sha256)
    )
      throw new Error("同步分块描述无效");
    size += Number(chunk.size);
    if (!Number.isSafeInteger(size)) throw new Error("同步清单长度无效");
    chunks.push({ size: Number(chunk.size), sha256: chunk.sha256 });
  }
  if (size !== raw.size) throw new Error("同步清单长度或校验值不匹配");
  return {
    format: protocol.format,
    version: protocol.version,
    name: raw.name,
    size,
    rootHash: raw.rootHash,
    chunks,
  };
}
export async function uploadChunkedFile(
  store: ObjectStorage,
  object: string,
  name: string,
  source: {
    size: number;
    read(offset: number, length: number): Promise<Uint8Array>;
    assertUnchanged?(): Promise<void>;
  },
  digest: Digest,
  check: () => void = () => undefined,
  onChunk: (bytes: number) => void = () => undefined,
  previousManifest?: ChunkManifest
): Promise<ChunkManifest> {
  assertFileName(name);
  if (!Number.isSafeInteger(source.size) || source.size < 0) throw new Error("本地文件大小无效");
  const manifest: ChunkManifest = {
    format: protocol.format,
    version: protocol.version,
    name,
    size: source.size,
    chunks: [],
    rootHash: "",
  };
  const knownChunks = new Set(
    previousManifest?.chunks.map(chunk => `${chunk.size}:${chunk.sha256}`)
  );
  for (let offset = 0; offset < source.size; offset += CHUNK_BYTES) {
    check();
    const length = Math.min(CHUNK_BYTES, source.size - offset);
    const bytes = await source.read(offset, length);
    if (bytes.length !== length) throw new Error("本地文件读取不完整");
    const hash = await digest(bytes);
    const key = chunkObject(hash);
    const reusable = knownChunks.has(`${length}:${hash}`) || (await store.fileExists?.(key));
    if (!reusable && !(await store.uploadFile(key, bytes))) throw new Error("同步分块上传失败");
    manifest.chunks.push({ size: length, sha256: hash });
    if (manifest.chunks.length * 100 > MANIFEST_BYTES) throw new Error("同步文件清单过大");
    onChunk(length);
  }
  await source.assertUnchanged?.();
  manifest.rootHash = await digest(rootPayload(manifest));
  if (manifest.rootHash === previousManifest?.rootHash) {
    check();
    return manifest;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  if (bytes.length > MANIFEST_BYTES) throw new Error("同步文件清单过大");
  check();
  if (!(await store.uploadFile(object, bytes))) throw new Error("同步文件清单上传失败");
  return manifest;
}
export async function downloadChunkedFile(
  store: Pick<ObjectStorage, "downloadFile">,
  object: string,
  write: (bytes: Uint8Array, offset: number) => Promise<void>,
  digest: Digest,
  check: () => void = () => undefined,
  options: ChunkDownloadOptions = {}
): Promise<ChunkManifest> {
  check();
  const manifest = await decodeChunkManifest(
    options.manifest
      ? new TextEncoder().encode(JSON.stringify(options.manifest))
      : await store.downloadFile(object),
    digest
  );
  if (options.expectedName !== undefined && manifest.name !== options.expectedName)
    throw new Error("同步文件身份不匹配");
  let offset = 0;
  let reusedBytes = 0;
  options.onProgress?.(0, manifest.size, reusedBytes);
  for (const chunk of manifest.chunks) {
    check();
    let bytes = options.readLocalChunk
      ? await options.readLocalChunk(offset, chunk.size).catch(() => null)
      : null;
    if (!bytes || bytes.length !== chunk.size || (await digest(bytes)) !== chunk.sha256) {
      bytes = await store.downloadFile(chunkObject(chunk.sha256));
      if (bytes.length !== chunk.size || (await digest(bytes)) !== chunk.sha256)
        throw new Error("同步分块内容校验失败");
    } else {
      reusedBytes += bytes.length;
    }
    await write(bytes, offset);
    offset += bytes.length;
    options.onProgress?.(offset, manifest.size, reusedBytes);
  }
  check();
  return manifest;
}
