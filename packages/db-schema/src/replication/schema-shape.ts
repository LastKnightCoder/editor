import type { ColumnDefinition } from "./profile";
import { compareText } from "./value";

interface Token {
  text: string;
  kind: "word" | "quoted" | "literal" | "symbol";
}
const lower = (value: string) => value.replace(/[A-Z]/g, character => character.toLowerCase());

function tokens(sql: string): Token[] {
  const result: Token[] = [];
  for (let index = 0; index < sql.length;) {
    const character = sql[index];
    if (!character) break;
    if (/\s/.test(character)) {
      index++;
      continue;
    }
    if (sql.startsWith("--", index)) {
      const end = sql.indexOf("\n", index + 2);
      index = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", index)) {
      const end = sql.indexOf("*/", index + 2);
      if (end < 0) throw new Error("SQL 注释没有结束");
      index = end + 2;
      continue;
    }
    if (
      character === "'" ||
      character === '"' ||
      character.charCodeAt(0) === 96 ||
      character === "["
    ) {
      const start = index++,
        end = character === "[" ? "]" : character;
      let text = "",
        closed = false;
      while (index < sql.length) {
        const current = sql[index++];
        if (current === end) {
          if (character !== "[" && sql[index] === end) {
            text += end;
            index++;
          } else {
            closed = true;
            break;
          }
        } else text += current;
      }
      if (!closed) throw new Error("SQL 引号没有结束");
      result.push(
        character === "'"
          ? { kind: "literal", text: sql.slice(start, index) }
          : { kind: "quoted", text }
      );
      continue;
    }
    const number = sql
      .slice(index)
      .match(/^(?:0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/)?.[0];
    if (number) {
      result.push({ kind: "word", text: number });
      index += number.length;
      continue;
    }
    if (/[a-zA-Z_$\u0080-\uffff]/.test(character)) {
      const start = index++;
      while (index < sql.length && /[a-zA-Z0-9_$\u0080-\uffff]/.test(sql[index] ?? "")) index++;
      result.push({ kind: "word", text: sql.slice(start, index) });
    } else {
      result.push({ kind: "symbol", text: character });
      index++;
    }
  }
  return result;
}

const quotedKeywords = new Set([
  "true",
  "false",
  "null",
  "current_date",
  "current_time",
  "current_timestamp",
]);
function normalized(input: readonly Token[], identifiers: ReadonlySet<string>): string[] {
  return input.map(token => {
    if (token.kind === "word") return lower(token.text);
    if (token.kind !== "quoted") return token.text;
    const value = lower(token.text);
    return identifiers.has(value) && !quotedKeywords.has(value)
      ? value
      : "identifier:" + JSON.stringify(token.text);
  });
}

export function canonicalSql(sql: string, known: readonly string[] = []): readonly string[] {
  return normalized(tokens(sql), new Set(known.map(lower)));
}

/** 可空性与默认值由 catalog 描述，这里只保留其余约束及存储选项。 */
export function canonicalTableSql(
  sql: string,
  columns: readonly ColumnDefinition[],
  known: readonly string[]
): unknown {
  const input = tokens(sql),
    start = input.findIndex(token => token.kind === "symbol" && token.text === "(");
  if (
    lower(input[0]?.text ?? "") !== "create" ||
    lower(input[1]?.text ?? "") !== "table" ||
    start < 0
  )
    throw new Error("复制仅接纳普通建表定义");
  const identifiers = new Set([...known, ...columns.map(column => column.name)].map(lower));
  const names = new Set(columns.map(column => lower(column.name)));
  const items: Token[][] = [];
  let current: Token[] = [],
    depth = 1,
    end = -1;
  for (let index = start + 1; index < input.length; index++) {
    const token = input[index];
    if (!token) break;
    if (token.kind === "symbol" && token.text === "(") depth++;
    if (token.kind === "symbol" && token.text === ")") {
      depth--;
      if (!depth) {
        items.push(current);
        end = index;
        break;
      }
    }
    if (token.kind === "symbol" && token.text === "," && depth === 1) {
      items.push(current);
      current = [];
    } else current.push(token);
  }
  if (end < 0 || items.some(item => !item.length)) throw new Error("复制建表定义不完整");
  const suffix = normalized(input.slice(end + 1), identifiers).filter(token => token !== ";");
  if (suffix.some(token => !["without", "rowid", "strict", ","].includes(token)))
    throw new Error("复制建表定义含有未知后缀");
  const declarations = items
    .map(item => {
      const first = item[0];
      const reserved =
        first?.kind === "word" &&
        ["constraint", "primary", "foreign", "check", "unique"].includes(lower(first.text));
      const isColumn = first && !reserved && names.has(lower(first.text));
      if (!isColumn) return normalized(item, identifiers);
      const output: Token[] = [];
      let depth = 0;
      for (let index = 0; index < item.length; index++) {
        const token = item[index];
        if (!token) break;
        if (
          !depth &&
          token.kind === "word" &&
          lower(token.text) === "not" &&
          lower(item[index + 1]?.text ?? "") === "null"
        ) {
          index++;
          continue;
        }
        if (!depth && token.kind === "word" && lower(token.text) === "default") {
          const next = item[++index];
          if (!next) throw new Error("复制列默认值不完整");
          if (next.text === "(" && next.kind === "symbol") {
            let nested = 1;
            while (nested && ++index < item.length) {
              if (item[index]?.kind === "symbol" && item[index]?.text === "(") nested++;
              if (item[index]?.kind === "symbol" && item[index]?.text === ")") nested--;
            }
            if (nested) throw new Error("复制列默认表达式不完整");
          } else if (
            next.text === "+" ||
            next.text === "-" ||
            (lower(next.text) === "x" && item[index + 1]?.kind === "literal")
          )
            index++;
          continue;
        }
        if (token.kind === "symbol" && token.text === "(") depth++;
        if (token.kind === "symbol" && token.text === ")") depth--;
        output.push(token);
      }
      return normalized(output, identifiers);
    })
    .sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right)));
  return { declarations, suffix };
}
