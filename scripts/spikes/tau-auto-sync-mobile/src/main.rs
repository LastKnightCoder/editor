use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[allow(dead_code)]
#[path = "../../../../apps/mobile/src-tauri/src/database/content_contracts.rs"]
mod content_contracts;
#[allow(dead_code)]
#[path = "../../../../apps/mobile/src-tauri/src/database/contract_storage.rs"]
mod contract_storage;

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 4 {
        return Err("usage: bridge <temporary-db> <input.json> <output.json>".into());
    }
    let path = std::path::Path::new(&args[1]).canonicalize()?;
    let temporary = std::env::temp_dir().canonicalize()?;
    if !path.starts_with(temporary)
        || !path.ancestors().any(|part| {
            part.file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("tau-auto-sync-spike-"))
        })
    {
        return Err("spike only accepts its temporary fixture databases".into());
    }
    let input: Value = serde_json::from_slice(&std::fs::read(&args[2])?)?;
    let content_id = input["contentId"].as_i64().ok_or("contentId missing")?;
    let state: Vec<u8> = serde_json::from_value(input["state"].clone())?;
    let mut conn = Connection::open(&path)?;
    conn.execute_batch("PRAGMA foreign_keys=ON;")?;
    let tx = conn.transaction()?;
    content_contracts::write(
        &tx,
        content_id,
        &input["content"],
        Some(&input["contracts"]),
        input["expectedRevision"].as_str(),
        input["documentId"].as_str(),
        input["sourceId"].as_str(),
        100,
    )
    .map_err(std::io::Error::other)?;
    // 实验补线仅承载快照和不透明 Yjs 字节；完整 Tauri 命令及任务联动不在此桥中。
    tx.execute(
        "UPDATE contents SET content=?1,update_time=100 WHERE id=?2",
        params![serde_json::to_string(&input["content"])?, content_id],
    )?;
    let revision: String = tx.query_row(
        "SELECT revision FROM content_documents WHERE content_id=?1",
        [content_id],
        |row| row.get(0),
    )?;
    tx.execute("INSERT INTO spike_sync_state VALUES (?1,?2,?3,?4) ON CONFLICT(document_id) DO UPDATE SET state=excluded.state,digest=excluded.digest,projection_revision=excluded.projection_revision", params![input["documentId"].as_str(),state,format!("{:x}",Sha256::digest(&state)),revision])?;
    if input["abortBeforeCommit"].as_bool() == Some(true) {
        std::process::exit(73);
    }
    if input["interrupt"].as_bool() == Some(true) {
        return Err("INTERRUPTED_BEFORE_COMMIT".into());
    }
    tx.commit()?;
    if input["loseAck"].as_bool() == Some(true) {
        std::process::exit(74);
    }
    drop(conn);
    let conn = Connection::open(path)?;
    let (document, ids, revision): (String, String, String) = conn.query_row(
        "SELECT document_id,contract_ids,revision FROM content_documents WHERE content_id=?1",
        [content_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let content: String = conn.query_row(
        "SELECT content FROM content_snapshots WHERE id=?1",
        [content_id],
        |row| row.get(0),
    )?;
    let state: Vec<u8> = conn.query_row(
        "SELECT state FROM spike_sync_state WHERE document_id=?1",
        [&document],
        |row| row.get(0),
    )?;
    let contracts = contract_storage::read(&conn, &ids).map_err(std::io::Error::other)?;
    let integrity: String = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    std::fs::write(
        &args[3],
        serde_json::to_vec_pretty(&json!({
            "documentId":document,"revision":revision,"content":serde_json::from_str::<Value>(&content)?,
            "contracts":contracts,"state":state,"integrity":integrity
        }))?,
    )?;
    Ok(())
}
fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
