// @vitest-environment node
import Database from "better-sqlite3";
import dayjs from "dayjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OperationTable from "../tables/operation";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { OperationPreparationService } from "../database-replication/operation-preparation-service";

const connections: Database.Database[] = [];
function database() {
  const db = new Database(":memory:");
  db.exec(MAIN_SQL);
  connections.push(db);
  return db;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 12));
});
afterEach(() => {
  connections.splice(0).forEach(db => db.open && db.close());
  vi.useRealTimers();
});

function materialized(db: Database.Database) {
  return (
    db
      .prepare("SELECT date, count FROM operation_daily_counts WHERE count>0 ORDER BY date")
      .all() as Array<{
      date: string;
      count: number;
    }>
  ).map(row => `${row.date}:${row.count}`);
}

describe("每日操作统计", () => {
  it.each(["integer", "large-blob"])("后台分页整理期间相同历史主体不被分成两份：%s", kind => {
    const db = database(),
      day = new Date(2026, 4, 1).getTime();
    db.exec("DROP TRIGGER trg_operation_subject");
    const value = kind === "integer" ? 42 : Buffer.alloc(70000, 9);
    const insert = db.prepare(
      "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,'old-type','update')"
    );
    insert.run(day, value);
    insert.run(day + 1, value);
    const worker = new OperationPreparationService(() => new Map([["library", db]]), 1);
    const expected = [{ time: "2026-05-01", count: 1 }];
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual(expected);
    expect(worker.flush()?.hasMore).toBe(true);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual(expected);
    worker.flush();
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual(expected);
  });
  it("保留本地日期、按日去重、NULL 口径，并包含年末最后一毫秒", () => {
    const db = database();
    const insert = db.prepare("INSERT INTO operation (operation_time, operation_id) VALUES (?, ?)");
    const day = new Date(2026, 5, 1).getTime();
    db.transaction(() => {
      for (let i = 0; i < 2100; i++) insert.run(day, i % 7);
      insert.run(day, null);
      insert.run(day, null);
      insert.run(new Date(2027, 0, 1).getTime() - 1, 1);
      insert.run(new Date(2027, 0, 1).getTime(), 2);
      insert.run(new Date(2026, 0, 1).getTime() - 1, 3);
    })();
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-12-31", count: 1 },
      { time: "2026-06-01", count: 8 },
    ]);
  });

  it("过去天查询后回写物化，今天与未来天只走实时路径", () => {
    const db = database();
    const insert = db.prepare("INSERT INTO operation (operation_time, operation_id) VALUES (?, ?)");
    insert.run(new Date(2026, 4, 1).getTime(), 1);
    insert.run(Date.now(), 2);
    insert.run(new Date(2026, 11, 31, 23, 59, 59, 999).getTime(), 3);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-12-31", count: 1 },
      { time: dayjs().format("YYYY-MM-DD"), count: 1 },
      { time: "2026-05-01", count: 1 },
    ]);
    // 2026-05-01 已成历史被物化；今天动态、年末未来，均不落库
    expect(materialized(db)).toEqual(["2026-05-01:1"]);
  });

  it("物化后当天新增实时并入，且不污染物化表", () => {
    const db = database();
    const insert = db.prepare("INSERT INTO operation (operation_time, operation_id) VALUES (?, ?)");
    const today = dayjs().format("YYYY-MM-DD");
    db.transaction(() => {
      insert.run(new Date(2026, 4, 1).getTime(), 1);
      insert.run(Date.now(), 10);
    })();
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toContainEqual({
      time: today,
      count: 1,
    });
    insert.run(Date.now(), 11);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toContainEqual({
      time: today,
      count: 2,
    });
    expect(materialized(db)).toEqual(["2026-05-01:1"]);
  });

  it("当年已物化后查更早年份，仍按该年全年实时聚合", () => {
    const db = database();
    const insert = db.prepare("INSERT INTO operation (operation_time, operation_id) VALUES (?, ?)");
    db.transaction(() => {
      insert.run(new Date(2026, 4, 1).getTime(), 1);
      insert.run(new Date(2025, 2, 1).getTime(), 5);
      insert.run(new Date(2025, 2, 1).getTime(), 5);
    })();
    OperationTable.getOperationDailyCounts(db, 2026);
    expect(OperationTable.getOperationDailyCounts(db, 2025)).toEqual([
      { time: "2025-03-01", count: 1 },
    ]);
  });

  it("空库与另一连接互不串结果", () => {
    const empty = database();
    const full = database();
    full
      .prepare("INSERT INTO operation(id,operation_time,operation_id) VALUES (1, ?, 1)")
      .run(new Date(2026, 0, 1).getTime());
    expect(OperationTable.getOperationDailyCounts(empty, 2026)).toEqual([]);
    expect(OperationTable.getOperationDailyCounts(full, 2026)).toHaveLength(1);
    expect(() => OperationTable.getOperationDailyCounts(full, NaN)).toThrow("无效");
  });

  it("旧日期补回、改期和删除仅失效受影响的日期，回滚不发布失效", () => {
    const db = database(),
      first = new Date(2026, 1, 1).getTime(),
      second = new Date(2026, 1, 2).getTime();
    const insert = db.prepare(
      "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(?,?,'card')"
    );
    insert.run(first, 1);
    insert.run(second, 2);
    OperationTable.getOperationDailyCounts(db, 2026);
    expect(() =>
      db.transaction(() => {
        insert.run(first, 3);
        throw new Error("source-failure");
      })()
    ).toThrow("source-failure");
    expect(materialized(db)).toEqual(["2026-02-01:1", "2026-02-02:1"]);
    insert.run(first, 3);
    expect(materialized(db)).toEqual(["2026-02-02:1"]);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-02-02", count: 1 },
      { time: "2026-02-01", count: 2 },
    ]);
    db.prepare("UPDATE operation SET operation_time=? WHERE operation_id=3").run(second);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-02-02", count: 2 },
      { time: "2026-02-01", count: 1 },
    ]);
    db.prepare("DELETE FROM operation WHERE operation_time=?").run(first);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-02-02", count: 2 },
    ]);
  });

  it("同号不同类型分别计数，重复目标、空目标和负一目标不会串号", () => {
    const db = database(),
      at = new Date(2026, 1, 1).getTime();
    // 旧地址模式仍支持校正统计；不可变新活动另由主体身份契约覆盖。
    db.exec("DROP TRIGGER trg_operation_subject");
    const insert = db.prepare(
      "INSERT INTO operation(operation_time,operation_content_type,operation_id)VALUES(?,?,?)"
    );
    for (const [type, id] of [
      ["card", 1],
      ["card", 1],
      ["article", 1],
      ["card", null],
      ["card", null],
      ["article", null],
      [null, null],
      [null, -1],
    ] as const)
      insert.run(at, type, id);
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-02-01", count: 6 },
    ]);
    db.prepare(
      "UPDATE operation SET operation_content_type='card' WHERE operation_content_type='article'"
    ).run();
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-02-01", count: 4 },
    ]);
  });

  it("切换时区后重算当地日界，夏令时缓存不按固定二十四小时解释", () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      const db = database();
      db.prepare("INSERT INTO operation(operation_time,operation_id)VALUES(?,1)").run(
        Date.parse("2026-03-09T03:30:00Z")
      );
      expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
        { time: "2026-03-08", count: 1 },
      ]);
      const cached = db
        .prepare(
          "SELECT end_ms-start_ms AS duration FROM operation_daily_counts WHERE date='2026-03-08'"
        )
        .get();
      expect(cached).toEqual({ duration: 23 * 3600000 });
      process.env.TZ = "Asia/Shanghai";
      expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
        { time: "2026-03-09", count: 1 },
      ]);
      db.prepare("INSERT INTO operation(operation_time,operation_id)VALUES(?,2)").run(
        Date.parse("2026-03-08T16:30:00Z")
      );
      expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
        { time: "2026-03-09", count: 2 },
      ]);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});
