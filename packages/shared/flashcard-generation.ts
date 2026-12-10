/** AI 制卡参数、候选去重与保留学习状态的内容合并。 */

export type AiFlashcardGranularity = "concise" | "standard" | "deep";
export type AiFlashcardStyle = "contrast" | "reasoning" | "exam" | "formula";
export interface AiFlashcardGenerationOptions {
  granularity: AiFlashcardGranularity;
  types: Array<"qa" | "cloze" | "reversible" | "single-choice" | "multiple-choice" | "boolean">;
  style: AiFlashcardStyle;
  extraInstruction?: string;
  enableDedup: boolean;
}
export const DEFAULT_AI_GENERATION_OPTIONS: AiFlashcardGenerationOptions = {
  granularity: "standard",
  types: ["qa", "cloze", "single-choice", "boolean"],
  style: "reasoning",
  extraInstruction: "",
  enableDedup: true,
};
export type DedupVerdict = "new" | "similar" | "duplicate";
export type DedupResolution = "add" | "merge" | "skip";
export interface DedupExistingCardLike {
  id: number;
  deckId: number;
  promptText: string;
  answerText: string;
  stability: number | null;
  reviewCount: number;
}
export interface DedupMatchResult {
  verdict: DedupVerdict;
  /** 0..100 整数相似度百分比 */
  similarityPct: number;
  lexicalScore: number;
  semanticScore: number | null;
  matchedCard: DedupExistingCardLike | null;
  defaultResolution: DedupResolution;
}

function normalizeForDedup(raw: string): string {
  return raw
    .replace(/\{\{(?:c[1-6]::|blank:)([^}]+)\}\}/gi, (_m, inner: string) =>
      (inner.split("::")[0] ?? "").trim()
    )
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[，,。．.；;：:！!？?、"'`‘’“”()（）【】[\]<>《》\-_/\\|@#%^&*+=~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildFeatureSet(text: string): Set<string> {
  const norm = normalizeForDedup(text);
  const set = new Set<string>();
  if (!norm) return set;

  // 英文/数字词元
  const words = norm.match(/[a-z0-9]{2,}/g) ?? [];
  for (const w of words) set.add(`w:${w}`);

  // 中日韩与无空格字符 2-gram
  const compact = norm.replace(/\s+/g, "");
  if (compact.length <= 2) {
    if (compact) set.add(`g:${compact}`);
  } else {
    for (let i = 0; i < compact.length - 1; i++) {
      set.add(`g:${compact.slice(i, i + 2)}`);
    }
  }
  return set;
}

function setSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) {
    if (large.has(token)) inter += 1;
  }
  if (inter === 0) return 0;
  const jaccard = inter / (a.size + b.size - inter);
  const containment = inter / Math.min(a.size, b.size);
  // 兼顾短句覆盖长句与精确重合
  return jaccard * 0.65 + containment * 0.35;
}
export function computeCardLexicalSimilarity(
  aPrompt: string,
  aAnswer: string,
  bPrompt: string,
  bAnswer: string
): number {
  const normAP = normalizeForDedup(aPrompt);
  const normBP = normalizeForDedup(bPrompt);
  if (!normAP || !normBP) return 0;
  if (normAP === normBP) return 1;

  const promptSim = setSimilarity(buildFeatureSet(normAP), buildFeatureSet(normBP));
  const combinedA = buildFeatureSet(`${aPrompt} ${aAnswer}`);
  const combinedB = buildFeatureSet(`${bPrompt} ${bAnswer}`);
  const combinedSim = setSimilarity(combinedA, combinedB);
  return Math.min(1, Math.max(promptSim, promptSim * 0.7 + combinedSim * 0.3));
}
export function fuseDedupScore(
  lexicalScore: number,
  semanticScore?: number | null
): {
  score: number;
  verdict: DedupVerdict;
  defaultResolution: DedupResolution;
} {
  const lex = Math.max(0, Math.min(1, lexicalScore));
  const sem =
    typeof semanticScore === "number" && Number.isFinite(semanticScore)
      ? Math.max(0, Math.min(1, semanticScore))
      : null;

  let score = lex;
  if (sem !== null) {
    // 词面与向量任一强命中均可召回；两者均中等时给予小幅协同加权
    score = Math.min(1, Math.max(lex, sem, lex * 0.55 + sem * 0.55));
  }

  const verdict: DedupVerdict = score >= 0.88 ? "duplicate" : score >= 0.56 ? "similar" : "new";
  return {
    score,
    verdict,
    defaultResolution: verdict === "new" ? "add" : "skip",
  };
}
export function matchCandidateAgainstExisting(
  candidate: { promptText: string; answerText: string },
  existingCards: readonly DedupExistingCardLike[],
  semanticScoreByCardId?: ReadonlyMap<number, number>
): DedupMatchResult {
  let bestCard: DedupExistingCardLike | null = null;
  let bestScore = 0;
  let bestLex = 0;
  let bestSem: number | null = null;
  let bestVerdict: DedupVerdict = "new";
  let bestRes: DedupResolution = "add";

  for (const existing of existingCards) {
    const lex = computeCardLexicalSimilarity(
      candidate.promptText,
      candidate.answerText,
      existing.promptText,
      existing.answerText
    );
    const sem = semanticScoreByCardId?.get(existing.id) ?? null;
    const fused = fuseDedupScore(lex, sem);
    if (fused.score > bestScore) {
      bestScore = fused.score;
      bestLex = lex;
      bestSem = sem;
      bestCard = existing;
      bestVerdict = fused.verdict;
      bestRes = fused.defaultResolution;
    }
  }

  return {
    verdict: bestVerdict,
    similarityPct: Math.round(bestScore * 100),
    lexicalScore: bestLex,
    semanticScore: bestSem,
    matchedCard: bestScore >= 0.35 ? bestCard : null,
    defaultResolution: bestRes,
  };
}

