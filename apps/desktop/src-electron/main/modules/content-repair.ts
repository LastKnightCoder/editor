import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ContentNode } from "@tau/collaboration";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { getContentLength } from "@/utils/helper.ts";
import { migrateWhiteboardEmbedKeys } from "@/entity/whiteboard-refs";
import PathUtil from "../utils/PathUtil";
import { contentExecutor } from "../services/content-execution";
import { ContentDocumentTable } from "./tables/content-document";
import { ContentIdentityTable } from "./tables/content-identity";
import { emitContentWritten } from "./content-events";
import { findCollaborationBinding } from "./collaboration-guard";
import { isSupportedContentStorageVersion } from "@tau/db-schema";
import { readContractDictionary } from "@tau/database-replication/main/content-contract-store";
import { ContentDocumentStateTable } from "./tables/content-document-state";
import { ContentDocumentIntents } from "./tables/content-document-intents";

interface RawContent {
  content: string;
  document?: { document_id: string; format_version: number; contracts: string; revision: string };
}

const readRaw = (db: Database.Database, contentId: number): RawContent | null => {
  const row = db.prepare("SELECT content FROM content_snapshots WHERE id=?").get(contentId) as
    | { content: string }
    | undefined;
  if (!row) return null;
  const document = db
    .prepare(
      "SELECT document_id,format_version,contract_ids,revision FROM content_documents WHERE content_id=?"
    )
    .get(contentId) as
    | { document_id: string; format_version: number; contract_ids: string; revision: string }
    | undefined;
  return {
    content: row.content,
    document: document
      ? {
          ...document,
          contracts: isSupportedContentStorageVersion(document.format_version)
            ? JSON.stringify(readContractDictionary(db, document.contract_ids))
            : "{}",
        }
      : undefined,
  };
};

const parse = (value: string | undefined): unknown => {
  try {
    return value === undefined ? undefined : JSON.parse(value);
  } catch {
    return undefined;
  }
};

function recoverChatQuotes(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const recovered = content.map((input: unknown) => {
    if (!input || typeof input !== "object") return input;
    const node = input as Record<string, unknown>;
    if (
      (node.type !== "chat-quote" && node.type !== "formatted") ||
      typeof node.text !== "string" ||
      typeof node.sessionId !== "string" ||
      typeof node.entryId !== "string" ||
      typeof node.title !== "string" ||
      !Array.isArray(node.children) ||
      node.children.length !== 1 ||
      node.children[0]?.text !== ""
    )
      return input;
    const { text, ...fields } = node;
    changed = true;
    return { ...fields, type: "chat-quote", quoteText: text };
  });
  return changed ? recovered : content;
}

/**
 * 打开前自愈：正文缺身份、缺契约、契约不匹配或尚无文档记录（旧格式）时，
 * 先把原始字节备份到 `content-repairs/`，再按当前节点声明补齐并写回主库；合格正文不动。
 * 文档记录格式版本不是当前版本的（较新客户端写入）不修复，保持原样由读取方拒绝。返回是否改写了正文。
 */
export async function repairContentForOpen(
  db: Database.Database,
  name: string,
  contentId: number,
  current: () => boolean
): Promise<boolean> {
  const raw = readRaw(db, contentId);
  if (!raw || (raw.document && !isSupportedContentStorageVersion(raw.document.format_version)))
    return false;
  const original = parse(raw.content);
  const content = migrateWhiteboardEmbedKeys(recoverChatQuotes(original));
  const contracts = parse(raw.document?.contracts) as ContentContractDictionary | undefined;
  if (
    content === original &&
    raw.document &&
    ContentDocumentTable.problem(content, contracts) === null
  )
    return false;
  const repaired = await contentExecutor.execute<{
    content: ContentNode[];
    contracts: ContentContractDictionary;
  }>({ operation: "repair-content", content, contracts: contracts ?? {} });
  if (!current() || !db.open) throw new Error("资料库已切换，请重新打开内容");
  if (findCollaborationBinding(db, contentId)) return false;
  const latest = readRaw(db, contentId);
  if (
    !latest ||
    latest.content !== raw.content ||
    latest.document?.revision !== raw.document?.revision
  ) {
    if (
      latest?.document &&
      isSupportedContentStorageVersion(latest.document.format_version) &&
      ContentDocumentTable.problem(parse(latest.content), parse(latest.document.contracts)) === null
    )
      return false;
    throw new Error("正文在修复期间已变化，请重试");
  }
  const directory = join(db.memory ? PathUtil.getAppDir() : dirname(db.name), "content-repairs");
  const databaseFile = basename(db.name, ".db").replaceAll(":", "_");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(directory, `${Date.now()}-${databaseFile}-${contentId}.json`),
    JSON.stringify({ database: name, contentId, ...raw }),
    { mode: 0o600 }
  );
  db.transaction(() => {
    ContentDocumentStateTable.read(db, contentId);
    ContentDocumentIntents.assertSettled(db, contentId);
    if (!raw.document) ContentIdentityTable.establishBaseline(db);
    ContentDocumentTable.commit(
      db,
      contentId,
      {
        documentId: raw.document?.document_id ?? randomUUID(),
        content: repaired.content,
        contracts: repaired.contracts,
      },
      {
        installDocument: true,
        preserveUpdateTime: true,
        expectedRevision: raw.document?.revision,
        count: getContentLength(repaired.content as never),
      }
    );
  })();
  emitContentWritten(db, contentId, "update");
  console.warn(`[content-repair] 正文 ${contentId} 已自愈，原文备份在 content-repairs/`);
  return true;
}
