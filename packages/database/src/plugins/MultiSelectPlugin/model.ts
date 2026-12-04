import { joinText } from "../../core/formula/budget";
import { defineFieldModel } from "../../model/field-model";
import type { SelectOption } from "../../types";
import { splitNames } from "../../core/textValues";
import { findOption, namesInTexts, withNamedOptions } from "../SelectPlugin/textOptions";

export const multiSelectFieldModel = defineFieldModel<{ options: SelectOption[] }>({
  type: "multiSelect",
  afterLoad: (value, config, budget) =>
    Array.isArray(value)
      ? value.filter(id =>
          config?.options?.some(option => {
            budget?.consume();
            return option.id === id;
          })
        )
      : [],
  valueType: "text",
  toText: (value, column, budget) => {
    if (!Array.isArray(value)) return "";
    const names = value
      .map(id => {
        if (typeof id !== "string" || !id) return "";
        const option = column.config?.options?.find(opt => {
          budget?.consume();
          return opt.id === id;
        });
        return option ? option.name : id;
      })
      .filter(Boolean);
    return joinText(names, "、", budget);
  },
  toScalar: (value, column, budget) => {
    if (!Array.isArray(value)) return null;
    const names = value
      .map(
        id =>
          column.config?.options?.find(option => {
            budget?.consume();
            return option.id === id;
          })?.name
      )
      .filter(Boolean);
    return names.length ? joinText(names as string[], ", ", budget) : null;
  },
  fromText: (text, column) => {
    const ids = splitNames(text).map(name => findOption(column.config, name)?.id);
    return ids.every(Boolean) ? [...new Set(ids as string[])] : undefined;
  },
  withTextOptions: (texts, column) => withNamedOptions(column.config, namesInTexts(texts, true)),
});
