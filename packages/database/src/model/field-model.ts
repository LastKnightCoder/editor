import type { FormulaBudget } from "../core/formula/budget";
import type { Scalar, ValueType } from "../core/formula/types";
import type { CellValue, ColumnDef } from "../types";

/** 字段的纯数据部分：零 React / DOM 依赖，主进程与 MCP 可直接使用 */
export interface DatabaseFieldModel<TConfig = unknown> {
  type: string;
  /** 存储值的加载归一化，与 UI 插件共用。 */
  afterLoad?(value: CellValue, config: TConfig | undefined, budget?: FormulaBudget): CellValue;
  /** 单元格值转纯文本（用于 Markdown/AI/搜索）；空值返回 "" */
  toText(value: CellValue, column: ColumnDef<TConfig>, budget?: FormulaBudget): string;
  /** 单元格引用的正文 id（每次出现计一次）；不引用资源的字段不声明 */
  contentRefs?(value: CellValue, column: ColumnDef<TConfig>): number[];
  /** 沿用资源声明；路径相对于 { value: 单元格值 }，例如 value[].url。 */
  resources?: readonly ContentResourceSpec[];
  valueType?: ValueType | ((column: ColumnDef<TConfig>) => ValueType | undefined);
  toScalar?(value: CellValue, column: ColumnDef<TConfig>, budget?: FormulaBudget): Scalar;
  /**
   * 文本 → 单元格值（粘贴、导入用）。传入的文本保留首尾空白，空值由调用方处理；
   * 转换不了返回 undefined。不声明的字段不接受粘贴与导入。
   */
  fromText?(text: string, column: ColumnDef<TConfig>): CellValue | undefined;
  /** 写入这些文本前补齐列配置（如单选新建选项）；返回新配置，无需改动时原样返回 */
  withTextOptions?(texts: readonly string[], column: ColumnDef<TConfig>): unknown;
}

export function defineFieldModel<T>(model: DatabaseFieldModel<T>): DatabaseFieldModel<T> {
  if (model.resources) assertContentResourceSpecs(model.resources);
  return Object.freeze(model);
}
import {
  assertContentResourceSpecs,
  type ContentResourceSpec,
} from "@tau/db-schema/content-resources";
