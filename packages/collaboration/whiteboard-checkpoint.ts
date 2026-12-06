import * as Y from "yjs";
import { createHash } from "node:crypto";
import type {
  DocumentProtocol,
  DocumentProtocolStore,
  DocumentOperationLedger,
  DocumentWriteQueue,
} from "./src/index";
import { isDeepStrictEqual } from "node:util";
import {
  WhiteboardModel,
  WHITEBOARD_DOCUMENT_VERSION,
  WHITEBOARD_LIMITS,
  inactiveMindRelationIds,
  type WhiteboardReference,
  type WhiteboardPlacement,
  type WhiteboardFieldBindings,
  type WhiteboardSnapshot,
  type WhiteboardElementSnapshot,
  validateWhiteboardDocument,
  type NodeDocumentIdentity,
} from "./src/index";
import { whiteboardParentKey } from "./src/whiteboard-projection";

function cloneValue(value: unknown) {
  return value instanceof Y.AbstractType ? value.clone() : structuredClone(value);
}

function checkChannels(value: unknown) {
  if (
    (value instanceof Y.Map && value._start !== null) ||
    (value instanceof Y.Array && [...value._map.values()].some(item => !item.deleted))
  )
    throw new Error("白板存储含有未识别的混合字段");
}

function isRecordVisible(creations: Y.Map<boolean>, record: Y.Map<unknown>): boolean {
  const creation = record.get("creation");
  const deletions = record.get("deletions");
  return (
    typeof creation === "string" &&
    creations.get(creation) === true &&
    deletions instanceof Y.Map &&
    deletions.size === 0
  );
}

function richTextRootName(shareKey: string): string | null {
  if (shareKey.startsWith("node-tree:roots:")) {
    const rest = shareKey.slice("node-tree:roots:".length);
    const sep = rest.lastIndexOf(":");
    return sep > 0 ? rest.slice(0, sep) : null;
  }
  return null;
}

function isNodePoolKey(shareKey: string): boolean {
  return (
    shareKey === "node-tree:nodes" ||
    (shareKey.startsWith("node-tree:roots:") && shareKey.endsWith(":nodes"))
  );
}

interface RetainedGraph {
  pages: Set<string>;
  elements: Set<string>;
  inactiveRelations: ReadonlySet<string>;
  orders: Map<string, WhiteboardReference[]>;
  pageOrder: WhiteboardReference[];
  strings: Set<string>;
  richTextRoots: Set<string>;
  creations: Set<string>;
  presentations: Set<string>;
  presentationOrder: { id: string; token: string }[];
  presentationFrames: Map<string, { frames: Set<string>; order: { id: string; token: string }[] }>;
  purgedCount: number;
}

