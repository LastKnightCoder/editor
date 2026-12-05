use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use super::common::{
    db_err, now_millis, release_content_reference, trigger_reconcile, write_operation,
};
use super::schema;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteLinkDto {
    pub id: i64,
    pub owner_id: i64,
    pub content_id: i64,
    pub title: Option<String>,
    pub r#type: Option<String>,
    pub sort_index: i64,
    pub create_time: i64,
    pub update_time: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddNoteLinkPayload {
    pub owner_id: i64,
    pub content_id: i64,
    pub title: Option<String>,
    pub r#type: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocTaskItemDto {
    pub content_id: i64,
    pub task_id: String,
    pub title: String,
    pub checked: bool,
    pub source_kind: String,
    pub source_id: String,
    pub source_title: String,
}

fn list_links(
    app: &AppHandle,
    table: &str,
    col: &str,
    owner_id: i64,
) -> Result<Vec<NoteLinkDto>, String> {
    let conn = schema::open_active_database(app)?;
    let sql = format!(
        "SELECT id, {col}, content_id, title, type, sort_index, create_time, update_time
         FROM {table} WHERE {col} = ?1 ORDER BY sort_index ASC, create_time ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| db_err("NOTE_LINK_QUERY_FAILED", "prepare list links", e))?;
    let rows = stmt
        .query_map(params![owner_id], |row| {
            Ok(NoteLinkDto {
                id: row.get(0)?,
                owner_id: row.get(1)?,
                content_id: row.get(2)?,
                title: row.get(3)?,
                r#type: row.get(4)?,
                sort_index: row.get(5)?,
                create_time: row.get(6)?,
                update_time: row.get(7)?,
            })
        })
        .map_err(|e| db_err("NOTE_LINK_QUERY_FAILED", "query list links", e))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| db_err("NOTE_LINK_QUERY_FAILED", "parse link row", e))
}

fn add_link(
    app: &AppHandle,
    table: &str,
    col: &str,
    op_domain: &str,
    payload: AddNoteLinkPayload,
) -> Result<NoteLinkDto, String> {
    let mut conn = schema::open_active_database(app)?;
    let tx = conn
        .transaction()
        .map_err(|e| db_err("NOTE_LINK_ADD_FAILED", "begin tx", e))?;
    let result = add_link_in_tx(&tx, table, col, op_domain, payload)?;
    tx.commit()
        .map_err(|e| db_err("NOTE_LINK_ADD_FAILED", "commit add link", e))?;
    trigger_reconcile(app);
    Ok(result)
}

