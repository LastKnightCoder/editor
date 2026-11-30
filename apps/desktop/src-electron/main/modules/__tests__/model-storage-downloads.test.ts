// @vitest-environment node
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import downloader from "../model-downloader";
import embeddings from "../embedding-model-manager";
import { modelStorage } from "../../services/model-storage";
import type { ModelStorageKind } from "@/commands/contracts/model-storage";

const transport = vi.hoisted(() => ({
  directory: "",
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => transport.directory },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      transport.handlers.set(name, handler),
  },
}));
vi.mock("electron-log", () => ({ default: { info: vi.fn(), error: vi.fn() } }));
vi.mock("../embedding-index-orchestrator", () => ({
  default: { notifyEmbeddingProviderReady: vi.fn() },
}));
const body = Buffer.from("download fixture model bytes\n");
let server: http.Server;
let selected: string;
let failFile: boolean;
let holdFile: boolean;
let breakFile: boolean;
let arrived: () => void;
let release: () => void;
const call = async <T = { success: boolean; error?: string }>(
  channel: string,
  ...args: unknown[]
): Promise<T> => {
  const handler = transport.handlers.get(channel);
  if (!handler) throw new Error("下载命令未注册");
  return (await handler(
    {
      sender: {
        send(_channel: unknown, progress: { percentage?: number }) {
          if (holdFile && (progress.percentage ?? 0) > 0 && (progress.percentage ?? 0) < 100)
            arrived();
        },
      },
    },
    ...args
  )) as T;
};
beforeAll(async () => {
  await downloader.init();
  await embeddings.init();
});
beforeEach(async () => {
  transport.directory = await fs.mkdtemp(path.join(os.tmpdir(), "tau-model-download-path-"));
  selected = path.join(transport.directory, "选择的下载目录");
  await fs.mkdir(selected);
  failFile = false;
  holdFile = false;
  breakFile = false;
  arrived = () => undefined;
  release = () => undefined;
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const embedding = url.pathname.includes("bge-m3");
    const hf = url.pathname.includes("/tree/main");
    const filename = embedding ? (hf ? "bge-m3-q8_0.gguf" : "bge-m3-Q8_0.gguf") : "model.bin";
    if (url.pathname.endsWith("/repo/files") || hf) {
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify(
          hf
            ? [{ path: filename, size: body.length, type: "file" }]
            : { Code: 200, Data: { Files: [{ Path: filename, Size: body.length, Type: "blob" }] } }
        )
      );
      return;
    }
    if (failFile) {
      response.writeHead(503);
      response.end("unavailable");
      return;
    }
    response.setHeader("Content-Length", body.length);
    if (holdFile) {
      response.write(body.subarray(0, 8));
      release = () => (breakFile ? response.destroy() : response.end(body.subarray(8)));
    } else response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("本机下载传输未启动");
  const origin = `http://127.0.0.1:${address.port}`;
  // 只替换 TLS 传输目的地，仓库解析、流式写入、取消和目录解析全部使用生产实现。
  vi.spyOn(https, "get").mockImplementation(((
    url: string,
    options: http.RequestOptions,
    callback: (response: http.IncomingMessage) => void
  ) => {
    const remote = new URL(url);
    return http.get(new URL(remote.pathname + remote.search, origin), options, callback);
  }) as typeof https.get);
});
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await fs.rm(transport.directory, { recursive: true, force: true });
});
const select = (kind: ModelStorageKind) =>
  modelStorage.change({
    id: kind,
    kind,
    directory: modelStorage.directory(kind),
    target: selected,
    mode: "use",
  });

