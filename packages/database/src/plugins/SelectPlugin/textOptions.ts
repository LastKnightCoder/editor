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
  const known = new Set(options.map(option => option.name.trim().toLowerCase()));
  for (const name of names) {
    const key = name.trim().toLowerCase();
    if (!name || known.has(key)) continue;
    known.add(key);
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

/** 只撤回导入添加且仍未被修改、使用的选项，保留之后的配置编辑 */
export function revertImportedOptions(
  current: unknown,
  before: unknown,
  after: unknown,
  usedIds: ReadonlySet<string>
): unknown {
  const previous = (before as Partial<OptionsConfig> | undefined)?.options ?? [];
  const imported = (after as Partial<OptionsConfig> | undefined)?.options ?? [];
  const previousIds = new Set(previous.map(option => option.id));
  const added = new Map(
    imported.filter(option => !previousIds.has(option.id)).map(option => [option.id, option])
  );
  const config = current as Partial<OptionsConfig> | undefined;
  const options = (config?.options ?? []).filter(option => {
    const addedOption = added.get(option.id);
    return (
      !addedOption ||
      usedIds.has(option.id) ||
      JSON.stringify(option) !== JSON.stringify(addedOption)
    );
  });
  if (
    JSON.stringify(current) === JSON.stringify(after) &&
    !options.some(option => added.has(option.id))
  )
    return before;
  return { ...config, options };
}
