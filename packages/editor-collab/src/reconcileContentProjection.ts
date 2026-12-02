import * as Y from "yjs";
import {
  CollaborationError,
  contentProjectionsEqual,
  NodeTree,
  readDocumentIdentity,
  readNodeDocument,
  replaceText,
  validateNodeDocument,
  type ContentDocumentIntent,
  type ContentIntentReplay,
  type ContentNode,
} from "@tau/collaboration";
import {
  canonicalContractJson,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { applyNodeTreeContent } from "./nodeTreeDocument";
import { replayContentDocumentIntents } from "./replayContentDocumentIntents";

const digest = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes))), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");

/** 在原结构的隔离副本中转换同一个持久投影，恢复不创造第二次用户编辑。 */
export async function reconcileContentProjection(
  checkpoint: {
    state: Uint8Array;
    hash: string;
    projectionRevision?: string;
    intentBaseHash?: string;
  },
  target: {
    revision: string;
    content: ContentNode[];
    contracts: ContentContractDictionary;
    title?: string | null;
  },
  intents: readonly ContentDocumentIntent[] = [],
  onReplay?: (history: ContentIntentReplay[]) => void
): Promise<Y.Doc> {
  const bytes = Uint8Array.from(checkpoint.state),
    hash = checkpoint.hash,
    projectionRevision = checkpoint.projectionRevision,
    intentBaseHash = checkpoint.intentBaseHash ?? hash;
  const projection = canonicalContractJson({
      revision: target.revision,
      content: target.content,
      contracts: target.contracts,
      title: target.title ?? undefined,
    }),
    frozen = JSON.parse(projection) as typeof target;
  const pending = structuredClone(intents);
  const before = new Y.Doc({ gc: false }),
    candidate = new Y.Doc({ gc: false });
  let tree: NodeTree | undefined;
  try {
    if (!frozen.revision || (await digest(bytes)) !== hash)
      throw new CollaborationError("CONTENT_STATE_CONFLICT", "正文恢复基线摘要或修订无效", 409);
    Y.applyUpdate(before, bytes);
    await validateNodeDocument(before, undefined, undefined, { allowLocalResources: true });
    Y.applyUpdate(candidate, bytes);
    const history = await replayContentDocumentIntents(
      candidate,
      intentBaseHash,
      projectionRevision,
      pending
    );
    const lastSnapshot = pending.filter(intent => intent.kind === "snapshot").at(-1);
    const replayedRevision = lastSnapshot
      ? (JSON.parse(lastSnapshot.payload) as { after: { revision: string } }).after.revision
      : projectionRevision;
    const currentContent = readNodeDocument(candidate).content;
    const changeContent =
      replayedRevision !== frozen.revision &&
      !contentProjectionsEqual(currentContent, frozen.content);
    const changeTitle =
      !pending.length &&
      frozen.title != null &&
      candidate.getText("title").toString() !== frozen.title;
    const seed = await digest(
      new TextEncoder().encode(
        canonicalContractJson([
          "content-projection-replay@1",
          hash,
          {
            revision: frozen.revision,
            content: changeContent ? frozen.content : currentContent,
            contracts: frozen.contracts,
            ...(changeTitle ? { title: frozen.title } : {}),
          },
        ])
      )
    );
    const clientId = Number.parseInt(seed.slice(0, 13), 16),
      liveClientId = candidate.clientID;
    if (candidate.store.clients.has(clientId))
      throw new CollaborationError(
        "CONTENT_STATE_CONFLICT",
        "正文恢复结构身份冲突，原数据已保留",
        409
      );
    let sequence = 0;
    tree = new NodeTree(candidate, { initializationId: () => `replay-${seed}-${sequence++}` });
    candidate.clientID = clientId;
    try {
      if (changeTitle && frozen.title != null)
        replaceText(candidate.getText("title"), frozen.title);
      await tree.installContracts(frozen.contracts, null);
      if (changeContent) applyNodeTreeContent(tree, frozen.content, {});
    } finally {
      candidate.clientID = liveClientId;
    }
    await validateNodeDocument(candidate, readDocumentIdentity(before), before, {
      allowLocalResources: true,
    });
    onReplay?.(history);
    return candidate;
  } catch (error) {
    candidate.destroy();
    throw error;
  } finally {
    tree?.dispose();
    before.destroy();
  }
}