it.each(["modelscope", "huggingface"])(
  "两种模型从 %s 下载到选定位置，状态检测使用同一目录",
  async source => {
    await select("transcription");
    expect((await call("model-downloader-download", "faster-whisper-base", source)).success).toBe(
      true
    );
    expect(await fs.readFile(path.join(selected, "faster-whisper-base/model.bin"))).toEqual(body);
    expect(await call<boolean>("model-downloader-is-downloaded", "faster-whisper-base")).toBe(true);
    await expect(
      fs.stat(path.join(transport.directory, "models/faster-whisper-base/model.bin"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    await select("embedding");
    expect((await call("embedding-model-download", "bge-m3", source)).success).toBe(true);
    expect(await fs.readFile(path.join(selected, "bge-m3/bge-m3-Q8_0.gguf"))).toEqual(body);
    expect(await call<boolean>("embedding-model-is-downloaded", "bge-m3")).toBe(true);
  }
);

it("真实传输未结束时不能改目录，传输完成后可迁移并继续识别", async () => {
  await select("transcription");
  holdFile = true;
  const ready = new Promise<void>(resolve => {
    arrived = resolve;
  });
  const downloading = call("model-downloader-download", "faster-whisper-base", "modelscope");
  await ready;
  const target = path.join(transport.directory, "下一目录");
  await fs.mkdir(target);
  const input = {
    id: "move",
    kind: "transcription" as const,
    directory: selected,
    target,
    mode: "move" as const,
  };
  await expect(modelStorage.change(input)).rejects.toMatchObject({ code: "busy" });
  release();
  expect((await downloading).success).toBe(true);
  await modelStorage.change(input);
  expect(await call<boolean>("model-downloader-is-downloaded", "faster-whisper-base")).toBe(true);
  expect(await fs.readFile(path.join(target, "faster-whisper-base/model.bin"))).toEqual(body);
});

it("下载失败时保留同目录原有可用模型，目录仍能安全更改", async () => {
  await select("transcription");
  await fs.mkdir(path.join(selected, "faster-whisper-base"));
  await fs.writeFile(path.join(selected, "faster-whisper-base/model.bin"), "原有可用模型");
  failFile = true;
  expect(
    (await call("model-downloader-download", "faster-whisper-base", "modelscope")).success
  ).toBe(false);
  expect(await fs.readFile(path.join(selected, "faster-whisper-base/model.bin"), "utf8")).toBe(
    "原有可用模型"
  );
  expect(await call<boolean>("model-downloader-is-downloaded", "faster-whisper-base")).toBe(true);
});

it("取消真实下载会释放目录占用，未完成文件不会被当成可用模型", async () => {
  await select("embedding");
  holdFile = true;
  const ready = new Promise<void>(resolve => {
    arrived = resolve;
  });
  const downloading = call("embedding-model-download", "bge-m3", "modelscope");
  await ready;
  await call("embedding-model-cancel", "bge-m3");
  expect((await downloading).success).toBe(false);
  expect(await call<boolean>("embedding-model-is-downloaded", "bge-m3")).toBe(false);
  const target = path.join(transport.directory, "取消后目录");
  await fs.mkdir(target);
  await modelStorage.change({
    id: "after-cancel",
    kind: "embedding",
    directory: selected,
    target,
    mode: "use",
  });
  expect(modelStorage.directory("embedding")).toBe(target);
});

it("连接中途断开时原模型保持可用，临时文件被清理且可以重试", async () => {
  await select("transcription");
  await fs.mkdir(path.join(selected, "faster-whisper-base"));
  await fs.writeFile(path.join(selected, "faster-whisper-base/model.bin"), "原有可用模型");
  holdFile = true;
  breakFile = true;
  const ready = new Promise<void>(resolve => {
    arrived = resolve;
  });
  const downloading = call("model-downloader-download", "faster-whisper-base", "modelscope");
  await ready;
  release();
  expect((await downloading).success).toBe(false);
  expect(await fs.readFile(path.join(selected, "faster-whisper-base/model.bin"), "utf8")).toBe(
    "原有可用模型"
  );
  expect(await fs.readdir(path.join(selected, "faster-whisper-base"))).toEqual(["model.bin"]);
  holdFile = false;
  breakFile = false;
  expect(
    (await call("model-downloader-download", "faster-whisper-base", "modelscope")).success
  ).toBe(true);
  expect(await fs.readFile(path.join(selected, "faster-whisper-base/model.bin"))).toEqual(body);
});
