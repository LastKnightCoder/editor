import Database from "better-sqlite3";

import type { PomodoroCycleSettings, PomodoroMode, PomodoroPreset } from "@/types";

export type { PomodoroMode, PomodoroPreset } from "@/types";

export interface PomodoroPresetRow {
  id: number;
  name: string;
  mode: PomodoroMode; // countdown | countup
  duration_min: number; // only for countdown
  rounds: number;
  break_min: number;
  long_break_min: number;
  auto_advance: number; // 0/1
  sort_order: number;
  archived: number; // 0/1
  create_time: number;
  update_time: number;
}

const parse = (row: PomodoroPresetRow): PomodoroPreset => ({
  id: row.id,
  name: row.name,
  mode: row.mode,
  durationMin: row.duration_min,
  rounds: row.mode === "countdown" ? Math.max(1, row.rounds) : 1,
  breakMin: row.break_min,
  longBreakMin: row.long_break_min,
  autoAdvance: !!row.auto_advance,
  sortOrder: row.sort_order,
  archived: !!row.archived,
  createTime: row.create_time,
  updateTime: row.update_time,
});

const MAX_ROUNDS = 12;
const MAX_BREAK_MIN = 120;
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

/** 入参校正：正计时没有到点，不能循环 */
function normalizeCycle(
  mode: PomodoroMode,
  cycle: Partial<PomodoroCycleSettings>,
  fallback: PomodoroCycleSettings
): PomodoroCycleSettings {
  return {
    rounds: mode === "countdown" ? clamp(cycle.rounds ?? fallback.rounds, 1, MAX_ROUNDS) : 1,
    breakMin: clamp(cycle.breakMin ?? fallback.breakMin, 1, MAX_BREAK_MIN),
    longBreakMin: clamp(cycle.longBreakMin ?? fallback.longBreakMin, 0, MAX_BREAK_MIN),
    autoAdvance: cycle.autoAdvance ?? fallback.autoAdvance,
  };
}

const DEFAULT_CYCLE: PomodoroCycleSettings = {
  rounds: 1,
  breakMin: 5,
  longBreakMin: 15,
  autoAdvance: true,
};

class PomodoroPresetTable {
  static getListenEvents() {
    return {
      "pomodoro:list-presets": this.list.bind(this),
      "pomodoro:create-preset": this.create.bind(this),
      "pomodoro:update-preset": this.update.bind(this),
      "pomodoro:archive-preset": this.archive.bind(this),
      "pomodoro:reorder-presets": this.reorder.bind(this),
      "pomodoro:delete-preset": this.remove.bind(this),
      "pomodoro:get-preset": this.getById.bind(this),
    } as const;
  }

  static list(db: Database.Database): PomodoroPreset[] {
    const rows = db
      .prepare(
        `SELECT * FROM pomodoro_presets ORDER BY archived ASC, sort_order ASC, create_time ASC`
      )
      .all() as PomodoroPresetRow[];
    return rows.map(parse);
  }

  static getById(db: Database.Database, id: number): PomodoroPreset | null {
    const row = db.prepare(`SELECT * FROM pomodoro_presets WHERE id = ?`).get(id) as
      | PomodoroPresetRow
      | undefined;
    return row ? parse(row) : null;
  }

  static getMaxSortIndex(db: Database.Database): number {
    const row = db.prepare(`SELECT MAX(sort_order) as max_idx FROM pomodoro_presets`).get() as {
      max_idx: number | null;
    };
    return row?.max_idx ?? 0;
  }

  static create(
    db: Database.Database,
    payload: {
      name: string;
      mode: PomodoroMode;
      durationMin?: number;
    } & Partial<PomodoroCycleSettings>
  ): PomodoroPreset {
    const now = Date.now();
    const sort = this.getMaxSortIndex(db) + 1024;
    const cycle = normalizeCycle(payload.mode, payload, DEFAULT_CYCLE);
    db.prepare(
      `INSERT INTO pomodoro_presets (name, mode, duration_min, rounds, break_min, long_break_min, auto_advance, sort_order, archived, create_time, update_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      payload.name,
      payload.mode,
      payload.durationMin ?? 25,
      cycle.rounds,
      cycle.breakMin,
      cycle.longBreakMin,
      cycle.autoAdvance ? 1 : 0,
      sort,
      now,
      now
    );
    const inserted = db.prepare(`SELECT last_insert_rowid() as id`).get() as {
      id: number | bigint;
    };
    const id = Number(inserted.id);
    const res = this.getById(db, id);
    if (!res) throw new Error("failed to fetch created pomodoro preset");
    return res;
  }

  static update(
    db: Database.Database,
    payload: {
      id: number;
      name?: string;
      mode?: PomodoroMode;
      durationMin?: number;
    } & Partial<PomodoroCycleSettings>
  ): PomodoroPreset {
    const cur = this.getById(db, payload.id);
    if (!cur) throw new Error("preset not found");
    const now = Date.now();
    const mode = payload.mode ?? cur.mode;
    const cycle = normalizeCycle(mode, payload, cur);
    db.prepare(
      `UPDATE pomodoro_presets SET name = ?, mode = ?, duration_min = ?, rounds = ?, break_min = ?, long_break_min = ?, auto_advance = ?, update_time = ? WHERE id = ?`
    ).run(
      payload.name ?? cur.name,
      mode,
      payload.durationMin ?? cur.durationMin,
      cycle.rounds,
      cycle.breakMin,
      cycle.longBreakMin,
      cycle.autoAdvance ? 1 : 0,
      now,
      payload.id
    );
    const res = this.getById(db, payload.id);
    if (!res) throw new Error("failed to fetch updated pomodoro preset");
    return res;
  }

  static archive(db: Database.Database, payload: { id: number; archived: boolean }): number {
    const now = Date.now();
    return db
      .prepare(`UPDATE pomodoro_presets SET archived = ?, update_time = ? WHERE id = ?`)
      .run(payload.archived ? 1 : 0, now, payload.id).changes;
  }

  static reorder(db: Database.Database, payload: { orderedIds: number[] }): number {
    const upd = db.prepare(
      `UPDATE pomodoro_presets SET sort_order = ?, update_time = ? WHERE id = ?`
    );
    const now = Date.now();
    payload.orderedIds.forEach((id, idx) => {
      upd.run((idx + 1) * 1024, now, id);
    });
    return payload.orderedIds.length;
  }

  static remove(db: Database.Database, id: number): number {
    const stmt = db.prepare(`DELETE FROM pomodoro_presets WHERE id = ?`);
    const res = stmt.run(id);
    return res.changes;
  }
}

export default PomodoroPresetTable;
