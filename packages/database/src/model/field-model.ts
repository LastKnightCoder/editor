import type { Scalar, ValueType } from "../core/formula/types";
import type { CellValue, ColumnDef } from "../types";
import { mapJsonPath } from "@tau/db-schema/replication";

/** 字段的纯数据部分：零 React / DOM 依赖，主进程与 MCP 可直接使用 */
export interface DatabaseFieldModel<TConfig = unknown> {
  type: string;
  /** 单元格值转纯文本（用于 Markdown/AI/搜索）；空值返回 "" */
  toText(value: CellValue, column: ColumnDef<TConfig>): string;
  /** 单元格引用的正文 id（每次出现计一次）；不引用资源的字段不声明 */
  contentRefs?(value: CellValue, column: ColumnDef<TConfig>): number[];
  /** 引用路径相对于 { value: 单元格值 }，同时生成计数方法并供复制转换。 */
  contentRefPaths?: readonly (readonly string[])[];
  /** 沿用资源声明；路径相对于 { value: 单元格值 }，例如 value[].url。 */
  resources?: readonly ContentResourceSpec[];
  valueType?: ValueType | ((column: ColumnDef<TConfig>) => ValueType | undefined);
  toScalar?(value: CellValue, column: ColumnDef<TConfig>): Scalar;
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
  if (model.contentRefPaths) {
    if (
      model.contentRefs ||
      !model.contentRefPaths.length ||
      model.contentRefPaths.some(
        path =>
          path[0] !== "value" || path.length < 2 || path.some(part => typeof part !== "string")
      )
    )
      throw new Error("正文引用路径无效或重复声明计数方法");
    const paths = Object.freeze(model.contentRefPaths.map(path => Object.freeze([...path])));
    return Object.freeze({
      ...model,
      contentRefPaths: paths,
      contentRefs(value: CellValue) {
        const ids: number[] = [];
        for (const path of paths)
          mapJsonPath(
            { value },
            path,
            item => {
              if (typeof item === "number" && Number.isInteger(item) && item > 0) ids.push(item);
              return item;
            },
            false
          );
        return ids;
      },
    });
  }
  return Object.freeze(model);
}
import {
  assertContentResourceSpecs,
  type ContentResourceSpec,
} from "@tau/db-schema/content-resources";
