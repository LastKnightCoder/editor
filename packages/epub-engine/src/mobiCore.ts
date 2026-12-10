/**
 * 无 DOM 依赖的 MOBI / AZW3 (KF8) 解析入口（供 Node 主进程与浏览器端共用）：
 * - 快速探测 PDB/PalmDOC 头判断是否含 Kindle DRM 加密；
 * - 复用 foliate-js 同源的 MOBI6 / KF8 解码与分节逻辑，确保主进程 AI 索引章节号与阅读器 sections[i] 100% 对齐。
 */

import { MOBI, type MobiRawMetadata, type MobiTocNode } from "../vendor/foliate/mobi.js";
import { unzlibSync } from "../vendor/foliate/vendor/fflate.js";

export interface ParsedMobiBufferResult {
  metadata: MobiRawMetadata;
  coverBytes: Uint8Array | null;
  coverExt: string | null;
  toc: MobiTocNode[];
  sections: Array<{ index: number; html: string }>;
  chapterCount: number;
  tocBySection: Map<number, string>;
}

export function isMobiBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 68) return false;
  const magic = String.fromCharCode(
    bytes[60],
    bytes[61],
    bytes[62],
    bytes[63],
    bytes[64],
    bytes[65],
    bytes[66],
    bytes[67]
  );
  return magic === "BOOKMOBI";
}

/** 检查 PalmDOC 与 combo KF8 两部分；不完整的记录交给正式解析器拒绝。 */
export function isMobiDrmProtected(bytes: Uint8Array): boolean {
  if (!isMobiBytes(bytes) || bytes.byteLength < 86) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(76, false);
  const tableEnd = 78 + count * 8;
  if (!count || tableEnd > bytes.byteLength) return false;
  const record = (index: number): [number, number] | null => {
    if (index < 0 || index >= count) return null;
    const start = view.getUint32(78 + index * 8, false);
    const end = index + 1 < count ? view.getUint32(78 + (index + 1) * 8, false) : bytes.byteLength;
    return start >= tableEnd && end >= start && end <= bytes.byteLength ? [start, end] : null;
  };
  const first = record(0);
  if (!first || first[0] + 14 > first[1]) return false;
  const [start, end] = first;
  if (view.getUint16(start + 12, false)) return true;
  if (start + 132 > end) return false;
  const headerLength = view.getUint32(start + 20, false);
  if (!(view.getUint32(start + 128, false) & 0x40) || headerLength < 116) return false;
  const exth = start + 16 + headerLength;
  if (exth + 12 > end || view.getUint32(exth, false) !== 0x45585448) return false;
  const length = view.getUint32(exth + 4, false);
  const entries = view.getUint32(exth + 8, false);
  if (length < 12 || exth + length > end || entries > (length - 12) / 8) return false;
  let offset = exth + 12;
  for (let i = 0; i < entries; i += 1) {
    if (offset + 8 > exth + length) return false;
    const type = view.getUint32(offset, false);
    const size = view.getUint32(offset + 4, false);
    if (size < 8 || offset + size > exth + length) return false;
    if (type === 121 && size >= 12) {
      const boundary = record(view.getUint32(offset + 8, false));
      return Boolean(
        boundary && boundary[0] + 14 <= boundary[1] && view.getUint16(boundary[0] + 12, false)
      );
    }
    offset += size;
  }
  return false;
}

export function isMobiDrmError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("MOBI_DRM_ENCRYPTED");
}

function detectImageExt(bytes: Uint8Array): string {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return ".png";
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return ".gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return ".webp";
  }
  return ".jpg";
}

function makeSliceableBlob(bytes: Uint8Array): Blob {
  const wrap = (view: Uint8Array): Blob =>
    ({
      size: view.byteLength,
      type: "application/x-mobipocket-ebook",
      slice: (start?: number, end?: number) => wrap(view.subarray(start, end)),
      arrayBuffer: async () =>
        view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength),
    }) as unknown as Blob;
  return wrap(bytes);
}

export async function parseMobiBuffer(
  bytes: Uint8Array,
  customUnzlib?: (data: Uint8Array) => Uint8Array
): Promise<ParsedMobiBufferResult> {
  if (!isMobiBytes(bytes)) {
    throw new Error("不是有效的 MOBI / AZW3 电子书文件");
  }
  if (isMobiDrmProtected(bytes)) {
    throw new Error("MOBI_DRM_ENCRYPTED: 该文件受 Kindle DRM 加密保护，暂不支持解密阅读");
  }

  const blob = makeSliceableBlob(bytes);
  const book = await new MOBI({ unzlib: customUnzlib ?? unzlibSync }).open(blob);
  const metadata = book.metadata ?? {};
  const toc = book.toc ?? [];
  const sections = (await book.getRawSections?.()) ?? [];

  let coverBytes: Uint8Array | null = null;
  let coverExt: string | null = null;
  try {
    const rawCover = (await book.getCoverBytes?.()) ?? null;
    if (rawCover && rawCover.byteLength > 16) {
      coverBytes = rawCover;
      coverExt = detectImageExt(rawCover);
    }
  } catch {
    coverBytes = null;
  }

  const tocBySection = new Map<number, string>();
  const collectToc = async (nodes: MobiTocNode[]) => {
    for (const node of nodes) {
      const label = node.label?.trim();
      if (label && node.href && book.resolveHref) {
        try {
          const resolved = await book.resolveHref(node.href);
          if (resolved && typeof resolved.index === "number" && !tocBySection.has(resolved.index)) {
            tocBySection.set(resolved.index, label);
          }
        } catch {
          // 忽略无法解析的目录项
        }
      }
      if (node.subitems?.length) {
        await collectToc(node.subitems);
      }
    }
  };
  await collectToc(toc);

  const nonEmptyCount = sections.filter(s => s.html.trim().length > 0).length;

  return {
    metadata,
    coverBytes,
    coverExt,
    toc,
    sections,
    chapterCount: nonEmptyCount || sections.length || 1,
    tocBySection,
  };
}