/**
 * 合并 AI 候选内容到已有卡片时，严格保留原有 `srs` 状态（FSRS 进度由表列与 data.srs 共同承载），
 * 仅补充更完整的答案/解析/提示、出处锚点与合并标签。
 */
export function mergeFlashcardDataPreservingSrs<TData extends Record<string, unknown>>(
  existingData: TData,
  incomingData: Partial<TData>,
  existingTags: readonly string[],
  incomingTags: readonly string[]
): { data: TData; tags: string[] } {
  const next: Record<string, unknown> = { ...existingData };

  const mergeTextField = (key: "answer" | "explanation" | "hint" | "referenceNotes") => {
    const oldVal =
      typeof existingData[key] === "string" ? (existingData[key] as string).trim() : "";
    const newVal =
      typeof incomingData[key] === "string" ? (incomingData[key] as string).trim() : "";
    if (!newVal) return;
    if (!oldVal) {
      next[key] = newVal;
    } else if (!oldVal.includes(newVal) && !newVal.includes(oldVal)) {
      next[key] = `${oldVal}\n\n---\n${newVal}`;
    } else if (newVal.length > oldVal.length) {
      next[key] = newVal;
    }
    if (key !== "answer" && key !== "explanation") return;
    const richKey = `${key}Rich`;
    const oldRich = existingData[richKey];
    const newRich = incomingData[richKey];
    const paragraph = (text: string) => ({
      type: "paragraph",
      children: [{ type: "formatted", text }],
    });
    const oldNodes =
      Array.isArray(oldRich) && oldRich.length
        ? structuredClone(oldRich)
        : oldVal
          ? [paragraph(oldVal)]
          : [];
    const newNodes =
      Array.isArray(newRich) && newRich.length ? structuredClone(newRich) : [paragraph(newVal)];
    if (!oldVal || (newVal.includes(oldVal) && newVal.length > oldVal.length)) {
      next[richKey] = newNodes;
    } else if (!oldVal.includes(newVal) && !newVal.includes(oldVal)) {
      next[richKey] = [...oldNodes, paragraph("---"), ...newNodes];
    }
  };

  mergeTextField("answer");
  mergeTextField("explanation");
  mergeTextField("hint");
  mergeTextField("referenceNotes");

  if (!existingData.sourceAnchor && incomingData.sourceAnchor) {
    next.sourceAnchor = incomingData.sourceAnchor;
  }

  // 显式守护：原卡片的 srs / siblingGroupId / clozeGroup / reversiblePair 绝不被覆盖
  if ("srs" in existingData) next.srs = existingData.srs;
  if ("siblingGroupId" in existingData) next.siblingGroupId = existingData.siblingGroupId;
  if ("clozeGroup" in existingData) next.clozeGroup = existingData.clozeGroup;
  if ("reversiblePair" in existingData) next.reversiblePair = existingData.reversiblePair;

  const tags = [...new Set([...existingTags, ...incomingTags].map(t => t.trim()).filter(Boolean))];
  return { data: next as TData, tags };
}
