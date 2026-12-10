import type { VideoDiagnosticsSnapshot } from "../../../shared/video-playback-diagnostics";
import type { PerfCpuCapture } from "../../../shared/perf-cpu";
import {
  comparePerfIncidents,
  incidentSeverity,
  perfEventSeverity,
} from "./perf-incident-selection";
import {
  PERF_EVENT_BYTES,
  PERF_TIMELINE_BYTES,
  PERF_TIMELINE_MS,
  parsePerfInput,
  type PerfEvent,
  type PerfIncident,
  type PerfInput,
  type PerfSource,
  type PerfSummary,
  type PerfGraphicsCapture,
} from "../../../shared/perf-diagnostics";

export function summarizePerf(events: readonly PerfEvent[]): PerfSummary {
  const identities = new Map<number, number[]>();
  for (const { source } of events)
    if (source.creationTime !== undefined) {
      const times = identities.get(source.pid) ?? [];
      if (!times.includes(source.creationTime)) times.push(source.creationTime);
      identities.set(source.pid, times);
    }
  for (const times of identities.values()) times.sort((a, b) => a - b);
  const stages = new Map<string, PerfSummary["slowStages"][number]>();
  const active = new Map<string, { operationId: string; label: string; pid: number }>();
  const processes = new Map<string, PerfSummary["processes"][number]>();
  const inputs = new Map<string, NonNullable<PerfSummary["inputs"]>[number]>();
  let errors = 0;
  for (const event of events) {
    const { kind, ms, label = kind, operationId, source, values = {} } = event;
    if (kind === "exception" || event.status === "error") errors++;
    const key = `${source.pid}:${operationId}`;
    if (operationId && kind === "operation-start")
      active.set(key, { operationId, label, pid: source.pid });
    if (operationId && kind === "operation-end") active.delete(key);
    if (ms !== undefined && ["stage", "ipc", "db-command", "operation-end"].includes(kind)) {
      const stageKey = `${source.pid}:${kind}:${label}`;
      const row = stages.get(stageKey) ?? {
        label: `${kind}:${label}`,
        pid: source.pid,
        count: 0,
        totalMs: 0,
        maxMs: 0,
      };
      const count = Math.max(1, Math.min(1_000_000, Math.trunc(values.sampleCount ?? 1)));
      row.count += count;
      row.totalMs += values.sampleCount ? Math.max(0, values.meanMs ?? ms) * count : ms;
      if (ms >= row.maxMs) {
        row.maxMs = ms;
        row.context = event.context;
        row.operationId = operationId;
      }
      stages.set(stageKey, row);
    }
    if (kind === "interaction" && label === "editor.input-summary") {
      const inputKey = `${source.pid}:${event.context?.editorId}:${event.context?.reason}`;
      if (inputs.has(inputKey) || inputs.size < 32) {
        const row = inputs.get(inputKey) ?? {
          pid: source.pid,
          context: event.context,
          count: 0,
          observedCount: 0,
        };
        row.count += Math.max(0, values.count ?? 0);
        row.observedCount += Math.max(0, values.observedCount ?? 0);
        for (const [sourceKey, targetKey] of [
          ["p95Ms", "maxObservedWindowP95Ms"],
          ["inputDelayMaxMs", "inputDelayMaxMs"],
          ["processingMaxMs", "processingMaxMs"],
          ["presentationDelayMaxMs", "presentationDelayMaxMs"],
        ] as const) {
          const value = values[sourceKey];
          if (value !== undefined) row[targetKey] = Math.max(row[targetKey] ?? 0, value);
        }
        const maximum = values.maxMs ?? ms;
        if (maximum !== undefined && maximum >= (row.maxMs ?? 0)) {
          row.maxMs = maximum;
          row.context = event.context;
        }
        inputs.set(inputKey, row);
      }
    }
    const creationTime =
      source.creationTime ?? identities.get(source.pid)?.findLast(at => at <= event.t);
    const processKey = `${source.pid}:${creationTime ?? 0}`;
    const process = processes.get(processKey) ?? {
      pid: source.pid,
      type: source.type,
      service: source.service,
      creationTime,
      maxCpuCorePercent: 0,
      maxRssMB: 0,
      maxHeapMB: 0,
    };
    process.maxCpuCorePercent = Math.max(process.maxCpuCorePercent, values.cpuCorePercent ?? 0);
    process.maxRssMB = Math.max(process.maxRssMB, values.rssMB ?? 0);
    process.maxHeapMB = Math.max(process.maxHeapMB, values.usedMB ?? values.heapUsedMB ?? 0);
    if (values.gpuPercent !== undefined)
      process.maxGpuPercent = Math.max(process.maxGpuPercent ?? 0, values.gpuPercent);
    processes.set(processKey, process);
  }
  return {
    from: events.length ? Math.min(...events.map(event => event.t)) : null,
    to: events.length ? Math.max(...events.map(event => event.t)) : null,
    events: events.length,
    errors,
    inputs: [...inputs.values()],
    slowStages: [...stages.values()].sort((a, b) => b.maxMs - a.maxMs).slice(0, 12),
    unfinished: [...active.values()].slice(0, 32),
    processes: [...processes.values()].slice(0, 32),
  };
}

