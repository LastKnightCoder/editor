import * as Y from "yjs";
import {
  canonicalContractJson,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { CollaborationError, type ContentNode } from "./protocol";
import { createInitialNodeDocument } from "./node-document";
import type { ContentDocumentIntent } from "./content-intents";
import { contentProjectionsEqual } from "./content-projection";

export interface ContentInitialProjection {
  sourceId: string;
  documentId: string;
  revision: string;
  title: string | null;
  content: ContentNode[];
  contracts: ContentContractDictionary;
}

export interface ContentInitialState {
  initial: ContentDocumentIntent;
  intents: ContentDocumentIntent[];
}

function fail(): never {
  throw new CollaborationError(
    "CONTENT_STATE_CONFLICT",
    "正文初始化锚不完整或来源不一致，原输入已保留",
    409
  );
}

export function assertContentInitialProjection(
  value: ContentInitialState,
  target: { revision: string; content: readonly unknown[]; contracts: ContentContractDictionary }
): void {
  const last = value.intents.filter(record => record.kind === "snapshot").at(-1);
  let decoded: unknown;
  try {
    decoded = JSON.parse(last?.payload ?? value.initial.payload);
  } catch {
    fail();
  }
  if (last)
    decoded =
      decoded && typeof decoded === "object" && "after" in decoded ? decoded.after : undefined;
  if (
    !decoded ||
    typeof decoded !== "object" ||
    !("revision" in decoded) ||
    decoded.revision !== target.revision ||
    !("content" in decoded) ||
    !Array.isArray(decoded.content) ||
    !("contracts" in decoded) ||
    canonicalContractJson(decoded.contracts) !== canonicalContractJson(target.contracts) ||
    !contentProjectionsEqual(decoded.content, target.content)
  )
    fail();
}

export function readContentInitialState(
  source: { sourceId: string; documentId: string },
  records: readonly ContentDocumentIntent[]
): (ContentInitialState & { projection: ContentInitialProjection }) | undefined {
  const roots = records.filter(record => record.kind === "initial");
  if (!roots.length) return;
  const initial = roots[0];
  if (
    roots.length !== 1 ||
    records[0]?.id !== initial.id ||
    !initial.baseHash.startsWith("initial:")
  )
    fail();
  let key: unknown, value: unknown;
  try {
    key = JSON.parse(initial.baseHash.slice(8));
    value = JSON.parse(initial.payload);
  } catch {
    fail();
  }
  if (
    !Array.isArray(key) ||
    key.length !== 2 ||
    key[0] !== source.sourceId ||
    key[1] !== source.documentId ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    fail();
  const projection = value as Record<string, unknown>;
  if (
    projection.sourceId !== source.sourceId ||
    projection.documentId !== source.documentId ||
    typeof projection.revision !== "string" ||
    !projection.revision ||
    projection.revision.length > 256 ||
    (projection.title !== null &&
      (typeof projection.title !== "string" || projection.title.length > 500)) ||
    !Array.isArray(projection.content) ||
    !projection.contracts ||
    typeof projection.contracts !== "object" ||
    Array.isArray(projection.contracts)
  )
    fail();
  const seen = new Set<string>();
  for (const record of records) {
    if (
      !/^[a-f0-9]{32}$/.test(record.id) ||
      seen.has(record.id) ||
      record.baseHash !== initial.baseHash ||
      !["initial", "title", "snapshot"].includes(record.kind)
    )
      fail();
    seen.add(record.id);
  }
  const snapshot: ContentInitialProjection = {
    sourceId: source.sourceId,
    documentId: source.documentId,
    revision: projection.revision,
    title: projection.title,
    content: projection.content as ContentNode[],
    contracts: projection.contracts as ContentContractDictionary,
  };
  return {
    initial: structuredClone(initial),
    intents: structuredClone(records.slice(1)),
    projection: structuredClone(snapshot),
  };
}

/** 初始化描述不是已落盘的二进制，先在锁外构造、校验，再由宿主原子安装。 */
export async function materializeContentInitialState(
  source: { sourceId: string; documentId: string },
  value: ContentInitialState
) {
  const read = readContentInitialState(source, [value.initial, ...value.intents]);
  if (!read) fail();
  const projection = read.projection;
  const doc = await createInitialNodeDocument(
    { ...source, revision: projection.revision },
    {
      title: projection.title ?? "",
      bannerBg: "",
      bannerPosition: "center",
      content: projection.content,
    },
    projection.contracts,
    { allowLocalResources: true }
  );
  try {
    const state = Uint8Array.from(Y.encodeStateAsUpdate(doc));
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", state)), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    return {
      state,
      hash,
      projectionRevision: projection.revision,
      initial: read.initial,
      intents: read.intents,
    };
  } finally {
    doc.destroy();
  }
}