fn add_link_in_tx(
    tx: &rusqlite::Transaction<'_>,
    table: &str,
    col: &str,
    op_domain: &str,
    payload: AddNoteLinkPayload,
) -> Result<NoteLinkDto, String> {
    let writable = if col == "event_id" {
        let calendar_id: Option<i64> = tx
            .query_row(
                "SELECT calendar_id FROM calendar_event WHERE id=?1",
                [payload.owner_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match calendar_id {
            Some(id) => {
                super::calendar::get_calendar_directory(tx, id)?.is_some_and(|entry| entry.writable)
            }
            None => false,
        }
    } else {
        tx.query_row("SELECT EXISTS(SELECT 1 FROM todo_item t JOIN todo_group g ON g.id=t.group_id WHERE t.id=?1 AND t.is_archived=0 AND g.is_archived=0)",[payload.owner_id],|row|row.get(0)).map_err(|e|e.to_string())?
    };
    if !writable {
        return Err("NOTE_LINK_OWNER_UNAVAILABLE: 关联对象不存在或不可编辑".into());
    }
    let content_exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM contents WHERE id=?1)",
            [payload.content_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !content_exists {
        return Err("CONTENT_NOT_FOUND: 内容不存在".into());
    }
    let now = now_millis();
    let max_sort: i64 = tx
        .query_row(
            &format!("SELECT COALESCE(MAX(sort_index), 0) FROM {table} WHERE {col} = ?1"),
            params![payload.owner_id],
            |row| row.get(0),
        )
        .map_err(|e| db_err("NOTE_LINK_ADD_FAILED", "query sort index", e))?;
    let sort_index = max_sort + 1024;
    tx.execute(
        &format!(
            "INSERT INTO {table} ({col}, content_id, title, type, sort_index, create_time, update_time)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)"
        ),
        params![
            payload.owner_id,
            payload.content_id,
            payload.title,
            payload.r#type,
            sort_index,
            now
        ],
    )
    .map_err(|e| db_err("NOTE_LINK_ADD_FAILED", "insert note link", e))?;
    let id = tx.last_insert_rowid();
    tx.execute(
        "UPDATE contents SET ref_count = COALESCE(ref_count, 0) + 1 WHERE id = ?1",
        params![payload.content_id],
    )
    .map_err(|e| db_err("NOTE_LINK_ADD_FAILED", "increment ref_count", e))?;
    tx.execute(
        "DELETE FROM content_pending_releases WHERE content_id=?1",
        [payload.content_id],
    )
    .map_err(|e| e.to_string())?;
    write_operation(tx, op_domain, "update", payload.owner_id, now)?;
    Ok(NoteLinkDto {
        id,
        owner_id: payload.owner_id,
        content_id: payload.content_id,
        title: payload.title,
        r#type: payload.r#type,
        sort_index,
        create_time: now,
        update_time: now,
    })
}

fn remove_link(
    app: &AppHandle,
    table: &str,
    col: &str,
    op_domain: &str,
    link_id: i64,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(app)?;
    let tx = conn
        .transaction()
        .map_err(|e| db_err("NOTE_LINK_REMOVE_FAILED", "begin tx", e))?;
    let existing: Option<(i64, i64)> = tx
        .query_row(
            &format!("SELECT {col}, content_id FROM {table} WHERE id = ?1"),
            params![link_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| db_err("NOTE_LINK_REMOVE_FAILED", "query link", e))?;
    let Some((owner_id, content_id)) = existing else {
        return Ok(0);
    };
    let changed = tx
        .execute(
            &format!("DELETE FROM {table} WHERE id = ?1"),
            params![link_id],
        )
        .map_err(|e| db_err("NOTE_LINK_REMOVE_FAILED", "delete link", e))? as i64;
    if changed > 0 && content_id > 0 {
        release_content_reference(&tx, content_id)?;
    }
    write_operation(&tx, op_domain, "update", owner_id, now_millis())?;
    tx.commit()
        .map_err(|e| db_err("NOTE_LINK_REMOVE_FAILED", "commit remove link", e))?;
    trigger_reconcile(app);
    Ok(changed)
}

#[tauri::command]
pub fn todo_note_link_list(app: AppHandle, todo_id: i64) -> Result<Vec<NoteLinkDto>, String> {
    list_links(&app, "todo_note_link", "todo_id", todo_id)
}

#[tauri::command]
pub fn todo_note_link_add(
    app: AppHandle,
    payload: AddNoteLinkPayload,
) -> Result<NoteLinkDto, String> {
    add_link(&app, "todo_note_link", "todo_id", "todo", payload)
}

#[tauri::command]
pub fn todo_note_link_remove(app: AppHandle, link_id: i64) -> Result<i64, String> {
    remove_link(&app, "todo_note_link", "todo_id", "todo", link_id)
}

#[tauri::command]
pub fn calendar_note_link_list(app: AppHandle, event_id: i64) -> Result<Vec<NoteLinkDto>, String> {
    list_links(&app, "calendar_event_note_link", "event_id", event_id)
}

#[tauri::command]
pub fn calendar_note_link_add(
    app: AppHandle,
    payload: AddNoteLinkPayload,
) -> Result<NoteLinkDto, String> {
    add_link(
        &app,
        "calendar_event_note_link",
        "event_id",
        "calendar_event",
        payload,
    )
}

#[tauri::command]
pub fn calendar_note_link_remove(app: AppHandle, link_id: i64) -> Result<i64, String> {
    remove_link(
        &app,
        "calendar_event_note_link",
        "event_id",
        "calendar_event",
        link_id,
    )
}

// ==================== 移动端原生「文档中」待办 ====================

fn extract_node_text(node: &Value) -> String {
    if let Some(t) = node.get("text").and_then(Value::as_str) {
        return t.to_string();
    }
    let mut out = String::new();
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for ch in children {
            if ch.get("type").and_then(Value::as_str) == Some("check-list-item") {
                continue;
            }
            out.push_str(&extract_node_text(ch));
        }
    }
    out.trim().to_string()
}

fn lookup_content_source(
    conn: &rusqlite::Connection,
    content_id: i64,
) -> Option<(String, String, String)> {
    let sql = "SELECT kind, id, title FROM (
      SELECT 'card' AS kind, id, '' AS title, 0 AS priority FROM cards WHERE content_id=?1
      UNION ALL SELECT 'article', id, title, 1 FROM articles WHERE content_id=?1 AND is_delete=0
      UNION ALL SELECT 'document', id, title, 2 FROM project_item WHERE content_id=?1
      UNION ALL SELECT 'diary', id, '', 3 FROM diary_segments WHERE content_id=?1
      UNION ALL SELECT 'diary', id, date, 4 FROM diary_entries WHERE content_id=?1
    ) ORDER BY priority, id LIMIT 1";
    conn.query_row(sql, params![content_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?.to_string(),
            row.get::<_, String>(2)?,
        ))
    })
    .optional()
    .ok()
    .flatten()
}

