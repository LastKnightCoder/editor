import { defineFieldModel } from "../../model/field-model";
import type { LookupColumnConfig } from "@tau/shared/database-types";
import { formatScalar } from "../../core/formula";
import { LOOKUP_TYPE, isLookupCell, lookupValueType } from "../../core/relations";

/**
 * 引用列的 model：值不落库、只在投影中派生，toText 接收派生后的
 * { values, value, error? } 形态，算不出来时输出空串。
 */
export const lookupFieldModel = defineFieldModel<LookupColumnConfig>({
  type: LOOKUP_TYPE,
  valueType: column => lookupValueType(column),
  toScalar: value => (isLookupCell(value) ? value.value : null),
  toText: (value, column) => {
    if (!isLookupCell(value) || value.error) return "";
    return formatScalar(value.value, lookupValueType(column));
  },
});
