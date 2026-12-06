pub(crate) fn update_group_in(
    conn: &Connection,
    payload: UpdateTodoGroupPayload,
    clear_color: bool,
) -> Result<TodoGroup, String> {
    let current = conn
        .query_row(
            "
            SELECT id, title, color, sort_index, is_archived, is_system, system_type, create_time, update_time
            FROM todo_group WHERE id = ?1
            ",
            params![payload.id],
            parse_group_row,
        )
        .optional()
        .map_err(|e| format_db_error("TODO_GROUP_UPDATE_FAILED", "query current group", e))?
        .ok_or_else(|| "TODO_GROUP_NOT_FOUND: todo group does not exist".to_string())?;

    let now = now_millis();
    if !current.is_system {
        if let Some(ref title) = payload.title {
            if title != &current.title {
                for name in [&current.title, title] {
                    conn.execute("INSERT OR IGNORE INTO doc_task_group_names(group_id,group_created_at,title) VALUES(?1,?2,?3)",params![current.id,current.create_time,name]).map_err(|e|e.to_string())?;
                }
            }
        }
    }
    if current.is_system {
        conn.execute(
            "UPDATE todo_group SET color = ?1, update_time = ?2 WHERE id = ?3",
            params![
                if clear_color {
                    None
                } else {
                    payload.color.or(current.color)
                },
                now,
                payload.id
            ],
        )
        .map_err(|e| format_db_error("TODO_GROUP_UPDATE_FAILED", "update system group", e))?;
    } else {
        conn.execute(
            "
            UPDATE todo_group
            SET title = ?1, color = ?2, sort_index = ?3, is_archived = ?4, update_time = ?5
            WHERE id = ?6
            ",
            params![
                payload.title.unwrap_or(current.title),
                if clear_color {
                    None
                } else {
                    payload.color.or(current.color)
                },
                payload.sort_index.unwrap_or(current.sort_index),
                if payload.is_archived.unwrap_or(current.is_archived) {
                    1
                } else {
                    0
                },
                now,
                payload.id
            ],
        )
        .map_err(|e| format_db_error("TODO_GROUP_UPDATE_FAILED", "update group", e))?;
    }

    let group = conn
        .query_row(
            "
            SELECT id, title, color, sort_index, is_archived, is_system, system_type, create_time, update_time
            FROM todo_group WHERE id = ?1
            ",
            params![payload.id],
            parse_group_row,
        )
        .map_err(|e| format_db_error("TODO_GROUP_UPDATE_FAILED", "query updated group", e))?;
    Ok(group)
}

pub(crate) fn patch_group_directory(
    conn: &Connection,
    id: i64,
    patch: &Value,
) -> Result<(), String> {
    if !get_group_directory(conn, id)?.is_some_and(|g| g.editable) {
        return Err("目录不存在或系统目录不可编辑".into());
    }
    update_group_in(
        conn,
        UpdateTodoGroupPayload {
            id,
            title: patch["title"].as_str().map(str::to_owned),
            color: patch["color"].as_str().map(str::to_owned),
            sort_index: None,
            is_archived: None,
        },
        patch.get("color").is_some_and(Value::is_null),
    )?;
    Ok(())
}

pub(crate) fn create_group_in(
    conn: &Connection,
    payload: CreateTodoGroupPayload,
) -> Result<TodoGroup, String> {
    let now = now_millis();
    let max_sort = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_index), 0) FROM todo_group",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|e| format_db_error("TODO_GROUP_CREATE_FAILED", "query max sort", e))?;
    conn.execute(
        "
        INSERT INTO todo_group (title, color, sort_index, is_archived, is_system, system_type, create_time, update_time)
        VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?6)
        ",
        params![
            payload.title,
            payload.color,
            max_sort + 1024,
            if payload.is_system.unwrap_or(false) { 1 } else { 0 },
            payload.system_type,
            now
        ],
    )
    .map_err(|e| format_db_error("TODO_GROUP_CREATE_FAILED", "insert group", e))?;
    let id = conn.last_insert_rowid();
    let group = conn
        .query_row(
            "
            SELECT id, title, color, sort_index, is_archived, is_system, system_type, create_time, update_time
            FROM todo_group WHERE id = ?1
            ",
            params![id],
            parse_group_row,
        )
        .map_err(|e| format_db_error("TODO_GROUP_CREATE_FAILED", "query created group", e))?;
    Ok(group)
}

use super::*;
use rusqlite::Connection;

const GROUP_DIRECTORY_SQL: &str =
    "SELECT id,title,is_archived,(is_archived=0) AS writable,color,create_time,(COALESCE(is_system,0)=0) AS editable,COALESCE(is_system,0) AS is_system,system_type FROM todo_group";