fn toggle_node_in_tree(value: &mut Value, task_id: &str, checked: bool, now: i64) -> bool {
    if value.get("type").and_then(Value::as_str) == Some("check-list-item")
        && value.get("taskId").and_then(Value::as_str) == Some(task_id)
    {
        value["checked"] = json!(checked);
        value["taskCompletedAt"] = if checked { json!(now) } else { Value::Null };
        return true;
    }
    if let Some(arr) = value.as_array_mut() {
        for item in arr {
            if toggle_node_in_tree(item, task_id, checked, now) {
                return true;
            }
        }
    } else if let Some(children) = value.get_mut("children").and_then(Value::as_array_mut) {
        for item in children {
            if toggle_node_in_tree(item, task_id, checked, now) {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub fn doc_tasks_list(app: AppHandle) -> Result<Vec<DocTaskItemDto>, String> {
    let conn = schema::open_active_database(&app)?;
    list_document_tasks(&conn)
}

fn list_document_tasks(conn: &rusqlite::Connection) -> Result<Vec<DocTaskItemDto>, String> {
    let sql = "WITH eligible_content AS (
                  SELECT content_id FROM cards
                  UNION SELECT content_id FROM articles WHERE is_delete=0
                  UNION SELECT content_id FROM project_item
                  UNION SELECT content_id FROM diary_segments
                  UNION SELECT content_id FROM diary_entries
               )
               SELECT c.id, j.value
               FROM content_snapshots c,
                    json_tree(CASE WHEN json_valid(c.content) THEN c.content ELSE '[]' END) j
               WHERE c.id IN (SELECT content_id FROM eligible_content)
                 AND j.type = 'object'
                 AND CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.type') END = 'check-list-item'
                 AND COALESCE(json_extract(j.value, '$.taskId'), '') <> ''
                 AND COALESCE(json_extract(j.value, '$.taskArchived'), 0) = 0
                 AND NOT EXISTS (
                   SELECT 1 FROM doc_task_settings s
                   WHERE s.content_id = c.id
                     AND (s.kind = 'excluded' OR (s.kind = 'promoted' AND s.task_id = json_extract(j.value, '$.taskId')))
                 )
               ORDER BY c.id DESC, j.id ASC
               LIMIT 300";
    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| db_err("DOC_TASK_QUERY_FAILED", "prepare doc tasks", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| db_err("DOC_TASK_QUERY_FAILED", "query doc tasks", e))?;

    let mut source_cache = std::collections::HashMap::new();
    let mut items = Vec::new();
    for row in rows {
        let (content_id, raw) =
            row.map_err(|e| db_err("DOC_TASK_QUERY_FAILED", "parse doc task row", e))?;
        let source = source_cache
            .entry(content_id)
            .or_insert_with(|| lookup_content_source(conn, content_id));
        let Some((source_kind, source_id, source_title)) = source.clone() else {
            continue;
        };
        let Ok(node) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(task_id) = node
            .get("taskId")
            .and_then(Value::as_str)
            .map(ToString::to_string)
        else {
            continue;
        };
        let title = extract_node_text(&node);
        if title.is_empty() {
            continue;
        }
        items.push(DocTaskItemDto {
            content_id,
            task_id,
            title,
            checked: node
                .get("checked")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            source_kind,
            source_id,
            source_title,
        });
    }
    Ok(items)
}

#[tauri::command]
pub fn doc_tasks_toggle(
    app: AppHandle,
    content_id: i64,
    task_id: String,
    checked: bool,
) -> Result<bool, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| db_err("DOC_TASK_TOGGLE_FAILED", "begin tx", e))?;
    let detail = super::query::query_content_detail(&tx, content_id)?;
    super::collaboration::assert_content_local(&tx, content_id)?;
    let mut nodes = detail.content.clone();
    let now = now_millis();
    if !toggle_node_in_tree(&mut nodes, &task_id, checked, now) {
        return Err("DOC_TASK_NOT_FOUND: 原文中未找到该待办".to_string());
    }
    let contracts_val = detail
        .contracts
        .as_ref()
        .and_then(|c| serde_json::to_value(c).ok());
    super::write_content_snapshot(
        &tx,
        content_id,
        &nodes,
        detail.count,
        now,
        "DOC_TASK_TOGGLE",
        contracts_val.as_ref(),
        detail.revision.as_deref(),
        detail.document_id.as_deref(),
        detail.library_source_id.as_deref(),
    )?;
    write_operation(&tx, "todo", "update", 0, now)?;
    tx.commit()
        .map_err(|e| db_err("DOC_TASK_TOGGLE_FAILED", "commit toggle", e))?;
    trigger_reconcile(&app);
    Ok(checked)
}

fn find_task<'a>(value: &'a Value, id: &str) -> Option<&'a Value> {
    if value["type"] == "check-list-item" && value["taskId"] == id {
        return Some(value);
    }
    let children = value
        .as_array()
        .or_else(|| value.get("children").and_then(Value::as_array));
    children
        .into_iter()
        .flatten()
        .find_map(|child| find_task(child, id))
}

