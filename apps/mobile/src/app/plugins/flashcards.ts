import {
  validateMobileFlashcard,
  validateMobileFlashcardDraft,
} from "../../features/flashcard/validateDraft";
import { invoke } from "@tauri-apps/api/core";
import {
  PluginPermissionError,
  type PluginContext,
  type PluginCreatedFlashcard,
  type PluginFlashcardCreateOptions,
  type PluginFlashcardCreateResult,
  type PluginFlashcardDraft,
  type PluginFlashcardReference,
} from "@tau/plugins";
import { assertContentNodes } from "@tau/plugins/content-input";
import type { FlashcardsAdapter } from "@tau/plugins/host";
import type { MobileDataAdapter } from "./data";
import type { Navigator } from "../../router/navigatorTypes";
import type { Flashcard, FlashcardDeck } from "../../features/flashcard/types";
import { mobileImportFromMarkdown, mobileMarkdown } from "../../services/editorMarkdown";
import {
  mergeFlashcardDataPreservingSrs,
  type AiFlashcardGenerationOptions,
} from "@tau/shared/flashcard-generation";
import {
  buildMobileFlashcardPrompt,
  parseMobileFlashcardResponse,
  type MobileFlashcardDraft,
} from "../../features/flashcard/generation";

export interface MobileFlashcardRequest {
  id: number;
  options: PluginFlashcardCreateOptions;
  signal: AbortSignal;
  prepare(): Promise<import("slate").Descendant[]>;
  generate(
    content: string,
    genOptions?: AiFlashcardGenerationOptions
  ): Promise<MobileFlashcardDraft[]>;
  save(input: PluginFlashcardDraft & { deckId: number }): Promise<void>;
  saveMany(inputs: Array<PluginFlashcardDraft & { deckId: number }>): Promise<void>;
  merge(cardId: number, draft: PluginFlashcardDraft): Promise<void>;
  createDeck(input: {
    name: string;
    description?: string;
    emoji?: string;
    coverColor?: string;
  }): Promise<{ id: number }>;
  close(): void;
  dismiss(): void;
  complete(): void;
}
let sequence = 0;

