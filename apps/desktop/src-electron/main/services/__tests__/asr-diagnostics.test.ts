// @vitest-environment node
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return {
    ...original,
    execFile: Object.assign(vi.fn(), { [promisify.custom]: state.execute }),
  };
});
import {
  transcriptionFailureReason,
  transcriptionGpuDiagnostics,
  transcriptionProgramIdentity,
  monitorTranscriptionGpu,
} from "../asr-diagnostics";
import { transcriptionWindowsDiagnostics } from "../asr-windows-diagnostics";
import { ASRProcessExitError, asrProcessDiagnostics, runASRProcess } from "../asr-process";

beforeEach(() => {
  state.execute.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("CUDA 故障诊断", () => {
  it("运行中显存采样保留最低观测空闲量，停止后释放采样定时器", async () => {
    vi.useFakeTimers();
    for (const free of [7000, 1000, 5000])
      state.execute.mockResolvedValueOnce({
        stdout: `0, NVIDIA RTX 2060 SUPER, 610.47, 8192, ${free}\n`,
      });
    const monitor = monitorTranscriptionGpu(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(20000);
    expect(await monitor.stop()).toMatchObject({
      phase: "running",
      samples: 3,
      devices: [{ memoryFreeMiB: 5000, minimumMemoryFreeMiB: 1000 }],
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Windows 诊断只保留依赖版本与崩溃技术字段，拒绝未知路径和事件正文", async () => {
    const original = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      state.execute.mockResolvedValue({
        stdout: JSON.stringify({
          fileVersion: "3.10.11.0",
          dependencies: [
            { name: "cublas64_12.dll", version: "12.4.5.8", path: "C:/private-user" },
            { name: "C:/private-user/secret.dll", version: "1.0" },
          ],
          crashStatus: "found",
          crash: {
            module: "ucrtbase.dll",
            version: "10.0.19041.0",
            exceptionCode: "C0000409",
            fastFailCode: "7",
            offset: "a12",
            recordedAt: "2026-12-08T06:04:31.6070000Z",
            message: "私人正文",
          },
        }),
      });
      const result = await transcriptionWindowsDiagnostics(
        "C:/private-user/program.exe",
        123,
        Date.now(),
        new AbortController().signal
      );
      expect(result).toMatchObject({
        status: "ok",
        fileVersion: "3.10.11.0",
        dependencies: [{ name: "cublas64_12.dll", version: "12.4.5.8" }],
        crash: { module: "ucrtbase.dll", exceptionCode: "0xc0000409", fastFailCode: "0x7" },
      });
      expect(JSON.stringify(result)).not.toContain("private-user");
      expect(JSON.stringify(result)).not.toContain("私人正文");
      state.execute.mockResolvedValue({
        stdout: JSON.stringify({
          crashStatus: "found",
          crash: { module: "C:/private-user/secret.dll" },
        }),
      });
      expect(
        await transcriptionWindowsDiagnostics(
          "program.exe",
          123,
          Date.now(),
          new AbortController().signal
        )
      ).toMatchObject({ crashStatus: "unavailable" });
    } finally {
      if (original) Object.defineProperty(process, "platform", original);
    }
  });
  it.each([
    ["RuntimeError: cuBLAS failed with status CUBLAS_STATUS_NOT_SUPPORTED", "cuda-unsupported"],
    ["RuntimeError: CUDA out of memory", "cuda-out-of-memory"],
    ["RuntimeError: cuBLAS failed with status CUBLAS_STATUS_ALLOC_FAILED", "cuda-out-of-memory"],
    ["RuntimeError: no kernel image is available for execution on the device", "cuda-unsupported"],
    [
      "RuntimeError: CUDA driver version is insufficient for CUDA runtime version",
      "cuda-unavailable",
    ],
    ['Unable to load "cudnn_ops64_9.dll"', "cuda-unavailable"],
    ["RuntimeError: CUDA failed with error no CUDA-capable device is detected", "cuda-unavailable"],
    ["RuntimeError: CUDA driver initialization failed", "cuda-unavailable"],
    ["ValueError: invalid audio", undefined],
  ])("按技术错误分类 %s，不把 CPU 故障当成 CUDA 故障", (line, expected) => {
    expect(transcriptionFailureReason("cuda", [line])).toBe(expected);
    expect(transcriptionFailureReason("cpu", [line])).toBeUndefined();
  });

  it("解析多张显卡，只交付查询字段，保留不可用显存的未知状态", async () => {
    state.execute.mockResolvedValue({
      stdout:
        "0, NVIDIA GeForce RTX 5080, 572.60, 16303, 14000\r\n1, NVIDIA RTX A4000, 572.60, N/A, N/A\r\n",
    });
    const result = await transcriptionGpuDiagnostics(new AbortController().signal);
    expect(result).toMatchObject({
      status: "ok",
      devices: [
        {
          index: 0,
          name: "NVIDIA GeForce RTX 5080",
          driverVersion: "572.60",
          memoryTotalMiB: 16303,
          memoryFreeMiB: 14000,
        },
        { index: 1, name: "NVIDIA RTX A4000", driverVersion: "572.60" },
      ],
    });
    expect(result.devices?.[1].memoryFreeMiB).toBeUndefined();
  });

  it.each([
    ["", "EMPTY_OUTPUT"],
    ["0, C:/Users/private-user/secret, 572.60, 16303, 14000", "INVALID_OUTPUT"],
    ["unexpected output containing private-user", "INVALID_OUTPUT"],
  ])("异常查询输出不会原样进入诊断", async (stdout, errorCode) => {
    state.execute.mockResolvedValue({ stdout });
    const result = await transcriptionGpuDiagnostics(new AbortController().signal);
    expect(result).toEqual({ status: "failed", errorCode });
    expect(JSON.stringify(result)).not.toContain("private-user");
  });

  it.each([
    [{ code: "ENOENT" }, "unavailable", "ENOENT"],
    [{ killed: true }, "timeout", "UNKNOWN"],
    [{ code: "ETIMEDOUT" }, "timeout", "ETIMEDOUT"],
    [
      { killed: true, code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
      "failed",
      "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    ],
    [{ code: 9 }, "failed", "9"],
  ])("查询不可用或超时时保留状态，不透传命令错误", async (properties, status, errorCode) => {
    state.execute.mockRejectedValue(
      Object.assign(new Error("C:/Users/private-user secret"), properties)
    );
    expect(await transcriptionGpuDiagnostics(new AbortController().signal)).toEqual({
      status,
      errorCode,
    });
  });

  it("采集期间取消时保留取消语义", async () => {
    const controller = new AbortController();
    state.execute.mockImplementation(async () => {
      controller.abort();
      throw new Error("query cancelled");
    });
    await expect(transcriptionGpuDiagnostics(controller.signal)).rejects.toMatchObject({
      code: "cancelled",
    });
  });

  it("同名程序更新后身份改变，文件不可读时只保留错误码", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "tau-asr-identity-"));
    try {
      const binary = path.join(directory, "private-program.exe");
      await writeFile(binary, "executable before update");
      const before = await transcriptionProgramIdentity(binary, new AbortController().signal);
      await writeFile(binary, "executable after update");
      const after = await transcriptionProgramIdentity(binary, new AbortController().signal);
      expect(before.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(after.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(after.sha256).not.toBe(before.sha256);
      await rm(binary);
      expect(await transcriptionProgramIdentity(binary, new AbortController().signal)).toEqual({
        errorCode: "ENOENT",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("重试失败保留首次诊断与关联编号，显卡采集失败不覆盖转录错误", async () => {
    // cuBLAS 故障曾只剩退出码；第二次失败也必须能看到首次原因。
    state.execute.mockRejectedValue(
      Object.assign(new Error("secret driver path"), { code: "ENOENT" })
    );
    const context = {
      engine: "whisper",
      stage: "recognize",
      model: "large-v3",
      device: "cuda",
    } as const;
    const controller = new AbortController();
    const first = await runASRProcess(
      process.execPath,
      [
        "-e",
        "console.error('RuntimeError: cuBLAS failed with status CUBLAS_STATUS_NOT_SUPPORTED'); process.exitCode = 1",
      ],
      controller.signal,
      { context: { ...context, attempt: 1, computeType: "runtime-default" } }
    ).catch(error => error);
    expect(first).toBeInstanceOf(ASRProcessExitError);
    const previousAttempt = asrProcessDiagnostics(first);
    expect(previousAttempt).toMatchObject({
      failureReason: "cuda-unsupported",
      gpu: { status: "unavailable" },
    });
    state.execute.mockRejectedValue(
      Object.assign(new Error("secret query timeout"), { code: "ETIMEDOUT" })
    );
    const retry = await runASRProcess(
      process.execPath,
      ["-e", "console.error('RuntimeError: CUDA out of memory'); process.exitCode = 1"],
      controller.signal,
      {
        context: { ...context, attempt: 2, computeType: "float16", retryOf: previousAttempt?.id },
        previousAttempt,
      }
    ).catch(error => error);
    const diagnostics = asrProcessDiagnostics(retry);
    expect(diagnostics).toMatchObject({
      attempt: 2,
      computeType: "float16",
      failureReason: "cuda-out-of-memory",
      retryOf: previousAttempt?.id,
      gpu: { status: "timeout", errorCode: "ETIMEDOUT", phase: "after-exit" },
      previousAttempts: [previousAttempt],
    });
    expect(diagnostics?.id).not.toBe(previousAttempt?.id);
    expect(JSON.stringify(diagnostics)).not.toContain("secret");
    expect(structuredClone(diagnostics)).toEqual(diagnostics);
  });

  it("依赖名称脱敏后仍能保留故障分类", async () => {
    state.execute.mockResolvedValue({ stdout: "" });
    const error = await runASRProcess(
      process.execPath,
      ["-e", `console.error('Unable to load "cudnn_ops64_9.dll"'); process.exitCode = 1`],
      new AbortController().signal,
      { context: { engine: "whisper", stage: "recognize", device: "cuda" } }
    ).catch(error => error);
    expect(asrProcessDiagnostics(error)).toMatchObject({
      failureReason: "cuda-unavailable",
      summary: ["Unable to load [redacted]"],
    });
  });
});
