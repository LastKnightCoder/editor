use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};
use std::collections::HashSet;

fn invalid(message: impl std::fmt::Display) -> String {
    format!("CONTENT_CONTRACT_INVALID: {message}")
}

pub(super) fn read(conn: &Connection, raw: &str) -> Result<Value, String> {
    let ids: Vec<String> = serde_json::from_str(raw).map_err(invalid)?;
    if ids.len() > 1024
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        || ids.iter().any(|id| {
            id.len() != 64
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
    {
        return Err(invalid("文档契约引用无效"));
    }
    let mut statement = conn.prepare("SELECT d.hash,d.definition FROM json_each(?1) r JOIN content_contract_definitions d ON d.hash=r.value").map_err(invalid)?;
    let rows = statement
        .query_map([raw], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(invalid)?;
    let mut dictionary = Map::new();
    for row in rows {
        let (id, definition) = row.map_err(invalid)?;
        dictionary.insert(id, serde_json::from_str(&definition).map_err(invalid)?);
    }
    if dictionary.len() != ids.len() {
        return Err(invalid("文档契约定义缺失"));
    }
    let value = Value::Object(dictionary);
    super::content_contracts::dictionary(&value)?;
    Ok(value)
}

pub(super) fn store(conn: &Connection, dictionary: &Value) -> Result<String, String> {
    super::content_contracts::dictionary(dictionary)?;
    let entries = dictionary
        .as_object()
        .ok_or_else(|| invalid("契约必须为字典"))?;
    for (hash, definition) in entries {
        let encoded = serde_json::to_string(definition).map_err(invalid)?;
        conn.execute("INSERT INTO content_contract_definitions(hash,definition) VALUES (?1,?2) ON CONFLICT(hash) DO NOTHING", params![hash, encoded]).map_err(invalid)?;
        let previous: String = conn
            .query_row(
                "SELECT definition FROM content_contract_definitions WHERE hash=?1",
                [hash],
                |row| row.get(0),
            )
            .map_err(invalid)?;
        if serde_json::from_str::<Value>(&previous).map_err(invalid)? != *definition {
            return Err(invalid("同摘要契约定义冲突"));
        }
    }
    serde_json::to_string(&entries.keys().collect::<Vec<_>>()).map_err(invalid)
}

pub(super) fn needs_upgrade(conn: &Connection) -> Result<bool, String> {
    let legacy = conn
        .prepare("PRAGMA table_info(content_documents)")
        .map_err(invalid)?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(invalid)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(invalid)?
        .iter()
        .any(|column| column == "contracts");
    let exists = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='content_contract_definitions')", [], |row| row.get::<_,bool>(0)).map_err(invalid)?;
    Ok(legacy || !exists)
}

pub(super) fn upgrade(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!(
        "../../../../../packages/db-schema/schema/main/11_contract_definitions.sql"
    ))
    .map_err(invalid)?;
    let legacy = conn
        .prepare("PRAGMA table_info(content_documents)")
        .map_err(invalid)?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(invalid)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(invalid)?
        .iter()
        .any(|column| column == "contracts");
    if legacy {
        let mut statement = conn
            .prepare("SELECT content_id,format_version,contracts FROM content_documents")
            .map_err(invalid)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(invalid)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(invalid)?;
        drop(statement);
        let mut converted = Vec::new();
        for (id, version, raw) in rows {
            if version != 2 && version != 3 {
                return Err(invalid("正文数据格式不兼容，已停止契约存储升级"));
            }
            let dictionary: Value = serde_json::from_str(&raw).map_err(invalid)?;
            converted.push((id, version + 2, store(conn, &dictionary)?));
        }
        conn.execute_batch("ALTER TABLE content_documents RENAME COLUMN contracts TO contract_ids")
            .map_err(invalid)?;
        for (id, version, ids) in converted {
            conn.execute("UPDATE content_documents SET contract_ids=?1,format_version=?2 WHERE content_id=?3", params![ids,version,id]).map_err(invalid)?;
        }
    }
    if !legacy {
        let columns = conn
            .prepare("PRAGMA table_info(content_documents)")
            .map_err(invalid)?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(invalid)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(invalid)?;
        if columns.iter().any(|column| column == "contract_ids") {
            let mut statement = conn
                .prepare("SELECT contract_ids FROM content_documents")
                .map_err(invalid)?;
            let ids = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(invalid)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(invalid)?;
            for raw in ids {
                read(conn, &raw)?;
            }
        }
    }
    upgrade_decks(conn)
}

fn upgrade_decks(conn: &Connection) -> Result<(), String> {
    if conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE name='walk_daily_decks'",
            [],
            |_| Ok(()),
        )
        .optional()
        .map_err(invalid)?
        .is_none()
    {
        return Ok(());
    }
    let mut statement = conn
        .prepare("SELECT date,items FROM walk_daily_decks")
        .map_err(invalid)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(invalid)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(invalid)?;
    drop(statement);
    for (date, raw) in rows {
        let items: Vec<Value> = serde_json::from_str(&raw).map_err(invalid)?;
        let mut entries = Vec::new();
        for item in items {
            let kind = item["ref"]["kind"].as_str().unwrap_or("");
            let id = item["ref"]["id"].as_i64().filter(|id| *id > 0);
            let reason = &item["reason"];
            let valid_reason = match reason["type"].as_str() {
                Some("random") => true,
                Some("stale") => reason["days"].as_i64().is_some_and(|n| n >= 0),
                Some("on-this-day") => reason["years"].as_i64().is_some_and(|n| n >= 0),
                _ => false,
            };
            if ![
                "card",
                "article",
                "project-item",
                "diary-moment",
                "pdf-annotation",
            ]
            .contains(&kind)
                || id.is_none()
                || !valid_reason
            {
                return Err(invalid("漫步牌堆引用或原因无效"));
            }
            let stored_reason = match reason["type"].as_str() {
                Some("stale") => serde_json::json!({"type":"stale","days":reason["days"]}),
                Some("on-this-day") => {
                    serde_json::json!({"type":"on-this-day","years":reason["years"]})
                }
                _ => serde_json::json!({"type":"random"}),
            };
            entries.push(serde_json::json!({"ref":{"kind":kind,"id":id},"reason":stored_reason}));
        }
        let encoded = serde_json::to_string(&entries).map_err(invalid)?;
        if encoded != raw {
            conn.execute(
                "UPDATE walk_daily_decks SET items=?1 WHERE date=?2",
                params![encoded, date],
            )
            .map_err(invalid)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn legacy() -> (Connection, Value) {
        let conn = Connection::open_in_memory().unwrap();
        let schema = include_str!("../../../../../packages/db-schema/schema/main.sql")
            .replace("contract_ids", "contracts");
        conn.execute_batch(&schema).unwrap();
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/fixtures/content-storage-roundtrip-v1.json"
        ))
        .unwrap();
        let dictionary = fixture["contracts"].clone();
        for id in [1, 2] {
            conn.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?1,10,20,'[]',0,1)", [id]).unwrap();
            conn.execute("INSERT INTO content_documents(content_id,document_id,format_version,contracts,revision) VALUES(?1,?2,2,?3,'original')", params![id,format!("document-{id}"),serde_json::to_string(&dictionary).unwrap()]).unwrap();
        }
        (conn, dictionary)
    }

    #[test]
    fn upgrade_shares_definitions_and_preserves_document_state() {
        let (mut conn, dictionary) = legacy();
        let tx = conn.transaction().unwrap();
        upgrade(&tx).unwrap();
        tx.commit().unwrap();
        let ids: String = conn
            .query_row(
                "SELECT contract_ids FROM content_documents WHERE content_id=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(read(&conn, &ids).unwrap(), dictionary);
        let count: usize = conn
            .query_row(
                "SELECT count(*) FROM content_contract_definitions",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, dictionary.as_object().unwrap().len());
        let metadata: (i64, String, i64, i64) = conn.query_row("SELECT format_version,revision,create_time,update_time FROM content_documents JOIN contents ON contents.id=content_id WHERE content_id=1", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).unwrap();
        assert_eq!(metadata, (4, "original".into(), 10, 20));
        let tx = conn.transaction().unwrap();
        upgrade(&tx).unwrap();
        tx.commit().unwrap();
        assert_eq!(read(&conn, &ids).unwrap(), dictionary);
    }

    #[test]
    fn conflicting_definition_rolls_back_the_upgrade() {
        let (mut conn, dictionary) = legacy();
        let hash = dictionary.as_object().unwrap().keys().next().unwrap();
        conn.execute(
            "INSERT INTO content_contract_definitions VALUES(?1,'{}')",
            [hash],
        )
        .unwrap();
        let tx = conn.transaction().unwrap();
        assert!(upgrade(&tx).unwrap_err().contains("契约定义冲突"));
        drop(tx);
        let original: String = conn
            .query_row(
                "SELECT contracts FROM content_documents WHERE content_id=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&original).unwrap(),
            dictionary
        );
    }

    #[test]
    fn missing_definition_is_not_replaced_by_an_empty_dictionary() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main/11_contract_definitions.sql"
        ))
        .unwrap();
        let ids = serde_json::to_string(&vec!["a".repeat(64)]).unwrap();
        assert!(read(&conn, &ids).unwrap_err().contains("定义缺失"));
    }
}
