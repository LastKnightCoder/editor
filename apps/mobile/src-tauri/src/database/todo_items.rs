use super::*;
use crate::database::common::release_content_reference;

#[cfg(test)]
mod creation_tests {
    use super::*;
    use rusqlite::Connection;
    use serde_json::json;
    use sha2::{Digest, Sha256};

    #[test]
    fn moving_a_task_keeps_its_complete_subtree_in_the_destination_group_and_rolls_back_together() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&conn).unwrap();
        conn.execute_batch("INSERT INTO todo_group(id,title,create_time,update_time) VALUES(1,'原目录',1,1),(2,'目标目录',1,1);
          INSERT INTO todo_item(id,group_id,parent_id,title,create_time,update_time) VALUES
          (1,1,NULL,'父任务',10,10),(2,1,1,'子任务',11,11),(3,1,2,'孙任务',12,12),
          (4,1,NULL,'独立任务',13,13),(5,2,NULL,'目标父任务',14,14);").unwrap();
        let payload: MoveAndReorderPayload = serde_json::from_value(json!({
            "id":1,"toGroupId":2,"toParentId":5
        }))
        .unwrap();
        let tx = conn.transaction().unwrap();
        let moved = move_and_reorder_in_tx(&tx, &payload).unwrap();
        assert_eq!(moved.group_id, 2);
        assert_eq!(moved.parent_id, Some(5));
        tx.commit().unwrap();
        let facts = |conn: &Connection| {
            conn.prepare("SELECT id,group_id,parent_id FROM todo_item ORDER BY id")
                .unwrap()
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(
            facts(&conn),
            vec![
                (1, 2, Some(5)),
                (2, 2, Some(1)),
                (3, 2, Some(2)),
                (4, 1, None),
                (5, 2, None)
            ]
        );
        conn.execute_batch("CREATE TEMP TRIGGER reject_subtree_move BEFORE UPDATE OF group_id ON todo_item WHEN NEW.id=3 BEGIN SELECT RAISE(ABORT,'subtree-move-failure'); END;").unwrap();
        let before = facts(&conn);
        let notifications: i64 = conn
            .query_row("SELECT COUNT(*) FROM data_change_log", [], |row| row.get(0))
            .unwrap();
        let payload: MoveAndReorderPayload =
            serde_json::from_value(json!({"id":1,"toGroupId":1,"toParentId":null})).unwrap();
        let tx = conn.transaction().unwrap();
        assert!(move_and_reorder_in_tx(&tx, &payload)
            .unwrap_err()
            .contains("subtree-move-failure"));
        drop(tx);
        assert_eq!(facts(&conn), before);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM data_change_log", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            notifications
        );
        assert_eq!(
            conn.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }

    #[test]
    fn prepared_description_and_todo_share_the_original_transaction() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO todo_group(id,title,create_time,update_time) VALUES(1,'测试',1,1)",
            [],
        )
        .unwrap();
        let contract = json!({"format":2,"domain":"editor-node","owner":"test.note","type":"test.note","dataVersion":1,"kind":"block","isVoid":false,"textFields":["source"],"structuredFields":[],"resources":[]});
        let id = format!(
            "{:x}",
            Sha256::digest(serde_json::to_string(&contract).unwrap().as_bytes())
        );
        let payload: CreateTodoItemPayload = serde_json::from_value(json!({
            "groupId": 1, "title": "待办", "descriptionCount": 2,
            "descriptionContent": [{"type":"test.note","tauContract":id,"source":"hello world","children":[]}],
            "contracts": {id.clone(): contract}
        })).unwrap();
        let zone = crate::database::calendar_time::CalendarTimeZone(chrono_tz::UTC);
        let tx = conn.transaction().unwrap();
        let item = create_item_with_payload(&tx, &payload, zone).unwrap();
        let content_id = item.description_content_id.unwrap();
        assert_eq!(
            item.description_content.unwrap()[0]["source"],
            "hello world"
        );
        let stored: String = tx
            .query_row(
                "SELECT contract_ids FROM content_documents WHERE content_id=?1",
                [content_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            crate::database::contract_storage::read(&tx, &stored).unwrap(),
            payload.contracts.clone().unwrap()
        );
        tx.commit().unwrap();

        // 正文已写入后让业务实体失败，事务必须连正文及契约一起回滚。
        conn.execute_batch("CREATE TEMP TRIGGER reject_todo BEFORE INSERT ON todo_item BEGIN SELECT RAISE(ABORT,'测试回滚'); END;").unwrap();
        let tx = conn.transaction().unwrap();
        assert!(create_item_with_payload(&tx, &payload, zone).is_err());
        drop(tx);
        for table in ["todo_item", "contents", "content_documents"] {
            assert_eq!(
                conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
        }
        conn.execute_batch("DROP TRIGGER reject_todo").unwrap();
        let mut missing = payload;
        missing.contracts = None;
        let tx = conn.transaction().unwrap();
        assert!(create_item_with_payload(&tx, &missing, zone)
            .unwrap_err()
            .starts_with("CONTENT_CONTRACT_INVALID:"));
        drop(tx);
        assert_eq!(
            conn.query_row("SELECT count(*) FROM todo_item", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
}

fn get_item_by_id(tx: &Transaction<'_>, id: i64) -> Result<Option<TodoItem>, String> {
    tx.query_row(
        "
        SELECT
          ti.id, ti.group_id, ti.parent_id, ti.title, ti.type, ti.description_content_id,
          c.content AS description_content,
          ti.is_completed, ti.start_at, ti.due_at, ti.remind_before, ti.completed_at,
          ti.sort_index, ti.is_archived, ti.create_time, ti.update_time,
          tr.id, tr.todo_item_id, tr.type, tr.interval, tr.weekdays, tr.month_day, tr.year_month, tr.year_day,
          tr.exclude_holidays, tr.start_date, tr.end_date, tr.max_occurrences, tr.create_time, tr.update_time
        FROM todo_item ti
        LEFT JOIN content_snapshots c ON c.id = ti.description_content_id
        LEFT JOIN todo_recurrence tr ON tr.todo_item_id = ti.id
        WHERE ti.id = ?1
        LIMIT 1
        ",
        params![id],
        parse_item_row,
    )
    .optional()
    .map_err(|e| format_db_error("TODO_QUERY_FAILED", "query todo item", e))
}

fn query_items_with_sql(
    tx: &Transaction<'_>,
    sql: &str,
    params_any: &[&dyn rusqlite::ToSql],
) -> Result<Vec<TodoItem>, String> {
    let mut stmt = tx
        .prepare(sql)
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "prepare item query", e))?;
    let rows = stmt
        .query_map(params_any, parse_item_row)
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "query items", e))?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(|e| format_db_error("TODO_QUERY_FAILED", "parse item row", e))?);
    }
    Ok(items)
}

