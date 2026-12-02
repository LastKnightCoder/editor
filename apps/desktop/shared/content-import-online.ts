export type OnlineImportProvider = "airtable" | "notion";

/** Credentials live only for the selected import session. */
export interface OnlineImportRequest {
  provider: OnlineImportProvider;
  token: string;
  source: string;
}

export function parseOnlineImportRequest(value: OnlineImportRequest): OnlineImportRequest {
  if (!value || !["airtable", "notion"].includes(value.provider))
    throw new Error("不支持的在线导入来源");
  if (
    typeof value.token !== "string" ||
    !value.token.trim() ||
    value.token.length > 4096 ||
    /[\r\n\0]/.test(value.token)
  )
    throw new Error("请输入有效的只读访问令牌");
  if (typeof value.source !== "string" || value.source.length > 4096)
    throw new Error("请输入来源链接或 ID");
  let source = value.source.trim();
  if (/^https:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.username || url.password || url.port)
      throw new Error("来源链接不能包含凭据或自定义端口");
    const domain =
      value.provider === "airtable" ? /(^|\.)airtable\.com$/i : /(^|\.)(notion\.so|notion\.com)$/i;
    if (!domain.test(url.hostname)) throw new Error("来源链接与所选服务不匹配");
    source =
      value.provider === "airtable"
        ? (url.pathname.match(/(?:^|\/)(app[a-zA-Z0-9]+)(?:\/|$)/)?.[1] ?? "")
        : (url.pathname.match(
            /([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\/|$)/i
          )?.[1] ?? "");
  }
  if (value.provider === "airtable") {
    if (!/^app[a-zA-Z0-9]{8,64}$/.test(source))
      throw new Error("请输入 Airtable Base 链接或 app 开头的 Base ID");
  } else {
    const id = source.replaceAll("-", "");
    if (!/^[a-f0-9]{32}$/i.test(id)) throw new Error("请输入 Notion 页面、数据库或数据源链接 / ID");
    source = id.toLowerCase().replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
  }
  return { provider: value.provider, source, token: value.token.trim() };
}

export const onlineImportUrl = (request: Pick<OnlineImportRequest, "provider" | "source">) =>
  request.provider === "airtable"
    ? `https://airtable.com/${request.source}`
    : `https://app.notion.com/p/${request.source.replaceAll("-", "")}`;
