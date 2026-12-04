import { defineFieldModel } from "../../model/field-model";

export const linkFieldModel = defineFieldModel({
  type: "link",
  afterLoad: value => (value == null ? null : String(value).trim() || null),
  valueType: "text",
  toText: value => (value === null || value === undefined ? "" : String(value)),
  fromText: text => text,
});
