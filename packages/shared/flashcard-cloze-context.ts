/**
 * 填空复习态上下文（桌面与移动 `flashcard-blank` 扩展共用）。
 *
 * 未提供该 Context 时，`flashcard-blank` 节点按编辑态渲染（可配置）；
 * 在复习态用 `<ClozeReviewContext.Provider>` 包裹 `<Editor readonly />`，
 * 即可在保留公式、代码块、图片、列表等全部编辑器能力的同时，将填空节点渲染为
 * 行内输入框、点击揭晓胶囊或判分高亮结果。
 */

import { createContext, useContext } from "react";
import type { ClozeJudgeVerdict, ClozeReviewMode } from "./flashcard-cloze";

export interface ClozeReviewContextValue {
  mode: ClozeReviewMode;
  revealed: boolean;
  fuzzy: boolean;
  values: Readonly<Record<string, string>>;
  /** 分组填空当前卡片考察的组号（缺省表示全挖兼容旧卡；设定时非本组空直接作为明文语境渲染） */
  activeGroup?: number;
  /** 「点击揭晓」模式下，单个空在整卡翻面前是否已被点击展开 */
  tappedBlanks?: Readonly<Record<string, boolean>>;
  onChange(blankId: string, value: string): void;
  onToggleTap?(blankId: string): void;
  onSubmit?(): void;
  /** 可选自定义判分（缺省使用 judgeClozeBlank） */
  judge?(blankId: string, answer: string, alternativeAnswers?: string[]): ClozeJudgeVerdict;
}

export const ClozeReviewContext = createContext<ClozeReviewContextValue | null>(null);

export function useClozeReviewContext(): ClozeReviewContextValue | null {
  return useContext(ClozeReviewContext);
}
