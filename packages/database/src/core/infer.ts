import { type RawCell, type CellInput, isCopiedCell, rawToText } from "./cells";
import { parseBooleanText, parseDateText, parseNumberText } from "./textValues";
import { withNamedOptions } from "../plugins/SelectPlugin/textOptions";

export interface InferredField {
  type: string;
  config?: unknown;
}

/** 九成以上的值能转成同一种类型才采用 */
const THRESHOLD = 0.9;
/** 不同值不超过这个数且有重复时推断为单选 */
const SELECT_LIMIT = 12;
const SELECT_NAME_LENGTH = 24;

/** 编号类的数字按文本：13 位以上，或带前导 0 */
const looksLikeCode = (text: string) => /^\d{13,}$/.test(text) || /^0\d+$/.test(text);
const isUrl = (text: string) => /^(https?:\/\/|www\.)\S+$/i.test(text);

/**
 * 按一列的值推断字段类型：布尔 → 数字 → 日期 → 链接 → 单选 → 文本。
 * 空值不计入；全空的列为文本。
 */
export function inferField(cells: readonly CellInput[]): InferredField {
  const filled = cells
    .map(cell => (isCopiedCell(cell) ? cell.text : cell))
    .filter(
      (cell): cell is Exclude<RawCell, null> =>
        cell !== null && !(typeof cell === "string" && !cell.trim())
    );
  if (!filled.length) return { type: "text" };
  const share = (test: (cell: Exclude<RawCell, null>) => boolean) =>
    filled.filter(test).length / filled.length >= THRESHOLD;
  const texts = filled.map(rawToText);

  const onlyDigits01 = texts.every(text => text === "0" || text === "1");
  if (
    !onlyDigits01 &&
    share(cell => typeof cell === "boolean" || parseBooleanText(rawToText(cell)) !== undefined)
  )
    return { type: "checkbox" };
  if (
    share(cell => {
      if (typeof cell === "number") return true;
      const text = rawToText(cell);
      return !looksLikeCode(text) && parseNumberText(text) !== undefined;
    })
  )
    return { type: "number" };
  if (
    share(
      cell =>
        typeof cell === "object" ||
        (typeof cell === "string" && parseNumberText(cell) === undefined && !!parseDateText(cell))
    )
  ) {
    const showTime = filled.some(
      cell =>
        (typeof cell === "object" &&
          (new Date(cell.date).getHours() || new Date(cell.date).getMinutes())) ||
        (typeof cell === "string" && parseDateText(cell)?.hasTime)
    );
    return { type: "date", config: showTime ? { showTime: true } : {} };
  }
  if (share(cell => isUrl(rawToText(cell)))) return { type: "link" };
  const distinct = [...new Set(texts)];
  if (
    distinct.length <= SELECT_LIMIT &&
    distinct.length < texts.length &&
    distinct.every(text => text.length <= SELECT_NAME_LENGTH && !text.includes("\n"))
  )
    return { type: "select", config: withNamedOptions(undefined, distinct) };
  return { type: "text" };
}
