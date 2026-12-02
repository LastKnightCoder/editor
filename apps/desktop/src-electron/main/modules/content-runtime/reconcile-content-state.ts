import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { reconcileContentProjection } from "@tau/editor-collab";
import {
  materializeContentInitialState,
  assertContentInitialProjection,
  type ContentIntentReplay,
} from "@tau/collaboration";
import { ContentDocumentStateTable } from "../tables/content-document-state";
import type { LocalContentSource } from "./local-content-source";

/** 旧快照入口留下的投影差异在发布前转为原结构上的编辑，不能重新 seed。 */
export async function reconcileContentState(
  repository: Pick<
    LocalContentSource,
    | "shared"
    | "head"
    | "checkpoint"
    | "snapshot"
    | "commitCheckpoint"
    | "pendingIntents"
    | "initial"
    | "title"
  >,
  check: () => void,
  checkInitial?: (state: { state: Uint8Array; hash: string }) => void | Promise<void>
) {
  const head = repository.head();
  if (!head || repository.shared()) return;
  const storedCheckpoint = repository.checkpoint();
  const initial = storedCheckpoint ? undefined : repository.initial();
  const observedTitle = repository.title();
  if (initial && (!head.librarySourceId || !head.documentId))
    throw new Error("正文初始化缺少稳定来源");
  const checkpoint =
    storedCheckpoint ??
    (initial && head.librarySourceId && head.documentId
      ? await materializeContentInitialState(
          { sourceId: head.librarySourceId, documentId: head.documentId },
          initial
        )
      : undefined);
  if (initial && checkpoint) {
    if (!checkInitial)
      throw new Error("CONTENT_STATE_CONFLICT: 初始化锚尚未核对本机旧缓存，原输入已保留");
    await checkInitial(checkpoint);
  }
  const intents = initial?.intents ?? repository.pendingIntents();
  if (!checkpoint || (!intents.length && checkpoint.projectionRevision === head.revision)) return;
  if (!head.librarySourceId) throw new Error("正文缺少资料库来源身份");
  const stored = repository.snapshot();
  if (!stored || stored.documentId !== head.documentId || stored.revision !== head.revision)
    throw new Error("正文在恢复检查点期间已变化，请重试");
  if (initial) assertContentInitialProjection(initial, stored);
  const before = ContentDocumentStateTable.restore(checkpoint);
  let candidate: Y.Doc | undefined;
  try {
    const intentHistory: ContentIntentReplay[] = [];
    candidate = await reconcileContentProjection(
      { ...checkpoint, intentBaseHash: initial?.initial.baseHash },
      stored,
      intents,
      entries => intentHistory.push(...entries)
    );
    for (const entry of intentHistory) Y.applyUpdate(before, entry.state);
    const original = Y.encodeStateAsUpdate(before);
    check();
    const next = ContentDocumentStateTable.capture(candidate);
    return repository.commitCheckpoint({
      documentId: stored.documentId,
      librarySourceId: head.librarySourceId,
      revision: stored.revision,
      checkpoint: next,
      expectedHash: storedCheckpoint?.hash,
      initial: initial ? { id: initial.initial.id, base: checkpoint } : undefined,
      intentWatermark: intents.at(-1)?.id ?? initial?.initial.id,
      intentHistory,
      title: intents.length || initial ? candidate.getText("title").toString() : undefined,
      expectedTitle: observedTitle,
      history:
        createHash("sha256").update(original).digest("hex") === next.hash
          ? undefined
          : {
              operationId: intents.length
                ? `content-intents:${createHash("sha256")
                    .update(JSON.stringify([checkpoint.hash, intents.map(intent => intent.id)]))
                    .digest("hex")}`
                : randomUUID(),
              actor: { actorId: "local", actorName: "本机", source: "快照写入" },
              previousRevision: createHash("sha256").update(original).digest("hex"),
              revision: next.hash,
              update: Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(before)),
              before: () => original,
              after: () => next.state,
              sourceRevision: stored.revision,
              mergeable: false,
            },
    });
  } finally {
    before.destroy();
    candidate?.destroy();
  }
}
