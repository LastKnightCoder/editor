/**
 * 导入窗口的纯状态机：组件只派发事件，副作用（扫描、执行、关闭来源）由 useImportSession 承担。
 * 守护两条契约：过期的扫描结果被丢弃；只有当前检查的计划能开始导入。
 * 在线令牌不进入状态，来源引用只记服务与公开来源身份。
 */

import type {
  ImportDiagnostic,
  ImportPhase,
  ImportPlan,
  ImportResult,
  ImportTarget,
} from "@tau/content-import";
import type { OnlineImportProvider } from "../../../../shared/content-import-online";
import type { ImportFormatCandidate } from "@/services/import-scan";
import type { ImportRecord } from "@/stores/useImportHistoryStore";

export type SourceRef =
  | { kind: "local"; input: string | readonly string[] }
  | { kind: "online"; provider: OnlineImportProvider; source: string };

export type Destination =
  | { kind: "new-project"; title: string }
  | {
      kind: "existing-project";
      projectId?: number;
      projectTitle?: string;
      parentItemId?: number;
      parentTitle?: string;
    }
  | { kind: "article" }
  | { kind: "card" };

export interface ReviewDraft {
  destination: Destination;
  selected: ReadonlySet<number>;
  tables: ReadonlySet<string>;
  useSourceTags: boolean;
  /** 用户改过勾选：换来源或换格式前需要确认 */
  dirty: boolean;
}

export type ScanFailure =
  | { kind: "empty"; dialect: string; diagnostics: readonly ImportDiagnostic[]; fileCount: number }
  | { kind: "error"; message: string };

export interface RunProgress {
  phase: ImportPhase;
  done: number;
  total: number;
  label?: string;
}

/** 已提交到资料库的累计（来自写入回执，不是计划数） */
export interface Committed {
  docs: number;
  assets: number;
  issues: number;
}

export interface ImportOutcome {
  result: ImportResult;
  recordId?: string;
  record?: ImportRecord;
  /** 计划导入的篇数（停止或中断时显示 已导入 / 计划） */
  planned: number;
  destination: Destination;
  /** 本机导入记录摘要是否保存成功；失败时撤销入口只在本窗口可用 */
  historySaved: boolean;
}

export type FlowState =
  | { stage: "pick" }
  | { stage: "connect"; provider: OnlineImportProvider; error?: string }
  | {
      stage: "scan";
      scanId: number;
      source: SourceRef;
      dialect?: string;
      done: number;
      total: number;
    }
  | { stage: "format"; scanId: number; source: SourceRef; candidates: ImportFormatCandidate[] }
  | { stage: "failed"; source: SourceRef; dialect?: string; failure: ScanFailure }
  | {
      stage: "review";
      source: SourceRef;
      plan: ImportPlan;
      draft: ReviewDraft;
      /** 用户手动指定的格式；缺省为自动识别 */
      dialect?: string;
    }
  | {
      stage: "run";
      source: SourceRef;
      plan: ImportPlan;
      draft: ReviewDraft;
      progress?: RunProgress;
      committed: Committed;
      stopping: boolean;
    }
  | { stage: "done"; source: SourceRef; outcome: ImportOutcome };

export type FlowEvent =
  | { type: "pick" }
  | { type: "connect"; provider: OnlineImportProvider; error?: string }
  | { type: "scan-start"; scanId: number; source: SourceRef; dialect?: string }
  | { type: "scan-progress"; scanId: number; done: number; total: number }
  | { type: "scan-done"; scanId: number; plan: ImportPlan; draft: ReviewDraft }
  | { type: "scan-ambiguous"; scanId: number; candidates: ImportFormatCandidate[] }
  | { type: "scan-failed"; scanId: number; message: string }
  | { type: "choose-format" }
  | { type: "draft"; patch: Partial<Omit<ReviewDraft, "dirty">> }
  | { type: "start"; plan: ImportPlan }
  | { type: "run-progress"; progress: RunProgress }
  | { type: "run-commit"; committed: Committed }
  | { type: "stopping" }
  | { type: "finish"; outcome: ImportOutcome };

