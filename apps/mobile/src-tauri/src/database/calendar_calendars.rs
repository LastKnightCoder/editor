pub(crate) fn create_calendar_in(
    conn: &Connection,
    payload: CreateCalendarPayload,
) -> Result<i64, String> {
    let now = now_millis();
    conn.execute(
        "
        INSERT INTO calendar
        (create_time, update_time, title, color, description_content_id, archived, pinned, visible, order_index, group_id)
        VALUES (?1, ?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8)
        ",
        params![
            now,
            payload.title,
            payload.color.clone().unwrap_or_else(|| "blue".to_string()),
            payload.archived.unwrap_or(false),
            payload.pinned.unwrap_or(false),
            payload.visible.unwrap_or(true),
            payload.order_index.unwrap_or(0),
            payload.group_id,
        ],
    )
    .map_err(|e| db_err("CALENDAR_CREATE_FAILED", "insert calendar", e))?;
    let id = conn.last_insert_rowid();
    write_operation(conn, "calendar", "insert", id, now)?;
    Ok(id)
}

pub(crate) fn create_calendar_directory(conn: &Connection, input: &Value) -> Result<i64, String> {
    let order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(order_index),0)+1024 FROM calendar",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut payload: CreateCalendarPayload =
        serde_json::from_value(input.clone()).map_err(|e| e.to_string())?;
    payload.order_index = Some(order);
    create_calendar_in(conn, payload)
}
pub(crate) fn patch_calendar_directory(
    conn: &Connection,
    id: i64,
    patch: &Value,
) -> Result<(), String> {
    if !get_calendar_directory(conn, id)?.is_some_and(|g| g.editable) {
        return Err("日历目录不存在或不可编辑".into());
    }
    let mut fields = Vec::new();
    let mut values = Vec::<rusqlite::types::Value>::new();
    for key in ["title", "color", "visible"] {
        if let Some(value) = patch.get(key) {
            fields.push(format!("{key}=?"));
            values.push(if key == "visible" {
                i64::from(value.as_bool().ok_or("可见性无效")?).into()
            } else {
                value.as_str().ok_or("目录字段无效")?.to_owned().into()
            });
        }
    }
    values.push(now_millis().into());
    values.push(id.into());
    conn.execute(
        &format!(
            "UPDATE calendar SET {},update_time=? WHERE id=?",
            fields.join(",")
        ),
        rusqlite::params_from_iter(values),
    )
    .map_err(|e| e.to_string())?;
    write_operation(conn, "calendar", "update", id, now_millis())?;
    Ok(())
}

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use tauri::AppHandle;

use super::calendar_types::{
    CalendarByIdPayload, CalendarDto, CalendarGroupDto, CreateCalendarPayload,
    UpdateCalendarPayload,
};
use crate::database::common::{
    db_err, now_millis, release_content_reference, trigger_reconcile, write_operation,
};
use crate::database::schema;

pub(crate) const CALENDAR_COLUMNS: &str =
    "id, title, color, description_content_id, archived, pinned, visible, order_index, group_id, create_time, update_time";

const CALENDAR_DIRECTORY_SQL: &str = "WITH RECURSIVE system_groups(id) AS (
  SELECT id FROM calendar_group WHERE is_system=1
  UNION SELECT g.id FROM calendar_group g JOIN system_groups s ON g.parent_group_id=s.id
) SELECT id,title,color,archived,visible,order_index,create_time,
  (group_id IS NULL OR group_id NOT IN (SELECT id FROM system_groups)) AS editable,
  (archived=0 AND (group_id IS NULL OR group_id NOT IN (SELECT id FROM system_groups))) AS writable FROM calendar";

#[derive(serde::Serialize)]
pub(crate) struct CalendarDirectory {
    pub id: i64,
    title: String,
    color: String,
    archived: bool,
    visible: bool,
    pub writable: bool,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    pub editable: bool,
}

fn directory_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CalendarDirectory> {
    Ok(CalendarDirectory {
        id: row.get(0)?,
        title: row.get(1)?,
        color: row.get(2)?,
        archived: row.get::<_, Option<bool>>(3)?.unwrap_or(false),
        visible: row.get::<_, Option<bool>>(4)?.unwrap_or(false),
        writable: row.get::<_, Option<bool>>(8)?.unwrap_or(false),
        created_at: row.get(6)?,
        editable: row.get::<_, Option<bool>>(7)?.unwrap_or(false),
    })
}

