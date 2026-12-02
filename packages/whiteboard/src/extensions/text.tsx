import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { Editor, createEditorKit, type EditorKit } from "@tau/editor";
import { textFormattingExtension } from "@tau/editor/extensions/text-formatting";
import link from "@tau/editor/extensions/link";
import { BoardContext } from "../context";
import type { Descendant } from "slate";
import { createContentMetrics } from "@tau/db-schema/content-metrics";
import {
  IWhiteboardRichText,
  type WhiteboardRichTextService,
  type WhiteboardTextEditorProps,
} from "./text-service";

export { IWhiteboardRichText, type WhiteboardRichTextService, type WhiteboardTextEditorProps };

/** 正文扩展私有的绑定，画布内核不读取正文身份或 Kit。 */
export interface TextExtensionOptions {
  countWords?(content: readonly Descendant[]): number;
  extractText?(content: readonly Descendant[]): string;
  kit(contentId?: number): EditorKit;
  Editor?: ComponentType<WhiteboardTextEditorProps>;
  Observer?: ComponentType<{ contentId: number; onChange(value: Descendant[]): void }>;
  Selector?: ComponentType<any>;
  create?(content: Descendant[], length: number, refCount?: number): Promise<number | null>;
  update?(id: number, content: Descendant[]): Promise<unknown>;
  release?(id: number): Promise<unknown>;
  retain?(id: number): Promise<unknown>;
  unretain?(id: number): Promise<unknown>;
  importMarkdown?(text: string): Descendant[];
}

let basicKit: EditorKit | undefined;
const textMetrics = createContentMetrics();
const getBasicKit = () =>
  (basicKit ??= createEditorKit({ extensions: [textFormattingExtension, link] }));

/** 无宿主时的兜底编辑器：与 @tau/editor 的 Editor + basicKit 等价 */
function EmbeddedTextEditor({ contentId: _contentId, ...props }: WhiteboardTextEditorProps) {
  return <Editor {...props} kit={getBasicKit()} />;
}

/** 无宿主时的嵌入式富文本服务：basicKit + 兜底编辑器，无正文持久化 */
export function createEmbeddedRichTextService(): WhiteboardRichTextService {
  return {
    Editor: EmbeddedTextEditor,
    kit: getBasicKit,
    extractText: content => textMetrics.extractText(content, getBasicKit().assembly.elementKinds),
  };
}

export const embeddedTextOptions: TextExtensionOptions = {
  kit: getBasicKit,
  Editor: EmbeddedTextEditor,
};
export const TextExtensionContext = createContext<TextExtensionOptions>(embeddedTextOptions);
export const useTextExtension = () => useContext(TextExtensionContext);

/** 服务 → 正文扩展绑定：宿主未提供正文持久化时各回调保持缺失 */
export function textOptionsFromService(
  service: WhiteboardRichTextService,
  Selector?: TextExtensionOptions["Selector"]
): TextExtensionOptions {
  return {
    countWords: service.countWords,
    extractText: service.extractText,
    kit: contentId => service.kit(contentId),
    Editor: service.Editor,
    Observer: service.Observer,
    Selector,
    create: service.content?.create,
    update: service.content?.update,
    release: service.content?.release,
    retain: service.content?.retain,
    unretain: service.content?.unretain,
    importMarkdown: service.importMarkdown,
  };
}

export function TextEditor({ contentId, editingContext, ...props }: WhiteboardTextEditorProps) {
  const options = useTextExtension();
  const board = useContext(BoardContext);
  const subscribe = useCallback(
    (notify: () => void) => {
      board?.on("readonly:change", notify);
      return () => {
        board?.off("readonly:change", notify);
      };
    },
    [board]
  );
  const readonly = useSyncExternalStore(subscribe, () => Boolean(board?.readonly));
  const document = props.document;
  if (document)
    return (
      <Editor
        {...props}
        kit={options.kit()}
        document={document}
        onChange={undefined}
        readonly={props.readonly || readonly}
        onFocus={() => {
          board?.document?.splitHistory();
          props.onFocus?.();
        }}
        onBlur={() => {
          board?.document?.splitHistory();
          props.onBlur?.();
        }}
      />
    );
  const Component = options.Editor;
  return Component ? (
    <Component
      contentId={contentId}
      editingContext={editingContext}
      {...props}
      readonly={Boolean(props.readonly || readonly)}
    />
  ) : (
    <Editor {...props} kit={options.kit(contentId)} />
  );
}
