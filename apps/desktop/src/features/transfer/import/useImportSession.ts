/**
 * 导入窗口的副作用宿主：唯一持有来源会话、计划、取消控制与在线令牌。
 * 回调翻译成 importFlow 事件；卸载时中止扫描与导入、关闭来源并丢弃令牌。
 */

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ImportPlan, ImportResult } from "@tau/content-import";
import { executeImport, scanImport } from "@/services/batch-import";
import { ImportFormatAmbiguous } from "@/services/import-scan";
import { prepareImporters } from "@/services/content-importers";
import type { ImportWizardRequest } from "@/app/transferStore";
import type { OnlineImportProvider } from "../../../../shared/content-import-online";
import {
  importFlow,
  initialFlow,
  targetOf,
  type Destination,
  type ReviewDraft,
  type SourceRef,
} from "./importFlow";

const PROGRESS_INTERVAL = 100;

export const requestDestination = (request: ImportWizardRequest): Destination | undefined =>
  request.projectId !== undefined
    ? {
        kind: "existing-project",
        projectId: request.projectId,
        parentItemId: request.parentItemId,
      }
    : request.target === "article" || request.target === "card"
      ? { kind: request.target }
      : request.target === "project"
        ? { kind: "new-project", title: "" }
        : undefined;

export function useImportSession(request: ImportWizardRequest) {
  const [state, dispatch] = useReducer(importFlow, initialFlow);
  const mounted = useRef(true);
  const scanId = useRef(0);
  const scanAbort = useRef<AbortController | null>(null);
  const runAbort = useRef<AbortController | null>(null);
  const planRef = useRef<ImportPlan | null>(null);
  const tokenRef = useRef("");
  /** 连接失败回到表单时恢复输入；只在本窗口内存中 */
  const onlineDraft = useRef<{ provider: OnlineImportProvider; source: string } | null>(null);
  const lastDestination = useRef<Destination | undefined>(requestDestination(request));

  const releasePlan = useCallback(() => {
    const current = planRef.current;
    planRef.current = null;
    if (current) void current.source.close().catch(console.error);
  }, []);

  const cancelScan = useCallback(() => {
    ++scanId.current;
    scanAbort.current?.abort();
    scanAbort.current = null;
    releasePlan();
  }, [releasePlan]);

  const scan = useCallback(
    async (source: SourceRef, dialect?: string) => {
      if (!mounted.current || runAbort.current) return;
      cancelScan();
      const id = ++scanId.current;
      const controller = new AbortController();
      scanAbort.current = controller;
      dispatch({ type: "scan-start", scanId: id, source, dialect });
      const input =
        source.kind === "local"
          ? source.input
          : { provider: source.provider, source: source.source, token: tokenRef.current };
      let progressAt = 0;
      try {
        const plan = await scanImport(
          input,
          (done, total) => {
            const now = performance.now();
            if (
              id === scanId.current &&
              (done === total || now - progressAt >= PROGRESS_INTERVAL)
            ) {
              progressAt = now;
              dispatch({ type: "scan-progress", scanId: id, done, total });
            }
          },
          controller.signal,
          dialect
        );
        if (!mounted.current || controller.signal.aborted || id !== scanId.current) {
          await plan.source.close();
          return;
        }
        planRef.current = plan;
        const destination: Destination =
          lastDestination.current?.kind === "new-project" && !lastDestination.current.title.trim()
            ? { kind: "new-project", title: plan.source.name }
            : (lastDestination.current ?? { kind: "new-project", title: plan.source.name });
        const draft: ReviewDraft = {
          destination,
          selected: new Set(plan.docs.map(doc => doc.key)),
          tables: new Set(plan.tables.map(table => table.path)),
          useSourceTags: true,
          dirty: false,
        };
        dispatch({ type: "scan-done", scanId: id, plan, draft });
      } catch (error) {
        if (!mounted.current || id !== scanId.current) return;
        if (error instanceof ImportFormatAmbiguous)
          dispatch({ type: "scan-ambiguous", scanId: id, candidates: error.candidates });
        else
          dispatch({
            type: "scan-failed",
            scanId: id,
            message: error instanceof Error ? error.message : String(error),
          });
      } finally {
        if (scanAbort.current === controller) scanAbort.current = null;
      }
    },
    [cancelScan]
  );

  const pickLocal = useCallback(
    (input: string | readonly string[]) => void scan({ kind: "local", input }),
    [scan]
  );

  const connectOnline = useCallback(
    (provider: OnlineImportProvider, source: string, token: string) => {
      if (!mounted.current || runAbort.current) return;
      tokenRef.current = token;
      onlineDraft.current = { provider, source };
      void scan({ kind: "online", provider, source });
    },
    [scan]
  );

  const rescan = useCallback(
    (dialect?: string) => {
      if (state.stage === "pick" || state.stage === "connect" || state.stage === "run") return;
      void scan(state.source, dialect);
    },
    [scan, state]
  );

  const backToPick = useCallback(() => {
    if (!mounted.current || runAbort.current) return;
    cancelScan();
    tokenRef.current = "";
    onlineDraft.current = null;
    dispatch({ type: "pick" });
  }, [cancelScan]);

  const openConnect = useCallback(
    (provider: OnlineImportProvider) => {
      if (!mounted.current || runAbort.current) return;
      cancelScan();
      dispatch({ type: "connect", provider });
    },
    [cancelScan]
  );

  /** 手动选择格式：关闭当前计划，回到格式列表 */
  const chooseFormat = useCallback(() => {
    if (!mounted.current || runAbort.current) return;
    cancelScan();
    dispatch({ type: "choose-format" });
  }, [cancelScan]);

  const updateDraft = useCallback((patch: Partial<Omit<ReviewDraft, "dirty">>) => {
    if (patch.destination) lastDestination.current = patch.destination;
    dispatch({ type: "draft", patch });
  }, []);

  const start = useCallback(async () => {
    if (
      !mounted.current ||
      state.stage !== "review" ||
      planRef.current !== state.plan ||
      runAbort.current
    )
      return;
    const { plan, draft } = state;
    const controller = new AbortController();
    runAbort.current = controller;
    dispatch({ type: "start", plan });
    const closeSource = () => void plan.source.close().catch(console.error);
    controller.signal.addEventListener("abort", closeSource, { once: true });
    const destination = draft.destination;
    const target = targetOf(destination);
    const tables = draft.tables;
    const planned = plan.docs.filter(doc => draft.selected.has(doc.key)).length;
    let progressAt = 0;
    try {
      const outcome = await executeImport(
        plan,
        {
          target,
          projectId: destination.kind === "existing-project" ? destination.projectId : undefined,
          parentItemId:
            destination.kind === "existing-project" ? destination.parentItemId : undefined,
          projectTitle:
            destination.kind === "new-project"
              ? destination.title.trim() || plan.source.name
              : plan.source.name,
          selected: new Set(draft.selected),
          useSourceTags: draft.useSourceTags,
          importTables: tables.size > 0,
          selectedTables: tables,
        },
        {
          signal: controller.signal,
          onProgress: (phase, done, total, label) => {
            const now = performance.now();
            if (done === 1 || done === total || now - progressAt >= PROGRESS_INTERVAL) {
              progressAt = now;
              dispatch({ type: "run-progress", progress: { phase, done, total, label } });
            }
          },
          onCommit: result => {
            dispatch({
              type: "run-commit",
              committed: {
                docs: result.docCount,
                assets: result.assetCount,
                issues: result.issues.length,
              },
            });
          },
        }
      );
      dispatch({ type: "finish", outcome: { ...outcome, planned, destination } });
    } catch (error) {
      const result: ImportResult = {
        target,
        entityIds: [],
        databaseIds: [],
        docCount: 0,
        assetCount: 0,
        linkCount: 0,
        warnings: [],
        issues: [],
        stopped: controller.signal.aborted ? "canceled" : "failed",
        error: error instanceof Error ? error.message : String(error),
      };
      dispatch({
        type: "finish",
        outcome: { result, planned, destination, historySaved: true },
      });
    } finally {
      controller.signal.removeEventListener("abort", closeSource);
      runAbort.current = null;
      releasePlan();
      tokenRef.current = "";
    }
  }, [releasePlan, state]);

  const stop = useCallback(() => {
    if (!runAbort.current) return;
    dispatch({ type: "stopping" });
    runAbort.current.abort();
  }, []);

  useEffect(() => {
    mounted.current = true;
    void prepareImporters().catch(console.error);
    if (request.sourcePath) pickLocal(request.sourcePath);
    return () => {
      mounted.current = false;
      ++scanId.current;
      scanAbort.current?.abort();
      runAbort.current?.abort();
      releasePlan();
      tokenRef.current = "";
      onlineDraft.current = null;
    };
    // 来源请求只在挂载时读取一次；后续由用户在窗口内改变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onlineInitial = (provider: OnlineImportProvider) =>
    onlineDraft.current?.provider === provider
      ? { source: onlineDraft.current.source, token: tokenRef.current }
      : { source: "", token: "" };

  return {
    state,
    onlineInitial,
    pickLocal,
    connectOnline,
    openConnect,
    backToPick,
    rescan,
    chooseFormat,
    updateDraft,
    start,
    stop,
  };
}

export type ImportSession = ReturnType<typeof useImportSession>;
