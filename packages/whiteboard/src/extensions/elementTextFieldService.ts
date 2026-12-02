import type { ComponentType, CSSProperties } from "react";
import { createServiceId, type ServiceIdentifier } from "@tau/shared/service-contract";

export interface ElementTextFieldProps {
  /** 本插件元素的 id */
  elementId: string;
  /** 已在 collaboration.textFields 声明的顶层字段 */
  field: string;
  /** true 时用 textarea，Enter 换行；默认单行，Enter 结束编辑 */
  multiline?: boolean;
  /** 挂载后聚焦并全选 */
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  /** 失焦、单行按 Enter 或按 Escape 时调用，插件据此退出编辑态 */
  onDone?(): void;
}

/** 宿主为插件作用域注册的输入实现；作者入口不加载编辑器代码。 */
export interface ElementTextFieldService {
  Input: ComponentType<ElementTextFieldProps>;
}
export const IElementTextField: ServiceIdentifier<ElementTextFieldService> =
  createServiceId<ElementTextFieldService>("tau.whiteboard.element-text-field");
