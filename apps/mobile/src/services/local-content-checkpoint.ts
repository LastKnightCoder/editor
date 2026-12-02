import * as Y from "yjs";
import {
  base64ToBytes,
  readDocumentIdentity,
  readNodeDocument,
  contentProjectionsEqual,
  validateNodeDocument,
} from "@tau/collaboration";
import type { ContentDetailResponse } from "../types";
import {
  ContentSaveSnapshot,
  observedContentStateHash,
  type ContentDocumentStateResponse,
  type ContentInitialMetadata,
  type PreparedContentSnapshot,
} from "./content-document-state";
import type { ContentWriteContext } from "./content-write-context";
import { serializeContentWrite } from "./contentWriteCoordinator";
import { parseInvokeError } from "./errors";
import { PluginConflictError } from "@tau/plugins";

export type LocalContentSaveTransport = (
  payload: PreparedContentSnapshot & {
    snapshot: ContentSaveSnapshot;
    writeContext: ContentWriteContext;
    count: number;
  }
) => Promise<ContentDetailResponse>;

interface CheckpointAccess {
  assertActive(): void;
  load(): Promise<ContentDetailResponse>;
  read(detail: ContentDetailResponse): Promise<ContentDocumentStateResponse | null>;
  flush(): Promise<void>;
  observed(detail: ContentDetailResponse, revision: string, pending: boolean): Promise<void>;
  initialMetadata?: ContentInitialMetadata;
  paths?: ReadonlyMap<string, string>;
  hasDrafts?: () => boolean;
}

export type ContentCheckpointBinding = Pick<LocalContentCheckpoint, "dirty" | "save" | "receive">;

const sameIdentity = (left: ReturnType<typeof readDocumentIdentity>, right: typeof left) =>
  left.documentId === right.documentId &&
  left.baselineId === right.baselineId &&
  left.epoch === right.epoch;
const sameHead = (left: ContentDetailResponse, right: ContentDetailResponse) =>
  left.revision === right.revision &&
  left.stateHash === right.stateHash &&
  left.documentTitle === right.documentTitle &&
  left.stateIntent === right.stateIntent;
const sameBytes = (left: Uint8Array, right: Uint8Array) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** 主库头只随完整状态接纳或准确回执前进，不把详情刷新当作保存确认。 */
export class LocalContentCheckpoint {
  private head: ContentDetailResponse;
  private base?: ContentDocumentStateResponse;
  private generation = 0;
  private confirmedGeneration = 0;
  private needsProjection = false;
  private synchronized = false;
  private stopped = false;
  private receipt?: { snapshot: ContentSaveSnapshot; generation: number };
  private readonly initialMetadata: CheckpointAccess["initialMetadata"];
  private readonly pending = new Set<Promise<unknown>>();
  private readonly changed = (_update: Uint8Array, origin: unknown) => {
    if (origin !== this) this.generation++;
  };

  constructor(
    readonly doc: Y.Doc,
    head: ContentDetailResponse,
    base: ContentDocumentStateResponse | null,
    readonly context: ContentWriteContext,
    private readonly access: CheckpointAccess
  ) {
    this.context = Object.freeze({ ...context });
    this.head = structuredClone(head);
    this.initialMetadata = access.initialMetadata
      ? structuredClone(access.initialMetadata)
      : undefined;
    this.base = base ? structuredClone(base) : undefined;
    if (!base || !sameBytes(Y.encodeStateAsUpdate(doc), base64ToBytes(base.state)))
      this.generation++;
    this.needsProjection =
      !base ||
      base.projectionRevision !== head.revision ||
      !!base.intents?.length ||
      !!base.initial;
    doc.on("update", this.changed);
  }

  get dirty(): boolean {
    return (
      this.generation !== this.confirmedGeneration ||
      this.needsProjection ||
      !!this.receipt ||
      !!this.access.hasDrafts?.()
    );
  }

  private check() {
    if (this.stopped || this.doc.isDestroyed)
      throw new Error("CONTENT_SESSION_CHANGED: 正文会话已结束");
    this.access.assertActive();
  }

  private enqueue<T>(write: () => Promise<T>): Promise<T> {
    const operation = serializeContentWrite(this.context, this.head.documentId ?? "", async () => {
      this.check();
      return write();
    });
    this.pending.add(operation);
    return operation.finally(() => this.pending.delete(operation));
  }

