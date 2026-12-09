import fs from "node:fs/promises";
import type { VideoDiagnosticsSnapshot } from "../../../shared/video-playback-diagnostics";
import path from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import {
  APP_FEEDBACK_LIMITS,
  type AppFeedbackFailure,
  type AppFeedbackResult,
  type FeedbackCommandFailure,
  type AppFeedbackSubmitInput,
  type AppFeedbackMineItem,
  type AppFeedbackReplyInput,
  type AppFeedbackReplyResult,
} from "@/types/app-feedback";

/**
 * 反馈提交的 electron-free 部分：日志收集、multipart 组包、响应归类。
 * 网络与匿名凭证由调用方注入，便于单测。
 */

const gzip = promisify(gzipCallback);

// 本次运行取尾部 2 MiB，上次运行取 1 MiB：卡死/崩溃后重开时，问题多在上一份日志里
const CURRENT_LOG_TAIL = 2 * 1024 * 1024;
const PREVIOUS_LOG_TAIL = 1024 * 1024;

async function readTail(file: string, maxBytes: number): Promise<string | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, "r");
    const { size } = await handle.stat();
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // 截断处可能落在多字节字符或行中间，丢掉第一行残片
    return size > maxBytes ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** 本次运行之前最近的一份 session 日志（轮转产物 .old.log 不算） */
async function previousSessionLog(logDir: string, current: string): Promise<string | null> {
  try {
    const names = (await fs.readdir(logDir))
      .filter(
        name =>
          name.startsWith("session-") &&
          name.endsWith(".log") &&
          !name.endsWith(".old.log") &&
          path.join(logDir, name) !== current
      )
      .sort();
    return names.length ? path.join(logDir, names[names.length - 1]) : null;
  } catch {
    return null;
  }
}

export async function logFileBytes(logDir: string, current: string): Promise<number> {
  const size = async (file: string | null, cap: number) =>
    file
      ? await fs
          .stat(file)
          .then(stat => Math.min(stat.size, cap))
          .catch(() => 0)
      : 0;
  return (
    (await size(current, CURRENT_LOG_TAIL)) +
    (await size(await previousSessionLog(logDir, current), PREVIOUS_LOG_TAIL))
  );
}

export async function collectAppLog(logDir: string, current: string): Promise<Buffer> {
  const previous = await previousSessionLog(logDir, current);
  const sections = [{ file: current, content: await readTail(current, CURRENT_LOG_TAIL) }];
  if (previous)
    sections.push({ file: previous, content: await readTail(previous, PREVIOUS_LOG_TAIL) });
  const text = sections
    .filter(section => section.content !== null)
    .map(section => `===== ${path.basename(section.file)} =====\n${section.content}`)
    .join("\n\n");
  return gzip(text || "（没有可用的日志）");
}

/** 超限时保留摘要，依次裁剪启动剖析、存档明细和当前时间线；省略量随包说明。 */
export async function compressPerfSnapshot(
  snapshot: {
    main: Record<string, unknown>;
    media?: VideoDiagnosticsSnapshot;
    timeline?: unknown[];
    incidents?: unknown[];
    collector?: Record<string, unknown>;
  },
  limitBytes = APP_FEEDBACK_LIMITS.logBytes
): Promise<Buffer> {
  const packed = await gzip(JSON.stringify(snapshot));
  if (packed.length <= limitBytes) return packed;
  const value = { ...snapshot, main: { ...snapshot.main, startupCpuProfile: null } };
  let trimmed = await gzip(JSON.stringify(value));
  if (trimmed.length <= limitBytes) return trimmed;
  let omittedCpuProfiles = 0;
  value.incidents = value.incidents?.map(incident => {
    if (
      !incident ||
      typeof incident !== "object" ||
      !("cpu" in incident) ||
      !incident.cpu ||
      typeof incident.cpu !== "object" ||
      !("profile" in incident.cpu) ||
      !incident.cpu.profile
    )
      return incident;
    omittedCpuProfiles++;
    return { ...incident, cpu: { ...incident.cpu, profile: undefined, profileOmitted: true } };
  });
  value.collector = { ...value.collector, omittedCpuProfiles };
  trimmed = await gzip(JSON.stringify(value));
  if (trimmed.length <= limitBytes) return trimmed;
  let omittedIncidentEvents = 0;
  let omittedTimelineEvents = 0;
  value.incidents = value.incidents?.map(incident => {
    if (
      !incident ||
      typeof incident !== "object" ||
      !("events" in incident) ||
      !Array.isArray(incident.events)
    )
      return incident;
    omittedIncidentEvents += incident.events.length;
    return { ...incident, events: [] };
  });
  value.collector = { ...value.collector, omittedIncidentEvents, omittedTimelineEvents: 0 };
  trimmed = await gzip(JSON.stringify(value));
  while (trimmed.length > limitBytes && value.timeline?.length) {
    const removed = Math.ceil(value.timeline.length / 2);
    value.timeline = value.timeline.slice(removed);
    omittedTimelineEvents += removed;
    value.collector.omittedTimelineEvents = omittedTimelineEvents;
    trimmed = await gzip(JSON.stringify(value));
  }
  if (trimmed.length <= limitBytes) return trimmed;
  throw new Error("性能日志过大，请取消勾选后再发送");
}

export interface FeedbackRequestParts {
  meta: {
    kind: AppFeedbackSubmitInput["kind"];
    message: string;
    context: Record<string, string> | null;
    clientRequestId: string;
  };
  images: Uint8Array[];
  log: Uint8Array | null;
  perf: Uint8Array | null;
}

