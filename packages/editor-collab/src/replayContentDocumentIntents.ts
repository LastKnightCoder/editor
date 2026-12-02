import * as Y from "yjs";
import {
  applyContentTitleIntents,
  CollaborationError,
  NODE_DOCUMENT_MAX_BYTES,
  NodeTree,
  readDocumentIdentity,
  readNodeDocument,
  validateNodeDocument,
  type ContentDocumentIntent,
  type ContentIntentReplay,
  type ContentNode,
} from "@tau/collaboration";
import {
  canonicalContractJson,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import historyPolicy from "@tau/db-schema/document-history-policy.json";
import { applyNodeTreeContent } from "./nodeTreeDocument";

function fail(message: string): never {
  throw new CollaborationError("CONTENT_STATE_CONFLICT", `${message}，原输入已保留`, 409);
}
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const equal = (left: unknown, right: unknown) =>
  canonicalContractJson(left) === canonicalContractJson(right);

interface Projection {
  revision: string;
  content: ContentNode[];
  contracts: ContentContractDictionary;
}

function projection(value: unknown): value is Projection {
  return (
    object(value) &&
    typeof value.revision === "string" &&
    !!value.revision &&
    Array.isArray(value.content) &&
    object(value.contracts)
  );
}

// 未改动的属性沿用协同值中的引用，不能把主库的本机附件路径反写进原结构。
function applyDifference(current: unknown, before: unknown, after: unknown): unknown {
  if (equal(before, after)) return structuredClone(current);
  if (Array.isArray(current) && Array.isArray(before) && Array.isArray(after)) {
    const keyed = (values: unknown[]) =>
      new Map(
        values
          .filter(value => object(value) && typeof value.collabId === "string")
          .map(value => [(value as Record<string, unknown>).collabId, value])
      );
    const oldNodes = keyed(before),
      currentNodes = keyed(current);
    return after.map((value, index) => {
      if (object(value) && typeof value.collabId === "string") {
        const old = oldNodes.get(value.collabId),
          existing = currentNodes.get(value.collabId);
        if (old !== undefined && existing !== undefined)
          return applyDifference(existing, old, value);
      } else if (current.length === before.length && before.length === after.length)
        return applyDifference(current[index], before[index], value);
      return structuredClone(value);
    });
  }
  if (object(current) && object(before) && object(after)) {
    const result = structuredClone(current);
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!Object.hasOwn(after, key)) delete result[key];
      else if (Object.hasOwn(before, key) && Object.hasOwn(current, key))
        result[key] = applyDifference(current[key], before[key], after[key]);
      else result[key] = structuredClone(after[key]);
    }
    return result;
  }
  return structuredClone(after);
}

/** 调用方提供隔离的原检查点；每个耐久意图只使用自己的确定结构身份。 */
export async function replayContentDocumentIntents(
  doc: Y.Doc,
  baseHash: string,
  projectionRevision: string | undefined,
  intents: readonly ContentDocumentIntent[]
): Promise<ContentIntentReplay[]> {
  const identity = readDocumentIdentity(doc),
    seen = new Set<string>(),
    clients = new Set(doc.store.clients.keys());
  let revision = projectionRevision,
    previous: Projection | undefined;
  const edits = structuredClone(intents).map(intent => {
    const clientId = Number.parseInt(intent.id.slice(0, 13), 16);
    if (
      !/^[a-f0-9]{32}$/.test(intent.id) ||
      seen.has(intent.id) ||
      intent.baseHash !== baseHash ||
      !["title", "snapshot"].includes(intent.kind) ||
      clients.has(clientId)
    )
      fail("正文意图身份、基线或结构身份不一致");
    seen.add(intent.id);
    clients.add(clientId);
    let payload: unknown;
    try {
      payload = JSON.parse(intent.payload);
    } catch {
      fail("正文意图编码无效");
    }
    if (!object(payload)) fail("正文意图无效");
    if (
      payload.time !== undefined &&
      (typeof payload.time !== "number" || !Number.isSafeInteger(payload.time) || payload.time < 0)
    )
      fail("正文意图时间无效");
    const actor = payload.actor;
    if (
      actor !== undefined &&
      (!object(actor) ||
        typeof actor.actorId !== "string" ||
        actor.actorId.length > 256 ||
        typeof actor.actorName !== "string" ||
        actor.actorName.length > 256 ||
        (actor.source !== undefined &&
          (typeof actor.source !== "string" || actor.source.length > 500)))
    )
      fail("正文意图作者无效");
    if (intent.kind === "snapshot") {
      if (!projection(payload.before) || !projection(payload.after)) fail("正文快照意图不完整");
      if (
        (revision !== undefined && payload.before.revision !== revision) ||
        (previous && !equal(previous, payload.before))
      )
        fail("正文快照意图的前后修订不连续");
      revision = payload.after.revision;
      previous = payload.after;
    } else if (
      typeof payload.before !== "string" ||
      typeof payload.after !== "string" ||
      payload.after.length > 500
    )
      fail("正文标题意图无效");
    return { intent, clientId, payload };
  });
  const history: ContentIntentReplay[] = [];
  let count = 0,
    bytesSinceCheckpoint = 0;
  for (const { intent, clientId, payload } of edits) {
    const vector = Y.encodeStateVector(doc);
    if (intent.kind === "title") applyContentTitleIntents(doc, baseHash, [intent]);
    else {
      const before = payload.before as Projection,
        after = payload.after as Projection;
      let sequence = 0;
      const tree = new NodeTree(doc, {
          initializationId: () => `intent-${intent.id}-${sequence++}`,
        }),
        liveClientId = doc.clientID;
      doc.clientID = clientId;
      try {
        await tree.installContracts(after.contracts, null);
        applyNodeTreeContent(
          tree,
          applyDifference(
            readNodeDocument(doc).content,
            before.content,
            after.content
          ) as ContentNode[],
          {}
        );
      } finally {
        doc.clientID = liveClientId;
        tree.dispose();
      }
    }
    await validateNodeDocument(doc, identity, undefined, { allowLocalResources: true });
    const state = Uint8Array.from(Y.encodeStateAsUpdate(doc)),
      update = Uint8Array.from(Y.encodeStateAsUpdate(doc, vector));
    if (state.byteLength > NODE_DOCUMENT_MAX_BYTES) fail("正文意图转换超过容量限制");
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", state)), value =>
      value.toString(16).padStart(2, "0")
    ).join("");
    bytesSinceCheckpoint += update.byteLength;
    const checkpoint =
      ++count >= historyPolicy.checkpointVersions ||
      bytesSinceCheckpoint >= historyPolicy.checkpointReplayBytes;
    history.push({ id: intent.id, hash, checkpoint, state: checkpoint ? state : update });
    if (checkpoint) {
      count = 0;
      bytesSinceCheckpoint = 0;
    }
  }
  return history;
}
