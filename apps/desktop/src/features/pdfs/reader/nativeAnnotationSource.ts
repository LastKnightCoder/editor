import type { Annotation } from "@embedpdf/engine";
import type { Note, PdfAnnotation, StoredPdfAnnotation } from "@/types";
import type { EngineMarkupSubtype } from "./engineAdapter";
import { noteText } from "./annotationModel";

export type NativeMarkup = Extract<Annotation, { subtype: EngineMarkupSubtype }>;
export type ImportableNativeAnnotation =
  | NativeMarkup
  | Extract<Annotation, { subtype: "square" | "text" }>;

export function isNativeMarkup(ann: Annotation): ann is NativeMarkup {
  return ["highlight", "underline", "squiggly", "strikeout"].includes(ann.subtype);
}

export function isImportableNativeAnnotation(ann: Annotation): ann is ImportableNativeAnnotation {
  if (isNativeMarkup(ann)) return true;
  if (ann.subtype === "square") return ann.rect.width > 2 && ann.rect.height > 2;
  return ann.subtype === "text" && Boolean(ann.contents?.trim());
}

/** 无 /NM 的对象只能在相同源文件内按引用绑定。 */
export async function pdfSourceFingerprint(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

export function nativeAnnotationKey(
  ann: ImportableNativeAnnotation,
  pageIndex: number,
  fingerprint: string
): string {
  if (ann.nm?.trim()) return namedSourceKey(ann.nm, pageIndex);
  const ref = ann.ref;
  const object = ref.kind === "objectNumber" ? `obj-${ref.objectNumber}` : `idx-${ref.baseIndex}`;
  return `native-v2:${pageIndex}:file:${fingerprint}:${object}`;
}

function namedSourceKey(nm: string, pageIndex: number) {
  return `native-v2:${pageIndex}:nm:${nm}`;
}

/** 导出文件可能已将 Tau 内部 ID 写入 /NM，仍应识别为同一条记录。 */
export function nativeAnnotationSourceKeys(stored: StoredPdfAnnotation): string[] {
  const alias = namedSourceKey(stored.id, stored.pageIndex);
  return stored.nativeSourceKey ? [stored.nativeSourceKey, alias] : [alias];
}

export function matchesNativeSource(
  ann: Annotation,
  record: PdfAnnotation,
  pageIndex: number,
  fingerprint: string
) {
  return (
    record.annotation.pageIndex === pageIndex &&
    (isNativeMarkup(ann) || ann.subtype === "square" || ann.subtype === "text") &&
    nativeAnnotationSourceKeys(record.annotation).includes(
      nativeAnnotationKey(ann, pageIndex, fingerprint)
    )
  );
}

/** 旧引用身份缺少文件指纹，只在原位置与原批注均可核对时升级；否则保留为独立副本。 */
export function migratedNativeSource(
  ann: Annotation,
  record: PdfAnnotation,
  pageIndex: number,
  fingerprint: string
) {
  const stored = record.annotation;
  if (
    !stored.nativeSourceKey ||
    stored.nativeSourceKey.startsWith("native-v2:") ||
    stored.pageIndex !== pageIndex ||
    !isImportableNativeAnnotation(ann)
  )
    return null;
  const ref = ann.ref;
  const legacyKey = ann.nm?.trim()
    ? ann.nm
    : `native-${pageIndex}-${ref.kind === "objectNumber" ? `obj-${ref.objectNumber}` : `idx-${ref.baseIndex}`}`;
  if (stored.nativeSourceKey !== legacyKey) return null;
  const margin = record.type === "margin";
  const comment = record.type === "area" || margin ? noteText(record) : (stored.contents ?? "");
  if (
    !ann.nm?.trim() &&
    (stored.rect.origin.x !== ann.rect.x ||
      stored.rect.origin.y !== ann.rect.y ||
      (!margin &&
        (stored.rect.size.width !== ann.rect.width ||
          stored.rect.size.height !== ann.rect.height)) ||
      comment.replace(/\r\n?/g, "\n").trim() !==
        (ann.contents ?? "").replace(/\r\n?/g, "\n").trim())
  )
    return null;
  return {
    ...stored,
    nativeSourceKey: nativeAnnotationKey(ann, pageIndex, fingerprint),
    nativeSourceNm: ann.nm,
    ...(isNativeMarkup(ann) && !stored.quadPoints
      ? { quadPoints: structuredClone(ann.quadPoints) }
      : {}),
  };
}

export function findImportableNativeAnnotations(
  engineAnnotations: readonly Annotation[],
  records: readonly PdfAnnotation[],
  pageIndexByObjNum: ReadonlyMap<number, number>,
  fingerprint: string
) {
  const seen = new Set<string>();
  const result: Array<{ annotation: ImportableNativeAnnotation; pageIndex: number; key: string }> =
    [];
  for (const ann of engineAnnotations) {
    if (!isImportableNativeAnnotation(ann)) continue;
    const pageIndex = pageIndexByObjNum.get(ann.page.objectNumber);
    if (pageIndex === undefined) continue;
    const key = nativeAnnotationKey(ann, pageIndex, fingerprint);
    if (
      seen.has(key) ||
      records.some(
        record =>
          record.annotation.pageIndex === pageIndex &&
          ((ann.nm && record.annotation.id === ann.nm) ||
            matchesNativeSource(ann, record, pageIndex, fingerprint) ||
            migratedNativeSource(ann, record, pageIndex, fingerprint))
      )
    )
      continue;
    seen.add(key);
    result.push({ annotation: ann, pageIndex, key });
  }
  return result;
}

export function plainTextToNotes(raw: string | null | undefined, idPrefix = "native"): Note[] {
  const text = (raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  return [
    {
      id: `${idPrefix}-${Date.now()}`,
      note: text.split("\n").map(line => ({
        type: "paragraph" as const,
        children: [{ type: "formatted" as const, text: line }],
      })),
    },
  ];
}
