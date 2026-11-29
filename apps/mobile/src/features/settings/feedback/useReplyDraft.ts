// 回复草稿：只属于当前这条对话，不持久化。截图与反馈共用 Rust 暂存区，
// 正文与附件至少一项，只带附件时正文可为空；clientRequestId 规则同反馈草稿。

import { useCallback, useEffect, useRef, useState } from "react";
import { APP_FEEDBACK_LIMITS, type FeedbackReplyInput } from "../../../services/appFeedback";
import { useStagedImages } from "./useStagedImages";

export function useReplyDraft(feedbackId: string, options: { includeLogs: boolean }) {
  const [body, setBodyValue] = useState("");
  const [includeLogs, setLogsValue] = useState(options.includeLogs);
  // 冷启动点通知进对话时收件箱可能还没加载：开发者请求的日志等条目到了再补勾
  useEffect(() => {
    if (options.includeLogs) {
      current.current.includeLogs = true;
      setLogsValue(true);
    }
  }, [options.includeLogs]);
  const staged = useStagedImages();
  const clearImages = staged.clear;
  const request = useRef<{ signature: string; id: string } | null>(null);
  const current = useRef({ body, includeLogs });
  current.current = { body, includeLogs };
  const signatureOf = () =>
    JSON.stringify([
      current.current.body,
      staged.getImages().map(item => item.id),
      staged.getVersion(),
      current.current.includeLogs,
    ]);

  const trimmed = body.trim();
  const ready =
    trimmed.length <= APP_FEEDBACK_LIMITS.reply &&
    staged.processing === 0 &&
    (!!trimmed || staged.images.length > 0 || includeLogs);

  const reset = useCallback(() => {
    clearImages();
    setBodyValue("");
    setLogsValue(false);
    current.current = { body: "", includeLogs: false };
    request.current = null;
  }, [clearImages]);

  const setBody = (value: string) => {
    current.current.body = value;
    setBodyValue(value);
  };
  const setIncludeLogs = (value: boolean) => {
    current.current.includeLogs = value;
    setLogsValue(value);
  };

  const toReply = (): FeedbackReplyInput => {
    const imageIds = staged.getImages().map(item => item.id);
    const signature = signatureOf();
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    return { feedbackId, ...current.current, clientRequestId: request.current.id, imageIds };
  };

  const resetSubmitted = (clientRequestId: string, imageIds: string[] = []) => {
    if (request.current?.id !== clientRequestId || request.current.signature !== signatureOf()) {
      imageIds.forEach(staged.removeImage);
      return false;
    }
    reset();
    return true;
  };

  return {
    body,
    setBody,
    includeLogs,
    setIncludeLogs,
    images: staged.images,
    addImage: staged.addImage,
    removeImage: staged.removeImage,
    processing: staged.processing,
    imageError: staged.imageError,
    /** 有未发送的内容（离开页面前要确认） */
    dirty: !!trimmed || staged.images.length > 0 || includeLogs,
    ready,
    reset,
    resetSubmitted,
    toReply,
  };
}

export type ReplyDraft = ReturnType<typeof useReplyDraft>;
