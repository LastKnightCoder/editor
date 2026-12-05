/** 测验生成输出的解析：完整解析（落库用）+ 流式增量解析（执行过程页逐题显示） */

import type { Descendant } from "slate";
import type { GeneratedQuizItem } from "@/types/vl-quiz";
import { textToDescendants, parseTextWithBlanks } from "@/utils/flashcard";
import {
  extractVLCitationsFromText,
  parseVLCitationDirective,
  isVLCitationInScope,
  stripVLCitationDirectives,
  type VLCitationTarget,
} from "@/utils/vlCitation";

interface RawQuizItem {
  type?: string;
  prompt?: string | Descendant[];
  detail?: string | Descendant[];
  difficulty?: string;
  tags?: string[];
  data?: Record<string, unknown>;
}

export interface ParseQuizOptions {
  allowedResourceIds?: readonly number[];
  databaseName?: string;
  projectId?: number;
}

const generateId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const toOptionalInt = (value: unknown, min: number): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : undefined;

const parseRawCitationEntry = (
  entry: unknown,
  options?: ParseQuizOptions
): VLCitationTarget | null => {
  const fallbackOrigin = {
    databaseName: options?.databaseName,
    projectId: options?.projectId,
  };
  if (typeof entry === "string") {
    return parseVLCitationDirective(entry, fallbackOrigin);
  }
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;
  const resourceId = toOptionalInt(obj.resourceId, 1);
  if (!resourceId) return null;
  const databaseName =
    typeof obj.databaseName === "string" && obj.databaseName.trim()
      ? obj.databaseName.trim()
      : options?.databaseName;
  if (obj.projectId !== undefined && toOptionalInt(obj.projectId, 1) === undefined) return null;
  const projectId = toOptionalInt(obj.projectId, 1) ?? options?.projectId;
  const startLine = toOptionalInt(obj.startLine, 1);
  const endLine = toOptionalInt(obj.endLine, 1);
  const startOffset = toOptionalInt(obj.startOffset, 0);
  const endOffset = toOptionalInt(obj.endOffset, 0);
  const timeMs = toOptionalInt(obj.timeMs, 0);
  const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined;
  const previewText =
    typeof obj.previewText === "string" && obj.previewText.trim()
      ? obj.previewText.trim()
      : undefined;
  const resourceName =
    typeof obj.resourceName === "string" && obj.resourceName.trim()
      ? obj.resourceName.trim()
      : undefined;

  return {
    ...(databaseName ? { databaseName } : {}),
    ...(projectId ? { projectId } : {}),
    resourceId,
    ...(resourceName ? { resourceName } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(endOffset !== undefined ? { endOffset } : {}),
    ...(timeMs !== undefined ? { timeMs } : {}),
    ...(label ? { label } : {}),
    ...(previewText ? { previewText } : {}),
  };
};

const normalizeQuizData = (
  rawData: Record<string, unknown> | undefined,
  options?: ParseQuizOptions
): GeneratedQuizItem["data"] => {
  const data: Record<string, unknown> = { ...(rawData || {}) };
  const collected: VLCitationTarget[] = [];
  if (Array.isArray(data.citations)) {
    for (const entry of data.citations) {
      const parsed = parseRawCitationEntry(entry, options);
      if (!parsed) continue;
      if (!isVLCitationInScope(parsed, options ?? {})) continue;
      collected.push({
        ...parsed,
        ...(options?.databaseName ? { databaseName: options.databaseName } : {}),
        ...(options?.projectId ? { projectId: options.projectId } : {}),
      });
    }
  }

  // 若模型误把 :vlref 写进了 explanation 正文，一并收拢到 citations 并清理纯文本解析
  if (typeof data.explanation === "string" && data.explanation.includes(":vlref[")) {
    const inlineCitations = extractVLCitationsFromText(data.explanation, options);
    collected.push(...inlineCitations);
    data.explanation = stripVLCitationDirectives(data.explanation);
  }

  const deduped: VLCitationTarget[] = [];
  const seen = new Set<string>();
  for (const item of collected) {
    const key = [
      item.resourceId,
      item.startLine ?? "",
      item.endLine ?? "",
      item.timeMs ?? "",
      item.startOffset ?? "",
    ].join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }

  if (deduped.length > 0) {
    data.citations = deduped;
  } else {
    delete data.citations;
  }

  return data as GeneratedQuizItem["data"];
};

function toItem(item: RawQuizItem, options?: ParseQuizOptions): GeneratedQuizItem {
  // 填空题的 {{blank:xx}} 标记要解析成 flashcard-blank 元素
  const prompt =
    typeof item.prompt === "string"
      ? item.type === "cloze"
        ? parseTextWithBlanks(item.prompt)
        : textToDescendants(item.prompt)
      : item.prompt || textToDescendants("");
  return {
    id: generateId(),
    type: (item.type || "qa") as GeneratedQuizItem["type"],
    prompt,
    detail:
      typeof item.detail === "string"
        ? textToDescendants(item.detail || "")
        : item.detail || textToDescendants(""),
    difficulty: (item.difficulty || "standard") as GeneratedQuizItem["difficulty"],
    tags: item.tags || [],
    data: normalizeQuizData(item.data, options),
    selected: true,
  };
}

/** 完整解析：去掉代码块围栏，取第一个 [ 到最后一个 ] */
export function parseQuizResponse(text: string, options?: ParseQuizOptions): GeneratedQuizItem[] {
  let cleaned = text
    .trim()
    .replace(/^```(?:json)?/, "")
    .replace(/```$/, "")
    .trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start !== -1 && end > start) cleaned = cleaned.slice(start, end + 1);
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) throw new Error("输出不是题目数组");
  return parsed.map(entry => toItem(entry as RawQuizItem, options));
}

/**
 * 增量解析：扫描数组里已经闭合的顶层对象（跳过字符串内的括号），
 * 返回已完成题目的题干纯文本。输出未完成时也能逐题显示。
 */
export function parsePartialQuizPrompts(text: string): string[] {
  const start = text.indexOf("[");
  if (start === -1) return [];
  const prompts: string[] = [];
  let depth = 0;
  let objStart = -1;
  let inString = false;
  let escaped = false;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && objStart !== -1) {
        try {
          const item = JSON.parse(text.slice(objStart, i + 1)) as RawQuizItem;
          const prompt = typeof item.prompt === "string" ? item.prompt : "";
          prompts.push(prompt.replace(/\{\{blank:([^}]*)\}\}/g, "____"));
        } catch {
          // 不完整或非法对象：跳过
        }
        objStart = -1;
      }
    }
  }
  return prompts;
}