  private async synchronize(
    head: ContentDetailResponse,
    base?: ContentDocumentStateResponse | null
  ) {
    this.check();
    if (
      head.contentId !== this.head.contentId ||
      head.documentId !== this.head.documentId ||
      head.librarySourceId !== this.head.librarySourceId ||
      head.createTime !== this.head.createTime
    )
      throw new Error("CONTENT_SOURCE_CONFLICT: 正文来源已变化，原输入已保留");
    const checkpoint = base === undefined ? await this.access.read(head) : base;
    this.check();
    if (checkpoint && observedContentStateHash(checkpoint) !== (head.stateHash ?? undefined))
      throw new Error("CONTENT_STATE_CONFLICT: 读取期间正文状态已变化，请重试");
    if (
      (checkpoint?.intents?.at(-1)?.id ?? checkpoint?.initial?.id) !==
      (head.stateIntent ?? undefined)
    )
      throw new Error("CONTENT_STATE_CONFLICT: 读取期间正文意图已变化，请重试");
    if (!checkpoint && head.stateHash) throw new Error("CONTENT_STATE_CONFLICT: 正文检查点缺失");
    if (checkpoint) {
      const snapshot = await ContentSaveSnapshot.reconcile(head, this.context, checkpoint);
      const prepared = await snapshot.prepare(),
        canonical = new Y.Doc({ gc: false }),
        candidate = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(canonical, base64ToBytes(prepared.documentState.state));
        if (!sameIdentity(readDocumentIdentity(canonical), readDocumentIdentity(this.doc)))
          throw new Error("CONTENT_BASELINE_CHANGED: 正文共同基线已变化，原输入已保留");
        Y.applyUpdate(candidate, Y.encodeStateAsUpdate(this.doc));
        Y.applyUpdate(candidate, Y.encodeStateAsUpdate(canonical));
        await validateNodeDocument(candidate, readDocumentIdentity(this.doc), this.doc, {
          allowLocalResources: true,
        });
        this.check();
        Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(candidate), this);
        await this.access.flush();
        this.check();
      } finally {
        canonical.destroy();
        candidate.destroy();
      }
      this.base = structuredClone(checkpoint);
      this.needsProjection =
        checkpoint.projectionRevision !== head.revision ||
        !!checkpoint.intents?.length ||
        !!checkpoint.initial ||
        prepared.documentState.hash !== checkpoint.hash;
    } else if (this.base) {
      throw new Error("CONTENT_BASELINE_CHANGED: 已有共同检查点被移除，原输入已保留");
    } else if (
      !contentProjectionsEqual(readNodeDocument(this.doc).content, head.content) ||
      (head.documentTitle != null && this.doc.getText("title").toString() !== head.documentTitle)
    ) {
      if (!contentProjectionsEqual(readNodeDocument(this.doc).content, this.head.content))
        throw new Error("CONTENT_STATE_CONFLICT: 共同基线建立前出现快照冲突，原输入已保留");
      const state = Uint8Array.from(Y.encodeStateAsUpdate(this.doc));
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", state)), value =>
        value.toString(16).padStart(2, "0")
      ).join("");
      const { reconcileContentProjection } = await import("@tau/editor-collab");
      const candidate = await reconcileContentProjection(
        { state, hash, projectionRevision: this.head.revision ?? undefined },
        {
          revision: head.revision ?? "",
          title: head.documentTitle,
          content: head.content as import("@tau/collaboration").ContentNode[],
          contracts: head.contracts ?? {},
        }
      );
      try {
        this.check();
        Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(candidate), this);
        await this.access.flush();
      } finally {
        candidate.destroy();
      }
      if (this.initialMetadata?.source)
        this.initialMetadata.source.projectionRevision = head.revision ?? undefined;
    }
    this.head = structuredClone(head);
    this.synchronized = true;
    await this.access.observed(
      head,
      checkpoint?.projectionRevision ?? head.revision ?? "",
      this.dirty
    );
    this.check();
  }

  receive(head: ContentDetailResponse): Promise<void> {
    const frozen = structuredClone(head);
    return this.enqueue(async () => {
      if (!this.synchronized || !sameHead(this.head, frozen)) {
        try {
          await this.synchronize(frozen);
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error
              ? error.code
              : parseInvokeError(error).code;
          if (code !== "CONTENT_STATE_CONFLICT") throw error;
          const latest = await this.access.load();
          if (!this.synchronized || !sameHead(this.head, latest)) await this.synchronize(latest);
        }
      }
    });
  }

  private async candidate(): Promise<{ snapshot: ContentSaveSnapshot; generation: number }> {
    if (this.base && (this.needsProjection || this.base.intents?.length)) {
      const restored = await ContentSaveSnapshot.reconcile(this.head, this.context, this.base);
      return {
        snapshot: restored.withDocument(this.doc, this.access.paths),
        generation: this.generation,
      };
    }
    return {
      snapshot: ContentSaveSnapshot.capture(this.doc, this.head, this.context, {
        base: this.base,
        paths: this.access.paths,
        initialMetadata: this.initialMetadata,
      }),
      generation: this.generation,
    };
  }

  save(
    write: LocalContentSaveTransport,
    options?: { force?: boolean }
  ): Promise<ContentDetailResponse> {
    return this.enqueue(async () => {
      const requestedGeneration = this.generation;
      if (!this.synchronized) await this.synchronize(this.head, this.base ?? null);
      let conflicts = 0;
      for (;;) {
        this.check();
        if (!this.receipt) {
          if (!this.dirty && !options?.force) return structuredClone(this.head);
          const candidate = await this.candidate();
          this.check();
          this.receipt = candidate;
        }
        const receipt = this.receipt;
        try {
          const prepared = await receipt.snapshot.prepare();
          await this.access.flush();
          this.check();
          const result = await write({
            ...prepared,
            contentId: prepared.contentId,
            count: 0,
            snapshot: receipt.snapshot,
            writeContext: this.context,
          });
          await receipt.snapshot.assertCommitted(result);
          this.check();
          this.base = {
            state: prepared.documentState.state,
            hash: prepared.documentState.hash,
            projectionRevision: result.revision ?? "",
          };
          this.head = structuredClone(result);
          this.needsProjection = false;
          await this.access.observed(
            result,
            result.revision ?? "",
            this.generation !== receipt.generation
          );
          this.check();
          this.confirmedGeneration = Math.max(this.confirmedGeneration, receipt.generation);
          this.receipt = undefined;
          if (this.confirmedGeneration < requestedGeneration) continue;
          return result;
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error
              ? error.code
              : parseInvokeError(error).code;
          if (
            conflicts++ ||
            (!["CONTENT_STATE_CONFLICT", "CONTENT_SOURCE_CONFLICT"].includes(String(code)) &&
              !(error instanceof PluginConflictError))
          )
            throw error;
          const head = await this.access.load();
          await this.synchronize(head);
          this.receipt = undefined;
        }
      }
    });
  }

  async settle(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  dispose(): void {
    this.stopped = true;
    this.doc.off("update", this.changed);
  }
}