interface Options {
  now?: () => number;
  timelineMs?: number;
  maxBytes?: number;
  beforeMs?: number;
  afterMs?: number;
  cooldownMs?: number;
  onIncident?: (incident: PerfIncident) => void;
}

/** 纯状态机：采集时间与事件起点分开，延迟上报的长任务不会破坏回看窗口。 */
export class PerfDiagnostics {
  private rows: Array<{ event: PerfEvent; bytes: number }> = [];
  private bytes = 0;
  private sequence = 0;
  private started: number;
  private pending?: { incident: PerfIncident; bytes: number; severity: number; notifiedAt: number };
  private recent: PerfIncident[] = [];
  private cooldown = new Map<string, number>();
  private cpu = new Map<number, { since: number; last: number }>();
  private gpu = new Map<number, { since: number; last: number }>();
  private heaps = new Map<number, Array<{ t: number; mb: number }>>();
  private slowInputs = new Map<string, number[]>();
  private operations = new Map<
    string,
    {
      event: PerfEvent;
      noticed: boolean;
      stages?: Array<{ label: string; pid: number; startedAt: number }>;
    }
  >();
  private identities = new Map<number, number>();
  dropped = 0;
  suppressed = 0;
  callbackFailures = 0;
  expiredOperations = 0;
  upstreamDropped = 0;
  readonly now: () => number;

  constructor(
    readonly sessionId: string,
    private readonly options: Options = {}
  ) {
    this.now = options.now ?? Date.now;
    this.started = this.now();
  }

  record(input: PerfInput, source: PerfSource): void {
    const now = this.now();
    this.tick(now);
    const parsed = parsePerfInput(input);
    if (!parsed) {
      this.dropped++;
      return;
    }
    if (source.creationTime !== undefined) {
      const previous = this.identities.get(source.pid);
      if (previous !== undefined && previous !== source.creationTime) {
        this.cpu.delete(source.pid);
        this.gpu.delete(source.pid);
        this.heaps.delete(source.pid);
      }
      this.identities.set(source.pid, source.creationTime);
      if (this.identities.size > 64)
        this.identities.delete(this.identities.keys().next().value as number);
    }
    const event: PerfEvent = {
      ...parsed,
      id: ++this.sequence,
      receivedAt: now,
      source: { ...source },
    };
    const bytes = Buffer.byteLength(JSON.stringify(event));
    if (bytes > PERF_EVENT_BYTES) {
      this.dropped++;
      return;
    }
    if (event.kind === "collector") this.upstreamDropped += Math.max(0, event.values?.dropped ?? 0);
    this.rows.push({ event, bytes });
    this.bytes += bytes;
    this.prune(now);
    if (event.operationId) {
      const key = `${source.pid}:${event.operationId}`;
      if (event.kind === "operation-start") {
        if (this.operations.size >= 128) {
          this.operations.delete(this.operations.keys().next().value as string);
          this.expiredOperations++;
        }
        this.operations.set(key, { event, noticed: false });
      }
      if (event.kind === "operation-end") this.operations.delete(key);
      const operation =
        this.operations.get(key) ??
        [...this.operations.values()].find(row => row.event.operationId === event.operationId);
      if (operation && event.kind === "stage-start") {
        operation.stages ??= [];
        if (operation.stages.length < 16)
          operation.stages.push({
            label: event.label ?? event.kind,
            pid: source.pid,
            startedAt: event.t,
          });
      }
      if (operation && event.kind === "stage")
        operation.stages = operation.stages?.filter(
          stage => stage.label !== event.label || stage.pid !== source.pid
        );
    }
    if (this.pending) {
      if (this.pending.bytes + bytes <= this.maxBytes) {
        this.pending.incident.events.push(event);
        this.pending.bytes += bytes;
      } else this.pending.incident.dropped++;
    }
    const reason = this.signal(event);
    if (reason) this.trigger(event, reason, now);
  }

