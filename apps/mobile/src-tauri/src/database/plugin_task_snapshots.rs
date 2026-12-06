use super::{common, plugin_data::sql_error};
use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
pub(super) const RETENTION: i64 = 7 * 24 * 60 * 60 * 1000;
pub(super) fn digest(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}
pub(super) fn rows(
    conn: &Connection,
    table: &str,
    condition: &str,
    values: Vec<SqlValue>,
) -> Result<Vec<Value>, String> {
    keys(table)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT * FROM {table} WHERE {condition} ORDER BY {}",
            keys(table)?.join(",")
        ))
        .map_err(sql_error)?;
    let names = stmt
        .column_names()
        .into_iter()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let found = stmt
        .query_map(params_from_iter(values), |row| {
            let mut result = serde_json::Map::new();
            for (index, name) in names.iter().enumerate() {
                result.insert(
                    name.clone(),
                    match row.get_ref(index)? {
                        rusqlite::types::ValueRef::Null => Value::Null,
                        rusqlite::types::ValueRef::Integer(value) => json!(value),
                        rusqlite::types::ValueRef::Real(value) => json!(value),
                        rusqlite::types::ValueRef::Text(value) => {
                            json!(String::from_utf8_lossy(value))
                        }
                        _ => return Err(rusqlite::Error::InvalidQuery),
                    },
                );
            }
            Ok(Value::Object(result))
        })
        .map_err(sql_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_error)?;
    Ok(found)
}
fn keys(table: &str) -> Result<Vec<&'static str>, String> {
    Ok(match table {
        "todo_item"
        | "todo_recurrence"
        | "todo_recurrence_completion"
        | "todo_calendar_mapping"
        | "todo_note_link"
        | "calendar_event"
        | "calendar_event_recurrence"
        | "calendar_event_exception"
        | "calendar_event_note_link"
        | "todo_group"
        | "calendar" => vec!["id"],
        "doc_task_calendar_link" | "todo_schedule_occurrence" => vec!["calendar_event_id"],
        "todo_recurrence_history" => vec!["series_id"],
        "item_reminder" => vec!["owner_type", "owner_id", "offset_ms"],
        "todo_occurrence_override" => vec![
            "todo_item_id",
            "todo_created_at",
            "series_id",
            "occurrence_date",
        ],
        _ => return Err("恢复快照包含未知表".into()),
    })
}
fn is_event_child_table(table: &str) -> bool {
    matches!(
        table,
        "calendar_event_recurrence"
            | "calendar_event_exception"
            | "calendar_event_note_link"
            | "doc_task_calendar_link"
            | "todo_schedule_occurrence"
    )
}
fn sql_value(value: &Value) -> Result<SqlValue, String> {
    Ok(match value {
        Value::Null => SqlValue::Null,
        Value::String(text) => SqlValue::Text(text.clone()),
        Value::Number(number) => SqlValue::Integer(number.as_i64().ok_or("恢复字段无效")?),
        _ => return Err("恢复字段无效".into()),
    })
}
pub(super) fn row(conn: &Connection, table: &str, id: i64) -> Result<Option<Value>, String> {
    Ok(rows(conn, table, "id=?1", vec![id.into()])?
        .into_iter()
        .next())
}
fn dependencies(conn: &Connection, mut snapshot: Value) -> Result<Value, String> {
    for (table, source, field) in [
        ("todo_group", "todo_item", "group_id"),
        ("calendar", "calendar_event", "calendar_id"),
    ] {
        let mut found = vec![];
        let mut ids = std::collections::BTreeSet::new();
        for item in snapshot[source].as_array().into_iter().flatten() {
            if let Some(id) = item[field].as_i64() {
                ids.insert(id);
            }
        }
        for id in ids {
            if let Some(row) = row(conn, table, id)? {
                found.push(json!({"id":id,"create_time":row["create_time"]}));
            }
        }
        snapshot[table] = json!(found);
    }
    Ok(snapshot)
}
pub(super) fn capture_events(conn: &Connection, ids: &[i64]) -> Result<Value, String> {
    let mut expanded = std::collections::BTreeSet::new();
    for id in ids {
        expanded.insert(*id);
        for row in rows(
            conn,
            "calendar_event_exception",
            "event_id=?1 AND override_event_id IS NOT NULL",
            vec![(*id).into()],
        )? {
            if let Some(override_id) = row["override_event_id"].as_i64() {
                expanded.insert(override_id);
            }
        }
    }
    let all_ids = expanded.into_iter().collect::<Vec<_>>();
    let mut result = json!({});
    for (table, column) in [
        ("calendar_event", "id"),
        ("doc_task_calendar_link", "calendar_event_id"),
        ("todo_schedule_occurrence", "calendar_event_id"),
        ("calendar_event_recurrence", "event_id"),
        ("calendar_event_note_link", "event_id"),
    ] {
        let mut found = vec![];
        for id in &all_ids {
            found.extend(rows(
                conn,
                table,
                &format!("{column}=?1"),
                vec![(*id).into()],
            )?);
        }
        result[table] = json!(found);
    }
    let mut exceptions = std::collections::BTreeMap::new();
    for id in &all_ids {
        for row in rows(
            conn,
            "calendar_event_exception",
            "event_id=?1 OR override_event_id=?1",
            vec![(*id).into()],
        )? {
            if let Some(exc_id) = row["id"].as_i64() {
                exceptions.insert(exc_id, row);
            }
        }
    }
    result["calendar_event_exception"] = json!(exceptions.into_values().collect::<Vec<_>>());
    let mut reminders = vec![];
    for id in &all_ids {
        reminders.extend(rows(
            conn,
            "item_reminder",
            "owner_type='event' AND owner_id=?1",
            vec![(*id).into()],
        )?);
    }
    result["item_reminder"] = json!(reminders);
    dependencies(conn, result)
}
pub(super) fn capture_todo(conn: &Connection, id: i64) -> Result<Value, String> {
    let mut result = json!({});
    for (table, condition) in [
        ("todo_item", "id=?1"),
        ("todo_recurrence", "todo_item_id=?1"),
        (
            "todo_recurrence_completion",
            "recurrence_id IN (SELECT id FROM todo_recurrence WHERE todo_item_id=?1)",
        ),
        ("todo_calendar_mapping", "todo_item_id=?1"),
        ("todo_note_link", "todo_id=?1"),
        ("todo_recurrence_history", "todo_item_id=?1"),
        ("todo_occurrence_override", "todo_item_id=?1"),
    ] {
        result[table] = json!(rows(conn, table, condition, vec![id.into()])?);
    }
    let events=rows(conn,"calendar_event","todo_item_id=?1 OR id IN (SELECT calendar_event_id FROM todo_calendar_mapping WHERE todo_item_id=?1)",vec![id.into()])?;
    let ids = events
        .iter()
        .filter_map(|row| row["id"].as_i64())
        .collect::<Vec<_>>();
    let event_snapshot = capture_events(conn, &ids)?;
    for (key, value) in event_snapshot.as_object().ok_or("快照无效")? {
        result[key] = value.clone();
    }
    let mut reminders = result["item_reminder"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    reminders.extend(rows(
        conn,
        "item_reminder",
        "owner_type='todo' AND owner_id=?1",
        vec![id.into()],
    )?);
    result["item_reminder"] = json!(reminders);
    dependencies(conn, result)
}
pub(super) fn merge_snapshots(base: &Value, extra: &Value) -> Result<Value, String> {
    let mut merged = base.clone();
    for (table, list) in extra.as_object().ok_or("快照无效")? {
        let mut combined = merged[table].as_array().cloned().unwrap_or_default();
        for item in list.as_array().ok_or("快照行无效")? {
            let key = identity(table, item)?;
            if let Some(pos) = combined.iter().position(|existing| {
                identity(table, existing).is_ok_and(|candidate| candidate == key)
            }) {
                combined[pos] = item.clone();
            } else {
                combined.push(item.clone());
            }
        }
        merged[table] = json!(combined);
    }
    Ok(merged)
}
pub(super) fn known(conn: &Connection, snapshot: &Value) -> Result<Value, String> {
    let mut result = json!({});
    for (table, list) in snapshot.as_object().ok_or("快照无效")? {
        let mut current = vec![];
        for item in list.as_array().ok_or("快照行无效")? {
            let fields = keys(table)?;
            let values = fields
                .iter()
                .map(|key| sql_value(&item[*key]))
                .collect::<Result<Vec<_>, _>>()?;
            for row in rows(
                conn,
                table,
                &fields
                    .iter()
                    .map(|key| format!("{key}=?"))
                    .collect::<Vec<_>>()
                    .join(" AND "),
                values,
            )? {
                current.push(if table == "calendar" || table == "todo_group" {
                    json!({"id":row["id"],"create_time":row["create_time"]})
                } else {
                    row
                });
            }
        }
        result[table] = json!(current);
    }
    Ok(result)
}
fn references(snapshot: &Value) -> std::collections::BTreeMap<i64, i64> {
    let mut result = std::collections::BTreeMap::new();
    for (table, field) in [
        ("todo_item", "description_content_id"),
        ("todo_note_link", "content_id"),
        ("calendar_event", "detail_content_id"),
        ("calendar_event_note_link", "content_id"),
    ] {
        for row in snapshot[table].as_array().into_iter().flatten() {
            if table == "calendar_event"
                && snapshot["todo_calendar_mapping"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|link| link["calendar_event_id"] == row["id"])
            {
                continue;
            }
            if let Some(id) = row[field].as_i64().filter(|id| *id > 0) {
                *result.entry(id).or_insert(0) += 1;
            }
        }
    }
    result
}
pub(super) fn record(
    conn: &Connection,
    plugin: &str,
    entity: &str,
    identity: &str,
    title: &str,
    before: &Value,
    after: &Value,
) -> Result<(), String> {
    record_mutation(
        conn,
        plugin,
        entity,
        identity,
        title,
        before,
        after,
        if entity == "todo" {
            "delete_todo"
        } else {
            "delete_calendar_event"
        },
    )
}
pub(super) fn record_mutation(
    conn: &Connection,
    plugin: &str,
    entity: &str,
    identity: &str,
    title: &str,
    before: &Value,
    after: &Value,
    tool: &str,
) -> Result<(), String> {
    let operation = uuid::Uuid::new_v4().to_string();
    let now = common::now_millis();
    let mut pin_ids = std::collections::BTreeSet::new();
    for id in references(before).keys().chain(references(after).keys()) {
        pin_ids.insert(*id);
    }
    for id in pin_ids {
        let created = conn
            .query_row(
                "SELECT create_time FROM content_snapshots WHERE id=?1",
                [id],
                |row| row.get::<_, i64>(0),
            )
            .map_err(sql_error)?;
        conn.execute(
            "UPDATE contents SET ref_count=ref_count+1 WHERE id=?1",
            [id],
        )
        .map_err(sql_error)?;
        conn.execute(
            "DELETE FROM content_pending_releases WHERE content_id=?1",
            [id],
        )
        .map_err(sql_error)?;
        conn.execute(
            "INSERT INTO task_assistant_content_pin VALUES(?1,?2,?3)",
            params![operation, id, created],
        )
        .map_err(sql_error)?;
    }
    let mut task_dependencies = vec![];
    for event in before["calendar_event"].as_array().into_iter().flatten() {
        if let Some(id) = event["todo_item_id"].as_i64() {
            if let Some(row) = row(conn, "todo_item", id)? {
                task_dependencies.push(json!({"id":id,"create_time":row["create_time"]}));
            }
        }
    }
    for task in before["todo_item"].as_array().into_iter().flatten() {
        if let Some(parent) = task["parent_id"].as_i64() {
            if let Some(row) = row(conn, "todo_item", parent)? {
                task_dependencies.push(json!({"id":parent,"create_time":row["create_time"]}));
            }
        }
    }
    let before_state = json!({"rows":before,"mobileTaskDependencies":task_dependencies});
    let after_state = json!({"rows":after});
    conn.execute("INSERT INTO task_assistant_operation(id,batch_id,request_id,tool_name,request_hash,request_json,conversation_key,status,phase,before_json,after_json,create_time,update_time,undo_until) VALUES(?1,?1,?1,?2,?3,'{}',?4,'succeeded','completed',?5,?6,?7,?7,?8)",params![operation,tool,digest(before),format!("plugin:{plugin}"),before_state.to_string(),after_state.to_string(),now,now+RETENTION]).map_err(sql_error)?;
    conn.execute("INSERT INTO plugin_operations(plugin_id,action,entity,entity_id,title,payload,create_time) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![plugin,if tool.starts_with("delete_"){"delete"}else{"update"},entity,identity,title,json!({"operationId":operation}).to_string(),now]).map_err(sql_error)?;
    Ok(())
}
pub(super) fn release_pins(conn: &Connection, operation: &str) -> Result<(), String> {
    let mut stmt=conn.prepare("SELECT content_id,content_created_at FROM task_assistant_content_pin WHERE operation_id=?1").map_err(sql_error)?;
    let pins = stmt
        .query_map([operation], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(sql_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_error)?;
    for (id, created) in pins {
        if conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM content_snapshots WHERE id=?1 AND create_time=?2)",
                params![id, created],
                |row| row.get::<_, bool>(0),
            )
            .map_err(sql_error)?
        {
            common::release_content_reference(conn, id)?;
        }
    }
    conn.execute(
        "DELETE FROM task_assistant_content_pin WHERE operation_id=?1",
        [operation],
    )
    .map_err(sql_error)?;
    Ok(())
}
pub(super) fn restore(conn: &Connection, operation: &str) -> Result<(), String> {
    let (before,after,status,until):(String,String,String,i64)=conn.query_row("SELECT before_json,after_json,status,undo_until FROM task_assistant_operation WHERE id=?1",[operation],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).map_err(sql_error)?;
    if status != "succeeded" || until < common::now_millis() {
        return Err("操作已恢复或超过七天".into());
    }
    let before: Value = serde_json::from_str(&before).map_err(|_| "恢复快照损坏")?;
    let after: Value = serde_json::from_str(&after).map_err(|_| "恢复快照损坏")?;
    let old = &before["rows"];
    let mut reminder_owners = std::collections::BTreeSet::new();
    for (table, owner) in [("todo_item", "todo"), ("calendar_event", "event")] {
        for state in [&before["rows"], &after["rows"]] {
            for row in state[table].as_array().into_iter().flatten() {
                if let Some(id) = row["id"].as_i64() {
                    reminder_owners.insert((owner.to_owned(), id));
                }
            }
        }
    }
    for (owner, id) in &reminder_owners {
        let current = rows(
            conn,
            "item_reminder",
            "owner_type=?1 AND owner_id=?2",
            vec![owner.clone().into(), (*id).into()],
        )?;
        let expected = after["rows"]["item_reminder"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| row["owner_type"] == *owner && row["owner_id"] == *id)
            .cloned()
            .collect::<Vec<_>>();
        if digest(&json!(current)) != digest(&json!(expected)) {
            return Err("提醒已有后续修改，不能自动恢复".into());
        }
    }

    let mut union = old.clone();
    for (table, list) in after["rows"].as_object().ok_or("恢复快照损坏")? {
        let existing = union[table].as_array().cloned().unwrap_or_default();
        let mut merged = existing;
        for row in list.as_array().ok_or("快照行无效")? {
            let key = identity(table, row)?;
            if !merged
                .iter()
                .any(|value| identity(table, value).is_ok_and(|candidate| candidate == key))
            {
                merged.push(row.clone());
            }
        }
        union[table] = json!(merged);
    }
    let current = known(conn, &union)?;
    if normalize(&current)? != normalize(&after["rows"])? {
        return Err("PLUGIN_CONFLICT: 任务、日程或依赖已有后续变化，未覆盖".into());
    }
    for table in ["todo_group", "calendar"] {
        for dependency in old[table].as_array().into_iter().flatten() {
            let value = row(
                conn,
                table,
                dependency["id"].as_i64().ok_or("依赖身份无效")?,
            )?
            .ok_or("原分组或日历已删除")?;
            if value["create_time"] != dependency["create_time"] {
                return Err("原分组或日历身份已变化".into());
            }
        }
    }
    for dependency in before["mobileTaskDependencies"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if !old["todo_item"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|row| row["id"] == dependency["id"])
        {
            let value = row(
                conn,
                "todo_item",
                dependency["id"].as_i64().ok_or("任务身份无效")?,
            )?
            .ok_or("关联待办已删除")?;
            if value["create_time"] != dependency["create_time"] {
                return Err("关联待办身份已变化".into());
            }
        }
    }
    for link in old["doc_task_calendar_link"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let content = link["content_id"].as_i64().ok_or("关联正文身份无效")?;
        let task = link["task_id"].as_str().ok_or("关联待办身份无效")?;
        let current = conn
            .query_row(
                "SELECT create_time,content FROM content_snapshots WHERE id=?1",
                [content],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(sql_error)?
            .ok_or("关联正文已删除")?;
        let body: Value = serde_json::from_str(&current.1).map_err(|_| "关联正文损坏")?;
        if link["content_created_at"] != current.0
            || super::plugin_document_tasks::find(&body, task).is_none()
        {
            return Err("原正文待办已删除或身份变化，无法恢复关联日程".into());
        }
    }
    for value in old["todo_item"].as_array().into_iter().flatten() {
        if let Some(parent) = value["parent_id"].as_i64() {
            if row(conn, "todo_item", parent)?.is_none() {
                return Err("原父待办已删除".into());
            }
        }
    }
    let restored_events: std::collections::BTreeSet<i64> = old["calendar_event"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["id"].as_i64())
        .collect();
    for table in [
        "calendar_event_recurrence",
        "calendar_event_exception",
        "calendar_event_note_link",
    ] {
        for item in old[table].as_array().into_iter().flatten() {
            if let Some(event_id) = item["event_id"].as_i64() {
                if !restored_events.contains(&event_id)
                    && row(conn, "calendar_event", event_id)?.is_none()
                {
                    return Err("原主日程已删除，无法恢复关联数据".into());
                }
            }
            if table == "calendar_event_exception" {
                if let Some(override_id) = item["override_event_id"].as_i64() {
                    if !restored_events.contains(&override_id)
                        && row(conn, "calendar_event", override_id)?.is_none()
                    {
                        return Err("原例外日程已删除，无法恢复关联关系".into());
                    }
                }
            }
        }
    }
    let mut delete_tables: Vec<(&String, &Value)> = after["rows"]
        .as_object()
        .ok_or("快照无效")?
        .iter()
        .filter(|(table, _)| table.as_str() != "calendar" && table.as_str() != "todo_group")
        .collect();
    delete_tables.sort_by_key(|(table, _)| if is_event_child_table(table) { 0 } else { 1 });
    for (table, list) in delete_tables {
        for row in list.as_array().ok_or("快照行无效")? {
            let key = identity(table, row)?;
            if !old[table]
                .as_array()
                .into_iter()
                .flatten()
                .any(|previous| identity(table, previous).is_ok_and(|candidate| candidate == key))
            {
                let columns = keys(table)?;
                conn.execute(
                    &format!(
                        "DELETE FROM {table} WHERE {}",
                        columns
                            .iter()
                            .map(|key| format!("{key}=?"))
                            .collect::<Vec<_>>()
                            .join(" AND ")
                    ),
                    params_from_iter(
                        columns
                            .iter()
                            .map(|key| sql_value(&row[*key]))
                            .collect::<Result<Vec<_>, _>>()?,
                    ),
                )
                .map_err(sql_error)?;
            }
        }
    }
    let mut restore_tables: Vec<(&String, &Value)> = old
        .as_object()
        .ok_or("快照无效")?
        .iter()
        .filter(|(table, _)| table.as_str() != "calendar" && table.as_str() != "todo_group")
        .collect();
    restore_tables.sort_by_key(|(table, _)| if is_event_child_table(table) { 1 } else { 0 });
    for (table, list) in restore_tables {
        for item in list.as_array().ok_or("快照行无效")? {
            let fields = item
                .as_object()
                .ok_or("快照行无效")?
                .keys()
                .collect::<Vec<_>>();
            let identity = keys(table)?;
            let mut definition = conn
                .prepare(&format!("PRAGMA table_info({table})"))
                .map_err(sql_error)?;
            let columns = definition
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(sql_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_error)?;
            if fields.iter().any(|field| !columns.contains(field))
                || identity.iter().any(|field| item.get(*field).is_none())
            {
                return Err("恢复快照字段与当前结构不符".into());
            }
            let updates = fields
                .iter()
                .filter(|field| !identity.contains(&field.as_str()))
                .map(|field| format!("{field}=excluded.{field}"))
                .collect::<Vec<_>>()
                .join(",");
            conn.execute(
                &format!(
                    "INSERT INTO {table} ({}) VALUES ({}) ON CONFLICT({}) {}",
                    fields
                        .iter()
                        .map(|field| field.as_str())
                        .collect::<Vec<_>>()
                        .join(","),
                    vec!["?"; fields.len()].join(","),
                    identity.join(","),
                    if updates.is_empty() {
                        "DO NOTHING".to_owned()
                    } else {
                        format!("DO UPDATE SET {updates}")
                    }
                ),
                params_from_iter(
                    fields
                        .iter()
                        .map(|key| sql_value(&item[*key]))
                        .collect::<Result<Vec<_>, _>>()?,
                ),
            )
            .map_err(sql_error)?;
        }
    }
    let previous = references(old);
    let after_refs = references(&after["rows"]);
    let ref_ids: std::collections::BTreeSet<i64> =
        previous.keys().chain(after_refs.keys()).copied().collect();
    for id in ref_ids {
        let delta =
            previous.get(&id).copied().unwrap_or(0) - after_refs.get(&id).copied().unwrap_or(0);
        if delta > 0 {
            let pinned:Option<i64>=conn.query_row("SELECT content_created_at FROM task_assistant_content_pin WHERE operation_id=?1 AND content_id=?2",params![operation,id],|row|row.get(0)).optional().map_err(sql_error)?;
            let Some(created) = pinned else {
                return Err("恢复正文引用缺少保留记录".into());
            };
            if conn
                .execute(
                    "UPDATE contents SET ref_count=ref_count+?1 WHERE id=?2 AND create_time=?3",
                    params![delta, id, created],
                )
                .map_err(sql_error)?
                == 0
            {
                return Err("保留正文已丢失".into());
            }
            conn.execute(
                "DELETE FROM content_pending_releases WHERE content_id=?1",
                [id],
            )
            .map_err(sql_error)?;
        } else if delta < 0 {
            for _ in 0..(-delta) {
                common::release_content_reference(conn, id)?;
            }
        }
    }
    for (owner, id) in &reminder_owners {
        conn.execute(
            "DELETE FROM item_reminder WHERE owner_type=?1 AND owner_id=?2",
            params![owner, id],
        )
        .map_err(sql_error)?;
        for row in old["item_reminder"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| row["owner_type"] == *owner && row["owner_id"] == *id)
        {
            conn.execute(
                "INSERT INTO item_reminder(owner_type,owner_id,offset_ms) VALUES(?1,?2,?3)",
                params![owner, id, row["offset_ms"].as_i64()],
            )
            .map_err(sql_error)?;
        }
    }
    release_pins(conn, operation)?;
    conn.execute(
        "UPDATE task_assistant_operation SET status='undone',update_time=?1 WHERE id=?2",
        params![common::now_millis(), operation],
    )
    .map_err(sql_error)?;
    common::write_operation(conn, "todo", "update", 0, common::now_millis())?;
    common::write_operation(conn, "calendar_event", "update", 0, common::now_millis())?;
    Ok(())
}
pub(super) fn expire(conn: &Connection) -> Result<(), String> {
    let mut statement=conn.prepare("SELECT id FROM task_assistant_operation WHERE conversation_key LIKE 'plugin:%' AND undo_until<?1 AND before_json IS NOT NULL AND status<>'pending' AND phase<>'restore-prepared' LIMIT 50").map_err(sql_error)?;
    let ids = statement
        .query_map([common::now_millis()], |row| row.get::<_, String>(0))
        .map_err(sql_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_error)?;
    for id in ids {
        release_pins(conn, &id)?;
        conn.execute(
            "UPDATE task_assistant_operation SET before_json=NULL,after_json=NULL WHERE id=?1",
            [id],
        )
        .map_err(sql_error)?;
    }
    conn.execute("UPDATE plugin_operations SET action='expired',payload=json_object('operationId',json_extract(payload,'$.operationId')) WHERE entity IN ('todo','event') AND action IN ('delete','update') AND create_time<?1",[common::now_millis()-RETENTION]).map_err(sql_error)?;
    Ok(())
}

fn identity(table: &str, row: &Value) -> Result<String, String> {
    Ok(keys(table)?
        .iter()
        .map(|key| row[*key].to_string())
        .collect::<Vec<_>>()
        .join("\n"))
}
fn normalize(value: &Value) -> Result<Value, String> {
    let mut result = json!({});
    for (table, list) in value.as_object().ok_or("快照无效")? {
        let mut rows = std::collections::BTreeMap::new();
        for row in list.as_array().ok_or("快照行无效")? {
            let mut normalized = row.clone();
            if table == "calendar_event" {
                for key in [
                    "start_utc_ms",
                    "end_utc_ms",
                    "start_time_zone",
                    "end_time_zone",
                    "location",
                ] {
                    if normalized[key].is_null() {
                        normalized
                            .as_object_mut()
                            .ok_or("日程快照无效")?
                            .remove(key);
                    }
                }
            }
            rows.insert(identity(table, row)?, normalized);
        }
        result[table] = json!(rows.into_values().collect::<Vec<_>>());
    }
    Ok(result)
}
