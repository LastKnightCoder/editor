import { createContext, useContext, type ComponentType, type ReactNode, type Ref } from "react";
import type { ColumnDef, RowData } from "./types";

export interface DatabaseImage {
  id: string;
  url: string;
  alt?: string;
}

export interface RowDetailBodyHandle {
  flush(): Promise<void>;
}

export interface RowDetailBodyProps {
  row: RowData;
  readonly: boolean;
  onRowChange(patch: Partial<RowData>): boolean | void | Promise<boolean | void>;
  isRowPresent(): boolean;
  /** 宿主声明 rowDetail.hostLead 时，头部左侧的挂载点，正文插槽经 portal 渲染来源导航 */
  leadSlot?: HTMLElement | null;
  /** 正文提交失败与恢复：失败期间详情锁住关闭和切换，恢复入口由正文插槽原位提供 */
  onSaveFailureChange?(failed: boolean): void;
  ref?: Ref<RowDetailBodyHandle>;
}

export interface RowDetailOptions {
  /** 头部左侧不显示「视图 › 标题」，改由正文插槽经 leadSlot 渲染 */
  hostLead?: boolean;
  /** 窄窗口把属性折成标题下的摘要行，正文紧随标题 */
  compactProperties?: boolean;
  /**
   * hook 插槽：按行决定详情形态。"fields" 不渲染正文插槽、弹窗收窄只展示字段；
   * "panel" 不开弹窗，改渲染 Panel（如任务抽屉）。插槽在实例内必须稳定
   */
  useForm?: (rowId: string) => RowDetailForm;
  /** "panel" 形态的宿主面板；上一条 / 下一条跨形态时详情容器随之切换 */
  Panel?: ComponentType<RowDetailPanelProps>;
}

export type RowDetailForm = "body" | "fields" | "panel";

export interface RowDetailPanelProps {
  row: RowData;
  /** 当前行在视图可见行序中的位置；-1 表示已离开结果 */
  index: number;
  total: number;
  onPrev?: () => void;
  onNext?: () => void;
  onClose(): void;
  /** 只读属性列表，由面板决定放在哪里 */
  properties: ReactNode;
  propertyCount: number;
}

export interface GalleryCoverProps {
  row: RowData;
  columns: ColumnDef[];
  coverType: "detail" | "image";
  coverImageColumnId?: string;
}

export interface DatabaseImageProps {
  src: string;
  alt: string;
  className?: string;
  onLoadError?: () => void;
}

export interface RowDeleteImpact {
  bodyCount: number;
  relationRowCount: number;
  relationTables: string[];
  details?: string[];
}

export interface DatabaseSlots {
  getRowDeleteImpact?: (rowIds: readonly string[]) => Promise<RowDeleteImpact>;
  RowDetailBody?: ComponentType<RowDetailBodyProps>;
  /** 派生结果移除行时保留已打开的详情，源对象的存活由宿主正文插槽核对。 */
  retainRowDetail?: boolean;
  rowDetail?: RowDetailOptions;
  GalleryCover?: ComponentType<GalleryCoverProps>;
  Image?: ComponentType<DatabaseImageProps>;
  coverGradient?: (rowId: string) => string;
  /** hook 插槽：在组件内调用，取得把消息交给模型并返回回答文本的函数（失败时抛错），返回 undefined 时公式构造器不显示 AI 输入框。插槽在实例内必须稳定 */
  useFormulaAssist?: () => ((messages: FormulaAssistMessage[]) => Promise<string>) | undefined;
  /** 复制行时由宿主克隆私有持久化字段（如行内正文、富文本单元格正文）；返回 null 表示克隆失败并中止 */
  prepareDuplicateRow?: (
    sourceRow: RowData,
    columns: readonly ColumnDef[]
  ) => Promise<Partial<RowData> | null>;
  /** 判定该行是否附带宿主正文，用于批量删除影响提示 */
  hasRowBody?: (row: RowData) => boolean;
}

export interface FormulaAssistMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const DatabaseHostContext = createContext<DatabaseSlots>({});
/** 详情内的来源导航在离开前等待正文提交并关闭当前详情。 */
export const RowDetailCloseContext = createContext<(() => Promise<boolean>) | undefined>(undefined);
export const useDatabaseSlots = () => useContext(DatabaseHostContext);

export function BrowserImage({ src, alt, className, onLoadError }: DatabaseImageProps) {
  return <img src={src} alt={alt} className={className} onError={onLoadError} />;
}
