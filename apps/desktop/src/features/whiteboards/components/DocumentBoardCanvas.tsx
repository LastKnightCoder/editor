import { useWhiteboardChromeI18n } from "../i18n-chrome";
import {
  createWhiteboardHostExecutors,
  registerActiveWhiteboardHost,
} from "@/services/whiteboard-documents/agent-scope";
import { whiteboardAgentTools } from "@/services/whiteboard-documents/agent-tools";
import { getWhiteboardBodyKit } from "@/features/shared/whiteboard/editorKit";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import {
  referenceWhiteboardEntity,
  resolveWhiteboardEntity,
  resolveWhiteboardDocumentResource,
  importWhiteboardDocumentResource,
  readWhiteboardDocumentResource,
  copyWhiteboardDocumentContent,
} from "@/commands/whiteboard-document";
import { useDesktopPlugins } from "@/app/plugins/context";
import { desktopContentPlugins } from "../../../../shared/content-plugins";
import type { WhiteboardContractCatalog } from "@tau/whiteboard/collaboration";
import {
  useEffect,
  useImperativeHandle,
  useInsertionEffect,
  useMemo,
  useRef,
  useLayoutEffect,
  useSyncExternalStore,
  type Ref,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Loading } from "@tau/ui";
import {
  createWhiteboardBinding,
  prepareBuiltinWhiteboardTypes,
} from "@tau/whiteboard/collaboration";
import type { WhiteboardExtension } from "@tau/whiteboard";
import Whiteboard from "@/features/shared/whiteboard/DesktopWhiteboard";
import useSettingStore from "@/stores/useSettingStore";
import {
  whiteboardDocumentEntry,
  whiteboardRemoteSync,
} from "@/services/whiteboard-documents/registry";
import type { WhiteboardDocumentClient } from "@/services/whiteboard-documents/client";
import { uploadWhiteboardResource } from "@/services/whiteboard-documents/resources";
import type { BoardCanvasHandle } from "./BoardCanvas";
import {
  PendingTransition,
  WhiteboardCollaborationBoundary,
  WhiteboardCollaborationBar,
  WhiteboardShareEntry,
} from "./WhiteboardCollaborationBar";
import { usePageOptional } from "@/page/PageProvider";