fn query_max_sort_index(
    tx: &Transaction<'_>,
    group_id: i64,
    parent_id: Option<i64>,
) -> Result<i64, String> {
    if let Some(pid) = parent_id {
        tx.query_row(
            "SELECT COALESCE(MAX(sort_index), 0) FROM todo_item WHERE group_id = ?1 AND parent_id = ?2",
            params![group_id, pid],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|e| format_db_error("TODO_CREATE_FAILED", "query max sort index", e))
    } else {
        tx.query_row(
            "SELECT COALESCE(MAX(sort_index), 0) FROM todo_item WHERE group_id = ?1 AND parent_id IS NULL",
            params![group_id],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|e| format_db_error("TODO_CREATE_FAILED", "query max sort index", e))
    }
}

fn create_item_with_payload(
    tx: &Transaction<'_>,
    payload: &CreateTodoItemPayload,
    time_zone: crate::database::calendar_time::CalendarTimeZone,
) -> Result<TodoItem, String> {
    reject_retired_type(&payload.item_type)?;
    if payload.description_count < 0 || payload.description_count > 9_007_199_254_740_991 {
        return Err("TODO_INVALID_WORD_COUNT: invalid word count".to_string());
    }
    let item_type = normalize_item_type(payload.item_type.clone());
    let sort_index = query_max_sort_index(tx, payload.group_id, payload.parent_id)? + 1024;
    let now = now_millis();
    let description_content_id = if let Some(content) = &payload.description_content {
        Some(insert_content_record(
            tx,
            content,
            payload.contracts.as_ref(),
            payload.description_count,
            now,
        )?)
    } else {
        None
    };

    tx.execute(
        "
        INSERT INTO todo_item
        (id, group_id, parent_id, title, type, description_content_id, is_completed, start_at, due_at, remind_before, completed_at, sort_index, is_archived, create_time, update_time)
        VALUES (?11, ?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, NULL, ?9, 0, ?10, ?10)
        ",
        params![
            payload.group_id,
            payload.parent_id,
            payload.title,
            item_type,
            description_content_id,
            payload.start_at,
            payload.due_at,
            payload.remind_before,
            sort_index,
            now,
            super::super::assistant_tasks::next_id(tx,"todo_item")?
        ],
    )
    .map_err(|e| format_db_error("TODO_CREATE_FAILED", "insert todo item", e))?;
    let item_id = tx.last_insert_rowid();
    todo_calendar_sync::sync_single_item(tx, item_id, time_zone)?;
    get_item_by_id(tx, item_id)?.ok_or_else(|| "TODO_NOT_FOUND: todo item not found".to_string())
}