  private get maxBytes() {
    return this.options.maxBytes ?? PERF_TIMELINE_BYTES;
  }

  private prune(now: number) {
    const cutoff = now - (this.options.timelineMs ?? PERF_TIMELINE_MS);
    let removed = 0;
    while (
      removed < this.rows.length &&
      (this.rows[removed].event.receivedAt < cutoff || this.bytes > this.maxBytes)
    ) {
      this.bytes -= this.rows[removed++].bytes;
    }
    if (removed) {
      this.dropped += this.rows
        .slice(0, removed)
        .filter(row => row.event.receivedAt >= cutoff).length;
      this.rows.splice(0, removed);
    }
  }

  private signal(event: PerfEvent): string | undefined {
    if (event.kind === "media" && event.status === "error")
      return event.label === "video-presentation" ? "video-presentation" : "video-playback";
    if (event.kind === "unresponsive") return "window-unresponsive";
    if (event.kind === "exception")
      return event.label === "react-loop" ? "react-loop" : "exception";
    if (
      ["event-loop", "longtask", "interaction", "frame"].includes(event.kind) &&
      (event.ms ?? 0) >= 500
    )
      return "ui-blocked";
    if (
      ["ipc", "db-command", "stage", "operation-end", "sync-io"].includes(event.kind) &&
      (event.ms ?? 0) >= 1000
    )
      return "slow-operation";
    const pid = event.source.pid;
    if (
      event.kind === "interaction" &&
      event.label === "editor.input" &&
      (event.ms ?? 0) >= 100 &&
      event.context?.focused &&
      event.context.visible &&
      event.t + (event.ms ?? 0) >= event.receivedAt - 2000
    ) {
      const key = `${pid}:${event.context.editorId}`;
      const times = [...(this.slowInputs.get(key) ?? []), event.t]
        .filter(at => event.receivedAt - at <= 10_000)
        .slice(-3);
      this.slowInputs.set(key, times);
      if (this.slowInputs.size > 64)
        this.slowInputs.delete(this.slowInputs.keys().next().value as string);
      if (times.length >= 3) return "ui-blocked";
    }
    if (event.kind === "resource") {
      if ((event.values?.gpuPercent ?? 0) >= 80) {
        const previous = this.gpu.get(pid);
        const since =
          previous && event.receivedAt - previous.last <= 10_000
            ? previous.since
            : event.receivedAt;
        this.gpu.set(pid, { since, last: event.receivedAt });
        if (this.gpu.size > 64) this.gpu.delete(this.gpu.keys().next().value as number);
        if (event.receivedAt - since >= 15_000) return "sustained-gpu";
      } else if (event.values?.gpuPercent !== undefined) this.gpu.delete(pid);
      if ((event.values?.cpuCorePercent ?? 0) >= 80) {
        const previous = this.cpu.get(pid);
        const since =
          previous && event.receivedAt - previous.last <= 10_000
            ? previous.since
            : event.receivedAt;
        this.cpu.set(pid, { since, last: event.receivedAt });
        if (event.receivedAt - since >= 15_000) return "sustained-cpu";
      } else if (event.values?.cpuCorePercent !== undefined) this.cpu.delete(pid);
      if (this.cpu.size > 64) this.cpu.delete(this.cpu.keys().next().value as number);
    }
    const mb = event.kind === "heap" ? event.values?.usedMB : undefined;
    if (mb !== undefined) {
      const rows = (this.heaps.get(pid) ?? []).filter(row => event.receivedAt - row.t <= 30_000);
      const baseline = rows[0];
      rows.push({ t: event.receivedAt, mb });
      this.heaps.set(pid, rows.slice(-8));
      if (this.heaps.size > 64) this.heaps.delete(this.heaps.keys().next().value as number);
      if (baseline && mb - baseline.mb >= 128) return "heap-growth";
    }
  }

