import Database from "better-sqlite3";
import { Operation } from "@/types";
import dayjs from "dayjs";
import { emitOperationRecorded } from "../operation-events";
import type { SqliteRow } from "../../types/table";
import { legacyOperationSubject } from "../database-replication/operation-recovery";

const countFunctions = new WeakMap<Database.Database, Map<string, string>>();

function legacyCountKeys(db: Database.Database): Map<string, string> {
  let keys = countFunctions.get(db);
  if (!keys) {
    const values = new Map<string, string>();
    db.function("tau_operation_legacy_count_key", { safeIntegers: true }, (id: unknown) => {
      const key = typeof id === "bigint" ? values.get(String(id)) : undefined;
      if (key === undefined) throw new Error("历史活动统计材料尚未准备");
      return key;
    });
    countFunctions.set(db, values);
    keys = values;
  }
  return keys;
}

function countWithLegacyKeys(
  db: Database.Database,
  start: number,
  end: number,
  read: () => unknown
) {
  const keys = legacyCountKeys(db);
  try {
    const source =
      db
        .prepare("SELECT value FROM schema_meta WHERE key='operation_subject_source'")
        .pluck()
        .get() ?? "unprepared-local";
    if (typeof source !== "string") throw new Error("历史活动统计来源无效");
    let after: bigint | undefined;
    for (;;) {
      const rows = db
        .prepare(`SELECT id FROM operation WHERE subject IS NULL AND operation_time>=? AND operation_time<?
        AND COALESCE(length(CAST(operation_content_type AS BLOB)),0)+COALESCE(length(CAST(operation_id AS BLOB)),0)>65536
        ${after === undefined ? "" : "AND id>?"} ORDER BY id LIMIT 128`)
        .safeIntegers(true)
        .pluck()
        .all(start, end, ...(after === undefined ? [] : [after])) as bigint[];
      // 驱动不允许在 SQL 函数回调里重入连接；大地址先在有界分页中流式计算。
      for (const id of rows) {
        const subject = JSON.parse(legacyOperationSubject(db, source, id)) as {
          kind: string;
          source: string;
          key: unknown;
        };
        keys.set(
          String(id),
          JSON.stringify([subject.kind, null, null, subject.source, subject.key])
        );
      }
      if (rows.length < 128) break;
      after = rows.at(-1);
    }
    return read();
  } finally {
    keys.clear();
  }
}

type ParsedOperation = Operation & {
  operationTime: number;
  operationId: number;
  operationContentType: string;
  operationAction: string;
};

export default class OperationTable {
  static getListenEvents() {
    return {
      "create-operation": this.createOperation.bind(this),
      "get-operation-daily-counts": this.getOperationDailyCounts.bind(this),
      "analyze-operations": this.analyzeOperations.bind(this),
    };
  }

  static parseOperation(operation: SqliteRow): ParsedOperation {
    return {
      ...operation,
      operationTime: operation.operation_time as number,
      operationId: operation.operation_id as number,
      operationContentType: operation.operation_content_type as string,
      operationAction: operation.operation_action as string,
    } as ParsedOperation;
  }

  static createOperation(db: Database.Database, operation: Omit<Operation, "id">): Operation {
    const { operation_time, operation_id, operation_content_type, operation_action } = operation;
    const stmt = db.prepare(`
      INSERT INTO operation (operation_time, operation_id, operation_content_type, operation_action)
      VALUES (?, ?, ?, ?)
    `);
    const res = stmt.run(operation_time, operation_id, operation_content_type, operation_action);
    emitOperationRecorded(
      db,
      operation_content_type,
      operation_action,
      operation_id,
      operation_time
    );
    return this.getOperationById(db, Number(res.lastInsertRowid));
  }

  static getOperationById(db: Database.Database, id: number): Operation {
    const stmt = db.prepare("SELECT * FROM operation WHERE id = ?");
    const operation = stmt.get(id) as SqliteRow;
    return this.parseOperation(operation);
  }

