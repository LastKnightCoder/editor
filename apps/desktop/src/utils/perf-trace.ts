import {
  PERF_BATCH_SIZE,
  PERF_EVENT_CHANNEL,
  parsePerfContext,
  type PerfContext,
  type PerfInput,
  type PerfTrace,
} from "../../shared/perf-diagnostics";

let page: PerfContext = {};
let editorCount = 0;
let focusedEditor: { id: string; contentId?: number; blockCount?: number } | undefined;
let sequence = 0;
const prefix = Math.random().toString(36).slice(2, 10);
let queue: PerfInput[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let dropped = 0;
let current: PerfTrace | undefined;
let sendWindow = 0;
let sends = 0;

function context(): PerfContext {
  return {
    ...page,
    pageKey: page.pageKey,
    pageId: page.pageId,
    contentId: undefined,
    editorId: undefined,
    role: window.electron?.windowRole,
    editorCount,
    ...(focusedEditor
      ? {
          editorId: focusedEditor.id,
          contentId: focusedEditor.contentId,
          blockCount: focusedEditor.blockCount,
        }
      : {}),
    visible: !document.hidden,
    focused: document.hasFocus(),
  };
}

export const currentPerfContext = (): PerfContext => context();

const phaseSamples = new Map<
  string,
  {
    label: string;
    context: PerfContext;
    t: number;
    count: number;
    total: number;
    max: number;
    inputCount?: number;
    outputCount?: number;
  }
>();
let phaseTimer: ReturnType<typeof setTimeout> | undefined;
let phaseDropped = 0;

export function flushPerfPhases(): void {
  if (phaseTimer) clearTimeout(phaseTimer);
  phaseTimer = undefined;
  const samples = [...phaseSamples.values()];
  phaseSamples.clear();
  for (const row of samples)
    reportPerfEvent({
      t: row.t,
      kind: "stage",
      label: row.label,
      ms: row.max,
      context: row.context,
      values: {
        sampleCount: row.count,
        meanMs: row.total / row.count,
        maxMs: row.max,
        ...(row.inputCount === undefined ? {} : { inputCount: row.inputCount }),
        ...(row.outputCount === undefined ? {} : { outputCount: row.outputCount }),
      },
    });
  if (phaseDropped) {
    reportPerfEvent({
      kind: "collector",
      label: "editor.phase-overflow",
      values: { dropped: phaseDropped },
    });
    phaseDropped = 0;
  }
}

/** 同步热点只聚合耗时与规模，避免每次输入产生一组操作开始/结束事件。 */
export function measurePerfPhase<T>(
  label: string,
  run: () => T,
  inputCount?: number,
  extra?: PerfContext
): T {
  if (typeof window === "undefined" || !window.electron) return run();
  const started = performance.now();
  const captured = { ...context(), ...extra };
  if (extra && Object.hasOwn(extra, "contentId") && extra.contentId !== focusedEditor?.contentId) {
    captured.editorId = undefined;
    captured.blockCount = undefined;
  }
  let result: T | undefined;
  try {
    result = run();
    return result;
  } finally {
    const ms = performance.now() - started;
    const key = `${label}:${captured.editorId ?? captured.contentId ?? "window"}`;
    const row = phaseSamples.get(key);
    if (row) {
      row.count++;
      row.total += ms;
      if (ms >= row.max) {
        row.max = ms;
        row.t = performance.timeOrigin + started;
        row.context = captured;
        row.inputCount = inputCount;
        row.outputCount = typeof result === "number" ? result : undefined;
      }
    } else if (phaseSamples.size < 32) {
      phaseSamples.set(key, {
        label,
        context: captured,
        t: performance.timeOrigin + started,
        count: 1,
        total: ms,
        max: ms,
        inputCount,
        outputCount: typeof result === "number" ? result : undefined,
      });
    } else {
      phaseDropped++;
    }
    phaseTimer ??= setTimeout(flushPerfPhases, 5000);
  }
}

export function flushPerfEvents(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (!queue.length && !dropped) return;
  const now = Date.now();
  if (now - sendWindow >= 1000) {
    sendWindow = now;
    sends = 0;
  }
  if (sends >= 8) {
    timer = setTimeout(flushPerfEvents, Math.max(1, 1000 - (now - sendWindow)));
    return;
  }
  const bridge = window.electron;
  if (!bridge) {
    queue = [];
    dropped = 0;
    return;
  }
  const events = queue;
  queue = [];
  sends++;
  try {
    bridge.send(PERF_EVENT_CHANNEL, { events, dropped });
    dropped = 0;
  } catch {
    dropped += events.length;
  }
}

export function reportPerfEvent(input: Omit<PerfInput, "t"> & { t?: number }, urgent = false) {
  if (!window.electron) return;
  if (queue.length >= PERF_BATCH_SIZE) {
    dropped++;
    return;
  }
  queue.push({ ...input, t: input.t ?? Date.now(), context: { ...context(), ...input.context } });
  if (urgent) flushPerfEvents();
  else timer ??= setTimeout(flushPerfEvents, 1000);
}

export function setPerfPageContext(next: PerfContext) {
  page = parsePerfContext(next);
  reportPerfEvent({ kind: "context" }, true);
}

export function registerPerfEditor(contentId?: number) {
  const id = `${prefix}-editor-${++sequence}`;
  const editor = { id, contentId, blockCount: 0 };
  editorCount++;
  let disposed = false;
  reportPerfEvent({ kind: "context" });
  return {
    id,
    size(blockCount: number) {
      if (!disposed && Number.isFinite(blockCount) && blockCount >= 0)
        editor.blockCount = blockCount;
    },
    focus(active: boolean) {
      if (disposed) return;
      if (active) focusedEditor = editor;
      else if (focusedEditor?.id === id) focusedEditor = undefined;
      reportPerfEvent({ kind: "context" });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      editorCount--;
      if (focusedEditor?.id === id) focusedEditor = undefined;
      reportPerfEvent({ kind: "context" });
    },
  };
}

export const currentPerfTrace = () => current;

/** 仅在调用入口设置作用域；跨 await 的调用方显式捕获 trace，避免并发串线。 */
export function runWithPerfTrace<T>(trace: PerfTrace | undefined, run: () => T): T {
  const previous = current;
  current = trace;
  try {
    return run();
  } finally {
    current = previous;
  }
}

export function beginPerfOperation(
  label: string,
  extra: PerfContext = {},
  values?: Record<string, number>
) {
  const trace: PerfTrace = {
    operationId: `${prefix}-${++sequence}`,
    context: { ...context(), ...current?.context, ...parsePerfContext(extra) },
  };
  if (Object.hasOwn(extra, "contentId") && extra.contentId === undefined)
    trace.context.contentId = undefined;
  const parentId = current?.operationId;
  const started = performance.now();
  let ended = false;
  const emit = (input: Omit<PerfInput, "t">, urgent = false) =>
    reportPerfEvent(
      {
        ...input,
        operationId: trace.operationId,
        parentId,
        context: trace.context,
      },
      urgent
    );
  emit({ kind: "operation-start", label, values }, true);
  return {
    trace,
    end(status: PerfInput["status"] = "ok") {
      if (ended) return;
      ended = true;
      emit({ kind: "operation-end", label, ms: performance.now() - started, status });
    },
    stage<T>(phase: string, run: () => T): T {
      const at = performance.now();
      emit({ kind: "stage-start", label: phase }, true);
      const finish = (status: PerfInput["status"]) =>
        emit({ kind: "stage", label: phase, ms: performance.now() - at, status });
      try {
        const result = runWithPerfTrace(trace, run);
        if (result instanceof Promise)
          return result.then(
            value => {
              finish("ok");
              return value;
            },
            error => {
              finish("error");
              throw error;
            }
          ) as T;
        finish("ok");
        return result;
      } catch (error) {
        finish("error");
        throw error;
      }
    },
  };
}

export function measurePerf<T>(label: string, run: () => T, extra?: PerfContext): T {
  const operation = beginPerfOperation(label, extra);
  try {
    const result = runWithPerfTrace(operation.trace, run);
    if (result instanceof Promise)
      return result.then(
        value => {
          operation.end();
          return value;
        },
        error => {
          operation.end("error");
          throw error;
        }
      ) as T;
    operation.end();
    return result;
  } catch (error) {
    operation.end("error");
    throw error;
  }
}
