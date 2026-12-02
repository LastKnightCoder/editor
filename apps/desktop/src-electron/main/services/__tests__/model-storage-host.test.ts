// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerModelStorageCommands } from "../model-storage-host";
import { modelStorage } from "../model-storage";

const transport = vi.hoisted(() => ({
  directory: "",
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  send: vi.fn(),
  frame: {},
}));
vi.mock("electron", () => ({
  app: { getPath: () => transport.directory },
  shell: { openPath: vi.fn(async () => "") },
  BrowserWindow: {
    fromWebContents: () => ({}),
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: transport.send } },
    ],
  },
}));
vi.mock("@/commands/contracts/model-storage", () => ({
  modelStorageCommands: Object.fromEntries(
    ["read", "inspect", "open", "openRetained", "dismissRetained", "change"].map(name => [
      name,
      {
        register: (handler: (event: unknown, ...args: unknown[]) => unknown) =>
          transport.handlers.set(name, handler),
      },
    ])
  ),
}));
let source: string;
let target: string;
const event = () => ({ sender: { mainFrame: transport.frame }, senderFrame: transport.frame });
const call = async (name: string, ...args: unknown[]) => {
  const handler = transport.handlers.get(name);
  if (!handler) throw new Error("模型目录传输入口未注册");
  return (await handler(event(), ...args)) as {
    success: boolean;
    code?: string;
    data?: { directory?: string };
  };
};
const input = () => ({
  id: "host",
  kind: "transcription",
  directory: source,
  target,
  mode: "move",
});
beforeEach(async () => {
  vi.clearAllMocks();
  transport.directory = await fs.mkdtemp(path.join(os.tmpdir(), "tau-model-storage-host-"));
  source = path.join(transport.directory, "models");
  target = path.join(transport.directory, "target");
  await fs.mkdir(path.join(source, "faster-whisper-base"), { recursive: true });
  await fs.writeFile(path.join(source, "faster-whisper-base/model.bin"), "原模型");
  await fs.mkdir(target);
  registerModelStorageCommands();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(transport.directory, { recursive: true, force: true });
});

it("模型目录命令通过真实文件迁移并返回已经提交的路径", async () => {
  const response = await call("change", input());
  expect(response.success).toBe(true);
  expect((await call("read", "transcription")).data?.directory).toBe(target);
  expect(await fs.readFile(path.join(target, "faster-whisper-base/model.bin"), "utf8")).toBe(
    "原模型"
  );
  await expect(fs.stat(path.join(source, "faster-whisper-base/model.bin"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("模型正在使用时返回可序列化的忙碌结果，释放后可以重试", async () => {
  let release!: () => void;
  const running = modelStorage.use(
    "transcription",
    () =>
      new Promise<void>(resolve => {
        release = resolve;
      })
  );
  expect(await call("change", input())).toMatchObject({ success: false, code: "busy" });
  release();
  await running;
  expect((await call("change", input())).success).toBe(true);
});

it("权限故障保留原模型并返回用户可处理的目录不可用状态", async () => {
  vi.spyOn(fs, "open").mockRejectedValue(
    Object.assign(new Error("没有目录写入权限"), { code: "EACCES" })
  );
  expect(await call("change", input())).toMatchObject({ success: false, code: "unavailable" });
  expect(modelStorage.directory("transcription")).toBe(source);
  expect(await fs.readFile(path.join(source, "faster-whisper-base/model.bin"), "utf8")).toBe(
    "原模型"
  );
});

it("非主框架发起的目录变更不修改配置或任何模型文件", async () => {
  const handler = transport.handlers.get("change");
  if (!handler) throw new Error("模型目录变更入口未注册");
  const response = await handler({ ...event(), senderFrame: {} }, input());
  expect(response).toMatchObject({ success: false });
  expect(await fs.readdir(target)).toEqual([]);
  expect(await fs.readFile(path.join(source, "faster-whisper-base/model.bin"), "utf8")).toBe(
    "原模型"
  );
});