fn normalize_order_for_siblings(
    tx: &Transaction<'_>,
    group_id: i64,
    parent_id: Option<i64>,
) -> Result<(), String> {
    let mut stmt = if parent_id.is_some() {
        tx.prepare(
            "SELECT id FROM todo_item WHERE group_id = ?1 AND parent_id = ?2 ORDER BY sort_index ASC",
        )
        .map_err(|e| format_db_error("TODO_REORDER_FAILED", "prepare sibling query", e))?
    } else {
        tx.prepare(
            "SELECT id FROM todo_item WHERE group_id = ?1 AND parent_id IS NULL ORDER BY sort_index ASC",
        )
        .map_err(|e| format_db_error("TODO_REORDER_FAILED", "prepare sibling query", e))?
    };

    let mut sibling_ids = Vec::new();
    if let Some(pid) = parent_id {
        let rows = stmt
            .query_map(params![group_id, pid], |row| row.get::<_, i64>(0))
            .map_err(|e| format_db_error("TODO_REORDER_FAILED", "query siblings", e))?;
        for row in rows {
            sibling_ids.push(
                row.map_err(|e| format_db_error("TODO_REORDER_FAILED", "parse sibling row", e))?,
            );
        }
    } else {
        let rows = stmt
            .query_map(params![group_id], |row| row.get::<_, i64>(0))
            .map_err(|e| format_db_error("TODO_REORDER_FAILED", "query siblings", e))?;
        for row in rows {
            sibling_ids.push(
                row.map_err(|e| format_db_error("TODO_REORDER_FAILED", "parse sibling row", e))?,
            );
        }
    }

    let now = now_millis();
    for (index, id) in sibling_ids.into_iter().enumerate() {
        tx.execute(
            "UPDATE todo_item SET sort_index = ?1, update_time = ?2 WHERE id = ?3",
            params![((index as i64) + 1) * 1024, now, id],
        )
        .map_err(|e| format_db_error("TODO_REORDER_FAILED", "normalize sibling order", e))?;
    }
    Ok(())
}

