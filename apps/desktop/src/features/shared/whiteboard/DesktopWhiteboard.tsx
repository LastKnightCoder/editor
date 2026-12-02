import { getWhiteboardBodyKit } from "./editorKit";
import { useWhiteboardChromeI18n } from "../../whiteboards/i18n-chrome";
import { IEditorSlots } from "@tau/editor/extensions/media/services";
import { createAssetMedia } from "@/components/CollaborationUI/AssetMedia";
import type { EditorKit } from "@tau/editor";
import type { ResourceService } from "@tau/shared/host-services";
import { createBoardFindSource, useBoard } from "@tau/whiteboard";
import { useFindSource } from "@/components/GlobalFindBar/findOwner";
import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import { toLocalMediaPreviewUrl } from "@/utils/localMediaPath";
import { promptAppUpgrade } from "@/app/upgradePromptStore";
import { desktopContentMetrics } from "../../../../shared/content-metrics";
import { createWhiteboardSearchText } from "./searchText";
import { readNodeDocument } from "@tau/collaboration";
import {
  createArrowExtension,
  createGeometryExtension,
  createHandwriteExtension,
  createRichTextExtension,
  createMindExtension,
  createDocumentExtension,
  createExcerptExtension,
  createWhiteboardReferenceExtension,
  createWebviewExtension,
  createImageExtension,
  createVideoExtension,
  createAudioExtension,
  createFrameExtension,
  createColumnExtension,
  createFileImportExtension,
  createInteractionExtension,
  createClipboardExtension,
  createExportExtension,
  createPresentationExtension,
  createImagePreviewExtension,
  createServiceRegistry,
  IWhiteboardRichText,
  type WhiteboardTextEditorProps,
} from "@tau/whiteboard/extensions";
import { IResourceService } from "@tau/shared/host-services";
import { IDownloadService, IMediaInfoService } from "@tau/shared/media-services";
import {
  desktopAudioSources,
  desktopMedia,
  desktopMediaActions,
  desktopMediaImage,
  desktopVideoSources,
  resolveDesktopOnlineAudio,
} from "./media";
import { uploadResource } from "@/hooks/useUploadResource";
import { downloadFile } from "@/utils/download";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useDesktopPlugins } from "@/app/plugins/context";
import { createWhiteboardPluginServices } from "@/app/plugins/whiteboard-services";
import Whiteboard from "@tau/whiteboard";
import {
  type WhiteboardProps,
  type WhiteboardRef,
  type WhiteboardExtension,
  type BoardElement,
  defineWhiteboardExtension,
} from "@tau/whiteboard";
import type { Descendant } from "slate";
import ContentEditor from "@/components/ContentEditor";
import ContentSelector from "@/components/ContentSelectorModal";
import useContentDocument from "@/hooks/useContentDocument";
import { getContentKit, getDescriptionKit, getArrowLabelKit } from "@/services/editorKit";
import { collaborationKit } from "@/hooks/useCollaborationKit";
import { getContentBinding } from "@/services/contentBindings";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import * as contentCommands from "@/commands/content";
import { importFromMarkdown } from "@/utils/markdown";
import { captureBlobWithSnapdom } from "@/utils/snapdom-export";
import useSettingStore from "@/stores/useSettingStore";
import { NoteLayers } from "./NoteLayers";
import { RichTextActionsLayer } from "./RichTextActionsLayer";
import { selectorLayer } from "./selectorLayer";
import { QuickInsertLayer } from "./components/Document/QuickInsertPanel";
import { SuggestionLayer } from "./components/Document/SuggestionLayer";
import { PeekLayer } from "./components/Document/PeekLayer";
import { PdfPageTurnLayer } from "./components/Document/PdfFace";
import { materialIngest } from "./components/Document/materialDrag";
import { excerptIngest } from "./components/Document/excerpt";
import { ExcerptCard, ExcerptSourceLayer } from "./components/Document/ExcerptCard";
import ImageSelectorModal from "./components/ImageSelectorModal";
import VideoSelectorModal from "./components/VideoSelectorModal";
import AudioSelectorModal from "./components/AudioSelectorModal";
import WebviewSelectorModal from "./components/WebviewSelectorModal";
import WhiteboardSelectorModal from "./components/WhiteboardSelectorModal";
import { useWhiteboardDock } from "./useWhiteboardDock";
import { DocumentCard } from "./components/Document/DocumentCard";
import { DocumentReaderLayer } from "./components/Document/DocumentReader";
import WhiteboardCard from "./components/WhiteboardCard";
import VideoElement from "./components/VideoElement";
import WebviewElement from "./components/WebviewElement";
import ImageTool from "./components/Toolbar/Image";
import VideoTool from "./components/Toolbar/Video";
import AudioTool from "./components/Toolbar/Audio";
import DocumentTool from "./components/Toolbar/Document";
import WebviewTool from "./components/Toolbar/Webview";
import WhiteboardTool from "./components/Toolbar/Whiteboard";

