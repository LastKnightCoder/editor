/**
 * 闪卡选择题选项洗牌与本地偏好（桌面端与移动端共用）。
 *
 * 自动规则：
 * 1. 任一选项含字母交叉引用（如「A 和 B」「Both A and C」）→ 整题保持原序，避免字母指代错乱；
 * 2. 汇总类选项（如「以上皆是」「以上都不对」「All of the above」）→ 固定在末尾，其余选项照常洗牌。
 */

export interface ChoiceOptionLike {
  id: string;
  label: string;
}

export const FLASHCARD_SHUFFLE_OPTIONS_STORAGE_KEY = "tau-flashcard-shuffle-options";

const LEADING_OPTION_PREFIX_RE = /^\s*[（(]?[A-F][)）.\、:：]\s*/i;
const TRAILING_PUNCTUATION_RE = /[。．.!！;；:：\s]+$/g;

const PINNED_BOTTOM_PATTERNS: readonly RegExp[] = [
  /^(?:以上|上述|上面|前述)(?:各项|各項|选项|選項|说法|說法|陈述|陳述|描述|内容|內容|几个|幾個|几项|幾項)?(?:都|均|全|全部|皆|无一|無一)?(?:是|对|對|正确|正確|成立|不对|不對|不正确|不正確|错误|錯誤|非|不是|无|無|不包含|不成立|符合|不符合|适用|適用|不适用|不適用|可以|不可以|有效|無效|无效|属于|屬於|不属于|不屬於)/,
  /^(?:以上|上述|上面|前述)(?:全部|所有|皆是|都是|皆非|均非|均是|全对|全對|全错|全錯|皆正确|皆正確|均正确|均正確|皆错误|皆錯誤|均错误|均錯誤|都不对|都不對|均不对|均不對|均不是|都不是|均无|均無|皆无|皆無|无一正确|無一正確|皆为|皆為)/,
  /^(?:全部|所有选项|所有選項)(?:正确|正確|错误|錯誤|都对|都對|都不对|都不對|皆是|都是|均是|均非|皆非)$/,
  /^(?:均|皆)(?:正确|正確|错误|錯誤|是|非|不对|不對|不是)$/,
  /^(?:all|none|both|neither)\s+of\s+the\s+(?:above|preceding|previous|options?|choices?)\b/i,
  /^(?:all|none)\s+(?:the\s+)?(?:above|options?|choices?)(?:\s+(?:are|is)?\s*(?:correct|true|false|incorrect|wrong|apply))?$/i,
];