export function createMobileFlashcards(
  database: string,
  token: string,
  data: MobileDataAdapter,
  navigator: Pick<Navigator, "push">,
  changed: () => void
) {
  let disposed = false;
  const lifetime = new AbortController();
  let current: MobileFlashcardRequest | null = null;
  let abortPending: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(listener => listener());
  const check = (context: PluginContext) => {
    context.signal.throwIfAborted();
    if (disposed || context.workspaceId !== database) throw new Error("插件闪卡会话已失效");
  };
  const call = async <T>(
    context: PluginContext,
    method: string,
    payload: unknown = {}
  ): Promise<T> => {
    check(context);
    const result = await invoke<T>("plugin_flashcards", {
      database,
      token,
      pluginId: context.pluginId,
      method,
      payload,
    });
    check(context);
    return result;
  };
  const writePermission = async (context: PluginContext) => {
    check(context);
    if ((await context.permissions.query("flashcards:write")) !== "granted")
      throw new PluginPermissionError("flashcards:write", "denied");
    check(context);
  };
  const references = async (context: PluginContext, values: PluginFlashcardReference[] = []) => {
    if (!Array.isArray(values)) throw new Error("闪卡参考资料无效");
    const result = [];
    for (const value of values) {
      if (!value || typeof value.title !== "string" || !value.title.trim())
        throw new Error("参考资料标题不能为空");
      if (value.refType === "content") {
        const match = /^(\d+):(\d+)$/.exec(value.contentRef);
        if (
          !match ||
          !Number.isSafeInteger(Number(match[1])) ||
          !Number.isSafeInteger(Number(match[2]))
        )
          throw new Error("参考正文身份无效");
        if (!(await context.content.read(value.contentRef, { format: "nodes" })))
          throw new Error("参考正文不存在");
        check(context);
        result.push({
          refType: "content" as const,
          contentId: Number(match[1]),
          contentCreatedAt: Number(match[2]),
          title: value.title,
        });
      } else if (value.refType === "custom") {
        assertContentNodes(value.customContent);
        const prepared = await data.prepareContent(context, {
          nodes: value.customContent,
          contracts: value.contracts,
        });
        check(context);
        result.push({
          refType: "custom" as const,
          customContent: prepared.nodes,
          contracts: prepared.contracts,
          count: prepared.count,
          title: value.title,
        });
      } else throw new Error("参考资料类型无效");
    }
    return result;
  };
  const createBatch = async (
    context: PluginContext,
    inputs: Array<PluginFlashcardDraft & { deckId: number }>,
    manualGuard?: () => void
  ): Promise<PluginCreatedFlashcard[]> => {
    check(context);
    const prepared: Array<
      Omit<PluginFlashcardDraft, "references"> & {
        deckId: number;
        references: Awaited<ReturnType<typeof references>>;
      }
    > = [];
    for (const input of inputs) {
      validateMobileFlashcard(input);
      prepared.push({ ...input, references: await references(context, input.references) });
    }
    if (manualGuard) manualGuard();
    else await writePermission(context);
    const created =
      prepared.length === 1
        ? [await call<Flashcard>(context, "createCard", prepared[0])]
        : await call<Flashcard[]>(context, "createCards", prepared);
    changed();
    return created.map((card, index) => {
      const resolved = prepared[index].references;
      const savedReferences: PluginFlashcardReference[] = resolved.map(reference =>
        reference.refType === "custom"
          ? {
              refType: "custom",
              customContent: reference.customContent,
              contracts: reference.contracts,
              title: reference.title.trim(),
            }
          : {
              refType: "content",
              contentRef: `${reference.contentId}:${reference.contentCreatedAt}`,
              title: reference.title.trim(),
            }
      );
      return {
        id: card.id,
        deckId: card.deckId,
        type: card.type,
        prompt: card.prompt as PluginFlashcardDraft["prompt"],
        detail: card.detail as PluginFlashcardDraft["detail"],
        data: card.data,
        tags: card.tags,
        difficulty: card.difficulty,
        references: savedReferences,
      };
    });
  };
  const create = async (context: PluginContext, input: PluginFlashcardDraft & { deckId: number }) =>
    (await createBatch(context, [input]))[0];
  const generate = async (
    context: PluginContext,
    options: Omit<PluginFlashcardCreateOptions, "mode" | "deckId">,
    callerSignal?: AbortSignal,
    genOptions?: AiFlashcardGenerationOptions
  ): Promise<MobileFlashcardDraft[]> => {
    check(context);
    options = structuredClone(options);
    const signal = AbortSignal.any([
      lifetime.signal,
      context.signal,
      ...(callerSignal ? [callerSignal] : []),
    ]);
    const content =
      typeof options.content === "string"
        ? await mobileImportFromMarkdown(options.content)
        : (options.content ?? []);
    assertContentNodes(content);
    const markdown = mobileMarkdown.getMarkdown(content);
    if (!markdown.trim()) throw new Error("AI 制卡内容不能为空");
    const source = options.references ?? [
      {
        refType: "custom" as const,
        customContent: content,
        title: options.title?.trim() || "参考资料",
      },
    ];
    await references(context, source);
    signal.throwIfAborted();
    const ai = await context.ai.requestCapability("flashcardGeneration");
    signal.throwIfAborted();
    const result = await ai.chat({
      signal,
      messages: [
        { role: "system", content: buildMobileFlashcardPrompt(genOptions) },
        { role: "user", content: `请从以下资料生成闪卡：\n\n${markdown}` },
      ],
    });
    signal.throwIfAborted();
    check(context);
    const drafts = parseMobileFlashcardResponse(result.text);
    for (const draft of drafts) validateMobileFlashcardDraft(draft);
    return drafts.map(draft => ({ ...draft, references: source }));
  };
  const adapter: FlashcardsAdapter = {
    async listDecks(context) {
      return (await call<FlashcardDeck[]>(context, "listDecks")).map(
        ({ id, name, description, emoji }) => ({ id, name, description, emoji })
      );
    },
    async createDeck(context, input) {
      if (typeof input?.name !== "string" || !input.name.trim())
        throw new Error("卡组名称不能为空");
      for (const field of [input.description, input.emoji])
        if (field !== undefined && typeof field !== "string") throw new Error("卡组信息无效");
      await writePermission(context);
      const { id, name, description, emoji } = await call<FlashcardDeck>(context, "createDeck", {
        name: input.name.trim(),
        description: input.description,
        emoji: input.emoji,
      });
      changed();
      return { id, name, description, emoji };
    },
    createCard: (context, input) => create(context, input),
    openCreate(context, options = {}) {
      if (!globalThis.navigator?.userActivation?.isActive)
        throw new Error("只能在用户点击或按键后打开建卡");
      check(context);
      if (options.mode !== undefined && !["manual", "ai"].includes(options.mode))
        throw new Error("建卡模式无效");
      if (options.title !== undefined && typeof options.title !== "string")
        throw new Error("建卡标题无效");
      if (
        options.deckId !== undefined &&
        (!Number.isSafeInteger(options.deckId) || options.deckId <= 0)
      )
        throw new Error("卡组编号无效");
      if (current) throw new Error("请先完成或关闭当前建卡流程");
      options = structuredClone(options);
      return new Promise<PluginFlashcardCreateResult>((resolve, reject) => {
        const controller = new AbortController();
        const cards: PluginCreatedFlashcard[] = [];
        let saving = false;
        let generating = false;
        let initialReferences = options.references;
        let prepared: Promise<import("slate").Descendant[]> | undefined;
        const guard = () => {
          check(context);
          controller.signal.throwIfAborted();
          if (current !== request) throw new Error("建卡请求已失效");
        };
        const finish = (status: PluginFlashcardCreateResult["status"]) => {
          if (controller.signal.aborted) return;
          controller.abort();
          context.signal.removeEventListener("abort", abort);
          current = null;
          abortPending = undefined;
          emit();
          resolve({ status, cards });
        };
        const abort = () => finish("cancelled");
        const request: MobileFlashcardRequest = {
          id: ++sequence,
          options,
          signal: controller.signal,
          prepare() {
            guard();
            prepared ??= (async () => {
              const content =
                typeof options.content === "string"
                  ? await mobileImportFromMarkdown(options.content)
                  : options.content;
              if (content !== undefined) assertContentNodes(content);
              if (options.references === undefined && content?.length)
                initialReferences = [
                  {
                    refType: "custom",
                    customContent: content,
                    title: options.title?.trim() || "参考资料",
                  },
                ];
              await references(context, initialReferences);
              guard();
              return content ?? [];
            })().catch(error => {
              prepared = undefined;
              throw error;
            });
            return prepared;
          },
          async generate(content, genOptions) {
            guard();
            if (options.mode !== "ai") throw new Error("当前不是 AI 制卡流程");
            if (generating || saving) throw new Error("正在处理，请稍候");
            generating = true;
            try {
              await request.prepare();
              const drafts = await generate(
                context,
                {
                  content,
                  title: options.title,
                  references: options.references,
                },
                controller.signal,
                genOptions
              );
              guard();
              initialReferences = drafts[0].references;
              return drafts;
            } finally {
              generating = false;
            }
          },
          save(input) {
            return request.saveMany([input]);
          },
          async saveMany(inputs) {
            guard();
            if (saving) throw new Error("正在保存，请稍候");
            saving = true;
            try {
              await request.prepare();
              const created = await createBatch(
                context,
                inputs.map(input => ({ ...input, references: initialReferences })),
                guard
              );
              guard();
              cards.push(...created);
            } finally {
              saving = false;
            }
          },
          async merge(cardId, draft) {
            guard();
            if (saving) throw new Error("正在保存，请稍候");
            saving = true;
            try {
              const existing = await call<Flashcard | null>(context, "getCard", cardId);
              guard();
              if (!existing) throw new Error("闪卡不存在或已删除");
              const merged = mergeFlashcardDataPreservingSrs(
                { ...existing.data },
                { ...draft.data },
                existing.tags,
                draft.tags ?? []
              );
              guard();
              await call<Flashcard>(context, "updateCard", {
                id: cardId,
                data: merged.data,
                tags: merged.tags,
              });
              guard();
              changed();
            } finally {
              saving = false;
            }
          },
          async createDeck(input) {
            guard();
            if (saving) throw new Error("正在保存，请稍候");
            if (!input.name.trim()) throw new Error("卡组名称不能为空");
            saving = true;
            try {
              const deck = await call<FlashcardDeck>(context, "createDeck", {
                ...input,
                name: input.name.trim(),
              });
              guard();
              changed();
              return { id: deck.id };
            } finally {
              saving = false;
            }
          },
          close: () => {
            if (!saving) finish("cancelled");
          },
          dismiss: abort,
          complete: () => {
            guard();
            if (!saving) finish("completed");
          },
        };
        current = request;
        abortPending = abort;
        context.signal.addEventListener("abort", abort, { once: true });
        emit();
        try {
          navigator.push("pluginFlashcardCreate", { requestId: request.id });
        } catch (error) {
          reject(error);
          abort();
        }
      });
    },
    generate,
    async generateAndSave(context, options) {
      check(context);
      options = structuredClone(options);
      if (!Number.isSafeInteger(options.deckId) || options.deckId <= 0)
        throw new Error("卡组编号无效");
      const drafts = await generate(context, options);
      const cards: PluginCreatedFlashcard[] = [];
      const failed: { index: number; message: string }[] = [];
      for (const [index, draft] of drafts.entries()) {
        check(context);
        try {
          cards.push(await create(context, { ...draft, deckId: options.deckId }));
        } catch (error) {
          check(context);
          if (error instanceof PluginPermissionError) throw error;
          failed.push({ index, message: error instanceof Error ? error.message : "保存闪卡失败" });
        }
      }
      return { cards, failed };
    },
  };
  return {
    adapter,
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      lifetime.abort();
      abortPending?.();
      listeners.clear();
    },
  };
}
export type MobileFlashcards = ReturnType<typeof createMobileFlashcards>;
