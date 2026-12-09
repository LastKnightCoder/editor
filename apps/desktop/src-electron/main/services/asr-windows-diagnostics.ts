import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { TranscriptionWindowsDiagnostics } from "../../../shared/transcription-diagnostics";
import { throwIfASRAborted } from "@tau/asr";

const execute = promisify(execFile);
const version = (value: unknown) =>
  typeof value === "string" && /^\d+(?:[.,]\s*\d+){1,4}$/.test(value)
    ? value.replace(/,\s*/g, ".")
    : undefined;
const hex = (value: unknown) =>
  typeof value === "string" && /^(?:0x)?[a-f\d]{1,16}$/i.test(value)
    ? "0x" + value.replace(/^0x/i, "").toLowerCase()
    : undefined;
const dependencyName =
  /^(?:(?:cublas(?:Lt)?64_\d+|cudnn(?:_[a-z]+)*64_\d+|cudart64_\d+|curand64_\d+|ctranslate2|_ext(?:\.[\w-]+)?)\.(?:dll|pyd)|ctranslate2)$/i;

export async function transcriptionWindowsDiagnostics(
  binary: string,
  pid: number | undefined,
  startedAt: number,
  signal: AbortSignal
): Promise<TranscriptionWindowsDiagnostics> {
  if (process.platform !== "win32" || !pid || !Number.isSafeInteger(pid))
    return { status: "unavailable" };
  // 只查询本次 PID、时间窗和程序路径；事件正文及文件绝对路径不返回宿主日志。
  const script = `
$ErrorActionPreference = 'Stop'
$exe = '${binary.replace(/'/g, "''")}'
$root = Split-Path -LiteralPath $exe
$dependencies = @()
foreach ($folder in @($root, (Join-Path $root '_internal'), (Join-Path $root 'libs'), (Join-Path $root 'ctranslate2'), (Join-Path $root '_internal/ctranslate2'))) {
  if (Test-Path -LiteralPath $folder -PathType Container) {
    foreach ($file in Get-ChildItem -LiteralPath $folder -File) {
      if ($file.Name -match '^(cublas(Lt)?64_\\d+|cudnn(_[a-z]+)*64_\\d+|cudart64_\\d+|curand64_\\d+|ctranslate2|_ext(\\.[\\w-]+)?)\\.(dll|pyd)$') {
        $dependencies += @{ name = $file.Name; version = [Diagnostics.FileVersionInfo]::GetVersionInfo($file.FullName).FileVersion }
      }
    }
    foreach ($package in Get-ChildItem -LiteralPath $folder -Directory -Filter 'ctranslate2-*.dist-info') {
      if ($package.Name -match '^ctranslate2-(\\d+(\\.\\d+){1,3})\\.dist-info$') {
        $dependencies += @{ name = 'ctranslate2'; version = $Matches[1] }
      }
    }
  }
}
$crash = $null
$crashStatus = 'not-found'
try {
  $start = [DateTimeOffset]::FromUnixTimeMilliseconds(${Math.trunc(startedAt)}).LocalDateTime
  $end = [DateTimeOffset]::FromUnixTimeMilliseconds(${Date.now()}).LocalDateTime
  $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000; StartTime = $start; EndTime = $end } -MaxEvents 32 -ErrorAction SilentlyContinue)
  foreach ($event in $events) {
    $fields = @{}
    ([xml]$event.ToXml()).Event.EventData.Data | ForEach-Object { $fields[$_.Name] = $_.'#text' }
    $eventPid = if ($fields.ProcessId -like '0x*') { [Convert]::ToInt64($fields.ProcessId.Substring(2), 16) } else { [long]$fields.ProcessId }
    if ($eventPid -eq ${pid} -and $fields.AppPath -ieq $exe) {
      $crash = @{ module = $fields.ModuleName; version = $fields.ModuleVersion; exceptionCode = $fields.ExceptionCode; offset = $fields.FaultingOffset; fastFailCode = $fields.ExceptionParameter0; recordedAt = $event.TimeCreated.ToUniversalTime().ToString('o') }
      $crashStatus = 'found'
      break
    }
  }
} catch { $crashStatus = 'unavailable' }
@{ fileVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileVersion; dependencies = @($dependencies | Select-Object -First 32); crashStatus = $crashStatus; crash = $crash } | ConvertTo-Json -Depth 4 -Compress
`;
  try {
    const { stdout } = await execute(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 3000, maxBuffer: 32768, encoding: "utf8", signal }
    );
    throwIfASRAborted(signal);
    const raw: unknown = JSON.parse(stdout.trim().replace(/^\uFEFF/, ""));
    if (!raw || typeof raw !== "object") return { status: "failed", errorCode: "INVALID_OUTPUT" };
    const data = raw as Record<string, unknown>;
    const result: TranscriptionWindowsDiagnostics = {
      status: "ok",
      fileVersion: version(data.fileVersion),
      crashStatus:
        data.crashStatus === "found" || data.crashStatus === "not-found"
          ? data.crashStatus
          : "unavailable",
    };
    if (Array.isArray(data.dependencies))
      result.dependencies = data.dependencies.slice(0, 32).flatMap((item: unknown) => {
        if (!item || typeof item !== "object") return [];
        const entry = item as Record<string, unknown>;
        return typeof entry.name === "string" && dependencyName.test(entry.name)
          ? [{ name: entry.name, version: version(entry.version) }]
          : [];
      });
    if (data.crash && typeof data.crash === "object") {
      const crash = data.crash as Record<string, unknown>;
      const exceptionCode = hex(crash.exceptionCode);
      if (
        typeof crash.module === "string" &&
        /^[\w.-]{1,120}\.(?:dll|exe|pyd)$/i.test(crash.module) &&
        exceptionCode &&
        typeof crash.recordedAt === "string" &&
        /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(crash.recordedAt)
      )
        result.crash = {
          module: crash.module,
          version: version(crash.version),
          exceptionCode,
          offset: hex(crash.offset),
          fastFailCode: hex(crash.fastFailCode),
          recordedAt: crash.recordedAt,
        };
      else result.crashStatus = "unavailable";
    } else if (result.crashStatus === "found") result.crashStatus = "unavailable";
    return result;
  } catch (error) {
    throwIfASRAborted(signal);
    const code = error instanceof Error && "code" in error ? String(error.code) : "UNKNOWN";
    return { status: "failed", errorCode: /^[A-Z_0-9-]{1,40}$/.test(code) ? code : "UNKNOWN" };
  }
}
