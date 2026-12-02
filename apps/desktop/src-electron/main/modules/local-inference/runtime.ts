/**
 * 本地推理服务（node-llama-cpp）
 *
 * 替代原 Python Server 的本地推理职责：
 * - embed_texts：BGE-M3 GGUF 向量化
 *
 * 语义与 Python 侧保持一致：模型懒加载、路径/设备变化时重建。
 */

import path from "node:path";
import { availableParallelism } from "node:os";
import type { Llama, LlamaModel, LlamaEmbeddingContext } from "node-llama-cpp";
import { averageNormalized, toEmbeddingWindows } from "./embedding-input";
import type { DevicePolicy, EmbedTextsResult, EmbeddingHealth } from "./protocol";
import type { PerfInput } from "../../../../shared/perf-diagnostics";

// 为界面、数据库和其它后台任务保留 CPU 余量。
const inferenceThreads = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
const contextOptions = { threads: inferenceThreads, contextSize: 512, batchSize: 512 };
const CONTEXT_RECYCLE_IDLE_MS = 5_000;
const CONTEXT_RECYCLE_MIN_TOKENS = 128;
const CONTEXT_REWARM_TEXT = "__tau_search_warmup__";

/** 串行化推理调用，避免并发使用同一 context */
class PromiseQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

interface LoadedModel {
  model: LlamaModel;
  modelPath: string;
  device: string;
}

abstract class LlamaRuntimeBase {
  constructor(private report?: (input: PerfInput) => void) {}
  private diagnosticFailure = false;
  protected llama: Llama | null = null;
  protected llamaModule: typeof import("node-llama-cpp") | null = null;
  protected loaded: LoadedModel | null = null;
  protected queue = new PromiseQueue();

  protected async stage<T>(
    label: string,
    run: () => Promise<T>,
    values?: Record<string, number>
  ): Promise<T> {
    const emit = (event: Omit<PerfInput, "t">) => {
      try {
        this.report?.({
          ...event,
          t: Date.now(),
          context: {
            backend: this.loaded?.device === "cpu" ? "cpu" : this.llama?.gpu || "cpu",
          },
        });
      } catch {
        if (!this.diagnosticFailure) console.warn("[local-inference] 诊断事件发送失败");
        this.diagnosticFailure = true;
      }
    };
    const started = performance.now();
    emit({ kind: "stage-start", label, values });
    try {
      const result = await run();
      emit({ kind: "stage", label, values, ms: performance.now() - started, status: "ok" });
      return result;
    } catch (error) {
      emit({ kind: "stage", label, values, ms: performance.now() - started, status: "error" });
      throw error;
    }
  }

  protected async getLlamaInstance(): Promise<Llama> {
    if (!this.llamaModule) {
      // node-llama-cpp 为 ESM-only，CJS 子进程产物必须动态 import。
      this.llamaModule = await this.stage("inference.module-load", () => import("node-llama-cpp"));
    }
    if (!this.llama) {
      const module = this.llamaModule;
      this.llama = await this.stage(
        "inference.backend-init",
        () => module.getLlama({ maxThreads: inferenceThreads }),
        { threads: inferenceThreads }
      );
    }
    return this.llama;
  }

  protected resolveDeviceString(): string {
    return this.llama?.gpu ? "gpu" : "cpu";
  }

  protected async ensureLoaded(
    modelPath: string,
    devicePolicy: DevicePolicy
  ): Promise<LoadedModel> {
    const llama = await this.getLlamaInstance();
    const device = devicePolicy === "cpu" ? "cpu" : this.resolveDeviceString();

    if (this.loaded && this.loaded.modelPath === modelPath && this.loaded.device === device) {
      return this.loaded;
    }

    await this.unload();
    const model = await this.stage("inference.model-load", () =>
      llama.loadModel({
        modelPath,
        // cpu 策略下不加载 GPU 层，其余交给 llama.cpp 自动选择
        gpuLayers: devicePolicy === "cpu" ? 0 : undefined,
      })
    );
    this.loaded = { model, modelPath, device };
    return this.loaded;
  }

  async unload(): Promise<void> {
    if (this.loaded) {
      await this.loaded.model.dispose().catch(() => undefined);
      this.loaded = null;
    }
  }
}

export class EmbeddingRuntime extends LlamaRuntimeBase {
  private context: LlamaEmbeddingContext | null = null;
  private dimensions = 0;
  private contextTokens = 0;
  private pendingRequests = 0;
  private recycleTimer: ReturnType<typeof setTimeout> | undefined;

  private run<T>(task: () => Promise<T>): Promise<T> {
    this.pendingRequests++;
    this.clearRecycleTimer();
    return this.queue.run(task).finally(() => {
      this.pendingRequests--;
      this.scheduleContextRecycle();
    });
  }