pub(crate) fn move_and_reorder_in_tx(
    tx: &Transaction<'_>,
    payload: &MoveAndReorderPayload,
) -> Result<TodoItem, String> {
    let _cur = get_item_by_id(tx, payload.id)?
        .ok_or_else(|| "TODO_NOT_FOUND: todo item does not exist".to_string())?;
    let now = now_millis();

    let before_sort = payload.before_id.and_then(|id| {
        tx.query_row(
            "SELECT sort_index FROM todo_item WHERE id = ?1 LIMIT 1",
            params![id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
    });
    let after_sort = payload.after_id.and_then(|id| {
        tx.query_row(
            "SELECT sort_index FROM todo_item WHERE id = ?1 LIMIT 1",
            params![id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
    });

    let mut new_sort = if let (Some(before), Some(after)) = (before_sort, after_sort) {
        ((before + after) / 2).max(1)
    } else if let Some(before) = before_sort {
        let prev = tx
            .query_row(
                "
                SELECT sort_index FROM todo_item
                WHERE group_id = ?1 AND ((parent_id IS NULL AND ?2 IS NULL) OR parent_id = ?2) AND sort_index < ?3
                ORDER BY sort_index DESC LIMIT 1
                ",
                params![payload.to_group_id, payload.to_parent_id, before],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| format_db_error("TODO_REORDER_FAILED", "query previous sibling", e))?;
        ((prev.unwrap_or(0) + before) / 2).max(1)
    } else if let Some(after) = after_sort {
        let next = tx
            .query_row(
                "
                SELECT sort_index FROM todo_item
                WHERE group_id = ?1 AND ((parent_id IS NULL AND ?2 IS NULL) OR parent_id = ?2) AND sort_index > ?3
                ORDER BY sort_index ASC LIMIT 1
                ",
                params![payload.to_group_id, payload.to_parent_id, after],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| format_db_error("TODO_REORDER_FAILED", "query next sibling", e))?;
        ((after + next.unwrap_or(after + 1024)) / 2).max(1)
    } else {
        query_max_sort_index(tx, payload.to_group_id, payload.to_parent_id)? + 1024
    };

    if new_sort <= 0 {
        new_sort = 1024;
    }

    tx.execute(
        "
        UPDATE todo_item
        SET group_id = ?1, parent_id = ?2, sort_index = ?3, update_time = ?4
        WHERE id = ?5
        ",
        params![
            payload.to_group_id,
            payload.to_parent_id,
            new_sort,
            now,
            payload.id
        ],
    )
    .map_err(|e| format_db_error("TODO_REORDER_FAILED", "update todo order", e))?;

    // 子树沿用根任务的目录，避免跨目录移动后把子任务留成孤儿。
    tx.execute(
        "WITH RECURSIVE descendants(id) AS (
          SELECT id FROM todo_item WHERE parent_id=?1
          UNION
          SELECT child.id FROM todo_item child JOIN descendants parent ON child.parent_id=parent.id
        )
        UPDATE todo_item SET group_id=?2,update_time=?3
        WHERE id IN(SELECT id FROM descendants) AND group_id!=?2",
        params![payload.id, payload.to_group_id, now],
    )
    .map_err(|e| format_db_error("TODO_REORDER_FAILED", "move descendant groups", e))?;

    normalize_order_for_siblings(tx, payload.to_group_id, payload.to_parent_id)?;
    get_item_by_id(tx, payload.id)?.ok_or_else(|| "TODO_NOT_FOUND: todo item not found".to_string())
}

pub(super) fn delete_recurrence_by_item_in_tx(
    tx: &Transaction<'_>,
    todo_item_id: i64,
) -> Result<(), String> {
    let recurrence_id = tx
        .query_row(
            "SELECT id FROM todo_recurrence WHERE todo_item_id = ?1 LIMIT 1",
            params![todo_item_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| {
            format_db_error(
                "TODO_RECURRENCE_DELETE_FAILED",
                "query recurrence by item",
                e,
            )
        })?;
    if let Some(rid) = recurrence_id {
        tx.execute(
            "DELETE FROM todo_recurrence_completion WHERE recurrence_id = ?1",
            params![rid],
        )
        .map_err(|e| {
            format_db_error(
                "TODO_RECURRENCE_DELETE_FAILED",
                "delete recurrence completions",
                e,
            )
        })?;
        tx.execute("DELETE FROM todo_recurrence WHERE id = ?1", params![rid])
            .map_err(|e| {
                format_db_error("TODO_RECURRENCE_DELETE_FAILED", "delete recurrence", e)
            })?;
    }
    Ok(())
}

#[tauri::command]
pub fn todo_list_items(app: AppHandle, payload: ListItemsPayload) -> Result<Vec<TodoItem>, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "begin transaction", e))?;
    let items = query_items_with_sql(
        &tx,
        "
        SELECT
          ti.id, ti.group_id, ti.parent_id, ti.title, ti.type, ti.description_content_id,
          c.content AS description_content,
          ti.is_completed, ti.start_at, ti.due_at, ti.remind_before, ti.completed_at,
          ti.sort_index, ti.is_archived, ti.create_time, ti.update_time,
          tr.id, tr.todo_item_id, tr.type, tr.interval, tr.weekdays, tr.month_day, tr.year_month, tr.year_day,
          tr.exclude_holidays, tr.start_date, tr.end_date, tr.max_occurrences, tr.create_time, tr.update_time
        FROM todo_item ti
        LEFT JOIN content_snapshots c ON c.id = ti.description_content_id
        LEFT JOIN todo_recurrence tr ON tr.todo_item_id = ti.id
        WHERE ti.group_id = ?1 AND ti.is_archived = 0
        ORDER BY ti.parent_id IS NOT NULL, ti.parent_id, ti.sort_index ASC
        ",
        &[&payload.group_id],
    )?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "commit transaction", e))?;
    Ok(items)
}

