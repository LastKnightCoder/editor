use super::{
    capture::verify_configuration,
    capture_exchange::{CaptureScope, METADATA},
    replica_commit, replica_native,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{ffi, params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::ffi::CStr;
use std::os::raw::{c_char, c_int, c_void};
use tauri::{AppHandle, Emitter, WebviewWindow};

const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_IMAGE: i64 = 256 * 1024 * 1024;
const MAX_QUERY: usize = 16 * 1024 * 1024;

struct QueryScope<'a> {
    db: &'a Connection,
    budget: Box<usize>,
}

unsafe extern "C" fn query_authorizer(
    _: *mut c_void,
    action: c_int,
    first: *const c_char,
    second: *const c_char,
    _: *const c_char,
    _: *const c_char,
) -> c_int {
    let name = |value: *const c_char| {
        if value.is_null() {
            ""
        } else {
            CStr::from_ptr(value).to_str().unwrap_or("")
        }
    };
    let allowed = match action {
        ffi::SQLITE_SELECT | ffi::SQLITE_READ | ffi::SQLITE_RECURSIVE => true,
        ffi::SQLITE_PRAGMA => {
            name(first).eq_ignore_ascii_case("schema_version") && second.is_null()
        }
        ffi::SQLITE_FUNCTION => matches!(
            name(second).to_ascii_lowercase().as_str(),
            "count"
                | "min"
                | "max"
                | "sum"
                | "coalesce"
                | "length"
                | "hex"
                | "substr"
                | "typeof"
                | "char"
                | "like"
                | "glob"
                | "instr"
        ),
        _ => false,
    };
    if allowed {
        ffi::SQLITE_OK
    } else {
        ffi::SQLITE_DENY
    }
}

unsafe extern "C" fn query_progress(data: *mut c_void) -> c_int {
    let remaining = &mut *data.cast::<usize>();
    *remaining = remaining.saturating_sub(1);
    c_int::from(*remaining == 0)
}

impl<'a> QueryScope<'a> {
    fn enter(db: &'a Connection) -> Result<Self, String> {
        let mut scope = Self {
            db,
            budget: Box::new(10_000),
        };
        // 调用方持有缓存连接锁；回调只覆盖本次查询，读事务的建立与结束不受限制。
        unsafe {
            if ffi::sqlite3_set_authorizer(
                db.handle(),
                Some(query_authorizer),
                std::ptr::null_mut(),
            ) != ffi::SQLITE_OK
            {
                return Err("REPLICA_QUERY_INVALID: 无法建立只读作用域".into());
            }
            ffi::sqlite3_progress_handler(
                db.handle(),
                1000,
                Some(query_progress),
                (&mut *scope.budget as *mut usize).cast(),
            );
        }
        Ok(scope)
    }
}

impl Drop for QueryScope<'_> {
    fn drop(&mut self) {
        unsafe {
            ffi::sqlite3_progress_handler(self.db.handle(), 0, None, std::ptr::null_mut());
            if ffi::sqlite3_set_authorizer(self.db.handle(), None, std::ptr::null_mut())
                != ffi::SQLITE_OK
            {
                eprintln!("清理复制查询只读作用域失败");
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "camelCase", deny_unknown_fields)]
pub enum ReplicaCommand {
    Stamp,
    Snapshot,
    Query {
        sql: String,
    },
    Commit {
        expected: String,
        bytes: String,
        sequences: BTreeMap<String, String>,
    },
}
#[derive(Deserialize)]
pub struct ReplicaRequest {
    pub scope: CaptureScope,
    pub request: ReplicaCommand,
}
#[derive(Debug, Serialize)]
pub struct ReplicaReply {
    pub value: Value,
    pub tables: Vec<String>,
}

fn validate_state(db: &Connection, scope: &CaptureScope) -> Result<(), String> {
    verify_configuration(db, &scope.configuration)?;
    let c = &scope.configuration;
    let correct:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM replica_state WHERE id='main' AND source_id=?1 AND epoch=?2 AND actor_id=?3 AND profile_hash=?4)",params![c.source_id,c.epoch,c.actor,c.profile_hash],|row|row.get(0)).map_err(|e|e.to_string())?;
    if !correct {
        return Err("REPLICA_IDENTITY_CHANGED: 复制身份已变化，原输入保留".into());
    }
    let pending: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM replica_capture_batches)",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if pending {
        return Err("REPLICA_CAPTURE_PENDING: 先转换已提交的本机输入".into());
    }
    Ok(())
}

