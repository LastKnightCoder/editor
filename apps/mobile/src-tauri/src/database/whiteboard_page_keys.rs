use rusqlite::Connection;

pub(super) fn migrate(conn: &Connection) -> Result<(), String> {
    let columns = conn
        .prepare("PRAGMA table_info(white_board_contents)")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|e| e.to_string())?;
    if columns.is_empty() {
        return Ok(());
    }
    if conn.is_autocommit() {
        return Err("白板页身份升级必须在开库事务中执行".into());
    }
    if !columns.iter().any(|name| name == "page_key") {
        conn.execute_batch("ALTER TABLE white_board_contents ADD COLUMN page_key TEXT")
            .map_err(|e| e.to_string())?;
    }
    let has_pages:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='whiteboard_document_pages' AND type='table')",[],|row|row.get(0)).map_err(|e|e.to_string())?;
    if !has_pages {
        conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_whiteboard_page_key ON white_board_contents(page_key) WHERE page_key IS NOT NULL").map_err(|e|e.to_string())?;
        return Ok(());
    }
    let invalid:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM whiteboard_document_pages p LEFT JOIN white_board_contents c ON c.id=p.content_id WHERE c.id IS NULL OR p.content_created_at IS NOT c.create_time OR (c.page_key IS NOT NULL AND c.page_key<>json_array(p.document_id,p.page_id)))",[],|row|row.get(0)).map_err(|e|e.to_string())?;
    if invalid {
        return Err("白板页来源或稳定槽位不一致，原资料保留".into());
    }
    let pending:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM whiteboard_document_pages p JOIN white_board_contents c ON c.id=p.content_id WHERE c.page_key IS NULL)",[],|row|row.get(0)).map_err(|e|e.to_string())?;
    let has_replica:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='replica_state' AND type='table')",[],|row|row.get(0)).map_err(|e|e.to_string())?;
    if pending
        && has_replica
        && conn
            .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
                row.get::<_, bool>(0)
            })
            .map_err(|e| e.to_string())?
    {
        return Err("旧复制日志需要显式白板页身份迁移，原队列保留".into());
    }
    conn.execute_batch(include_str!(
        "../../../../../packages/db-schema/src/whiteboard-page-keys.sql"
    ))
    .map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_whiteboard_page_key ON white_board_contents(page_key) WHERE page_key IS NOT NULL").map_err(|e|e.to_string())?;
    Ok(())
}
