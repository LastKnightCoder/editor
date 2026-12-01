import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminAuditEntry,
  AdminLimits,
  AdminReportFilter,
  AdminReportGroup,
  AdminShareDetail,
  AdminShareFilter,
  AdminShareRow,
  AdminSpaceDetail,
} from "@tau/share-cloudflare/contracts";
import { api } from "../../api";

const ROOT = ["share"] as const;
const id = (value: string) => encodeURIComponent(value);
type Page<T> = { rows: T[]; nextCursor: string | null };

const pages = <T>(key: unknown[], path: string, params: Record<string, unknown>) => ({
  queryKey: [...ROOT, ...key, params],
  initialPageParam: null as string | null,
  queryFn: async ({ pageParam }: { pageParam: string | null }) =>
    (await api.get<Page<T>>(path, { ...(params as Record<string, string>), cursor: pageParam }))
      .data,
  getNextPageParam: (page: Page<T>) => page.nextCursor ?? undefined,
});

export const flatRows = <T>(data: { pages: Page<T>[] } | undefined) =>
  data?.pages.flatMap(page => page.rows) ?? [];

export function useShares(filter: Omit<AdminShareFilter, "cursor">) {
  return useInfiniteQuery(pages<AdminShareRow>(["list"], "/v1/share/shares", filter));
}
export function useShare(shareId: string | null) {
  return useQuery({
    queryKey: [...ROOT, "detail", shareId],
    queryFn: async () =>
      (await api.get<AdminShareDetail>(`/v1/share/shares/${id(shareId as string)}`)).data,
    enabled: !!shareId,
  });
}
export function useReports(filter: Omit<AdminReportFilter, "cursor">) {
  return useInfiniteQuery(pages<AdminReportGroup>(["reports"], "/v1/share/reports", filter));
}
export function useSpace(spaceId: string | null) {
  return useQuery({
    queryKey: [...ROOT, "space", spaceId],
    queryFn: async () =>
      (await api.get<AdminSpaceDetail>(`/v1/share/spaces/${id(spaceId as string)}`)).data,
    enabled: !!spaceId,
  });
}
export function useAudit(target: string) {
  return useInfiniteQuery(
    pages<AdminAuditEntry>(["audit"], "/v1/share/audit", target ? { target } : {})
  );
}
export function useLimits() {
  return useQuery({
    queryKey: [...ROOT, "limits"],
    queryFn: async () => (await api.get<AdminLimits>("/v1/share/limits")).data,
  });
}

/** 所有处置动作：成功后整体刷新分享板块，列表、详情、举报与处置记录保持一致 */
export function useShareAction<I>(path: (input: I) => string, body: (input: I) => unknown) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: I) => api.write<unknown>("POST", path(input), body(input)),
    onSettled: () => client.invalidateQueries({ queryKey: ROOT }),
  });
}

export const sharePath = {
  disable: (shareId: string) => `/v1/share/shares/${id(shareId)}/disable`,
  restore: (shareId: string) => `/v1/share/shares/${id(shareId)}/restore`,
  dismiss: (shareId: string) => `/v1/share/reports/${id(shareId)}/dismiss`,
  ban: (spaceId: string) => `/v1/share/spaces/${id(spaceId)}/ban`,
  unban: (spaceId: string) => `/v1/share/spaces/${id(spaceId)}/unban`,
  uploads: () => "/v1/share/limits/uploads",
};
