/**
 * 读取「问了但没写」背后的真实对话上下文（提问原文 + 紧邻的助手回复摘录）。
 * 会话文件缺失或已删除时单条降级返回 available = false，不中断整体面板渲染。
 */

import type Database from "better-sqlite3";
import { existsSync } from "node:fs";
import log from "electron-log";
import type { AskedPrompt, PromptExchange } from "@/types/knowledge-insights";
import { loadSessionTranscript } from "./pi-session-host-core";
import { chatSessionDirOfDb, resolveSessionFile } from "./pi-session-paths";
import type { PiTranscriptEntry } from "./pi-session-transcript";

const MAX_EXCHANGES = 12;
const MAX_QUESTION_CHARS = 500;
const MAX_ANSWER_CHARS = 900;

function extractText(entry: PiTranscriptEntry): string {
  const content = entry.message.content;
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map(block => {
      if (!block || typeof block !== "object") return "";
      const typed = block as { type?: unknown; text?: unknown };
      return typed.type === "text" && typeof typed.text === "string" ? typed.text : "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** 从单个会话转录里定位一条提问及其紧邻的助手文本回复（纯函数，单测直接调用） */
export function extractPromptExchange(
  entries: PiTranscriptEntry[],
  prompt: AskedPrompt
): PromptExchange {
  const index = entries.findIndex(
    entry => entry.id === prompt.messageId && entry.message.role === "user"
  );
  if (index < 0) {
    return {
      sessionId: prompt.sessionId,
      messageId: prompt.messageId,
      time: prompt.time,
      question: clip(prompt.text, MAX_QUESTION_CHARS),
      answer: "",
      available: false,
    };
  }
  const userEntry = entries[index];
  const question = clip(extractText(userEntry) || prompt.text, MAX_QUESTION_CHARS);
  let answer = "";
  for (let i = index + 1; i < entries.length; i++) {
    const next = entries[i];
    if (next.message.role === "user") break;
    if (next.message.role !== "assistant") continue;
    if (
      Array.isArray(next.message.content) &&
      next.message.content.some(block => block.type === "toolCall")
    )
      continue;
    const text = extractText(next);
    if (text) {
      answer = clip(text, MAX_ANSWER_CHARS);
    }
  }
  return {
    sessionId: prompt.sessionId,
    messageId: prompt.messageId,
    time: Number(userEntry.message.timestamp) || prompt.time,
    question,
    answer,
    available: true,
  };
}

function normalizePrompt(value: unknown): AskedPrompt & { valid: boolean } {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const sessionId =
    typeof raw.sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(raw.sessionId)
      ? raw.sessionId
      : "";
  const messageId =
    typeof raw.messageId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(raw.messageId)
      ? raw.messageId
      : "";
  const text = typeof raw.text === "string" ? clip(raw.text, MAX_QUESTION_CHARS) : "";
  return {
    sessionId,
    messageId,
    text,
    time: typeof raw.time === "number" && Number.isFinite(raw.time) && raw.time >= 0 ? raw.time : 0,
    valid: Boolean(sessionId && messageId && typeof raw.text === "string"),
  };
}

const defaultRead = (file: string, dir: string): PiTranscriptEntry[] =>
  existsSync(file) ? loadSessionTranscript(file, dir) : [];

/** 批量读取一组 AskedPrompt 的真实问答上下文，按会话去重读文件 */
export function readPromptExchanges(
  mainDb: Database.Database,
  input: unknown,
  read: (file: string, dir: string) => PiTranscriptEntry[] = defaultRead
): PromptExchange[] {
  const prompts = (Array.isArray(input) ? input.slice(0, MAX_EXCHANGES) : []).map(normalizePrompt);
  if (!prompts.length) return [];
  const dir = chatSessionDirOfDb(mainDb);
  const hasTable =
    dir != null &&
    Boolean(
      mainDb
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_session'`)
        .get()
    );
  const sessionFiles = new Map<string, string>();
  if (hasTable) {
    const ids = [...new Set(prompts.filter(p => p.valid).map(p => p.sessionId))];
    const stmt = mainDb.prepare(`SELECT session_file FROM chat_session WHERE id = ?`);
    for (const id of ids) {
      const row = stmt.get(id) as { session_file?: string } | undefined;
      if (row?.session_file) sessionFiles.set(id, row.session_file);
    }
  }

  const transcriptCache = new Map<string, PiTranscriptEntry[] | null>();
  return prompts.map(prompt => {
    const sessionFile = sessionFiles.get(prompt.sessionId);
    if (!prompt.valid || !dir || !sessionFile) {
      return extractPromptExchange([], prompt);
    }
    let entries = transcriptCache.get(prompt.sessionId);
    if (entries === undefined) {
      try {
        const file = resolveSessionFile(dir, sessionFile);
        entries = read(file, dir);
      } catch (error) {
        log.warn(`[PromptExchanges] 读取会话失败 ${prompt.sessionId}`, error);
        entries = null;
      }
      transcriptCache.set(prompt.sessionId, entries);
    }
    return extractPromptExchange(entries ?? [], prompt);
  });
}