function computeRetainedGraph(
  source: WhiteboardModel,
  snapshot: WhiteboardSnapshot
): RetainedGraph {
  checkChannels(source.orders);
  checkChannels(source.pageOrder);
  const inactiveRelations = inactiveMindRelationIds(source, snapshot);

  const pages = new Set<string>();
  const elements = new Set<string>();

  for (const [pageId, page] of source.pages) {
    if (isRecordVisible(source.creations, page)) pages.add(pageId);
  }
  for (const [elementId, record] of source.elements) {
    if (isRecordVisible(source.creations, record) && !inactiveRelations.has(elementId))
      elements.add(elementId);
  }

  // 恢复区中存活元素依赖其直接及祖先删除父级（与 fallbackPageId），清理时必须保留祖先链。
  const queue = [...elements];
  while (queue.length) {
    const currentId = queue.pop()!;
    const record = source.elements.get(currentId);
    if (!record) continue;
    const placement = record.get("placement") as WhiteboardPlacement | undefined;
    if (!placement) continue;
    if (placement.fallbackPageId && source.pages.has(placement.fallbackPageId))
      pages.add(placement.fallbackPageId);
    if (placement.parent.kind === "page") {
      if (source.pages.has(placement.parent.id)) pages.add(placement.parent.id);
    } else if (source.elements.has(placement.parent.id) && !elements.has(placement.parent.id)) {
      elements.add(placement.parent.id);
      queue.push(placement.parent.id);
    }
  }

  const strings = new Set<string>();
  const richTextRoots = new Set<string>();
  const creations = new Set<string>();

  for (const pageId of pages) {
    const page = source.pages.get(pageId);
    const creation = page?.get("creation");
    if (typeof creation === "string") creations.add(creation);
  }
  for (const elementId of elements) {
    const record = source.elements.get(elementId);
    if (!record) continue;
    const creation = record.get("creation");
    if (typeof creation === "string") creations.add(creation);
    const bindings = record.get("fieldBindings") as WhiteboardFieldBindings | undefined;
    if (bindings?.data) {
      for (const rootId of Object.values(bindings.data)) strings.add(rootId);
    }
    if (bindings?.body?.mode === "plain") strings.add(bindings.body.rootId);
    else if (bindings?.body?.mode === "richtext") richTextRoots.add(bindings.body.rootId);
  }

  const presentations = new Set<string>();
  const presentationFrames = new Map<
    string,
    { frames: Set<string>; order: { id: string; token: string }[] }
  >();
  for (const [seqId, seq] of source.presentations.records) {
    if (!isRecordVisible(source.creations, seq)) continue;
    presentations.add(seqId);
    const seqCreation = seq.get("creation");
    if (typeof seqCreation === "string") creations.add(seqCreation);
    const framesPool = seq.get("frames") as Y.Map<Y.Map<unknown>>;
    const framesOrder = seq.get("order") as Y.Array<{ id: string; token: string }>;
    const keepFrames = new Set<string>();
    for (const [frameId, frame] of framesPool) {
      if (!isRecordVisible(source.creations, frame)) continue;
      keepFrames.add(frameId);
      const frameCreation = frame.get("creation");
      if (typeof frameCreation === "string") creations.add(frameCreation);
    }
    const keptFrameOrder = framesOrder
      .toArray()
      .filter(
        ref => keepFrames.has(ref.id) && framesPool.get(ref.id)?.get("position") === ref.token
      );
    presentationFrames.set(seqId, { frames: keepFrames, order: keptFrameOrder });
  }
  const presentationOrder = source.presentations.order
    .toArray()
    .filter(
      ref =>
        presentations.has(ref.id) &&
        source.presentations.records.get(ref.id)?.get("position") === ref.token
    );

  const retainedOrderKeys = new Set<string>([
    ...[...pages].map(id => whiteboardParentKey({ kind: "page", id })),
    ...[...elements].map(id => whiteboardParentKey({ kind: "element", id })),
  ]);
  const orders = new Map<string, WhiteboardReference[]>();
  for (const key of retainedOrderKeys) {
    const order = source.orders.get(key);
    if (!order) {
      orders.set(key, []);
      continue;
    }
    checkChannels(order);
    orders.set(
      key,
      order.toArray().filter(ref => {
        if (!elements.has(ref.id)) return false;
        const placement = source.elements.get(ref.id)?.get("placement") as
          | WhiteboardPlacement
          | undefined;
        return placement?.token === ref.token && whiteboardParentKey(placement.parent) === key;
      })
    );
  }
  const pageOrder = source.pageOrder
    .toArray()
    .filter(ref => pages.has(ref.id) && source.pages.get(ref.id)?.get("placement") === ref.token);

  let purgedFrames = 0;
  for (const [seqId, seq] of source.presentations.records) {
    const totalFrames = (seq.get("frames") as Y.Map<unknown>).size;
    const keptFrames = presentationFrames.get(seqId)?.frames.size ?? 0;
    purgedFrames += totalFrames - keptFrames;
  }
  const materializedPools = [...source.doc.share.keys()].filter(isNodePoolKey);
  const purgedPools = materializedPools.filter(key => {
    const rootId = richTextRootName(key);
    return rootId !== null && !richTextRoots.has(rootId);
  }).length;
  const purgedCount =
    source.pages.size -
    pages.size +
    (source.elements.size - elements.size) +
    (source.presentations.records.size - presentations.size) +
    purgedFrames +
    purgedPools;

  return {
    pages,
    elements,
    inactiveRelations,
    orders,
    pageOrder,
    strings,
    richTextRoots,
    creations,
    presentations,
    presentationOrder,
    presentationFrames,
    purgedCount,
  };
}

function stripInactiveFromSnapshot(
  snapshot: WhiteboardSnapshot,
  inactive: ReadonlySet<string>
): WhiteboardSnapshot {
  const filterNodes = (nodes: readonly WhiteboardElementSnapshot[]): WhiteboardElementSnapshot[] =>
    nodes.flatMap(node =>
      inactive.has(node.id) ? [] : [{ ...node, children: filterNodes(node.children) }]
    );
  return {
    title: snapshot.title,
    pages: snapshot.pages.map(page => ({
      ...page,
      children: filterNodes(page.children),
      recovery: filterNodes(page.recovery),
    })),
    recovery: filterNodes(snapshot.recovery),
    presentations: snapshot.presentations ?? [],
  };
}

