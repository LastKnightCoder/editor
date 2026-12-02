import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface GpuEngineSample {
  pid: number;
  engine: string;
  gpuPercent: number;
}
export interface GpuCounterState {
  status: "starting" | "available" | "unsupported" | "failed";
  reason?: string;
  method: "windows-cim";
  sampledAt?: number;
}

// CIM 类名不随系统语言变化；仅查询宿主提供的 PID，不采集其他程序的身份。
const command = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $targets = @($line | ConvertFrom-Json)
    $filter = ($targets | ForEach-Object { "Name LIKE 'pid_$([int]$_)_%'" }) -join ' OR '
    $rows = @(Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter $filter |
      Select-Object -First 1024 Name, UtilizationPercentage)
    [Console]::WriteLine((ConvertTo-Json -Compress -Depth 3 -InputObject @{ rows = $rows }))
  } catch {
    [Console]::WriteLine('{"failed":true}')
    break
  }
}
`;

/** 同一物理引擎上的上下文相加，进程取最繁忙引擎；不同引擎不能直接相加。 */
export function parseGpuCounters(value: unknown, targets: ReadonlySet<number>): GpuEngineSample[] {
  if (!value || typeof value !== "object" || !("rows" in value) || !Array.isArray(value.rows))
    throw new Error("invalid-counter-output");
  const engines = new Map<string, GpuEngineSample>();
  for (const row of value.rows.slice(0, 1024)) {
    if (!row || typeof row !== "object" || typeof row.Name !== "string") continue;
    const match =
      /^pid_(\d+)_(luid_[a-fA-F0-9_x]+_phys_\d+_eng_\d+_engtype_([A-Za-z0-9]+))(?:_\d+)?$/.exec(
        row.Name
      );
    const percent = Number(row.UtilizationPercentage);
    if (!match || !targets.has(Number(match[1])) || !Number.isFinite(percent) || percent < 0)
      continue;
    const key = `${match[1]}:${match[2]}`;
    const sample = engines.get(key) ?? { pid: Number(match[1]), engine: match[3], gpuPercent: 0 };
    sample.gpuPercent = Math.min(100, sample.gpuPercent + percent);
    engines.set(key, sample);
  }
  const processes = new Map<number, GpuEngineSample>();
  for (const row of engines.values())
    if (row.gpuPercent >= (processes.get(row.pid)?.gpuPercent ?? -1)) processes.set(row.pid, row);
  return [...processes.values()];
}

export class PerfGpuSampler {
  state: GpuCounterState = {
    status: process.platform === "win32" ? "starting" : "unsupported",
    reason: process.platform === "win32" ? undefined : "platform",
    method: "windows-cim",
  };
  private child?: ChildProcessWithoutNullStreams;
  private buffer = "";
  private pending?: { targets: Set<number>; resolve(rows: GpuEngineSample[]): void };
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  sample(pids: number[]): Promise<GpuEngineSample[]> {
    if (
      this.closed ||
      this.state.status === "unsupported" ||
      this.state.status === "failed" ||
      this.pending
    )
      return Promise.resolve([]);
    const targets = new Set(pids.filter(pid => Number.isSafeInteger(pid) && pid > 0).slice(0, 64));
    if (!targets.size) return Promise.resolve([]);
    return new Promise(resolve => {
      this.pending = { targets, resolve };
      this.timer = setTimeout(() => this.fail("counter-timeout"), 8000);
      try {
        if (!this.child) {
          const child = spawn(
            "powershell.exe",
            ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
            { windowsHide: true }
          );
          this.child = child;
          child.stdout.setEncoding("utf8");
          child.stdout.on("data", (chunk: string) => this.receive(chunk));
          child.stderr.resume();
          child.on("error", () => {
            if (this.child === child) this.fail("counter-start-failed");
          });
          child.on("exit", () => {
            if (this.child === child) this.fail("counter-exited");
          });
          child.stdin.on("error", () => this.fail("counter-input-failed"));
        }
        this.child.stdin.write(`${JSON.stringify([...targets])}\n`);
      } catch {
        this.fail("counter-start-failed");
      }
    });
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    if (this.buffer.length > 256 * 1024) return this.fail("counter-output-budget");
    const newline = this.buffer.indexOf("\n");
    if (newline < 0 || !this.pending) return;
    const line = this.buffer.slice(0, newline);
    this.buffer = this.buffer.slice(newline + 1);
    try {
      const rows = parseGpuCounters(JSON.parse(line), this.pending.targets);
      clearTimeout(this.timer);
      this.state = { status: "available", method: "windows-cim", sampledAt: Date.now() };
      const pending = this.pending;
      this.pending = undefined;
      pending.resolve(rows);
    } catch {
      this.fail("counters-unavailable");
    }
  }

  private fail(reason: string) {
    if (this.closed) return;
    console.warn("[perf-monitor] 显卡计数采集不可用", { reason });
    this.state = { status: "failed", reason, method: "windows-cim" };
    this.close();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    const child = this.child;
    this.child = undefined;
    this.pending?.resolve([]);
    this.pending = undefined;
    child?.kill();
  }
}
