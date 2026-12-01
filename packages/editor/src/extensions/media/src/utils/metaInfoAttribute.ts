/** 媒体 metaInfo 在 Markdown 指令属性里以 UTF-8 base64 保存，中文标题才能往返。 */
export const encodeMetaInfoAttribute = (metaInfo: unknown) =>
  btoa(unescape(encodeURIComponent(JSON.stringify(metaInfo))));

export function decodeMetaInfoAttribute(value: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(decodeURIComponent(escape(atob(value))));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
