// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { join, resolve } from "node:path";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "@tau/db-schema/replication";
import { collectContentResources } from "@tau/db-schema/content-resources";
import { setImmediate } from "node:timers/promises";
import { dataFieldModels } from "../../main/modules/tables/field-models";
import type { ICreateContent } from "@/types/content";
import ContentTable from "../../main/modules/tables/content";
import DataTableTable from "../../main/modules/tables/data-table";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { validateStoredContent } from "@tau/database-replication/main/content-document";
import type { ReplicaStore } from "@tau/database-replication/store";
import { exchange } from "./fixture";
import {
  closeTableReferencePeers,
  ordinary,
  peer,
  createBody,
  assertHealthy,
} from "./table-reference-fixture";
afterEach(closeTableReferencePeers);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实带行详情的表格和原正文在本机地址碰撞、离线改挂与重开后完整保留",
  async () => {
    const filename = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!filename) throw new Error("缺少只读资料来源");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      return hash.digest("hex");
    };
    const sourceHash = await digest(),
      source = new Database(filename, { readonly: true, fileMustExist: true }),
      path = resolve("../../output/replica-business/table-references-business", randomUUID());
    mkdirSync(path, { recursive: true });
    const models = new Map(dataFieldModels.map(model => [model.type, model]));
    const bodies = new Map<number, Pick<ICreateContent, "content" | "contracts">>();
    const samples: {
      sourceId: number;
      columns: import("@tau/shared/database-types").ColumnDef[];
      rows: import("@tau/shared/database-types").RowData[];
      text: string;
    }[] = [];
    try {
      const records = source
        .prepare<[], { id: number; columns: string; rows: string }>(
          "SELECT id,columns,rows FROM data_tables WHERE ref_count>0 ORDER BY id"
        )
        .all();
      for (const record of records) {
        const columns: import("@tau/shared/database-types").ColumnDef[] = JSON.parse(
            record.columns
          ),
          rows: import("@tau/shared/database-types").RowData[] = JSON.parse(record.rows);
        if (
          columns.some(
            column =>
              !models.has(column.type) ||
              models.get(column.type)?.resources?.length ||
              models.get(column.type)?.contentRefs
          )
        )
          continue;
        const ids = [
          ...new Set(
            rows.flatMap(row =>
              typeof row.detailContentId === "number" && row.detailContentId > 0
                ? [row.detailContentId]
                : []
            )
          ),
        ];
        const text = columns.find(column => column.type === "text");
        if (!ids.length || !text) continue;
        const materials = ids.map(id => {
          const value = ContentTable.getContentById(source, id),
            stored = ContentDocumentTable.read(source, id);
          if (!value?.contracts || !stored)
            throw new Error(`实际表格 ${record.id} 的正文 ${id} 缺少原材料`);
          const resourceDeclarations = Object.fromEntries(
            Object.values(value.contracts).map(contract => [contract.type, contract.resources])
          );
          return {
            id,
            value,
            supported:
              validateStoredContent(stored.content, stored.contracts).length === 0 &&
              collectContentResources(value.content, resourceDeclarations).length === 0,
          };
        });
        if (materials.some(material => !material.supported)) continue;
        for (const { id, value } of materials) bodies.set(id, value);
        samples.push({ sourceId: record.id, columns, rows, text: text.id });
      }
    } finally {
      source.close();
    }
    expect(samples.length).toBeGreaterThan(0);
    expect(bodies.size).toBeGreaterThan(0);
    const left = await peer("left", undefined, join(path, "left.db")),
      checkpoint = left.checkpoint();
    let right = await peer("right", checkpoint, join(path, "right.db"));
    const oracle = await peer("oracle", checkpoint, join(path, "oracle.db"), { fail: false }, true);
    await createBody(right, "接收端的原有占号正文");
    const created = new Map<number, number>(),
      documents = new Map<number, string>();
    for (const [id, body] of bodies) {
      const local = await createBody(left, body);
      created.set(id, local);
      documents.set(
        id,
        String(
          left.driver.db
            .prepare("SELECT document_id FROM content_documents WHERE content_id=?")
            .pluck()
            .get(local)
        )
      );
    }
    const tables: number[] = [];
    left.write(db => {
      for (const sample of samples)
        tables.push(
          DataTableTable.create(ordinary(db), {
            columns: sample.columns,
            rows: sample.rows.map(row =>
              row.detailContentId
                ? { ...row, detailContentId: created.get(row.detailContentId) }
                : row
            ),
          }).id
        );
    });
    await exchange(left, right, true);
    await exchange(right, left, true);
    const tableReferences = tables.map(id =>
      left.driver.db
        .prepare<[string], { global_key: string; birth: string }>(
          "SELECT global_key,birth FROM replica_identity WHERE table_name='data_tables' AND local_key=?"
        )
        .get(canonicalJson([{ kind: "integer", value: String(id) }]))
    );
    const find = (store: ReplicaStore, at: number) => {
      const ref = tableReferences[at];
      if (!ref) throw new Error("真实表格稳定身份缺失");
      const raw = store.driver.db
        .prepare(
          "SELECT local_key FROM replica_identity WHERE table_name='data_tables' AND global_key=? AND birth=?"
        )
        .pluck()
        .get(ref.global_key, ref.birth);
      if (typeof raw !== "string") throw new Error("真实表格本机地址缺失");
      const local = Number(JSON.parse(raw)[0].value),
        value = DataTableTable.getById(ordinary(store.driver.db), local);
      if (!value) throw new Error("真实表格本机数据缺失");
      return value;
    };
    const contentId = (store: ReplicaStore, original: number) =>
      Number(
        store.driver.db
          .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
          .pluck()
          .get(documents.get(original))
      );
    const originals = [...bodies.keys()],
      expectedRows = samples.map(sample => structuredClone(sample.rows));
    for (let round = 0; round < 16; round++) {
      for (const [at, sample] of samples.entries()) {
        const wanted = sample.rows[round % sample.rows.length];
        if (!wanted) throw new Error("实际行缺失");
        left.write(db => {
          const value = find(left, at),
            row = value.rows.find(row => row.id === wanted.id);
          if (!row) throw new Error("本机行缺失");
          expect(
            DataTableTable.patchRow(ordinary(db), {
              tableId: value.id,
              rowId: row.id,
              expected: { [sample.text]: row[sample.text] },
              patch: { [sample.text]: `表格实际编辑-${round}` },
            })
          ).toBe(true);
        });
        const original = originals[(round + at) % originals.length];
        if (original === undefined) throw new Error("实际正文来源缺失");
        right.write(db => {
          const value = find(right, at),
            row = value.rows.find(row => row.id === wanted.id);
          if (!row) throw new Error("异地行缺失");
          expect(
            DataTableTable.patchRow(ordinary(db), {
              tableId: value.id,
              rowId: row.id,
              expected: { detailContentId: row.detailContentId || 0 },
              patch: { detailContentId: contentId(right, original) },
            })
          ).toBe(true);
        });
        const expected = expectedRows[at]?.find(row => row.id === wanted.id);
        if (!expected) throw new Error("预期行缺失");
        expected[sample.text] = `表格实际编辑-${round}`;
        expected.detailContentId = original;
      }
      if (round === 31) {
        await exchange(left, right, true);
        await exchange(right, left, true);
        right.close();
        right = await peer("right", undefined, join(path, "right.db"));
      }
      if (round % 8 === 0) await setImmediate();
    }
    await exchange(left, right, true);
    await exchange(right, left, true);
    for (const frame of left.frames().reverse()) await oracle.receive(frame);
    oracle.reconcile();
    const withoutNodeIds = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(withoutNodeIds)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .filter(([key]) => key !== "collabId")
                .map(([key, item]) => [key, withoutNodeIds(item)])
            )
          : value;
    for (const store of [left, right, oracle]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
      for (const [at, sample] of samples.entries()) {
        const value = find(store, at);
        expect(value.columns).toEqual(sample.columns);
        expect(value.rows).toEqual(
          expectedRows[at]?.map(row =>
            row.detailContentId
              ? { ...row, detailContentId: contentId(store, row.detailContentId) }
              : row
          )
        );
      }
      for (const [original, body] of bodies) {
        const id = contentId(store, original),
          stored = ContentDocumentTable.read(ordinary(store.driver.db), id);
        expect(withoutNodeIds(stored?.content)).toEqual(withoutNodeIds(body.content));
        expect(stored?.contracts).toEqual(body.contracts);
        expect(
          store.driver.db.prepare("SELECT ref_count FROM contents WHERE id=?").pluck().get(id)
        ).toBe(BigInt(samples.length));
      }
      assertHealthy(store);
    }
    expect(await digest()).toBe(sourceHash);
    const report = {
      path,
      sourceHash,
      sourceUnchanged: true,
      sourceTables: samples.map(sample => ({ id: sample.sourceId, rows: sample.rows.length })),
      originalBodies: bodies.size,
      rounds: 16,
      inputActions: 32 * samples.length,
      endpointCollision: true,
      reopened: true,
      completeReplayOracle: true,
      scope:
        "real table/body samples imported through current producers; excludes resources and embedded target ownership",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/table-references-business-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  240000
);
