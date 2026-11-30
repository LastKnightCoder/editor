import { createPortalCenterClient } from "./center";
import type {
  ApiResult,
  CreateUpload,
  SaveSubmission,
  Session,
  Submission,
  SubmissionPage,
  Upload,
  UploadTicket,
} from "../../../contracts";
import { PortalApiError, abortedError, errorFromResponse, networkError } from "./errors";
import type { PortalApi, UploadProgress, UploadTransfer } from "./types";

/** XHR 的最小子集，便于测试注入 */
export interface XhrLike {
  withCredentials: boolean;
  status: number;
  responseText: string;
  upload: {
    onprogress:
      | ((event: { loaded: number; total: number; lengthComputable: boolean }) => void)
      | null;
    onload: (() => void) | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  ontimeout: (() => void) | null;
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: Blob): void;
  abort(): void;
}

export interface HttpApiOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  createXhr?: () => XhrLike;
}

const CSRF_HEADER = "X-CSRF-Token";

function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export function createHttpApi(options: HttpApiOptions): PortalApi {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const apiOrigin = new URL(baseUrl).origin;
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const createXhr = options.createXhr ?? (() => new XMLHttpRequest() as unknown as XhrLike);
  let csrfToken: string | null = null;
  let visitorReady: Promise<void> | undefined;
  async function ensureVisitor() {
    const initialize = () =>
      send("/v1/visitor-session", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tau-Visitor": "1" },
        body: JSON.stringify({ client: "web" }),
        signal: AbortSignal.timeout(5000),
      }).then(() => undefined);
    visitorReady ??= (
      typeof navigator !== "undefined" && navigator.locks
        ? navigator.locks.request(`tau-plugin-visitor:${apiOrigin}`, initialize)
        : initialize()
    ).catch(error => {
      visitorReady = undefined;
      throw error;
    });
    await visitorReady;
  }
  async function downloadRelease(releaseId: string) {
    await ensureVisitor().catch(() => undefined);
    return (await send(`/v1/releases/${id(releaseId)}/download`)).blob();
  }

  async function communityWrite<T>(method: string, path: string, input?: unknown): Promise<T> {
    await ensureVisitor();
    return readData<T>(
      await send(path, {
        method,
        headers: { "Content-Type": "application/json", "X-Tau-Visitor": "1" },
        body: input === undefined ? undefined : JSON.stringify(input),
      })
    );
  }

  /** 401 说明会话已失效，丢弃缓存的 CSRF 令牌 */
  const unauthenticated = (error: PortalApiError) => {
    if (error.status === 401) csrfToken = null;
    return error;
  };

  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(baseUrl + path, {
        ...init,
        credentials: "include",
      });
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw abortedError();
      throw networkError();
    }
    if (!response.ok) {
      const body = parseJson(await response.text().catch(() => ""));
      throw unauthenticated(errorFromResponse(response.status, body));
    }
    return response;
  }

  async function readData<T>(response: Response): Promise<T> {
    const body = parseJson(await response.text().catch(() => "")) as ApiResult<T> | null;
    if (!body || !("data" in body)) {
      throw new PortalApiError(response.status, "BAD_RESPONSE", "服务返回了无法识别的响应");
    }
    return body.data;
  }

  async function getSession(): Promise<Session> {
    const session = await readData<Session>(await send("/v1/session"));
    csrfToken = session.user ? session.csrfToken : null;
    return session;
  }

  /** 写操作的 CSRF 令牌：缓存缺失时向 session 补取一次，仍没有即视为未登录 */
  async function requireCsrf(): Promise<string> {
    if (csrfToken) return csrfToken;
    const session = await getSession();
    if (!session.user || !session.csrfToken) {
      throw unauthenticated(new PortalApiError(401, "UNAUTHENTICATED", "登录已失效，请重新登录"));
    }
    return session.csrfToken;
  }

  async function write<T>(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown
  ): Promise<T> {
    const token = await requireCsrf();
    const headers: Record<string, string> = { [CSRF_HEADER]: token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await send(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return readData<T>(response);
  }

  const read = async <T>(path: string) => readData<T>(await send(path));
  const id = (value: string) => encodeURIComponent(value);

  function sendUpload(
    ticket: UploadTicket,
    file: Blob,
    onProgress: (progress: UploadProgress) => void
  ): UploadTransfer {
    let xhr: XhrLike | null = null;
    let aborted = false;
    const result = (async () => {
      const url = new URL(ticket.uploadUrl, baseUrl + "/");
      // 请求携带 Cookie 与 CSRF 令牌，只允许发往 API 自身
      if (url.origin !== apiOrigin) {
        throw new PortalApiError(0, "BAD_RESPONSE", "服务返回的上传地址不属于发布服务，已拒绝上传");
      }
      const token = await requireCsrf();
      if (aborted) throw abortedError();
      return new Promise<Upload>((resolve, reject) => {
        const request = createXhr();
        xhr = request;
        request.open(ticket.method, url.href);
        request.withCredentials = true;
        for (const [name, value] of Object.entries(ticket.headers)) {
          request.setRequestHeader(name, value);
        }
        request.setRequestHeader(CSRF_HEADER, token);
        request.upload.onprogress = event =>
          onProgress({
            loaded: event.loaded,
            total: event.lengthComputable ? event.total : file.size,
          });
        // 请求体发送完毕：此后等待服务端校验响应
        request.upload.onload = () => onProgress({ loaded: file.size, total: file.size });
        request.onload = () => {
          const body = parseJson(request.responseText);
          if (request.status >= 200 && request.status < 300) {
            const data = (body as ApiResult<Upload> | null)?.data;
            if (data) resolve(data);
            else
              reject(
                new PortalApiError(request.status, "BAD_RESPONSE", "服务返回了无法识别的响应")
              );
          } else {
            reject(unauthenticated(errorFromResponse(request.status, body)));
          }
        };
        request.onerror = () => reject(networkError());
        request.ontimeout = () => reject(networkError());
        request.onabort = () => reject(abortedError());
        request.send(file);
      });
    })();
    return {
      result,
      abort() {
        aborted = true;
        xhr?.abort();
      },
    };
  }

  return {
    center: createPortalCenterClient({
      request: async (path, init) => readData(await send(path, init)),
      download: async (path, signal) => {
        await ensureVisitor().catch(() => undefined);
        signal?.throwIfAborted();
        return (await send(path, { signal })).blob();
      },
    }),
    listModerationComments: (filter, cursor) =>
      read(
        `/v1/moderation/comments?${new URLSearchParams({ ...filter, ...(cursor ? { cursor } : {}) })}`
      ),
    listModerationEvents: cursor =>
      read(`/v1/moderation/events${cursor ? `?cursor=${id(cursor)}` : ""}`),
    moderate: input => write("POST", "/v1/moderation/actions", input),
    listManagedPlugins: (filter, cursor) =>
      read(
        `/v1/moderation/plugins?${new URLSearchParams({ ...filter, ...(cursor ? { cursor } : {}) })}`
      ),
    moderatePlugin: input => write("POST", "/v1/moderation/plugin-actions", input),
    listPluginModerationEvents: cursor =>
      read(`/v1/moderation/plugin-events${cursor ? `?cursor=${id(cursor)}` : ""}`),
    listAppFeedback: (filter, cursor) =>
      read(
        `/v1/moderation/app-feedback?${new URLSearchParams({ ...filter, ...(cursor ? { cursor } : {}) })}`
      ),
    getAppFeedback: feedbackId => read(`/v1/moderation/app-feedback/${id(feedbackId)}`),
    updateAppFeedback: (feedbackId, input) =>
      write("PATCH", `/v1/moderation/app-feedback/${id(feedbackId)}`, input),
    replyAppFeedback: (feedbackId, input) =>
      write("POST", `/v1/moderation/app-feedback/${id(feedbackId)}/replies`, input),
    getAppFeedbackAttachment: async (feedbackId, attachmentId) =>
      (
        await send(`/v1/moderation/app-feedback/${id(feedbackId)}/attachments/${id(attachmentId)}`)
      ).blob(),
    getCommunity: (pluginId, cursor) =>
      read(`/v1/plugins/${id(pluginId)}/community${cursor ? `?cursor=${id(cursor)}` : ""}`),
    setPluginLiked: (pluginId, liked) =>
      communityWrite("PUT", `/v1/plugins/${id(pluginId)}/like`, { liked }),
    addComment: (pluginId, message, clientRequestId) =>
      communityWrite("POST", `/v1/plugins/${id(pluginId)}/comments`, {
        message,
        clientRequestId,
      }),
    deleteComment: (pluginId, commentId) =>
      communityWrite("DELETE", `/v1/plugins/${id(pluginId)}/comments/${id(commentId)}`),
    githubLoginUrl: `${baseUrl}/v1/auth/github`,
    getCatalog: ({ q, category, sort, cursor }) =>
      read(
        `/v1/catalog?${new URLSearchParams({ appVersion: "0.59.0", q, sort, ...(category ? { category } : {}), ...(cursor ? { cursor } : {}) })}`
      ),
    downloadRelease,
    listReleases: (pluginId, cursor) =>
      read(`/v1/releases?${new URLSearchParams({ pluginId, ...(cursor ? { cursor } : {}) })}`),
    getRelease: releaseId => read(`/v1/releases/${id(releaseId)}`),
    getPluginStats: pluginId => read(`/v1/plugins/${id(pluginId)}/stats`),
    getSession,
    async logout() {
      await write<{ loggedOut: true }>("POST", "/v1/logout");
      csrfToken = null;
    },
    createUpload: (input: CreateUpload) => write<UploadTicket>("POST", "/v1/uploads", input),
    sendUpload,
    getUpload: uploadId => read<Upload>(`/v1/uploads/${id(uploadId)}`),
    createSubmission: input => write<Submission>("POST", "/v1/submissions", input),
    listSubmissions: ({ scope, status, cursor }) => {
      const query = new URLSearchParams({
        ...(cursor ? { cursor } : {}),
        ...(scope === "review" ? { scope: "review" } : {}),
        ...(status ? { status } : {}),
      }).toString();
      return read<SubmissionPage>(`/v1/submissions${query ? `?${query}` : ""}`);
    },
    listSubmissionGroups: () => read("/v1/submission-groups"),
    getSubmission: submissionId => read<Submission>(`/v1/submissions/${id(submissionId)}`),
    saveSubmission: (submissionId, body: SaveSubmission) =>
      write<Submission>("PATCH", `/v1/submissions/${id(submissionId)}`, body),
    submitSubmission: (submissionId, revision) =>
      write<Submission>("POST", `/v1/submissions/${id(submissionId)}/submit`, {
        revision,
      }),
    withdrawSubmission: (submissionId, revision) =>
      write<Submission>("POST", `/v1/submissions/${id(submissionId)}/withdraw`, { revision }),
    deleteSubmission: submissionId =>
      write<{ deleted: boolean }>("DELETE", `/v1/submissions/${id(submissionId)}`),
    listFeedback: (submissionId, cursor) =>
      read(
        `/v1/submissions/${id(submissionId)}/feedback${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`
      ),
    sendFeedback: (submissionId, message, clientRequestId) =>
      write("POST", `/v1/submissions/${id(submissionId)}/feedback`, {
        message,
        clientRequestId,
      }),
    getReviews: submissionId => read(`/v1/submissions/${id(submissionId)}/reviews`),
    reviewSubmission: (submissionId, input) =>
      write("POST", `/v1/submissions/${id(submissionId)}/review`, input),
    retryPublish: submissionId => write("POST", `/v1/submissions/${id(submissionId)}/publish`),
    revokeRelease: (submissionId, input) =>
      write("POST", `/v1/submissions/${id(submissionId)}/revoke`, input),
    packageDownloadUrl: submissionId => `${baseUrl}/v1/submissions/${id(submissionId)}/package`,
  };
}
