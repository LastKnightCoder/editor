import type Database from "better-sqlite3";
import {
  canonicalContractJson,
  CONTENT_CONTRACT_LIMITS,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { validateContentContractsSync } from "@tau/db-schema/content-contracts-node";

function references(raw: string): string[] {
  const ids: unknown = JSON.parse(raw);
  if (
    !Array.isArray(ids) ||
    ids.length > CONTENT_CONTRACT_LIMITS.contracts ||
    ids.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error("CONTENT_CONTRACT_INVALID: 文档契约引用无效");
  return ids;
}

export function readContractDictionaries(
  db: Database.Database,
  lists: readonly string[]
): ContentContractDictionary[] {
  const ordered = lists.map(references);
  const ids = [...new Set(ordered.flat())];
  const definitions: Record<string, ContentContractDictionary[string]> = {};
  for (let start = 0; start < ids.length; start += 256) {
    const batch = ids.slice(start, start + 256);
    const rows = db
      .prepare(
        `SELECT hash,definition FROM content_contract_definitions WHERE hash IN (${batch.map(() => "?").join(",")})`
      )
      .all(batch) as { hash: string; definition: string }[];
    for (const row of rows) definitions[row.hash] = JSON.parse(row.definition);
  }
  if (ids.some(id => !Object.hasOwn(definitions, id)))
    throw new Error("CONTENT_CONTRACT_INVALID: 文档契约定义缺失");
  // 每份文档分别校验容量，跨文档批量读取不受单文档契约数量限制。
  return ordered.map(list =>
    validateContentContractsSync(Object.fromEntries(list.map(id => [id, definitions[id]])))
  );
}

export function readContractDictionary(
  db: Database.Database,
  raw: string
): ContentContractDictionary {
  return readContractDictionaries(db, [raw])[0];
}

/** 由调用方的正文事务覆盖定义登记和文档引用写入。 */
export function storeContractDictionary(
  db: Database.Database,
  dictionary: ContentContractDictionary
): string {
  const contracts = validateContentContractsSync(dictionary);
  const insert = db.prepare(
    "INSERT INTO content_contract_definitions(hash,definition) VALUES (?,?) ON CONFLICT(hash) DO NOTHING"
  );
  const read = db.prepare("SELECT definition FROM content_contract_definitions WHERE hash=?");
  for (const [hash, contract] of Object.entries(contracts)) {
    const definition = canonicalContractJson(contract);
    insert.run(hash, definition);
    const stored = read.get(hash) as { definition: string };
    if (canonicalContractJson(JSON.parse(stored.definition)) !== definition)
      throw new Error("CONTENT_CONTRACT_INVALID: 同摘要契约定义冲突");
  }
  return JSON.stringify(Object.keys(contracts));
}
