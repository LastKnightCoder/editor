// 反馈草稿：字段持久化到 localStorage（退出页面不丢，提交成功后清除）；
// 图片压缩后暂存到 Rust（提交失败重试直接复用，成功即清除）。
// clientRequestId 按草稿签名生成：内容变化换新 ID，原样重试复用同一 ID（服务端据此幂等）。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  APP_FEEDBACK_LIMITS,
  type AppFeedbackKind,
  type FeedbackSubmitInput,
  type FeedbackUiContext,
} from "../../../services/appFeedback";
import { useStagedImages, type FeedbackImage } from "./useStagedImages";

export interface FeedbackFields {
  kind: AppFeedbackKind;
  message: string;
  includeContext: boolean;
  includeLogs: boolean;
}

const EMPTY_FIELDS: FeedbackFields = {
  kind: "bug",
  message: "",
  includeContext: true,
  includeLogs: false,
};

const DRAFT_KEY = "tau-feedback-draft";
const KINDS: AppFeedbackKind[] = ["bug", "idea", "other"];

function loadFields(): FeedbackFields {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "") as Partial<FeedbackFields>;
    if (saved && typeof saved === "object") {
      const kind = KINDS.find(item => item === saved.kind);
      return {
        ...EMPTY_FIELDS,
        kind: kind ?? EMPTY_FIELDS.kind,
        message: typeof saved.message === "string" ? saved.message : "",
        includeContext: saved.includeContext !== false,
        includeLogs: saved.includeLogs === true,
      };
    }
  } catch {
    // 草稿损坏时回到空白
  }
  return EMPTY_FIELDS;
}

export function useFeedbackDraft() {
  const [fields, setFields] = useState<FeedbackFields>(loadFields);
  const staged = useStagedImages();
  const clearImages = staged.clear;
  const request = useRef<{ signature: string; id: string } | null>(null);
  const current = useRef({ fields });
  current.current = { fields };
  const signatureOf = () =>
    JSON.stringify([
      current.current.fields,
      staged.getImages().map(item => item.id),
      staged.getVersion(),
    ]);

  useEffect(() => {
    const touched =
      fields.message.trim() !== "" ||
      fields.kind !== EMPTY_FIELDS.kind ||
      fields.includeContext !== EMPTY_FIELDS.includeContext ||
      fields.includeLogs !== EMPTY_FIELDS.includeLogs;
    if (touched) localStorage.setItem(DRAFT_KEY, JSON.stringify(fields));
    else localStorage.removeItem(DRAFT_KEY);
  }, [fields]);

  const update = useCallback((patch: Partial<FeedbackFields>) => {
    current.current.fields = { ...current.current.fields, ...patch };
    setFields(current.current.fields);
  }, []);

  const reset = useCallback(() => {
    clearImages();
    setFields(EMPTY_FIELDS);
    current.current = { fields: EMPTY_FIELDS };
    request.current = null;
  }, [clearImages]);

  const ready =
    fields.message.trim().length > 0 &&
    fields.message.length <= APP_FEEDBACK_LIMITS.message &&
    staged.processing === 0;

  const toInput = (uiContext: FeedbackUiContext): FeedbackSubmitInput => {
    const signature = signatureOf();
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    return {
      kind: fields.kind,
      message: fields.message,
      includeContext: fields.includeContext,
      uiContext,
      clientRequestId: request.current.id,
      imageIds: staged.getImages().map(item => item.id),
      includeLogs: fields.includeLogs,
    };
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
    fields,
    update,
    images: staged.images,
    addImage: staged.addImage,
    removeImage: staged.removeImage,
    processing: staged.processing,
    imageError: staged.imageError,
    ready,
    reset,
    resetSubmitted,
    toInput,
  };
}

export type FeedbackDraft = ReturnType<typeof useFeedbackDraft>;
export type { FeedbackImage };
