import type { Descendant } from "slate";

export interface CodeStepElement {
  type: "code-step";
  code: string;
  title?: string;
  highlightLines?: string;
  collabId?: string;
  children: Descendant[];
}

export interface CodeBlockV2Element extends Omit<
  CodeBlockElement,
  "code" | "magicMove" | "highlightLines" | "isFold" | "foldHeight" | "children"
> {
  children: CodeStepElement[];
}

export interface CodeBlockMagicMoveStep {
  id: string;
  title?: string;
  code: string;
  highlightLines?: string;
}

export interface CodeBlockMagicMove {
  v: 1;
  activeStep: number;
  steps: CodeBlockMagicMoveStep[];
}

export interface CodeBlockElement {
  type: "code-block";
  language: string;
  code?: string;
  uuid: string;
  magicMove?: CodeBlockMagicMove;
  highlightLines?: string;
  /** 标题栏显示的文件名 */
  filename?: string;
  /** 自动换行；未设置时跟随默认值，分步演示中不生效 */
  wrap?: boolean;
  /** 行号；未设置时跟随默认值 */
  lineNumbers?: boolean;
  isFold?: boolean;
  foldHeight?: number;
  children: Descendant[];
}

/** 代码块相对正文的字号档位 */
export type CodeBlockFontSize = "sm" | "md" | "lg";

/** 代码块字号档位对应的相对字号（基于编辑器正文字号） */
export const CODE_BLOCK_FONT_SIZE_VALUES: Record<CodeBlockFontSize, string> = {
  sm: "0.8em",
  md: "0.9em",
  lg: "1em",
};

export const isCodeBlockFontSize = (value: unknown): value is CodeBlockFontSize =>
  value === "sm" || value === "md" || value === "lg";

/** 代码块未单独设置时跟随的显示默认值；缺省项回落到 DEFAULT_CODE_BLOCK_DISPLAY */
export interface CodeBlockDisplayDefaults {
  wrap?: boolean;
  lineNumbers?: boolean;
  fontSize?: CodeBlockFontSize;
}

/** 各项都有确定值的显示方式 */
export interface CodeBlockDisplay {
  wrap: boolean;
  lineNumbers: boolean;
  fontSize: CodeBlockFontSize;
}

/** 宿主没有提供默认值时的显示方式 */
export const DEFAULT_CODE_BLOCK_DISPLAY: CodeBlockDisplay = {
  wrap: false,
  lineNumbers: true,
  fontSize: "md",
};

export const resolveCodeBlockDisplayDefaults = (
  defaults?: CodeBlockDisplayDefaults
): CodeBlockDisplay => ({
  wrap: defaults?.wrap ?? DEFAULT_CODE_BLOCK_DISPLAY.wrap,
  lineNumbers: defaults?.lineNumbers ?? DEFAULT_CODE_BLOCK_DISPLAY.lineNumbers,
  fontSize: isCodeBlockFontSize(defaults?.fontSize)
    ? defaults.fontSize
    : DEFAULT_CODE_BLOCK_DISPLAY.fontSize,
});

/** 单独设置优先，未设置的项跟随默认值 */
export const resolveCodeBlockDisplay = (
  element: Pick<CodeBlockElement, "wrap" | "lineNumbers">,
  defaults?: CodeBlockDisplayDefaults
): CodeBlockDisplay => {
  const resolved = resolveCodeBlockDisplayDefaults(defaults);
  return {
    wrap: element.wrap ?? resolved.wrap,
    lineNumbers: element.lineNumbers ?? resolved.lineNumbers,
    fontSize: resolved.fontSize,
  };
};
