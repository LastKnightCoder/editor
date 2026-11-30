import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCallback, gunzip as gunzipCallback } from "node:zlib";
import type { PerfIncident } from "../../../shared/perf-diagnostics";
import { incidentKey, incidentIndex, selectPerfIncidents } from "./perf-incident-selection";

const gzip = promisify(gzipCallback),
  gunzip = promisify(gunzipCallback);
const filePattern = /^incident-[A-Za-z0-9-]+\.json\.gz$/;

interface Options {
  maxFiles?: number;
  maxBytes?: number;
  retentionMs?: number;
  now?: () => number;
}

/** 单个写队列与原子替换：采集中的片段也可跨崩溃保留。 */
export class PerfIncidentStore {
  private tail: Promise<void> = Promise.resolve();
  private pendingWrites = new Map<string, { value: PerfIncident; promise: Promise<void> }>();
  failures = 0;
  private now: () => number;

  constructor(
    readonly directory: string,
    private options: Options = {}
  ) {
    this.now = options.now ?? Date.now;
  }

  save(incident: PerfIncident): Promise<void> {
    const name = `incident-${incident.sessionId}-${incident.id}.json.gz`;
    if (!filePattern.test(name)) return Promise.reject(new Error("无效的诊断片段身份"));
    const existing = this.pendingWrites.get(name);
    if (existing) {
      existing.value = structuredClone(incident);
      return existing.promise;
    }
    if (this.pendingWrites.size >= 4) {
      this.failures++;
      return Promise.reject(new Error("诊断写入队列已满"));
    }
    const pending = { value: structuredClone(incident), promise: Promise.resolve() };
    pending.promise = this.tail
      .then(async () => {
        await fs.mkdir(this.directory, { recursive: true });
        const file = path.join(this.directory, name),
          temporary = `${file}.tmp`;
        while (true) {
          const value = pending.value;
          try {
            await fs.writeFile(temporary, await gzip(JSON.stringify(value)));
            await fs.rename(temporary, file);
          } finally {
            await fs.rm(temporary, { force: true });
          }
          await this.pruneFiles();
          if (value === pending.value) break;
        }
      })
      .finally(() => {
        this.pendingWrites.delete(name);
      });
    this.pendingWrites.set(name, pending);
    this.tail = pending.promise.catch(() => {
      this.failures++;
    });
    return pending.promise;
  }

  prune(): Promise<void> {
    const prune = this.tail.then(() => this.pruneFiles());
    this.tail = prune.catch(() => {
      this.failures++;
    });
    return prune;
  }

  private async pruneFiles(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    for (const name of await fs.readdir(this.directory))
      if (name.endsWith(".tmp") && filePattern.test(name.slice(0, -4)))
        await fs.rm(path.join(this.directory, name), { force: true });
    const rows = await this.files();
    let bytes = 0,
      kept = 0;
    for (const row of rows) {
      if (
        this.now() - row.time > (this.options.retentionMs ?? 7 * 86_400_000) ||
        kept >= (this.options.maxFiles ?? 10) ||
        bytes + row.bytes > (this.options.maxBytes ?? 32 * 1024 * 1024)
      ) {
        await fs.rm(row.file, { force: true });
      } else {
        kept++;
        bytes += row.bytes;
      }
    }
  }

  private async files() {
    const names = await fs.readdir(this.directory).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    const rows = await Promise.all(
      names
        .filter(name => filePattern.test(name))
        .map(async name => {
          const file = path.join(this.directory, name),
            stat = await fs.stat(file);
          return { file, bytes: stat.size, time: stat.mtimeMs };
        })
    );
    return rows.sort((a, b) => b.time - a.time || b.file.localeCompare(a.file));
  }

  async readRecent(sessionId: string, maxBytes = 4 * 1024 * 1024) {
    await this.tail;
    let incidents: PerfIncident[] = [];
    const index: Array<ReturnType<typeof incidentIndex>> = [];
    let unreadable = 0;
    const rows = await this.files();
    for (const row of rows) {
      if (row.bytes > maxBytes) {
        unreadable++;
        continue;
      }
      try {
        const data = await gunzip(await fs.readFile(row.file), { maxOutputLength: maxBytes });
        const value: PerfIncident = JSON.parse(data.toString("utf8"));
        if (
          !value ||
          typeof value.id !== "string" ||
          !Array.isArray(value.events) ||
          !value.summary ||
          !Array.isArray(value.reasons)
        )
          throw new Error("诊断片段损坏");
        if (value.status === "recording" && value.sessionId !== sessionId)
          value.status = "interrupted";
        if (value.cpu?.status === "recording" && value.sessionId !== sessionId)
          value.cpu.status = "interrupted";
        if (value.graphics?.status === "recording" && value.sessionId !== sessionId)
          value.graphics.status = "interrupted";
        index.push(incidentIndex(value));
        incidents = selectPerfIncidents([...incidents, value], sessionId, maxBytes);
      } catch {
        unreadable++;
      }
    }
    const selected = new Set(incidents.map(incidentKey));
    return {
      incidents,
      omitted: unreadable + index.length - incidents.length,
      unreadable,
      index: index.map(row => ({ ...row, included: selected.has(incidentKey(row)) })),
    };
  }

  flush() {
    return this.tail;
  }
}