#[tauri::command]
pub fn todo_list_items_by_type(
    app: AppHandle,
    payload: ListItemsByTypePayload,
) -> Result<Vec<TodoItem>, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "begin transaction", e))?;
    let items = if payload.item_type.trim().eq_ignore_ascii_case("all") {
        query_items_with_sql(
            &tx,
            "
            SELECT
              ti.id, ti.group_id, ti.parent_id, ti.title, ti.type, ti.description_content_id,
              c.content AS description_content,
              ti.is_completed, ti.start_at, ti.due_at, ti.remind_before, ti.completed_at,
              ti.sort_index, ti.is_archived, ti.create_time, ti.update_time,
              tr.id, tr.todo_item_id, tr.type, tr.interval, tr.weekdays, tr.month_day, tr.year_month, tr.year_day,
              tr.exclude_holidays, tr.start_date, tr.end_date, tr.max_occurrences, tr.create_time, tr.update_time
            FROM todo_item ti
            LEFT JOIN content_snapshots c ON c.id = ti.description_content_id
            LEFT JOIN todo_recurrence tr ON tr.todo_item_id = ti.id
            WHERE ti.is_archived = 0
            ORDER BY ti.group_id, ti.parent_id IS NOT NULL, ti.parent_id, ti.sort_index ASC
            ",
            &[],
        )?
    } else {
        query_items_with_sql(
            &tx,
            "
            SELECT
              ti.id, ti.group_id, ti.parent_id, ti.title, ti.type, ti.description_content_id,
              c.content AS description_content,
              ti.is_completed, ti.start_at, ti.due_at, ti.remind_before, ti.completed_at,
              ti.sort_index, ti.is_archived, ti.create_time, ti.update_time,
              tr.id, tr.todo_item_id, tr.type, tr.interval, tr.weekdays, tr.month_day, tr.year_month, tr.year_day,
              tr.exclude_holidays, tr.start_date, tr.end_date, tr.max_occurrences, tr.create_time, tr.update_time
            FROM todo_item ti
            LEFT JOIN content_snapshots c ON c.id = ti.description_content_id
            LEFT JOIN todo_recurrence tr ON tr.todo_item_id = ti.id
            WHERE ti.is_archived = 0 AND ti.type = ?1
            ORDER BY ti.group_id, ti.parent_id IS NOT NULL, ti.parent_id, ti.sort_index ASC
            ",
            &[&payload.item_type],
        )?
    };
    tx.commit()
        .map_err(|e| format_db_error("TODO_QUERY_FAILED", "commit transaction", e))?;
    Ok(items)
}

