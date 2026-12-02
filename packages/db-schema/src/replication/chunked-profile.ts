import type { ChunkedBlobDefinition, ReplicationTable } from "./profile";
import { canonicalJson, readObject, readText } from "./value";

export function normalizeChunkedBlob(input: unknown): ChunkedBlobDefinition {
  const value = readObject(input),
    keys = [
      "partsTable",
      "owner",
      "index",
      "data",
      "hash",
      "byteLength",
      "partCount",
      "chunkBytes",
      "format",
    ];
  if (
    Object.keys(value).some(key => !keys.includes(key)) ||
    !Number.isSafeInteger(value.chunkBytes) ||
    Number(value.chunkBytes) < 1 ||
    Number(value.chunkBytes) > 16 * 1024 * 1024
  )
    throw new Error("分块数据声明无效");
  const definition = {
    partsTable: readText(value.partsTable),
    owner: readText(value.owner),
    index: readText(value.index),
    data: readText(value.data),
    hash: readText(value.hash),
    byteLength: readText(value.byteLength),
    partCount: readText(value.partCount),
    chunkBytes: Number(value.chunkBytes),
  };
  if (value.format === undefined) return definition;
  const format = readObject(value.format);
  if (
    format.type !== "sqlite-row@1" ||
    Object.keys(format).some(
      key => !["type", "source", "component", "reason", "table"].includes(key)
    )
  )
    throw new Error("分块数据格式声明不受支持");
  return {
    ...definition,
    format: {
      type: "sqlite-row@1",
      source: readText(format.source),
      component: readText(format.component),
      reason: readText(format.reason),
      table: readText(format.table),
    },
  };
}

export function validateChunkedBlobTables(tables: readonly ReplicationTable[]): void {
  const claimed = new Set<string>();
  for (const table of tables) {
    const blob = table.chunkedBlob;
    if (!blob) continue;
    const parts = tables.find(item => item.name === blob.partsTable);
    const plain = (target: ReplicationTable | undefined, column: string, type: string) =>
      Boolean(
        target?.columns.some(
          item => item.name === column && item.type.toUpperCase() === type && item.notNull
        ) &&
        target.fields.some(
          field =>
            field.columns.length === 1 &&
            field.columns[0] === column &&
            !field.reference &&
            !field.codec &&
            !field.jsonReferences
        )
      );
    const owner = parts?.fields.find(
      field => field.columns.length === 1 && field.columns[0] === blob.owner
    )?.reference;
    if (
      !table.appendOnly ||
      table.primaryKey.length !== 1 ||
      table.name === blob.partsTable ||
      !parts?.appendOnly ||
      claimed.has(blob.partsTable) ||
      !plain(table, blob.hash, "TEXT") ||
      !plain(table, blob.byteLength, "INTEGER") ||
      !plain(table, blob.partCount, "INTEGER") ||
      new Set([blob.hash, blob.byteLength, blob.partCount]).size !== 3 ||
      new Set([blob.owner, blob.index, blob.data]).size !== 3 ||
      owner?.table !== table.name ||
      owner.required === false ||
      owner.variants ||
      canonicalJson(owner.columns) !== canonicalJson(table.primaryKey) ||
      canonicalJson([...parts.primaryKey].sort()) !==
        canonicalJson([blob.owner, blob.index].sort()) ||
      !plain(parts, blob.index, "INTEGER") ||
      !plain(parts, blob.data, "BLOB") ||
      (blob.format &&
        [blob.format.source, blob.format.component, blob.format.reason, blob.format.table].some(
          column => !plain(table, column, "TEXT")
        ))
    ) {
      throw new Error(`分块数据需要同源的只追加清单和分片关系: ${table.name}`);
    }
    claimed.add(blob.partsTable);
  }
}
