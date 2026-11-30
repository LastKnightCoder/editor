import { CPU_DURATION_MS, CPU_INTERVAL_US, type PerfCpuCapture } from "../../../shared/perf-cpu";
import type { PerfIncident, PerfSource } from "../../../shared/perf-diagnostics";

type Result = Pick<PerfCpuCapture, "profile" | "summary" | "actualDurationMs" | "profileOmitted">;
export class PerfCpuScheduler {
  private active?: AbortController;
  private nextAllowed = 0;
  private nextProcessAllowed = new Map<string, number>();
  private attempts: number[] = [];
  private closed = false;
  constructor(
    private options: {
      buildId: string;
      now?: () => number;
      capture: (source: PerfSource, signal: AbortSignal) => Promise<Result>;
      update: (id: string, value: PerfCpuCapture) => void;
    }
  ) {}

  consider(incident: PerfIncident) {
    if (
      incident.status !== "recording" ||
      this.closed ||
      (incident.cpu && incident.cpu.status !== "skipped")
    )
      return;
    const now = (this.options.now ?? Date.now)();
    this.attempts = this.attempts.filter(at => now - at < 30 * 60_000);
    const candidates = incident.reasons.map(reason => ({
      reason,
      source: [...incident.events].reverse().find(event => event.source.pid === reason.pid)?.source,
    }));
    const supported = candidates.filter(
      row => row.source && ["main", "renderer"].includes(row.source.type)
    );
    const selected =
      supported.find(
        row => row.reason.reason === "ui-blocked" || row.reason.reason === "window-unresponsive"
      ) ??
      supported.find(row => row.reason.reason === "sustained-cpu") ??
      supported[0] ??
      candidates[0];
    const source = selected?.source;
    const reason = selected?.reason;
    const processKey = `${source?.pid}:${source?.creationTime ?? 0}`;
    const value: PerfCpuCapture = {
      buildId: this.options.buildId,
      pid: source?.pid ?? reason?.pid ?? 0,
      type: source?.type ?? "unknown",
      webContentsId: source?.webContentsId,
      status: "skipped",
      startedAt: now,
      intervalUs: CPU_INTERVAL_US,
      durationMs: CPU_DURATION_MS,
    };
    const skip =
      !source || !["main", "renderer"].includes(source.type)
        ? "unsupported-process"
        : this.active
          ? "busy"
          : this.attempts.length >= 6
            ? "window-budget"
            : now < Math.max(this.nextAllowed, this.nextProcessAllowed.get(processKey) ?? 0)
              ? "cooldown"
              : undefined;
    if (skip || !source) {
      if (incident.cpu?.reason !== skip || incident.cpu?.pid !== value.pid)
        this.options.update(incident.id, { ...value, reason: skip });
      return;
    }
    const controller = new AbortController();
    this.active = controller;
    this.nextAllowed = now + 10_000;
    this.nextProcessAllowed.set(processKey, now + 300_000);
    if (this.nextProcessAllowed.size > 64)
      this.nextProcessAllowed.delete(this.nextProcessAllowed.keys().next().value as string);
    this.attempts.push(now);
    this.options.update(incident.id, { ...value, status: "recording" });
    void Promise.resolve()
      .then(() => this.options.capture(source, controller.signal))
      .then(
        result => {
          this.options.update(incident.id, {
            ...value,
            ...result,
            status: controller.signal.aborted ? "interrupted" : "complete",
            endedAt: (this.options.now ?? Date.now)(),
          });
        },
        error => {
          const reason =
            error instanceof Error && /^[a-z-]{1,60}$/.test(error.message)
              ? error.message
              : "capture-failed";
          if (["inspector-busy", "debugger-busy"].includes(reason)) {
            this.attempts = this.attempts.filter(at => at !== now);
            this.nextProcessAllowed.delete(processKey);
          }
          this.options.update(incident.id, {
            ...value,
            status: controller.signal.aborted
              ? "interrupted"
              : ["inspector-busy", "debugger-busy"].includes(reason)
                ? "skipped"
                : "failed",
            reason,
            endedAt: (this.options.now ?? Date.now)(),
          });
        }
      )
      .finally(() => {
        if (this.active === controller) this.active = undefined;
      });
  }

  tick(incidents: readonly PerfIncident[]) {
    for (const incident of incidents) this.consider(incident);
  }

  close() {
    this.closed = true;
    this.active?.abort();
  }
}