pub(crate) fn get_calendar_directory(
    conn: &Connection,
    id: i64,
) -> Result<Option<CalendarDirectory>, String> {
    conn.query_row(
        &format!("{CALENDAR_DIRECTORY_SQL} WHERE id=?1"),
        [id],
        directory_row,
    )
    .optional()
    .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "read directory", e))
}

pub(crate) fn query_calendar_directory(
    conn: &Connection,
    after_id: i64,
    archived: Option<bool>,
    limit: i64,
) -> Result<Vec<CalendarDirectory>, String> {
    let mut stmt=conn.prepare(&format!("{CALENDAR_DIRECTORY_SQL} WHERE id>?1 AND (?2 IS NULL OR archived=?2) ORDER BY id LIMIT ?3")).map_err(|e| db_err("CALENDAR_QUERY_FAILED", "prepare directory", e))?;
    let rows = stmt
        .query_map(params![after_id, archived, limit], directory_row)
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "query directory", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "parse directory", e))?;
    Ok(rows)
}

pub(crate) fn find_writable_user_calendar(
    conn: &Connection,
    id: Option<i64>,
) -> Result<i64, String> {
    conn.query_row(&format!("SELECT id FROM ({CALENDAR_DIRECTORY_SQL}) WHERE writable=1 AND (?1 IS NULL OR id=?1) ORDER BY order_index,id LIMIT 1"), [id], |row|row.get(0)).optional().map_err(|e|db_err("CALENDAR_QUERY_FAILED","find writable calendar",e))?.ok_or_else(||"请先选择或创建一个可写用户日历".to_owned())
}

type GroupMap = HashMap<i64, (bool, Option<i64>)>;

// 系统日历两层派生判定，对齐桌面 calendar.ts：分组 is_system，或其父分组 is_system；
// 分组/父分组不存在时按非系统处理（桌面 catch 吞错同语义）。
pub(crate) fn load_group_map(conn: &Connection) -> Result<GroupMap, String> {
    let mut stmt = conn
        .prepare("SELECT id, is_system, parent_group_id FROM calendar_group")
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "prepare group map", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)? != 0,
                row.get::<_, Option<i64>>(2)?,
            ))
        })
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "query group map", e))?;
    let mut map = HashMap::new();
    for row in rows {
        let (id, is_system, parent) =
            row.map_err(|e| db_err("CALENDAR_QUERY_FAILED", "parse group row", e))?;
        map.insert(id, (is_system, parent));
    }
    Ok(map)
}

pub(crate) fn is_in_system_group(group_id: Option<i64>, groups: &GroupMap) -> bool {
    let Some(gid) = group_id else {
        return false;
    };
    let Some(&(is_system, parent)) = groups.get(&gid) else {
        return false;
    };
    if is_system {
        return true;
    }
    match parent {
        Some(pid) => groups
            .get(&pid)
            .map_or(false, |&(parent_system, _)| parent_system),
        None => false,
    }
}

pub(crate) fn parse_calendar_row(
    row: &rusqlite::Row,
    groups: &GroupMap,
    event_counts: &HashMap<i64, i64>,
) -> Result<CalendarDto, rusqlite::Error> {
    let group_id: Option<i64> = row.get(8)?;
    Ok(CalendarDto {
        id: row.get(0)?,
        title: row.get(1)?,
        color: row.get(2)?,
        description_content_id: row.get(3)?,
        archived: row.get::<_, i64>(4)? != 0,
        pinned: row.get::<_, i64>(5)? != 0,
        visible: row.get::<_, i64>(6)? != 0,
        order_index: row.get(7)?,
        group_id,
        create_time: row.get(9)?,
        update_time: row.get(10)?,
        is_in_system_group: is_in_system_group(group_id, groups),
        event_count: *event_counts.get(&row.get::<_, i64>(0)?).unwrap_or(&0),
    })
}

