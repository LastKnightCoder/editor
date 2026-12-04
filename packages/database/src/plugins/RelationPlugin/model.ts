import { joinText } from "../../core/formula/budget";
import { defineFieldModel } from "../../model/field-model";
import type { RelationColumnConfig } from "@tau/shared/database-types";
import { RELATION_TYPE, relationIdsOf } from "../../core/relations";

/**
 * 关联列的 model：值为目标表行 id。纯数据层拿不到目标表，toText 输出 id；
 * 需要标题的消费方（如 MCP 导出）先按目标表把 id 换成标题再转文本。
 */
export const relationFieldModel = defineFieldModel<RelationColumnConfig>({
  type: RELATION_TYPE,
  toText: (value, _column, budget) => joinText(relationIdsOf(value), "、", budget),
});