function reclaimsSharedCapacity(source: WhiteboardModel, retained: RetainedGraph): boolean {
  const frames = [...source.presentations.records.values()].reduce(
    (sum, record) => sum + (record.get("frames") as Y.Map<unknown>).size,
    0
  );
  const keptFrames = [...retained.presentationFrames.values()].reduce(
    (sum, record) => sum + record.frames.size,
    0
  );
  const pools = [...source.doc.share.keys()].filter(isNodePoolKey);
  const keptPools = pools.filter(key => {
    const rootId = richTextRootName(key);
    return rootId === null || retained.richTextRoots.has(rootId);
  });
  const counts = [
    [source.pages.size, retained.pages.size, WHITEBOARD_LIMITS.pages],
    [
      source.elements.size + source.presentations.records.size + frames,
      retained.elements.size + retained.presentations.size + keptFrames,
      WHITEBOARD_LIMITS.elements,
    ],
    [pools.length, keptPools.length, WHITEBOARD_LIMITS.richTextRoots],
  ];
  // 换代会使离线副本失效；小量墓碑只在计数已满时立即释放额度。
  return counts.some(
    ([before, after, limit]) =>
      before >= limit / 2 && after < before && (before >= limit || after <= before * 0.8)
  );
}

/** 判定白板是否达到闲置跨代压缩条件：字节达上限一半，或存在墓碑且页数/元素数/富文本根任一达上限一半。 */
export function shouldReclaimWhiteboard(
  model: WhiteboardModel,
  encodedBytes: number,
  limitBytes = WHITEBOARD_LIMITS.documentBytes
): boolean {
  const byteLimit = Math.min(limitBytes, WHITEBOARD_LIMITS.documentBytes);
  if (encodedBytes >= byteLimit / 2) return true;
  const pagesTotal = model.pages.size;
  const elementsTotal =
    model.elements.size +
    model.presentations.records.size +
    [...model.presentations.records.values()].reduce(
      (sum, record) => sum + ((record.get("frames") as Y.Map<unknown>)?.size ?? 0),
      0
    );
  const rootsTotal = [...model.doc.share.keys()].filter(isNodePoolKey).length;
  const nearCountLimit =
    pagesTotal >= WHITEBOARD_LIMITS.pages / 2 ||
    elementsTotal >= WHITEBOARD_LIMITS.elements / 2 ||
    rootsTotal >= WHITEBOARD_LIMITS.richTextRoots / 2;
  if (!nearCountLimit) return false;
  const retained = computeRetainedGraph(model, model.read());
  return retained.purgedCount > 0;
}

