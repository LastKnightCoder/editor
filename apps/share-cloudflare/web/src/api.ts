import type { DataResult, PublishedData } from "@tau/plugins/publish-data";
import type {
  PublicShareStatus,
  PublicShareUnavailable,
  ReportRequest,
  ShareErrorBody,
} from "../../contracts";

export type UnavailableStatus = Exclude<PublicShareStatus, "ok">;

export type ShareLoad = { status: "ok"; result: DataResult } | { status: UnavailableStatus };

const STATUS_BY_HTTP: Record<number, UnavailableStatus> = {
  404: "not_found",
  410: "cancelled",
  451: "disabled",
  403: "disabled",
};
const UNAVAILABLE = new Set<string>(["not_found", "cancelled", "disabled", "unavailable"]);

/** 分享 ID 只出现在路径里；不符合格式的地址直接按「找不到」处理，不发请求。 */
export function shareIdFromPath(pathname: string): string | null {
  const match = /^\/([A-Za-z0-9_-]{1,64})\/?$/.exec(pathname);
  return match ? match[1] : null;
}

async function errorStatus(response: Response): Promise<UnavailableStatus> {
  try {
    const body = (await response.json()) as Partial<ShareErrorBody>;
    const status = (body.error?.details as Partial<PublicShareUnavailable> | undefined)?.status;
    if (status && UNAVAILABLE.has(status)) return status;
  } catch {
    /* 非 JSON 错误页按状态码判断。 */
  }
  return STATUS_BY_HTTP[response.status] ?? "unavailable";
}

export async function loadShare(shareId: string, signal: AbortSignal): Promise<ShareLoad> {
  const url = new URL(`/api/v1/public/shares/${encodeURIComponent(shareId)}`, location.origin);
  let response: Response;
  try {
    response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  } catch (error) {
    if (signal.aborted) throw error;
    return { status: "unavailable" };
  }
  if (!response.ok) return { status: await errorStatus(response) };
  try {
    const body = (await response.json()) as { data: PublishedData };
    if (!body?.data?.content) return { status: "unavailable" };
    // dataUrl 是正文里相对地址（插件入口、伴生样式）的解析基准
    return { status: "ok", result: { data: body.data, dataUrl: url.href } };
  } catch (error) {
    if (signal.aborted) throw error;
    return { status: "unavailable" };
  }
}

export type ReportOutcome = "submitted" | "rateLimited" | "gone" | "failed";

export async function submitReport(input: ReportRequest): Promise<ReportOutcome> {
  try {
    const response = await fetch("/api/v1/public/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.ok) return "submitted";
    if (response.status === 429) return "rateLimited";
    if (response.status === 404) return "gone";
    return "failed";
  } catch {
    return "failed";
  }
}