fn load_event_counts(conn: &Connection) -> Result<HashMap<i64, i64>, String> {
    let mut stmt = conn
        .prepare("SELECT calendar_id, COUNT(*) FROM calendar_event GROUP BY calendar_id")
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "prepare event counts", e))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "query event counts", e))?;
    let mut map = HashMap::new();
    for row in rows {
        let (calendar_id, count) =
            row.map_err(|e| db_err("CALENDAR_QUERY_FAILED", "parse event count", e))?;
        map.insert(calendar_id, count);
    }
    Ok(map)
}

fn query_all_calendars(conn: &Connection) -> Result<Vec<CalendarDto>, String> {
    let groups = load_group_map(conn)?;
    let event_counts = load_event_counts(conn)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {CALENDAR_COLUMNS} FROM calendar ORDER BY order_index ASC, create_time DESC"
        ))
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "prepare list calendars", e))?;
    let rows = stmt
        .query_map([], |row| parse_calendar_row(row, &groups, &event_counts))
        .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "query calendars", e))?;
    let mut calendars = Vec::new();
    for row in rows {
        calendars.push(row.map_err(|e| db_err("CALENDAR_QUERY_FAILED", "parse calendar row", e))?);
    }
    Ok(calendars)
}

pub(crate) fn query_calendar_by_id(
    conn: &Connection,
    id: i64,
) -> Result<Option<CalendarDto>, String> {
    let groups = load_group_map(conn)?;
    let event_counts = load_event_counts(conn)?;
    conn.query_row(
        &format!("SELECT {CALENDAR_COLUMNS} FROM calendar WHERE id = ?1"),
        params![id],
        |row| parse_calendar_row(row, &groups, &event_counts),
    )
    .optional()
    .map_err(|e| db_err("CALENDAR_QUERY_FAILED", "get calendar by id", e))
}

// ── 分组 ──

#[tauri::command]
pub fn calendar_group_get_all(app: AppHandle) -> Result<Vec<CalendarGroupDto>, String> {
    let conn = schema::open_active_database(&app)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, is_system, parent_group_id, order_index, create_time, update_time \
             FROM calendar_group ORDER BY is_system DESC, order_index ASC, create_time ASC",
        )
        .map_err(|e| db_err("CALENDAR_GROUP_QUERY_FAILED", "prepare groups", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CalendarGroupDto {
                id: row.get(0)?,
                name: row.get(1)?,
                is_system: row.get::<_, i64>(2)? != 0,
                parent_group_id: row.get(3)?,
                order_index: row.get(4)?,
                create_time: row.get(5)?,
                update_time: row.get(6)?,
            })
        })
        .map_err(|e| db_err("CALENDAR_GROUP_QUERY_FAILED", "query groups", e))?;
    let mut groups = Vec::new();
    for row in rows {
        groups.push(row.map_err(|e| db_err("CALENDAR_GROUP_QUERY_FAILED", "parse group row", e))?);
    }
    Ok(groups)
}

// ── 日历 ──

#[tauri::command]
pub fn calendar_get_all(app: AppHandle) -> Result<Vec<CalendarDto>, String> {
    let conn = schema::open_active_database(&app)?;
    query_all_calendars(&conn)
}

#[tauri::command]
pub fn calendar_create(
    app: AppHandle,
    payload: CreateCalendarPayload,
) -> Result<CalendarDto, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| db_err("CALENDAR_CREATE_FAILED", "begin transaction", e))?;
    let id = create_calendar_in(&tx, payload)?;
    tx.commit()
        .map_err(|e| db_err("CALENDAR_CREATE_FAILED", "commit calendar", e))?;
    trigger_reconcile(&app);
    query_calendar_by_id(&conn, id)?.ok_or_else(|| "CALENDAR_NOT_FOUND: 日历不存在".to_string())
}

