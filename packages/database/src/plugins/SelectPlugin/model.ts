import { defineFieldModel } from "../../model/field-model";
import type { SelectOption } from "../../types";
import { findOption, namesInTexts, withNamedOptions } from "./textOptions";

export const selectFieldModel = defineFieldModel<{ options: SelectOption[] }>({
  type: "select",
  afterLoad: (value, config, budget) =>
    config?.options?.find(option => {
      budget?.consume();
      return option.id === value;
    })?.id ?? null,
  valueType: "text",
  toText: (value, column, budget) => {
    if (typeof value !== "string" || !value) return "";
    const option = column.config?.options?.find(opt => {
      budget?.consume();
      return opt.id === value;
    });
    return option ? option.name : value;
  },
  toScalar: (value, column, budget) =>
    column.config?.options?.find(option => {
      budget?.consume();
      return option.id === value;
    })?.name ?? null,
  fromText: (text, column) => findOption(column.config, text)?.id,
  withTextOptions: (texts, column) => withNamedOptions(column.config, namesInTexts(texts, false)),
});
