use super::capture::{self, CapturedTransaction};
use rusqlite::{Connection, Params, TransactionBehavior};
use std::ops::{Deref, DerefMut};
use std::path::Path;

/** 主库来源事务和独立SQL提交共用同一捕获边界；原生安装继续显式使用裸连接。 */
pub struct MainConnection(Connection);

impl MainConnection {
    pub(crate) fn open(path: impl AsRef<Path>) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
        Ok(Self::new(connection))
    }
    pub(crate) fn new(connection: Connection) -> Self {
        Self(connection)
    }
    pub(crate) fn transaction(&mut self) -> rusqlite::Result<CapturedTransaction<'_>> {
        capture::transaction(&self.0)
    }
    pub(crate) fn transaction_with_behavior(
        &mut self,
        behavior: TransactionBehavior,
    ) -> rusqlite::Result<CapturedTransaction<'_>> {
        capture::transaction_with_behavior(&self.0, behavior)
    }
    pub(crate) fn execute<P: Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize> {
        if !self.0.is_autocommit() {
            return self.0.execute(sql, params);
        }
        let tx = capture::transaction(&self.0)?;
        let changed = tx.execute(sql, params)?;
        tx.commit()?;
        Ok(changed)
    }
}

impl Deref for MainConnection {
    type Target = Connection;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl DerefMut for MainConnection {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

#[cfg(test)]
#[path = "main_connection_tests.rs"]
mod tests;
