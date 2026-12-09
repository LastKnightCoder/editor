/**
 * 卡片库页内搜索纯模型：本地即时匹配 ∪ 主进程混合召回（FTS + 向量）的合并排序与命中摘录。
 */

import type { ICard } from "@/types";
import { clampText, richTextPlainText } from "@tau/shared/rich-text-text";
import type { CardSearchHit } from "./types";

const PREVIEW_BLOCKS = 3;
const SNIPPET_MAX_LEN = 96;
const SNIPPET_LEAD_CONTEXT = 24;

export interface CardSearchResult {
  cards: ICard[];
  /** 仅当关键词未出现在卡面可见前 3 块（或属语义召回）时给出正文命中摘录 */
  snippets: ReadonlyMap<number, string>;
}

/** 拆出用于高亮和匹配的查询词项（全串优先，空格拆多词） */
export function parseSearchTerms(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const parts = normalized.split(/\s+/).filter(Boolean);
  return parts.length > 1 ? [normalized, ...parts] : [normalized];
}

function matchTextScore(
  text: string,
  full: string,
  tokens: string[],
  exact: number,
  partial: number
): number {
  if (!text) return 0;
  const lower = text.toLowerCase();
  if (lower.includes(full)) return exact;
  if (tokens.length > 1 && tokens.every(token => lower.includes(token))) return partial;
  return 0;
}

/** 轻洗 Markdown 语法符号，供卡片底部或列表行的纯文本摘录展示 */
export function cleanSnippetText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function focusWindow(text: string, query: string): string {
  const cleaned = cleanSnippetText(text);
  if (!cleaned) return "";
  const lower = cleaned.toLowerCase();
  const terms = parseSearchTerms(query);
  let hitIndex = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0) {
      hitIndex = idx;
      break;
    }
  }
  if (hitIndex < 0) return clampText(cleaned, SNIPPET_MAX_LEN);
  const start = Math.max(0, hitIndex - SNIPPET_LEAD_CONTEXT);
  const slice = cleaned.slice(start, start + SNIPPET_MAX_LEN);
  const prefix = start > 0 ? "…" : "";
  const suffix = start + SNIPPET_MAX_LEN < cleaned.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

/** 本地即时匹配（AI 标题 / 标签 / 预览块）：零延迟，覆盖刚编辑未入索引与标签直搜 */
export function scoreCardLocally(card: ICard, query: string): number {
  const full = query.trim().toLowerCase();
  if (!full) return 0;
  const tokens = full.split(/\s+/).filter(Boolean);

  let score = 0;
  if (card.aiTitle) {
    score += matchTextScore(card.aiTitle, full, tokens, 120, 75);
  }
  for (const tag of card.tags) {
    const lowerTag = tag.toLowerCase();
    if (lowerTag === full || lowerTag.split("/").some(seg => seg === full)) {
      score += 110;
      break;
    }
    if (
      lowerTag.includes(full) ||
      (tokens.length > 1 && tokens.every(token => lowerTag.includes(token)))
    ) {
      score += 75;
      break;
    }
  }
  const preview = richTextPlainText(card.content);
  score += matchTextScore(preview, full, tokens, 80, 45);
  return score;
}

function textMatchesAnyTerm(text: string, terms: string[]): boolean {
  if (!text || terms.length === 0) return false;
  const lower = text.toLowerCase();
  return terms.some(term => lower.includes(term));
}

/**
 * 合并「本地即时匹配」与「主进程混合召回（FTS + 向量）」并按相关性平铺排序。
 * 传入 cards 已由调用方完成侧栏标签筛选，保证远程结果也受当前标签约束。
 */
export function mergeCardSearch(
  cards: readonly ICard[],
  query: string,
  remoteHits: readonly CardSearchHit[] | null
): CardSearchResult {
  const trimmed = query.trim();
  if (!trimmed) return { cards: [...cards], snippets: new Map() };

  const full = trimmed.toLowerCase();
  const terms = parseSearchTerms(trimmed);
  const remoteById = new Map<number, { rank: number; snippet: string }>();
  if (remoteHits) {
    remoteHits.forEach((hit, index) => {
      if (!remoteById.has(hit.id)) {
        remoteById.set(hit.id, { rank: index, snippet: hit.snippet ?? "" });
      }
    });
  }

  const scored: { card: ICard; score: number; snippet?: string }[] = [];

  for (const card of cards) {
    const localScore = scoreCardLocally(card, trimmed);
    const remote = remoteById.get(card.id);
    if (localScore === 0 && !remote) continue;

    let remoteScore = 0;
    if (remote) {
      remoteScore = Math.max(10, 100 - remote.rank);
      if (remote.snippet && remote.snippet.toLowerCase().includes(full)) {
        remoteScore += 40;
      }
    }

    // 只有关键词未落在可见前 3 块与 AI 标题时，才补一条正文深处命中 / 语义摘录
    let snippet: string | undefined;
    const visibleBlocks = Array.isArray(card.content) ? card.content.slice(0, PREVIEW_BLOCKS) : [];
    const visibleText = `${card.aiTitle ?? ""} ${richTextPlainText(visibleBlocks)}`;
    const tagHit = card.tags.some(tag => textMatchesAnyTerm(tag, terms));
    const visibleHit = textMatchesAnyTerm(visibleText, terms);

    if (!visibleHit) {
      const overflowBlocks = Array.isArray(card.content) ? card.content.slice(PREVIEW_BLOCKS) : [];
      const overflowText = overflowBlocks.length > 0 ? richTextPlainText(overflowBlocks) : "";
      if (overflowText && textMatchesAnyTerm(overflowText, terms)) {
        snippet = focusWindow(overflowText, trimmed);
      } else if (remote?.snippet) {
        const candidate = focusWindow(remote.snippet, trimmed);
        if (candidate && (!tagHit || textMatchesAnyTerm(candidate, terms))) {
          snippet = candidate;
        }
      }
    }

    scored.push({ card, score: localScore + remoteScore, snippet });
  }

  scored.sort(
    (a, b) => b.score - a.score || b.card.update_time - a.card.update_time || b.card.id - a.card.id
  );

  const snippets = new Map<number, string>();
  for (const item of scored) {
    if (item.snippet) snippets.set(item.card.id, item.snippet);
  }
  return {
    cards: scored.map(item => item.card),
    snippets,
  };
}
