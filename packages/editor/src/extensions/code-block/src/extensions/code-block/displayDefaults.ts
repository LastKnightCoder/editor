import { useMemo, useSyncExternalStore } from "react";
import type { Editor } from "slate";
import { createServiceId } from "@tau/shared/service-contract";
import { useOptionalService } from "@tau/editor/api";
import { DEFAULT_CODE_BLOCK_DISPLAY, type CodeBlockDisplayDefaults } from "../../types";

/**
 * 可订阅的默认值来源：宿主设置能在运行时修改时用它，代码块随之刷新。
 * `get` 必须在值未变时返回同一个引用（useSyncExternalStore 的约定）。
 */
export interface CodeBlockDisplaySource {
  get: () => CodeBlockDisplayDefaults | undefined;
  subscribe: (listener: () => void) => () => void;
}

/** 代码块显示默认值：固定值，或可订阅的来源 */
export type CodeBlockDisplayOption = CodeBlockDisplayDefaults | CodeBlockDisplaySource;

export const ICodeBlockDisplay = createServiceId<CodeBlockDisplayOption>("codeBlockDisplay");

const isSource = (option: CodeBlockDisplayOption): option is CodeBlockDisplaySource =>
  typeof (option as CodeBlockDisplaySource).subscribe === "function";

const readOption = (option: CodeBlockDisplayOption | undefined): CodeBlockDisplayDefaults => {
  if (!option) return DEFAULT_CODE_BLOCK_DISPLAY;
  return isSource(option) ? (option.get() ?? DEFAULT_CODE_BLOCK_DISPLAY) : option;
};

const noopSubscribe = () => () => {
  // 固定值不会变化，没有可退订的来源
};

/** 读取当前编辑器作用域的显示默认值；来源变化时重渲染 */
export function useCodeBlockDisplayDefaults(): CodeBlockDisplayDefaults {
  const option = useOptionalService(ICodeBlockDisplay);
  const [subscribe, getSnapshot] = useMemo(() => {
    if (option && isSource(option)) return [option.subscribe, option.get] as const;
    return [noopSubscribe, () => readOption(option)] as const;
  }, [option]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot) ?? DEFAULT_CODE_BLOCK_DISPLAY;
}

/** 命令与菜单在执行时读取默认值，不订阅变化 */
export function readCodeBlockDisplayDefaults(editor: Editor): CodeBlockDisplayDefaults {
  return readOption(editor.tryGetService?.(ICodeBlockDisplay));
}
