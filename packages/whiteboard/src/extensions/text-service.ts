import type { ComponentPropsWithRef, ComponentType } from "react";
import type { Editor, EditorKit } from "@tau/editor";
import { createServiceId } from "@tau/shared/service-contract";
import type { Descendant } from "slate";

export type WhiteboardTextEditorProps = ComponentPropsWithRef<typeof Editor> & {
  contentId?: number;
  editingContext?: { entityType: string; entityId: string };
};

/** 宿主提供的白板富文本能力：编辑器组件、测量 kit 与正文持久化。 */
export interface WhiteboardRichTextService {
  /** 与宿主正文保存使用同一套扩展统计规则。 */
  countWords?(content: readonly Descendant[]): number;
  /** 与宿主正文共用扩展规则提取可检索纯文本（含公式、代码、折叠列表等专用字段）。 */
  extractText?(content: readonly Descendant[]): string;
  getSearchContent?(elementId: string): readonly Descendant[] | undefined;
  subscribeSearchText?(listener: () => void): () => void;
  /** 必有：宿主提供的正文编辑器，或兜底实现 */
  Editor: ComponentType<WhiteboardTextEditorProps>;
  /** 测量与只读渲染共用 */
  kit(contentId?: number): EditorKit;
  /** 正文持久化：有它才能创建独立正文 */
  content?: {
    create(content: Descendant[], length: number, refCount?: number): Promise<number | null>;
    update(id: number, content: Descendant[]): Promise<unknown>;
    release(id: number): Promise<unknown>;
    retain(id: number): Promise<unknown>;
    unretain(id: number): Promise<unknown>;
  };
  Observer?: ComponentType<{ contentId: number; onChange(value: Descendant[]): void }>;
  importMarkdown?(text: string): Descendant[];
}

export const IWhiteboardRichText =
  createServiceId<WhiteboardRichTextService>("tau.whiteboard.richText");
