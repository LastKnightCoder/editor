/**
 * 电子书轻量 AI 气泡流式调用（与 PDF 复用同一模型槽位与单发接口，不污染右侧对话历史）。
 */

import { v4 as uuid } from "uuid";
import { piAiCancel, piAiSingleShot } from "@/commands/piAi";
import { piTextOf } from "@/services/piLLM";
import { importFromMarkdown } from "@/utils/markdown";
import { normalizeThinkTaggedText } from "@/utils/thinkTagNormalizer";
import {
  resolveDefaultChatModel,
  type QuickAiAction,
  type QuickAiImageInput,
} from "@/features/pdfs/reader/pdfQuickAi";
import { pdfText } from "@/features/pdfs/i18n";
import type { Note } from "@/types";

export interface EbookQuickAiBubbleState {
  id: string;
  action: QuickAiAction;
  anchor: { x: number; y: number };
  modelLabel: string;
  status: "preparing" | "streaming" | "done" | "error";
  text: string;
  error?: string;
  sourceText: string;
  chapterTitle: string;
  spineIndex: number;
  cfi: string;
  progress: number;
  annotationId?: number;
}

function buildEbookQuickAiPrompt({
  action,
  bookTitle,
  chapterTitle,
  text,
}: {
  action: QuickAiAction;
  bookTitle: string;
  chapterTitle: string;
  text: string;
}): { system: string; user: string } {
  const loc = chapterTitle ? `《${bookTitle}》 · ${chapterTitle}` : `《${bookTitle}》`;
  const quoted = text.trim();

  switch (action) {
    case "translate":
      return {
        system:
          "你是精准的阅读翻译助手。直接输出流畅、忠实原意的简体中文译文，保留专有名词与符号，不要寒暄或多余解释。",
        user: `出处：${loc}\n\n请翻译以下片段：\n${quoted}`,
      };
    case "explain":
      return {
        system:
          "你是简洁透彻的阅读助手。用清晰的中文拆解概念、逻辑或背景含义，篇幅紧凑，便于直接存作页边批注。",
        user: `出处：${loc}\n\n请解释以下片段：\n${quoted}`,
      };
    case "summarize":
      return {
        system:
          "你是精炼的阅读助手。用 2–4 条短要点提炼核心论点或结论，直奔主题，适合存为页边批注。",
        user: `出处：${loc}\n\n请概括以下片段要点：\n${quoted}`,
      };
    case "explain-area":
      return {
        system: "你是擅长图表与插图解读的阅读助手。用简洁中文说明图片的核心含义与关键信息。",
        user: `出处：${loc}\n\n请解读这张书中插图或图表。${quoted ? `\n图注/说明：${quoted}` : ""}`,
      };
    default:
      return {
        system: "你是简洁精准的阅读助手，直接输出高质量回答。",
        user: `出处：${loc}\n\n${quoted}`,
      };
  }
}

export function streamEbookQuickAi({
  bookId,
  bookTitle,
  chapterTitle,
  mainDbName,
  action,
  text,
  image,
  signal,
  onDelta,
}: {
  bookId: number;
  bookTitle: string;
  chapterTitle: string;
  mainDbName: string;
  action: QuickAiAction;
  text: string;
  image?: QuickAiImageInput | null;
  signal: AbortSignal;
  onDelta: (snapshotText: string) => void;
}) {
  signal.throwIfAborted();
  const model = resolveDefaultChatModel();
  if (image && !model.supportsImage) {
    throw new Error(pdfText("quickAi.modelNeedsImages"));
  }
  const { system, user } = buildEbookQuickAiPrompt({ action, bookTitle, chapterTitle, text });
  const requestId = crypto.randomUUID();
  const controller = new AbortController();
  let lastText = "";

  const cancel = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    void piAiCancel(requestId).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });

  const result = (async () => {
    try {
      const outcome = await piAiSingleShot(
        {
          providerId: model.providerId,
          modelId: model.modelId,
          system,
          messages: [
            {
              role: "user",
              content: user,
              ...(image ? { images: [image] } : {}),
            },
          ],
          ...(model.thinkingLevel ? { thinking: model.thinkingLevel } : {}),
          source: {
            feature: "chat",
            entityId: `ebook:${bookId}`,
            library: mainDbName,
          },
        },
        event => {
          if (controller.signal.aborted) return;
          if ("partial" in event && event.partial) {
            const cleaned = normalizeThinkTaggedText(piTextOf(event.partial)).content;
            if (cleaned !== lastText) {
              lastText = cleaned;
              onDelta(cleaned);
            }
          }
          if (event.type === "done" && event.message) {
            const cleaned = normalizeThinkTaggedText(piTextOf(event.message)).content;
            if (cleaned) {
              lastText = cleaned;
              onDelta(cleaned);
            }
          }
        },
        requestId,
        controller.signal
      );

      if (controller.signal.aborted || outcome.aborted) {
        return { ok: false, aborted: true, text: lastText };
      }
      if (!outcome.ok) {
        return {
          ok: false,
          aborted: false,
          text: lastText,
          error: outcome.error || pdfText("quickAi.failed"),
        };
      }
      const finalText = outcome.message
        ? normalizeThinkTaggedText(piTextOf(outcome.message)).content
        : lastText;
      return { ok: true, aborted: false, text: finalText || lastText };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, aborted: true, text: lastText };
      return {
        ok: false,
        aborted: false,
        text: lastText,
        error: error instanceof Error ? error.message : pdfText("quickAi.failed"),
      };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  })();

  return { modelLabel: model.modelLabel, cancel, result };
}

export function appendAiAnswerToNotes(
  existing: Note[] | undefined,
  actionLabel: string,
  answer: string
): Note[] {
  const md = `**AI · ${actionLabel}**\n\n${answer.trim()}`;
  const nodes = importFromMarkdown(md);
  if (!existing || existing.length === 0) {
    return [{ id: uuid(), note: nodes }];
  }
  const [first, ...rest] = existing;
  return [{ ...first, note: [...first.note, ...nodes] }, ...rest];
}