fn direct_tasks<'a>(value: &'a Value, out: &mut Vec<&'a Value>) {
    if value["type"] == "check-list-item" {
        out.push(value);
        return;
    }
    if let Some(children) = value
        .as_array()
        .or_else(|| value.get("children").and_then(Value::as_array))
    {
        for child in children {
            direct_tasks(child, out);
        }
    }
}

fn promoted_id(
    conn: &rusqlite::Connection,
    content_id: i64,
    task_id: &str,
) -> Result<Option<i64>, String> {
    conn.query_row("SELECT s.todo_item_id FROM doc_task_settings s JOIN todo_item t ON t.id=s.todo_item_id WHERE s.content_id=?1 AND s.task_id=?2 AND s.kind='promoted'",
        params![content_id, task_id], |row| row.get(0)).optional().map_err(|e| e.to_string())
}

fn promote_task_tree(
    tx: &rusqlite::Transaction<'_>,
    content_id: i64,
    node: &Value,
    group_id: i64,
    parent_id: Option<i64>,
    zone: super::calendar_time::CalendarTimeZone,
) -> Result<i64, String> {
    let task_id = node["taskId"]
        .as_str()
        .ok_or("DOC_TASK_NOT_FOUND: 原文待办身份缺失")?;
    if let Some(id) = promoted_id(tx, content_id, task_id)? {
        if parent_id.is_some() {
            super::todo::move_and_reorder_in_tx(
                tx,
                &super::todo::MoveAndReorderPayload {
                    id,
                    to_group_id: group_id,
                    to_parent_id: parent_id,
                    before_id: None,
                    after_id: None,
                },
            )?;
        }
        return Ok(id);
    }
    let (title, _, _, due) = super::document_task_header::parse(tx, node)?;
    let due_at = super::plugin_task_dates::deadline(&json!(due), zone)?;
    let metadata = super::plugin_document_tasks::meta(node)?;
    let recurring = metadata["segments"]
        .as_array()
        .is_some_and(|segments| !segments.is_empty());
    let item = super::todo::create_item_with_payload(
        tx,
        &super::todo::CreateTodoItemPayload {
            group_id,
            parent_id,
            title,
            item_type: if recurring {
                Some("recurring".into())
            } else {
                None
            },
            description_content: None,
            contracts: None,
            description_count: 0,
            start_at: None,
            due_at,
            remind_before: None,
            priority: None,
            tags: None,
        },
        zone,
    )?;
    let now = now_millis();
    tx.execute(
        "UPDATE todo_item SET is_completed=?1,completed_at=?2,is_archived=?3 WHERE id=?4",
        params![
            node["checked"] == true,
            if node["checked"] == true {
                Some(node["taskCompletedAt"].as_i64().unwrap_or(now))
            } else {
                None
            },
            node["taskArchived"] == true,
            item.id,
        ],
    )
    .map_err(|e| e.to_string())?;
    if recurring {
        super::plugin_task_recurrence::store(
            tx,
            &json!({"id":item.id,"create_time":item.create_time}),
            &metadata["segments"],
            &metadata["occurrenceState"],
            zone,
        )?;
    }
    let offsets = super::plugin_task_recurrence::read_document_reminders(node, zone)?
        .iter()
        .filter_map(|reminder| {
            reminder["offsetMs"].as_i64().or_else(|| {
                reminder["at"].as_str().and_then(|at| {
                    due_at.and_then(|due| {
                        super::plugin_task_dates::timestamp(at, zone)
                            .ok()
                            .map(|at| due - at)
                    })
                })
            })
        })
        .collect::<Vec<_>>();
    if !offsets.is_empty() {
        super::reminders::set_todo_reminders(tx, item.id, &offsets)?;
    }
    super::todo_calendar_sync::sync_single_item(tx, item.id, zone)?;
    tx.execute("INSERT OR REPLACE INTO doc_task_settings(content_id,task_id,kind,todo_item_id,create_time) VALUES(?1,?2,'promoted',?3,?4)",
        params![content_id, task_id, item.id, now]).map_err(|e| e.to_string())?;
    let source = lookup_content_source(tx, content_id);
    tx.execute("INSERT INTO todo_note_link(todo_id,content_id,title,type,sort_index,create_time,update_time) VALUES(?1,?2,?3,?4,1024,?5,?5)",
        params![item.id, content_id, source.as_ref().map(|value| &value.2), source.as_ref().map(|value| &value.0), now]).map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE contents SET ref_count=ref_count+1 WHERE id=?1",
        [content_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM content_pending_releases WHERE content_id=?1",
        [content_id],
    )
    .map_err(|e| e.to_string())?;
    let mut children = Vec::new();
    direct_tasks(&node["children"], &mut children);
    for child in children {
        promote_task_tree(tx, content_id, child, group_id, Some(item.id), zone)?;
    }
    Ok(item.id)
}

