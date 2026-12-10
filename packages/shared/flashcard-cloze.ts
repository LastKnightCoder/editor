/**
 * 闪卡填空标记解析、分组、判分与作答模式偏好（桌面与移动共用）。
 */

export type ClozeJudgeVerdict = "exact" | "fuzzy" | "wrong";

export type ClozeReviewMode = "type" | "reveal";

export const FLASHCARD_CLOZE_MODE_STORAGE_KEY = "tau-flashcard-cloze-mode";
export const FLASHCARD_CLOZE_FUZZY_STORAGE_KEY = "tau-flashcard-cloze-fuzzy";

/** 归一化文本：全角转半角、大小写统一、去除常见标点与多余空白 */
function halfWidthText(raw: string): string {
  return raw.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function normalizeClozeText(raw: string): string {
  const halfWidth = halfWidthText(raw);
  return halfWidth
    .replace(/\u3000/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[，,。．.；;：:！!？?、"'`‘’“”()（）【】[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinBounded(a: string, b: string, maxDistance: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDistance) return maxDistance + 1;
  const dp = new Array<number>(m + 1);
  for (let i = 0; i <= m; i++) dp[i] = i;
  for (let j = 1; j <= n; j++) {
    let prev = dp[0];
    dp[0] = j;
    let rowMin = dp[0];
    for (let i = 1; i <= m; i++) {
      const tmp = dp[i];
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = tmp;
      if (dp[i] < rowMin) rowMin = dp[i];
    }
    if (rowMin > maxDistance) return maxDistance + 1;
  }
  return dp[m];
}

export interface ClozeBlankLike {
  answer: string;
  alternativeAnswers?: string[];
}

function mathAndDigitSignature(text: string): string {
  const tokens = halfWidthText(text).match(
    /\d+(?:[.,]\d+)*(?:[eE][+\-]?\d+)?|[⁰¹²³⁴⁵⁶⁷⁸⁹+\-*/=<>^]/g
  );
  return JSON.stringify(tokens ?? []);
}

/**
 * 判别单个填空作答：
 * - exact：严格匹配（忽略首尾空格和大小写）或归一化后匹配任一答案/备选答案；
 * - fuzzy：开启宽松判分时，去空白长度 ≥ 4 且数字/数学符号完全一致的答案允许编辑距离 ≤ 1；
 * - wrong：空答或超出容错阈值。
 */
export function judgeClozeBlank(
  blank: ClozeBlankLike,
  input: string | undefined,
  options: { fuzzy?: boolean } = {}
): ClozeJudgeVerdict {
  const rawInput = (input ?? "").trim();
  if (!rawInput) return "wrong";
  const candidates = [blank.answer, ...(blank.alternativeAnswers ?? [])]
    .map(text => text.trim())
    .filter(Boolean);
  if (candidates.length === 0) return "exact";

  const lowerInput = rawInput.toLowerCase();
  if (candidates.some(c => c.toLowerCase() === lowerInput)) return "exact";

  const normInput = normalizeClozeText(rawInput);
  if (!normInput) return "wrong";
  const signature = mathAndDigitSignature(rawInput);
  const normCandidates = candidates
    .filter(candidate => mathAndDigitSignature(candidate) === signature)
    .map(normalizeClozeText)
    .filter(Boolean);
  if (normCandidates.includes(normInput)) return "exact";

  if (options.fuzzy !== false) {
    const inputSig = mathAndDigitSignature(normInput);
    for (const target of normCandidates) {
      if (
        target.replace(/\s+/g, "").length >= 4 &&
        inputSig === mathAndDigitSignature(target) &&
        levenshteinBounded(normInput, target, 1) <= 1
      ) {
        return "fuzzy";
      }
    }
  }
  return "wrong";
}

export function isClozeBlankAccepted(
  blank: ClozeBlankLike,
  input: string | undefined,
  options: { fuzzy?: boolean } = {}
): boolean {
  return judgeClozeBlank(blank, input, options) !== "wrong";
}

export function readClozeModePreference(
  defaultMode: ClozeReviewMode,
  storage?: Pick<Storage, "getItem"> | null
): ClozeReviewMode {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = target?.getItem(FLASHCARD_CLOZE_MODE_STORAGE_KEY);
    if (raw === "type" || raw === "reveal") return raw;
    return defaultMode;
  } catch {
    return defaultMode;
  }
}

export function writeClozeModePreference(
  mode: ClozeReviewMode,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    target?.setItem(FLASHCARD_CLOZE_MODE_STORAGE_KEY, mode);
  } catch {
    // localStorage 不可用时本次会话内仍生效
  }
}

export function readFuzzyClozePreference(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = target?.getItem(FLASHCARD_CLOZE_FUZZY_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    if (raw === "1" || raw === "true") return true;
    return true;
  } catch {
    return true;
  }
}

export function writeFuzzyClozePreference(
  enabled: boolean,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    target?.setItem(FLASHCARD_CLOZE_FUZZY_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // ignore
  }
}

export const MAX_CLOZE_GROUP = 6;
export function normalizeClozeGroup(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(MAX_CLOZE_GROUP, Math.max(1, Math.round(value)));
}
export interface ParsedClozeSegment {
  kind: "text" | "blank";
  text: string;
  answer?: string;
  placeholder?: string;
  group?: number;
}

/**
 * 解析填空标记，同时兼容：
 * - 分组语法：`{{c1::答案}}` / `{{c2::答案::提示}}`
 * - 既有语法：`{{blank:答案}}`（默认归入 c1）
 */
export function parseClozeTextSegments(input: string): ParsedClozeSegment[] {
  const pattern = /\{\{(?:c([1-6])::([^}]+)|blank:([^}]+))\}\}/gi;
  const out: ParsedClozeSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    if (match.index > cursor) {
      out.push({ kind: "text", text: input.slice(cursor, match.index) });
    }
    if (match[1] && match[2] !== undefined) {
      const group = normalizeClozeGroup(Number(match[1]));
      const parts = match[2].split("::");
      const answer = (parts[0] ?? "").trim();
      const placeholder = parts[1]?.trim() || "";
      if (answer) {
        out.push({ kind: "blank", text: answer, answer, placeholder, group });
      }
    } else if (match[3] !== undefined) {
      const answer = match[3].trim();
      if (answer) {
        out.push({ kind: "blank", text: answer, answer, placeholder: "", group: 1 });
      }
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < input.length) {
    out.push({ kind: "text", text: input.slice(cursor) });
  }
  return out;
}
export interface BlankNodeLike {
  type?: string;
  blankId?: string;
  answer?: string;
  placeholder?: string;
  alternativeAnswers?: string[];
  group?: number;
  children?: unknown[];
}
export interface ExtractedBlankInfo {
  blankId: string;
  answer: string;
  placeholder: string;
  alternativeAnswers: string[];
  group: number;
}
export function extractBlanksFromNodes(nodes: readonly unknown[]): ExtractedBlankInfo[] {
  const out: ExtractedBlankInfo[] = [];
  const walk = (list: readonly unknown[]) => {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const node = item as BlankNodeLike;
      if (node.type === "flashcard-blank" && typeof node.blankId === "string") {
        out.push({
          blankId: node.blankId,
          answer: typeof node.answer === "string" ? node.answer : "",
          placeholder: typeof node.placeholder === "string" ? node.placeholder : "",
          alternativeAnswers: Array.isArray(node.alternativeAnswers)
            ? node.alternativeAnswers.filter((v): v is string => typeof v === "string")
            : [],
          group: normalizeClozeGroup(node.group),
        });
      } else if (Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}
export function extractClozeGroupsFromNodes(nodes: readonly unknown[]): number[] {
  const groups = new Set<number>();
  for (const blank of extractBlanksFromNodes(nodes)) {
    groups.add(blank.group);
  }
  return [...groups].sort((a, b) => a - b);
}
export function extractActiveBlanksFromNodes(
  nodes: readonly unknown[],
  activeGroup?: number | null
): ExtractedBlankInfo[] {
  const all = extractBlanksFromNodes(nodes);
  if (activeGroup == null) return all;
  const g = normalizeClozeGroup(activeGroup);
  const filtered = all.filter(b => b.group === g);
  // 防御：如果旧卡/编辑后目标组已无空，则退回全部空避免不可作答
  return filtered.length > 0 ? filtered : all;
}
export function resolveActiveClozeGroup(
  nodes: readonly unknown[],
  group?: number | null
): number | undefined {
  if (group == null) return undefined;
  const normalized = normalizeClozeGroup(group);
  return extractClozeGroupsFromNodes(nodes).includes(normalized) ? normalized : undefined;
}

export function extractClozeGroup(data: unknown): number | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).clozeGroup;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return normalizeClozeGroup(raw);
}
