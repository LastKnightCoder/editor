import type { TranscriptionProgress } from "../../../shared/media-progress";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { stripVTControlCharacters } from "node:util";
import { ASRError, asrAbortError, throwIfASRAborted } from "@tau/asr";
import { parseLanguageFromLogs } from "../utils/transcription-language";
import client from "../../../package.json";
import {
  transcriptionFailureMessage,
  transcriptionFailureReason,
  transcriptionGpuDiagnostics,
  transcriptionProgramIdentity,
} from "./asr-diagnostics";
import type {
  TranscriptionProcessContext,
  TranscriptionProcessDiagnostics,
  TranscriptionFailureReason,
} from "../../../shared/transcription-diagnostics";

export class ASRProcessExitError extends ASRError {
  constructor(
    readonly exitCode: number | null,
    readonly language: ReturnType<typeof parseLanguageFromLogs>,
    readonly diagnostics: TranscriptionProcessDiagnostics
  ) {
    super(
      "internal",
      diagnostics.processErrorCode
        ? `转录处理程序启动失败（${diagnostics.processErrorCode}）`
        : (transcriptionFailureMessage(diagnostics.failureReason) ??
            `转录处理程序异常退出（${exitCode ?? "信号终止"}）`)
    );
  }
}

export function asrProcessDiagnostics(error: unknown): TranscriptionProcessDiagnostics | undefined {
  for (let depth = 0; depth < 5 && error instanceof Error; depth++, error = error.cause) {
    if (error instanceof ASRProcessExitError) return error.diagnostics;
  }
}

function diagnosticLine(value: string): string | undefined {
  const line = stripVTControlCharacters(value).trim();
  // 只选程序错误行，识别正文、进度与 traceback 源码行不进入诊断。
  if (
    !/^(?:[\w.]*(?:Error|Exception)\b|Traceback \(|(?:fatal|error|failed|cannot|could not|unable to)\b|\[[^\]]*(?:error|fatal)[^\]]*\]|[\w.-]+:\s*error:)/i.test(
      line
    ) &&
    !/^(?:(?:CUDA|cuDNN|cuBLAS|Vulkan|ffmpeg)\b|(?:ggml|whisper)_[\w:]+).*(?:error|fail|not found|out of memory)/i.test(
      line
    )
  )
    return;
  return line
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^\r\n\"'<>]*/g, "[path]")
    .replace(/([\"']).*?(?:\1|$)/g, "[redacted]")
    .replace(
      /\b(?:authorization|proxy-authorization)\b\s*[:=]?\s*(?:(?:bearer|basic)\s+)?\S+/gi,
      "[credential]"
    )
    .replace(
      /\b(?:bearer|api[_-]?key|(?:access[_-]?)?token|password|secret)\b\s*[:=]?\s*\S+/gi,
      "[credential]"
    )
    .replace(/\b(?:(?:sk-|hf_)[\w-]+|[A-Za-z0-9_-]{40,})\b/g, "[redacted]")
    .slice(0, 500);
}

interface ASRProcessOptions {
  context: TranscriptionProcessContext;
  onProgress?: (progress: TranscriptionProgress) => void;
  onOutputLine?: (line: string) => void;
  previousAttempt?: TranscriptionProcessDiagnostics;
}

/** 正文不写日志；取消必须等进程退出后才能清理文件。 */
export function runASRProcess(
  binary: string,
  args: string[],
  signal: AbortSignal,
  { context, onProgress, onOutputLine, previousAttempt }: ASRProcessOptions
) {
  throwIfASRAborted(signal);
  const metadata = {
    ...context,
    id: randomUUID(),
    program: path.basename(binary),
    platform: process.platform,
    arch: process.arch,
    appVersion: client.version,
    osRelease: os.release(),
  };
  const startedAt = Date.now();
  console.info("[Transcription] Process started:", metadata);
  return new Promise<{ language: ReturnType<typeof parseLanguageFromLogs> }>((resolve, reject) => {
    const child = spawn(binary, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    let failure: unknown;
    let processErrorCode: string | undefined;
    let failureReason: TranscriptionFailureReason | undefined;
    const summary: string[] = [];
    const collect = (line: string) => {
      const safe = diagnosticLine(line);
      if (safe) failureReason = transcriptionFailureReason(context.device, [line]) ?? failureReason;
      if (safe && safe !== summary.at(-1)) {
        summary.push(safe);
        if (summary.length > 12) summary.shift();
      }
    };
    let language: ReturnType<typeof parseLanguageFromLogs> = null;
    let previousProgress = -1;
    const cancel = () => child.kill("SIGKILL");
    const listen = (stream: typeof child.stdout) => {
      let pending = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        pending = (pending + chunk).slice(-16384);
        language = parseLanguageFromLogs(pending) ?? language;
        const lines = pending.split(/[\r\n]/);
        pending = lines.pop() ?? "";
        if (signal.aborted) return;
        for (const line of lines) {
          if (stream === child.stderr) collect(line);
          try {
            if (stream === child.stdout) onOutputLine?.(line);
          } catch (error) {
            failure = error;
            cancel();
            return;
          }
          const match = /(\d{1,3})%/.exec(line);
          if (!match) continue;
          const percent = Number(match[1]);
          if (percent <= 100 && percent !== previousProgress) {
            previousProgress = percent;
            try {
              onProgress?.({
                message: `正在转录 ... ${percent}%`,
                code: "transcription.recognizing",
                params: { percent },
                stage: "recognizing",
                fraction: percent / 100,
              });
            } catch (error) {
              failure = error;
              cancel();
            }
          }
        }
      });
      stream.on("end", () => {
        if (!signal.aborted && stream === child.stderr && pending) collect(pending);
      });
    };
    listen(child.stdout);
    listen(child.stderr);
    signal.addEventListener("abort", cancel, { once: true });
    child.on("error", error => {
      processErrorCode = "code" in error ? String(error.code) : "UNKNOWN";
    });
    child.on("close", async (code, exitSignal) => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) reject(asrAbortError());
      else if (failure) reject(failure);
      else if (code !== 0 || processErrorCode) {
        const diagnostics: TranscriptionProcessDiagnostics = {
          ...metadata,
          timestamp: new Date().toISOString(),
          exitCode: code,
          signal: exitSignal,
          processErrorCode,
          elapsedMs: Date.now() - startedAt,
          summary,
          failureReason,
          previousAttempts: previousAttempt ? [previousAttempt] : undefined,
        };
        if (context.stage === "recognize" && context.device === "cuda") {
          try {
            const [gpu, programIdentity] = await Promise.all([
              previousAttempt?.gpu ?? transcriptionGpuDiagnostics(signal),
              previousAttempt?.programIdentity ?? transcriptionProgramIdentity(binary, signal),
            ]);
            throwIfASRAborted(signal);
            diagnostics.gpu = gpu;
            diagnostics.programIdentity = programIdentity;
          } catch (error) {
            reject(error);
            return;
          }
        }
        console.error("[Transcription] Process failed:", diagnostics);
        reject(new ASRProcessExitError(code, language, diagnostics));
      } else {
        console.info("[Transcription] Process completed:", {
          ...metadata,
          elapsedMs: Date.now() - startedAt,
        });
        resolve({ language });
      }
    });
    if (signal.aborted) cancel();
  });
}