pub(crate) fn promote_document_task_in_tx(
    tx: &rusqlite::Transaction<'_>,
    content_id: i64,
    task_id: &str,
    group_id: Option<i64>,
    zone: super::calendar_time::CalendarTimeZone,
) -> Result<i64, String> {
    if let Some(id) = promoted_id(tx, content_id, task_id)? {
        return Ok(id);
    }
    if lookup_content_source(tx, content_id).is_none() {
        return Err("DOC_TASK_NOT_FOUND: 原文来源不存在".into());
    }
    let detail = super::query::query_content_detail(tx, content_id)?;
    let node =
        find_task(&detail.content, task_id).ok_or("DOC_TASK_NOT_FOUND: 原文中未找到该待办")?;
    let (_, token, _, _) = super::document_task_header::parse(tx, node)?;
    let target = super::document_task_header::group_id(tx, node, token.as_deref())?.or(group_id);
    let group = match target {
        Some(id) => id,
        None => tx.query_row("SELECT id FROM todo_group WHERE is_archived=0 AND (is_system=0 OR system_type='inbox') ORDER BY CASE WHEN system_type='inbox' THEN 0 ELSE 1 END,sort_index,id LIMIT 1", [], |row| row.get(0))
            .optional().map_err(|e| e.to_string())?.ok_or("TODO_GROUP_NOT_FOUND: 请先创建待办分组")?,
    };
    let writable: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM todo_group WHERE id=?1 AND is_archived=0 AND (is_system=0 OR system_type='inbox'))", [group], |row| row.get(0)).map_err(|e| e.to_string())?;
    if !writable {
        return Err("TODO_GROUP_NOT_FOUND: 目标项目不可用".into());
    }
    promote_task_tree(tx, content_id, node, group, None, zone)
}