  private trigger(event: PerfEvent, reason: string, now: number) {
    if (this.pending) {
      const severity = perfEventSeverity(event);
      const reasons = this.pending.incident.reasons;
      const match = reasons.find(
        row =>
          row.reason === reason &&
          row.pid === event.source.pid &&
          row.mediaSessionId === event.context?.mediaSessionId
      );
      let changed = false;
      if (match) match.count++;
      else {
        if (reasons.length >= 16 && severity > 0) {
          const index = reasons.findLastIndex(
            row => incidentSeverity({ events: [], reasons: [row], startedAt: now }) < severity
          );
          if (index >= 0) reasons.splice(index, 1);
        }
        if (reasons.length < 16) {
          reasons.push({
            reason,
            pid: event.source.pid,
            count: 1,
            ...(event.context?.mediaSessionId
              ? { mediaSessionId: event.context.mediaSessionId }
              : {}),
          });
          changed = true;
        }
      }
      if (severity > 0) this.retainTriggerEvent(event, severity);
      if (
        changed ||
        severity > this.pending.severity ||
        (severity > 0 && now - this.pending.notifiedAt >= 1000)
      ) {
        this.pending.incident.summary = summarizePerf(this.pending.incident.events);
        this.notifyIncident(this.pending.incident);
      }
      return;
    }
    const key = `${event.source.pid}:${reason}${event.context?.mediaSessionId ? ":" + event.context.mediaSessionId : ""}`;
    if ((this.cooldown.get(key) ?? -Infinity) > now) {
      this.suppressed++;
      return;
    }
    const events = this.rows.filter(
      row => row.event.receivedAt >= now - (this.options.beforeMs ?? 60_000)
    );
    // 长任务可能早于回看窗口开始，补回开始事件才能解释后续阶段。
    for (const { event: active } of this.operations.values())
      if (!events.some(row => row.event.id === active.id)) {
        const bytes = Buffer.byteLength(JSON.stringify(active));
        if (events.reduce((sum, row) => sum + row.bytes, 0) + bytes <= this.maxBytes)
          events.unshift({ event: active, bytes });
      }
    const incident: PerfIncident = {
      id: `${now}-${this.sequence}`,
      sessionId: this.sessionId,
      startedAt: now,
      endsAt: now + (this.options.afterMs ?? 30_000),
      status: "recording",
      reasons: [
        {
          reason,
          pid: event.source.pid,
          count: 1,
          ...(event.context?.mediaSessionId
            ? { mediaSessionId: event.context.mediaSessionId }
            : {}),
        },
      ],
      events: events.map(row => row.event),
      summary: summarizePerf(events.map(row => row.event)),
      dropped: 0,
      beforeAvailableMs: Math.min(now - this.started, now - (events[0]?.event.receivedAt ?? now)),
    };
    this.pending = {
      incident,
      bytes: events.reduce((sum, row) => sum + row.bytes, 0),
      severity: 0,
      notifiedAt: now,
    };
    this.notifyIncident(incident);
  }

  private retainTriggerEvent(event: PerfEvent, severity: number) {
    if (!this.pending) return;
    const { incident } = this.pending;
    if (incident.events.some(row => row.id === event.id)) return;
    const bytes = Buffer.byteLength(JSON.stringify(event));
    if (bytes > this.maxBytes) return;
    while (this.pending.bytes + bytes > this.maxBytes) {
      let index = incident.events.findLastIndex(row => perfEventSeverity(row) < severity);
      if (index < 0) index = incident.events.findIndex(row => perfEventSeverity(row) === severity);
      if (index < 0) return;
      const [removed] = incident.events.splice(index, 1);
      this.pending.bytes -= Buffer.byteLength(JSON.stringify(removed));
      incident.dropped++;
    }
    incident.events.push(event);
    this.pending.bytes += bytes;
    incident.dropped--;
  }

