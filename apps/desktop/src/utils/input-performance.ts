import type { PerfContext, PerfInput } from "../../shared/perf-diagnostics";

export interface InputTimingEntry {
  name: string;
  startTime: number;
  duration: number;
  processingStart: number;
  processingEnd: number;
  interactionId?: number;
}

interface InputSample {
  stamp: number;
  stamps: number[];
  context: PerfContext;
  reported: boolean;
  observed: boolean;
  end: number;
  processingStart: number;
  processingEnd: number;
  interactionId?: number;
}
type InputKind = "keyboard" | "input" | "composition" | "paste";

/** 关联同一次输入的浏览器事件；不保存按键、正文、DOM 或事件对象。 */
export class InputPerformance {
  private samples: InputSample[] = [];
  private dropped = 0;

  constructor(
    private emit: (event: PerfInput) => void,
    private timeOrigin: number
  ) {}

  capture(stamp: number, context: PerfContext, reason: InputKind): InputSample | undefined {
    if (!context.editorId || !context.visible || !context.focused) return;
    if (this.samples.length >= 256) {
      this.samples.shift();
      this.dropped++;
    }
    const sample: InputSample = {
      stamp,
      stamps: [stamp],
      context: { ...context, reason },
      reported: false,
      observed: false,
      end: stamp,
      processingStart: Infinity,
      processingEnd: stamp,
    };
    this.samples.push(sample);
    return sample;
  }

  alias(sample: InputSample | undefined, stamp: number, reason?: InputKind): boolean {
    if (!sample || !this.samples.includes(sample)) return false;
    if (!sample.stamps.includes(stamp) && sample.stamps.length < 8) sample.stamps.push(stamp);
    if (reason) sample.context.reason = reason;
    return true;
  }

  observe(entry: InputTimingEntry): boolean {
    let sample =
      this.samples.findLast(row => row.stamps.includes(entry.startTime)) ??
      this.samples.findLast(row => row.stamps.some(stamp => Math.abs(stamp - entry.startTime) < 1));
    if (!sample) return false;
    if (entry.interactionId) {
      const previous = this.samples.find(
        row =>
          row !== sample &&
          row.interactionId === entry.interactionId &&
          row.context.editorId === sample?.context.editorId
      );
      if (previous) {
        const retained = previous.stamp <= sample.stamp ? previous : sample;
        const removed = retained === previous ? sample : previous;
        retained.stamps = [...new Set([...retained.stamps, ...removed.stamps])].slice(0, 8);
        retained.end =
          retained.stamp + Math.max(retained.end - retained.stamp, removed.end - removed.stamp);
        retained.processingStart = Math.min(retained.processingStart, removed.processingStart);
        retained.processingEnd = Math.max(retained.processingEnd, removed.processingEnd);
        retained.observed ||= removed.observed;
        if (removed.context.reason === "paste" || removed.context.reason === "composition")
          retained.context.reason = removed.context.reason;
        this.samples = this.samples.filter(row => row !== removed);
        sample = retained;
      }
      sample.interactionId = entry.interactionId;
    }
    sample.observed = true;
    sample.end = sample.stamp + Math.max(sample.end - sample.stamp, entry.duration);
    sample.processingStart = Math.min(sample.processingStart, entry.processingStart);
    sample.processingEnd = Math.max(sample.processingEnd, entry.processingEnd);
    return true;
  }

  private values(sample: InputSample) {
    return {
      inputDelayMs: Math.max(0, sample.processingStart - sample.stamp),
      processingMs: Math.max(0, sample.processingEnd - sample.processingStart),
      presentationDelayMs: Math.max(0, sample.end - sample.processingEnd),
    };
  }

  flush(now: number, summarize = false): void {
    const ready = this.samples.filter(row => now - row.stamp >= 250);
    for (const sample of ready) {
      const ms = sample.end - sample.stamp;
      if (!sample.reported && sample.observed && ms >= 50) {
        sample.reported = true;
        this.emit({
          t: this.timeOrigin + sample.stamp,
          kind: "interaction",
          label: "editor.input",
          ms,
          context: sample.context,
          values: this.values(sample),
        });
      }
    }
    if (!summarize) return;
    const groups = new Map<string, InputSample[]>();
    for (const sample of ready) {
      const key = `${sample.context.editorId}:${sample.context.reason}`;
      if (!groups.has(key) && groups.size >= 16) {
        this.dropped++;
        continue;
      }
      const group = groups.get(key) ?? [];
      group.push(sample);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const observed = group.filter(row => row.observed);
      const durations = group
        .filter(row => row.observed)
        .map(row => row.end - row.stamp)
        .sort((a, b) => a - b);
      const phases = observed.map(row => this.values(row));
      this.emit({
        t: this.timeOrigin + group[0].stamp,
        kind: "interaction",
        label: "editor.input-summary",
        ms: durations.at(-1),
        context: group[0].context,
        values: {
          count: group.length,
          observedCount: observed.length,
          thresholdMs: 16,
          ...(durations.length
            ? {
                p50Ms: durations[Math.floor(durations.length * 0.5)],
                p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
                maxMs: durations[durations.length - 1],
              }
            : {}),
          ...(phases.length
            ? {
                inputDelayMaxMs: Math.max(...phases.map(row => row.inputDelayMs)),
                processingMaxMs: Math.max(...phases.map(row => row.processingMs)),
                presentationDelayMaxMs: Math.max(...phases.map(row => row.presentationDelayMs)),
              }
            : {}),
        },
      });
    }
    const finished = new Set(ready);
    this.samples = this.samples.filter(row => !finished.has(row));
    if (this.dropped) {
      this.emit({
        t: this.timeOrigin + now,
        kind: "collector",
        label: "editor.input-overflow",
        values: { dropped: this.dropped },
      });
      this.dropped = 0;
    }
  }
}