  /** 历史日期缓存由实际活动变化失效；日期区间和时区必须与本次读取一致。 */
  static getOperationDailyCounts(
    db: Database.Database,
    year: number
  ): Array<{ time: string; count: number }> {
    if (!Number.isInteger(year) || year < 100 || year > 9998) {
      throw new Error("无效的统计年份");
    }
    legacyCountKeys(db);
    return db.transaction(() => {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const today = dayjs().format("YYYY-MM-DD");
      const cached = new Map(
        (
          db
            .prepare(
              "SELECT date,count,start_ms,end_ms,time_zone FROM operation_daily_counts WHERE date>=? AND date<?"
            )
            .all(
              dayjs(new Date(year, 0, 1)).format("YYYY-MM-DD"),
              dayjs(new Date(year + 1, 0, 1)).format("YYYY-MM-DD")
            ) as {
            date: string;
            count: number | bigint;
            start_ms: number | bigint | null;
            end_ms: number | bigint | null;
            time_zone: string | null;
          }[]
        ).map(row => [row.date, row])
      );
      const count = db
        .prepare(
          `SELECT count(DISTINCT CASE WHEN subject IS NULL THEN
            CASE WHEN COALESCE(length(CAST(operation_content_type AS BLOB)),0)+COALESCE(length(CAST(operation_id AS BLOB)),0)>65536
              THEN tau_operation_legacy_count_key(id)
              ELSE json_array('legacy',NULL,NULL,COALESCE((SELECT value FROM schema_meta WHERE key='operation_subject_source'),'unprepared-local'),json_array(typeof(operation_content_type),hex(CAST(operation_content_type AS BLOB)),typeof(operation_id),hex(CAST(operation_id AS BLOB)))) END
            ELSE json_array(json_extract(subject,'$.kind'),json_extract(subject,'$.table'),json_extract(subject,'$.target'),json_extract(subject,'$.source'),json_extract(subject,'$.key')) END) AS count
            FROM (SELECT id,subject,operation_content_type,operation_id FROM operation WHERE operation_time>=? AND operation_time<? UNION ALL SELECT NULL,subject,NULL,NULL FROM operation_recovery WHERE operation_time>=? AND operation_time<?)`
        )
        .pluck();
      const save = db.prepare(
        "INSERT INTO operation_daily_counts(date,count,start_ms,end_ms,time_zone)VALUES(?,?,?,?,?) ON CONFLICT(date)DO UPDATE SET count=excluded.count,start_ms=excluded.start_ms,end_ms=excluded.end_ms,time_zone=excluded.time_zone"
      );
      const result: Array<{ time: string; count: number }> = [];
      const current = new Date(year, 0, 1);
      while (current.getFullYear() === year) {
        const start = current.getTime();
        const time = dayjs(current).format("YYYY-MM-DD");
        current.setDate(current.getDate() + 1);
        const end = current.getTime();
        const known = cached.get(time);
        const reusable =
          time < today &&
          known != null &&
          known.start_ms !== null &&
          known.end_ms !== null &&
          Number(known.start_ms) === start &&
          Number(known.end_ms) === end &&
          known.time_zone === timeZone;
        const value = reusable
          ? Number(known.count)
          : Number(countWithLegacyKeys(db, start, end, () => count.get(start, end, start, end)));
        if (!Number.isSafeInteger(value) || value < 0)
          throw new Error("活动统计数量不能安全读取，原活动保留");
        if (time < today && !reusable) save.run(time, value, start, end, timeZone);
        if (value > 0) result.push({ time, count: value });
      }
      return result.reverse();
    })();
  }

  static insertOperation(
    db: Database.Database,
    operationContentType: string,
    operationAction: string,
    operationId: number | bigint,
    operationTime: number
  ) {
    const stmt = db.prepare(
      `INSERT INTO operation (operation_content_type, operation_action, operation_id, operation_time) VALUES (?, ?, ?, ?)`
    );
    stmt.run(operationContentType, operationAction, operationId, operationTime);
    emitOperationRecorded(
      db,
      operationContentType,
      operationAction,
      Number(operationId),
      operationTime
    );
  }

  // 批量日期查询
  static getOperationsByDates(
    db: Database.Database,
    dates: string[],
    contentType: string
  ): Record<string, Operation[]> {
    if (dates.length === 0) return {};

    const placeholders = dates.map(() => "?").join(",");
    const stmt = db.prepare(`
      SELECT * FROM operation
      WHERE operation_content_type = ?
      AND date(operation_time/1000, 'unixepoch') IN (${placeholders})
      ORDER BY operation_time ASC
    `);

    const operations = stmt.all(contentType, ...dates) as SqliteRow[];
    const result: Record<string, Operation[]> = {};

    operations.forEach(op => {
      const parsed = this.parseOperation(op);
      const date = dayjs(parsed.operationTime).format("YYYY-MM-DD");
      if (!result[date]) {
        result[date] = [];
      }
      result[date].push(parsed);
    });

    return result;
  }

