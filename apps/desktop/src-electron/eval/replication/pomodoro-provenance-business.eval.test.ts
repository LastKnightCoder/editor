// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalJson } from "@tau/db-schema/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { prepareLegacyPomodoroCalendars } from "../../main/modules/database-replication/prepare-pomodoro-calendars";
import { prepareLegacyPomodoroColumns } from "../../main/modules/database-replication/prepare-pomodoro-columns";
import { restoreRetiredPomodoroRows } from "./pomodoro-columns-fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { nativePeerRequest } from "../../main/modules/database-replication/native-endpoint";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import type { PomodoroColumnPreparation } from "../../main/modules/database-replication/prepare-pomodoro-columns";
import { quoteIdentifier } from "@tau/database-replication/catalog";
import PomodoroSessionTable from "../../main/modules/tables/pomodoro-session";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import {
  calendarRecordReplica,
  closeCalendarRecordReplicas,
  exchangeCalendarRecords,
  type CalendarRecordReplica,
} from "./calendar-records-fixture";

afterEach(closeCalendarRecordReplicas);
async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
}
function bytes(db: Database.Database, table: string, sourceColumns?: readonly string[]) {
  const columns =
    sourceColumns ??
    (db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as { name: string }[]).map(
      column => column.name
    );
  if (!columns.length) throw new Error(`实际来源表扫描为空: ${table}`);
  const fields = columns.flatMap((column, index) => [
    `typeof(${quoteIdentifier(column)}) AS t${index}`,
    `hex(CAST(${quoteIdentifier(column)} AS BLOB)) AS b${index}`,
  ]);
  return db.prepare(`SELECT ${fields.join(",")} FROM ${quoteIdentifier(table)} ORDER BY 1,2`).all();
}
function historicalView(replica: CalendarRecordReplica) {
  return replica.db
    .prepare(
      `SELECT e.title,e.color,e.create_time,e.update_time,e.start_date,e.end_date,e.start_time,e.end_time,e.all_day,e.start_utc_ms,e.end_utc_ms,e.start_time_zone,e.end_time_zone,s.start_time AS source_start,s.end_time AS source_end,s.bound_title,p.name AS preset,c.title AS calendar FROM calendar_event_records e JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id JOIN pomodoro_presets p ON p.id=s.preset_id JOIN calendar c ON c.id=e.calendar_id ORDER BY source_start,e.start_date,e.start_time,e.title`
    )
    .all();
}

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "实际资料的旧番茄钟来源逐组证明后保留标题备注原件，并以不同本机编号接收历史和后续字段增量",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourcePath) throw new Error("需要显式指定安全只读来源");
    const sourceChecksum = await checksum(sourcePath),
      directory = resolve(
        "../../output/replica-business/pomodoro-provenance-business",
        randomUUID()
      );
    mkdirSync(directory, { recursive: true });
    const filename = join(directory, "left.db"),
      source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    try {
      await source.backup(filename);
    } finally {
      source.close();
    }
    const raw = new Database(filename);
    let original: Record<string, unknown[]>;
    const originalColumns: Record<string, string[]> = {};
    let prepared = 0,
      archived = 0,
      batches = 0,
      historicalCount = 0,
      historicalTitles = 0,
      withNotes = 0,
      retiredColumnPages = 0,
      retiredColumnRecords = 0;
    try {
      for (const table of [
        "calendar_event",
        "pomodoro_calendar_mapping",
        "pomodoro_sessions",
        "contents",
      ])
        originalColumns[table] = (
          raw.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as { name: string }[]
        ).map(column => column.name);
      original = Object.fromEntries(
        ["calendar_event", "pomodoro_calendar_mapping", "pomodoro_sessions", "contents"].map(
          table => [table, bytes(raw, table)]
        )
      );
      if (!original.calendar_event.length) throw new Error("实际日程扫描为空");
      ensureMainSchema(raw);
      historicalCount = raw
        .prepare("SELECT count(*) FROM calendar_event_origins WHERE kind='legacy'")
        .pluck()
        .get() as number;
      if (!historicalCount) throw new Error("实际资料没有待证明的日程");
      historicalTitles = raw
        .prepare(
          "SELECT count(*) FROM pomodoro_calendar_mapping m JOIN calendar_event e ON e.id=m.calendar_event_id JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id LEFT JOIN pomodoro_presets p ON p.id=s.preset_id WHERE e.title IS NOT ('🍅 '||coalesce(nullif(s.bound_title,''),p.name,'未知'))"
        )
        .pluck()
        .get() as number;
      withNotes = raw
        .prepare(
          "SELECT count(*) FROM pomodoro_calendar_mapping m JOIN calendar_event e ON e.id=m.calendar_event_id WHERE coalesce(e.detail_content_id,0)<>0"
        )
        .pluck()
        .get() as number;
      let after: bigint | undefined;
      for (;;) {
        const result = prepareLegacyPomodoroCalendars(raw, {
          source: sourceChecksum,
          after,
          limit: 16,
        });
        expect(result.unresolved).toEqual([]);
        prepared += result.prepared.length;
        archived += result.recovered.length;
        batches++;
        if (!result.hasMore) break;
        after = result.after;
        if (batches > 10000) throw new Error("来源准备没有推进");
      }
      expect(
        raw.prepare("SELECT count(*) FROM calendar_event_origins WHERE kind='legacy'").pluck().get()
      ).toBe(0);
      for (const [table, originalRows] of Object.entries(original))
        expect(bytes(raw, table, originalColumns[table])).toEqual(originalRows);
      const presetColumns = (
        raw.prepare("PRAGMA table_info(pomodoro_presets)").all() as { name: string }[]
      ).map(column => column.name);
      const presets = bytes(raw, "pomodoro_presets", presetColumns);
      const nativeDirectory = join(directory, "native-columns");
      mkdirSync(nativeDirectory);
      await raw.backup(join(nativeDirectory, "main.db"));
      const native = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
      let pages = 0;
      try {
        for (;;) {
          const desktop = prepareLegacyPomodoroColumns(raw, { source: sourceChecksum });
          const phone = (await nativePeerRequest(native.connection, {
            command: "preparePomodoroColumns",
            source: sourceChecksum,
          })) as PomodoroColumnPreparation;
          expect(phone).toEqual(desktop);
          if (!desktop.hasMore) break;
          if (++pages > 10000) throw new Error("退役列准备没有推进");
        }
      } finally {
        await native.close();
      }
      const nativeCopy = new Database(join(nativeDirectory, "main.db"), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        const originalNative = restoreRetiredPomodoroRows(nativeCopy, sourceChecksum);
        try {
          expect(bytes(originalNative, "pomodoro_presets", presetColumns)).toEqual(presets);
          expect(
            bytes(originalNative, "pomodoro_sessions", originalColumns.pomodoro_sessions)
          ).toEqual(original.pomodoro_sessions);
        } finally {
          originalNative.close();
        }
        const packets =
          "SELECT p.record_id,p.part_index,hex(p.data) AS data FROM recovery_record_parts p JOIN recovery_records r ON r.id=p.record_id WHERE r.reason_code='retired-pomodoro-columns' ORDER BY p.record_id,p.part_index";
        expect(nativeCopy.prepare(packets).all()).toEqual(raw.prepare(packets).all());
        expect(nativeCopy.prepare("SELECT total_changes()").pluck().get()).toBe(0);
      } finally {
        nativeCopy.close();
      }
      const restored = restoreRetiredPomodoroRows(raw, sourceChecksum);
      retiredColumnPages = pages + 1;
      retiredColumnRecords = raw
        .prepare(
          "SELECT count(*) FROM recovery_records WHERE reason_code='retired-pomodoro-columns'"
        )
        .pluck()
        .get() as number;
      expect(retiredColumnRecords).toBe(presets.length + original.pomodoro_sessions.length);
      try {
        expect(bytes(restored, "pomodoro_presets", presetColumns)).toEqual(presets);
        expect(bytes(restored, "pomodoro_sessions", originalColumns.pomodoro_sessions)).toEqual(
          original.pomodoro_sessions
        );
      } finally {
        restored.close();
      }
    } finally {
      raw.close();
    }
    const left = await calendarRecordReplica("a", undefined, filename, { seed: false }),
      right = await calendarRecordReplica(
        "z",
        left.store.checkpoint(),
        join(directory, "right.db"),
        {
          initialize(db) {
            db.prepare("INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',50000)").run();
          },
        }
      );
    expect(historicalView(right)).toEqual(historicalView(left));
    const receivedOriginals = restoreRetiredPomodoroRows(right.db, sourceChecksum);
    try {
      expect(
        bytes(receivedOriginals, "pomodoro_sessions", originalColumns.pomodoro_sessions)
      ).toEqual(original.pomodoro_sessions);
    } finally {
      receivedOriginals.close();
    }
    const mapped = left.db
      .prepare(
        "SELECT calendar_event_id,pomodoro_session_id FROM pomodoro_calendar_mapping ORDER BY id LIMIT 1"
      )
      .get() as { calendar_event_id: number; pomodoro_session_id: number };
    const otherSession = left.db
      .prepare("SELECT id FROM pomodoro_sessions WHERE id<>? ORDER BY id LIMIT 1")
      .pluck()
      .get(mapped.pomodoro_session_id);
    if (typeof otherSession !== "number") throw new Error("实际样本没有第二个会话用于唯一来源核验");
    const beforeDuplicate = left.store.frames();
    expect(() =>
      left.db
        .prepare(
          "INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time)VALUES(?,?,1)"
        )
        .run(otherSession, mapped.calendar_event_id)
    ).toThrow("published manual calendar event cannot become a marker");
    expect(left.store.frames()).toEqual(beforeDuplicate);
    const titleBefore = historicalView(left);
    for (const row of left.db
      .prepare(
        "SELECT DISTINCT pomodoro_session_id AS id FROM pomodoro_calendar_mapping ORDER BY id LIMIT 3"
      )
      .all() as { id: number }[])
      PomodoroSessionTable.writeCalendarEvents(left.db, row.id);
    expect(historicalView(left)).toEqual(titleBefore);
    expect(left.store.frames()).toEqual([]);
    const firstLeft = left.db
      .prepare(
        "SELECT e.id,e.title FROM calendar_event_records e JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id ORDER BY e.id LIMIT 1"
      )
      .get() as { id: number; title: string };
    // 通过共同全局身份选择另一端地址，标题相同的跨天片段不能互相冒充。
    const logical = left.db
      .prepare(
        "SELECT global_key,birth FROM replica_identity WHERE table_name='calendar_event_records' AND local_key=?"
      )
      .get(JSON.stringify([{ kind: "integer", value: String(firstLeft.id) }])) as {
      global_key: string;
      birth: string;
    };
    const rightKey = right.db
      .prepare(
        "SELECT local_key FROM replica_identity WHERE table_name='calendar_event_records' AND global_key=? AND birth=?"
      )
      .pluck()
      .get(logical.global_key, logical.birth) as string;
    const rightId = Number(JSON.parse(rightKey)[0].value);
    expect(rightId).not.toBe(firstLeft.id);
    left.db
      .prepare("UPDATE calendar_event SET title=title||' increment' WHERE id=?")
      .run(firstLeft.id);
    right.db.prepare("UPDATE calendar_event SET color='blue' WHERE id=?").run(rightId);
    await exchangeCalendarRecords(right, left);
    await exchangeCalendarRecords(left, right);
    expect(historicalView(right)).toEqual(historicalView(left));
    expect(
      left.db.prepare("SELECT title,color FROM calendar_event_records WHERE id=?").get(firstLeft.id)
    ).toEqual({ title: `${firstLeft.title} increment`, color: "blue" });
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    const canonicalBeforeTime = bytes(left.db, "calendar_event_records");
    const notedSessions = left.db
      .prepare(
        `SELECT DISTINCT s.id FROM pomodoro_sessions s JOIN pomodoro_calendar_mapping m ON m.pomodoro_session_id=s.id JOIN calendar_event_records r ON r.id=m.calendar_event_id WHERE coalesce(r.detail_content_id,0)<>0 ORDER BY s.id`
      )
      .all() as { id: number }[];
    for (const entry of notedSessions) {
      const before = PomodoroSessionTable.getById(left.db, entry.id);
      if (!before) throw new Error("实际备注会话不存在");
      const notesBefore = PomodoroSessionTable.listNotes(left.db, { sessionId: entry.id }).items;
      expect(notesBefore.length).toBeGreaterThan(0);
      PomodoroSessionTable.updateSession(left.db, { sessionId: entry.id, focusMs: 5 * 60000 });
      expect(
        PomodoroSessionTable.listNotes(left.db, { sessionId: entry.id }).items.map(note => ({
          ...note,
          hidden: false,
        }))
      ).toEqual(notesBefore.map(note => ({ ...note, hidden: false })));
      await exchangeCalendarRecords(left, right);
      expect(canonicalJson(left.store.logicalRows())).toBe(
        canonicalJson(right.store.logicalRows())
      );
      PomodoroSessionTable.updateSession(left.db, { sessionId: entry.id, focusMs: before.focusMs });
      expect(
        PomodoroSessionTable.listNotes(left.db, { sessionId: entry.id }).items.map(note => ({
          ...note,
          hidden: false,
        }))
      ).toEqual(notesBefore.map(note => ({ ...note, hidden: false })));
      await exchangeCalendarRecords(left, right);
    }
    expect(bytes(left.db, "calendar_event_records")).toEqual(canonicalBeforeTime);
    expect(historicalView(left)).toEqual(historicalView(right));
    for (const row of left.db
      .prepare(
        "SELECT id,detail_content_id FROM calendar_event_records WHERE coalesce(detail_content_id,0)<>0"
      )
      .all() as { id: number; detail_content_id: number }[])
      expect(CalendarEventTable.getEventById(left.db, row.id).detailContentId).toBe(
        row.detail_content_id
      );
    for (const replica of [left, right]) {
      expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(replica.db.pragma("foreign_key_check")).toEqual([]);
    }
    // 正文持有仍在下一阶段；此处核验原正文逐字节保留，不将局部 profile 宣称为正文传输。
    expect(bytes(left.db, "contents")).toEqual(original.contents);
    expect(await checksum(sourcePath)).toBe(sourceChecksum);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          sourcePath,
          sourceChecksum,
          sourceUnchanged: true,
          historicalCount,
          historicalTitles,
          withNotes,
          preparedSessions: prepared,
          originalPackets: archived,
          batches,
          historicalViewsEqual: true,
          incrementalFieldMerge: true,
          duplicateHistoricalOwnerRejected: true,
          localAddressesDiffer: true,
          originalNotesRetained: true,
          durationEditedNoteSessions: notedSessions.length,
          durationEditsPreserveCanonicalSnapshots: true,
          retiredColumnPreparation: {
            desktopAndNativePacketsEqual: true,
            pages: retiredColumnPages,
            records: retiredColumnRecords,
            receivedOriginalRowsRestored: true,
          },
          scope:
            "Canonical calendar/session provenance and portable raw recovery packets; body references/contents remain local in this explicit profile, not whole-library activation.",
        },
        null,
        2
      )
    );
  },
  120000
);

