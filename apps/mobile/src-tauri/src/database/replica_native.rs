//! Internal SQLite replication primitives; not registered as Tauri commands.

use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{ffi, session::Session, Connection, Transaction};
use serde::Serialize;
use std::cmp::Ordering;
use std::collections::BTreeSet;
use std::ffi::CStr;
use std::os::raw::{c_int, c_void};
use std::sync::{Arc, Mutex};
use std::{ptr, slice};

struct ReadScope<'a>(&'a mut Connection);

impl Drop for ReadScope<'_> {
    fn drop(&mut self) {
        if let Err(error) = self
            .0
            .authorizer(None::<fn(AuthContext<'_>) -> Authorization>)
        {
            eprintln!("清理复制查询依赖作用域失败: {error}");
        }
    }
}

pub fn read_dependencies<T>(
    connection: &mut Connection,
    mut authorize: impl for<'a> FnMut(AuthContext<'a>) -> Authorization + Send + 'static,
    query: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> rusqlite::Result<(T, Vec<String>)> {
    let dependencies = Arc::new(Mutex::new(BTreeSet::new()));
    let observed = dependencies.clone();
    // 作用域持有独占连接，authorizer 清理前句柄始终有效。
    let handle = unsafe { connection.handle() } as usize;
    connection.authorizer(Some(move |context: AuthContext<'_>| {
        if let AuthAction::Read { table_name, .. } = &context.action {
            let Ok(mut tables) = observed.lock() else {
                return Authorization::Deny;
            };
            if let Some(database) = context.database_name {
                tables.insert(format!("{database}.{table_name}"));
            } else {
                let mut index = 0;
                loop {
                    let name = unsafe { ffi::sqlite3_db_name(handle as *mut ffi::sqlite3, index) };
                    if name.is_null() {
                        break;
                    }
                    let database = unsafe { CStr::from_ptr(name) }.to_string_lossy();
                    tables.insert(format!("{database}.{table_name}"));
                    index += 1;
                }
            }
        }
        authorize(context)
    }))?;
    let scope = ReadScope(connection);
    let value = query(scope.0)?;
    drop(scope);
    let tables = dependencies
        .lock()
        .map_err(|_| rusqlite::Error::InvalidQuery)?
        .iter()
        .cloned()
        .collect();
    Ok((value, tables))
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum SqlValue {
    Missing,
    Null,
    Integer(String),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowChange {
    table: String,
    operation: &'static str,
    indirect: bool,
    primary_key: Vec<bool>,
    old_values: Vec<SqlValue>,
    new_values: Vec<SqlValue>,
}

impl SqlValue {
    fn compare(&self, other: &Self) -> Ordering {
        let kind = |value: &Self| match value {
            Self::Missing => 0,
            Self::Null => 1,
            Self::Integer(_) => 2,
            Self::Real(_) => 3,
            Self::Text(_) => 4,
            Self::Blob(_) => 5,
        };
        match (self, other) {
            (Self::Missing, Self::Missing) | (Self::Null, Self::Null) => Ordering::Equal,
            (Self::Integer(a), Self::Integer(b)) | (Self::Text(a), Self::Text(b)) => a.cmp(b),
            (Self::Real(a), Self::Real(b)) => a.total_cmp(b),
            (Self::Blob(a), Self::Blob(b)) => a.cmp(b),
            _ => kind(self).cmp(&kind(other)),
        }
    }
}
impl RowChange {
    pub(crate) fn table(&self) -> &str {
        &self.table
    }
    pub(crate) fn primary_key(&self) -> &[bool] {
        &self.primary_key
    }
    fn compare_effect(&self, other: &Self) -> Ordering {
        let values = |left: &[SqlValue], right: &[SqlValue]| {
            left.iter()
                .zip(right)
                .map(|(a, b)| a.compare(b))
                .find(|order| *order != Ordering::Equal)
                .unwrap_or_else(|| left.len().cmp(&right.len()))
        };
        self.table
            .cmp(&other.table)
            .then_with(|| self.operation.cmp(other.operation))
            .then_with(|| self.primary_key.cmp(&other.primary_key))
            .then_with(|| values(&self.old_values, &other.old_values))
            .then_with(|| values(&self.new_values, &other.new_values))
    }
}

/** 对账保留原始类型和字节，只忽略来源／回放的间接标记及行输出顺序。 */
pub(crate) fn same_effects(expected: &[u8], actual: &[u8]) -> Result<bool, String> {
    let mut expected = inspect(expected)?;
    let mut actual = inspect(actual)?;
    expected.sort_unstable_by(RowChange::compare_effect);
    actual.sort_unstable_by(RowChange::compare_effect);
    Ok(expected.len() == actual.len()
        && expected
            .iter()
            .zip(&actual)
            .all(|(a, b)| a.compare_effect(b) == Ordering::Equal))
}

#[derive(Debug, Serialize)]
pub struct Conflict {
    pub kind: i32,
    pub table: String,
}

#[derive(Debug, Serialize)]
pub struct ApplyResult {
    pub status: i32,
    pub conflicts: Vec<Conflict>,
}

pub fn capture_transaction<T>(
    connection: &mut Connection,
    tables: &[&str],
    write: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<T>,
    persist: impl FnOnce(&Transaction<'_>, &[u8]) -> rusqlite::Result<()>,
) -> rusqlite::Result<(T, Vec<u8>)> {
    let transaction = connection.transaction()?;
    let mut session = Session::new(&transaction)?;
    for table in tables {
        session.attach(Some(*table))?;
    }
    let result = write(&transaction)?;
    let mut bytes = Vec::new();
    session.changeset_strm(&mut bytes)?;
    drop(session);
    persist(&transaction, &bytes)?;
    transaction.commit()?;
    Ok((result, bytes))
}

struct Changeset(*mut ffi::sqlite3_changeset_iter);

impl Drop for Changeset {
    fn drop(&mut self) {
        unsafe { ffi::sqlite3changeset_finalize(self.0) };
    }
}

unsafe fn value(input: *mut ffi::sqlite3_value) -> Result<SqlValue, String> {
    if input.is_null() {
        return Ok(SqlValue::Missing);
    }
    Ok(match ffi::sqlite3_value_type(input) {
        ffi::SQLITE_NULL => SqlValue::Null,
        ffi::SQLITE_INTEGER => SqlValue::Integer(ffi::sqlite3_value_int64(input).to_string()),
        ffi::SQLITE_FLOAT => SqlValue::Real(ffi::sqlite3_value_double(input)),
        ffi::SQLITE_TEXT => {
            let data = ffi::sqlite3_value_text(input);
            let length = ffi::sqlite3_value_bytes(input) as usize;
            let bytes = if length == 0 {
                &[]
            } else if data.is_null() {
                return Err("SQLite returned a null text pointer".into());
            } else {
                slice::from_raw_parts(data, length)
            };
            SqlValue::Text(
                std::str::from_utf8(bytes)
                    .map_err(|error| error.to_string())?
                    .to_owned(),
            )
        }
        ffi::SQLITE_BLOB => {
            let data = ffi::sqlite3_value_blob(input);
            let length = ffi::sqlite3_value_bytes(input) as usize;
            let bytes = if length == 0 {
                Vec::new()
            } else if data.is_null() {
                return Err("SQLite returned a null blob pointer".into());
            } else {
                slice::from_raw_parts(data.cast::<u8>(), length).to_vec()
            };
            SqlValue::Blob(bytes)
        }
        other => return Err(format!("Unknown SQLite value type: {other}")),
    })
}

fn checked(status: i32) -> Result<(), String> {
    if status == ffi::SQLITE_OK {
        Ok(())
    } else {
        Err(format!("SQLite changeset error: {status}"))
    }
}

pub fn inspect(bytes: &[u8]) -> Result<Vec<RowChange>, String> {
    let length = c_int::try_from(bytes.len()).map_err(|error| error.to_string())?;
    let mut handle = ptr::null_mut();
    unsafe {
        checked(ffi::sqlite3changeset_start(
            &mut handle,
            length,
            bytes.as_ptr().cast_mut().cast(),
        ))?;
        let changeset = Changeset(handle);
        let mut rows = Vec::new();
        loop {
            let status = ffi::sqlite3changeset_next(changeset.0);
            if status == ffi::SQLITE_DONE {
                break;
            }
            if status != ffi::SQLITE_ROW {
                return Err(format!("Invalid changeset: {status}"));
            }
            let (mut table, mut count, mut code, mut indirect) = (ptr::null(), 0, 0, 0);
            checked(ffi::sqlite3changeset_op(
                handle,
                &mut table,
                &mut count,
                &mut code,
                &mut indirect,
            ))?;
            let (mut primary_key, mut pk_count) = (ptr::null_mut(), 0);
            checked(ffi::sqlite3changeset_pk(
                handle,
                &mut primary_key,
                &mut pk_count,
            ))?;
            if table.is_null() || primary_key.is_null() || count < 1 || pk_count != count {
                return Err("Invalid changeset table definition".into());
            }
            let mut old_values = Vec::new();
            let mut new_values = Vec::new();
            for column in 0..count {
                let (mut before, mut after) = (ptr::null_mut(), ptr::null_mut());
                if code != ffi::SQLITE_INSERT {
                    checked(ffi::sqlite3changeset_old(handle, column, &mut before))?;
                }
                if code != ffi::SQLITE_DELETE {
                    checked(ffi::sqlite3changeset_new(handle, column, &mut after))?;
                }
                old_values.push(value(before)?);
                new_values.push(value(after)?);
            }
            rows.push(RowChange {
                table: CStr::from_ptr(table)
                    .to_str()
                    .map_err(|error| error.to_string())?
                    .to_owned(),
                operation: match code {
                    ffi::SQLITE_INSERT => "insert",
                    ffi::SQLITE_UPDATE => "update",
                    ffi::SQLITE_DELETE => "delete",
                    _ => return Err("Unknown changeset operation".into()),
                },
                indirect: indirect != 0,
                primary_key: slice::from_raw_parts(primary_key, count as usize)
                    .iter()
                    .map(|flag| *flag != 0)
                    .collect(),
                old_values,
                new_values,
            });
        }
        Ok(rows)
    }
}

unsafe extern "C" fn abort_conflict(
    context: *mut c_void,
    kind: c_int,
    iterator: *mut ffi::sqlite3_changeset_iter,
) -> c_int {
    let conflicts = &mut *context.cast::<Vec<Conflict>>();
    let (mut table, mut columns, mut operation, mut indirect) = (ptr::null(), 0, 0, 0);
    if kind != ffi::SQLITE_CHANGESET_FOREIGN_KEY {
        ffi::sqlite3changeset_op(
            iterator,
            &mut table,
            &mut columns,
            &mut operation,
            &mut indirect,
        );
    }
    conflicts.push(Conflict {
        kind,
        table: if table.is_null() {
            String::new()
        } else {
            CStr::from_ptr(table).to_string_lossy().into_owned()
        },
    });
    ffi::SQLITE_CHANGESET_ABORT
}

pub fn apply(connection: &Connection, bytes: &[u8]) -> Result<ApplyResult, String> {
    if connection.is_autocommit() {
        return Err("Apply requires an outer transaction".into());
    }
    let length = c_int::try_from(bytes.len()).map_err(|error| error.to_string())?;
    let guarded:bool=connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_install_context')",[],|row|row.get(0)).map_err(|e|e.to_string())?;
    if guarded {
        let active: i64 = connection
            .query_row(
                "SELECT active FROM replica_install_context WHERE id='main'",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if active != 0 {
            return Err("Invalid replication installation scope; input retained".into());
        }
        connection
            .execute(
                "UPDATE replica_install_context SET active=1 WHERE id='main'",
                [],
            )
            .map_err(|e| e.to_string())?;
    }
    let mut conflicts = Vec::new();
    let status = unsafe {
        ffi::sqlite3changeset_apply_v2(
            connection.handle(),
            length,
            bytes.as_ptr().cast_mut().cast(),
            None,
            Some(abort_conflict),
            (&mut conflicts as *mut Vec<Conflict>).cast(),
            ptr::null_mut(),
            ptr::null_mut(),
            ffi::SQLITE_CHANGESETAPPLY_FKNOACTION,
        )
    };
    if guarded {
        connection
            .execute(
                "UPDATE replica_install_context SET active=0 WHERE id='main'",
                [],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(ApplyResult { status, conflicts })
}