export const initialFlow: FlowState = { stage: "pick" };

/** 导入或撤销进行中不能关闭；其余阶段关闭只释放只读来源 */
export const canClose = (state: FlowState) => state.stage !== "run";

const scanning = (state: FlowState, scanId: number) =>
  (state.stage === "scan" || state.stage === "format") && state.scanId === scanId;

export function importFlow(state: FlowState, event: FlowEvent): FlowState {
  if (
    state.stage === "run" &&
    !["run-progress", "run-commit", "stopping", "finish"].includes(event.type)
  )
    return state;
  switch (event.type) {
    case "pick":
      return { stage: "pick" };
    case "connect":
      return { stage: "connect", provider: event.provider, error: event.error };
    case "scan-start":
      return {
        stage: "scan",
        scanId: event.scanId,
        source: event.source,
        dialect: event.dialect,
        done: 0,
        total: 0,
      };
    case "scan-progress":
      return state.stage === "scan" && state.scanId === event.scanId
        ? { ...state, done: event.done, total: event.total }
        : state;
    case "scan-done": {
      if (!scanning(state, event.scanId) || state.stage !== "scan") return state;
      const { plan } = event;
      if (plan.docs.length === 0 && plan.tables.length === 0)
        return {
          stage: "failed",
          source: state.source,
          dialect: plan.dialect,
          failure: {
            kind: "empty",
            dialect: plan.dialect,
            diagnostics: plan.diagnostics ?? [],
            fileCount: plan.source.files.length,
          },
        };
      return {
        stage: "review",
        source: state.source,
        plan,
        draft: event.draft,
        dialect: state.dialect,
      };
    }
    case "scan-ambiguous":
      return state.stage === "scan" && state.scanId === event.scanId
        ? {
            stage: "format",
            scanId: event.scanId,
            source: state.source,
            candidates: event.candidates,
          }
        : state;
    case "scan-failed":
      if (state.stage !== "scan" || state.scanId !== event.scanId) return state;
      return state.source.kind === "online"
        ? { stage: "connect", provider: state.source.provider, error: event.message }
        : {
            stage: "failed",
            source: state.source,
            dialect: state.dialect,
            failure: { kind: "error", message: event.message },
          };
    case "choose-format":
      return state.stage === "failed" || state.stage === "review"
        ? { stage: "format", scanId: -1, source: state.source, candidates: [] }
        : state;
    case "draft": {
      if (state.stage !== "review") return state;
      const dirty =
        state.draft.dirty ||
        ("selected" in event.patch && event.patch.selected !== state.draft.selected) ||
        ("tables" in event.patch && event.patch.tables !== state.draft.tables);
      return { ...state, draft: { ...state.draft, ...event.patch, dirty } };
    }
    case "start":
      if (state.stage !== "review" || state.plan !== event.plan) return state;
      return {
        stage: "run",
        source: state.source,
        plan: state.plan,
        draft: state.draft,
        committed: { docs: 0, assets: 0, issues: 0 },
        stopping: false,
      };
    case "run-progress":
      return state.stage === "run" ? { ...state, progress: event.progress } : state;
    case "run-commit":
      return state.stage === "run" ? { ...state, committed: event.committed } : state;
    case "stopping":
      return state.stage === "run" ? { ...state, stopping: true } : state;
    case "finish":
      return state.stage === "run"
        ? { stage: "done", source: state.source, outcome: event.outcome }
        : state;
  }
}

export const targetOf = (destination: Destination): ImportTarget =>
  destination.kind === "article" || destination.kind === "card" ? destination.kind : "project";

/** 去向是否已经足够执行：新项目需要名字，已有项目需要选中项目 */
export const destinationReady = (destination: Destination) =>
  destination.kind === "new-project"
    ? !!destination.title.trim()
    : destination.kind === "existing-project"
      ? destination.projectId !== undefined
      : true;
