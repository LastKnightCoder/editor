import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { promisify } from "node:util";
import { throwIfASRAborted } from "@tau/asr";
import type {
  TranscriptionFailureReason,
  TranscriptionGpuDiagnostics,
  TranscriptionProcessDiagnostics,
} from "../../../shared/transcription-diagnostics";

const execute = promisify(execFile);

export function transcriptionFailureReason(
  device: string | undefined,
  summary: string[]
): TranscriptionFailureReason | undefined {
  if (device !== "cuda") return;
  const errors = summary.join("\n");
  if (/out of memory|CUBLAS_STATUS_ALLOC_FAILED|CUDA_ERROR_OUT_OF_MEMORY/i.test(errors))
    return "cuda-out-of-memory";
  if (/CUBLAS_STATUS_NOT_SUPPORTED|no kernel image|invalid device function/i.test(errors))
    return "cuda-unsupported";
  if (
    /CUDA_ERROR_(?:NO_DEVICE|INSUFFICIENT_DRIVER)|no CUDA-capable device|no NVIDIA driver|(?:CUDA|cuDNN|cuBLAS|nvcuda|cudart).*(?:not found|not available|unavailable|cannot|could not|failed to load|insufficient|driver version|initialization failed|not initialized)|(?:cannot|could not|unable to|failed to)\s+(?:load|find|locate).*(?:cudnn|cublas|nvcuda|cudart)|not compiled with CUDA/i.test(
      errors
    )
  )
    return "cuda-unavailable";
}

export function transcriptionFailureMessage(reason: TranscriptionFailureReason | undefined) {
  switch (reason) {
    case "cuda-unsupported":
      return "显卡计算模式与当前转录程序不兼容，请更新转录程序和显卡驱动，或改用 CPU";
    case "cuda-out-of-memory":
      return "显卡可用显存不足，请关闭占用显卡的程序、选择较小模型，或改用 CPU";
    case "cuda-unavailable":
      return "CUDA 运行环境不可用，请检查 NVIDIA 显卡驱动和转录程序依赖，或改用 CPU";
  }
}

function diagnosticErrorCode(error: unknown): string {
  if (error instanceof Error && "code" in error) {
    const code = String(error.code);
    if (/^[A-Z_0-9-]{1,40}$/.test(code)) return code;
  }
  return "UNKNOWN";
}

export async function transcriptionProgramIdentity(
  binary: string,
  signal: AbortSignal
): Promise<NonNullable<TranscriptionProcessDiagnostics["programIdentity"]>> {
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(binary, { signal })) hash.update(chunk);
    throwIfASRAborted(signal);
    return { sha256: hash.digest("hex") };
  } catch (error) {
    throwIfASRAborted(signal);
    return { errorCode: diagnosticErrorCode(error) };
  }
}

export async function transcriptionGpuDiagnostics(
  signal: AbortSignal
): Promise<TranscriptionGpuDiagnostics> {
  try {
    const { stdout } = await execute(
      "nvidia-smi",
      [
        "--query-gpu=index,name,driver_version,memory.total,memory.free",
        "--format=csv,noheader,nounits",
      ],
      { windowsHide: true, timeout: 3000, maxBuffer: 16384, encoding: "utf8", signal }
    );
    throwIfASRAborted(signal);
    if (!stdout.trim()) return { status: "failed", errorCode: "EMPTY_OUTPUT" };
    const devices: NonNullable<TranscriptionGpuDiagnostics["devices"]> = [];
    for (const line of stdout.trim().split(/\r?\n/).slice(0, 16)) {
      const fields = line.split(",").map(field => field.trim());
      const [index, name, driverVersion, total, free] = fields;
      // 只接受硬件字段，不把命令输出或设备序列号作为诊断透传。
      if (
        fields.length !== 5 ||
        !/^\d+$/.test(index) ||
        !/^[\w .()+-]{1,120}$/.test(name) ||
        !/^\d+(?:\.\d+){1,3}$/.test(driverVersion)
      )
        return { status: "failed", errorCode: "INVALID_OUTPUT" };
      devices.push({
        index: Number(index),
        name,
        driverVersion,
        memoryTotalMiB: /^\d+(?:\.\d+)?$/.test(total) ? Number(total) : undefined,
        memoryFreeMiB: /^\d+(?:\.\d+)?$/.test(free) ? Number(free) : undefined,
      });
    }
    return { status: "ok", devices };
  } catch (error) {
    throwIfASRAborted(signal);
    const errorCode = diagnosticErrorCode(error);
    return {
      status:
        errorCode === "ENOENT"
          ? "unavailable"
          : errorCode === "ETIMEDOUT" ||
              (errorCode === "UNKNOWN" &&
                error instanceof Error &&
                "killed" in error &&
                error.killed)
            ? "timeout"
            : "failed",
      errorCode,
    };
  }
}

/** 记录运行中采样的最低空闲量，退出后的显存释放不能覆盖运行证据。 */
export function monitorTranscriptionGpu(signal: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: TranscriptionGpuDiagnostics | undefined;
  let samples = 0;
  const minimum = new Map<number, number>();
  const sample = async () => {
    const gpu = await transcriptionGpuDiagnostics(controller.signal).catch(() => undefined);
    if (stopped || !gpu) return;
    if (gpu.status === "ok") {
      samples++;
      for (const device of gpu.devices ?? [])
        if (device.memoryFreeMiB !== undefined)
          minimum.set(
            device.index,
            Math.min(minimum.get(device.index) ?? Infinity, device.memoryFreeMiB)
          );
      result = {
        ...gpu,
        phase: "running",
        sampledAt: new Date().toISOString(),
        samples,
        devices: gpu.devices?.map(device => ({
          ...device,
          minimumMemoryFreeMiB: minimum.get(device.index),
        })),
      };
    } else if (!result)
      result = { ...gpu, phase: "running", sampledAt: new Date().toISOString(), samples };
    if (!signal.aborted && gpu.status === "ok")
      timer = setTimeout(() => {
        pending = sample();
      }, 10000);
  };
  let pending = sample();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      controller.abort();
      await pending;
      return (
        result ?? {
          status: "unavailable" as const,
          phase: "running" as const,
          samples,
          errorCode: "NO_RUNNING_SAMPLE",
        }
      );
    },
  };
}
