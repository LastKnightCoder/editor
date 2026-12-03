import { formulaFunctionDocs } from "./catalog";
import { databaseFallbackT, type DatabaseT } from "../../databaseMessages";
/**
 * 「用一句话描述 → 公式」：提示词、解析与校验。
 * 模型可直接输出自然公式表达式（推荐）或兼容旧版 JSON AST；输出经统一解析器与类型检查后回填。
 */

import type { FormulaAssistMessage } from "../../DatabaseHostContext";
import type PluginManager from "../../PluginManager";
import type { ColumnDef, RowData, SelectOption } from "../../types";
import {
  columnRefText,
  createFormulaContext,
  exprToSource,
  parseFormula,
  parseIsoDateToLocalMs,
  validateFormula,
  MAX_DEPTH,
  type Expr,
  type FormulaScope,
  type ValueType,
} from "../../core/formula";
import { checkFormula } from "./check";

const TYPE_NAMES: Record<ValueType | "select", string> = {
  number: "数字",
  text: "文本",
  select: "单选",
  boolean: "复选框",
  date: "日期",
};

const FUNCTION_SUMMARY = formulaFunctionDocs(databaseFallbackT)
  .map(doc => `- ${doc.signature}：${doc.description}`)
  .join("\n");

const SYNTAX_GUIDE = `公式语法：
- 引用列必须用方括号包住列标题，例如 [截止日期]、[单价]。
- 运算符：+ - * /、> >= < <= == !=、&& || !（也支持 and / or / not）。
- 字符串用双引号；日期字面量写 "YYYY-MM-DD"；布尔为 true / false；空值为 null。
- 单选列按选项名（文本）比较，复选框写 [已完成] == true 或 [已完成] != true。
- 表尾公式中，对整列汇总写 sum([列]) / avg([列]) / median([列]) / min([列]) / max([列]) / countAll([列]) / countNonEmpty([列]) / countEmpty([列]) / unique([列])。

可用函数：
${FUNCTION_SUMMARY}`;

const OUTPUT_RULE = `只输出一个 JSON 对象 {"formula": "公式字符串"}，不要解释，不要 Markdown 代码块。
示例：
「距离截止日期还有几天」→ {"formula":"dateDiff(today(), [截止日期], \\"day\\")"}
「金额超过 500 显示高，否则低」→ {"formula":"if([金额] > 500, \\"高\\", \\"低\\")"}`;

export interface AssistInput {
  prompt: string;
  scope: FormulaScope;
  columns: ColumnDef[];
  usable: ColumnDef[];
  rows: RowData[];
  plugins: PluginManager;
  selfColumnId?: string;
  t?: DatabaseT;
  ask: (messages: FormulaAssistMessage[]) => Promise<string>;
}

export type AssistResult =
  | { ok: true; source: string; expr: Expr }
  | { ok: false; message: string };

function familyOfColumn(
  column: ColumnDef,
  plugins: PluginManager,
  resolveType: (id: string) => ValueType | undefined
): ValueType | "select" | undefined {
  if (plugins.hasCapability(column.type, "singleOption")) return "select";
  return resolveType(column.id);
}