/** 从完整检查点重建，保留全部存活业务记录、恢复区及其祖先链与未知插件数据，清理不可达墓碑。 */
export async function rebuildWhiteboardCheckpoint(
  state: Uint8Array,
  shared?: { source: NodeDocumentIdentity; target?: NodeDocumentIdentity }
): Promise<Uint8Array | null> {
  const source = new WhiteboardModel(new Y.Doc({ gc: false }));
  const fresh = new Y.Doc({ gc: false });
  const reopened = new WhiteboardModel(new Y.Doc({ gc: false }));
  try {
    Y.applyUpdate(source.doc, state);
    if (shared) await validateWhiteboardDocument(source.doc, shared.source);
    else if (source.doc.share.has("meta")) return null;
    else await source.validate();
    const sourceSnapshot = source.read();
    const retained = computeRetainedGraph(source, sourceSnapshot);
    fresh.transact(() => {
      for (const [name, root] of source.doc.share) {
        if (name === "meta") {
          if (shared?.target) {
            const meta = fresh.getMap(name);
            for (const [key, value] of source.doc.getMap(name)) {
              meta.set(
                key,
                key === "epoch"
                  ? shared.target.epoch
                  : key === "baselineId"
                    ? shared.target.baselineId
                    : value
              );
            }
          }
          continue;
        }
        const rtRootId = richTextRootName(name);
        if (rtRootId !== null && !retained.richTextRoots.has(rtRootId)) continue;

        if (name === "whiteboard:orders") {
          const target = fresh.getMap(name);
          for (const [key, refs] of retained.orders) target.set(key, Y.Array.from(refs));
        } else if (name === "whiteboard:pages") {
          const target = fresh.getMap(name);
          for (const pageId of retained.pages) {
            const page = source.pages.get(pageId);
            if (page) target.set(pageId, cloneValue(page));
          }
        } else if (name === "whiteboard:elements") {
          const target = fresh.getMap(name);
          for (const elementId of retained.elements) {
            const record = source.elements.get(elementId);
            if (record) target.set(elementId, cloneValue(record));
          }
        } else if (name === "whiteboard:strings") {
          const target = fresh.getMap(name);
          for (const rootId of retained.strings) {
            const text = source.strings.get(rootId);
            if (text) target.set(rootId, cloneValue(text));
          }
        } else if (name === "whiteboard:creations") {
          const target = fresh.getMap(name);
          for (const creation of retained.creations) {
            const value = source.creations.get(creation);
            if (value !== undefined) target.set(creation, value);
          }
        } else if (name === "whiteboard:presentations") {
          const target = fresh.getMap(name);
          for (const seqId of retained.presentations) {
            const seq = source.presentations.records.get(seqId);
            const kept = retained.presentationFrames.get(seqId);
            if (!seq || !kept) continue;
            const nextSeq = new Y.Map<unknown>();
            for (const [key, value] of seq) {
              if (key === "frames") {
                const nextFrames = new Y.Map<unknown>();
                const framesPool = value as Y.Map<Y.Map<unknown>>;
                for (const frameId of kept.frames) {
                  const frame = framesPool.get(frameId);
                  if (frame) nextFrames.set(frameId, cloneValue(frame));
                }
                nextSeq.set("frames", nextFrames);
              } else if (key === "order") {
                nextSeq.set("order", Y.Array.from(kept.order));
              } else {
                nextSeq.set(key, cloneValue(value));
              }
            }
            target.set(seqId, nextSeq);
          }
        } else if (name === "whiteboard:presentation-order") {
          fresh.getArray(name).push(retained.presentationOrder);
        } else if (name === "whiteboard:page-order") {
          fresh.getArray(name).push(retained.pageOrder);
        } else if (root instanceof Y.Map) {
          const target = fresh.getMap(name);
          for (const [key, value] of root) target.set(key, cloneValue(value));
        } else if (root instanceof Y.Array) {
          fresh.getArray(name).push(root.toArray().map(cloneValue));
        } else if (root instanceof Y.Text) {
          const target =
            root instanceof Y.XmlText ? fresh.get(name, Y.XmlText) : fresh.getText(name);
          target.applyDelta(root.toDelta());
          for (const [key, value] of Object.entries(root.getAttributes()))
            target.setAttribute(key, value);
        } else throw new Error("白板包含无法完整重建的共享根");
      }
    });
    const bytes = Y.encodeStateAsUpdate(fresh);
    if (
      (!shared || shared.target) &&
      bytes.length > state.length * 0.8 &&
      (shared?.target ? !reclaimsSharedCapacity(source, retained) : retained.purgedCount === 0)
    )
      return null;
    Y.applyUpdate(reopened.doc, bytes);
    if (shared?.target) await validateWhiteboardDocument(reopened.doc, shared.target);
    else await reopened.validate();
    const expectedSnapshot = stripInactiveFromSnapshot(sourceSnapshot, retained.inactiveRelations);
    const actualSnapshot = stripInactiveFromSnapshot(reopened.read(), new Set());
    if (!isDeepStrictEqual(expectedSnapshot, actualSnapshot))
      throw new Error("白板清理前后投影不一致");
    return bytes;
  } finally {
    source.doc.destroy();
    fresh.destroy();
    reopened.doc.destroy();
  }
}

export interface RoomCheckpoint {
  state: Uint8Array;
  baselineId: string;
  revision: string;
}

export async function prepareRoomCheckpoint(
  state: Uint8Array,
  source: NodeDocumentIdentity
): Promise<RoomCheckpoint | null> {
  const target = { ...source, epoch: source.epoch + 1, baselineId: crypto.randomUUID() };
  const bytes = await rebuildWhiteboardCheckpoint(state, { source, target });
  if (!bytes) return null;
  // 服务端重开使用 GC 编码；回执摘要必须来自同一表示。
  const canonical = new Y.Doc();
  try {
    Y.applyUpdate(canonical, bytes);
    const result = Y.encodeStateAsUpdate(canonical);
    return {
      state: result,
      baselineId: target.baselineId,
      revision: createHash("sha256").update(result).digest("hex"),
    };
  } finally {
    canonical.destroy();
  }
}

