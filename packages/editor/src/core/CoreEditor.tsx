import { bindEditorI18n } from "../i18n-runtime";
import { EditorText, useEditorI18nRuntime } from "../i18n";
import { IEditorTextFields } from "../../source-contracts";
import { createLocalTextFields } from "./kit/localTextFields";
import { withParagraphBodyInsertion } from "./utils/insertElement";
import { bindElementDefinitions } from "./api/elementVersions";
import {
  useCallback,
  useState,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  forwardRef,
  useImperativeHandle,
  useMemo,
  useRef,
  useId,
  memo,
  CSSProperties,
  type ReactNode,
  type ReactElement,
} from "react";
import { cn } from "@tau/ui";
import type { Node, NodeEntry, Path } from "slate";
import { createEditor, Descendant, Editor, Transforms, Range, Element } from "slate";
import {
  Slate,
  Editable,
  withReact,
  ReactEditor,
  RenderElementProps,
  RenderLeafProps,
  RenderChunkProps,
} from "slate-react";
import { withHistory } from "slate-history";
import { useCreation, useMemoizedFn } from "ahooks";

import { EditorKitScope, useKitWithExtensions } from "./kit/context";
import type { EditorKit } from "./kit/EditorKit";
import type { EditorDocument, EditorDocumentBinding } from "./document/EditorDocument";
import { useResolvedKit } from "./kit/context";
import type { ServiceIdentifier } from "./services/tokens";

import {
  applyGuardedPlugins,
  createCircuitBreaker,
  withElementBehaviors,
  guardHotkeys,
  withUnknownElements,
} from "./kit/extensionGuard";
import { bindElementResources } from "./api/resources";
import { ElementErrorBoundary, UnknownElement } from "./components/ElementGuard";
import { BlockDragHost } from "./components/BlockDrag/BlockDragHost";
import { BlockDragLayer } from "./components/BlockDrag/BlockDragLayer";
import { ShowDragHandleContext } from "./components/BlockDrag/context";
import { consoleErrorReporter } from "./services/errorReporter";
import { applyPlugin, normalizeEditorContent, registerHotKey, Plugin } from "./utils";
import {
  withSlashCommands,
  withNormalize,
  withBlockNavigation,
  withNormalizedCopy,
} from "./plugins";
import { withIngest, resolveFileDropPoint } from "./plugins/withIngest";
import { withCaretAffinity } from "./plugins/withCaretAffinity";
import { withInputRules } from "./kit/inputRules";
import { registerUndoStepSplitter } from "./utils/undoStep";
import { InlineSuggestionContext } from "./inlineSuggestion/providerContext";
import { useInlineSuggestion } from "./inlineSuggestion/useInlineSuggestion";
import type { InlineSuggestionProvider } from "./inlineSuggestion/controller";
import type { EditorExtension } from "./api/extension";
import type { EditorRef } from "./types/editor";

import { builtinCommands, builtinHotkeys } from "./hotkeys";
import { CommandRegistry, createCommandDispatcher } from "./api/command";
import type { ResolvedHotkey } from "./utils/hotkey";
import ExtensionLayers from "./components/ExtensionLayers";
import HoveringToolbar from "./components/HoveringToolbar";
import BlockPanel from "./components/BlockPanel";
import ConfirmHost from "./components/ConfirmHost";
import LeafRenderer from "./components/LeafRenderer";
import CaretAffinityIndicator from "./components/CaretAffinityIndicator";
import type { MarkRenderProps } from "./api/marks";
import type { ComponentType } from "react";
import PromptHost from "./components/PromptHost";
import {
  initializeSubmissionScope,
  beginSubmissionScope,
  endSubmissionScope,
  notifySubmissionServices,
} from "./kit/submissionScope";
import { IConfigItem, IHotKeyConfig } from "./types";

import "./theme/editor.css";
import { EditorThemeScope } from "./theme/context";
import { FocusAttributes, FocusModeContext } from "./components/FocusPath";
import { FOCUS_MODE_CLASS } from "./components/FocusPath/focusPath";
import { IExtensionErrorReporter, IThemeService } from "./services/tokens";