#[derive(serde::Serialize)]
pub(crate) struct TodoGroupDirectory {
    pub id: i64,
    title: String,
    archived: bool,
    pub writable: bool,
    color: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    pub editable: bool,
    pub kind: &'static str,
}

fn directory_row(row: &Row<'_>) -> rusqlite::Result<TodoGroupDirectory> {
    let is_system = row.get::<_, Option<bool>>(7)?.unwrap_or(false);
    let system_type = row.get::<_, Option<String>>(8)?;
    let kind = if !is_system {
        "user"
    } else if system_type.as_deref() == Some("inbox") {
        "inbox"
    } else {
        "system"
    };
    Ok(TodoGroupDirectory {
        color: row.get(4)?,
        created_at: row.get(5)?,
        editable: row.get::<_, Option<bool>>(6)?.unwrap_or(false),
        kind,
        id: row.get(0)?,
        title: row.get(1)?,
        archived: row.get::<_, Option<bool>>(2)?.unwrap_or(false),
        writable: row.get::<_, Option<bool>>(3)?.unwrap_or(false),
    })
}

pub(crate) fn get_group_directory(
    conn: &Connection,
    id: i64,
) -> Result<Option<TodoGroupDirectory>, String> {
    conn.query_row(
        &format!("{GROUP_DIRECTORY_SQL} WHERE id=?1"),
        [id],
        directory_row,
    )
    .optional()
    .map_err(|e| format_db_error("TODO_GROUP_QUERY_FAILED", "read directory", e))
}

pub(crate) fn query_group_directory(
    conn: &Connection,
    after_id: i64,
    archived: Option<bool>,
    limit: i64,
) -> Result<Vec<TodoGroupDirectory>, String> {
    let mut stmt=conn.prepare(&format!("{GROUP_DIRECTORY_SQL} WHERE id>?1 AND (?2 IS NULL OR is_archived=?2) ORDER BY id LIMIT ?3")).map_err(|e|format_db_error("TODO_GROUP_QUERY_FAILED","prepare directory",e))?;
    let rows = stmt
        .query_map(params![after_id, archived, limit], directory_row)
        .map_err(|e| format_db_error("TODO_GROUP_QUERY_FAILED", "query directory", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format_db_error("TODO_GROUP_QUERY_FAILED", "parse directory", e))?;
    Ok(rows)
}

pub(crate) fn is_writable_group(conn: &Connection, id: i64) -> Result<bool, String> {
    Ok(get_group_directory(conn, id)?.is_some_and(|group| group.writable))
}

pub(crate) fn ensure_system_groups(tx: &Transaction<'_>) -> Result<(), String> {
    let now = now_millis();
    let mut stmt = tx
        .prepare("SELECT system_type FROM todo_group WHERE is_system = 1")
        .map_err(|e| format_db_error("TODO_GROUP_INIT_FAILED", "prepare system group query", e))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, Option<String>>(0))
        .map_err(|e| format_db_error("TODO_GROUP_INIT_FAILED", "query system groups", e))?;
    let mut existing = std::collections::HashSet::new();
    for row in rows {
        if let Ok(Some(system_type)) = row {
            existing.insert(system_type);
        }
    }

    for (system_type, title, sort_index) in SYSTEM_GROUPS.iter() {
        if existing.contains(*system_type) {
            continue;
        }
        tx.execute(
            "
            INSERT INTO todo_group (title, color, sort_index, is_archived, is_system, system_type, create_time, update_time)
            VALUES (?1, NULL, ?2, 0, 1, ?3, ?4, ?4)
            ",
            params![title, sort_index, system_type, now],
        )
        .map_err(|e| format_db_error("TODO_GROUP_INIT_FAILED", "insert system group", e))?;
    }
    Ok(())
}

#[tauri::command]
pub fn todo_list_groups(app: AppHandle) -> Result<Vec<TodoGroup>, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "begin transaction", e))?;
    ensure_system_groups(&tx)?;
    let mut groups = vec![];
    {
        let mut stmt = tx
            .prepare(
                "
                SELECT id, title, color, sort_index, is_archived, is_system, system_type, create_time, update_time
                FROM todo_group
                WHERE is_archived = 0 AND (is_system = 0 OR system_type = 'inbox')
                ORDER BY CASE WHEN system_type = 'inbox' THEN 0 ELSE 1 END, sort_index ASC, create_time ASC
                ",
            )
            .map_err(|e| format_db_error("TODO_QUERY_FAILED", "prepare list groups", e))?;
        let rows = stmt
            .query_map([], parse_group_row)
            .map_err(|e| format_db_error("TODO_QUERY_FAILED", "query groups", e))?;
        for row in rows {
            groups
                .push(row.map_err(|e| format_db_error("TODO_QUERY_FAILED", "parse group row", e))?);
        }
    }
    tx.commit()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "commit transaction", e))?;
    Ok(groups)
}