#[tauri::command]
pub fn calendar_update(
    app: AppHandle,
    payload: UpdateCalendarPayload,
) -> Result<CalendarDto, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| db_err("CALENDAR_UPDATE_FAILED", "begin transaction", e))?;
    let current = query_calendar_by_id(&tx, payload.id)?
        .ok_or_else(|| "CALENDAR_NOT_FOUND: 日历不存在".to_string())?;
    let now = now_millis();
    // 对齐桌面 updateCalendar：全字段覆盖（前端以完整对象提交），nullish 回退在 DTO 层完成
    tx.execute(
        "
        UPDATE calendar
        SET title = ?1, color = ?2, archived = ?3, pinned = ?4, visible = ?5,
            order_index = ?6, group_id = ?7, update_time = ?8
        WHERE id = ?9
        ",
        params![
            payload.title.unwrap_or(current.title),
            payload.color.unwrap_or(current.color),
            payload.archived.unwrap_or(current.archived),
            payload.pinned.unwrap_or(current.pinned),
            payload.visible.unwrap_or(current.visible),
            payload.order_index.unwrap_or(current.order_index),
            payload.group_id.unwrap_or(current.group_id),
            now,
            payload.id,
        ],
    )
    .map_err(|e| db_err("CALENDAR_UPDATE_FAILED", "update calendar", e))?;
    write_operation(&tx, "calendar", "update", payload.id, now)?;
    tx.commit()
        .map_err(|e| db_err("CALENDAR_UPDATE_FAILED", "commit calendar", e))?;
    trigger_reconcile(&app);
    query_calendar_by_id(&conn, payload.id)?
        .ok_or_else(|| "CALENDAR_NOT_FOUND: 日历不存在".to_string())
}

// 事件、关联映射、内容引用与操作日志随日历一起提交或回滚。
#[tauri::command]
pub fn calendar_delete(app: AppHandle, payload: CalendarByIdPayload) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "begin transaction", e))?;
    delete_calendar_in_tx(&tx, payload.id)?;
    tx.commit()
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "commit delete calendar", e))?;
    trigger_reconcile(&app);
    Ok(payload.id)
}

fn delete_calendar_in_tx(tx: &rusqlite::Transaction<'_>, id: i64) -> Result<(), String> {
    let current = query_calendar_by_id(tx, id)?
        .ok_or_else(|| "CALENDAR_NOT_FOUND: 日历不存在".to_string())?;
    if current.is_in_system_group {
        return Err("CALENDAR_SYSTEM_READONLY: 系统日历不可删除".to_string());
    }

    let mut stmt = tx
        .prepare("SELECT id, detail_content_id FROM calendar_event WHERE calendar_id = ?1")
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "prepare events query", e))?;
    let rows = stmt
        .query_map(params![id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "query events", e))?;
    let mut event_ids = Vec::new();
    for row in rows {
        let (event_id, content_id) =
            row.map_err(|e| db_err("CALENDAR_DELETE_FAILED", "parse event row", e))?;
        if content_id > 0 {
            release_content_reference(tx, content_id)?;
        }
        event_ids.push(event_id);
    }
    drop(stmt);
    let now = now_millis();
    for event_id in event_ids {
        write_operation(tx, "calendar_event", "delete", event_id, now)?;
        tx.execute(
            "DELETE FROM todo_schedule_occurrence WHERE calendar_event_id = ?1",
            params![event_id],
        )
        .map_err(|e| {
            db_err(
                "CALENDAR_DELETE_FAILED",
                "delete todo schedule occurrence",
                e,
            )
        })?;
        tx.execute(
            "DELETE FROM doc_task_calendar_link WHERE calendar_event_id = ?1",
            params![event_id],
        )
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "delete doc task calendar link", e))?;
        tx.execute(
            "DELETE FROM todo_calendar_mapping WHERE calendar_event_id = ?1",
            params![event_id],
        )
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "delete todo calendar mapping", e))?;
        tx.execute(
            "DELETE FROM pomodoro_calendar_mapping WHERE calendar_event_id = ?1",
            params![event_id],
        )
        .map_err(|e| {
            db_err(
                "CALENDAR_DELETE_FAILED",
                "delete pomodoro calendar mapping",
                e,
            )
        })?;
        tx.execute(
            "DELETE FROM calendar_event WHERE id = ?1",
            params![event_id],
        )
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "delete event", e))?;
    }
    if current.description_content_id > 0 {
        release_content_reference(tx, current.description_content_id)?;
    }
    write_operation(tx, "calendar", "delete", id, now)?;
    tx.execute("DELETE FROM calendar WHERE id = ?1", params![id])
        .map_err(|e| db_err("CALENDAR_DELETE_FAILED", "delete calendar", e))?;
    Ok(())
}

