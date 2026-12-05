/**
 * 右侧辅助栏的视图登记表：辅助栏是一个位置，登记过的视图轮流占用。
 * 视图在 features/<域>/assist/*.assist.tsx 里调用 defineAssistView，由 src/assist-views.ts 收集。
 * 右栏是一个历史栈（shellStore.assistStack）：showAssist 直接显示，pushAssist 盖住当前视图，
 * 栏头「返回」回到下面一项，× 收起整栏。
 */

import type { ComponentType } from "react";
import type { AssistEntry, AssistEntryInput, CoveredLimit } from "./assistStack";

export interface AssistViewProps {
  /** 视图在辅助栏里可见（收起、被盖住、所在页隐藏时为 false，保活视图据此暂停消费请求） */
  open: boolean;
  /** 本视图在栈里的那一项：打开参数与名称 */
  entry: AssistEntry;
  /** 收起整个右栏（栏头 ×） */
  onClose(): void;
  /** 栈里下面一项，供栏头放「‹ 名字」返回 */
  back?: { label: string; go(): void };
  /** 回写自己的参数与名称（如网页的当前地址与标题），被盖住后回来时用它 */
  update(patch: Omit<AssistEntryInput, "view">): void;
}

export interface AssistViewDefinition {
  id: string;
  /** 辅助栏的无障碍名、出错页标题、「返回」按钮上的名字 */
  label: string;
  component: ComponentType<AssistViewProps>;
  /** 关闭后仍保留挂载（对话的滚动位置与流式回答）；缺省为离开栈即卸载 */
  keepAlive?: boolean;
  /** 同一视图可以在栈里叠多层（卡片上再开卡片）；缺省时再次打开只替换栈顶参数 */
  stackable?: boolean;
  /** 被盖住期间保持挂载（网页的页内状态），按上限收回；缺省为被盖住即卸载、返回时按参数重建 */
  keepCovered?: CoveredLimit;
  /** 当前页已经承载这个视图时让位（如对话页） */
  hiddenOn?(page: { key: string | undefined }): boolean;
  /** 所属功能（侧栏 key）：该功能关掉时视图不显示 */
  feature?: string;
  /** 宽分屏默认占比（如白板 0.5）；缺省使用常规栏宽 */
  defaultWidthRatio?: number;
  /** 宽分屏拖拽最大占比（如白板 0.6）；缺省上限为 ASSIST_MAX_W */
  maxWidthRatio?: number;
}

const views = new Map<string, AssistViewDefinition>();

export function defineAssistView(definition: AssistViewDefinition) {
  if (views.has(definition.id) && !import.meta.env.DEV)
    throw new Error(`[assist] 重复登记视图：${definition.id}`);
  views.set(definition.id, definition);
  return definition;
}

export function getAssistView(id: string | null | undefined) {
  return id ? views.get(id) : undefined;
}