  // 范围查询
  static getOperationsByDateRange(
    db: Database.Database,
    startDate: string,
    endDate: string,
    contentType: string
  ): Record<string, Operation[]> {
    const startTimestamp = dayjs(startDate).valueOf();
    const endTimestamp = dayjs(endDate).endOf("day").valueOf();

    const stmt = db.prepare(`
      SELECT * FROM operation
      WHERE operation_content_type = ?
      AND operation_time >= ?
      AND operation_time <= ?
      ORDER BY operation_time ASC
    `);

    const operations = stmt.all(contentType, startTimestamp, endTimestamp) as SqliteRow[];
    const result: Record<string, Operation[]> = {};

    operations.forEach(op => {
      const parsed = this.parseOperation(op);
      const date = dayjs(parsed.operationTime).format("YYYY-MM-DD");
      if (!result[date]) {
        result[date] = [];
      }
      result[date].push(parsed);
    });

    return result;
  }

  // 详细操作分析
  static analyzeOperations(
    db: Database.Database,
    params: {
      dates?: string[];
      startDate?: string;
      endDate?: string;
      contentType: string;
    }
  ): Record<string, unknown> {
    let operationsByDate: Record<string, Operation[]>;

    if (params.dates && params.dates.length > 0) {
      operationsByDate = this.getOperationsByDates(db, params.dates, params.contentType);
    } else if (params.startDate && params.endDate) {
      operationsByDate = this.getOperationsByDateRange(
        db,
        params.startDate,
        params.endDate,
        params.contentType
      );
    } else {
      return {};
    }

    const result: Record<string, unknown> = {};

    Object.keys(operationsByDate).forEach(date => {
      const operations = operationsByDate[date];
      const created: number[] = [];
      const deleted: number[] = [];
      const updateOps: Operation[] = [];

      operations.forEach(op => {
        const subject =
          typeof op.subject === "string"
            ? (JSON.parse(op.subject) as { kind?: string; target?: unknown })
            : null;
        if (subject?.kind !== "entity" || typeof subject.target !== "string") return;
        const target = Number(subject.target);
        if (!Number.isSafeInteger(target)) return;
        if (op.operation_action === "insert") {
          created.push(target);
        } else if (op.operation_action === "delete") {
          deleted.push(target);
        } else if (op.operation_action === "update") {
          updateOps.push({ ...op, operation_id: target });
        }
      });

      // 合并连续的编辑操作
      const editSessions = this.mergeEditSessions(updateOps);

      result[date] = {
        date,
        created,
        edited: editSessions,
        deleted,
      };
    });

    return result;
  }

  // 辅助方法：合并编辑会话
  private static mergeEditSessions(operations: Operation[]): Array<{
    id: number;
    periods: Array<{
      startTime: string;
      endTime: string;
      durationSeconds: number;
    }>;
  }> {
    if (operations.length === 0) return [];

    // 按 operation_id 分组
    const grouped = new Map<number, Operation[]>();
    operations.forEach(op => {
      const list = grouped.get(op.operation_id);
      if (list) list.push(op);
      else grouped.set(op.operation_id, [op]);
    });

    const result: Array<{
      id: number;
      periods: Array<{
        startTime: string;
        endTime: string;
        durationSeconds: number;
      }>;
    }> = [];

    grouped.forEach((ops, id) => {
      // 按时间排序
      ops.sort((a, b) => a.operation_time - b.operation_time);

      const periods: Array<{
        startTime: string;
        endTime: string;
        durationSeconds: number;
      }> = [];
      let currentSession: { start: number; end: number } | null = null;
      const threshold = 3 * 60 * 1000; // 3 分钟

      ops.forEach(op => {
        if (!currentSession) {
          currentSession = { start: op.operation_time, end: op.operation_time };
        } else if (op.operation_time - currentSession.end < threshold) {
          // 扩展当前会话
          currentSession.end = op.operation_time;
        } else {
          // 保存当前会话，开始新会话
          periods.push({
            startTime: dayjs(currentSession.start).format("YYYY-MM-DD HH:mm:ss"),
            endTime: dayjs(currentSession.end).format("YYYY-MM-DD HH:mm:ss"),
            durationSeconds: Math.floor((currentSession.end - currentSession.start) / 1000),
          });
          currentSession = { start: op.operation_time, end: op.operation_time };
        }
      });

      // 添加最后一个会话
      if (currentSession) {
        const session = currentSession as { start: number; end: number };
        periods.push({
          startTime: dayjs(session.start).format("YYYY-MM-DD HH:mm:ss"),
          endTime: dayjs(session.end).format("YYYY-MM-DD HH:mm:ss"),
          durationSeconds: Math.floor((session.end - session.start) / 1000),
        });
      }

      if (periods.length > 0) {
        result.push({ id, periods });
      }
    });

    return result;
  }
}