#[tauri::command]
pub fn todo_get_system_groups(app: AppHandle) -> Result<Vec<TodoGroup>, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "begin transaction", e))?;
    ensure_system_groups(&tx)?;
    let mut groups = vec![];
    {
        let mut stmt = tx
            .prepare(
                "
                SELECT id, title, color, sort_index, is_archived, is_system, system_type, create_time, update_time
                FROM todo_group
                WHERE is_system = 1
                ORDER BY sort_index ASC, create_time ASC
                ",
            )
            .map_err(|e| format_db_error("TODO_QUERY_FAILED", "prepare system groups", e))?;
        let rows = stmt
            .query_map([], parse_group_row)
            .map_err(|e| format_db_error("TODO_QUERY_FAILED", "query system groups", e))?;
        for row in rows {
            groups.push(
                row.map_err(|e| format_db_error("TODO_QUERY_FAILED", "parse system group", e))?,
            );
        }
    }
    tx.commit()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "commit transaction", e))?;
    Ok(groups)
}

#[tauri::command]
pub fn todo_create_group(
    app: AppHandle,
    payload: CreateTodoGroupPayload,
) -> Result<TodoGroup, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_GROUP_CREATE_FAILED", "begin transaction", e))?;
    let group = create_group_in(&tx, payload)?;
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_GROUP_CREATE_FAILED", "commit transaction", e))?;
    Ok(group)
}

#[tauri::command]
pub fn todo_update_group(
    app: AppHandle,
    payload: UpdateTodoGroupPayload,
) -> Result<TodoGroup, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_GROUP_UPDATE_FAILED", "begin transaction", e))?;
    let group = update_group_in(&tx, payload, false)?;
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_GROUP_UPDATE_FAILED", "commit transaction", e))?;
    super::super::common::trigger_reconcile(&app);
    Ok(group)
}

#[tauri::command]
pub fn todo_archive_group(app: AppHandle, payload: ArchiveTodoGroupPayload) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_GROUP_ARCHIVE_FAILED", "begin transaction", e))?;
    let is_system = tx
        .query_row(
            "SELECT is_system FROM todo_group WHERE id = ?1 LIMIT 1",
            params![payload.id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| format_db_error("TODO_GROUP_ARCHIVE_FAILED", "query group", e))?
        .ok_or_else(|| "TODO_GROUP_NOT_FOUND: todo group does not exist".to_string())?;
    if is_system == 1 {
        return Err("TODO_GROUP_INVALID: cannot archive system group".to_string());
    }
    let changed = tx
        .execute(
            "UPDATE todo_group SET is_archived = ?1, update_time = ?2 WHERE id = ?3",
            params![
                if payload.is_archived { 1 } else { 0 },
                now_millis(),
                payload.id
            ],
        )
        .map_err(|e| format_db_error("TODO_GROUP_ARCHIVE_FAILED", "archive group", e))?;
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_GROUP_ARCHIVE_FAILED", "commit transaction", e))?;
    super::super::common::trigger_reconcile(&app);
    Ok(changed as i64)
}

#[tauri::command]
pub fn todo_reorder_groups(app: AppHandle, payload: ReorderGroupsPayload) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_GROUP_REORDER_FAILED", "begin transaction", e))?;
    let now = now_millis();
    for (index, id) in payload.ordered_ids.iter().enumerate() {
        tx.execute(
            "UPDATE todo_group SET sort_index = ?1, update_time = ?2 WHERE id = ?3 AND is_system = 0",
            params![((index as i64) + 1) * 1024, now, *id],
        )
        .map_err(|e| format_db_error("TODO_GROUP_REORDER_FAILED", "update group order", e))?;
    }
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_GROUP_REORDER_FAILED", "commit transaction", e))?;
    Ok(payload.ordered_ids.len() as i64)
}

#[tauri::command]
pub fn todo_get_group_stats(app: AppHandle) -> Result<Vec<TodoGroupStats>, String> {
    let conn = schema::open_active_database(&app)?;
    let now = now_millis();
    let mut stmt = conn
        .prepare(
            "
            SELECT
              group_id,
              COUNT(1) AS total,
              SUM(CASE WHEN is_completed = 0 THEN 1 ELSE 0 END) AS uncompleted,
              SUM(CASE WHEN is_completed = 0 AND due_at IS NOT NULL AND due_at < ?1 THEN 1 ELSE 0 END) AS overdue
            FROM todo_item
            WHERE is_archived = 0
            GROUP BY group_id
            ",
        )
        .map_err(|e| format_db_error("TODO_STATS_FAILED", "prepare stats query", e))?;
    let rows = stmt
        .query_map(params![now], |row| {
            Ok(TodoGroupStats {
                group_id: row.get(0)?,
                total: row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                uncompleted: row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                overdue: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
            })
        })
        .map_err(|e| format_db_error("TODO_STATS_FAILED", "query stats", e))?;
    let mut stats = vec![];
    for row in rows {
        stats.push(row.map_err(|e| format_db_error("TODO_STATS_FAILED", "parse stats row", e))?);
    }
    Ok(stats)
}