export interface IEditorProps {
  initValue?: Descendant[];
  onChange?: (value: Descendant[], editor: Editor) => void;
  onSelectionChange?: () => void;
  readonly?: boolean;
  /** 普通值编辑器是否保留撤销历史；文档源的外部历史仍由文档源管理。 */
  history?: boolean;
  /** 是否显示块左侧的拖拽把手及其菜单入口，默认显示。 */
  showDragHandle?: boolean;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  /** 本编辑器的组成（扩展 + 服务 + 主题）。不传则继承外层编辑器的 kit */
  kit?: EditorKit;
  /**
   * 文档源：内容的事实来源（01 §7.2）。给定时取代 `initValue` / `onChange`，
   * 并可覆盖服务、要求只读。协作用的 Yjs 文档源见 `@tau/editor-collab`。
   */
  document?: EditorDocument;
  /** 只作用于本实例的扩展；按元素类型覆盖 kit 里的同名实现 */
  extensions?: readonly EditorExtension[];
  hotkeyConfigs?: IHotKeyConfig[];
  hoveringBarConfigs?: IConfigItem[];
  onInit?: (editor: Editor, content: Descendant[]) => void;
  className?: string;
  style?: React.CSSProperties;
  onFocus?: () => void;
  onBlur?: () => void;
  placeHolder?: string;
  /** 自定义 decorate 函数（用于添加装饰，如 diff 高亮） */
  decorate?: (entry: [Node, Path]) => Range[];
  /** 包装已经应用标记的内容，不接管 Slate attributes。 */
  leafWrapper?: ComponentType<MarkRenderProps>;
  /** 宿主可延迟挂载顶层块的界面，节点仍属于完整编辑器。 */
  renderTopLevelBlock?: (args: {
    editor: Editor;
    index: number;
    element: Element;
    children: ReactNode;
  }) => ReactElement;
  /** 当前视图的行内纯文本建议来源。 */
  inlineSuggestions?: InlineSuggestionProvider;
  /**
   * 聚焦模式：沿光标所在的文档路径，同级兄弟元素退后（其余顶层块、列表的其他项、表格的其他单元格…）。
   * 退后程度由宿主在容器上设置 `--ed-focus-dim`（缺省 0.26）。
   */
  focusMode?: boolean;
}

const defaultPlugins: Plugin[] = [withReact, withHistory, withNormalize, withSlashCommands];

/**
 * 可编辑区根样式。正文色继承容器（容器没设时一路继承到宿主 body 的主题文字色；
 * 容器自带配色时如白板思维导图深底节点，由容器说话）。
 * Slate chunk 容器（性能分块）不影响块间距。
 */
const EDITABLE_CLASS = [
  "text-inherit caret-current",
  "selection:bg-[var(--ed-selection)] selection:text-current selection:[-webkit-text-fill-color:currentColor]",
  "[&_[data-slate-chunk]>*+*]:mt-0",
].join(" ");

const EMPTY_EDITOR_CONTENT: Descendant[] = [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] },
];

// slate-react 在空文档带 placeholder 时会注入行内 minHeight（单行高）覆盖 className 的 min-h-*；
// 未显式指定 style.minHeight 时显式置 undefined，交由 CSS 控制以免输入首字时高度跳变。
const DEFAULT_EDITABLE_STYLE: CSSProperties = { minHeight: undefined };

let editorInstanceCounter = 0;

