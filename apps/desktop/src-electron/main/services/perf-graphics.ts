import { app, contentTracing } from "electron";
import { readFile, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PerfGraphicsCapture, PerfIncident } from "../../../shared/perf-diagnostics";

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function commandDeadline<T>(work: Promise<T>, onTimeout: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("graphics-command-timeout"));
    }, 10_000);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

export function graphicsEnvironment(value: unknown) {
  if (!object(value)) return { status: "failed" as const, reason: "invalid-gpu-info" };
  const text = (row: Record<string, unknown>, key: string) =>
    typeof row[key] === "string"
      ? row[key]
          .slice(0, 240)
          .replace(/[\r\n]/g, "")
          .replaceAll(String.fromCharCode(0), "")
      : undefined;
  const devices = Array.isArray(value.gpuDevice)
    ? value.gpuDevice
        .slice(0, 8)
        .filter(object)
        .map(row => ({
          vendorId: typeof row.vendorId === "number" ? row.vendorId : undefined,
          deviceId: typeof row.deviceId === "number" ? row.deviceId : undefined,
          active: typeof row.active === "boolean" ? row.active : undefined,
          vendor: text(row, "vendorString"),
          device: text(row, "deviceString"),
          driverVersion: text(row, "driverVersion"),
          driverDate: text(row, "driverDate"),
        }))
    : [];
  const auxiliary = object(value.auxAttributes) ? value.auxAttributes : {};
  return {
    status: "available" as const,
    devices,
    renderer: text(auxiliary, "glRenderer"),
    vendor: text(auxiliary, "glVendor"),
    version: text(auxiliary, "glVersion"),
    backend: text(auxiliary, "glImplementationParts"),
    driverVersion: text(auxiliary, "driverVersion"),
    driverVendor: text(auxiliary, "driverVendor"),
  };
}

/** 原始 trace 可能包含参数，仅导出固定渲染事件的聚合。 */
export function summarizeGraphicsTrace(value: unknown): NonNullable<PerfGraphicsCapture["stages"]> {
  if (!object(value) || !Array.isArray(value.traceEvents)) throw new Error("invalid-trace");
  const stages = new Map<string, NonNullable<PerfGraphicsCapture["stages"]>[number]>();
  const names =
    /^(?:(?:(?:LayerTreeHostImpl|Display|SkiaOutputSurfaceImpl|DirectCompositionSurfaceWin|CompositorFrameSinkSupport|ThreadControllerImpl)::)?(?:DrawFrame|BeginFrame|DrawAndSwap|DrawLayers|SwapBuffers|SubmitCompositorFrame|RunTask)|RasterTask|Paint|Layout|UpdateLayoutTree|GPUTask)$/;
  const stacks = new Map<string, Array<{ name?: string; at: number }>>();
  for (const event of value.traceEvents.slice(0, 100_000)) {
    if (!object(event) || typeof event.pid !== "number" || typeof event.tid !== "number") continue;
    let name = typeof event.name === "string" && names.test(event.name) ? event.name : undefined;
    let duration = event.dur;
    const thread = `${event.pid}:${event.tid}`;
    if (event.ph === "B" && typeof event.ts === "number") {
      const stack = stacks.get(thread) ?? [];
      if (stack.length < 128) stack.push({ name, at: event.ts });
      if (stacks.size < 512 || stacks.has(thread)) stacks.set(thread, stack);
      continue;
    }
    if (event.ph === "E" && typeof event.ts === "number") {
      const start = stacks.get(thread)?.pop();
      name = start?.name;
      duration = start ? event.ts - start.at : undefined;
    } else if (event.ph !== "X") continue;
    if (!name || typeof duration !== "number" || !Number.isFinite(duration) || duration < 0)
      continue;
    const key = `${event.pid}:${event.tid}:${name}`;
    if (!stages.has(key) && stages.size >= 512) continue;
    const row = stages.get(key) ?? {
      name,
      pid: event.pid,
      threadId: event.tid,
      count: 0,
      totalMs: 0,
      maxMs: 0,
    };
    row.count++;
    row.totalMs += duration / 1000;
    row.maxMs = Math.max(row.maxMs, duration / 1000);
    stages.set(key, row);
  }
  return [...stages.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, 32);
}

export class PerfGraphicsRecorder {
  private active = false;
  private closed = false;
  private nextAllowed = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private stop?: () => void;
  private starting = false;
  constructor(private update: (id: string, value: PerfGraphicsCapture) => void) {}

  consider(incident: PerfIncident) {
    if (this.closed || incident.graphics || incident.status !== "recording") return;
    if (
      !incident.reasons.some(row =>
        ["sustained-gpu", "ui-blocked", "window-unresponsive", "video-presentation"].includes(
          row.reason
        )
      )
    )
      return;
    const startedAt = Date.now();
    const skip =
      this.active || this.starting ? "busy" : startedAt < this.nextAllowed ? "cooldown" : undefined;
    if (skip) {
      this.update(incident.id, { status: "skipped", reason: skip, startedAt });
      return;
    }
    this.active = true;
    this.nextAllowed = startedAt + 300_000;
    this.update(incident.id, { status: "recording", startedAt });
    void this.capture()
      .then(
        result =>
          this.update(incident.id, {
            ...result,
            startedAt,
            endedAt: Date.now(),
            status: this.closed ? "interrupted" : "complete",
          }),
        error => {
          const reason =
            error instanceof Error && error.message === "graphics-command-timeout"
              ? error.message
              : "graphics-capture-failed";
          console.warn("[perf-monitor] 渲染轨迹采集失败", { reason });
          this.update(incident.id, { startedAt, endedAt: Date.now(), status: "failed", reason });
        }
      )
      .finally(() => {
        this.active = false;
      });
  }

  private async capture() {
    const file = join(app.getPath("temp"), `tau-perf-graphics-${randomUUID()}.json`);
    let owns = false;
    let expired = false;
    let stopping: Promise<string> | undefined;
    const remove = () =>
      rm(file, { force: true }).catch(() => {
        console.warn("[perf-monitor] 临时渲染轨迹清理失败");
      });
    const stop = () => {
      stopping ??= contentTracing.stopRecording(file);
      void stopping.then(remove, remove);
      return stopping;
    };
    try {
      this.starting = true;
      const start = contentTracing.startRecording({
        recording_mode: "record-until-full",
        trace_buffer_size_in_kb: 1024,
        enable_argument_filter: true,
        included_categories: ["cc", "gpu", "viz", "blink", "renderer.scheduler"],
      });
      void start.then(
        () => {
          this.starting = false;
          if (expired) {
            void stop().catch(() => undefined);
            return;
          }
          owns = true;
        },
        () => {
          this.starting = false;
        }
      );
      await commandDeadline(start, () => {
        expired = true;
      });
      owns = true;
      await new Promise<void>(resolve => {
        this.stop = resolve;
        this.timer = setTimeout(resolve, this.closed ? 0 : 5000);
        if (this.closed) resolve();
      });
      clearTimeout(this.timer);
      this.stop = undefined;
      stopping = contentTracing.stopRecording(file);
      await commandDeadline(stopping, () => {
        expired = true;
      });
      owns = false;
      const { size } = await stat(file);
      if (size > 8 * 1024 * 1024) throw new Error("graphics-byte-budget");
      return {
        bytes: size,
        stages: summarizeGraphicsTrace(JSON.parse(await readFile(file, "utf8"))),
      };
    } finally {
      clearTimeout(this.timer);
      this.stop = undefined;
      if (owns) void stop().catch(() => undefined);
      await remove();
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.stop?.();
  }
}
