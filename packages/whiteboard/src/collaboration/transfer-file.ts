import {
  BlobReader,
  BlobWriter,
  Reader,
  TextReader,
  ZipReader,
  ZipWriter,
  type CreateReadableOptions,
  type FileEntry,
} from "@zip.js/zip.js";
import { WHITEBOARD_FILE_LIMITS as limits, type WhiteboardTransfer } from "@tau/collaboration";

export interface TransferResourceReader {
  name: string;
  mime: string;
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}
export interface TransferResourceFile {
  name: string;
  mime: string;
  blob: Blob;
}
interface ArchiveAsset {
  reference: string;
  path: string;
  name: string;
  mime: string;
  size: number;
}
interface ArchiveManifest {
  format: "tau-whiteboard-archive";
  version: 1;
  assets: ArchiveAsset[];
}
const options = { useWebWorkers: false, useCompressionStream: false };
const managed = (reference: string) => /^tau-collab-(asset|local):/.test(reference);
const archiveBudget = limits.assets + limits.data + limits.manifest + limits.entries * 1024;

class ArchiveReader extends BlobReader {
  readUint8Array(offset: number, length: number) {
    if (length > limits.manifest) throw new Error("白板包索引超过 4 MiB 导入预算");
    return super.readUint8Array(offset, length);
  }
}

class ResourceReader extends Reader<TransferResourceReader> {
  constructor(private readonly file: TransferResourceReader) {
    super(file);
    this.size = file.size;
  }
  async readUint8Array(offset: number, length: number) {
    const bytes = await this.file.read(offset, Math.min(length, this.size - offset));
    if (bytes.length !== Math.min(length, this.size - offset))
      throw new Error("导出期间资源已变化，未生成不完整白板包");
    return bytes;
  }
  createReadable(options?: CreateReadableOptions) {
    return super.createReadable({ ...options, chunkSize: limits.chunk });
  }
}

export async function writeWhiteboardFile(
  bundle: WhiteboardTransfer,
  readResource?: (reference: string) => Promise<TransferResourceReader>
): Promise<Blob> {
  const data = JSON.stringify(bundle);
  if (new TextEncoder().encode(data).length > limits.data)
    throw new Error("白板数据超过 32 MiB 导出预算");
  const references = [...new Set(bundle.resources.filter(managed))];
  if (references.length + 2 > limits.entries) throw new Error("白板包资源数量超过预算");
  const manifest: ArchiveManifest = { format: "tau-whiteboard-archive", version: 1, assets: [] };
  const zip = new ZipWriter(new BlobWriter("application/zip"), options);
  let size = 0;
  try {
    await zip.add("board.json", new TextReader(data));
    for (const [index, reference] of references.entries()) {
      if (!readResource) throw new Error("资源不可读取，未生成不完整白板包");
      const file = await readResource(reference);
      size += file.size;
      if (
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        file.size > limits.asset ||
        size > limits.assets
      )
        throw new Error("白板包资源超过预算（单个 1 GiB，合计 4 GiB）");
      const extension = /\.[a-z0-9]{1,12}$/i.exec(file.name)?.[0] ?? ".bin";
      const path = `assets/${String(index + 1).padStart(5, "0")}${extension}`;
      manifest.assets.push({ reference, path, name: file.name, mime: file.mime, size: file.size });
      // 媒体保持原始字节；逐块读取避免经 IPC 传递整份音视频。
      await zip.add(path, new ResourceReader(file), { level: 0 });
    }
    const text = JSON.stringify(manifest);
    if (new TextEncoder().encode(text).length > limits.manifest)
      throw new Error("白板包资源清单超过预算");
    await zip.add("manifest.json", new TextReader(text));
    return await zip.close();
  } catch (error) {
    await zip.close().catch(() => undefined);
    throw error;
  }
}

function parseManifest(value: unknown): ArchiveManifest {
  if (
    !value ||
    typeof value !== "object" ||
    !("format" in value) ||
    value.format !== "tau-whiteboard-archive" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("assets" in value) ||
    !Array.isArray(value.assets)
  )
    throw new Error("白板 ZIP 格式不支持");
  const assets: ArchiveAsset[] = [];
  for (const asset of value.assets) {
    if (
      !asset ||
      typeof asset !== "object" ||
      typeof asset.reference !== "string" ||
      !managed(asset.reference) ||
      typeof asset.path !== "string" ||
      !/^assets\/[a-z0-9_-]+\.[a-z0-9]{1,12}$/i.test(asset.path) ||
      typeof asset.name !== "string" ||
      !asset.name ||
      asset.name.length > 255 ||
      /[\\/]/.test(asset.name) ||
      asset.name.includes("\0") ||
      typeof asset.mime !== "string" ||
      asset.mime.length > 255 ||
      [...asset.mime].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size < 0 ||
      asset.size > limits.asset
    )
      throw new Error("白板包资源清单无效");
    assets.push({
      reference: asset.reference,
      path: asset.path,
      name: asset.name,
      mime: asset.mime,
      size: asset.size,
    });
  }
  return { format: value.format, version: value.version, assets };
}

