// @vitest-environment node
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import schema from "@tau/db-schema/schema/main.sql?raw";
import DataTableTable from "../data-table";

vi.mock("electron");
vi.mock("../../video-note-index-queue");

it.runIf(process.env.TAU_TABLE_RELEASE_STRESS === "1")(
  "releases and restores a 64-MiB text table without parsing the full row array in JavaScript",
  async () => {
    const db = new Database("");
    try {
      db.exec(schema);
      const table = DataTableTable.create(db, {
        columns: [{ id: "text", title: "Text", type: "text" }],
        rows: [],
      });
      db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<65536)
      UPDATE data_tables SET rows=(SELECT json_group_array(json_object('id',n,'text',printf('%01024d',0))) FROM seq) WHERE id=?`).run(
        table.id
      );
      const bytes = (
        db
          .prepare("SELECT length(CAST(rows AS BLOB)) AS bytes FROM data_tables WHERE id=?")
          .get(table.id) as { bytes: number }
      ).bytes;
      expect(bytes).toBeGreaterThan(64 * 1024 * 1024);
      const baseline = process.memoryUsage().heapUsed;
      const start = performance.now();
      DataTableTable.remove(db, table.id);
      expect(db.prepare("SELECT ref_count FROM data_tables WHERE id=?").get(table.id)).toEqual({
        ref_count: 0,
      });
      DataTableTable.incrementRefCount(db, table.id);
      expect(db.prepare("SELECT ref_count FROM data_tables WHERE id=?").get(table.id)).toEqual({
        ref_count: 1,
      });
      expect(db.prepare("SELECT table_id FROM data_table_pending_releases").all()).toEqual([]);
      const heap = process.memoryUsage().heapUsed;
      expect(heap / 1048576).toBeLessThan(150);
      const output = resolve(__dirname, "../../../../../output/import-scale");
      await mkdir(output, { recursive: true });
      const report = {
        status: "passed",
        bytes,
        rows: 65536,
        seconds: (performance.now() - start) / 1000,
        baselineHeapMiB: baseline / 1048576,
        finalHeapMiB: heap / 1048576,
        processMaxRssMiB: process.resourceUsage().maxRSS / 1024,
        oldSpaceMiB: 192,
        scope:
          "real SQLite table release and restore; generated text rows; native SQLite JSON allocation remains bounded by single-table storage limit",
      };
      await writeFile(resolve(output, "table-release-65536.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
    } finally {
      db.close();
    }
  },
  60_000
);