#[tauri::command]
pub fn todo_get_system_group_stats(app: AppHandle) -> Result<Vec<TodoGroupStats>, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_STATS_FAILED", "begin transaction", e))?;
    ensure_system_groups(&tx)?;
    let mut type_to_group = std::collections::HashMap::new();
    {
        let mut group_stmt = tx
            .prepare("SELECT id, system_type FROM todo_group WHERE is_system = 1")
            .map_err(|e| format_db_error("TODO_STATS_FAILED", "prepare system group query", e))?;
        let group_rows = group_stmt
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(|e| format_db_error("TODO_STATS_FAILED", "query system groups", e))?;
        for row in group_rows {
            let (id, system_type) =
                row.map_err(|e| format_db_error("TODO_STATS_FAILED", "parse system group row", e))?;
            if let Some(t) = system_type {
                type_to_group.insert(t, id);
            }
        }
    }
    let now = now_millis();
    let all_row = tx
        .query_row(
            "
            SELECT
              COUNT(1) AS total,
              SUM(CASE WHEN is_completed = 0 THEN 1 ELSE 0 END) AS uncompleted,
              SUM(CASE WHEN is_completed = 0 AND due_at IS NOT NULL AND due_at < ?1 THEN 1 ELSE 0 END) AS overdue
            FROM todo_item
            WHERE is_archived = 0
            ",
            params![now],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?.unwrap_or(0),
                    row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                    row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                ))
            },
        )
        .map_err(|e| format_db_error("TODO_STATS_FAILED", "query all stats", e))?;

    let mut stats = Vec::new();
    if let Some(group_id) = type_to_group.get("all") {
        stats.push(TodoGroupStats {
            group_id: *group_id,
            total: all_row.0,
            uncompleted: all_row.1,
            overdue: all_row.2,
        });
    }

    if let Some(inbox_id) = type_to_group.get("inbox") {
        let inbox_row = tx
            .query_row(
                "
                SELECT
                  COUNT(1) AS total,
                  SUM(CASE WHEN is_completed = 0 THEN 1 ELSE 0 END) AS uncompleted,
                  SUM(CASE WHEN is_completed = 0 AND due_at IS NOT NULL AND due_at < ?1 THEN 1 ELSE 0 END) AS overdue
                FROM todo_item
                WHERE group_id = ?2 AND is_archived = 0
                ",
                params![now, inbox_id],
                |row| {
                    Ok((
                        row.get::<_, Option<i64>>(0)?.unwrap_or(0),
                        row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                    ))
                },
            )
            .map_err(|e| format_db_error("TODO_STATS_FAILED", "query inbox stats", e))?;
        stats.push(TodoGroupStats {
            group_id: *inbox_id,
            total: inbox_row.0,
            uncompleted: inbox_row.1,
            overdue: inbox_row.2,
        });
    }

    {
        let mut stmt = tx
            .prepare(
                "
                SELECT
                  type,
                  COUNT(1) AS total,
                  SUM(CASE WHEN is_completed = 0 THEN 1 ELSE 0 END) AS uncompleted,
                  SUM(CASE WHEN is_completed = 0 AND due_at IS NOT NULL AND due_at < ?1 THEN 1 ELSE 0 END) AS overdue
                FROM todo_item
                WHERE is_archived = 0
                GROUP BY type
                ",
            )
            .map_err(|e| format_db_error("TODO_STATS_FAILED", "prepare type stats query", e))?;
        let rows = stmt
            .query_map(params![now], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                    row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                    row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                ))
            })
            .map_err(|e| format_db_error("TODO_STATS_FAILED", "query type stats", e))?;
        for row in rows {
            let (item_type, total, uncompleted, overdue) =
                row.map_err(|e| format_db_error("TODO_STATS_FAILED", "parse type stats row", e))?;
            if let Some(group_id) = type_to_group.get(&item_type) {
                stats.push(TodoGroupStats {
                    group_id: *group_id,
                    total,
                    uncompleted,
                    overdue,
                });
            }
        }
    }
    tx.commit()
        .map_err(|e| format_db_error("TODO_STATS_FAILED", "commit transaction", e))?;
    Ok(stats)
}
