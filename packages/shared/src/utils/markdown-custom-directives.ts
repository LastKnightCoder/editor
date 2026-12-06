import type { Descendant } from "slate";
import { v4 as uuid } from "uuid";

/**
 * 业务元素的 markdown directive 解析器：
 * 这些元素类型（文件附件、内容链接、时间戳）由各端动态扩展提供，
 * 编辑器内核的 markdownImport 不感知它们，经 importFromMarkdown 的
 * customDirectives 注入（container / leaf / text 三种 directive 均支持）。
 */

/** directive 数字属性必须完整表示十进制安全整数，不能接受数字前缀。 */
export function parseDirectiveInteger(value: string | undefined, min: number): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min ? parsed : undefined;
}

export const markdownCustomDirectives: Record<
  string,
  (attributes: Record<string, string | undefined>) => Descendant | null
> = {
  "file-attachment": attributes => {
    const fileSize = parseDirectiveInteger(attributes.fileSize, 0);
    const element = {
      type: "file-attachment",
      fileName: attributes.fileName || "",
      filePath: attributes.filePath || "",
      localFilePath: attributes.localFilePath,
      isLocal: attributes.isLocal === "true",
      ...(fileSize !== undefined ? { fileSize } : {}),
      uuid: attributes.uuid || uuid(),
      children: [{ type: "formatted", text: "" }],
    };
    return element as unknown as Descendant;
  },
  "content-link": attributes => {
    const rawTitle = attributes.title || attributes.contentTitle || "";
    const contentTitle = typeof rawTitle === "string" ? rawTitle.replace(/&quot;/g, '"') : "";
    return {
      type: "content-link",
      refId: parseInt(attributes.refId || "0", 10),
      contentId: parseInt(attributes.contentId || "0", 10),
      contentType: attributes.contentType || "",
      contentTitle,
      children: [{ type: "formatted", text: "" }],
    } as unknown as Descendant;
  },
  "chat-ref": attributes => {
    const turn = parseInt(attributes.turn || "", 10);
    return {
      type: "chat-ref",
      sessionId: attributes.session || "",
      ...(attributes.entry ? { entryId: attributes.entry } : {}),
      title: attributes.title || "",
      ...(attributes.label ? { label: attributes.label } : {}),
      ...(turn > 0 ? { turn } : {}),
      children: [{ type: "formatted", text: "" }],
    } as unknown as Descendant;
  },
  vlref: attributes => {
    const resourceId = parseDirectiveInteger(attributes.resourceId, 1);
    if (resourceId === undefined) return null;
    const positiveInt = (value: string | undefined) => parseDirectiveInteger(value, 1);
    const nonNegativeInt = (value: string | undefined) => parseDirectiveInteger(value, 0);
    let databaseName: string | undefined;
    if (attributes.databaseName) {
      try {
        databaseName = decodeURIComponent(attributes.databaseName);
      } catch {
        databaseName = attributes.databaseName;
      }
    }
    const projectId = positiveInt(attributes.projectId);
    const startLine = positiveInt(attributes.startLine);
    const endLine = positiveInt(attributes.endLine);
    const startOffset = nonNegativeInt(attributes.startOffset);
    const endOffset = nonNegativeInt(attributes.endOffset);
    const timeMs = nonNegativeInt(attributes.timeMs);
    const page = positiveInt(attributes.page);
    const annotationId = positiveInt(attributes.annotationId);

    return {
      type: "vl-citation",
      ...(databaseName ? { databaseName } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      resourceId,
      ...(startLine !== undefined ? { startLine } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
      ...(startOffset !== undefined ? { startOffset } : {}),
      ...(endOffset !== undefined ? { endOffset } : {}),
      ...(timeMs !== undefined ? { timeMs } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(annotationId !== undefined ? { annotationId } : {}),
      children: [{ type: "formatted", text: "" }],
    } as unknown as Descendant;
  },
  time: attributes => {
    return {
      type: "summary-timestamp",
      start: parseInt(attributes.start || "0", 10),
      end: parseInt(attributes.end || "0", 10),
      children: [{ type: "formatted", text: "" }],
    } as unknown as Descendant;
  },
};