const resourceKits = new WeakMap<ResourceService, Map<EditorKit, EditorKit>>();
function withBoardResources(resource: ResourceService, base: EditorKit): EditorKit {
  let cache = resourceKits.get(resource);
  if (!cache) {
    cache = new Map();
    resourceKits.set(resource, cache);
  }
  const previous = cache.get(base);
  if (previous) return previous;
  const kit = base.extend({
    services: [
      register => {
        register(IResourceService, resource);
        const slots = base.registry.tryGet(IEditorSlots);
        if (slots && resource.remoteResourceToLocal) {
          const binding = { resolveResource: resource.remoteResourceToLocal };
          register(IEditorSlots, {
            ...slots,
            Video: createAssetMedia(slots.Video, binding, "video"),
            Audio: createAssetMedia(slots.Audio, binding, "audio"),
          });
        }
      },
    ],
  });
  cache.set(base, kit);
  return kit;
}
function DesktopEditor({ editingContext, ...props }: WhiteboardTextEditorProps) {
  const board = useBoard();
  const kit =
    !props.contentId && getWhiteboardDocument(board)
      ? withBoardResources(board.getService(IResourceService), getWhiteboardBodyKit())
      : getContentKit();
  return (
    <ContentEditor
      {...props}
      kit={kit}
      editingContext={editingContext ? { ...editingContext, entityType: "whiteboard" } : undefined}
    />
  );
}

function ContentSnapshotObserver({
  contentId,
  onChange,
}: {
  contentId: number;
  onChange(value: Descendant[]): void;
}) {
  const { article } = useContentDocument(contentId);
  useEffect(() => {
    if (article) onChange(article.content as Descendant[]);
  }, [article, onChange]);
  return null;
}

const NO_EXTENSIONS: readonly WhiteboardExtension[] = [];
export type DesktopWhiteboardProps = Omit<WhiteboardProps, "extensions" | "services"> & {
  extensions?: readonly WhiteboardExtension[];
  onDockWidthChange?(width: number): void;
  documentResources?: import("@tau/shared/host-services").ResourceService;
  /** 独立白板页面开启 ⌘F 画布内查找；嵌入正文的小白板不接管全局查找 */
  enableFind?: boolean;
};

type SearchText = ReturnType<typeof createWhiteboardSearchText>;
const FindActiveContext = createContext<{ active: boolean; text: SearchText } | null>(null);

function FindContentObserver({
  id,
  contentId,
  text,
}: {
  id: string;
  contentId: number;
  text: SearchText;
}) {
  const { article, binding } = useContentDocument(contentId, undefined, { readonlyPreview: true });
  useEffect(() => {
    const sync = () => {
      const content =
        binding && !binding.doc.isDestroyed
          ? readNodeDocument(binding.doc).content
          : article?.content;
      if (content) text.set(id, content as Descendant[]);
      else text.remove(id);
    };
    sync();
    binding?.doc.on("update", sync);
    return () => {
      binding?.doc.off("update", sync);
      text.remove(id);
    };
  }, [article, binding, id, text]);
  return null;
}

function FindReferencedContents({ text }: { text: SearchText }) {
  const api = useBoard();
  const children = useSyncExternalStore(api.subscribe, () => api.children);
  const references: { id: string; contentId: number }[] = [];
  const visit = (nodes: BoardElement[]) => {
    for (const node of nodes) {
      if (node.type === "richtext" && typeof node.contentId === "number")
        references.push({ id: node.id, contentId: node.contentId });
      if (node.children) visit(node.children);
    }
  };
  visit(children);
  return references.map(reference => (
    <FindContentObserver
      key={`${reference.id}:${reference.contentId}`}
      {...reference}
      text={text}
    />
  ));
}

function WhiteboardFindLayer() {
  const api = useBoard();
  const context = useContext(FindActiveContext);
  const [searching, setSearching] = useState(false);
  const source = useMemo(() => {
    const base = createBoardFindSource(api);
    return {
      ...base,
      subscribe(listener: () => void) {
        setSearching(true);
        const stop = base.subscribe(listener);
        return () => {
          stop();
          setSearching(false);
        };
      },
    };
  }, [api]);
  useFindSource(source, Boolean(context?.active));
  return searching && context?.active ? <FindReferencedContents text={context.text} /> : null;
}