const LETTER_REF_PATTERNS: readonly RegExp[] = [
  /(?:选项|選項|答案|第)\s*([A-F])(?=$|[^A-Za-z0-9+#])/i,
  /\b(?:options?|choices?)\s+([A-F])\b/i,
  /(?:^|[^A-Za-z0-9])([A-F])\s*(?:和|与|與|及|或|、)\s*([A-F])(?=$|[^A-Za-z0-9+#])/,
  /(?:^|[^A-Za-z0-9])(?:仅|僅|只有|选|選|除)\s*([A-F])(?=$|[^A-Za-z0-9+#])/,
  /(?:^|[^A-Za-z0-9])([A-F])\s*(?:正确|正確|错误|錯誤|不对|不對|成立|不成立)/,
  /\b(?:both|only|neither|either)\s+([A-F])\s+(?:and|&|or|nor)\s+([A-F])\b/i,
  /(?:^|[^A-Za-z0-9])([A-F])(?:\s*,\s*[A-F])*\s*(?:&|\band\b|\bor\b|\bnor\b)\s*([A-F])(?=$|[^A-Za-z0-9+#])/,
];

function stripLeadingPrefix(label: string): string {
  return label.trim().replace(LEADING_OPTION_PREFIX_RE, "").trim();
}

/** 汇总类选项（如「以上皆是」「None of the above」）应固定留在选项末尾。 */
export function isPinnedBottomOption(label: string): boolean {
  const normalized = stripLeadingPrefix(label).replace(TRAILING_PUNCTUATION_RE, "");
  if (!normalized) return false;
  return PINNED_BOTTOM_PATTERNS.some(pattern => pattern.test(normalized));
}

/** 任一选项显式引用了当前题目的选项字母（如「A 和 B」「Both A and C」），整题应保持原序。 */
export function hasOptionLetterReference(options: readonly ChoiceOptionLike[]): boolean {
  const maxIndex = Math.min(options.length, 6) - 1;
  if (maxIndex < 1) return false;

  const isInOptionRange = (letter: string): boolean => {
    const code = letter.toUpperCase().charCodeAt(0) - 65;
    return code >= 0 && code <= maxIndex;
  };

  for (const option of options) {
    const text = stripLeadingPrefix(option.label);
    if (!text) continue;
    for (const pattern of LETTER_REF_PATTERNS) {
      const match = pattern.exec(text);
      if (!match) continue;
      const letters = match.slice(1).filter((part): part is string => Boolean(part));
      if (letters.length > 0 && letters.every(isInOptionRange)) {
        return true;
      }
    }
  }
  return false;
}

/** 计算单次展示的洗牌选项 ID 序列（含交叉引用跳过与汇总项钉底）。 */
export function computeShuffledOptionIds(
  options: readonly ChoiceOptionLike[],
  random: () => number = Math.random
): string[] {
  if (options.length <= 1 || hasOptionLetterReference(options)) {
    return options.map(option => option.id);
  }

  const movable: ChoiceOptionLike[] = [];
  const pinned: ChoiceOptionLike[] = [];
  for (const option of options) {
    if (isPinnedBottomOption(option.label)) pinned.push(option);
    else movable.push(option);
  }

  if (movable.length <= 1) {
    return [...movable, ...pinned].map(option => option.id);
  }

  for (let i = movable.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [movable[i], movable[j]] = [movable[j], movable[i]];
  }

  return [...movable, ...pinned].map(option => option.id);
}

/**
 * 按既定 ID 序列映射当前选项列表：
 * - orderedIds 为 null 时保持录入原序；
 * - 复习中途编辑卡片增删改选项时，保留已有选项位置并将新增项并入（汇总项仍在末尾）。
 */
export function resolveDisplayOptions<T extends ChoiceOptionLike>(
  options: readonly T[],
  orderedIds: readonly string[] | null
): T[] {
  if (!orderedIds) return [...options];
  const byId = new Map(options.map(option => [option.id, option]));
  const seen = new Set<string>();
  const ordered: T[] = [];

  for (const id of orderedIds) {
    const found = byId.get(id);
    if (found && !seen.has(id)) {
      seen.add(id);
      ordered.push(found);
    }
  }

  const addedMovable: T[] = [];
  const addedPinned: T[] = [];
  for (const option of options) {
    if (seen.has(option.id)) continue;
    if (isPinnedBottomOption(option.label)) addedPinned.push(option);
    else addedMovable.push(option);
  }

  if (addedMovable.length === 0 && addedPinned.length === 0) {
    return ordered;
  }

  const existingMovable = ordered.filter(option => !isPinnedBottomOption(option.label));
  const existingPinned = ordered.filter(option => isPinnedBottomOption(option.label));
  return [...existingMovable, ...addedMovable, ...existingPinned, ...addedPinned];
}

export function readShuffleOptionsPreference(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = target?.getItem(FLASHCARD_SHUFFLE_OPTIONS_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    if (raw === "1" || raw === "true") return true;
    return true;
  } catch {
    return true;
  }
}

export function writeShuffleOptionsPreference(
  enabled: boolean,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    target?.setItem(FLASHCARD_SHUFFLE_OPTIONS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // localStorage 不可用时本次会话内仍生效
  }
}
