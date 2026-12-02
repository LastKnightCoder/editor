import Database from "better-sqlite3";

export interface CalendarGroupRow {
  id: number;
  name: string;
  is_system: number;
  parent_group_id: number | null;
  order_index: number;
  create_time: number;
  update_time: number;
}

export interface CalendarGroup {
  id: number;
  name: string;
  isSystem: boolean;
  parentGroupId: number | null;
  orderIndex: number;
  createTime: number;
  updateTime: number;
}

export interface CreateCalendarGroup {
  name: string;
  isSystem: boolean;
  parentGroupId?: number | null;
  orderIndex?: number;
}

export interface UpdateCalendarGroup {
  id: number;
  name?: string;
  parentGroupId?: number | null;
  orderIndex?: number;
}

const parse = (row: CalendarGroupRow): CalendarGroup => ({
  id: row.id,
  name: row.name,
  isSystem: Boolean(row.is_system),
  parentGroupId: row.parent_group_id,
  orderIndex: row.order_index,
  createTime: row.create_time,
  updateTime: row.update_time,
});

export default class CalendarGroupTable {
  static getListenEvents() {
    return {
      "calendar-group:create": this.createGroup.bind(this),
      "calendar-group:update": this.updateGroup.bind(this),
      "calendar-group:delete": this.deleteGroup.bind(this),
      "calendar-group:get-all": this.getAllGroups.bind(this),
      "calendar-group:get-by-id": this.getGroupById.bind(this),
    };
  }
  static parseGroup(row: CalendarGroupRow): CalendarGroup {
    return parse(row);
  }

  static getSystemGroup(db: Database.Database): CalendarGroup {
    // 尝试获取系统分组
    const stmt = db.prepare("SELECT * FROM calendar_group WHERE system_key='calendar:system'");
    const row = stmt.get() as CalendarGroupRow | undefined;

    if (row) {
      return parse(row);
    }

    // 如果不存在，创建系统分组
    const now = Date.now();
    const insertStmt = db.prepare(`
      INSERT INTO calendar_group (name, is_system, order_index, create_time, update_time,system_key)
      VALUES (?, 1, 0, ?, ?,'calendar:system')
    `);

    const res = insertStmt.run("系统日历", now, now);
    const newRow = db
      .prepare("SELECT * FROM calendar_group WHERE id = ?")
      .get(res.lastInsertRowid) as CalendarGroupRow;

    return parse(newRow);
  }

  private static insertGroup(
    db: Database.Database,
    data: CreateCalendarGroup,
    systemKey?: string
  ): CalendarGroup {
    const now = Date.now();
    const stmt = db.prepare(`
      INSERT INTO calendar_group (name, is_system, parent_group_id, order_index, create_time, update_time,system_key)
      VALUES (?, ?, ?, ?, ?, ?,?)
    `);

    const res = stmt.run(
      data.name,
      Number(data.isSystem || false),
      data.parentGroupId ?? null,
      data.orderIndex || 0,
      now,
      now,
      systemKey ?? null
    );

    return this.getGroupById(db, Number(res.lastInsertRowid));
  }

  static createGroup(db: Database.Database, data: CreateCalendarGroup): CalendarGroup {
    return this.insertGroup(db, data);
  }

  static createSystemGroup(
    db: Database.Database,
    data: CreateCalendarGroup,
    key: string
  ): CalendarGroup {
    return this.insertGroup(db, data, key);
  }

  static updateGroup(db: Database.Database, data: UpdateCalendarGroup): CalendarGroup {
    const now = Date.now();
    const existing = this.getGroupById(db, data.id);

    const stmt = db.prepare(`
      UPDATE calendar_group SET
        name = ?,
        parent_group_id = ?,
        order_index = ?,
        update_time = ?
      WHERE id = ?
    `);

    stmt.run(
      data.name ?? existing.name,
      data.parentGroupId !== undefined ? data.parentGroupId : existing.parentGroupId,
      data.orderIndex ?? existing.orderIndex,
      now,
      data.id
    );

    return this.getGroupById(db, data.id);
  }

  static deleteGroup(db: Database.Database, id: number): number {
    // 检查是否为系统分组
    const group = this.getGroupById(db, id);
    if (group.isSystem) {
      throw new Error("Cannot delete system group");
    }

    // 将该分组下的日历的 group_id 设置为 NULL
    db.prepare("UPDATE calendar SET group_id = NULL WHERE group_id = ?").run(id);

    const stmt = db.prepare("DELETE FROM calendar_group WHERE id = ?");
    return stmt.run(id).changes;
  }

  static getGroupById(db: Database.Database, id: number): CalendarGroup {
    const stmt = db.prepare("SELECT * FROM calendar_group WHERE id = ?");
    const row = stmt.get(id) as CalendarGroupRow | undefined;
    if (!row) {
      throw new Error(`CalendarGroup with id ${id} not found`);
    }
    return parse(row);
  }

  static getAllGroups(db: Database.Database): CalendarGroup[] {
    const stmt = db.prepare(
      "SELECT * FROM calendar_group ORDER BY is_system DESC, order_index ASC, create_time ASC"
    );
    const rows = stmt.all() as CalendarGroupRow[];
    return rows.map(parse);
  }
}