#[tauri::command]
pub fn todo_create_item(
    app: AppHandle,
    payload: CreateTodoItemPayload,
    time_zone: crate::database::calendar_time::CalendarTimeZone,
    database_name: String,
) -> Result<TodoItem, String> {
    let mut conn = schema::open_active_database(&app)?;
    if conn.database_name() != database_name {
        return Err("CONTENT_SOURCE_CONFLICT: 资料库已切换，请返回原资料库后重试".into());
    }
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_CREATE_FAILED", "begin transaction", e))?;
    let item = create_item_with_payload(&tx, &payload, time_zone)?;
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_CREATE_FAILED", "commit transaction", e))?;
    Ok(item)
}

#[tauri::command]
pub fn todo_create_item_relative(
    app: AppHandle,
    payload: CreateTodoItemRelativePayload,
    time_zone: crate::database::calendar_time::CalendarTimeZone,
    database_name: String,
) -> Result<TodoItem, String> {
    let mut conn = schema::open_active_database(&app)?;
    if conn.database_name() != database_name {
        return Err("CONTENT_SOURCE_CONFLICT: 资料库已切换，请返回原资料库后重试".into());
    }
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_CREATE_FAILED", "begin transaction", e))?;
    let ref_item = get_item_by_id(&tx, payload.ref_id)?
        .ok_or_else(|| "TODO_NOT_FOUND: ref todo item does not exist".to_string())?;

    let create_payload = CreateTodoItemPayload {
        group_id: ref_item.group_id,
        parent_id: if payload.position == "child" {
            Some(ref_item.id)
        } else {
            ref_item.parent_id
        },
        title: payload.title,
        item_type: payload.item_type,
        description_content: payload.description_content,
        contracts: payload.contracts,
        description_count: payload.description_count,
        start_at: payload.start_at,
        due_at: payload.due_at,
        remind_before: payload.remind_before,
    };
    let created = create_item_with_payload(&tx, &create_payload, time_zone)?;

    if payload.position == "above" || payload.position == "below" {
        let siblings = query_items_with_sql(
            &tx,
            "
            SELECT
              ti.id, ti.group_id, ti.parent_id, ti.title, ti.type, ti.description_content_id,
              c.content AS description_content,
              ti.is_completed, ti.start_at, ti.due_at, ti.remind_before, ti.completed_at,
              ti.sort_index, ti.is_archived, ti.create_time, ti.update_time,
              tr.id, tr.todo_item_id, tr.type, tr.interval, tr.weekdays, tr.month_day, tr.year_month, tr.year_day,
              tr.exclude_holidays, tr.start_date, tr.end_date, tr.max_occurrences, tr.create_time, tr.update_time
            FROM todo_item ti
            LEFT JOIN content_snapshots c ON c.id = ti.description_content_id
            LEFT JOIN todo_recurrence tr ON tr.todo_item_id = ti.id
            WHERE ti.group_id = ?1
              AND ((ti.parent_id IS NULL AND ?2 IS NULL) OR ti.parent_id = ?2)
            ORDER BY ti.sort_index ASC
            ",
            &[&ref_item.group_id, &ref_item.parent_id],
        )?;
        let index = siblings
            .iter()
            .position(|item| item.id == ref_item.id)
            .unwrap_or(0);
        let before_id = if payload.position == "above" {
            siblings.get(index.saturating_sub(1)).map(|item| item.id)
        } else {
            Some(ref_item.id)
        };
        let after_id = if payload.position == "above" {
            Some(ref_item.id)
        } else {
            siblings.get(index + 1).map(|item| item.id)
        };
        let moved = move_and_reorder_in_tx(
            &tx,
            &MoveAndReorderPayload {
                id: created.id,
                to_group_id: ref_item.group_id,
                to_parent_id: ref_item.parent_id,
                before_id,
                after_id,
            },
        )?;
        super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
        tx.commit()
            .map_err(|e| format_db_error("TODO_CREATE_FAILED", "commit transaction", e))?;
        return Ok(moved);
    }

    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_CREATE_FAILED", "commit transaction", e))?;
    Ok(created)
}