/** 订阅文档源自身状态（只读、在线状态等）的变化，触发重渲染 */
function useDocumentRevision(document: EditorDocument | undefined): void {
  const subscribe = useMemo(
    () => (listener: () => void) => document?.subscribe?.(listener) ?? (() => {}),
    [document]
  );
  const getSnapshot = useCallback(() => document?.readonly ?? false, [document]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const Index = memo(
  forwardRef<EditorRef, IEditorProps>((props, ref) => {
    const {
      initValue: initValueProp = EMPTY_EDITOR_CONTENT,
      onChange: onChangeProp,
      onSelectionChange,
      readonly: readonlyProp = true,
      history: historyEnabled = true,
      kit: kitProp,
      document: documentProp,
      extensions,
      hotkeyConfigs,
      hoveringBarConfigs,
      onInit,
      onFocus,
      onBlur,
      placeHolder,
      decorate,
      leafWrapper,
      inlineSuggestions,
      focusMode = false,
      showDragHandle = true,
    } = props;

    // 文档源给定时由它提供内容与只读状态，否则沿用 initValue / onChange
    const initValue = documentProp ? documentProp.initialValue : initValueProp;
    const onChange = documentProp ? documentProp.onChange : onChangeProp;
    const readonly = readonlyProp || Boolean(documentProp?.readonly);
    useDocumentRevision(documentProp);

    const i18nRuntime = useEditorI18nRuntime();
    const defaultLabelId = useId();
    const usesDefaultLabel = props.ariaLabel === undefined && props.ariaLabelledBy === undefined;
    const resolvedKit = useResolvedKit(kitProp);
    // 文档源可以覆盖服务（如共享模式的资源上传），作用域限于本编辑器
    const baseKit = useMemo(
      () =>
        documentProp?.services
          ? resolvedKit.extend({ services: [documentProp.services] })
          : resolvedKit,
      [resolvedKit, documentProp?.services]
    );
    const kit = useKitWithExtensions(baseKit, extensions);
    const assembly = kit.assembly;
    const registry = kit.registry;
    const registryRef = useRef(registry);
    registryRef.current = registry;
    // 编辑器只在插件变化时重建，非包含标记随装配更新，经 ref 交给光标偏向插件
    const nonInclusiveKeys = useMemo(
      () => new Set(assembly.marks.flatMap(({ spec }) => spec.nonInclusiveKeys ?? [])),
      [assembly]
    );
    const nonInclusiveKeysRef = useRef(nonInclusiveKeys);
    nonInclusiveKeysRef.current = nonInclusiveKeys;
    const overlayContainerRef = useRef<HTMLDivElement>(null);
    // 文件拖拽的落点指示线：dragover 定位最内层块，drop 用同一落点插入（线在哪、插在哪）
    const fileDropLineRef = useRef<HTMLDivElement>(null);
    const fileDropTargetRef = useRef<{ path: Path; before: boolean } | null>(null);

    const hideFileDropLine = () => {
      fileDropTargetRef.current = null;
      if (fileDropLineRef.current) fileDropLineRef.current.style.display = "none";
    };

    const handleFileDragOver = (e: React.DragEvent) => {
      if (readonly || !e.dataTransfer?.types?.includes("Files")) return;
      // 允许 drop；块拖拽（React DnD 的自定义 type）不经这里
      e.preventDefault();
      try {
        const range = ReactEditor.findEventRange(editor, e);
        const entry = Editor.above(editor, {
          at: range,
          match: n => Element.isElement(n) && !editor.isInline(n as Element),
        }) as [Element, Path] | undefined;
        if (!entry) return;
        const [block, path] = entry;
        const rect = ReactEditor.toDOMNode(editor, block).getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        fileDropTargetRef.current = { path, before };
        const line = fileDropLineRef.current;
        if (line) {
          line.style.display = "block";
          // 指示线在编辑器 DOM 内：祖先有 CSS zoom（沉浸写作）时 fixed 坐标也会被放大，按实际缩放反除
          const zoom = (line as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1;
          line.style.top = `${((before ? rect.top : rect.bottom) - 1) / zoom}px`;
          line.style.left = `${rect.left / zoom}px`;
          line.style.width = `${rect.width / zoom}px`;
        }
      } catch {
        // 找不到事件对应的文档位置（如只读态的只读区域）就不显示
      }
    };

    const handleFileDragLeave = (e: React.DragEvent) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      // 拖拽在子元素间移动也会触发 dragleave，离开整个编辑区才隐藏
      if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) {
        hideFileDropLine();
      }
    };
    const binding = documentProp?.binding;
    const externalHistory = documentProp?.history === "external";
    const bindingRef = useRef(binding);
    bindingRef.current = binding;
    // 同谱系换源（01 §7.3 第 3 层）：lineage 不变且新文档源支持 rebind 时沿用同一个
    // Slate editor，编辑器与块组件都不重建；否则换 binding 就是换文档，编辑器重建。
    const editorIdentity = binding?.rebind ? "rebindable" : binding;
    // 扩展的错误隔离与熔断状态跟随编辑器实例；上报方读当前 kit 的服务
    const [breaker] = useState(() =>
      createCircuitBreaker(
        () => registryRef.current.tryGet(IExtensionErrorReporter) ?? consoleErrorReporter
      )
    );

    // 命令注册表：从 kit 装配拷贝一份再注册内核默认命令（kit 级共享实例不重复注册，
    // 同 kit 多编辑器也不会撞 id）。热键、菜单、宿主程序化调用都经 dispatcher 执行
    const commandRegistry = useMemo(() => {
      const registry = new CommandRegistry();
      for (const registered of assembly.commands.list()) {
        registry.register(registered.owner, [registered.command]);
      }
      registry.register("editor", builtinCommands);
      return registry;
    }, [assembly]);
    const commandDispatcher = useMemo(
      () => createCommandDispatcher(commandRegistry, breaker),
      [commandRegistry, breaker]
    );

    const editor = useCreation(() => {
      const processedEditor = applyPlugin(
        createEditor(),
        externalHistory || !historyEnabled
          ? defaultPlugins.filter(plugin => plugin !== withHistory)
          : defaultPlugins
      );

      const finalEditor = withUnknownElements(
        withIngest(
          withInputRules(
            withElementBehaviors(
              applyGuardedPlugins(processedEditor, assembly.pluginGroups, breaker),
              assembly.behaviors,
              breaker
            ),
            assembly.inputRules,
            breaker
          ),
          assembly.ingestSources,
          breaker
        ),
        type => assembly.hasElement(type)
      );

      const enhancedEditor = withCaretAffinity(
        withBlockNavigation(finalEditor),
        () => nonInclusiveKeysRef.current
      );

      // 表格等复杂块的 DOM 远多于段落，小分块限制离屏内容被测量时的样式计算范围。
      enhancedEditor.getChunkSize = node => (Editor.isEditor(node) ? 100 : null);

      // 服务方法必须在创建时挂载：render 阶段的组件（如 ListItem）会调用 editor.getService，
      // 若延迟到 useEffect 挂载，首次渲染时方法尚不存在
      const initialBinding = bindingRef.current;
      const slateEditor = initialBinding ? initialBinding.install(enhancedEditor) : enhancedEditor;
      // 换源后撤销仍归当前文档源管，切分时读最新的 binding
      if (externalHistory) {
        registerUndoStepSplitter(slateEditor, () =>
          bindingRef.current?.splitUndoStep?.(slateEditor)
        );
      }
      withNormalizedCopy(slateEditor, assembly.copyPolicies, breaker);
      bindElementResources(slateEditor, assembly.resources);
      initializeSubmissionScope(slateEditor);
      const definitions = assembly.extensions.flatMap(extension => extension.elements ?? []);
      bindElementDefinitions(slateEditor, definitions);
      withParagraphBodyInsertion(slateEditor);
      const localFields = initialBinding
        ? undefined
        : createLocalTextFields(slateEditor, definitions);
      slateEditor.getService = <T,>(id: ServiceIdentifier<T>): T => {
        if (id === IEditorTextFields && localFields && !registryRef.current.tryGet(id))
          return localFields as unknown as T;
        return registryRef.current.get(id);
      };
      slateEditor.tryGetService = <T,>(id: ServiceIdentifier<T>): T | undefined =>
        registryRef.current.tryGet(id) ??
        (id === IEditorTextFields ? (localFields as unknown as T) : undefined);
      slateEditor.commands = {
        execute: (id: string, payload?: unknown, element?: Element, path?: Path) =>
          commandDispatcher.execute(slateEditor, id, { payload, element, path }),
      };
      return slateEditor;
    }, [assembly.plugins, documentProp?.lineage, editorIdentity, externalHistory, historyEnabled]);

    bindEditorI18n(editor, i18nRuntime);

    const {
      binding: suggestion,
      preview: suggestionPreview,
      decorate: decorateSuggestion,
    } = useInlineSuggestion(editor, inlineSuggestions);
    useLayoutEffect(() => () => suggestion?.clear(), [suggestion, documentProp, binding, readonly]);

    // 快照与 Slate 挂载键归实例所有；同谱系换绑保留，重建编辑器时一起复位。
    // 初始内容深拷贝成实例独占：Slate 按节点对象身份记录父节点（NODE_TO_PARENT），调用方的数据
    // （查询缓存、共享常量）若同时交给多个编辑器，后渲染的会覆盖记录，其余编辑器 findPath 抛错
    const instance = useCreation(() => {
      const initialValue = structuredClone(initValue);
      return {
        key: ++editorInstanceCounter,
        initialValue,
        value: initialValue,
        selection: null as Range | null,
      };
    }, [editor]);

    useEffect(() => documentProp?.attach?.(editor), [documentProp, editor]);

    useLayoutEffect(() => {
      if (readonly) {
        endSubmissionScope(editor);
        return;
      }
      return beginSubmissionScope(editor);
    }, [editor, readonly, documentProp, binding]);
    useLayoutEffect(() => notifySubmissionServices(editor), [editor, registry]);

    // 已经挂在这个 editor 上的文档源：区分「首次连接」与「换源」
    const attachedRef = useRef<{ editor: Editor; binding: EditorDocumentBinding } | null>(null);
    useEffect(() => {
      if (!binding) return;
      const attached = attachedRef.current;
      const swapped = attached?.editor === editor && attached.binding !== binding;
      // 换源时旧源已在上一轮 effect 的清理里 disconnect，这里只需迁移到新源
      if (!swapped || !binding.rebind?.(editor)) binding.connect(editor);
      attachedRef.current = { editor, binding };
      return () => binding.disconnect(editor);
    }, [binding, editor]);

    const finalHotkeys = useMemo<ResolvedHotkey[]>(() => {
      // 宿主 prop 传入的场景热键（IHotKeyConfig）走直通；来自扩展的热键全部经命令注册表
      const propEntries = (configs: readonly IHotKeyConfig[]): ResolvedHotkey[] =>
        guardHotkeys(configs, () => undefined, breaker).map(config => ({
          kind: "legacy" as const,
          config,
        }));
      return [
        ...assembly.commandHotkeys.map(({ hotkey }) => ({
          kind: "command" as const,
          keys: hotkey.key,
          command: hotkey.command,
        })),
        ...builtinHotkeys.map(hotkey => ({
          kind: "command" as const,
          keys: hotkey.key,
          command: hotkey.command,
        })),
        ...propEntries(hotkeyConfigs || []),
      ];
    }, [assembly, hotkeyConfigs, breaker]);

    const finalHoveringBarConfigs = useMemo(() => {
      const configs = [...assembly.hoveringBarElements];
      if (hoveringBarConfigs) {
        return configs.concat(hoveringBarConfigs);
      }
      return configs;
    }, [assembly.hoveringBarElements, hoveringBarConfigs]);

    const renderByType = useMemoizedFn((props: RenderElementProps) => assembly.render(props));

    // 文档源按保存契约选择元素实现，其余按 type 分发给扩展；
    // 外面统一包拖拽 chrome（BlockDragHost）：块组件不再自己接手柄/插入线/手柄菜单。
    // JSX 恒为真值，未知类型的兜底占位必须在这里显式给出（ElementGuard 内的 ?? 不再可达）
    const renderElementContent = useMemoizedFn((props: RenderElementProps) => (
      <BlockDragHost element={props.element}>
        {binding?.renderElement?.(props, renderByType) ?? renderByType(props) ?? (
          <UnknownElement {...props} />
        )}
      </BlockDragHost>
    ));
    const reportRenderError = useMemoizedFn((type: string, error: unknown) =>
      breaker.report(assembly.getElementOwner(type)?.id ?? type, "render", error)
    );

    // 每个元素一个错误边界：扩展渲染出错只影响该元素；没有扩展的类型渲染只读占位（ER-006）。
    // 聚焦标记在最外层写进 attributes，由元素组件展开到根节点（focusMode 关闭时原样透传）
    const renderElement = useMemoizedFn((elementProps: RenderElementProps) => {
      const children = (
        <FocusAttributes
          props={elementProps}
          render={focusedProps => (
            <ElementErrorBoundary
              props={focusedProps}
              render={renderElementContent}
              onError={reportRenderError}
            />
          )}
        />
      );
      if (!props.renderTopLevelBlock) return children;
      const { element } = elementProps;
      const path = ReactEditor.findPath(editor, element);
      return path.length === 1
        ? props.renderTopLevelBlock({ editor, index: path[0], element, children })
        : children;
    });

    const reportExtensionRenderError = useMemoizedFn((owner: string, error: unknown) =>
      breaker.report(owner, "render", error)
    );
    const [decorationRevision, setDecorationRevision] = useState(0);
    useEffect(() => {
      const cleanups: Array<() => void> = [];
      for (const { owner, spec } of assembly.decorations) {
        try {
          const cleanup = spec.subscribe?.(editor, () => setDecorationRevision(value => value + 1));
          if (cleanup) cleanups.push(cleanup);
        } catch (error) {
          breaker.record(owner, "decorate", error);
        }
      }
      return () => cleanups.forEach(cleanup => cleanup());
    }, [assembly, editor, registry, breaker]);
    // 扩展装饰与宿主 decorate 合并；单个扩展出错只丢它自己的装饰并计入熔断
    const mergedDecorate = useMemo(() => {
      // 扩展外部状态变化时需要新的 decorate 函数身份。
      void decorationRevision;
      const extensionDecorations = assembly.decorations;
      if (!extensionDecorations.length && !decorateSuggestion) return decorate;
      return (entry: NodeEntry): Range[] => {
        const ranges = decorate ? [...decorate(entry as [Node, Path])] : [];
        if (decorateSuggestion) ranges.push(...decorateSuggestion(entry));
        for (const { owner, spec } of extensionDecorations) {
          if (breaker.isDisabled(owner)) continue;
          try {
            ranges.push(...spec.decorate(editor, entry));
          } catch (error) {
            breaker.record(owner, "decorate", error);
          }
        }
        return ranges;
      };
    }, [assembly, decorate, editor, breaker, decorationRevision, decorateSuggestion]);
    const renderLeaf = useMemoizedFn((props: RenderLeafProps) => (
      <LeafRenderer
        {...props}
        marks={assembly.marks}
        wrapper={leafWrapper}
        onError={reportExtensionRenderError}
      />
    ));

    const syncSelectionSnapshot = useMemoizedFn(() => {
      const selection = editor.selection;
      if (selection == null) {
        if (instance.selection === null) {
          return false;
        }
        instance.selection = null;
        return true;
      }
      if (instance.selection && Range.equals(selection, instance.selection)) {
        return false;
      }
      instance.selection = selection;
      return true;
    });

    // 渲染 chunk 容器，对最底层 chunk 应用 content-visibility: auto 优化 DOM 绘制
    const renderChunk = useMemoizedFn(({ attributes, children, lowest }: RenderChunkProps) => {
      const style: CSSProperties = {
        contentVisibility: lowest ? "auto" : undefined,
      };
      return (
        <div {...attributes} style={style}>
          {children}
        </div>
      );
    });

    // 在 Slate 同步 DOM selection 后，将选区滚入可视区域
    const scrollSelectionIntoView = useMemoizedFn(
      (slateEditor: ReactEditor, domRange: globalThis.Range) => {
        const isBackward = !!slateEditor.selection && Range.isBackward(slateEditor.selection);
        const domFocusPoint = domRange.cloneRange();
        domFocusPoint.collapse(isBackward);
        const leafEl = domFocusPoint.commonAncestorContainer.parentElement;
        if (!leafEl) return;

        // @ts-ignore scrollIntoViewIfNeeded 存在于 Chromium
        if (typeof leafEl.scrollIntoViewIfNeeded === "function") {
          // @ts-ignore
          leafEl.scrollIntoViewIfNeeded();
        } else {
          leafEl.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "smooth",
          });
        }
      }
    );

    const initializedEditor = useRef<Editor | null>(null);

    useEffect(() => {
      Editor.normalize(editor, { force: true });
    }, [editor]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          const end = Editor.end(editor, []);
          const voidEntry = Editor.void(editor, { at: end, mode: "highest" });
          Transforms.select(editor, voidEntry ? Editor.start(editor, voidEntry[1]) : end);
          ReactEditor.focus(editor);
        },
        deselect: () => {
          ReactEditor.deselect(editor);
        },
        getEditor: () => editor,
        getEditableElement: () => {
          try {
            return ReactEditor.toDOMNode(editor, editor);
          } catch {
            return null;
          }
        },
        isFocus: () => {
          return ReactEditor.isFocused(editor);
        },
      }),
      [editor]
    );

    const handleOnChange = (value: Descendant[]) => {
      suggestion?.revalidate();
      if (syncSelectionSnapshot()) {
        onSelectionChange?.();
      }
      // Slate 的内容更新会替换 children 引用，选区和标记变化不需要遍历全文。
      if (instance.value === value) return;
      const normalizedValue = normalizeEditorContent(value);
      instance.value = normalizedValue;
      onChange?.(normalizedValue, editor);
    };

    useEffect(() => {
      if (initializedEditor.current === editor) return;
      initializedEditor.current = editor;
      onInit && onInit(editor, instance.initialValue);
    }, [editor, instance, onInit]);

    const editableStyle = useMemo<CSSProperties>(
      () =>
        props.style === undefined
          ? DEFAULT_EDITABLE_STYLE
          : props.style.minHeight !== undefined
            ? props.style
            : { ...props.style, minHeight: undefined },
      [props.style]
    );

    const content = (
      <EditorThemeScope service={registry?.tryGet(IThemeService)}>
        {scope => (
          <Slate
            editor={editor}
            initialValue={instance.initialValue}
            onChange={handleOnChange}
            key={instance.key}
          >
            <FocusModeContext.Provider value={focusMode}>
              <div
                ref={overlayContainerRef}
                className="tau-editor"
                data-theme={scope.overridden ? scope.themeKey || undefined : undefined}
                data-mode={scope.overridden ? scope.mode : undefined}
                style={
                  {
                    ...(binding?.renderOverlay
                      ? { position: "relative" }
                      : { display: "contents" }),
                    ...(suggestionPreview && {
                      "--ed-inline-suggestion": JSON.stringify(suggestionPreview.text),
                    }),
                  } as CSSProperties
                }
              >
                {usesDefaultLabel && (
                  <span id={defaultLabelId} className="sr-only">
                    <EditorText message="core.editorLabel" />
                  </span>
                )}
                <Editable
                  aria-label={props.ariaLabelledBy === undefined ? props.ariaLabel : undefined}
                  aria-labelledby={
                    props.ariaLabelledBy ?? (usesDefaultLabel ? defaultLabelId : undefined)
                  }
                  className={cn(EDITABLE_CLASS, focusMode && FOCUS_MODE_CLASS, props.className)}
                  style={editableStyle}
                  readOnly={readonly}
                  renderElement={renderElement}
                  renderLeaf={renderLeaf}
                  renderChunk={renderChunk}
                  placeholder={placeHolder}
                  decorate={mergedDecorate}
                  onDOMBeforeInput={suggestion?.onBeforeInput}
                  onCompositionStart={suggestion?.clear}
                  onCompositionEnd={suggestion?.onCompositionEnd}
                  onKeyDown={event => {
                    if (suggestion?.deferEscape(event)) return true;
                    registerHotKey(editor, event, finalHotkeys, commandDispatcher);
                    suggestion?.acceptTab(event);
                  }}
                  onDrag={e => {
                    e.preventDefault();
                  }}
                  onDragOver={handleFileDragOver}
                  onDragLeave={handleFileDragLeave}
                  onDrop={async e => {
                    e.preventDefault();

                    const data = e.dataTransfer;
                    if (!data?.files?.length || readonly) {
                      hideFileDropLine();
                      return;
                    }

                    // 指示线停在哪就插到哪（dragover 记录的块前后）；没有记录时退回事件光标位置
                    const target = fileDropTargetRef.current;
                    hideFileDropLine();
                    const point = target
                      ? resolveFileDropPoint(editor, target)
                      : ReactEditor.findEventRange(editor, e)?.anchor;
                    if (point) {
                      await editor.handleDrop(data, point);
                    }
                  }}
                  onSelect={() => {
                    suggestion?.revalidate();
                    if (syncSelectionSnapshot()) {
                      onSelectionChange?.();
                    }
                  }}
                  scrollSelectionIntoView={scrollSelectionIntoView}
                  onFocusCapture={event => {
                    // 源码原生输入不交给 Slate；恢复页面时 Slate 的 DOM 映射可能尚未就绪。
                    if (
                      event.target instanceof HTMLInputElement ||
                      event.target instanceof HTMLTextAreaElement
                    )
                      event.stopPropagation();
                  }}
                  onFocus={onFocus}
                  onBlur={() => {
                    suggestion?.clear();
                    onBlur?.();
                  }}
                />
                {binding?.renderOverlay?.(overlayContainerRef)}
                {!readonly && <CaretAffinityIndicator />}
                {!readonly && (
                  <BlockDragLayer
                    containerRef={overlayContainerRef}
                    themeKey={scope.themeKey}
                    mode={scope.mode}
                    themeOverridden={scope.overridden}
                  />
                )}
                {/* 文件拖拽的落点指示线（与块拖拽的插入线同款；fixed 定位，位置由 dragover 直接写 style） */}
                <div
                  ref={fileDropLineRef}
                  aria-hidden
                  style={{ display: "none" }}
                  className="pointer-events-none fixed z-[9998] h-[2px] rounded-full bg-[var(--ed-accent)] before:absolute before:top-1/2 before:-left-[6px] before:size-[7px] before:-translate-y-1/2 before:rounded-full before:border-2 before:border-solid before:border-[var(--ed-accent)] before:bg-[var(--ed-bg-surface)] before:content-['']"
                />
              </div>
              <ExtensionLayers
                layers={assembly.layers}
                report={reportExtensionRenderError}
                readOnly={readonly}
              />
              <ConfirmHost />
              <PromptHost />
              {!readonly && <HoveringToolbar configs={finalHoveringBarConfigs} />}
              {!readonly && <BlockPanel assembly={kit.assembly} />}
            </FocusModeContext.Provider>
          </Slate>
        )}
      </EditorThemeScope>
    );

    return (
      <EditorKitScope kit={kit}>
        <InlineSuggestionContext.Provider value={readonly ? undefined : inlineSuggestions}>
          <ShowDragHandleContext.Provider value={showDragHandle}>
            {binding?.wrap ? binding.wrap(content) : content}
          </ShowDragHandleContext.Provider>
        </InlineSuggestionContext.Provider>
      </EditorKitScope>
    );
  })
);

export default Index;