#[tauri::command]
pub fn doc_tasks_promote(
    app: AppHandle,
    content_id: i64,
    task_id: String,
    group_id: Option<i64>,
    time_zone: super::calendar_time::CalendarTimeZone,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let id = promote_document_task_in_tx(&tx, content_id, &task_id, group_id, time_zone)?;
    write_operation(&tx, "todo", "update", id, now_millis())?;
    tx.commit().map_err(|e| e.to_string())?;
    trigger_reconcile(&app);
    Ok(id)
}

#[tauri::command]
pub fn doc_tasks_exclude_document(app: AppHandle, content_id: i64) -> Result<(), String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| db_err("DOC_TASK_EXCLUDE_FAILED", "begin tx", e))?;
    let now = now_millis();
    tx.execute(
        "INSERT OR REPLACE INTO doc_task_settings (content_id, task_id, kind, create_time) VALUES (?1, '', 'excluded', ?2)",
        params![content_id, now],
    )
    .map_err(|e| db_err("DOC_TASK_EXCLUDE_FAILED", "insert exclude", e))?;
    write_operation(&tx, "todo", "update", 0, now)?;
    tx.commit()
        .map_err(|e| db_err("DOC_TASK_EXCLUDE_FAILED", "commit exclude", e))?;
    trigger_reconcile(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn promotion_preserves_subtree_deadline_and_completion_and_is_idempotent() {
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&db).unwrap();
        db.execute("INSERT INTO todo_group(id,title,is_system,system_type,sort_index,is_archived,create_time,update_time) VALUES(1,'收件箱',1,'inbox',0,0,1,1)",[]).unwrap();
        let nodes = json!([{"type":"check-list","children":[{"type":"check-list-item","taskId":"parent","checked":true,"taskCompletedAt":20,
          "children":[{"type":"paragraph","children":[{"type":"formatted","text":"父任务 2026年6月1日"}]},
            {"type":"check-list","children":[{"type":"check-list-item","taskId":"child","checked":false,"children":[{"type":"paragraph","children":[{"type":"formatted","text":"子任务"}]}]}]}]}]}]);
        db.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,1,?1,0,1)",[nodes.to_string()]).unwrap();
        db.execute(
            "INSERT INTO cards(id,create_time,update_time,tags,content_id) VALUES(1,1,1,'[]',1)",
            [],
        )
        .unwrap();
        let zone = super::super::calendar_time::CalendarTimeZone(chrono_tz::UTC);
        let tx = db.transaction().unwrap();
        let id = promote_document_task_in_tx(&tx, 1, "parent", None, zone).unwrap();
        assert_eq!(
            promote_document_task_in_tx(&tx, 1, "parent", None, zone).unwrap(),
            id
        );
        let parent: (String, bool, Option<i64>, i64) = tx
            .query_row(
                "SELECT title,is_completed,completed_at,due_at FROM todo_item WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(parent, ("父任务".into(), true, Some(20), 1_780_358_399_999));
        let child: (String, bool) = tx
            .query_row(
                "SELECT title,is_completed FROM todo_item WHERE parent_id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(child, ("子任务".into(), false));
        let refs:(i64,i64) = tx.query_row("SELECT (SELECT ref_count FROM contents WHERE id=1),(SELECT COUNT(*) FROM todo_note_link WHERE content_id=1)+(SELECT COUNT(*) FROM cards WHERE content_id=1)",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(refs.0, refs.1);
        let stored: String = tx
            .query_row(
                "SELECT content FROM content_snapshots WHERE id=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&stored).unwrap(), nodes);
        tx.commit().unwrap();
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    fn db() -> rusqlite::Connection {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        super::super::migrator::ensure_main_schema(&db).unwrap();
        db.execute_batch("INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(1,'个人','blue',1,1); INSERT INTO calendar_event(id,calendar_id,title,start_date,all_day,create_time,update_time) VALUES(1,1,'会',0,1,1,1); INSERT INTO contents(id,content,create_time,update_time,ref_count) VALUES(1,'[]',1,1,1);").unwrap();
        db
    }
    fn payload(owner_id: i64, content_id: i64) -> AddNoteLinkPayload {
        AddNoteLinkPayload {
            owner_id,
            content_id,
            title: None,
            r#type: None,
        }
    }
    #[test]
    fn late_attachment_rejects_missing_owner_or_content_without_leaking_references() {
        let mut db = db();
        let tx = db.transaction().unwrap();
        assert!(add_link_in_tx(
            &tx,
            "calendar_event_note_link",
            "event_id",
            "calendar_event",
            payload(1, 99)
        )
        .unwrap_err()
        .contains("CONTENT_NOT_FOUND"));
        let link = add_link_in_tx(
            &tx,
            "calendar_event_note_link",
            "event_id",
            "calendar_event",
            payload(1, 1),
        )
        .unwrap();
        assert_eq!(link.content_id, 1);
        super::super::calendar::delete_event_in_tx(&tx, 1, None).unwrap();
        assert!(add_link_in_tx(
            &tx,
            "calendar_event_note_link",
            "event_id",
            "calendar_event",
            payload(1, 1)
        )
        .unwrap_err()
        .contains("OWNER_UNAVAILABLE"));
        assert_eq!(
            tx.query_row("SELECT ref_count FROM contents WHERE id=1", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            tx.query_row("SELECT COUNT(*) FROM calendar_event_note_link", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        tx.commit().unwrap();
    }
    #[test]
    fn orphan_snapshots_do_not_exhaust_document_task_limit_and_source_labels_stay_structured() {
        let db = db();
        let body=json!([{"type":"check-list-item","taskId":"valid-task","children":[{"text":"保留这条"}]}]).to_string();
        db.execute("UPDATE contents SET content=?1 WHERE id=1", [&body])
            .unwrap();
        db.execute(
            "INSERT INTO cards(id,content_id,create_time,update_time) VALUES(1,1,1,1)",
            [],
        )
        .unwrap();
        for id in 2..=302 {
            db.execute(
                "INSERT INTO contents(id,content,create_time,update_time) VALUES(?1,?2,1,1)",
                params![id, body],
            )
            .unwrap();
        }
        let items = list_document_tasks(&db).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            (
                &items[0].task_id,
                &items[0].source_kind,
                &items[0].source_id
            ),
            (
                &"valid-task".to_string(),
                &"card".to_string(),
                &"1".to_string()
            )
        );
        assert!(items[0].source_title.is_empty());
    }
}
