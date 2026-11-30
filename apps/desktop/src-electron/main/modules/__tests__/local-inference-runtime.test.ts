// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmbeddingRuntime } from "../local-inference/runtime";

const mocks = vi.hoisted(() => ({ getLlama: vi.fn(), loadModel: vi.fn(), cores: vi.fn(() => 12) }));
vi.mock("node-llama-cpp", () => ({ getLlama: mocks.getLlama }));
vi.mock("node:os", () => ({ availableParallelism: mocks.cores }));

function model(vector: number[]) {
  const context = {
    getEmbeddingFor: vi.fn(async () => ({ vector })),
    dispose: vi.fn<() => Promise<void>>(async () => undefined),
  };
  return {
    context,
    tokens: { shouldPrependBosToken: true, bos: 0 },
    tokenize: vi.fn<(text: string) => number[]>(() => Array.from({ length: 960 }, (_, i) => i + 1)),
    createEmbeddingContext: vi.fn(async () => context),
    dispose: vi.fn<() => Promise<void>>(async () => undefined),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.getLlama.mockResolvedValue({ gpu: false, loadModel: mocks.loadModel });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("隔离进程中的嵌入运行时", () => {
  it("原生推理的诊断包含阶段与实际后端，不携带正文或模型路径", async () => {
    const loaded = model([1, 0]);
    mocks.loadModel.mockResolvedValue(loaded);
    const events: unknown[] = [];
    const runtime = new EmbeddingRuntime(event => events.push(event));
    await runtime.embed(["private-body"], "/private/model.gguf", "cpu");
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "stage-start", label: "inference.model-load" }),
        expect.objectContaining({
          kind: "stage",
          label: "inference.execute",
          status: "ok",
          context: { backend: "cpu" },
        }),
      ])
    );
    expect(JSON.stringify(events)).not.toContain("private");
    await runtime.unload();
  });
  it("限制线程与上下文，保留补 BOS、480 token 分窗和归一化算法", async () => {
    const loaded = model([3, 4]);
    mocks.loadModel.mockResolvedValue(loaded);
    const runtime = new EmbeddingRuntime();
    const result = await runtime.embed(["长文本"], "a.gguf", "cpu");
    expect(mocks.getLlama).toHaveBeenCalledWith({ maxThreads: 4 });
    expect(loaded.createEmbeddingContext).toHaveBeenCalledWith({
      threads: 4,
      contextSize: 512,
      batchSize: 512,
    });
    expect(loaded.context.getEmbeddingFor).toHaveBeenCalledTimes(2);
    for (const call of loaded.context.getEmbeddingFor.mock.calls) {
      const tokens = (call as unknown as [number[]])[0];
      expect(tokens).toHaveLength(481);
      expect(tokens[0]).toBe(0);
    }
    expect(result.embeddings[0][0]).toBeCloseTo(0.6);
    expect(result.embeddings[0][1]).toBeCloseTo(0.8);
    await runtime.warmup("a.gguf", "cpu");
    expect(mocks.loadModel).toHaveBeenCalledOnce();
    expect(loaded.createEmbeddingContext).toHaveBeenCalledOnce();
  });

  it("切换模型必须等待旧 context 释放，并重置向量维度", async () => {
    const first = model([1, 0]);
    const second = model([1, 0, 0]);
    mocks.loadModel.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const runtime = new EmbeddingRuntime();
    await runtime.embed(["一"], "a.gguf", "cpu");
    let release!: () => void;
    first.context.dispose.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          release = resolve;
        })
    );
    const switched = runtime.embed(["二"], "b.gguf", "cpu");
    await vi.waitFor(() => expect(first.context.dispose).toHaveBeenCalledOnce());
    expect(first.dispose).not.toHaveBeenCalled();
    expect(mocks.loadModel).toHaveBeenCalledOnce();
    release();
    expect((await switched).dimensions).toBe(3);
    expect(first.dispose).toHaveBeenCalledOnce();
  });

  it("长文本空闲后保留模型，新上下文预热完成前搜索等待且旧上下文仍可用", async () => {
    const loaded = model([3, 4]);
    const replacement = model([3, 4]).context;
    loaded.tokenize.mockImplementation(text =>
      Array.from({ length: text === "长文本" ? 480 : 5 }, (_, i) => i + 1)
    );
    loaded.createEmbeddingContext
      .mockResolvedValueOnce(loaded.context)
      .mockResolvedValue(replacement);
    mocks.loadModel.mockResolvedValue(loaded);
    const runtime = new EmbeddingRuntime();
    const original = await runtime.embed(["长文本"], "a.gguf", "cpu");
    let finishWarmup!: () => void;
    replacement.getEmbeddingFor.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishWarmup = () => resolve({ vector: [3, 4] });
        })
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(loaded.context.dispose).not.toHaveBeenCalled();
    let completed = false;
    const query = runtime.embed(["搜索"], "a.gguf", "cpu").then(result => {
      completed = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(completed).toBe(false);
    finishWarmup();
    await expect(query).resolves.toEqual(original);
    expect(runtime.health()).toMatchObject({ loaded: true, dimensions: 2 });
    expect(loaded.context.dispose).toHaveBeenCalledOnce();
    expect(loaded.dispose).not.toHaveBeenCalled();
    expect(mocks.loadModel).toHaveBeenCalledOnce();
    await runtime.unload();
  });

  it("连续索引与在途推理期间不回收，最后一条完成后才开始计算空闲时间", async () => {
    const loaded = model([1, 0]);
    const replacement = model([1, 0]).context;
    loaded.createEmbeddingContext
      .mockResolvedValueOnce(loaded.context)
      .mockResolvedValue(replacement);
    mocks.loadModel.mockResolvedValue(loaded);
    const runtime = new EmbeddingRuntime();
    await runtime.embed(["第一条"], "a.gguf", "cpu");
    await vi.advanceTimersByTimeAsync(4_900);
    let complete!: () => void;
    loaded.context.getEmbeddingFor.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          complete = () => resolve({ vector: [1, 0] });
        })
    );
    const next = runtime.embed(["下一条"], "a.gguf", "cpu");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loaded.context.dispose).not.toHaveBeenCalled();
    complete();
    await next;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(loaded.context.dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(loaded.context.dispose).toHaveBeenCalledOnce();
    await expect(runtime.embed(["搜索"], "a.gguf", "cpu")).resolves.toMatchObject({
      dimensions: 2,
    });
    expect(mocks.loadModel).toHaveBeenCalledOnce();
    await runtime.unload();
  });

  it.each(["create", "warmup"])(
    "上下文%s失败时保留原上下文，后续搜索不重新加载模型",
    async failure => {
      const loaded = model([1, 0]);
      const replacement = model([1, 0]).context;
      loaded.tokenize.mockImplementation(text =>
        Array.from({ length: text === "长文本" ? 480 : 5 }, (_, i) => i + 1)
      );
      loaded.createEmbeddingContext.mockResolvedValueOnce(loaded.context);
      const error = new Error("工作区不可用");
      if (failure === "create") loaded.createEmbeddingContext.mockRejectedValueOnce(error);
      else {
        loaded.createEmbeddingContext.mockResolvedValueOnce(replacement);
        replacement.getEmbeddingFor.mockRejectedValueOnce(error);
      }
      const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mocks.loadModel.mockResolvedValue(loaded);
      const runtime = new EmbeddingRuntime();
      const original = await runtime.embed(["长文本"], "a.gguf", "cpu");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(loaded.context.dispose).not.toHaveBeenCalled();
      await expect(runtime.embed(["搜索"], "a.gguf", "cpu")).resolves.toEqual(original);
      expect(warning).toHaveBeenCalledWith(expect.any(String), error);
      expect(mocks.loadModel).toHaveBeenCalledOnce();
      if (failure === "warmup") expect(replacement.dispose).toHaveBeenCalledOnce();
      await runtime.unload();
    }
  );

  it("卸载中迟到的上下文预热不会复活旧模型或污染下一次加载", async () => {
    const first = model([1, 0]);
    const replacement = model([1, 0]).context;
    const second = model([0, 0, 1]);
    first.createEmbeddingContext
      .mockResolvedValueOnce(first.context)
      .mockResolvedValue(replacement);
    mocks.loadModel.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const runtime = new EmbeddingRuntime();
    await runtime.embed(["长文本"], "a.gguf", "cpu");
    let finishWarmup!: () => void;
    replacement.getEmbeddingFor.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishWarmup = () => resolve({ vector: [1, 0] });
        })
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await runtime.unload();
    finishWarmup();
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.health()).toMatchObject({ loaded: false, dimensions: 0 });
    expect(replacement.dispose).toHaveBeenCalledOnce();
    await expect(runtime.embed(["新模型"], "b.gguf", "cpu")).resolves.toMatchObject({
      dimensions: 3,
    });
    await runtime.unload();
  });

  it("只有短查询时保持预热上下文，空闲也不反复重建", async () => {
    const loaded = model([1, 0]);
    loaded.tokenize.mockReturnValue([1, 2]);
    mocks.loadModel.mockResolvedValue(loaded);
    const runtime = new EmbeddingRuntime();
    const original = await runtime.embed(["搜索"], "a.gguf", "cpu");
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(runtime.embed(["搜索"], "a.gguf", "cpu")).resolves.toEqual(original);
    expect(loaded.context.dispose).not.toHaveBeenCalled();
    expect(loaded.createEmbeddingContext).toHaveBeenCalledOnce();
    await runtime.unload();
  });
});