  private notifyIncident(incident: PerfIncident) {
    if (this.pending?.incident === incident) {
      this.pending.severity = incidentSeverity(incident);
      this.pending.notifiedAt = this.now();
    }
    try {
      this.options.onIncident?.(structuredClone(incident));
    } catch {
      this.callbackFailures++;
    }
  }

  tick(now = this.now()): void {
    this.prune(now);
    if (this.pending && now >= this.pending.incident.endsAt) this.finish(false, now);
    for (const [key, value] of this.operations) {
      if (!value.noticed && now - value.event.receivedAt >= 8000) {
        value.noticed = true;
        this.trigger(value.event, "unfinished-operation", now);
      }
      if (!value.event.context?.task && now - value.event.receivedAt > PERF_TIMELINE_MS) {
        this.operations.delete(key);
        this.expiredOperations++;
      }
    }
  }

  finish(interrupted = true, now = this.now()): void {
    if (!this.pending) return;
    const incident = this.pending.incident;
    incident.status = interrupted ? "interrupted" : "complete";
    incident.summary = summarizePerf(incident.events);
    this.pending = undefined;
    this.recent.push(incident);
    this.recent = this.recent
      .sort(comparePerfIncidents)
      .slice(0, 3)
      .sort((a, b) => a.startedAt - b.startedAt);
    for (const row of incident.reasons)
      this.cooldown.set(
        `${row.pid}:${row.reason}${row.mediaSessionId ? ":" + row.mediaSessionId : ""}`,
        now + (this.options.cooldownMs ?? 300_000)
      );
    for (const [key, until] of this.cooldown) if (until < now) this.cooldown.delete(key);
    this.notifyIncident(incident);
  }

  updateMedia(incidentId: string, value: VideoDiagnosticsSnapshot): void {
    const incident =
      this.pending?.incident.id === incidentId
        ? this.pending.incident
        : this.recent.find(row => row.id === incidentId);
    if (!incident) return;
    incident.media = structuredClone(value);
    this.notifyIncident(incident);
  }

  updateCpu(incidentId: string, value: PerfCpuCapture): void {
    const incident =
      this.pending?.incident.id === incidentId
        ? this.pending.incident
        : this.recent.find(row => row.id === incidentId);
    if (!incident) return;
    if (
      incident.cpu?.status === "skipped" &&
      (incident.cpu.pid !== value.pid || incident.cpu.reason !== value.reason)
    )
      incident.cpuHistory = [...(incident.cpuHistory ?? []), incident.cpu].slice(-4);
    incident.cpu = value;
    this.notifyIncident(incident);
  }

  updateGraphics(incidentId: string, value: PerfGraphicsCapture): void {
    const incident =
      this.pending?.incident.id === incidentId
        ? this.pending.incident
        : this.recent.find(row => row.id === incidentId);
    if (!incident) return;
    incident.graphics = value;
    this.notifyIncident(incident);
  }

  snapshot() {
    this.tick();
    const events = this.rows.map(row => row.event);
    const summary = summarizePerf(events);
    summary.unfinished = [...this.operations.values()].map(({ event, stages }) => ({
      operationId: event.operationId ?? "",
      label: event.label ?? event.kind,
      pid: event.source.pid,
      startedAt: event.t,
      context: event.context,
      stage: stages?.at(-1),
    }));
    return {
      events,
      summary,
      incidents: this.pending
        ? [
            ...this.recent,
            {
              ...this.pending.incident,
              summary: summarizePerf(this.pending.incident.events),
            },
          ]
        : this.recent,
      collector: {
        bytes: this.bytes,
        dropped: this.dropped,
        suppressed: this.suppressed,
        callbackFailures: this.callbackFailures,
        expiredOperations: this.expiredOperations,
        upstreamDropped: this.upstreamDropped,
      },
    };
  }
}
