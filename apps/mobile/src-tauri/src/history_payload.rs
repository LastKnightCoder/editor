use flate2::{read::MultiGzDecoder, write::GzEncoder, Compression};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

const MAX_BYTES: usize = 8 * 1024 * 1024;
const HEADER: usize = 36;
fn invalid() -> String {
    "HISTORY_PAYLOAD_INVALID: 历史载荷损坏、编码不支持或超过大小上限".into()
}

pub(crate) fn decode(codec: &str, payload: &[u8]) -> Result<Vec<u8>, String> {
    if payload.is_empty() || payload.len() > MAX_BYTES {
        return Err(invalid());
    }
    if codec == "raw" {
        return Ok(payload.to_vec());
    }
    if codec != "gzip-v1" || payload.len() < HEADER + 18 {
        return Err(invalid());
    }
    let size = u32::from_le_bytes(payload[..4].try_into().map_err(|_| invalid())?) as usize;
    if size == 0 || size > MAX_BYTES {
        return Err(invalid());
    }
    let mut raw = Vec::with_capacity(size.min(64 * 1024));
    MultiGzDecoder::new(&payload[HEADER..])
        .take(size as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| invalid())?;
    if raw.len() != size || Sha256::digest(&raw)[..] != payload[4..HEADER] {
        return Err(invalid());
    }
    Ok(raw)
}

pub(crate) fn encode(raw: &[u8]) -> Result<Option<Vec<u8>>, String> {
    if raw.is_empty() || raw.len() > MAX_BYTES {
        return Err(invalid());
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(raw).map_err(|_| invalid())?;
    let compressed = encoder.finish().map_err(|_| invalid())?;
    if compressed.len() + HEADER >= raw.len() {
        return Ok(None);
    }
    let mut payload = Vec::with_capacity(HEADER + compressed.len());
    payload.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    payload.extend_from_slice(&Sha256::digest(raw));
    payload.extend_from_slice(&compressed);
    if decode("gzip-v1", &payload)? != raw {
        return Err(invalid());
    }
    Ok(Some(payload))
}

pub(crate) fn needs_upgrade(conn: &Connection) -> Result<bool, String> {
    let columns = conn
        .prepare("PRAGMA table_info(content_history_versions)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(columns.iter().any(|name| name == "state")
        || !columns.iter().any(|name| name == "payload_codec")
        || !columns.iter().any(|name| name == "retired"))
}

pub(crate) fn upgrade(conn: &Connection) -> Result<(), String> {
    let columns = conn
        .prepare("PRAGMA table_info(content_history_versions)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if columns.is_empty() {
        return Ok(());
    }
    if columns.iter().any(|name| name == "state") {
        conn.execute_batch("ALTER TABLE content_history_versions RENAME COLUMN state TO payload")
            .map_err(|e| e.to_string())?;
    }
    if !columns.iter().any(|name| name == "payload_codec") {
        conn.execute_batch("ALTER TABLE content_history_versions ADD COLUMN payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1') AND (payload_codec='raw' OR length(payload)>=54))").map_err(|e|e.to_string())?;
    }
    if !columns.iter().any(|name| name == "retired") {
        let schema = include_str!(
            "../../../../packages/db-schema/schema/main/14_content_history_versions.sql"
        )
        .replacen(
            "content_history_versions",
            "content_history_versions_next",
            1,
        );
        conn.execute_batch(&schema).map_err(|e| e.to_string())?;
        conn.execute_batch("INSERT INTO content_history_versions_next(document_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,payload,payload_codec)
          SELECT document_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,payload,payload_codec FROM content_history_versions;
          DROP TABLE content_history_versions;
          ALTER TABLE content_history_versions_next RENAME TO content_history_versions;").map_err(|e|e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compressed_payload_roundtrips_and_rejects_corruption_and_size_forgery() {
        let raw = "正文与历史版本".repeat(4000).into_bytes();
        let encoded = encode(&raw).unwrap().unwrap();
        assert_eq!(decode("gzip-v1", &encoded).unwrap(), raw);
        for offset in [4, HEADER, encoded.len() - 5] {
            let mut damaged = encoded.clone();
            damaged[offset] ^= 0xff;
            assert!(decode("gzip-v1", &damaged).is_err());
        }
        let mut oversized = encoded.clone();
        oversized[..4].copy_from_slice(&((MAX_BYTES + 1) as u32).to_le_bytes());
        assert!(decode("gzip-v1", &oversized).is_err());
        let mut bomb = encoded.clone();
        bomb[..4].copy_from_slice(&1u32.to_le_bytes());
        assert!(decode("gzip-v1", &bomb).is_err());
        assert!(decode("future", &encoded).is_err());
        assert!(encode(&vec![0; MAX_BYTES + 1]).is_err());
    }

    #[test]
    fn raw_payload_and_small_unprofitable_payload_are_preserved() {
        let raw = vec![1, 2, 3, 4];
        assert_eq!(decode("raw", &raw).unwrap(), raw);
        assert_eq!(encode(&raw).unwrap(), None);
        assert!(decode("raw", &[]).is_err());
    }

    #[test]
    fn maximum_legal_payload_roundtrips_without_expanding_past_the_limit() {
        let raw = vec![b'x'; MAX_BYTES];
        let encoded = encode(&raw).unwrap().unwrap();
        assert_eq!(decode("gzip-v1", &encoded).unwrap(), raw);
    }
}

pub(crate) fn prepare_backup(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(include_str!(
        "../../../../packages/db-schema/src/history-archive/backup.sql"
    ))?;
    let columns = conn
        .prepare("PRAGMA history_cache.table_info(library_history_backup)")?
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !columns.iter().any(|name| name == "payload_codec") {
        conn.execute_batch("ALTER TABLE history_cache.library_history_backup ADD COLUMN payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1'))")?;
    }
    if !columns.iter().any(|name| name == "retired") {
        let schema = include_str!("../../../../packages/db-schema/src/history-archive/backup.sql")
            .replacen("library_history_backup", "library_history_backup_next", 1);
        conn.execute_batch(&schema)?;
        conn.execute_batch("INSERT INTO history_cache.library_history_backup_next(cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state,payload_codec)
          SELECT cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state,payload_codec FROM history_cache.library_history_backup;
          DROP TABLE history_cache.library_history_backup;
          ALTER TABLE history_cache.library_history_backup_next RENAME TO library_history_backup;")?;
    }
    Ok(())
}
