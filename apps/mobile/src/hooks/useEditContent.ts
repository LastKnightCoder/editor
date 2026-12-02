import type { ContentEditIssue } from "../services/content-edit-issue";
import { registerContentWriter } from "../services/contentWriteCoordinator";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  assertContentWriteContext,
  captureContentWriteContext,
  type ContentWriteContext,
} from "../services/content-write-context";
import {
  activeDatabase,
  databaseReplacementState,
  subscribeDatabaseReplacement,
} from "../services/database-runtime";
import { useMemoizedFn, useThrottleFn } from "ahooks";
import type { Descendant } from "slate";
import * as tauri from "../services/tauri";
import { parseInvokeError } from "../services/errors";
import type { ContentDetailResponse } from "../types";
import type { ContentCheckpointBinding } from "../services/local-content-checkpoint";
import { contentProjectionsEqual } from "@tau/collaboration";
import {
  EMPTY_EDITOR_CONTENT,
  getContentLength,
  normalizeEditorContent,
} from "../features/cards/editorContentUtils";
import {
  createContentSyncSourceId,
  publishContentUpdate,
  subscribeContentUpdate,
} from "../features/cards/contentSyncBus";

type UseEditContentOptions = {
  transport?: {
    load(contentId: number): Promise<ContentDetailResponse>;
    save(payload: Parameters<typeof tauri.updateContent>[0]): Promise<ContentDetailResponse>;
  };
  guard?: () => void;
  canWrite?: () => boolean;
  wait?: number;
  beforeSave?: () => Promise<void>;
  checkpoint?: () => ContentCheckpointBinding | undefined;
  onSaved?: (detail: ContentDetailResponse) => void;
  onSaveError?: (error: unknown) => void;
  onContentSync?: (content: Descendant[]) => void;
  /** 协作正文由会话负责保存；本机正文走 direct。 */
  saveMode?: "direct" | false;
  /** 变化时强制重拉一次（页面 onResume 等）；拉回内容与当前一致则不重建编辑器 */
  refreshKey?: number | string;
  /** 首载/重拉成功：完整响应透出（含元数据），调用方不必再发一次 getContentDetail */
  onLoaded?: (detail: ContentDetailResponse) => void;
  onLoadError?: (error: unknown) => void;
};
type SaveRequest = { content: Descendant[]; context: ContentWriteContext; sequence: number };

type UseEditContentResult = {
  content: Descendant[];
  syncVersion: number;
  loading: boolean;
  saving: boolean;
  issue?: ContentEditIssue;
  handleEditorContentChange: (content: Descendant[], contracts?: ContentContractDictionary) => void;
  flushNow: () => Promise<boolean>;
  retryLastFailed: () => Promise<boolean>;
  handleStateChange: () => void;
  acceptInitialized: (detail: ContentDetailResponse) => void;
};

