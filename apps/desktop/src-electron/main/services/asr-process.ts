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
  monitorTranscriptionGpu,
} from "./asr-diagnostics";
import { transcriptionWindowsDiagnostics } from "./asr-windows-diagnostics";
import type {
  TranscriptionProcessContext,
  TranscriptionProcessDiagnostics,
  TranscriptionFailureReason,
  TranscriptionRecognitionDiagnostics,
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
  recognition?: (exitCode: number | null) => Promise<TranscriptionRecognitionDiagnostics>;
}

/** 正文不写日志；取消必须等进程退出后才能清理文件。 */
export function runASRProcess(
  binary: string,
  args: string[],
  signal: AbortSignal,
  { context, onProgress, onOutputLine, previousAttempt, recognition }: ASRProcessOptions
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
    let programVersion: string | undefined;
    let lastProgress: TranscriptionProcessDiagnostics["lastProgress"];
    const output = {
      stdout: { bytes: 0, lines: 0, errorLines: 0, truncatedLines: 0 },
      stderr: { bytes: 0, lines: 0, errorLines: 0, truncatedLines: 0 },
    };
    const gpuMonitor =
      process.platform === "win32" && context.stage === "recognize" && context.device === "cuda"
        ? monitorTranscriptionGpu(signal)
        : undefined;
    const summary: string[] = [];
    const collect = (value: string, source: "stdout" | "stderr") => {
      const line = stripVTControlCharacters(value).trim();
      const technicalLine =
        /^(?:[\w.]*(?:Error|Exception)\b|what\(\):|(?:CUDA|cuDNN|cuBLAS)\b|(?:CUBLAS_STATUS|CUDA_ERROR)_|(?:fatal|error|failed|cannot|could not|unable to)\b|\[[^\]]*(?:error|fatal)[^\]]*\])/i.test(
          line
        );
      const reason = technicalLine ? transcriptionFailureReason("cuda", [line]) : undefined;
      const nativeType =
        /^terminate called after throwing (?:an instance of )?['"]?(std::[\w:]+)/.exec(line)?.[1];
      const nativeError = nativeType
        ? `terminate called after throwing ${nativeType}`
        : /^(?:what\(\):|terminate called)/.test(line) && /\bstd::bad_alloc\b/.test(line)
          ? "std::bad_alloc"
          : undefined;
      const technical =
        (technicalLine
          ? /\b(?:CUBLAS_STATUS_[A-Z_]+|CUDA_ERROR_[A-Z_]+)\b/.exec(line)?.[0]
          : undefined) ??
        (reason === "cuda-out-of-memory"
          ? "CUDA out of memory"
          : reason === "cuda-unsupported"
            ? "CUDA compute mode unsupported"
            : reason === "cuda-unavailable"
              ? "CUDA runtime unavailable"
              : undefined);
      // stdout 含识别正文，只提取已知技术签名，不能按 Error 前缀透传整行。
      const safe =
        nativeError ?? (source === "stderr" ? (diagnosticLine(line) ?? technical) : technical);
      if (safe) failureReason = transcriptionFailureReason(context.device, [line]) ?? failureReason;
      if (safe) output[source].errorLines++;
      if (safe && safe !== summary.at(-1)) {
        summary.push(safe);
        if (summary.length > 12) summary.shift();
      }
    };
    let language: ReturnType<typeof parseLanguageFromLogs> = null;
    let previousProgress = -1;
    const cancel = () => child.kill("SIGKILL");
    const listen = (stream: typeof child.stdout, source: "stdout" | "stderr") => {
      let pending = "";
      let truncated = false;
      const receiveLine = (line: string) => {
        if (!line || signal.aborted || failure) return;
        output[source].lines++;
        collect(line, source);
        const banner = /^Standalone Faster-Whisper-XXL(?: Pro)? (r\d+(?:\.\d+){1,3})\b/.exec(
          stripVTControlCharacters(line)
        );
        if (banner) programVersion = banner[1];
        language = parseLanguageFromLogs(line) ?? language;
        try {
          if (source === "stdout") onOutputLine?.(line);
          const match = /(\d{1,3})%/.exec(line);
          if (!match) return;
          const percent = Number(match[1]);
          if (percent <= 100 && percent !== previousProgress) {
            previousProgress = percent;
            lastProgress = { percent, elapsedMs: Date.now() - startedAt };
            onProgress?.({
              message: `正在转录 ... ${percent}%`,
              code: "transcription.recognizing",
              params: { percent },
              stage: "recognizing",
              fraction: percent / 100,
            });
          }
        } catch (error) {
          failure = error;
          cancel();
        }
      };
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        output[source].bytes += Buffer.byteLength(chunk);
        const parts = chunk.split(/\r\n|[\r\n]/);
        for (let index = 0; index < parts.length; index++) {
          pending += parts[index];
          if (pending.length > 16384) {
            pending = pending.slice(0, 16384);
            if (!truncated) output[source].truncatedLines++;
            truncated = true;
          }
          if (index < parts.length - 1) {
            receiveLine(pending);
            pending = "";
            truncated = false;
          }
        }
      });
      stream.on("end", () => {
        receiveLine(pending);
      });
    };
    listen(child.stdout, "stdout");
    listen(child.stderr, "stderr");
    signal.addEventListener("abort", cancel, { once: true });
    child.on("error", error => {
      processErrorCode = "code" in error ? String(error.code) : "UNKNOWN";
    });
    child.on("close", async (code, exitSignal) => {
      signal.removeEventListener("abort", cancel);
      const timestamp = new Date().toISOString();
      const elapsedMs = Date.now() - startedAt;
      try {
        const gpuDuringRun = await gpuMonitor?.stop();
        if (signal.aborted) reject(asrAbortError());
        else if (failure) reject(failure);
        else if (code !== 0 || processErrorCode) {
          const diagnostics: TranscriptionProcessDiagnostics = {
            ...metadata,
            timestamp,
            exitCode: code,
            signal: exitSignal,
            processErrorCode,
            elapsedMs,
            summary,
            failureReason,
            previousAttempts: previousAttempt ? [previousAttempt] : undefined,
            pid: child.pid,
            programVersion,
            lastProgress,
            output,
            gpuDuringRun,
            recognition: await recognition?.(code),
          };
          throwIfASRAborted(signal);
          const cuda = context.stage === "recognize" && context.device === "cuda";
          const [gpu, programIdentity, windows] = await Promise.all([
            cuda
              ? transcriptionGpuDiagnostics(signal).then(value => ({
                  ...value,
                  phase: "after-exit" as const,
                  sampledAt: new Date().toISOString(),
                }))
              : undefined,
            cuda
              ? (previousAttempt?.programIdentity ?? transcriptionProgramIdentity(binary, signal))
              : undefined,
            process.platform === "win32" && context.stage === "recognize"
              ? transcriptionWindowsDiagnostics(binary, child.pid, startedAt, signal)
              : undefined,
          ]);
          throwIfASRAborted(signal);
          diagnostics.gpu = gpu;
          diagnostics.programIdentity = programIdentity;
          diagnostics.windows = windows;
          console.error("[Transcription] Process failed:", diagnostics);
          reject(new ASRProcessExitError(code, language, diagnostics));
        } else {
          console.info("[Transcription] Process completed:", {
            ...metadata,
            elapsedMs,
          });
          resolve({ language });
        }
      } catch (error) {
        reject(error);
      }
    });
    if (signal.aborted) cancel();
  });
}