interface Props {
  contentId: number;
  documentId: string;
  pageId: string;
  extensions?: readonly WhiteboardExtension[];
  /** 独立白板页面提供元素树、共享入口和当前白板工具。 */
  standalone?: boolean;
  /** 外部强制只读（如只读正文里的嵌入式白板）。 */
  readonly?: boolean;
  /** 显式注册为活跃白板工具宿主时的优先级（如右侧 WhiteboardDock 高于背景白板页） */
  hostPriority?: number;
  hostActive?: boolean;
  onPresentationModeChange?: (value: boolean) => void;
  onDockWidthChange?: (value: number) => void;
  ref?: Ref<BoardCanvasHandle>;
}
export function DocumentBoardCanvas(props: Props) {
  const { t } = useWhiteboardChromeI18n();
  const pluginRevision = useSyncExternalStore(
    desktopContentPlugins.subscribe,
    desktopContentPlugins.getRevision,
    desktopContentPlugins.getRevision
  );
  const contracts = useQuery({
    queryKey: ["whiteboard-plugin-contracts", pluginRevision],
    queryFn: async () => {
      const catalog = await desktopContentPlugins.prepareWhiteboardContracts(),
        builtins = await prepareBuiltinWhiteboardTypes();
      const editor = await desktopContentPlugins.prepareEditorContracts(
        getWhiteboardBodyKit().extensions
      );
      const prepared = await Promise.all(
        Object.values(editor.dictionary).map(contract => {
          if (contract.domain !== "editor-node") throw new Error("正文契约领域不符");
          return prepareContentContract(contract.owner, {
            type: contract.type,
            dataVersion: contract.dataVersion,
            kind: contract.kind,
            isVoid: contract.isVoid,
            collaboration: { textFields: contract.textFields },
            resources: contract.resources,
          });
        })
      );
      return { catalog, builtins, editor, prepared };
    },
    staleTime: Infinity,
  });
  const databaseName = useSettingStore(state => state.setting.database.active);
  const entry = useMemo(
    () => whiteboardDocumentEntry({ databaseName, contentId: props.contentId }, props.documentId),
    [databaseName, props.contentId, props.documentId]
  );
  // Activity 停驻会回收普通 effect，插入期持有只在真实卸载或目标变化时释放。
  useInsertionEffect(() => entry.retain(), [entry]);
  const session = useSyncExternalStore(entry.subscribe, entry.getSnapshot, entry.getSnapshot);
  const retry = () => void entry.open().catch(() => undefined);
  useEffect(() => {
    void entry.open().catch(() => undefined);
  }, [entry]);
  if (contracts.isPending) return <Loading />;
  const error = session.error ?? contracts.error;
  const recovery = (
    <WhiteboardCollaborationBoundary resetKey={props.documentId}>
      <PendingTransition
        databaseName={databaseName}
        documentId={props.documentId}
        onSettled={retry}
      >
        <div role="alert" className="text-ink-2 p-3">
          {t(session.client ? "chrome.sessionFailed" : "chrome.documentFailed")}
          {error instanceof Error ? error.message : t("chrome.retryHint")}
          <Button onClick={() => void Promise.allSettled([entry.open(), contracts.refetch()])}>
            {t("chrome.retry")}
          </Button>
        </div>
      </PendingTransition>
    </WhiteboardCollaborationBoundary>
  );
  if (contracts.isError || !contracts.data) return recovery;
  if (!session.client || session.client.isDisposed)
    return session.phase === "error" ? recovery : <Loading />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {session.phase === "error" && recovery}
      {session.phase === "opening" && (
        <div role="status" className="text-ink-2 p-3">
          {t("chrome.sessionOpening")}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <BoundDocumentCanvas
          key={`${pluginRevision}:${session.client.viewId}`}
          {...props}
          client={session.client}
          catalog={contracts.data.catalog}
          builtins={contracts.data.builtins}
          editor={contracts.data.editor}
          editorPrepared={contracts.data.prepared}
        />
      </div>
    </div>
  );
}
function BoundDocumentCanvas({
  client,
  catalog,
  builtins,
  editor,
  editorPrepared,
  pageId,
  documentId,
  standalone,
  readonly: externalReadonlyProp,
  hostPriority,
  hostActive = true,
  extensions,
  ref,
  onPresentationModeChange,
  onDockWidthChange,
}: Props & {
  client: WhiteboardDocumentClient;
  catalog: WhiteboardContractCatalog;
  builtins: Awaited<ReturnType<typeof prepareBuiltinWhiteboardTypes>>;
  editor: Awaited<ReturnType<typeof desktopContentPlugins.prepareEditorContracts>>;
  editorPrepared: Awaited<ReturnType<typeof prepareContentContract>>[];
}) {
  const pluginRuntime = useDesktopPlugins(),
    runtimeRef = useRef(pluginRuntime);
  runtimeRef.current = pluginRuntime;
  const externalReadonly = Boolean(externalReadonlyProp);
  const externalReadonlyRef = useRef(externalReadonly);
  externalReadonlyRef.current = externalReadonly;
  const readReadonly = () => client.getSnapshot().frozen || client.getSnapshot().phase === "error";
  const sessionReadonly = useSyncExternalStore(client.subscribe, readReadonly, readReadonly);
  const readonly = externalReadonly || sessionReadonly;
  useInsertionEffect(() => client.retainModel(), [client]);
  const registerLeaveGuard = usePageOptional()?.registerLeaveGuard;
  const initialPage = useRef(pageId);
  const binding = useMemo(() => {
    const identity = client.identity;
    if (!identity) throw new Error("白板文档会话尚未打开");
    const activations = new Map<string, unknown>();
    return createWhiteboardBinding(client.model, {
      pageId: initialPage.current,
      documentId: identity.documentId,
      createContentCopy: async id => {
        await client.flush();
        if (!client.leaseId) throw new Error("白板会话已关闭");
        return copyWhiteboardDocumentContent(client.leaseId, id);
      },
      readResource: reference => {
        if (!client.leaseId) throw new Error("白板会话已关闭");
        return readWhiteboardDocumentResource(client.leaseId, reference);
      },
      uploadResource: file => {
        return uploadWhiteboardResource(
          client,
          new File([file.blob], file.name, { type: file.mime }),
          { preserveOriginal: true }
        );
      },
      importResource: (reference, source) => {
        if (!client.leaseId) throw new Error("白板会话已关闭");
        return importWhiteboardDocumentResource(client.leaseId, source, reference);
      },
      referenceEntity: (kind, id) => referenceWhiteboardEntity(identity.databaseName, kind, id),
      resolveEntity: reference => resolveWhiteboardEntity(identity.databaseName, reference),
      types: builtins.types,
      preparedContracts: [...builtins.prepared, ...editorPrepared],
      editorVersions: editor,
      catalog,
      canEditContract: entry => {
        try {
          const storage = runtimeRef.current?.host.getStorage(entry.contract.owner);
          if (!storage) return false;
          if (
            activations.has(entry.contract.owner) &&
            activations.get(entry.contract.owner) !== storage
          )
            return false;
          activations.set(entry.contract.owner, storage);
          return true;
        } catch {
          return false;
        }
      },
      coalesceLocalGesture: () => whiteboardRemoteSync(client)?.getSnapshot().phase === "local",
      canWrite: () =>
        !externalReadonlyRef.current &&
        !client.getSnapshot().frozen &&
        client.getSnapshot().phase !== "error",
    });
  }, [client, catalog, builtins, editor, editorPrepared]);
  useInsertionEffect(
    () => client.registerInputFlush(() => binding.flushInputs()),
    [client, binding]
  );
  useLayoutEffect(() => {
    if (binding.pageId !== pageId) binding.switchPage(pageId);
  }, [binding, pageId]);
  useImperativeHandle(
    ref,
    () => ({
      flush: () => client.flush(),
      document: {
        snapshot: () => client.model.read(),
        pageTitle: pageId => binding.pageTitle(pageId),
        duplicatePage: async pageId => {
          const id = await binding.duplicatePage(pageId);
          await client.flush();
          return id;
        },
        submit: async commands => {
          const result = binding.submit(commands);
          await client.flush();
          return result;
        },
      },
    }),
    [client, binding]
  );
  useEffect(() => {
    if (!registerLeaveGuard) return;
    return registerLeaveGuard(async () => {
      try {
        if (client.needsReopen || client.isDisposed) {
          await client.preservePending();
          return true;
        }
        await client.flush();
        return true;
      } catch {
        return false;
      }
    });
  }, [registerLeaveGuard, client]);
  const remoteSync = whiteboardRemoteSync(client);
  useLayoutEffect(() => {
    if (!hostActive || (!standalone && hostPriority === undefined)) return;
    const hostId = "whiteboard-" + crypto.randomUUID();
    const lifetime = new AbortController();
    const tools = whiteboardAgentTools(hostId, binding, client, remoteSync, lifetime.signal);
    const release = registerActiveWhiteboardHost({
      hostId,
      documentId,
      pageId,
      databaseName: client.target.databaseName,
      priority: hostPriority ?? 0,
      lifetime: lifetime.signal,
      executors: createWhiteboardHostExecutors(tools),
    });
    return () => {
      lifetime.abort();
      remoteSync?.reportAgent(null);
      release();
    };
  }, [binding, client, documentId, standalone, hostPriority, hostActive, pageId, remoteSync]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <WhiteboardCollaborationBoundary resetKey={client.viewId}>
        <WhiteboardCollaborationBar client={client} documentId={documentId} />
      </WhiteboardCollaborationBoundary>
      <div className="min-h-0 flex-1">
        <Whiteboard
          key={client.viewId}
          document={binding}
          presence={remoteSync ? { pageId, channel: remoteSync } : undefined}
          documentResources={{
            upload: file => uploadWhiteboardResource(client, file),
            remoteResourceToLocal: async reference => {
              if (!client.leaseId) throw new Error("白板会话已关闭");
              return resolveWhiteboardDocumentResource(client.leaseId, reference);
            },
          }}
          initData={[]}
          readonly={readonly}
          className="h-full w-full"
          showSidebar={standalone}
          enableFind={standalone}
          extensions={extensions}
          onPresentationModeChange={onPresentationModeChange}
          onDockWidthChange={onDockWidthChange}
          statusBarEnd={
            standalone ? (
              <WhiteboardCollaborationBoundary resetKey={client.viewId}>
                <WhiteboardShareEntry client={client} documentId={documentId} />
              </WhiteboardCollaborationBoundary>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}