it.runIf(Boolean(process.env.TAU_POMODORO_DELETE_SOURCE))(
  "实际资料的已准备副本单独删除备注日程时原子释放，其他正文保全且后续增量可接收",
  async () => {
    const sourcePath = process.env.TAU_POMODORO_DELETE_SOURCE;
    if (!sourcePath) throw new Error("需要显式指定安全的已准备副本");
    const sourceChecksum = await checksum(sourcePath),
      directory = resolve("../../output/replica-business/pomodoro-delete-business", randomUUID());
    mkdirSync(directory, { recursive: true });
    const filename = join(directory, "left.db"),
      source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    let actor: string;
    try {
      const state = source.prepare("SELECT actor_id FROM replica_state WHERE id='main'").get() as
        | { actor_id: string }
        | undefined;
      if (!state) throw new Error("来源不是已准备的隔离复制库");
      actor = state.actor_id;
      await source.backup(filename);
    } finally {
      source.close();
    }
    const left = await calendarRecordReplica(actor, undefined, filename, { seed: false }),
      right = await calendarRecordReplica(
        "delete-target",
        left.store.checkpoint(),
        join(directory, "right.db")
      );
    await exchangeCalendarRecords(left, right);
    const originalNotes = bytes(left.db, "contents"),
      candidates = left.db
        .prepare(
          "SELECT r.id AS event_id,r.detail_content_id AS content_id,m.pomodoro_session_id AS session_id FROM calendar_event_records r JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=r.id JOIN contents c ON c.id=r.detail_content_id WHERE coalesce(r.detail_content_id,0)>0 AND c.ref_count>0 ORDER BY m.pomodoro_session_id,r.id LIMIT 3"
        )
        .all() as { event_id: number; content_id: number; session_id: number }[];
    expect(candidates.length).toBeGreaterThan(0);
    const touched = new Set<number>(),
      deleted: { eventId: number; contentId: number; refCountBefore: number; hidden: boolean }[] =
        [];
    let rollbacks = 0;
    for (const [index, row] of candidates.entries()) {
      PomodoroSessionTable.updateSession(left.db, {
        sessionId: row.session_id,
        focusMs: 5 * 60000,
      });
      const hidden = !left.db.prepare("SELECT 1 FROM calendar_event WHERE id=?").get(row.event_id),
        refCountBefore = left.db
          .prepare("SELECT ref_count FROM contents WHERE id=?")
          .pluck()
          .get(row.content_id) as number;
      if (index === 0) {
        const facts = canonicalJson(left.store.logicalRows()),
          frames = left.store.frames(),
          notes = bytes(left.db, "contents");
        left.store.driver.db.exec(
          "CREATE TEMP TRIGGER fail_real_standalone_delete BEFORE DELETE ON main.calendar_event_records BEGIN SELECT RAISE(ABORT,'real-standalone-delete-failure');END"
        );
        try {
          expect(() => CalendarEventTable.deleteEvent(left.db, row.event_id)).toThrow(
            "real-standalone-delete-failure"
          );
        } finally {
          left.store.driver.db.exec("DROP TRIGGER fail_real_standalone_delete");
        }
        expect(canonicalJson(left.store.logicalRows())).toBe(facts);
        expect(left.store.frames()).toEqual(frames);
        expect(bytes(left.db, "contents")).toEqual(notes);
        rollbacks++;
      }
      expect(CalendarEventTable.deleteEvent(left.db, row.event_id)).toBe(1);
      expect(
        left.db.prepare("SELECT 1 FROM calendar_event_records WHERE id=?").get(row.event_id)
      ).toBeUndefined();
      expect(
        left.db
          .prepare("SELECT 1 FROM pomodoro_calendar_mapping WHERE calendar_event_id=?")
          .get(row.event_id)
      ).toBeUndefined();
      expect(
        left.db.prepare("SELECT ref_count FROM contents WHERE id=?").pluck().get(row.content_id)
      ).toBe(refCountBefore === 1 ? undefined : refCountBefore - 1);
      touched.add(row.content_id);
      deleted.push({ eventId: row.event_id, contentId: row.content_id, refCountBefore, hidden });
      await exchangeCalendarRecords(left, right);
      expect(canonicalJson(left.store.logicalRows())).toBe(
        canonicalJson(right.store.logicalRows())
      );
      expect(right.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    }
    const touchedKeys = new Set(
        [...touched].map(id => Buffer.from(String(id)).toString("hex").toUpperCase())
      ),
      untouched = (rows: Record<string, unknown>[]) =>
        rows.filter(row => !touchedKeys.has(String(row.b0)));
    expect(untouched(bytes(left.db, "contents") as Record<string, unknown>[])).toEqual(
      untouched(originalNotes as Record<string, unknown>[])
    );
    for (const replica of [left, right]) {
      expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(replica.db.pragma("foreign_key_check")).toEqual([]);
    }
    expect(await checksum(sourcePath)).toBe(sourceChecksum);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          sourcePath,
          sourceChecksum,
          sourceUnchanged: true,
          deleted,
          rollbacks,
          untouchedNotesRawBytesPreserved: true,
          incrementalVersionsEqual: true,
          scope:
            "Standalone calendar deletion on an isolated copy of previously prepared real data. Existing events/profile are reopened unchanged; content/body/resource transport and actual mobile app remain outside this explicit profile.",
        },
        null,
        2
      )
    );
  },
  120000
);