export function useEditContent(
  contentId: number | undefined,
  options?: UseEditContentOptions
): UseEditContentResult {
  const [content, setContent] = useState<Descendant[]>(EMPTY_EDITOR_CONTENT);
  const [syncVersion, setSyncVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState<ContentEditIssue>();

  const metadataRef = useRef<ContentDetailResponse | undefined>(undefined);
  const databaseName = activeDatabase();
  const replacement = useSyncExternalStore(subscribeDatabaseReplacement, () =>
    databaseReplacementState(databaseName)
  );
  const writeContextRef = useRef<ContentWriteContext | undefined>(undefined);
  const replacementVersionRef = useRef(replacement.version);
  const latestRequestRef = useRef<SaveRequest | null>(null);
  const writeTail = useRef<Promise<boolean>>(Promise.resolve(true));
  const sourceIdRef = useRef(createContentSyncSourceId());
  const latestContentRef = useRef<Descendant[]>(EMPTY_EDITOR_CONTENT);
  const lastSavedSnapshotRef = useRef(JSON.stringify(EMPTY_EDITOR_CONTENT));
  const lastFailedContentRef = useRef<SaveRequest | null>(null);
  const loadRequestSeqRef = useRef(0);
  const onLoadedRef = useRef(options?.onLoaded);
  onLoadedRef.current = options?.onLoaded;
  const onLoadErrorRef = useRef(options?.onLoadError);
  onLoadErrorRef.current = options?.onLoadError;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const notifyContentSync = useMemoizedFn((next: Descendant[]) => {
    options?.onContentSync?.(next);
  });

  const saveContent = useMemoizedFn((request: SaveRequest) => {
    const requested = request.content;
    const generation = request.sequence;
    const write = writeTail.current.then(async () => {
      if (generation !== loadRequestSeqRef.current) return false;
      if (!contentId || contentId <= 0) {
        return false;
      }
      if (options?.saveMode === false) {
        return true;
      }

      const normalized = normalizeEditorContent(requested);
      const nextSnapshot = JSON.stringify(normalized);
      if (
        nextSnapshot === lastSavedSnapshotRef.current &&
        !optionsRef.current?.checkpoint?.()?.dirty
      ) {
        return true;
      }

      setSaving(true);
      setIssue(undefined);
      try {
        assertContentWriteContext(request.context);
        optionsRef.current?.guard?.();
        if (optionsRef.current?.canWrite?.() === false) throw new Error("当前正文不可编辑");
        await options?.beforeSave?.();
        if (generation !== loadRequestSeqRef.current) return false;
        assertContentWriteContext(request.context);
        optionsRef.current?.guard?.();
        if (optionsRef.current?.canWrite?.() === false) throw new Error("当前正文不可编辑");
        const count = getContentLength(normalized);
        const write = options?.transport?.save ?? tauri.updateContent;
        const checkpoint = optionsRef.current?.checkpoint?.();
        if (optionsRef.current?.checkpoint && !checkpoint)
          throw new Error("CONTENT_SESSION_PENDING: 正文尚未就绪，输入已保留");
        const updatedDetail = checkpoint
          ? await checkpoint.save(write)
          : await write({
              contentId,
              writeContext: request.context,
              content: normalized,
              count,
              contracts: metadataRef.current?.contracts ?? undefined,
              expectedRevision: metadataRef.current?.revision ?? undefined,
              expectedDocumentId: metadataRef.current?.documentId ?? undefined,
              expectedSourceId: metadataRef.current?.librarySourceId ?? undefined,
            });
        assertContentWriteContext(request.context);
        options?.guard?.();
        const savedContent = normalizeEditorContent(updatedDetail.content);
        const savedCount = updatedDetail.count;
        const updateTime = updatedDetail.updateTime;

        if (generation !== loadRequestSeqRef.current) return true;
        metadataRef.current = {
          ...updatedDetail,
          contracts: updatedDetail.contracts
            ? { ...updatedDetail.contracts, ...metadataRef.current?.contracts }
            : undefined,
        };
        const unchanged = checkpoint
          ? contentProjectionsEqual(latestContentRef.current, savedContent)
          : JSON.stringify(latestContentRef.current) === nextSnapshot;
        if (unchanged) latestContentRef.current = savedContent;
        lastSavedSnapshotRef.current = JSON.stringify(savedContent);
        lastFailedContentRef.current = null;
        if (checkpoint && unchanged && !checkpoint.dirty) latestRequestRef.current = null;
        publishContentUpdate({
          contentId,
          content: savedContent,
          sourceId: sourceIdRef.current,
          updateTime,
          count: savedCount,
          document: updatedDetail,
        });
        if (unchanged) notifyContentSync(savedContent);
        options?.onSaved?.(updatedDetail);
        return true;
      } catch (saveError) {
        if (generation !== loadRequestSeqRef.current) return false;
        try {
          assertContentWriteContext(request.context);
        } catch {
          return false;
        }
        lastFailedContentRef.current = String(saveError).includes("DATABASE_REPLACED")
          ? null
          : request;
        // 协作内容被数据库层守卫拒绝直写：给出明确指引而非通用保存失败
        const parsed = parseInvokeError(saveError);
        setIssue({
          kind:
            parsed.code === "COLLABORATION_WRITE_REQUIRED"
              ? "collaboration-required"
              : "save-failed",
          cause: saveError,
        });
        options?.onSaveError?.(saveError);
        return false;
      } finally {
        if (generation === loadRequestSeqRef.current) setSaving(false);
      }
    });
    writeTail.current = write;
    return write;
  });

  const { run: throttledSave, cancel: cancelThrottledSave } = useThrottleFn(
    (request: SaveRequest) => {
      void saveContent(request);
    },
    {
      wait: options?.wait ?? 1000,
      leading: false,
      trailing: true,
    }
  );

  const handleEditorContentChange = useMemoizedFn(
    (next: Descendant[], contracts?: ContentContractDictionary) => {
      if (options?.canWrite?.() === false) return;
      options?.guard?.();
      if (metadataRef.current && contracts)
        metadataRef.current = { ...metadataRef.current, contracts };
      const normalized = normalizeEditorContent(next);
      const context = writeContextRef.current;
      if (!context) return;
      try {
        assertContentWriteContext(context);
      } catch {
        return;
      }
      latestContentRef.current = normalized;
      const request = {
        content: structuredClone(normalized),
        context,
        sequence: loadRequestSeqRef.current,
      };
      latestRequestRef.current = request;
      throttledSave(request);
    }
  );

  const handleStateChange = useMemoizedFn(() => {
    if (optionsRef.current?.canWrite?.() === false || optionsRef.current?.saveMode === false)
      return;
    const context = writeContextRef.current;
    if (!context) return;
    try {
      assertContentWriteContext(context);
      optionsRef.current?.guard?.();
    } catch {
      return;
    }
    const request = {
      content: structuredClone(latestContentRef.current),
      context,
      sequence: loadRequestSeqRef.current,
    };
    latestRequestRef.current = request;
    throttledSave(request);
  });

  const acceptInitialized = useMemoizedFn((detail: ContentDetailResponse) => {
    if (detail.contentId !== contentId) return;
    metadataRef.current = detail;
    lastSavedSnapshotRef.current = JSON.stringify(normalizeEditorContent(detail.content));
    optionsRef.current?.onSaved?.(detail);
  });

  const flushNow = useMemoizedFn(async () => {
    cancelThrottledSave();
    if (!latestRequestRef.current && optionsRef.current?.checkpoint?.()?.dirty) {
      const context = writeContextRef.current;
      if (context)
        latestRequestRef.current = {
          content: structuredClone(latestContentRef.current),
          context,
          sequence: loadRequestSeqRef.current,
        };
    }
    const saved = latestRequestRef.current
      ? await saveContent(latestRequestRef.current)
      : await writeTail.current;
    return saved && !optionsRef.current?.checkpoint?.()?.dirty;
  });

  const retryLastFailed = useMemoizedFn(async () => {
    cancelThrottledSave();
    if (!lastFailedContentRef.current) {
      return true;
    }
    return await saveContent(lastFailedContentRef.current);
  });

  const [documentIdentity, setDocumentIdentity] = useState<{
    library: string;
    document: string;
    contentId: number;
  }>();
  useEffect(() => {
    if (
      !documentIdentity ||
      documentIdentity.contentId !== contentId ||
      options?.saveMode === false
    )
      return;
    return registerContentWriter(documentIdentity.library, documentIdentity.document, {
      receive: async detail => {
        const checkpoint = optionsRef.current?.checkpoint?.();
        if (!checkpoint) return false;
        await checkpoint.receive(detail);
        return true;
      },
      flush: flushNow,
      clean: () =>
        optionsRef.current?.checkpoint
          ? optionsRef.current.checkpoint()?.dirty === false
          : JSON.stringify(latestContentRef.current) === lastSavedSnapshotRef.current,
    });
  }, [documentIdentity, contentId, options?.saveMode, flushNow]);

  const refreshKey = options?.refreshKey;
  useEffect(() => {
    const requestSeq = ++loadRequestSeqRef.current;
    const pendingRequest = latestRequestRef.current;
    const failedRequest = lastFailedContentRef.current;
    const preserveSession =
      !!optionsRef.current?.checkpoint &&
      metadataRef.current?.contentId === contentId &&
      replacementVersionRef.current === replacement.version &&
      writeContextRef.current?.database === databaseName;
    cancelThrottledSave();
    latestRequestRef.current =
      preserveSession && pendingRequest ? { ...pendingRequest, sequence: requestSeq } : null;
    lastFailedContentRef.current =
      preserveSession && failedRequest ? { ...failedRequest, sequence: requestSeq } : null;
    if (!preserveSession) writeContextRef.current = undefined;
    if (replacementVersionRef.current !== replacement.version) {
      replacementVersionRef.current = replacement.version;
      metadataRef.current = undefined;
      latestContentRef.current = EMPTY_EDITOR_CONTENT;
      lastSavedSnapshotRef.current = JSON.stringify(EMPTY_EDITOR_CONTENT);
      writeTail.current = Promise.resolve(true);
      setDocumentIdentity(undefined);
      setSaving(false);
    }
    if (replacement.active) {
      writeTail.current = Promise.resolve(true);
      setSaving(false);
      return;
    }
    const nextId = contentId ?? -1;
    if (nextId <= 0) {
      latestContentRef.current = EMPTY_EDITOR_CONTENT;
      lastSavedSnapshotRef.current = JSON.stringify(EMPTY_EDITOR_CONTENT);
      lastFailedContentRef.current = null;
      setContent(EMPTY_EDITOR_CONTENT);
      setIssue(undefined);
      setLoading(false);
      notifyContentSync(EMPTY_EDITOR_CONTENT);
      return;
    }

    if (!preserveSession) setLoading(true);
    setIssue(undefined);
    const current = optionsRef.current;
    Promise.resolve()
      .then(async () => {
        const context = await captureContentWriteContext(databaseName);
        current?.guard?.();
        const result = await (current?.transport?.load ?? tauri.getContentDetail)(nextId);
        assertContentWriteContext(context);
        return { result, context };
      })
      .then(async ({ result, context }) => {
        if (loadRequestSeqRef.current !== requestSeq) {
          return;
        }
        current?.guard?.();
        writeContextRef.current = context;
        if (preserveSession && current?.checkpoint) {
          await current.checkpoint()?.receive(result);
          if (loadRequestSeqRef.current !== requestSeq) return;
          metadataRef.current = result;
          lastSavedSnapshotRef.current = JSON.stringify(normalizeEditorContent(result.content));
          onLoadedRef.current?.(result);
          if (latestRequestRef.current) throttledSave(latestRequestRef.current);
          return;
        }
        const incoming = JSON.stringify(normalizeEditorContent(result.content));
        if (
          current?.transport &&
          pendingRequest?.context.database === context.database &&
          pendingRequest.context.generation === context.generation &&
          pendingRequest.context.version === context.version &&
          metadataRef.current?.contentId === nextId &&
          JSON.stringify(latestContentRef.current) !== lastSavedSnapshotRef.current &&
          incoming !== JSON.stringify(latestContentRef.current)
        ) {
          latestRequestRef.current = { ...pendingRequest, sequence: requestSeq };
          lastFailedContentRef.current = failedRequest
            ? { ...failedRequest, sequence: requestSeq }
            : null;
          setIssue({ kind: "refresh-conflict" });
          return;
        }
        metadataRef.current = result;
        setDocumentIdentity(
          result.librarySourceId && result.documentId
            ? { library: result.librarySourceId, document: result.documentId, contentId: nextId }
            : undefined
        );
        const loaded = normalizeEditorContent(result.content);
        const snapshot = JSON.stringify(loaded);
        latestContentRef.current = loaded;
        lastFailedContentRef.current = null;
        // refreshKey 重拉时内容可能未变（本地刚保存过），快照一致就不 bump
        // syncVersion，避免编辑器因 key 变化整树重建
        if (snapshot !== lastSavedSnapshotRef.current) {
          lastSavedSnapshotRef.current = snapshot;
          setContent(loaded);
          setSyncVersion(value => value + 1);
          notifyContentSync(loaded);
        }
        onLoadedRef.current?.(result);
      })
      .catch(loadError => {
        if (loadRequestSeqRef.current !== requestSeq) {
          return;
        }
        setIssue({ kind: "load-failed", cause: loadError });
        onLoadErrorRef.current?.(loadError);
      })
      .finally(() => {
        if (loadRequestSeqRef.current === requestSeq) {
          setLoading(false);
        }
      });
    return () => {
      if (loadRequestSeqRef.current === requestSeq) loadRequestSeqRef.current++;
    };
  }, [
    contentId,
    refreshKey,
    notifyContentSync,
    databaseName,
    replacement.version,
    replacement.active,
    cancelThrottledSave,
  ]);

  useEffect(() => {
    const nextId = contentId ?? -1;
    if (nextId <= 0) {
      return;
    }
    return subscribeContentUpdate(nextId, sourceIdRef.current, (nextContent, metadata) => {
      try {
        optionsRef.current?.guard?.();
      } catch {
        return;
      }
      if (optionsRef.current?.checkpoint) {
        if (
          !metadata ||
          (metadataRef.current?.librarySourceId &&
            metadata.librarySourceId !== metadataRef.current.librarySourceId)
        )
          return;
        const sequence = loadRequestSeqRef.current;
        const checkpoint = optionsRef.current.checkpoint();
        if (!checkpoint) {
          metadataRef.current = metadata;
          onLoadedRef.current?.(metadata);
          return;
        }
        void checkpoint
          .receive(metadata)
          .then(() => {
            if (sequence !== loadRequestSeqRef.current) return;
            metadataRef.current = metadata;
            lastSavedSnapshotRef.current = JSON.stringify(normalizeEditorContent(metadata.content));
            setIssue(undefined);
            onLoadedRef.current?.(metadata);
          })
          .catch(cause => {
            if (sequence === loadRequestSeqRef.current) setIssue({ kind: "save-failed", cause });
          });
        return;
      }
      if (
        JSON.stringify(latestContentRef.current) !== lastSavedSnapshotRef.current &&
        JSON.stringify(nextContent) !== JSON.stringify(latestContentRef.current)
      ) {
        setIssue({ kind: "view-conflict" });
        return;
      }
      if (metadata) metadataRef.current = metadata;
      const normalized = normalizeEditorContent(nextContent);
      latestContentRef.current = normalized;
      lastSavedSnapshotRef.current = JSON.stringify(normalized);
      lastFailedContentRef.current = null;
      setContent(normalized);
      latestRequestRef.current = null;
      setSyncVersion(value => value + 1);
      setIssue(undefined);
      notifyContentSync(normalized);
    });
  }, [contentId, notifyContentSync]);

  useEffect(() => {
    return () => {
      cancelThrottledSave();
    };
  }, [cancelThrottledSave]);

  return {
    content,
    syncVersion,
    loading,
    saving,
    issue,
    handleEditorContentChange,
    flushNow,
    retryLastFailed,
    handleStateChange,
    acceptInitialized,
  };
}