// 供其他域（番茄钟桥、范围查询）在事务内复用的内容透传助手
pub(crate) fn content_by_id(conn: &Connection, content_id: i64) -> Result<Option<Value>, String> {
    if content_id <= 0 {
        return Ok(None);
    }
    conn.query_row(
        "SELECT content FROM content_snapshots WHERE id = ?1",
        params![content_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|e| db_err("CONTENT_QUERY_FAILED", "get content by id", e))?
    .map(|text| {
        serde_json::from_str::<Value>(&text)
            .map_err(|e| db_err("CONTENT_INVALID", "parse content", e))
    })
    .transpose()
}

#[cfg(test)]
mod deletion_tests {
    use super::*;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&db).unwrap();
        db.execute_batch("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,1,'[]',0,2),(3,1,1,'[]',0,1);
            INSERT INTO calendar(id,title,color,description_content_id,create_time,update_time) VALUES(1,'删除','blue',3,1,1),(2,'保留','blue',0,1,1);
            INSERT INTO calendar_event(id,calendar_id,title,detail_content_id,start_date,create_time,update_time) VALUES(1,1,'删除',1,0,1,1),(2,2,'保留',1,0,1,1);
            INSERT INTO todo_schedule_occurrence VALUES(1,'s','2026-12-05'),(2,'s','2026-12-06');
            INSERT INTO doc_task_calendar_link(calendar_event_id,content_id,content_created_at,task_id,create_time) VALUES(1,9,1,'a',1),(2,9,1,'b',1);
            INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,create_time) VALUES(9,1,'deadline',1),(9,2,'deadline',1);
            INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time) VALUES(9,1,1),(9,2,1);
            INSERT INTO item_reminder VALUES('event',1,0),('event',2,0);").unwrap();
        db
    }

    #[test]
    fn deleting_a_calendar_removes_only_its_links_and_records_each_deleted_event() {
        let mut db = database();
        let tx = db.transaction().unwrap();
        delete_calendar_in_tx(&tx, 1).unwrap();
        tx.commit().unwrap();
        for table in [
            "todo_schedule_occurrence",
            "doc_task_calendar_link",
            "todo_calendar_mapping",
            "pomodoro_calendar_mapping",
        ] {
            let ids = db
                .prepare(&format!("SELECT calendar_event_id FROM {table}"))
                .unwrap()
                .query_map([], |row| row.get::<_, i64>(0))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            assert_eq!(ids, [2], "{table} 不得留下孤儿或误删其他日历的关联");
        }
        let remaining: Vec<i64> = db
            .prepare("SELECT owner_id FROM item_reminder WHERE owner_type='event'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(remaining, [2]);
        let references: (i64,i64) = db.query_row("SELECT (SELECT ref_count FROM contents WHERE id=1),(SELECT ref_count FROM contents WHERE id=3)", [], |row| Ok((row.get(0)?,row.get(1)?))).unwrap();
        assert_eq!(references, (1, 0));
        let operations: Vec<(String,i64)> = db.prepare("SELECT operation_content_type,operation_id FROM operation WHERE operation_action='delete' ORDER BY operation_content_type").unwrap().query_map([],|row|Ok((row.get(0)?,row.get(1)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        assert_eq!(
            operations,
            vec![("calendar".into(), 1), ("calendar_event".into(), 1)]
        );
    }

    #[test]
    fn failed_calendar_deletion_rolls_back_links_references_and_operations() {
        let mut db = database();
        db.execute_batch("CREATE TRIGGER reject_calendar_delete BEFORE DELETE ON calendar BEGIN SELECT RAISE(ABORT,'test deletion failure'); END;").unwrap();
        let result = (|| -> Result<(), String> {
            let tx = db.transaction().map_err(|e| e.to_string())?;
            delete_calendar_in_tx(&tx, 1)?;
            tx.commit().map_err(|e| e.to_string())
        })();
        assert!(result.is_err());
        for table in [
            "calendar",
            "calendar_event",
            "todo_schedule_occurrence",
            "doc_task_calendar_link",
            "todo_calendar_mapping",
            "pomodoro_calendar_mapping",
            "item_reminder",
        ] {
            let count: i64 = db
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 2, "{table} 必须随失败的删除一起回滚");
        }
        let references: (i64,i64,i64) = db.query_row("SELECT (SELECT ref_count FROM contents WHERE id=1),(SELECT ref_count FROM contents WHERE id=3),(SELECT COUNT(*) FROM operation)", [], |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
        assert_eq!(references, (2, 1, 0));
    }
}
