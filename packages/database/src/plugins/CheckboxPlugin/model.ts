import { parseBooleanText } from "../../core/textValues";
import { defineFieldModel } from "../../model/field-model";

export const checkboxFieldModel = defineFieldModel({
  type: "checkbox",
  afterLoad: value => Boolean(value),
  valueType: "boolean",
  toText: value => (value === null || value === undefined ? "" : value ? "是" : "否"),
  fromText: text => parseBooleanText(text),
});