export const DesktopWhiteboard = forwardRef<WhiteboardRef, DesktopWhiteboardProps>((props, ref) => {
  const { enableFind, onPresentationModeChange, ...whiteboardProps } = props;
  const [presenting, setPresenting] = useState(false);
  const findActive = Boolean(enableFind && !presenting);
  const searchText = useMemo(createWhiteboardSearchText, []);
  const findContext = useMemo(
    () => ({ active: findActive, text: searchText }),
    [findActive, searchText]
  );
  const handlePresentationModeChange = useCallback(
    (next: boolean) => {
      setPresenting(next);
      onPresentationModeChange?.(next);
    },
    [onPresentationModeChange]
  );
  const { t } = useWhiteboardChromeI18n();
  const [databaseName] = useState(() => useSettingStore.getState().setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const [openedConnectionId] = useState(connectionId);
  const replaced = connectionId !== openedConnectionId;
  const isConnectionValid = useCallback(
    () => getDatabaseConnection(databaseName)?.connectionId === openedConnectionId,
    [databaseName, openedConnectionId]
  );
  const isCurrent = useCallback(
    () =>
      useSettingStore.getState().setting.database.active === databaseName && isConnectionValid(),
    [databaseName, isConnectionValid]
  );
  const pluginRuntime = useDesktopPlugins();
  const pluginRuntimeRef = useRef(pluginRuntime);
  pluginRuntimeRef.current = pluginRuntime;
  const dock = useWhiteboardDock(props);
  const resourceRef = useRef(props.documentResources);
  resourceRef.current = props.documentResources;
  const additionalExtensions = props.extensions ?? NO_EXTENSIONS;
  // 宿主服务注册表：与 extensions 同随 databaseName 重建（切库后正文命令必须指向新库）
  const services: ReturnType<typeof createServiceRegistry> = useMemo(() => {
    const commands = bindDatabaseCommands(contentCommands, { databaseName });
    const current = isCurrent;
    return createServiceRegistry(
      register =>
        register(IWhiteboardRichText, {
          countWords: desktopContentMetrics.count,
          extractText: content =>
            desktopContentMetrics.extractText(content, getContentKit().assembly.elementKinds),
          getSearchContent: searchText.get,
          subscribeSearchText: listener => {
            const stopText = searchText.subscribe(listener);
            const stopPlugins = desktopContentPlugins.subscribe(listener);
            return () => {
              stopText();
              stopPlugins();
            };
          },
          Editor: DesktopEditor,
          Observer: ContentSnapshotObserver,
          kit: (contentId?: number) =>
            !contentId && props.document
              ? withBoardResources(services.get(IResourceService), getWhiteboardBodyKit())
              : collaborationKit(getContentBinding(contentId), getContentKit()),
          content: {
            create: async (content, count) =>
              current() ? commands.createContent(content, count) : null,
            update: async (...args: Parameters<typeof commands.updateContent>) => {
              if (current()) return commands.updateContent(...args);
            },
            release: async (id: number) => {
              if (isConnectionValid()) return commands.deleteContent(id);
            },
            retain: async (id: number) => {
              if (current()) return commands.incrementContentRefCount(id);
            },
            unretain: async (id: number) => {
              if (isConnectionValid()) return commands.decrementContentRefCount(id);
            },
          },
          importMarkdown: importFromMarkdown,
        }),
      // uploadResource 失败返回 null，按 shared 契约归一为空串
      register =>
        register(IResourceService, {
          upload: async file =>
            resourceRef.current
              ? resourceRef.current.upload(file)
              : ((await uploadResource(file)) ?? ""),
          remoteResourceToLocal: async reference => {
            if (!resourceRef.current?.remoteResourceToLocal) throw new Error("此白板没有资源会话");
            return resourceRef.current.remoteResourceToLocal(reference);
          },
        }),
      register => register(IMediaInfoService, desktopMedia),
      register => register(IDownloadService, { download: url => downloadFile(url) })
    );
  }, [databaseName, isCurrent, isConnectionValid, props.document, searchText]);
  const extensionServices = useMemo(
    () =>
      createWhiteboardPluginServices(services, desktopContentPlugins.list(), pluginId => {
        if (useSettingStore.getState().setting.database.active !== databaseName)
          throw new Error("白板所属工作区已关闭");
        const runtime = pluginRuntimeRef.current;
        if (!runtime) throw new Error("插件尚未就绪，请稍后重试");
        return runtime.host.getStorage(pluginId);
      }),
    [services, databaseName]
  );
  const extensions = useMemo(() => {
    return [
      createArrowExtension(() =>
        props.document
          ? withBoardResources(services.get(IResourceService), getArrowLabelKit())
          : getArrowLabelKit()
      ),
      createGeometryExtension(() =>
        props.document
          ? withBoardResources(services.get(IResourceService), getDescriptionKit())
          : getDescriptionKit()
      ),
      createHandwriteExtension(),
      createDocumentExtension({
        Body: DocumentCard,
        Tool: DocumentTool,
        layers: [
          { id: "tau.document.reader", position: "canvas", component: DocumentReaderLayer },
          { id: "tau.document.insert", position: "canvas", component: QuickInsertLayer },
          { id: "tau.document.suggestions", position: "canvas", component: SuggestionLayer },
          { id: "tau.document.peek", position: "canvas", component: PeekLayer },
          { id: "tau.document.pdf-page", position: "outside", component: PdfPageTurnLayer },
        ],
      }),
      createExcerptExtension({
        Body: ExcerptCard,
        layers: [{ id: "tau.excerpt.source", position: "outside", component: ExcerptSourceLayer }],
      }),
      createWhiteboardReferenceExtension({
        Body: WhiteboardCard,
        Tool: WhiteboardTool,
        layers: [selectorLayer("whiteboard", WhiteboardSelectorModal)],
      }),
      createRichTextExtension({
        Selector: ContentSelector,
        layers: [
          { id: "tau.richtext.actions", position: "outside", component: RichTextActionsLayer },
        ],
      }),
      createImageExtension({
        actions: desktopMediaActions,
        Image: desktopMediaImage,
        Tool: ImageTool,
        layers: [selectorLayer("image", ImageSelectorModal)],
      }),
      createVideoExtension({
        actions: desktopMediaActions,
        videoSources: desktopVideoSources,
        Body: VideoElement,
        Tool: VideoTool,
        layers: [selectorLayer("video", VideoSelectorModal)],
      }),
      createAudioExtension({
        resolveUrl: async url => {
          const resolve = services.get(IResourceService).remoteResourceToLocal;
          if (!resolve) throw new Error("资源服务缺少本地化能力");
          const path = await resolve(url);
          return (await toLocalMediaPreviewUrl(path)).url;
        },
        resolveOnlineAudio: resolveDesktopOnlineAudio,
        actions: desktopMediaActions,
        audioSources: desktopAudioSources,
        Tool: AudioTool,
        layers: [selectorLayer("audio", AudioSelectorModal)],
      }),
      createMindExtension(ContentSelector),
      createWebviewExtension({
        Body: WebviewElement,
        Tool: WebviewTool,
        layers: [selectorLayer("webview", WebviewSelectorModal)],
      }),
      createFrameExtension(),
      createColumnExtension(),
      createFileImportExtension(),
      createInteractionExtension(),
      createClipboardExtension(),
      createExportExtension(captureBlobWithSnapdom),
      createPresentationExtension(),
      createImagePreviewExtension({ Image: desktopMediaImage }),
      defineWhiteboardExtension({
        id: "tau.desktop-materials",
        create: () => ({
          ingest: [materialIngest, excerptIngest],
        }),
      }),
      defineWhiteboardExtension({
        id: "tau.desktop-notes",
        create: () => ({
          layers: [{ id: "tau.desktop-notes.panels", position: "outside", component: NoteLayers }],
        }),
      }),
      ...(enableFind
        ? [
            defineWhiteboardExtension({
              id: "tau.desktop-find",
              create: () => ({
                layers: [
                  {
                    id: "tau.desktop-find.source",
                    position: "outside",
                    component: WhiteboardFindLayer,
                  },
                ],
              }),
            }),
          ]
        : []),
      ...additionalExtensions,
      ...desktopContentPlugins.whiteboardExtensions,
    ];
  }, [additionalExtensions, enableFind, services, props.document]);
  return (
    <FindActiveContext value={findContext}>
      <Whiteboard
        {...whiteboardProps}
        onPresentationModeChange={handlePresentationModeChange}
        readonly={props.readonly || replaced}
        onUpgradeApp={
          props.onUpgradeApp ?? (() => promptAppUpgrade({ reason: "whiteboard-readonly" }))
        }
        onChange={value => {
          if (isCurrent()) props.onChange?.(value);
        }}
        statusBarEnd={
          replaced ? <span role="status">{t("chrome.databaseChanged")}</span> : props.statusBarEnd
        }
        ref={ref}
        extensions={extensions}
        services={services}
        extensionServices={extensionServices}
        outline={props.outline ?? dock}
      />
    </FindActiveContext>
  );
});
DesktopWhiteboard.displayName = "DesktopWhiteboard";
export default DesktopWhiteboard;
import { desktopContentPlugins } from "../../../../shared/content-plugins";
