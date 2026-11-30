import type { FeedbackIssue } from "./errors";
import type { FeedbackMessageKey } from "./i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  APP_FEEDBACK_LIMITS,
  type AppFeedbackKind,
  type AppFeedbackReplyInput,
  type AppFeedbackSubmitInput,
} from "@/types/app-feedback";
import { exportScreenshot, type Annotation } from "./image";

export interface Screenshot {
  id: string;
  /** 原图常驻内存，重新标注时从原图重画，打码不会叠加劣化 */
  source: ImageBitmap;
  annotations: Annotation[];
  /** 来源说明：主窗口 / 剪贴板 / 文件名 */
  origin: string;
  originMessage?: FeedbackMessageKey;
  webp: Uint8Array | null;
  previewUrl: string | null;
  error: FeedbackIssue | null;
}

export interface FeedbackFields {
  kind: AppFeedbackKind;
  message: string;
  includeContext: boolean;
  logs: { app: boolean; perf: boolean };
}

const EMPTY_FIELDS: FeedbackFields = {
  kind: "bug",
  message: "",
  includeContext: true,
  logs: { app: false, perf: false },
};

const release = (shot: Screenshot) => {
  if (shot.previewUrl) URL.revokeObjectURL(shot.previewUrl);
  shot.source.close();
};

/** 反馈草稿：字段 + 截图（原图、标注、压缩产物）；内容变化时更换请求 ID，原样重试则复用 */
export function useFeedbackDraft() {
  const [fields, setFields] = useState<FeedbackFields>(EMPTY_FIELDS);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [screenshots, setScreenshots] = useState<Screenshot[]>([]);
  const shotsRef = useRef(screenshots);
  shotsRef.current = screenshots;
  const request = useRef<{ signature: string; id: string; theme: string | null } | null>(null);

  useEffect(() => () => shotsRef.current.forEach(release), []);

  const update = useCallback((patch: Partial<FeedbackFields>) => {
    fieldsRef.current = { ...fieldsRef.current, ...patch };
    setFields(fieldsRef.current);
  }, []);

  const render = useCallback(async (id: string) => {
    const shot = shotsRef.current.find(item => item.id === id);
    if (!shot) return;
    try {
      const webp = await exportScreenshot(shot.source, shot.annotations);
      const previewUrl = URL.createObjectURL(new Blob([webp], { type: "image/webp" }));
      setScreenshots(current =>
        current.map(item => {
          if (item.id !== id || item.annotations !== shot.annotations) {
            if (item.id === id) URL.revokeObjectURL(previewUrl);
            return item;
          }
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
          return { ...item, webp, previewUrl, error: null };
        })
      );
    } catch (error) {
      setScreenshots(current =>
        current.map(item =>
          item.id === id
            ? { ...item, error: { kind: "cause", cause: error, fallback: "error.imageProcess" } }
            : item
        )
      );
    }
  }, []);

  /** 返回 false 表示已达上限或无法解码 */
  const addImage = useCallback(
    async (blob: Blob, origin: string, originMessage?: FeedbackMessageKey) => {
      if (shotsRef.current.length >= APP_FEEDBACK_LIMITS.images) return false;
      let source: ImageBitmap;
      try {
        source = await createImageBitmap(blob);
      } catch {
        return false;
      }
      if (shotsRef.current.length >= APP_FEEDBACK_LIMITS.images) {
        source.close();
        return false;
      }
      const shot: Screenshot = {
        id: crypto.randomUUID(),
        source,
        annotations: [],
        origin,
        originMessage,
        webp: null,
        previewUrl: null,
        error: null,
      };
      shotsRef.current = [...shotsRef.current, shot];
      setScreenshots(shotsRef.current);
      void render(shot.id);
      return true;
    },
    [render]
  );

  const removeImage = useCallback((id: string) => {
    const shot = shotsRef.current.find(item => item.id === id);
    if (shot) release(shot);
    shotsRef.current = shotsRef.current.filter(item => item.id !== id);
    setScreenshots(shotsRef.current);
  }, []);

  const setAnnotations = useCallback(
    (id: string, annotations: Annotation[]) => {
      shotsRef.current = shotsRef.current.map(item =>
        item.id === id ? { ...item, annotations, webp: null } : item
      );
      setScreenshots(shotsRef.current);
      void render(id);
    },
    [render]
  );

  const reset = useCallback(() => {
    shotsRef.current.forEach(release);
    shotsRef.current = [];
    setScreenshots([]);
    fieldsRef.current = EMPTY_FIELDS;
    setFields(EMPTY_FIELDS);
    request.current = null;
  }, []);

  const processing = screenshots.some(shot => !shot.webp && !shot.error);
  const attachmentsReady = !processing && screenshots.every(shot => shot.webp);
  const ready =
    !!fields.message.trim() &&
    fields.message.length <= APP_FEEDBACK_LIMITS.message &&
    attachmentsReady;
  /** 回复：正文与附件至少有一项，只带附件时正文可为空 */
  const replyReady =
    fields.message.trim().length <= APP_FEEDBACK_LIMITS.reply &&
    attachmentsReady &&
    (!!fields.message.trim() || screenshots.length > 0 || fields.logs.app || fields.logs.perf);

  const images = screenshots.flatMap(shot => (shot.webp ? [shot.webp] : []));
  const signatureOf = (theme: string | null) =>
    JSON.stringify([
      fieldsRef.current,
      shotsRef.current.map(shot => [shot.id, shot.annotations]),
      theme,
    ]);
  // 同一份草稿重试复用请求 ID，内容变化则换新；回复与反馈共用这一段签名
  const requestId = (theme: string | null) => {
    const signature = signatureOf(theme);
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID(), theme };
    return request.current.id;
  };

  const toInput = (theme: string | null): AppFeedbackSubmitInput => ({
    kind: fields.kind,
    message: fields.message,
    clientRequestId: requestId(theme),
    includeContext: fields.includeContext,
    theme: fields.includeContext ? theme : null,
    images,
    logs: fields.logs,
  });

  const toReply = (feedbackId: string): AppFeedbackReplyInput => ({
    feedbackId,
    body: fields.message,
    clientRequestId: requestId(null),
    images,
    logs: fields.logs,
  });

  const resetSubmitted = (clientRequestId: string) => {
    const submitted = request.current;
    if (submitted?.id !== clientRequestId || submitted.signature !== signatureOf(submitted.theme))
      return false;
    reset();
    return true;
  };

  const dirty =
    !!fields.message.trim() || screenshots.length > 0 || fields.logs.app || fields.logs.perf;

  return {
    fields,
    update,
    screenshots,
    addImage,
    removeImage,
    setAnnotations,
    reset,
    resetSubmitted,
    ready,
    replyReady,
    processing,
    dirty,
    toInput,
    toReply,
  };
}

export type FeedbackDraft = ReturnType<typeof useFeedbackDraft>;
