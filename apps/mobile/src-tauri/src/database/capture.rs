use rusqlite::{
    params, session::Session, Connection, OptionalExtension, Transaction, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, Write};
use std::ops::{Deref, DerefMut};

const PART_BYTES: usize = 512 * 1024;
const MAX_BYTES: usize = 64 * 1024 * 1024;

#[path = "capture_trail.rs"]
mod trail;
pub(crate) fn continuation_batches(before: &str, after: &str) -> Option<Vec<i64>> {
    trail::chain(before, after)
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaptureConfiguration {
    pub source_id: String,
    pub generation: String,
    pub epoch: String,
    pub actor: String,
    pub profile_hash: String,
    pub tables: Vec<String>,
}
fn failure(message: impl Into<String>) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ABORT),
        Some(message.into()),
    )
}
fn validate(db: &Connection, configuration: &CaptureConfiguration) -> rusqlite::Result<()> {
    if [
        &configuration.source_id,
        &configuration.generation,
        &configuration.epoch,
        &configuration.actor,
    ]
    .iter()
    .any(|v| v.is_empty() || v.len() > 256)
        || configuration.profile_hash.len() != 64
        || !configuration
            .profile_hash
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
        || configuration.tables.is_empty()
        || configuration.tables.len() > 256
        || configuration.tables.windows(2).any(|p| p[0] >= p[1])
    {
        return Err(failure("REPLICA_CAPTURE_INVALID: 捕获作用域或表清单无效"));
    }
    let matches:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM library_identity l JOIN schema_meta m ON m.key='local_generation' WHERE l.id=1 AND l.source_id=?1 AND m.value=?2)",params![configuration.source_id,configuration.generation],|row|row.get(0))?;
    if !matches {
        return Err(failure(
            "DATABASE_REPLACED: 捕获来源或代次已变化，原事务保留",
        ));
    }
    for name in &configuration.tables {
        if name.starts_with("replica_")
            || name.starts_with("sqlite_")
            || name.is_empty()
            || name.len() > 128
            || !name.bytes().all(|v| v.is_ascii_alphanumeric() || v == b'_')
        {
            return Err(failure("REPLICA_CAPTURE_INVALID: 捕获表身份无效"));
        }
        let sql: Option<String> = db
            .query_row(
                "SELECT sql FROM sqlite_schema WHERE type='table' AND name=?1",
                [name],
                |row| row.get(0),
            )
            .optional()?;
        if sql.is_none_or(|sql| sql.to_ascii_uppercase().contains("VIRTUAL TABLE")) {
            return Err(failure("REPLICA_CAPTURE_INVALID: 捕获表缺失或不是普通表"));
        }
        let mut query = db.prepare(&format!("PRAGMA table_info(\"{name}\")"))?;
        let keys = query
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(5)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let keys = keys
            .iter()
            .filter(|(position, _, _)| *position > 0)
            .collect::<Vec<_>>();
        if keys.is_empty()
            || keys.iter().any(|(_, not_null, kind)| {
                !not_null && !(keys.len() == 1 && kind.eq_ignore_ascii_case("INTEGER"))
            })
        {
            return Err(failure("REPLICA_CAPTURE_INVALID: 捕获表需要非空显式主键"));
        }
    }
    Ok(())
}

pub(crate) fn verify_configuration(
    db: &Connection,
    configuration: &CaptureConfiguration,
) -> Result<(), String> {
    validate(db, configuration).map_err(|e| e.to_string())?;
    let (raw, cookie): (String, i64) = db
        .query_row(
            "SELECT configuration,schema_cookie FROM replica_capture_state WHERE id='main'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "REPLICA_CAPTURE_STOPPED: 原生捕获尚未配置")?;
    let stored: CaptureConfiguration = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if stored != *configuration
        || cookie
            != db
                .pragma_query_value(None, "schema_version", |row| row.get::<_, i64>(0))
                .map_err(|e| e.to_string())?
    {
        return Err("REPLICA_CAPTURE_CONFLICT: 捕获来源或结构已变化".into());
    }
    Ok(())
}

pub(crate) fn replica_writes_allowed(db: &Connection, tables: &[&str]) -> Result<bool, String> {
    let replicated: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
            row.get(0)
        })
        .map_err(|e| e.to_string())?;
    if !replicated {
        return Ok(true);
    }
    let raw: Option<String> = db
        .query_row(
            "SELECT configuration FROM replica_capture_state WHERE id='main'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(raw) = raw else { return Ok(false) };
    let configuration: CaptureConfiguration =
        serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    verify_configuration(db, &configuration)?;
    if tables.iter().any(|name| {
        !configuration
            .tables
            .iter()
            .any(|configured| configured == name)
    }) {
        return Ok(false);
    }
    db.query_row("SELECT EXISTS(SELECT 1 FROM replica_state WHERE id='main' AND source_id=?1 AND epoch=?2 AND actor_id=?3 AND profile_hash=?4)", params![configuration.source_id,configuration.epoch,configuration.actor,configuration.profile_hash], |row| row.get(0)).map_err(|e| e.to_string())
}

