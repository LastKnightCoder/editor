import type { DatabaseConnection } from "../src/types/database-connection";

export interface DatabaseReadReceipt extends DatabaseConnection {
  readonly tables: readonly string[] | null;
}
export interface DatabaseReadResponse<T> {
  readonly databaseReadTracking: 1;
  readonly receipt: DatabaseReadReceipt;
  readonly value: T;
}
export interface DatabaseReplicaNotice extends DatabaseConnection {
  readonly tables: readonly string[];
  readonly revision: string;
}

export function readDatabaseReadResponse(value: unknown): DatabaseReadResponse<unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    !("databaseReadTracking" in value) ||
    value.databaseReadTracking !== 1 ||
    !("value" in value) ||
    !("receipt" in value)
  )
    throw new Error("资料库读取依赖回执无效");
  const receipt = value.receipt;
  if (
    !receipt ||
    typeof receipt !== "object" ||
    !("databaseName" in receipt) ||
    typeof receipt.databaseName !== "string" ||
    !("connectionId" in receipt) ||
    typeof receipt.connectionId !== "string" ||
    !("tables" in receipt) ||
    (receipt.tables !== null &&
      (!Array.isArray(receipt.tables) || !receipt.tables.every(table => typeof table === "string")))
  )
    throw new Error("资料库读取依赖回执无效");
  return {
    databaseReadTracking: 1,
    value: value.value,
    receipt: {
      databaseName: receipt.databaseName,
      connectionId: receipt.connectionId,
      tables: receipt.tables,
    },
  };
}
