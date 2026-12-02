// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";

it.runIf(Boolean(process.env.TAU_REPLICA_IDENTITY_SOURCE))(
  "真实资料的实体别名升级在失败重试后保留全部旧名称、卡片及正文原始字节",
  async () => {
    const sourceFile = process.env.TAU_REPLICA_IDENTITY_SOURCE;
    if (!sourceFile) throw new Error("实际只读资料来源缺失");
    const directory = resolve(
      "../../output/replica-business/entity-identity-business",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "data.db");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(sourceFile)) hash.update(chunk);
      return hash.digest("hex");
    };
    const beforeHash = await digest();
    const source = new Database(sourceFile, { readonly: true, fileMustExist: true });
    const columns = new Map<string, string[]>();
    const fingerprints = (database: Database.Database) =>
      Object.fromEntries(
        [...columns].map(([table, fields]) => {
          const hash = createHash("sha256");
          let count = 0;
          const sql = `SELECT ${fields.flatMap(field => [`typeof("${field}")`, `hex(CAST("${field}" AS BLOB))`]).join(",")} FROM "${table}" ORDER BY rowid`;
          for (const row of database.prepare(sql).raw().iterate()) {
            hash.update(JSON.stringify(row));
            count++;
          }
          return [table, { count, hash: hash.digest("hex") }];
        })
      );
    let original: ReturnType<typeof fingerprints>;
    try {
      for (const table of ["entity_identities", "cards", "contents"]) {
        const fields = source.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!fields.length) throw new Error(`实际资料表缺失: ${table}`);
        columns.set(
          table,
          fields.map(field => field.name)
        );
      }
      original = fingerprints(source);
      expect(original.entity_identities.count).toBeGreaterThan(0);
      expect(original.cards.count).toBeGreaterThan(0);
      expect(original.contents.count).toBeGreaterThan(0);
      await source.backup(file);
    } finally {
      source.close();
    }
    const db = new Database(file);
    try {
      db.exec(
        "CREATE TRIGGER fail_real_entity_alias_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'real-entity-upgrade-failure');END"
      );
      expect(() => ensureMainSchema(db)).toThrow("real-entity-upgrade-failure");
      expect(fingerprints(db)).toEqual(original);
      db.exec("DROP TRIGGER fail_real_entity_alias_upgrade");
      ensureMainSchema(db);
      expect(fingerprints(db)).toEqual(original);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(db.pragma("foreign_key_check")).toEqual([]);
      const originalReference = db
        .prepare(
          "SELECT e.entity_id,c.id,c.create_time FROM entity_identities e JOIN cards c ON c.id=e.local_id AND c.create_time=e.created_at WHERE e.entity_kind='card' AND e.retired_at IS NULL ORDER BY c.id LIMIT 1"
        )
        .get() as { entity_id: string; id: number; create_time: number } | undefined;
      if (!originalReference) throw new Error("实际卡片稳定引用缺失");
      const identity = ContentIdentityTable.library(db);
      if (!identity) throw new Error("实际资料来源身份缺失");
      const alias = {
        sourceId: identity.sourceId,
        kind: "card" as const,
        entityId: `alias:${randomUUID()}`,
      };
      db.prepare(
        "INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at)VALUES('card',?,?,?)"
      ).run(alias.entityId, originalReference.id, originalReference.create_time);
      expect(ContentIdentityTable.resolve(db, alias)).toBe(originalReference.id);
      expect(
        ContentIdentityTable.resolve(db, { ...alias, entityId: originalReference.entity_id })
      ).toBe(originalReference.id);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            source: resolve(sourceFile),
            sourceSha256: beforeHash,
            originalRowsAndBytesPreserved: original,
            upgradeFailureRolledBack: true,
            newAliasResolvesToExistingCard: true,
            originalAliasStillResolves: true,
            nativeForeignKeysAndIntegrityValid: true,
            scope:
              "Actual complete backup migrated with original entity mapping/card/content byte fingerprints; only alias behavior exercised, not full-library replication acceptance.",
            fullGoalComplete: false,
          },
          null,
          2
        )
      );
    } finally {
      db.close();
    }
    expect(await digest()).toBe(beforeHash);
  },
  180000
);