/** 仅由已校验profile的宿主启用；未转换的旧复制日志或捕获队列不能隐式换代。 */
#[cfg(test)]
pub(crate) fn configure(
    db: &mut Connection,
    configuration: &CaptureConfiguration,
) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    validate(&tx, configuration)?;
    if tx.query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
        row.get::<_, bool>(0)
    })? {
        return Err(failure(
            "REPLICA_CAPTURE_MIGRATION_REQUIRED: 旧复制日志须先显式迁移",
        ));
    }
    let raw = serde_json::to_string(configuration).map_err(|e| failure(e.to_string()))?;
    let current: Option<String> = tx
        .query_row(
            "SELECT configuration FROM replica_capture_state WHERE id='main'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let schema: i64 = tx.pragma_query_value(None, "schema_version", |row| row.get(0))?;
    if current.as_deref() == Some(raw.as_str()) {
        let cookie: i64 = tx.query_row(
            "SELECT schema_cookie FROM replica_capture_state WHERE id='main'",
            [],
            |row| row.get(0),
        )?;
        if cookie != schema {
            return Err(failure(
                "REPLICA_CAPTURE_MIGRATION_REQUIRED: 捕获结构已变化",
            ));
        }
        return Ok(());
    }
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM replica_capture_batches)",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(failure(
            "REPLICA_CAPTURE_PENDING: 未转换增量不能更换捕获作用域",
        ));
    }
    tx.execute("INSERT INTO replica_capture_state(id,configuration,schema_cookie)VALUES('main',?1,?2) ON CONFLICT(id)DO UPDATE SET configuration=excluded.configuration,schema_cookie=excluded.schema_cookie",params![raw,schema])?;
    tx.commit()
}

struct Capture<'a> {
    session: Session<'a>,
    metadata: Session<'a>,
    observation: trail::Observation,
    configuration: String,
    schema_cookie: i64,
}
pub(crate) struct CapturedTransaction<'a> {
    database: &'a Connection,
    transaction: Transaction<'a>,
    capture: Option<Capture<'a>>,
}
impl<'a> Deref for CapturedTransaction<'a> {
    type Target = Transaction<'a>;
    fn deref(&self) -> &Self::Target {
        &self.transaction
    }
}
impl DerefMut for CapturedTransaction<'_> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.transaction
    }
}

pub(crate) fn transaction(db: &Connection) -> rusqlite::Result<CapturedTransaction<'_>> {
    transaction_with_behavior(db, TransactionBehavior::Deferred)
}
pub(crate) fn transaction_with_behavior(
    db: &Connection,
    behavior: TransactionBehavior,
) -> rusqlite::Result<CapturedTransaction<'_>> {
    let transaction = Transaction::new_unchecked(db, behavior)?;
    let exists:bool=transaction.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='replica_capture_state' AND type='table')",[],|row|row.get(0))?;
    let configuration: Option<(String, i64)> = if exists {
        transaction
            .query_row(
                "SELECT configuration,schema_cookie FROM replica_capture_state WHERE id='main'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
    } else {
        None
    };
    let capture = if let Some((raw, schema_cookie)) = configuration {
        let configuration: CaptureConfiguration = serde_json::from_str(&raw)
            .map_err(|e| failure(format!("REPLICA_CAPTURE_INVALID: {e}")))?;
        validate(&transaction, &configuration)?;
        let actual: i64 =
            transaction.pragma_query_value(None, "schema_version", |row| row.get(0))?;
        if actual != schema_cookie {
            return Err(failure(
                "REPLICA_CAPTURE_MIGRATION_REQUIRED: 捕获结构已变化，原队列保留",
            ));
        }
        let mut session = Session::new(db)?;
        for table in &configuration.tables {
            session.attach(Some(table.as_str()))?;
        }
        let mut metadata = Session::new(db)?;
        let tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'replica_*' AND name NOT GLOB 'replica_capture_*' ORDER BY name")?.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        for table in tables {
            metadata.attach(Some(table.as_str()))?;
        }
        Some(Capture {
            session,
            metadata,
            observation: trail::observe(db).map_err(failure)?,
            configuration: raw,
            schema_cookie,
        })
    } else {
        None
    };
    Ok(CapturedTransaction {
        database: db,
        transaction,
        capture,
    })
}

