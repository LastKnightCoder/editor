use super::recovery_rows::RecoveryRowStore;
use rusqlite::{params, types::Value, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

const TABLES: &[(&str, &[&str])] = &[
    (
        "pomodoro_presets",
        &["rounds", "break_min", "long_break_min", "auto_advance"],
    ),
    ("pomodoro_sessions", &["cycle_id", "cycle_round"]),
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroColumnPreparationPayload {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub source: String,
    pub limit: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroColumnPreparationPage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    pub archived: Vec<String>,
    pub removed: Vec<String>,
    pub reset: bool,
    pub has_more: bool,
}

#[derive(Deserialize, Serialize)]
struct Preparation {
    source: String,
    sql: String,
    columns: Vec<String>,
    epoch: String,
    after: Option<String>,
}

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}
fn key(table: &str) -> String {
    format!("replica_retired_columns:{table}")
}
fn trigger(table: &str, action: &str) -> String {
    format!("tau_retired_columns_{table}_{action}")
}
fn meta(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT value FROM schema_meta WHERE key=?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(|e| e.to_string())
}
fn save(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute("INSERT INTO schema_meta(key,value,updated_at)VALUES(?1,?2,0) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn cursor(value: &str) -> Result<i64, String> {
    value
        .parse::<i64>()
        .ok()
        .filter(|parsed| parsed.to_string() == value)
        .ok_or_else(|| "退役列准备游标无效".to_string())
}
fn pending(conn: &Connection) -> Result<Vec<(&'static str, Vec<String>)>, String> {
    let mut result = Vec::new();
    for (table, retired) in TABLES {
        let mut statement = conn
            .prepare(&format!("PRAGMA table_info({})", quoted(table)))
            .map_err(|e| e.to_string())?;
        let columns = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        let selected: Vec<String> = retired
            .iter()
            .filter(|name| columns.iter().any(|column| column == **name))
            .map(|name| (*name).to_owned())
            .collect();
        if !selected.is_empty() {
            result.push((*table, selected));
        }
    }
    Ok(result)
}

pub(super) fn prepare_page(
    conn: &mut Connection,
    source: &str,
    limit: usize,
    expected_generation: Option<&str>,
) -> Result<PomodoroColumnPreparationPage, String> {
    if limit == 0 || limit > 64 {
        return Err("退役列保全分页预算无效".into());
    }
    if source.is_empty() || source.encode_utf16().count() > 4096 || source.contains('\0') {
        return Err("退役列保全来源无效".into());
    }
    if !conn.is_autocommit() {
        return Err("退役列保全不能嵌套业务事务".into());
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if let Some(expected) = expected_generation {
        if meta(&tx, "local_generation")?.as_deref() != Some(expected) {
            return Err("DATABASE_REPLACED: 退役列准备上下文已失效".into());
        }
    }
    let active: bool = tx
        .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
            row.get(0)
        })
        .map_err(|e| e.to_string())?;
    if active {
        return Err("已有复制会话需显式迁移，不能调整退役列".into());
    }
    let pending = pending(&tx)?;
    let Some((table, columns)) = pending.first() else {
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(PomodoroColumnPreparationPage {
            table: None,
            archived: vec![],
            removed: vec![],
            reset: false,
            has_more: false,
        });
    };
    let state_key = key(table);
    let epoch_key = format!("{state_key}:epoch");
    let sql: String = tx
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE type='table' AND name=?1",
            [table],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let original = meta(&tx, &state_key)?;
    let mut preparation = if let Some(original) = original {
        let preparation: Preparation =
            serde_json::from_str(&original).map_err(|_| "退役列准备凭据无效".to_string())?;
        if preparation.source != source || preparation.sql != sql || preparation.columns != *columns
        {
            return Err("退役列来源或结构已变化，原材料保留".into());
        }
        if let Some(after) = &preparation.after {
            cursor(after)?;
        }
        for action in ["insert", "update", "delete"] {
            let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?1 AND tbl_name=?2)",params![trigger(table,action),table],|row|row.get(0)).map_err(|e|e.to_string())?;
            if !exists {
                return Err("退役列准备的写入屏障缺失，原材料保留".into());
            }
        }
        preparation
    } else {
        save(&tx, &epoch_key, "0")?;
        for action in ["INSERT", "UPDATE", "DELETE"] {
            let operation = if action == "UPDATE" {
                let mut watched = vec![quoted("id")];
                watched.extend(columns.iter().map(|column| quoted(column)));
                format!("UPDATE OF {}", watched.join(","))
            } else {
                action.to_owned()
            };
            tx.execute_batch(&format!("CREATE TRIGGER {} AFTER {operation} ON {} BEGIN UPDATE schema_meta SET value=CAST(value AS INTEGER)+1,updated_at=0 WHERE key='{epoch_key}';END",quoted(&trigger(table,&action.to_lowercase())),quoted(table))).map_err(|e|e.to_string())?;
        }
        Preparation {
            source: source.to_owned(),
            sql,
            columns: columns.clone(),
            epoch: "0".into(),
            after: None,
        }
    };
    let epoch = meta(&tx, &epoch_key)?.ok_or("退役列写入水位无效，原材料保留")?;
    if cursor(&epoch)? < 0 {
        return Err("退役列写入水位无效，原材料保留".into());
    }
    let reset = preparation.epoch != epoch;
    if reset {
        preparation.epoch = epoch;
        preparation.after = None;
    }
    let after = preparation.after.as_deref().map(cursor).transpose()?;
    let rows = {
        let mut statement = tx
            .prepare(&format!(
                "SELECT id FROM {} WHERE ?1 IS NULL OR id>?1 ORDER BY id LIMIT ?2",
                quoted(table)
            ))
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params![after, limit + 1], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        rows
    };
    let mut archived = Vec::new();
    {
        let allowed = [*table];
        let archive = RecoveryRowStore::new(&tx, source, &allowed)?;
        for id in rows.iter().take(limit) {
            let record = archive.capture(
                table,
                &[Value::Integer(*id)],
                "retired-pomodoro-columns",
                &format!("{table}:{id}"),
            )?;
            archive.verify(&record.id)?;
            archived.push(record.id);
        }
    }
    let removed;
    let has_more;
    if rows.len() > limit {
        preparation.after = Some(rows[limit - 1].to_string());
        save(
            &tx,
            &state_key,
            &serde_json::to_string(&preparation).map_err(|e| e.to_string())?,
        )?;
        removed = vec![];
        has_more = true;
    } else {
        for action in ["insert", "update", "delete"] {
            tx.execute_batch(&format!("DROP TRIGGER {}", quoted(&trigger(table, action))))
                .map_err(|e| e.to_string())?;
        }
        for column in columns {
            tx.execute_batch(&format!(
                "ALTER TABLE {} DROP COLUMN {}",
                quoted(table),
                quoted(column)
            ))
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "DELETE FROM schema_meta WHERE key IN(?1,?2)",
            params![state_key, epoch_key],
        )
        .map_err(|e| e.to_string())?;
        removed = columns.clone();
        has_more = pending.len() > 1;
    }
    let result = PomodoroColumnPreparationPage {
        table: Some((*table).to_owned()),
        archived,
        removed,
        reset,
        has_more,
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