  private clearRecycleTimer() {
    clearTimeout(this.recycleTimer);
    this.recycleTimer = undefined;
  }

  private scheduleContextRecycle() {
    this.clearRecycleTimer();
    const context = this.context;
    const model = this.loaded?.model;
    if (
      this.pendingRequests ||
      !context ||
      !model ||
      this.contextTokens < CONTEXT_RECYCLE_MIN_TOKENS
    )
      return;

    // 长输入留下的原生工作区不会自行缩小；空闲后替换 context，模型权重保持常驻。
    this.recycleTimer = setTimeout(() => {
      this.recycleTimer = undefined;
      void this.queue
        .run(async () => {
          if (this.pendingRequests || this.context !== context || this.loaded?.model !== model)
            return;
          let replacement: LlamaEmbeddingContext | undefined;
          try {
            replacement = await this.stage("inference.context-recycle", () =>
              model.createEmbeddingContext(contextOptions)
            );
            const bos = model.tokens.shouldPrependBosToken ? model.tokens.bos : null;
            const [tokens] = toEmbeddingWindows(model.tokenize(CONTEXT_REWARM_TEXT), bos);
            const warming = replacement;
            await this.stage("inference.recycle-warmup", () =>
              warming.getEmbeddingFor(tokens ?? CONTEXT_REWARM_TEXT)
            );
            if (this.context !== context || this.loaded?.model !== model) return;
            this.context = replacement;
            this.contextTokens = 0;
            replacement = undefined;
            await context.dispose();
          } finally {
            await replacement?.dispose();
          }
        })
        .catch(error => console.warn("[local-inference] 推理上下文回收失败", error));
    }, CONTEXT_RECYCLE_IDLE_MS);
    this.recycleTimer.unref();
  }

  async embed(
    texts: string[],
    modelPath: string,
    devicePolicy: DevicePolicy
  ): Promise<EmbedTextsResult> {
    if (!texts.length) {
      return {
        embeddings: [],
        dimensions: this.dimensions,
        device: this.loaded?.device || "cpu",
      };
    }

    return this.run(async () => {
      const { model } = await this.ensureLoaded(modelPath, devicePolicy);

      if (!this.context) {
        this.context = await this.stage("inference.context-create", () =>
          model.createEmbeddingContext(contextOptions)
        );
      }

      const context = this.context;
      // 手动补 <s> 并按窗口嵌入，原因见 embedding-input.ts
      const bos = model.tokens.shouldPrependBosToken ? model.tokens.bos : null;
      const embeddings: number[][] = [];
      for (const text of texts) {
        const windows = await this.stage(
          "inference.tokenize",
          async () => toEmbeddingWindows(model.tokenize(text), bos),
          { inputCount: text.length }
        );
        if (windows.length === 0) {
          embeddings.push(
            Array.from(
              (await this.stage("inference.execute", () => context.getEmbeddingFor(text))).vector
            )
          );
          continue;
        }
        const vectors: number[][] = [];
        await this.stage(
          "inference.execute",
          async () => {
            for (const window of windows) {
              this.contextTokens = Math.max(this.contextTokens, window.length);
              vectors.push(Array.from((await context.getEmbeddingFor(window)).vector));
            }
          },
          {
            windowCount: windows.length,
            tokenCount: windows.reduce((sum, window) => sum + window.length, 0),
          }
        );
        embeddings.push(averageNormalized(vectors));
      }

      if (!this.dimensions && embeddings.length) {
        this.dimensions = embeddings[0].length;
      }
      return {
        embeddings,
        dimensions: this.dimensions,
        device: this.loaded?.device || "cpu",
      };
    });
  }

  health(): EmbeddingHealth {
    return {
      loaded: !!this.loaded,
      model_path: this.loaded?.modelPath,
      model_name: this.loaded ? this.loaded.modelPath.split(path.sep).slice(-2)[0] : undefined,
      device: this.loaded?.device || "cpu",
      dimensions: this.dimensions,
    };
  }

  async unload(): Promise<void> {
    this.clearRecycleTimer();
    const context = this.context;
    this.context = null;
    this.contextTokens = 0;
    this.dimensions = 0;
    await this.stage("inference.unload", async () => {
      await context?.dispose();
      await super.unload();
    });
  }

  /** 仅确保模型已加载（预热，同时建立 embedding context） */
  async warmup(modelPath: string, devicePolicy: DevicePolicy): Promise<void> {
    await this.run(async () => {
      const { model } = await this.ensureLoaded(modelPath, devicePolicy);
      if (!this.context) {
        this.context = await this.stage("inference.context-create", () =>
          model.createEmbeddingContext(contextOptions)
        );
      }
    });
  }
}
