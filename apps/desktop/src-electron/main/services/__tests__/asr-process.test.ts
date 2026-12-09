import type { TranscriptionProgress } from "../../../../shared/media-progress";
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ASRProcessExitError, asrProcessDiagnostics, runASRProcess } from "../asr-process";

const context = { engine: "whisper", stage: "recognize", model: "base", device: "cpu" } as const;
afterEach(() => vi.restoreAllMocks());

describe("ASR 子进程", () => {
  it.each(["\n", ""])(
    "stdout 完成信号末尾为 %j 时仍交付末行，非零退出保留结构化错误",
    async ending => {
      const lines: string[] = [];
      const pending = runASRProcess(
        process.execPath,
        [
          "-e",
          `process.stdout.write('Operation fin'); process.stdout.write('ished in:  0:00:04.464' + ${JSON.stringify(ending)}); console.error('stderr-only'); process.exitCode = 7;`,
        ],
        new AbortController().signal,
        { context, onOutputLine: line => lines.push(line) }
      );
      await expect(pending).rejects.toBeInstanceOf(ASRProcessExitError);
      await expect(pending).rejects.toMatchObject({ exitCode: 7, code: "internal" });
      expect(lines).toEqual(["Operation finished in:  0:00:04.464"]);
    }
  );

  it.each(["stdout", "stderr"])("保留 %s 的 C++ 原生错误签名，过滤正文与凭据", async stream => {
    // 原生 abort 的 terminate/what 行曾全部被丢弃，只剩 Windows 退出码。
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const caught = await runASRProcess(
      process.execPath,
      [
        "-e",
        `
      process.${stream}.write("terminate called after throwing an instance of 'std::runtime_error'\\n");
      process.${stream}.write('  what(): cuBLAS failed with status CUBLAS_STATUS_NOT_SUPPORTED; token=private-token 私人正文');
      process.exitCode = 7;
    `,
      ],
      new AbortController().signal,
      { context }
    ).catch(error => error);
    expect(caught.diagnostics.summary.join("\n")).toContain("CUBLAS_STATUS_NOT_SUPPORTED");
    expect(caught.diagnostics.summary.join("\n")).toContain("std::runtime_error");
    expect(caught.diagnostics.output[stream]).toMatchObject({ lines: 2, errorLines: 2 });
    expect(JSON.stringify(caught.diagnostics)).not.toContain("private-token");
    expect(JSON.stringify(caught.diagnostics)).not.toContain("私人正文");
  });

  it("失败时保留运行版本、最后进度和采集计数，不保存识别正文", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const caught = await runASRProcess(
      process.execPath,
      [
        "-e",
        `
      console.log('Standalone Faster-Whisper-XXL r245.2 running on: CUDA');
      console.log('25%'); console.log('私人正文');
      console.error('RuntimeError: CUDA out of memory');
      console.error('x'.repeat(20000)); process.exitCode=7;
    `,
      ],
      new AbortController().signal,
      { context }
    ).catch(error => error);
    expect(caught.diagnostics).toMatchObject({
      programVersion: "r245.2",
      lastProgress: { percent: 25 },
      output: {
        stdout: { lines: 3, errorLines: 0 },
        stderr: { lines: 2, errorLines: 1, truncatedLines: 1 },
      },
    });
    expect(JSON.stringify(caught.diagnostics)).not.toContain("私人正文");
  });
  it("取消实际终止进程，退出后才拒绝结果", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "tau-asr-child-"));
    try {
      const controller = new AbortController();
      const pidFile = path.join(directory, "pid");
      const result = runASRProcess(
        process.execPath,
        [
          "-e",
          "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); console.log('25%'); setInterval(() => {}, 1000)",
          pidFile,
        ],
        controller.signal,
        { context, onProgress: () => controller.abort() }
      );
      await expect(result).rejects.toMatchObject({ code: "cancelled" });
      const pid = Number(await readFile(pidFile, "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("失败进程不能返回成功，不把正文带入错误", async () => {
    await expect(
      runASRProcess(
        process.execPath,
        ["-e", "console.error('私人正文'); process.exit(7)"],
        new AbortController().signal,
        { context }
      )
    ).rejects.toMatchObject({ code: "internal", message: "转录处理程序异常退出（7）" });
  });
  it("进度和语言解析保持有界，并处理跨块语言日志", async () => {
    const updates: TranscriptionProgress[] = [];
    const result = await runASRProcess(
      process.execPath,
      [
        "-e",
        "process.stdout.write('x'.repeat(200000)); console.log('\\n25%'); console.log('Detected language: zh (98%)');",
      ],
      new AbortController().signal,
      { context, onProgress: message => updates.push(message) }
    );
    expect(result.language).toEqual({ language: "zh", probability: 0.98 });
    expect(updates).toContainEqual({
      message: "正在转录 ... 25%",
      code: "transcription.recognizing",
      params: { percent: 25 },
      stage: "recognizing",
      fraction: 0.25,
    });
  });

  it("失败诊断保留程序错误和阶段，不泄露正文、路径或凭证，且处理末行无换行", async () => {
    // 用户反馈只剩退出码，底层原因丢失；补诊断时仍不能采集识别正文。
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pending = runASRProcess(
      process.execPath,
      [
        "-e",
        `
        console.log('RuntimeError: 私人识别正文');
        console.error('私人识别正文');
        console.error('[00:00:01.000 --> 00:00:02.000] 私人识别正文');
        console.error('RuntimeError: CUDA out of memory; token=secret-token https://example.com?key=secret-url');
        console.error('RuntimeError: Authorization: Bearer secret-header');
        console.error('OSError: cannot open C:/Users/private-user/private file.wav');
        console.error('OSError: cannot open /Users/private-user/private file.wav');
        process.stderr.write('OSError: cannot open "C:\\\\Users\\\\private-user\\\\private-file.wav"');
        process.exitCode = 1;
      `,
      ],
      new AbortController().signal,
      { context }
    );
    const error = await pending.catch(error => error);
    expect(error).toBeInstanceOf(ASRProcessExitError);
    const diagnostics = asrProcessDiagnostics(new Error("wrapped", { cause: error }));
    expect(diagnostics).toMatchObject({
      ...context,
      exitCode: 1,
      program: path.basename(process.execPath),
    });
    expect(diagnostics?.summary.join("\n")).toContain("CUDA out of memory");
    expect(diagnostics?.summary.join("\n")).toContain("OSError");
    const output = JSON.stringify({ diagnostics, logs: logged.mock.calls });
    for (const privateValue of [
      "私人识别正文",
      "private-user",
      "private-file",
      "private file",
      "secret-token",
      "secret-header",
      "secret-url",
      "example.com",
    ])
      expect(output).not.toContain(privateValue);
    expect(logged.mock.calls.some(([, value]) => value === diagnostics)).toBe(true);
  });

  it("程序无法启动时返回可定位的启动错误，且不暴露可执行文件路径", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const binary = path.join(os.tmpdir(), "tau-asr-does-not-exist", "asr.exe");
    const error = await runASRProcess(binary, [], new AbortController().signal, { context }).catch(
      error => error
    );
    expect(asrProcessDiagnostics(error)).toMatchObject({
      program: "asr.exe",
      processErrorCode: "ENOENT",
    });
    expect(JSON.stringify(error)).not.toContain(binary);
    expect(error.message).toContain("ENOENT");
  });
});
