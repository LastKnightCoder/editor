/** 将 Tau 的持久化提交与引擎原生 undo journal 协调成同一步操作。 */

import {
  createCapabilityToken,
  definePlugin,
  PluginError,
  type PendingChange,
  type PluginContext,
} from "@embedpdf/react/runtime";
import type { ChangeOp } from "@embedpdf/engine";

export interface AnnotationChange {
  readonly original: PendingChange;
  opId: string;
}

interface PersistenceStep {
  undo: () => Promise<unknown>;
  redo: () => Promise<unknown>;
}

interface HistoryEntry extends PersistenceStep {
  change: AnnotationChange;
}

export interface AnnotationHistory {
  applyRestore: (ops: readonly ChangeOp[]) => Promise<void>;
  run: <T>(operation: () => Promise<T>) => Promise<T>;
  capture: <T>(write: () => Promise<T>) => Promise<{ value: T; changes: AnnotationChange[] }>;
  reverse: (change: AnnotationChange, direction: "undo" | "redo") => Promise<void>;
  record: (change: AnnotationChange, persistence: PersistenceStep) => () => Promise<boolean>;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
}

export const ANNOTATION_HISTORY = createCapabilityToken<AnnotationHistory>(
  "tau-annotation-history",
  {
    promises: {
      applyRestore: true,
      run: true,
      capture: true,
      reverse: true,
      undo: true,
      redo: true,
    },
  }
);

export const annotationHistoryPlugin = () =>
  definePlugin({
    id: "tau-annotation-history",
    token: ANNOTATION_HISTORY,
    scope: "document",
    create: createAnnotationHistory,
  });

function createAnnotationHistory(ctx: PluginContext) {
  const queue = ctx.serialQueue();
  const undo: HistoryEntry[] = [];
  const redo: HistoryEntry[] = [];
  let closed = false;
  ctx.cleanup(() => {
    closed = true;
  });
  ctx.onSettle(() => queue.idle());

  const run: AnnotationHistory["run"] = operation =>
    queue(async () => {
      if (closed) throw new PluginError("instance-closed", ctx.id, "PDF 已关闭");
      return operation();
    });

  const reverse: AnnotationHistory["reverse"] = async (change, direction) => {
    if (closed) return;
    const applied = ctx.changes.stage({
      label: change.original.label,
      undoOf: change.opId,
      shows: direction === "undo" ? change.original.undo : change.original.shows,
    });
    await applied.result;
    change.opId = applied.opId;
  };

  const replay = async (entry: HistoryEntry, direction: "undo" | "redo") => {
    const from = direction === "undo" ? undo : redo;
    const to = direction === "undo" ? redo : undo;
    if (!from.includes(entry)) return false;
    await reverse(entry.change, direction);
    try {
      await entry[direction]();
    } catch (error) {
      await reverse(entry.change, direction === "undo" ? "redo" : "undo");
      throw error;
    }
    from.splice(from.indexOf(entry), 1);
    to.push(entry);
    return true;
  };

  const capture: AnnotationHistory["capture"] = async write => {
    const pending: PendingChange[] = [];
    const off = ctx.changes.onStaged(change => {
      if (change.history && change.undoOf === null) pending.push(change);
    });
    try {
      const value = await write();
      const results = await Promise.all(pending.map(change => change.result));
      return {
        value,
        changes: pending.flatMap((change, index) =>
          results[index].meta.undoable ? [{ original: change, opId: change.opId }] : []
        ),
      };
    } catch (error) {
      const results = await Promise.allSettled(pending.map(change => change.result));
      for (let index = pending.length - 1; index >= 0; index--) {
        const result = results[index];
        if (result.status === "fulfilled" && result.value.meta.undoable) {
          await reverse({ original: pending[index], opId: pending[index].opId }, "undo");
        }
      }
      throw error;
    } finally {
      off();
    }
  };

  const api: AnnotationHistory = {
    applyRestore: async ops => {
      if (closed) throw new PluginError("instance-closed", ctx.id, "PDF 已关闭");
      await ctx.changes.stage({ label: { key: "annotation.update" }, ops, history: false }).result;
    },
    run,
    capture,
    reverse,
    record: (change, persistence) => {
      const entry = { change, ...persistence };
      if (!closed) {
        undo.push(entry);
        if (undo.length > 100) undo.shift();
        redo.length = 0;
      }
      // 离开页面后的 Toast 仍可恢复数据库，关闭的引擎由 reverse 跳过。
      return () => queue(() => replay(entry, "undo"));
    },
    undo: () => run(async () => (undo.length ? replay(undo[undo.length - 1], "undo") : false)),
    redo: () => run(async () => (redo.length ? replay(redo[redo.length - 1], "redo") : false)),
  };
  return { api };
}
