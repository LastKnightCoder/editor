import { v4 as uuid } from "uuid";
import { SELECT_COLORS } from "../../constants/select";
import type { SelectOption } from "../../types";
import { splitNames } from "../../core/textValues";

export interface OptionsConfig {
  options: SelectOption[];
  /** 选项 id 与名字相同（部分宿主表沿用名字作为值） */
  optionIdFromName?: boolean;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export const findOption = (config: Partial<OptionsConfig> | undefined, name: string) =>
  config?.options?.find(option => sameName(option.name, name));

/** 补上文本里出现、列里还没有的选项，颜色按新建选项的规则依次取 */
export function withNamedOptions(
  config: Partial<OptionsConfig> | undefined,
  names: readonly string[]
): OptionsConfig {
  const options = [...(config?.options ?? [])];
  for (const name of names) {
    if (!name || options.some(option => sameName(option.name, name))) continue;
    options.push({
      id: config?.optionIdFromName ? name : uuid(),
      name,
      color: SELECT_COLORS[(options.length + 1) % SELECT_COLORS.length],
    });
  }
  return { ...config, options };
}

export const namesInTexts = (texts: readonly string[], multiple: boolean) =>
  multiple ? texts.flatMap(splitNames) : texts.map(text => text.trim());
