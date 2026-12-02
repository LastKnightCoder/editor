import * as Y from "yjs";
import {
  NODE_DOCUMENT_MAX_BYTES,
  CollaborationError,
  bytesToBase64,
  base64ToBytes,
  readDocumentIdentity,
  readNodeDocument,
  contentProjectionsEqual,
  validateNodeDocument,
  materializeContentInitialState,
  assertContentInitialProjection,
  type ContentInitialState,
  type ContentNode,
  type NodeDocumentIdentity,
  type ContentDocumentIntent,
  type SourceBinding,
} from "@tau/collaboration";
import {
  canonicalContractJson,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { mapNodeResources } from "@tau/db-schema/content-resources";
import type { ContentDetailResponse } from "../types";
import type { ContentWriteContext } from "./content-write-context";

export interface ContentDocumentStateWrite {
  title: string;
  expectedTitle?: string | null;
  state: string;
  hash: string;
  expectedHash?: string;
  intentWatermark?: string;
  intentHistory?: { id: string; hash: string; checkpoint: boolean; state: string }[];
  initialState?: { id: string; state: string; hash: string };
}

export interface ContentDocumentStateResponse {
  state: string;
  hash: string;
  projectionRevision: string;
  intents?: ContentDocumentIntent[];
  initial?: ContentDocumentIntent;
}

export type ContentStateReadResponse = ContentDocumentStateResponse | ContentInitialState;

export const observedContentStateHash = (state?: ContentDocumentStateResponse | null) =>
  state?.initial ? undefined : state?.hash;

export async function normalizeContentStateRead(
  value: ContentStateReadResponse | null,
  source: { sourceId: string; documentId: string }
): Promise<ContentDocumentStateResponse | null> {
  if (!value || "state" in value) return value;
  const initial = await materializeContentInitialState(source, value);
  return { ...initial, state: bytesToBase64(initial.state) };
}

export interface PreparedContentSnapshot {
  contentId: number;
  content: ContentNode[];
  contracts: ContentContractDictionary;
  expectedRevision: string;
  expectedDocumentId: string;
  expectedSourceId: string;
  documentState: ContentDocumentStateWrite;
}

export interface ContentInitialMetadata {
  baselineId: string;
  epoch: number;
  source?: SourceBinding;
}

const conflict = (message: string) =>
  new CollaborationError("CONTENT_STATE_CONFLICT", message, 409);

export class ContentSaveSnapshot {
  private prepared?: Promise<PreparedContentSnapshot>;

  private constructor(
    private readonly state: Uint8Array<ArrayBuffer>,
    private readonly identity: NodeDocumentIdentity,
    private readonly head: {
      contentId: number;
      revision: string;
      documentId: string;
      sourceId: string;
      hash?: string;
      title: string | null;
    },
    private readonly paths: ReadonlyMap<string, string>,
    readonly context: ContentWriteContext,
    private readonly base?: ContentDocumentStateResponse,
    private readonly requiredState?: Uint8Array
  ) {}

  static capture(
    doc: Y.Doc,
    source: Pick<
      ContentDetailResponse,
      "contentId" | "revision" | "documentId" | "librarySourceId" | "stateHash" | "documentTitle"
    > &
      Partial<Pick<ContentDetailResponse, "createTime">>,
    context: ContentWriteContext,
    options: {
      paths?: ReadonlyMap<string, string>;
      base?: ContentDocumentStateResponse;
      initialMetadata?: ContentInitialMetadata;
    } = {}
  ): ContentSaveSnapshot {
    if (
      !Number.isSafeInteger(source.contentId) ||
      source.contentId <= 0 ||
      !source.revision ||
      !source.documentId ||
      !source.librarySourceId
    )
      throw conflict("正文保存缺少观察到的来源与修订");
    if ((source.stateHash ?? undefined) !== observedContentStateHash(options.base))
      throw conflict("正文候选缺少已观察检查点的原始结构");
    if (options.base && options.base.projectionRevision !== source.revision)
      throw conflict("正文检查点与观察投影尚未对齐，不能覆盖待处理冷写");
    const identity = readDocumentIdentity(doc);
    if (!options.base && identity.documentId !== source.documentId) {
      const initial = options.initialMetadata,
        binding = initial?.source;
      if (
        !initial ||
        !Number.isSafeInteger(source.createTime) ||
        initial.baselineId !== identity.baselineId ||
        initial.epoch !== identity.epoch ||
        binding?.contentId !== source.contentId ||
        binding.contentDocumentId !== source.documentId ||
        binding.librarySourceId !== source.librarySourceId ||
        binding.contentCreatedAt !== source.createTime ||
        binding.projectionRevision !== source.revision
      )
        throw conflict("正文初始结构与稳定身份不一致");
    }
    if (
      !options.base &&
      source.documentTitle !== undefined &&
      (source.documentTitle ?? "") !== doc.getText("title").toString()
    )
      throw conflict("正文初始标题与主库不一致，不能覆盖原改名");
    const state = Uint8Array.from(Y.encodeStateAsUpdate(doc));
    if (state.byteLength > NODE_DOCUMENT_MAX_BYTES) throw conflict("正文状态超过容量限制");
    return new ContentSaveSnapshot(
      state,
      identity,
      Object.freeze({
        contentId: source.contentId,
        revision: source.revision,
        documentId: source.documentId,
        sourceId: source.librarySourceId,
        hash: source.stateHash ?? undefined,
        title: source.documentTitle ?? null,
      }),
      new Map(options.paths),
      Object.freeze({ ...context }),
      options.base && Object.freeze(structuredClone(options.base))
    );
  }

  withDocument(doc: Y.Doc, paths: ReadonlyMap<string, string> = this.paths): ContentSaveSnapshot {
    const identity = readDocumentIdentity(doc);
    if (
      identity.documentId !== this.identity.documentId ||
      identity.baselineId !== this.identity.baselineId ||
      identity.epoch !== this.identity.epoch
    )
      throw conflict("正文候选基线已变化，原输入已保留");
    const state = Uint8Array.from(Y.encodeStateAsUpdate(doc));
    if (state.byteLength > NODE_DOCUMENT_MAX_BYTES) throw conflict("正文状态超过容量限制");
    return new ContentSaveSnapshot(
      state,
      identity,
      this.head,
      new Map(paths),
      this.context,
      this.base,
      this.state
    );
  }

  static async reconcile(
    source: ContentDetailResponse,
    context: ContentWriteContext,
    base: ContentDocumentStateResponse
  ): Promise<ContentSaveSnapshot> {
    const frozen = structuredClone(source),
      original = structuredClone(base);
    if (
      !Number.isSafeInteger(frozen.contentId) ||
      frozen.contentId <= 0 ||
      !frozen.documentId ||
      !frozen.librarySourceId ||
      !frozen.revision ||
      !frozen.contracts ||
      (frozen.stateHash ?? undefined) !== observedContentStateHash(original)
    )
      throw conflict("正文恢复缺少实际观察到的投影与检查点");
    if (original.initial)
      assertContentInitialProjection(
        { initial: original.initial, intents: original.intents ?? [] },
        { revision: frozen.revision, content: frozen.content, contracts: frozen.contracts }
      );
    const { reconcileContentProjection } = await import("@tau/editor-collab");
    const doc = await reconcileContentProjection(
      {
        state: base64ToBytes(original.state),
        hash: original.hash,
        projectionRevision: original.projectionRevision,
        intentBaseHash: original.initial?.baseHash,
      },
      {
        revision: frozen.revision,
        content: frozen.content as ContentNode[],
        contracts: frozen.contracts,
        title: frozen.documentTitle,
      },
      original.intents
    );
    try {
      const identity = readDocumentIdentity(doc);
      if (!frozen.documentId || !frozen.librarySourceId) throw conflict("正文来源身份尚未建立");
      return new ContentSaveSnapshot(
        Uint8Array.from(Y.encodeStateAsUpdate(doc)),
        identity,
        Object.freeze({
          contentId: frozen.contentId,
          revision: frozen.revision,
          documentId: frozen.documentId,
          sourceId: frozen.librarySourceId,
          hash: observedContentStateHash(original),
          title: frozen.documentTitle ?? null,
        }),
        new Map(),
        Object.freeze({ ...context }),
        Object.freeze(original)
      );
    } finally {
      doc.destroy();
    }
  }

  async prepare(): Promise<PreparedContentSnapshot> {
    this.prepared ??= this.validate();
    return structuredClone(await this.prepared);
  }

  async assertCommitted(detail: ContentDetailResponse): Promise<void> {
    const value = await this.prepare();
    if (
      detail.stateHash !== value.documentState.hash ||
      detail.stateIntent != null ||
      detail.contentId !== this.head.contentId ||
      detail.documentId !== this.head.documentId ||
      detail.librarySourceId !== this.head.sourceId ||
      !detail.revision ||
      !detail.contracts ||
      !Array.isArray(detail.content) ||
      (detail.documentTitle != null && detail.documentTitle !== value.documentState.title) ||
      !contentProjectionsEqual(detail.content, value.content) ||
      canonicalContractJson(detail.contracts) !== canonicalContractJson(value.contracts)
    )
      throw conflict("正文保存回执与捕获状态不一致，原输入已保留");
  }

  private async validate(): Promise<PreparedContentSnapshot> {
    const doc = new Y.Doc({ gc: false }),
      base = this.base && new Y.Doc({ gc: false });
    let intentHistory: ContentDocumentStateWrite["intentHistory"];
    try {
      Y.applyUpdate(doc, this.state);
      if (this.base && base) {
        const bytes = Uint8Array.from(base64ToBytes(this.base.state));
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          byte => byte.toString(16).padStart(2, "0")
        ).join("");
        if (
          bytes.byteLength > NODE_DOCUMENT_MAX_BYTES ||
          hash !== this.base.hash ||
          (!this.base.initial && hash !== this.head.hash)
        )
          throw conflict("正文原检查点摘要或容量不一致");
        if (this.base.initial) {
          const expected = await materializeContentInitialState(
            { sourceId: this.head.sourceId, documentId: this.head.documentId },
            { initial: this.base.initial, intents: this.base.intents ?? [] }
          );
          if (
            expected.hash !== hash ||
            expected.projectionRevision !== this.base.projectionRevision
          )
            throw conflict("正文初始化候选与耐久起点不一致");
        }
        Y.applyUpdate(base, bytes);
        await validateNodeDocument(base, undefined, undefined, { allowLocalResources: true });
        if (this.base.intents?.length) {
          const { replayContentDocumentIntents } = await import("@tau/editor-collab");
          intentHistory = (
            await replayContentDocumentIntents(
              base,
              this.base.initial?.baseHash ?? this.base.hash,
              this.base.projectionRevision,
              this.base.intents
            )
          ).map(entry => ({
            ...entry,
            state: bytesToBase64(entry.state),
          }));
        }
        await validateNodeDocument(doc, readDocumentIdentity(base), base, {
          allowLocalResources: true,
        });
        const before = Y.encodeStateAsUpdate(doc);
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
        const after = Y.encodeStateAsUpdate(doc);
        if (before.length !== after.length || before.some((byte, index) => byte !== after[index]))
          throw conflict("正文候选未包含已观察检查点，原输入已保留");
      } else
        await validateNodeDocument(doc, this.identity, undefined, { allowLocalResources: true });
      if (this.requiredState) {
        const before = Y.encodeStateAsUpdate(doc);
        Y.applyUpdate(doc, this.requiredState);
        const after = Y.encodeStateAsUpdate(doc);
        if (before.length !== after.length || before.some((byte, index) => byte !== after[index]))
          throw conflict("正文候选未包含已恢复的持久投影，原输入已保留");
      }
      const contracts = doc.getMap("node-tree:contracts").toJSON() as ContentContractDictionary;
      const map = (nodes: ContentNode[]): ContentNode[] =>
        nodes.map(node => {
          if (!node.children) return node;
          return {
            ...mapNodeResources(
              node,
              contracts[String(node.tauContract)]?.resources,
              reference => this.paths.get(reference) ?? reference
            ),
            children: map(node.children),
          };
        });
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", this.state)),
        byte => byte.toString(16).padStart(2, "0")
      ).join("");
      return {
        contentId: this.head.contentId,
        content: map(readNodeDocument(doc).content),
        contracts,
        expectedRevision: this.head.revision,
        expectedDocumentId: this.head.documentId,
        expectedSourceId: this.head.sourceId,
        documentState: {
          state: bytesToBase64(this.state),
          hash,
          expectedHash: this.head.hash,
          title: doc.getText("title").toString(),
          expectedTitle: this.head.title,
          intentWatermark: this.base?.intents?.at(-1)?.id ?? this.base?.initial?.id,
          ...(intentHistory && { intentHistory }),
          ...(this.base?.initial && {
            initialState: {
              id: this.base.initial.id,
              state: this.base.state,
              hash: this.base.hash,
            },
            intentHistory: intentHistory ?? [],
          }),
        },
      };
    } finally {
      doc.destroy();
      base?.destroy();
    }
  }
}