struct Parts<'a> {
    db: &'a Connection,
    batch: i64,
    buffer: Vec<u8>,
    count: usize,
    total: usize,
    digest: Sha256,
    error: Option<rusqlite::Error>,
}
impl Parts<'_> {
    fn finish_part(&mut self) -> rusqlite::Result<()> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        self.db.execute(
            "INSERT INTO replica_capture_parts(batch_id,part,bytes,sha256)VALUES(?1,?2,?3,?4)",
            params![
                self.batch,
                self.count as i64,
                self.buffer,
                format!("{:x}", Sha256::digest(&self.buffer))
            ],
        )?;
        self.count += 1;
        self.buffer.clear();
        Ok(())
    }
}
impl Write for Parts<'_> {
    fn write(&mut self, mut bytes: &[u8]) -> io::Result<usize> {
        let length = bytes.len();
        if self.total.saturating_add(length) > MAX_BYTES {
            return Err(io::Error::other(
                "REPLICA_CAPTURE_CAPACITY: 单事务增量超过64MiB，原事务回滚",
            ));
        }
        self.digest.update(bytes);
        self.total += length;
        while !bytes.is_empty() {
            let take = (PART_BYTES - self.buffer.len()).min(bytes.len());
            self.buffer.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if self.buffer.len() == PART_BYTES {
                if let Err(error) = self.finish_part() {
                    self.error = Some(error);
                    return Err(io::Error::other("REPLICA_CAPTURE_FAILED: 捕获分片写入失败"));
                }
            }
        }
        Ok(length)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl CapturedTransaction<'_> {
    pub fn commit(self) -> rusqlite::Result<()> {
        let Self {
            database,
            transaction,
            capture,
        } = self;
        let last_insert = transaction.last_insert_rowid();
        let mut confirmation = None;
        if let Some(mut capture) = capture {
            if !capture.session.is_empty() {
                let expected: CaptureConfiguration = serde_json::from_str(&capture.configuration)
                    .map_err(|e| failure(e.to_string()))?;
                validate(&transaction, &expected)?;
                let current: String = transaction.query_row(
                    "SELECT configuration FROM replica_capture_state WHERE id='main'",
                    [],
                    |row| row.get(0),
                )?;
                if current != capture.configuration {
                    return Err(failure("REPLICA_CAPTURE_CONFLICT: 捕获配置在事务内变化"));
                }
                let schema: i64 =
                    transaction.pragma_query_value(None, "schema_version", |row| row.get(0))?;
                if schema != capture.schema_cookie {
                    return Err(failure(
                        "REPLICA_CAPTURE_MIGRATION_REQUIRED: 业务事务改变了捕获结构",
                    ));
                }
                transaction.execute("INSERT INTO replica_capture_batches(transaction_id,configuration,byte_length,part_count,payload_hash)VALUES(?1,?2,0,0,?3)",params![uuid::Uuid::new_v4().to_string(),capture.configuration,"0".repeat(64)])?;
                let batch = transaction.last_insert_rowid();
                let mut sink = Parts {
                    db: &transaction,
                    batch,
                    buffer: Vec::with_capacity(PART_BYTES),
                    count: 0,
                    total: 0,
                    digest: Sha256::new(),
                    error: None,
                };
                let result = capture.session.changeset_strm(&mut sink);
                if let Some(error) = sink.error.take() {
                    return Err(error);
                }
                result?;
                sink.finish_part()?;
                if sink.total == 0 {
                    transaction
                        .execute("DELETE FROM replica_capture_batches WHERE id=?1", [batch])?;
                } else {
                    transaction.execute("UPDATE replica_capture_batches SET byte_length=?1,part_count=?2,payload_hash=?3 WHERE id=?4",params![sink.total as i64,sink.count as i64,format!("{:x}",sink.digest.finalize()),batch])?;
                    if capture.metadata.is_empty() {
                        confirmation = Some(
                            capture
                                .observation
                                .prepare(&transaction, batch)
                                .map_err(failure)?,
                        );
                    }
                }
            }
            drop(capture);
        }
        // 捕获元数据插入不能改变原业务在提交后读取的实体编号回执。
        unsafe { rusqlite::ffi::sqlite3_set_last_insert_rowid(transaction.handle(), last_insert) };
        transaction.commit()?;
        if let Some(confirmation) = confirmation {
            confirmation.committed(database);
        }
        Ok(())
    }
    #[cfg(test)]
    pub fn rollback(self) -> rusqlite::Result<()> {
        let Self {
            transaction,
            capture,
            ..
        } = self;
        drop(capture);
        transaction.rollback()
    }
}

#[cfg(test)]
#[path = "capture_tests.rs"]
mod tests;
