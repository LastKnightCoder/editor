import { QueryCache, QueryClient, MutationCache, useQuery } from "@tanstack/react-query";
import type { AdminErrorBody, AdminSession } from "../../contracts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** CSRF token 取自 GET /v1/session，写请求带上。 */
let csrfToken: string | null = null;

type Params = Record<string, string | number | boolean | null | undefined>;

const withParams = (path: string, params?: Params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {}))
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  const query = search.toString();
  return query ? `${path}?${query}` : path;
};

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "网络连接中断，请求结果未知");
  }
  if (response.ok) return response;
  const body = (await response.json().catch(() => null)) as AdminErrorBody | null;
  throw new ApiError(
    response.status,
    body?.error?.code ?? "BAD_RESPONSE",
    body?.error?.message ?? `服务返回了无法识别的响应（HTTP ${response.status}）`
  );
}

export interface Envelope<T, M = unknown> {
  data: T;
  meta?: M;
}

export const api = {
  async get<T, M = unknown>(path: string, params?: Params): Promise<Envelope<T, M>> {
    return (await send(withParams(path, params))).json();
  },
  async write<T>(method: "POST" | "PATCH", path: string, body: unknown): Promise<T> {
    const response = await send(path, {
      method,
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken ?? "" },
      body: JSON.stringify(body),
    });
    return ((await response.json()) as Envelope<T>).data;
  },
  async blob(path: string): Promise<Blob> {
    return (await send(path)).blob();
  },
};

export const SESSION_KEY = ["session"] as const;

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: error => {
      if (error instanceof ApiError && error.status === 401)
        void queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    },
  }),
  mutationCache: new MutationCache({
    onError: error => {
      if (error instanceof ApiError && error.status === 401)
        void queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    },
  }),
  defaultOptions: { queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: true } },
});

export function useSession() {
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: async () => {
      const session = (await api.get<AdminSession>("/v1/session")).data;
      csrfToken = session.csrfToken;
      return session;
    },
    staleTime: Infinity,
  });
}

export async function logout() {
  await api.write("POST", "/v1/logout", {});
  csrfToken = null;
  queryClient.clear();
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "未知错误";
