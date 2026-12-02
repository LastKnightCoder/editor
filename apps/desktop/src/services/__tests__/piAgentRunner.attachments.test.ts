import { afterEach, describe, expect, it, vi } from "vitest";
import { Role } from "@/constants";

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({
    ok: false,
    error: "不应发送",
  })),
  dispose: vi.fn(async () => ({ ok: true })),
  download: vi.fn(),
  ready: vi.fn(),
  create: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/commands/piSession", () => ({
  piSessionCreate: mocks.create,
  piSessionAbort: async () => ({ ok: true }),
  piSessionDispose: mocks.dispose,
  piSessionPrompt: mocks.prompt,
  onPiSessionEvent: () => () => undefined,
}));
vi.mock("@/agent/toolRegistryAgentTools", () => ({ getToolRegistryAgentTools: () => [] }));
vi.mock("@/services/piToolBridge", () => ({
  initPiToolBridge: mocks.ready,
  registerPiToolSessionContext: vi.fn(),
  unregisterPiToolSessionContext: vi.fn(),
}));
vi.mock("@/services/piLLM", () => ({ toPiChatMessages: () => ({}) }));
vi.mock("../chatDatabase", () => ({ getChatDatabase: () => "test" }));
vi.mock("@/utils/resouce", () => ({ remoteResourceToLocal: mocks.download }));

import { runPiAgent, type PiAgentRunOptions } from "../piAgentRunner";

const options: Pick<PiAgentRunOptions, "provider" | "model"> = {
  provider: {
    id: "p",
    name: "测试",
    baseUrl: "https://example.test",
    apiKey: "",
    api: "openai-completions",
    models: [],
  },
  model: { id: "m", reasoning: false, input: ["text"] },
};
afterEach(() => vi.clearAllMocks());

describe("一次性 pi 运行的附件准备", () => {
  it("准备远程文件期间取消，文件返回后仍不启动模型和工具", async () => {
    let complete!: (path: string) => void;
    mocks.download.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          complete = resolve;
        })
    );
    const handle = runPiAgent({
      ...options,
      messages: [
        {
          role: Role.User,
          content: [{ type: "file", file: "https://example.test/a.pdf", fileName: "a.pdf" }],
        },
      ],
    });
    await vi.waitFor(() => expect(mocks.download).toHaveBeenCalled());
    handle.abort();
    complete("/cached/a.pdf");
    expect(await handle.result).toMatchObject({ ok: false, aborted: true });
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("原生输入钩子处理完输入但没有模型运行时，完成回执直接结束任务", async () => {
    mocks.prompt.mockResolvedValueOnce({ ok: true });
    const handle = runPiAgent({ ...options, messages: [{ role: Role.User, content: "handled" }] });
    expect(await handle.result).toMatchObject({ ok: true, aborted: false });
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("等待窗口装配入口期间取消，不再创建原生容器", async () => {
    const ready = Promise.withResolvers<void>();
    mocks.ready.mockReturnValueOnce(ready.promise);
    const handle = runPiAgent({
      ...options,
      messages: [{ role: Role.User, content: "cancel-before-create" }],
    });
    handle.abort();
    ready.resolve();
    expect(await handle.result).toMatchObject({ ok: false, aborted: true });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.dispose).not.toHaveBeenCalled();
  });
});