pub(crate) fn update_item_in_tx(
    tx: &Transaction<'_>,
    payload: &UpdateTodoItemPayload,
    time_zone: crate::database::calendar_time::CalendarTimeZone,
) -> Result<TodoItem, String> {
    let current = get_item_by_id(tx, payload.id)?
        .ok_or_else(|| "TODO_NOT_FOUND: todo item does not exist".to_string())?;
    let now = now_millis();
    reject_retired_type(&payload.item_type)?;
    let next_type = normalize_item_type(
        payload
            .item_type
            .clone()
            .or_else(|| Some(current.r#type.clone())),
    );
    let type_changed = next_type != current.r#type;
    // 切换待办类型时（deadline ↔ recurring ↔ normal），提醒口径不再兼容，一并清空
    let next_remind_before = if type_changed {
        None
    } else {
        payload.remind_before.or(current.remind_before)
    };
    tx.execute(
        "
        UPDATE todo_item
        SET title = ?1, type = ?2, description_content_id = ?3, start_at = ?4, due_at = ?5, remind_before = ?6, update_time = ?7
        WHERE id = ?8
        ",
        params![
            payload.title.clone().unwrap_or(current.title),
            next_type,
            payload.description_content_id.or(current.description_content_id),
            payload.start_at.or(current.start_at),
            payload.due_at.or(current.due_at),
            next_remind_before,
            now,
            payload.id
        ],
    )
    .map_err(|e| format_db_error("TODO_UPDATE_FAILED", "update todo item", e))?;

    if type_changed {
        super::super::reminders::replace_owner(tx, "todo", payload.id, &[])?;
    }

    todo_calendar_sync::sync_single_item(tx, payload.id, time_zone)?;
    let item = get_item_by_id(tx, payload.id)?
        .ok_or_else(|| "TODO_NOT_FOUND: todo item does not exist".to_string())?;
    super::super::common::write_operation(tx, "todo", "update", 0, now_millis())?;
    Ok(item)
}

#[tauri::command]
pub fn todo_update_item(
    app: AppHandle,
    payload: UpdateTodoItemPayload,
    time_zone: crate::database::calendar_time::CalendarTimeZone,
) -> Result<TodoItem, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_UPDATE_FAILED", "begin transaction", e))?;
    let item = update_item_in_tx(&tx, &payload, time_zone)?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_UPDATE_FAILED", "commit transaction", e))?;
    Ok(item)
}

#[tauri::command]
pub fn todo_toggle_complete_cascade(
    app: AppHandle,
    payload: ToggleCompleteCascadePayload,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_COMPLETE_FAILED", "begin transaction", e))?;
    let now = now_millis();
    let completed = if payload.is_completed { 1 } else { 0 };
    tx.execute(
        &format!(
            "
            WITH RECURSIVE descendants(id) AS (
              SELECT id FROM todo_item WHERE id = {id}
              UNION
              SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
            )
            UPDATE todo_item
            SET is_completed = {completed},
                completed_at = CASE WHEN {completed} = 1 THEN {now} ELSE NULL END,
                update_time = {now}
            WHERE id IN (SELECT id FROM descendants)
            ",
            id = payload.id,
            completed = completed,
            now = now
        ),
        [],
    )
    .map_err(|e| format_db_error("TODO_COMPLETE_FAILED", "toggle complete cascade", e))?;
    let changed = tx
        .query_row("SELECT changes()", [], |row| row.get::<_, i64>(0))
        .map_err(|e| format_db_error("TODO_COMPLETE_FAILED", "query changed rows", e))?;
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_COMPLETE_FAILED", "commit transaction", e))?;
    Ok(changed)
}

#[tauri::command]
pub fn todo_move_and_reorder(
    app: AppHandle,
    payload: MoveAndReorderPayload,
) -> Result<TodoItem, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_REORDER_FAILED", "begin transaction", e))?;
    let item = move_and_reorder_in_tx(&tx, &payload)?;
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_REORDER_FAILED", "commit transaction", e))?;
    Ok(item)
}