async function readEntry(entry: FileEntry, check: () => void, keep = true, mime = "") {
  const parts: BlobPart[] = [];
  let size = 0;
  await entry.getData(
    new WritableStream<Uint8Array>({
      write(bytes) {
        check();
        size += bytes.length;
        if (size > entry.uncompressedSize) throw new Error("白板包资源解压大小不符");
        if (keep) parts.push(Uint8Array.from(bytes));
      },
    }),
    { ...options, checkSignature: true }
  );
  if (size !== entry.uncompressedSize) throw new Error("白板包资源不完整");
  return new Blob(parts, { type: mime });
}

export async function readWhiteboardFile(file: Blob, check: () => void) {
  if (file.size > archiveBudget) throw new Error("白板包超过导入预算");
  const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  check();
  if (header[0] !== 0x50 || header[1] !== 0x4b) {
    if (file.size > limits.data) throw new Error("JSON 白板包超过 32 MiB 导入预算");
    const bundle: WhiteboardTransfer = JSON.parse(await file.text());
    return { bundle, readResource: undefined, close: async () => undefined };
  }
  const zip = new ZipReader(new ArchiveReader(file), {
    ...options,
    checkSignature: true,
    checkAmbiguity: true,
  });
  try {
    const entries = new Map<string, FileEntry>(),
      names = new Set<string>();
    let size = 0,
      count = 0;
    for await (const entry of zip.getEntriesGenerator()) {
      check();
      if (++count > limits.entries) throw new Error("白板包文件数量超过预算");
      if (entry.directory && entry.filename === "assets/") continue;
      if (
        entry.directory ||
        names.has(entry.filename.toLowerCase()) ||
        entry.encrypted ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0 ||
        entry.uncompressedSize > limits.asset
      )
        throw new Error("白板包文件无效或重复");
      names.add(entry.filename.toLowerCase());
      size += entry.uncompressedSize;
      if (size > archiveBudget) throw new Error("白板包解压大小超过预算");
      entries.set(entry.filename, entry);
    }
    const manifestEntry = entries.get("manifest.json"),
      dataEntry = entries.get("board.json");
    if (
      !manifestEntry ||
      !dataEntry ||
      manifestEntry.uncompressedSize > limits.manifest ||
      dataEntry.uncompressedSize > limits.data
    )
      throw new Error("白板包缺少数据或清单，或超过预算");
    const manifest = parseManifest(
      JSON.parse(await (await readEntry(manifestEntry, check)).text())
    );
    const bundle: WhiteboardTransfer = JSON.parse(await (await readEntry(dataEntry, check)).text());
    if (
      !bundle ||
      !Array.isArray(bundle.resources) ||
      bundle.resources.some(ref => typeof ref !== "string") ||
      bundle.assets !== undefined
    )
      throw new Error("白板包数据格式无效");
    const assets = new Map<string, ArchiveAsset>(),
      paths = new Set(["manifest.json", "board.json"]);
    let assetBytes = 0;
    for (const asset of manifest.assets) {
      const entry = entries.get(asset.path);
      if (
        assets.has(asset.reference) ||
        paths.has(asset.path) ||
        !entry ||
        entry.uncompressedSize !== asset.size
      )
        throw new Error("白板包资源缺失、重复或大小不符");
      assetBytes += asset.size;
      assets.set(asset.reference, asset);
      paths.add(asset.path);
    }
    const references = new Set(bundle.resources.filter(managed));
    if (
      assetBytes > limits.assets ||
      paths.size !== entries.size ||
      references.size !== assets.size ||
      [...references].some(ref => !assets.has(ref))
    )
      throw new Error("白板包资源清单不完整或超过预算");
    // 先验证全部附件，避免直到导入末尾才发现损坏的资源。
    for (const asset of assets.values()) {
      const entry = entries.get(asset.path);
      if (!entry) throw new Error("白板包资源缺失");
      await readEntry(entry, check, false);
    }
    return {
      bundle,
      readResource: async (reference: string): Promise<TransferResourceFile> => {
        check();
        const asset = assets.get(reference),
          entry = asset && entries.get(asset.path);
        if (!asset || !entry) throw new Error("白板包资源缺失");
        return {
          name: asset.name,
          mime: asset.mime,
          blob: await readEntry(entry, check, true, asset.mime),
        };
      },
      close: () => zip.close(),
    };
  } catch (error) {
    await zip.close();
    throw error;
  }
}
