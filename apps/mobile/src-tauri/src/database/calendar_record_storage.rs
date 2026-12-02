use rusqlite::{params, Connection, OptionalExtension};

pub(super) fn needs_bootstrap(conn: &Connection) -> Result<bool, String> {
    let mut statement = conn.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN('schema_meta','calendar_event_records','calendar_event_origins')").map_err(|error|error.to_string())?;
    let tables = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let marker = if tables.iter().any(|name| name == "schema_meta") {
        conn.query_row(
            "SELECT value FROM schema_meta WHERE key='calendar_records_storage'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
    } else {
        None
    };
    if marker
        .as_deref()
        .is_some_and(|value| value != "1" && value != "2")
    {
        return Err("日程规范存储版本不兼容，原资料保留".into());
    }
    if marker.as_deref()==Some("1") && conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_state')",[],|row|row.get::<_,bool>(0)).map_err(|error|error.to_string())? && conn.query_row("SELECT EXISTS(SELECT 1 FROM replica_state)",[],|row|row.get::<_,bool>(0)).map_err(|error|error.to_string())? {
        return Err("已有复制会话的日程存储升级需要显式日志迁移，原队列保留".into());
    }
    let count = ["calendar_event_records", "calendar_event_origins"]
        .into_iter()
        .filter(|table| tables.iter().any(|name| name.as_str() == *table))
        .count();
    if count == 1 || (marker.is_some() && count != 2) {
        return Err("日程规范存储缺失，需要从规范材料恢复，不能从读取缓存重建".into());
    }
    if count == 2 && conn.query_row("SELECT EXISTS(SELECT 1 FROM calendar_event_origins o WHERE (o.kind IN('manual','legacy') OR (?1 AND o.kind='pomodoro')) AND NOT EXISTS(SELECT 1 FROM calendar_event_records r WHERE r.id=o.calendar_event_id))",params![marker.as_deref()==Some("2")],|row|row.get::<_,bool>(0)).map_err(|error|error.to_string())? { return Err("日程规范记录缺失，读取缓存和原输入保留".into()); }
    Ok(marker.as_deref() != Some("2"))
}

pub(super) fn bootstrap(conn: &Connection, needed: bool, now: i64) -> Result<(), String> {
    if !needed {
        return Ok(());
    }
    if conn.is_autocommit() {
        return Err("日程规范存储初始化需要原升级事务".into());
    }
    let marker = conn
        .query_row(
            "SELECT value FROM schema_meta WHERE key='calendar_records_storage'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    conn.execute_batch(if marker.as_deref() == Some("1") {
        include_str!("../../../../../packages/db-schema/src/calendar-records/upgrade-v1.sql")
    } else {
        include_str!("../../../../../packages/db-schema/src/calendar-records/bootstrap.sql")
    })
    .map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO schema_meta(key,value,updated_at)VALUES('calendar_records_storage','2',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        params![now],
    )
    .map_err(|error| error.to_string())?;
    needs_bootstrap(conn)?;
    Ok(())
}
