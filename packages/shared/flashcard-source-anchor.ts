/** 闪卡结构化出处锚点与网页链接校验。 */

export type FlashcardSourceEntityKind =
  | "card"
  | "article"
  | "project-item"
  | "diary-moment"
  | "video-note-item"
  | "audio-note-item";
export type FlashcardSourceMaterialKind = "pdf-annotation" | "web-clip" | "excerpt";
export type FlashcardSourceAnchor =
  | {
      kind: "entity";
      entityKind: FlashcardSourceEntityKind;
      entityId: number;
      block?: number;
      taskId?: string;
      title: string;
      excerpt?: string;
    }
  | {
      kind: "material";
      materialKind: FlashcardSourceMaterialKind;
      materialId: number;
      pdfId?: number;
      page?: number;
      title: string;
      excerpt?: string;
    }
  | {
      kind: "web-url";
      url: string;
      title: string;
      excerpt?: string;
    };
export function isFlashcardWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}
export function extractSourceAnchor(data: unknown): FlashcardSourceAnchor | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).sourceAnchor;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  const title = typeof a.title === "string" ? a.title.trim() : "";
  const excerpt = typeof a.excerpt === "string" && a.excerpt.trim() ? a.excerpt.trim() : undefined;
  if (a.kind === "entity") {
    const entityKind = a.entityKind;
    const entityId =
      typeof a.entityId === "number" && Number.isSafeInteger(a.entityId) && a.entityId > 0
        ? a.entityId
        : 0;
    if (
      entityId > 0 &&
      (entityKind === "card" ||
        entityKind === "article" ||
        entityKind === "project-item" ||
        entityKind === "diary-moment" ||
        entityKind === "video-note-item" ||
        entityKind === "audio-note-item")
    ) {
      const block =
        typeof a.block === "number" && Number.isSafeInteger(a.block) && a.block >= 0
          ? a.block
          : undefined;
      const taskId = typeof a.taskId === "string" && a.taskId.trim() ? a.taskId.trim() : undefined;
      return {
        kind: "entity",
        entityKind,
        entityId,
        block,
        taskId,
        title: title || `#${entityId}`,
        excerpt,
      };
    }
    return null;
  }
  if (a.kind === "material") {
    const materialKind = a.materialKind;
    const materialId =
      typeof a.materialId === "number" && Number.isSafeInteger(a.materialId) && a.materialId > 0
        ? a.materialId
        : 0;
    if (
      materialId > 0 &&
      (materialKind === "pdf-annotation" ||
        materialKind === "web-clip" ||
        materialKind === "excerpt")
    ) {
      const pdfId =
        typeof a.pdfId === "number" && Number.isSafeInteger(a.pdfId) && a.pdfId > 0
          ? a.pdfId
          : undefined;
      const page =
        typeof a.page === "number" && Number.isSafeInteger(a.page) && a.page > 0
          ? a.page
          : undefined;
      return {
        kind: "material",
        materialKind,
        materialId,
        pdfId,
        page,
        title: title || `#${materialId}`,
        excerpt,
      };
    }
    return null;
  }
  if (a.kind === "web-url") {
    const url = typeof a.url === "string" ? a.url.trim() : "";
    if (!isFlashcardWebUrl(url)) return null;
    return { kind: "web-url", url, title: title || url, excerpt };
  }
  return null;
}
export function formatSourceAnchorLocation(anchor: FlashcardSourceAnchor): string {
  if (anchor.kind === "entity") {
    if (typeof anchor.block === "number") return `#${anchor.block + 1}`;
    return "";
  }
  if (anchor.kind === "material") {
    if (typeof anchor.page === "number" && anchor.page > 0) return `P${anchor.page}`;
    return "";
  }
  return "";
}