export async function reclaimIdleRoom(
  id: string,
  context: {
    bytes: number;
    limit: number;
    idle: () => boolean;
    protocols: DocumentProtocolStore;
    operations: DocumentOperationLedger;
    writes: DocumentWriteQueue;
    load: () => Y.Doc;
    prepare: typeof prepareRoomCheckpoint;
    install: (candidate: RoomCheckpoint) => void;
  }
): Promise<boolean> {
  const { idle, protocols, operations, writes } = context;
  const limit = Math.min(context.limit, WHITEBOARD_LIMITS.documentBytes);
  if (!idle()) return false;
  const head = protocols.state(id);
  if (head.version !== WHITEBOARD_DOCUMENT_VERSION) return false;
  const sequence = operations.sequence(id);
  const doc = context.load();
  let state: Uint8Array;
  let shouldReclaim = false;
  try {
    state = Y.encodeStateAsUpdate(doc);
    if (createHash("sha256").update(state).digest("hex") !== head.revision) return false;
    const inspect = new WhiteboardModel(doc);
    try {
      shouldReclaim = shouldReclaimWhiteboard(inspect, state.length, limit);
    } finally {
      inspect.dispose();
    }
  } finally {
    doc.destroy();
  }
  if (!shouldReclaim) return false;
  const candidate = await context.prepare(state, {
    documentId: id,
    epoch: head.epoch,
    baselineId: head.baselineId,
  });
  if (!candidate || candidate.state.length > limit || !idle()) return false;
  return writes.run(id, candidate.state.length, async () => {
    if (!idle()) return false;
    return protocols.reclaimWhiteboard(head, candidate.baselineId, candidate.revision, () => {
      if (operations.sequence(id) !== sequence) return false;
      context.install(candidate);
      operations.advance(id);
      return true;
    });
  });
}

/** 本机共享副本可丢弃已删除的物理载荷，但必须与服务端已确认的完整编码逐字节同摘要。 */
export async function compactConfirmedReplica(
  state: Uint8Array,
  head: DocumentProtocol
): Promise<Uint8Array | null> {
  const canonical = new Y.Doc(),
    source = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(canonical, state);
    const bytes = Y.encodeStateAsUpdate(canonical);
    if (
      head.version !== 3 ||
      bytes.length > state.length * 0.8 ||
      createHash("sha256").update(bytes).digest("hex") !== head.revision
    )
      return null;
    await validateWhiteboardDocument(canonical, {
      documentId: head.id,
      epoch: head.epoch,
      baselineId: head.baselineId,
    });
    Y.applyUpdate(source, state);
    if (!Y.equalSnapshots(Y.snapshot(source), Y.snapshot(canonical))) return null;
    return bytes;
  } finally {
    source.destroy();
    canonical.destroy();
  }
}

export interface OfflineCopyInput {
  kind: "offline";
  drafts?: Uint8Array[];
  state: Uint8Array;
  source: NodeDocumentIdentity;
  previous?: { state: Uint8Array; revision: string };
}

/** 本机可以落后于确认快照；仅当它还包含独有的结构或删除时才另存。 */
export async function prepareOfflineCopy(input: OfflineCopyInput): Promise<Uint8Array | null> {
  let state = input.state;
  if (input.drafts?.length) {
    const local = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(local, state);
      Y.applyUpdate(local, Y.mergeUpdates(input.drafts));
      if (local.store.pendingDs || local.store.pendingStructs) throw new Error("离线草稿缺少依赖");
      state = Y.encodeStateAsUpdate(local);
    } finally {
      local.destroy();
    }
  }
  if (input.previous) {
    const merged = new Y.Doc();
    try {
      Y.applyUpdate(merged, input.previous.state);
      Y.applyUpdate(merged, state);
      if (
        createHash("sha256").update(Y.encodeStateAsUpdate(merged)).digest("hex") ===
        input.previous.revision
      )
        return null;
    } finally {
      merged.destroy();
    }
  }
  const bytes = await rebuildWhiteboardCheckpoint(state, { source: input.source });
  if (!bytes) throw new Error("离线副本未能重建");
  const copy = new WhiteboardModel(new Y.Doc({ gc: false }));
  try {
    Y.applyUpdate(copy.doc, bytes);
    copy.submit(
      [
        {
          type: "edit_title",
          edit: { offset: copy.title.length, remove: 0, text: "（离线副本）" },
        },
      ],
      null
    );
    return Y.encodeStateAsUpdate(copy.doc);
  } finally {
    copy.doc.destroy();
  }
}
