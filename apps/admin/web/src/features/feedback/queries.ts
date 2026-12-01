import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AppFeedbackDetail,
  AppFeedbackFilter,
  AppFeedbackPage,
  AppFeedbackStaffReplyInput,
  AppFeedbackUpdate,
} from "@tau/plugin-portal/contracts";
import { api } from "../../api";

const ROOT = ["feedback"] as const;
const path = (id: string) => `/v1/feedback/${encodeURIComponent(id)}`;

export const attachmentPath = (feedbackId: string, attachmentId: string) =>
  `${path(feedbackId)}/attachments/${encodeURIComponent(attachmentId)}`;

export function useAppFeedbackList(filter: AppFeedbackFilter) {
  return useInfiniteQuery({
    queryKey: [...ROOT, "list", filter],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      (await api.get<AppFeedbackPage>("/v1/feedback", { ...filter, cursor: pageParam })).data,
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
}

export function useAppFeedbackDetail(id: string | null) {
  return useQuery({
    queryKey: [...ROOT, "detail", id],
    queryFn: async () => (await api.get<AppFeedbackDetail>(path(id as string))).data,
    enabled: !!id,
  });
}

function useFeedbackMutation<I>(id: string, run: (input: I) => Promise<AppFeedbackDetail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async detail => {
      client.setQueryData<AppFeedbackDetail>([...ROOT, "detail", id], detail);
      await client.invalidateQueries({ queryKey: [...ROOT, "list"] });
    },
    // 版本冲突说明别处改过：重新拉取详情，让管理员基于最新状态再操作
    onError: () => client.invalidateQueries({ queryKey: [...ROOT, "detail", id] }),
  });
}

export const useUpdateAppFeedback = (id: string) =>
  useFeedbackMutation(id, (input: AppFeedbackUpdate) =>
    api.write<AppFeedbackDetail>("PATCH", path(id), input)
  );

export const useReplyAppFeedback = (id: string) =>
  useFeedbackMutation(id, (input: AppFeedbackStaffReplyInput) =>
    api.write<AppFeedbackDetail>("POST", `${path(id)}/replies`, input)
  );

/** 附件经管理员会话取回，转成 object URL 供 img 使用，卸载时释放 */
export function useAttachmentUrl(feedbackId: string, attachmentId: string) {
  const blob = useQuery({
    queryKey: [...ROOT, "attachment", feedbackId, attachmentId],
    queryFn: () => api.blob(attachmentPath(feedbackId, attachmentId)),
    staleTime: Infinity,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob.data) return;
    const next = URL.createObjectURL(blob.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob.data]);
  return { url, isError: blob.isError, error: blob.error };
}