export class FeedbackCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly params?: Record<string, string | number | boolean>
  ) {
    super(message);
    this.name = "FeedbackCommandError";
  }
}

export function validateInput(input: AppFeedbackSubmitInput) {
  const message = input.message.trim();
  if (!message || message.length > APP_FEEDBACK_LIMITS.message)
    throw new FeedbackCommandError(
      "FEEDBACK_MESSAGE_INVALID",
      `反馈内容需要 1 至 ${APP_FEEDBACK_LIMITS.message} 字`,
      { min: 1, max: APP_FEEDBACK_LIMITS.message }
    );
  if (input.images.length > APP_FEEDBACK_LIMITS.images)
    throw new FeedbackCommandError(
      "FEEDBACK_TOO_MANY_IMAGES",
      `最多附带 ${APP_FEEDBACK_LIMITS.images} 张截图`,
      { count: APP_FEEDBACK_LIMITS.images }
    );
  if (input.images.some(image => image.byteLength > APP_FEEDBACK_LIMITS.imageBytes))
    throw new FeedbackCommandError("FEEDBACK_IMAGE_TOO_LARGE", "截图过大，请重新截取", {
      limitBytes: APP_FEEDBACK_LIMITS.imageBytes,
    });
  return { message };
}

/** 用标准 Request 序列化 multipart，得到可交给 net.fetch 的字节与带 boundary 的类型 */
export async function encodeFeedback(parts: FeedbackRequestParts) {
  const form = new FormData();
  form.set("meta", JSON.stringify(parts.meta));
  for (const image of parts.images)
    form.append(
      "image",
      new Blob([new Uint8Array(image)], { type: "image/webp" }),
      "screenshot.webp"
    );
  if (parts.log)
    form.set(
      "log",
      new Blob([new Uint8Array(parts.log)], { type: "application/gzip" }),
      "app.log.gz"
    );
  if (parts.perf)
    form.set(
      "perf",
      new Blob([new Uint8Array(parts.perf)], { type: "application/gzip" }),
      "perf.json.gz"
    );
  const request = new Request("http://feedback.local", { method: "POST", body: form });
  return {
    body: new Uint8Array(await request.arrayBuffer()),
    contentType: request.headers.get("Content-Type") ?? "multipart/form-data",
  };
}

const FAILURES: [number, AppFeedbackFailure][] = [
  [429, "limit"],
  [400, "invalid"],
  [413, "invalid"],
  [403, "forbidden"],
];

export async function readFeedbackResponse(response: Response): Promise<AppFeedbackResult> {
  const body = (await response.json().catch(() => null)) as {
    data?: { id?: string };
    error?: { message?: string };
  } | null;
  if (response.ok && typeof body?.data?.id === "string") return { ok: true, id: body.data.id };
  const reason = FAILURES.find(([status]) => status === response.status)?.[1] ?? "server";
  return {
    ok: false,
    reason,
    message: body?.error?.message || `反馈服务暂时不可用（${response.status}）`,
    ...(!body?.error?.message
      ? { code: "FEEDBACK_SERVICE_UNAVAILABLE", params: { status: response.status } }
      : {}),
  };
}

export function validateReply(input: AppFeedbackReplyInput) {
  const body = input.body.trim();
  if (body.length > APP_FEEDBACK_LIMITS.reply)
    throw new FeedbackCommandError(
      "FEEDBACK_REPLY_INVALID",
      `回复需要不超过 ${APP_FEEDBACK_LIMITS.reply} 字`,
      { max: APP_FEEDBACK_LIMITS.reply }
    );
  if (!body && !input.images.length && !input.logs.app && !input.logs.perf)
    throw new FeedbackCommandError("FEEDBACK_REPLY_EMPTY", "回复需要文字或附件");
  validateInput({
    ...input,
    kind: "other",
    message: body || "-",
    includeContext: false,
    theme: null,
  });
  return { body };
}

/** 回复与反馈共用附件字段，只有 meta 不同 */
export function encodeReply(
  parts: Omit<FeedbackRequestParts, "meta"> & {
    meta: { body: string; clientRequestId: string };
  }
) {
  return encodeFeedback(parts as unknown as FeedbackRequestParts);
}

async function failureOf(response: Response): Promise<Extract<AppFeedbackResult, { ok: false }>> {
  const result = await readFeedbackResponse(response);
  return result.ok
    ? {
        ok: false,
        reason: "server",
        message: `反馈服务暂时不可用（${response.status}）`,
        code: "FEEDBACK_SERVICE_UNAVAILABLE",
        params: { status: response.status },
      }
    : result;
}

export async function readReplyResponse(response: Response): Promise<AppFeedbackReplyResult> {
  if (!response.ok) return failureOf(response);
  const body = (await response.json().catch(() => null)) as { data?: AppFeedbackMineItem } | null;
  if (typeof body?.data?.id === "string") return { ok: true, item: body.data };
  return failureOf(new Response(null, { status: 502 }));
}

export async function readInboxResponse(
  response: Response
): Promise<{ items: AppFeedbackMineItem[]; serverTime: string } | null> {
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    data?: { items?: unknown; serverTime?: unknown };
  } | null;
  const data = body?.data;
  if (!Array.isArray(data?.items) || typeof data.serverTime !== "string") return null;
  return { items: data.items as AppFeedbackMineItem[], serverTime: data.serverTime };
}

export async function feedbackResult<T>(
  run: () => T | Promise<T>
): Promise<T | FeedbackCommandFailure> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FeedbackCommandError)
      return {
        feedbackCommandError: true,
        code: error.code,
        message: error.message,
        ...(error.params ? { params: error.params } : {}),
      };
    throw error;
  }
}