fn query(db: &Connection, sql: &str) -> Result<Value, String> {
    if sql.is_empty() || sql.len() > 64 * 1024 || sql.contains('\0') {
        return Err("REPLICA_QUERY_INVALID: 查询超过预算".into());
    }
    let _scope = QueryScope::enter(db)?;
    let mut statement = db
        .prepare(sql)
        .map_err(|e| format!("REPLICA_QUERY_INVALID: 复制读取不能修改数据库或执行受限操作: {e}"))?;
    if !statement.readonly() {
        return Err("REPLICA_QUERY_INVALID: 复制读取不能修改数据库".into());
    }
    let columns = statement
        .column_names()
        .map(|name| name.to_string())
        .collect::<Vec<_>>();
    if columns.len() > 256 {
        return Err("REPLICA_QUERY_CAPACITY: 查询列超过预算".into());
    }
    let mut rows = statement.query([]).map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    let mut total = 0;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        if result.len() >= 1000 {
            return Err("REPLICA_QUERY_CAPACITY: 查询行超过预算，继续分页".into());
        }
        let mut value = Map::new();
        for (index, column) in columns.iter().enumerate() {
            let raw = row.get_ref(index).map_err(|e| e.to_string())?;
            let size = match raw {
                rusqlite::types::ValueRef::Blob(bytes) => bytes.len().saturating_mul(2),
                rusqlite::types::ValueRef::Text(bytes) => bytes.len(),
                _ => 32,
            };
            total += size + column.len() + 32;
            if total > MAX_QUERY {
                return Err("REPLICA_QUERY_CAPACITY: 查询载荷超过预算，原件保留".into());
            }
            value.insert(column.clone(), replica_commit::scalar(raw)?);
        }
        result.push(value);
    }
    Ok(json!({"rows":result}))
}

pub(crate) fn execute(db: &Connection, input: &ReplicaRequest) -> Result<ReplicaReply, String> {
    if let ReplicaCommand::Commit {
        expected,
        bytes,
        sequences,
    } = &input.request
    {
        if bytes.len() > MAX_BYTES.div_ceil(3) * 4 || sequences.len() > 256 {
            return Err("REPLICA_INSTALL_CAPACITY: 安装超过预算".into());
        }
        let bytes = STANDARD.decode(bytes).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_BYTES {
            return Err("REPLICA_INSTALL_CAPACITY: 安装超过预算".into());
        }
        let allowed = &input.scope.configuration.tables;
        let mut tables = Vec::new();
        for row in replica_native::inspect(&bytes)? {
            if !allowed.iter().any(|name| name == row.table()) && !METADATA.contains(&row.table()) {
                return Err("REPLICA_INSTALL_INVALID: 安装超出已核验物理范围".into());
            }
            if !METADATA.contains(&row.table()) && !tables.iter().any(|name| name == row.table()) {
                tables.push(row.table().to_owned());
            }
        }
        let mut counters = BTreeMap::new();
        for (table, value) in sequences {
            let sequence = value
                .parse::<i64>()
                .ok()
                .filter(|n| *n >= 0 && n.to_string() == *value)
                .ok_or("REPLICA_INSTALL_INVALID: 分配水位无效")?;
            if !allowed.contains(table) {
                return Err("REPLICA_INSTALL_INVALID: 分配表超出捕获范围".into());
            }
            counters.insert(table.clone(), sequence);
        }
        validate_state(db, &input.scope)?;
        let mut observed = allowed.clone();
        observed.extend(METADATA.iter().map(|name| name.to_string()));
        let committed =
            replica_commit::commit_observed(db, expected, &bytes, &counters, &observed, || {
                validate_state(db, &input.scope)
            })?;
        if committed.is_none() {
            tables.clear();
        }
        return Ok(ReplicaReply {
            value: json!({"applied":committed.is_some(),"token":committed}),
            tables,
        });
    }
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    validate_state(&tx, &input.scope)?;
    let value = match &input.request {
        ReplicaCommand::Stamp => json!({"token":replica_commit::token(&tx)?}),
        ReplicaCommand::Snapshot => {
            let pages: i64 = tx
                .pragma_query_value(None, "page_count", |row| row.get(0))
                .map_err(|e| e.to_string())?;
            let size: i64 = tx
                .pragma_query_value(None, "page_size", |row| row.get(0))
                .map_err(|e| e.to_string())?;
            if pages.saturating_mul(size) > MAX_IMAGE {
                return Err("REPLICA_INSTALL_CAPACITY: 规划映像超过预算".into());
            }
            let (token, image) = replica_commit::snapshot(&tx)?;
            json!({"token":token,"image":STANDARD.encode(image)})
        }
        ReplicaCommand::Query { sql } => query(&tx, sql)?,
        ReplicaCommand::Commit { .. } => unreachable!(),
    };
    Ok(ReplicaReply {
        value,
        tables: vec![],
    })
}

#[tauri::command]
pub async fn replica_endpoint(
    app: AppHandle,
    window: WebviewWindow,
    payload: ReplicaRequest,
) -> Result<Value, String> {
    crate::plugin_transport::window_allowed(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = super::open_active_database(&app)?;
        if db.database_name() != payload.scope.database {
            return Err("DATABASE_REPLACED: 接收资料库已切换".into());
        }
        let reply = execute(&db, &payload)?;
        if !reply.tables.is_empty() {
            if let Err(error) = app.emit(
                "database:replica-committed",
                json!({"database":payload.scope.database,"generation":payload.scope.configuration.generation,"tables":reply.tables}),
            ) {
                eprintln!("复制已提交，发送查询通知失败: {error}");
            }
        }
        Ok(reply.value)
    })
    .await
    .map_err(|_| "REPLICA_INSTALL_FAILED: 接收安装任务中断，原输入保留".to_string())?
}

#[cfg(test)]
#[path = "replica_exchange_tests.rs"]
mod tests;