#[tauri::command]
pub fn todo_archive_item(
    app: AppHandle,
    payload: ArchiveTodoItemPayload,
    time_zone: crate::database::calendar_time::CalendarTimeZone,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_ARCHIVE_FAILED", "begin transaction", e))?;
    let changed = tx
        .execute(
            "UPDATE todo_item SET is_archived = ?1, update_time = ?2 WHERE id = ?3",
            params![
                if payload.is_archived { 1 } else { 0 },
                now_millis(),
                payload.id
            ],
        )
        .map_err(|e| format_db_error("TODO_ARCHIVE_FAILED", "archive todo item", e))?;
    if payload.is_archived {
        todo_calendar_sync::remove_all_by_todo(&tx, payload.id)?;
    } else {
        todo_calendar_sync::sync_single_item(&tx, payload.id, time_zone)?;
    }
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_ARCHIVE_FAILED", "commit transaction", e))?;
    Ok(changed as i64)
}

#[tauri::command]
pub fn todo_delete_item(app: AppHandle, payload: TodoIdPayload) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "begin transaction", e))?;
    let description_content_id = tx
        .query_row(
            "SELECT description_content_id FROM todo_item WHERE id = ?1 LIMIT 1",
            params![payload.id],
            |row| row.get::<_, Option<i64>>(0),
        )
        .optional()
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "query todo item", e))?
        .ok_or_else(|| "TODO_NOT_FOUND: todo item does not exist".to_string())?;
    cleanup_todo_dependencies_in_tx(&tx, payload.id)?;
    let changed = tx
        .execute("DELETE FROM todo_item WHERE id = ?1", params![payload.id])
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "delete todo item", e))?;
    if let Some(content_id) = description_content_id {
        release_content_reference(&tx, content_id)?;
    }
    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "commit transaction", e))?;
    Ok(changed as i64)
}

#[tauri::command]
pub fn todo_delete_item_cascade(app: AppHandle, payload: TodoIdPayload) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "begin transaction", e))?;
    let mut todo_ids = Vec::new();
    let mut content_ids = std::collections::HashSet::new();
    {
        let mut stmt = tx
            .prepare(
                "
                WITH RECURSIVE descendants(id) AS (
                  SELECT id FROM todo_item WHERE id = ?1
                  UNION
                  SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
                )
                SELECT id, description_content_id FROM todo_item WHERE id IN (SELECT id FROM descendants)
                ",
            )
            .map_err(|e| format_db_error("TODO_DELETE_FAILED", "prepare descendant query", e))?;
        let rows = stmt
            .query_map(params![payload.id], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?))
            })
            .map_err(|e| format_db_error("TODO_DELETE_FAILED", "query descendants", e))?;

        for row in rows {
            let (todo_id, content_id) =
                row.map_err(|e| format_db_error("TODO_DELETE_FAILED", "parse descendant row", e))?;
            todo_ids.push(todo_id);
            if let Some(cid) = content_id {
                content_ids.insert(cid);
            }
        }
    }
    if todo_ids.is_empty() {
        return Err("TODO_NOT_FOUND: todo item does not exist".to_string());
    }

    for todo_id in todo_ids.iter().copied() {
        cleanup_todo_dependencies_in_tx(&tx, todo_id)?;
    }

    tx.execute(
        "
        WITH RECURSIVE descendants(id) AS (
          SELECT id FROM todo_item WHERE id = ?1
          UNION
          SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
        )
        DELETE FROM todo_item WHERE id IN (SELECT id FROM descendants)
        ",
        params![payload.id],
    )
    .map_err(|e| format_db_error("TODO_DELETE_FAILED", "delete descendants", e))?;
    let changed = tx
        .query_row("SELECT changes()", [], |row| row.get::<_, i64>(0))
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "query changed rows", e))?;

    for content_id in content_ids {
        release_content_reference(&tx, content_id)?;
    }

    super::super::common::write_operation(&tx, "todo", "update", 0, now_millis())?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_DELETE_FAILED", "commit transaction", e))?;
    Ok(changed)
}