export function buildSystemPrompt(
  scope: FormulaScope,
  usable: ColumnDef[],
  columns: ColumnDef[],
  plugins: PluginManager
): string {
  const ctx = createFormulaContext(columns, plugins);
  const lines = usable.map(column => {
    const family = familyOfColumn(column, plugins, id => ctx.resolveColumn(id)?.valueType);
    const options =
      family === "select"
        ? ((column.config as { options?: SelectOption[] } | undefined)?.options ?? [])
            .map(option => option.name)
            .join("、")
        : "";
    const type = family ? TYPE_NAMES[family] : "其他（只能计数）";
    const ref = columnRefText(column, columns);
    return `- 引用=${ref} id=${column.id} 类型=${type}${options ? ` 选项=${options}` : ""}`;
  });
  const scopeText =
    scope === "row"
      ? "当前是单行公式：每行算出一个值，直接引用 [列名]，不能使用表尾汇总函数。"
      : "当前是表尾公式：必须先用 sum([列名]) 等汇总函数对列聚合，再做四则/取整/逻辑计算。";

  return [
    "你把用户的一句话描述转成数据库公式。",
    SYNTAX_GUIDE,
    scopeText,
    `可用的列：\n${lines.join("\n")}`,
    OUTPUT_RULE,
  ].join("\n\n");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 兼容模型输出 {"formula":"..."}、旧格式 {"expr":{...}} 或纯公式文本 */
export function parseAssistOutput(
  text: string
): { kind: "source"; source: string } | { kind: "expr"; expr: unknown } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^```(?:json|text|formula)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof parsed.formula === "string" && parsed.formula.trim()) {
        return { kind: "source", source: parsed.formula.trim() };
      }
      if ("expr" in parsed && isRecord(parsed.expr)) {
        return { kind: "expr", expr: parsed.expr };
      }
      if (typeof parsed.kind === "string") {
        return { kind: "expr", expr: parsed };
      }
    } catch {
      // 不是合法 JSON，下方按纯公式文本兜底
    }
  }
  const firstLine = cleaned
    .split("\n")
    .map(line => line.trim())
    .find(Boolean);
  return firstLine ? { kind: "source", source: firstLine } : null;
}

/** 兼容旧版 JSON AST 里的列名代替 id 与日期字符串字面量 */
export function normalizeAssistExpr(
  input: unknown,
  columns: ColumnDef[],
  resolveType: (columnId: string) => ValueType | undefined
): unknown {
  const idOf = (ref: unknown) => {
    if (typeof ref !== "string") return ref;
    if (columns.some(column => column.id === ref)) return ref;
    return columns.find(column => column.title === ref)?.id ?? ref;
  };
  const isDateColumn = (node: unknown) =>
    isRecord(node) && node.kind === "column" && resolveType(String(node.columnId)) === "date";
  const toDate = (node: unknown) => {
    if (!isRecord(node) || node.kind !== "literal" || typeof node.value !== "string") return node;
    const ms = parseIsoDateToLocalMs(node.value);
    return ms === null ? node : { kind: "literal", value: ms };
  };

  const visit = (node: unknown, depth = 0): unknown => {
    if (!isRecord(node) || depth > MAX_DEPTH) return node;
    const child = (value: unknown) => visit(value, depth + 1);
    if (node.kind === "column") return { ...node, columnId: idOf(node.columnId) };
    if (node.kind === "aggregate") return { ...node, columnId: idOf(node.columnId) };
    if (node.kind === "binary")
      return { ...node, left: child(node.left), right: child(node.right) };
    if (node.kind === "compare") {
      const left = child(node.left);
      const right = child(node.right);
      return {
        ...node,
        left: isDateColumn(right) ? toDate(left) : left,
        right: isDateColumn(left) ? toDate(right) : right,
      };
    }
    if (node.kind === "logic" && Array.isArray(node.operands))
      return { ...node, operands: node.operands.map(child) };
    if (node.kind === "not" || node.kind === "empty")
      return { ...node, operand: child(node.operand) };
    if (node.kind === "if")
      return { ...node, test: child(node.test), then: child(node.then), else: child(node.else) };
    if (node.kind === "concat" && Array.isArray(node.parts))
      return { ...node, parts: node.parts.map(child) };
    if (node.kind === "call" && Array.isArray(node.args))
      return { ...node, args: node.args.map(child) };
    return node;
  };

  return visit(input);
}

export async function generateFormula(input: AssistInput): Promise<AssistResult> {
  const t = input.t ?? databaseFallbackT;
  const ctx = createFormulaContext(input.columns, input.plugins);
  const messages: FormulaAssistMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt(input.scope, input.usable, input.columns, input.plugins),
    },
    { role: "user", content: input.prompt.trim() },
  ];

  const attempt = async (list: FormulaAssistMessage[]) => {
    const raw = await input.ask(list);
    const parsed = parseAssistOutput(raw);
    if (!parsed) return { ok: false as const, raw, reason: "返回内容不是有效公式" };

    let source: string;
    if (parsed.kind === "expr") {
      const normalized = normalizeAssistExpr(
        parsed.expr,
        input.columns,
        id => ctx.resolveColumn(id)?.valueType
      );
      const valid = validateFormula(normalized, ctx, input.scope);
      if (!valid.ok) return { ok: false as const, raw, reason: valid.error.code };
      source = exprToSource(normalized as Expr, input.columns, ctx);
    } else {
      source = parsed.source;
    }
    const result = parseFormula(source, input.columns, input.scope, ctx);
    if (!result.ok) return { ok: false as const, raw, reason: "syntax" };
    const expr = result.expr;

    const check = checkFormula(
      expr,
      input.scope,
      input.columns,
      input.rows,
      input.plugins,
      input.selfColumnId
    );
    if (!check.ok) return { ok: false as const, raw, reason: check.code };
    return { ok: true as const, source, expr };
  };

  try {
    const first = await attempt(messages);
    if (first.ok) return first;
    const second = await attempt([
      ...messages,
      { role: "assistant", content: first.raw },
      {
        role: "user",
        content: `这个公式不可用（${first.reason}）。请只输出合法的 {"formula":"..."} JSON。`,
      },
    ]);
    return second.ok ? second : { ok: false, message: t("formula.assist.unusable") };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message ? error.message : t("formula.assist.failed"),
    };
  }
}
