use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

fn fail(message: &str) -> String {
    format!("CONTENT_CONTRACT_INVALID: {message}")
}

pub(super) fn prepare_new(
    content: &Value,
    supplied: Option<&Value>,
) -> Result<(Value, Value), String> {
    let contracts = supplied.ok_or_else(|| fail("新建正文缺少契约"))?.clone();
    dictionary(&contracts)?;
    let mut content = content.clone();
    fn assign_identities(value: &mut Value, depth: usize) -> Result<(), String> {
        if depth > 64 {
            return Err(fail("正文层级过深"));
        }
        let nodes = value
            .as_array_mut()
            .ok_or_else(|| fail("正文必须是节点数组"))?;
        for node in nodes {
            if node.get("children").is_none() && node["text"].is_string() {
                continue;
            }
            node["collabId"] = Value::String(uuid::Uuid::new_v4().to_string());
            assign_identities(
                node.get_mut("children")
                    .ok_or_else(|| fail("节点缺少子节点"))?,
                depth + 1,
            )?;
        }
        Ok(())
    }
    assign_identities(&mut content, 0)?;
    Ok((content, contracts))
}
fn token(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
        .ok_or_else(|| fail("身份字段无效"))
}
fn serialized(value: &Value) -> Result<String, String> {
    serde_json::to_string(value).map_err(|_| fail("JSON 数据无效"))
}
fn valid_field(value: &str) -> bool {
    let mut chars = value.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '-'))
        && !matches!(value, "__proto__" | "constructor" | "prototype")
}
fn data(value: &Value, depth: usize, count: &mut usize) -> Result<(), String> {
    *count += 1;
    if depth > 64 || *count > 500_000 {
        return Err(fail("数据结构超过容量"));
    }
    if let Some(values) = value.as_array() {
        for value in values {
            data(value, depth + 1, count)?;
        }
    }
    if let Some(values) = value.as_object() {
        for (key, value) in values {
            if matches!(key.as_str(), "__proto__" | "constructor" | "prototype") {
                return Err(fail("数据属性无效"));
            }
            data(value, depth + 1, count)?;
        }
    }
    Ok(())
}
pub(super) fn dictionary(value: &Value) -> Result<(), String> {
    let entries = value.as_object().ok_or_else(|| fail("契约必须为字典"))?;
    if entries.len() > 1024 || serialized(value)?.len() > 1024 * 1024 {
        return Err(fail("契约超过容量"));
    }
    let mut versions = HashSet::new();
    for (id, contract) in entries {
        let properties = contract.as_object().ok_or_else(|| fail("节点契约无效"))?;
        if properties.len() != 10
            || properties.keys().any(|key| {
                ![
                    "format",
                    "domain",
                    "owner",
                    "type",
                    "dataVersion",
                    "textFields",
                    "structuredFields",
                    "resources",
                    "kind",
                    "isVoid",
                ]
                .contains(&key.as_str())
            })
            || serialized(contract)?.len() > 16 * 1024
        {
            return Err(fail("契约属性无效"));
        }
        if id != &format!("{:x}", Sha256::digest(serialized(contract)?.as_bytes())) {
            return Err(fail("契约摘要不匹配"));
        }
        if contract["format"] != 2
            || contract["domain"] != "editor-node"
            || !matches!(contract["kind"].as_str(), Some("block" | "inline"))
            || !contract["isVoid"].is_boolean()
            || contract["dataVersion"].as_u64().unwrap_or(0) == 0
        {
            return Err(fail("不支持该节点契约"));
        }
        let owner = token(&contract["owner"])?;
        let kind = token(&contract["type"])?;
        if [owner, kind]
            .iter()
            .any(|value| value.encode_utf16().count() > 128 || value.trim() != *value)
            || contract["dataVersion"].as_u64().unwrap_or(u64::MAX) > 9_007_199_254_740_991
        {
            return Err(fail("契约身份无效"));
        }
        if !versions.insert((owner, kind, contract["dataVersion"].as_u64())) {
            return Err(fail("节点数据版本重复"));
        }
        let fields = contract["textFields"]
            .as_array()
            .ok_or_else(|| fail("文本字段声明无效"))?;
        if fields.len() > 32 || contract["structuredFields"] != serde_json::json!([]) {
            return Err(fail("协作字段声明无效"));
        }
        let mut names = HashSet::new();
        for field in fields {
            let name = token(field)?;
            if name.len() > 128
                || !valid_field(name)
                || matches!(
                    name,
                    "type"
                        | "children"
                        | "text"
                        | "collabId"
                        | "tauContract"
                        | "__proto__"
                        | "constructor"
                        | "prototype"
                )
                || !names.insert(name)
            {
                return Err(fail("文本字段重复或占用结构"));
            }
        }
        let resources = contract["resources"]
            .as_array()
            .ok_or_else(|| fail("资源声明无效"))?;
        if resources.len() > 16 {
            return Err(fail("资源声明超过容量"));
        }
        let mut paths = HashSet::new();
        for resource in resources {
            let properties = resource.as_object().ok_or_else(|| fail("资源声明无效"))?;
            if properties
                .keys()
                .any(|key| !["path", "kind", "preview", "alt", "caption"].contains(&key.as_str()))
                || !matches!(
                    resource["kind"].as_str(),
                    Some("image" | "video" | "audio" | "file")
                )
            {
                return Err(fail("资源声明无效"));
            }
            let path = token(&resource["path"])?;
            let parts: Vec<&str> = path.split('.').collect();
            if path.len() > 128
                || !paths.insert(path)
                || parts.iter().enumerate().any(|(i, part)| {
                    !valid_field(part.strip_suffix("[]").unwrap_or(part))
                        || (i + 1 == parts.len() && part.ends_with("[]"))
                })
            {
                return Err(fail("资源路径无效"));
            }
            for alias in ["preview", "alt", "caption"] {
                if let Some(value) = resource.get(alias) {
                    if !valid_field(token(value)?) {
                        return Err(fail("资源别名无效"));
                    }
                }
            }
            let root = parts[0].strip_suffix("[]").unwrap_or(parts[0]);
            if names.contains(root)
                || matches!(
                    root,
                    "type" | "children" | "text" | "collabId" | "tauContract"
                )
                || (parts.len() == 1
                    && resource["preview"]
                        .as_str()
                        .map(|value| names.contains(value))
                        .unwrap_or(false))
            {
                return Err(fail("资源字段与协作或结构字段重叠"));
            }
        }
    }
    Ok(())
}

type Relation = (String, String, String, String, String);
fn relations(content: &Value, contracts: &Value) -> Result<Vec<Relation>, String> {
    fn visit(
        node: &Value,
        contracts: &Value,
        ids: &mut HashSet<String>,
        result: &mut Vec<Relation>,
        depth: usize,
        count: &mut usize,
    ) -> Result<(), String> {
        *count += 1;
        if depth > 64 || *count > 150_000 {
            return Err(fail("正文结构超过容量"));
        }
        let object = node.as_object().ok_or_else(|| fail("正文节点无效"))?;
        if object.contains_key("__proto__")
            || object.contains_key("constructor")
            || object.contains_key("prototype")
        {
            return Err(fail("正文属性无效"));
        }
        if node["text"].is_string() && !object.contains_key("children") {
            if depth == 0 {
                return Err(fail("根节点必须为元素"));
            }
            return Ok(());
        }
        let node_id = token(&node["collabId"])?;
        if !ids.insert(node_id.to_owned()) {
            return Err(fail("节点身份重复"));
        }
        let contract = &contracts[token(&node["tauContract"])?];
        if contract.is_null() || contract["type"] != node["type"] {
            return Err(fail("正文缺少对应契约"));
        }
        for field in contract["textFields"]
            .as_array()
            .ok_or_else(|| fail("文本声明无效"))?
        {
            if !node[token(field)?].is_string() {
                return Err(fail("源码必须为字符串"));
            }
        }
        let kind = match (contract["owner"].as_str(), contract["type"].as_str()) {
            (Some("host.database"), Some("database")) => Some("data-table"),
            (Some("host.whiteboard"), Some("whiteboard")) => Some("whiteboard-content"),
            (Some("host.project-card-list"), Some("project-card-list")) => Some("project-item"),
            _ => None,
        };
        if let Some(kind) = kind {
            let reference = &node["entityRef"];
            if reference["kind"] != kind {
                return Err(fail("实体引用类型不匹配"));
            }
            result.push((
                node_id.to_owned(),
                "entityRef".to_owned(),
                token(&reference["sourceId"])?.to_owned(),
                kind.to_owned(),
                token(&reference["entityId"])?.to_owned(),
            ));
        }
        // 时间戳的来源可以是视频笔记或音频笔记，截图只来自视频
        let optional: Option<&[&str]> =
            match (contract["owner"].as_str(), contract["type"].as_str()) {
                (Some("host.video-timestamp"), Some("video-timestamp")) => {
                    Some(&["video-note", "audio-note"])
                }
                (Some("host.video-screenshot"), Some("video-screenshot")) => Some(&["video-note"]),
                _ => None,
            };
        if let Some(kinds) = optional {
            let reference = &node["source"];
            if let Some(kind) = reference["kind"]
                .as_str()
                .filter(|kind| kinds.contains(kind))
            {
                if let (Ok(source), Ok(entity)) =
                    (token(&reference["sourceId"]), token(&reference["entityId"]))
                {
                    result.push((
                        node_id.to_owned(),
                        "videoSource".to_owned(),
                        source.to_owned(),
                        kind.to_owned(),
                        entity.to_owned(),
                    ));
                }
            }
        }
        for child in node["children"]
            .as_array()
            .ok_or_else(|| fail("节点缺少子树"))?
        {
            visit(child, contracts, ids, result, depth + 1, count)?;
        }
        Ok(())
    }
    let mut result = Vec::new();
    let mut ids = HashSet::new();
    let mut count = 0;
    for node in content.as_array().ok_or_else(|| fail("正文必须为数组"))? {
        visit(node, contracts, &mut ids, &mut result, 0, &mut count)?;
    }
    Ok(result)
}

fn table_contents(tx: &Transaction, id: i64, delta: i64, now: i64) -> Result<(), String> {
    let (columns, rows): (String, String) = tx
        .query_row(
            "SELECT columns,rows FROM data_tables WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| fail(&e.to_string()))?;
    let columns: Value = serde_json::from_str(&columns).map_err(|_| fail("数据表字段无效"))?;
    let rows: Value = serde_json::from_str(&rows).map_err(|_| fail("数据表行无效"))?;
    let mut counts = BTreeMap::<i64, i64>::new();
    for row in rows.as_array().ok_or_else(|| fail("数据表行无效"))? {
        if let Some(id) = row["detailContentId"].as_i64().filter(|id| *id > 0) {
            *counts.entry(id).or_default() += delta;
        }
        for column in columns.as_array().ok_or_else(|| fail("数据表字段无效"))? {
            if column["type"] != "rich-text" {
                continue;
            }
            if let Some(values) = row[column["id"]
                .as_str()
                .ok_or_else(|| fail("数据表字段身份无效"))?]
            .as_array()
            {
                for value in values {
                    if let Some(id) = value["contentId"].as_i64().filter(|id| *id > 0) {
                        *counts.entry(id).or_default() += delta;
                    }
                }
            }
        }
    }
    for (id, delta) in counts {
        let changed = tx
            .execute(
                "UPDATE contents SET ref_count=ref_count+?1 WHERE id=?2 AND ref_count+?1>=0",
                params![delta, id],
            )
            .map_err(|e| fail(&e.to_string()))?;
        if changed != 1 {
            return Err(fail("数据表引用的正文已缺失或计数无效"));
        }
        tx.execute("INSERT OR IGNORE INTO content_pending_releases SELECT id,?1 FROM content_snapshots WHERE id=?2 AND ref_count<=0", params![now, id]).map_err(|e| fail(&e.to_string()))?;
        tx.execute("DELETE FROM content_pending_releases WHERE content_id=?1 AND EXISTS(SELECT 1 FROM content_snapshots WHERE id=?1 AND ref_count>0)", [id]).map_err(|e| fail(&e.to_string()))?;
    }
    Ok(())
}

pub(super) fn ensure_source(tx: &rusqlite::Connection, now: i64) -> Result<Option<String>, String> {
    let mut source: Option<String> = tx
        .query_row(
            "SELECT source_id FROM library_identity WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| fail(&e.to_string()))?;
    if source.is_none() {
        let id = uuid::Uuid::new_v4().to_string();
        tx.execute("INSERT INTO library_identity(id,source_id,baseline_id,create_time) VALUES (1,?1,?2,?3)", params![id, uuid::Uuid::new_v4().to_string(), now]).map_err(|e| fail(&e.to_string()))?;
        let targets: BTreeMap<String, String> = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/content-entity-tables.json"
        ))
        .map_err(|error| fail(&error.to_string()))?;
        for (kind, table) in targets {
            let mut rows = tx
                .prepare(&format!("SELECT id,create_time FROM {table}"))
                .map_err(|e| fail(&e.to_string()))?;
            let identities = rows
                .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
                .map_err(|e| fail(&e.to_string()))?;
            for identity in identities {
                let (local_id, created_at) = identity.map_err(|e| fail(&e.to_string()))?;
                tx.execute("INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at) VALUES (?1,?2,?3,?4)", params![kind, uuid::Uuid::new_v4().to_string(), local_id, created_at]).map_err(|e| fail(&e.to_string()))?;
            }
        }
        source = Some(id);
    }
    Ok(source)
}

/// 契约、正文关系和引用差集由调用方的同一主库事务提交。
pub(super) fn write(
    tx: &Transaction,
    content_id: i64,
    content: &Value,
    supplied: Option<&Value>,
    expected: Option<&str>,
    expected_document: Option<&str>,
    expected_source: Option<&str>,
    now: i64,
    canonical_state: Option<&super::content_state::PreparedContentState>,
) -> Result<(), String> {
    let storage: Option<i64> = tx
        .query_row(
            "SELECT format_version FROM content_documents WHERE content_id=?1",
            [content_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| fail(&e.to_string()))?;
    if storage.is_some_and(|version| version != 4 && version != 5) {
        return Err(fail("正文数据格式不兼容"));
    }
    let previous: Option<(String, String, String)> = tx
        .query_row(
            "SELECT document_id,contract_ids,revision FROM content_documents WHERE content_id=?1",
            [content_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| fail(&e.to_string()))?;
    let previous = previous
        .map(|(id, ids, revision)| {
            let dictionary = super::contract_storage::read(tx, &ids)?;
            Ok::<_, String>((id, serialized(&dictionary)?, revision))
        })
        .transpose()?;
    let intent = super::content_intents::capture(tx, content_id, canonical_state.is_some())?;
    if previous.is_none() && supplied.is_none() {
        return Ok(());
    }
    if let Some((id, _, revision)) = &previous {
        let source: Option<String> = tx
            .query_row(
                "SELECT source_id FROM library_identity WHERE id=1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| fail(&e.to_string()))?;
        if expected_source != source.as_deref() || source.is_none() {
            return Err("CONTENT_SOURCE_CONFLICT: 资料库来源已变化".into());
        }
        if expected_document != Some(id.as_str()) {
            return Err("CONTENT_REVISION_CONFLICT: 正文身份已变化".into());
        }
        if expected != Some(revision.as_str()) {
            let current: String = tx
                .query_row(
                    "SELECT content FROM content_snapshots WHERE id=?1",
                    [content_id],
                    |row| row.get(0),
                )
                .map_err(|e| fail(&e.to_string()))?;
            let same_content = serde_json::from_str::<Value>(&current)
                .map_err(|_| fail("原正文损坏"))?
                == *content;
            let old_contracts: Value = serde_json::from_str(&previous.as_ref().unwrap().1)
                .map_err(|_| fail("原契约损坏"))?;
            if same_content && supplied == Some(&old_contracts) {
                return Ok(());
            }
            return Err("CONTENT_REVISION_CONFLICT: 正文修订已变化，请保留输入后重新读取".into());
        }
    }
    let contracts = supplied.ok_or_else(|| fail("带契约正文不能通过旧快照入口覆盖"))?;
    dictionary(contracts)?;
    if let Some((_, old, _)) = &previous {
        let old: Value = serde_json::from_str(old).map_err(|_| fail("原契约损坏"))?;
        for (id, value) in old.as_object().ok_or_else(|| fail("原契约损坏"))? {
            if &contracts[id] != value {
                return Err(fail("普通保存不能删除或修改已有契约"));
            }
        }
    }
    if serialized(content)?.len() > 8 * 1024 * 1024 {
        return Err(fail("正文超过容量"));
    }
    data(content, 0, &mut 0)?;
    let next = relations(content, contracts)?;
    crate::library_resources::check_content_references(tx, content, contracts)?;
    let document_id = previous
        .as_ref()
        .map(|value| value.0.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut deltas = BTreeMap::<(String, String, String), i64>::new();
    let mut statement = tx.prepare("SELECT source_id,entity_kind,entity_id FROM content_entity_relations WHERE document_id=?1").map_err(|e| fail(&e.to_string()))?;
    let old = statement
        .query_map([&document_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| fail(&e.to_string()))?;
    for reference in old {
        *deltas
            .entry(reference.map_err(|e| fail(&e.to_string()))?)
            .or_default() -= 1;
    }
    for (_, _, source, kind, entity) in &next {
        *deltas
            .entry((source.clone(), kind.clone(), entity.clone()))
            .or_default() += 1;
    }
    let source = ensure_source(tx, now)?;
    let mut target_deltas: std::collections::BTreeMap<(String, i64), i64> =
        std::collections::BTreeMap::new();
    for ((origin, kind, entity), delta) in deltas {
        if delta == 0 || source.as_ref() != Some(&origin) {
            continue;
        }
        let table = match kind.as_str() {
            "data-table" => "data_tables",
            "whiteboard-content" => "white_board_contents",
            _ => continue,
        };
        let target: Option<(i64, i64)> = tx.query_row(&format!("SELECT e.local_id,coalesce(t.ref_count,0) FROM entity_identities e JOIN {table} t ON t.id=e.local_id AND t.create_time=e.created_at WHERE e.entity_kind=?1 AND e.entity_id=?2 AND e.retired_at IS NULL"), params![kind, entity], |row| Ok((row.get(0)?, row.get(1)?))).optional().map_err(|e| fail(&e.to_string()))?;
        let Some((id, _)) = target else {
            continue;
        };
        let entry = target_deltas.entry((kind, id)).or_default();
        *entry = entry
            .checked_add(delta)
            .ok_or_else(|| fail("实体引用数无效"))?;
    }
    for ((kind, id), delta) in target_deltas {
        if delta == 0 {
            continue;
        }
        let (table, pending, key) = if kind == "data-table" {
            ("data_tables", "data_table_pending_releases", "table_id")
        } else {
            (
                "white_board_contents",
                "white_board_content_pending_releases",
                "content_id",
            )
        };
        let before: i64 = tx
            .query_row(
                &format!("SELECT coalesce(ref_count,0) FROM {table} WHERE id=?1"),
                [id],
                |row| row.get(0),
            )
            .map_err(|e| fail(&e.to_string()))?;
        let after = before
            .checked_add(delta)
            .filter(|value| *value >= 0)
            .ok_or_else(|| fail("实体引用数无效"))?;
        tx.execute(
            &format!("UPDATE {table} SET ref_count=?1 WHERE id=?2"),
            params![after, id],
        )
        .map_err(|e| fail(&e.to_string()))?;
        if kind == "data-table" && (before == 0) != (after == 0) {
            table_contents(tx, id, if after == 0 { -1 } else { 1 }, now)?;
        }
        if after == 0 {
            tx.execute(
                &format!("INSERT OR IGNORE INTO {pending}({key},released_at) VALUES (?1,?2)"),
                params![id, now],
            )
            .map_err(|e| fail(&e.to_string()))?;
        } else {
            tx.execute(&format!("DELETE FROM {pending} WHERE {key}=?1"), [id])
                .map_err(|e| fail(&e.to_string()))?;
        }
    }
    let content_json = serialized(content)?;
    let contracts_json = serialized(contracts)?;
    let revision = format!(
        "{:x}",
        Sha256::digest(format!("{content_json}\n{contracts_json}").as_bytes())
    );
    tx.execute("INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES (?1,?2,4,?3,?4) ON CONFLICT(content_id) DO UPDATE SET format_version=excluded.format_version,contract_ids=excluded.contract_ids,revision=excluded.revision", params![content_id, document_id, super::contract_storage::store(tx, contracts)?, revision]).map_err(|e| fail(&e.to_string()))?;
    tx.execute(
        "DELETE FROM content_entity_relations WHERE document_id=?1",
        [&document_id],
    )
    .map_err(|e| fail(&e.to_string()))?;
    for (node, slot, source, kind, entity) in next {
        tx.execute(
            "INSERT INTO content_entity_relations VALUES (?1,?2,?3,?4,?5,?6)",
            params![document_id, node, slot, source, kind, entity],
        )
        .map_err(|e| fail(&e.to_string()))?;
    }
    super::content_intents::record(tx, content_id, intent, &revision, content, contracts, now)?;
    Ok(())
}

#[cfg(test)]
pub(super) fn open_roundtrip_database() -> rusqlite::Connection {
    let requested = std::path::PathBuf::from(
        std::env::var("TAU_CONTENT_STORAGE_ROUNDTRIP_DB")
            .expect("需要桌面测试生成的临时数据库路径"),
    );
    let path = requested.canonicalize().unwrap();
    let temporary = std::env::temp_dir().canonicalize().unwrap();
    assert!(path.starts_with(temporary), "交换只允许操作系统临时目录");
    assert_eq!(path.file_name().unwrap(), "roundtrip.db");
    assert!(path
        .parent()
        .unwrap()
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("tau-content-storage-roundtrip-"));
    let connection = rusqlite::Connection::open(path).unwrap();
    connection.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
    connection
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use serde_json::json;

    #[test]
    fn source_initialization_keeps_media_aliases_atomic_and_stable() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        db.execute_batch("INSERT INTO audio_note_sources(id,create_time,update_time,meta_info)VALUES(71,10,10,'{}');INSERT INTO pdfs(id,create_time,update_time,is_local,file_name)VALUES(81,20,20,0,'existing.pdf')").unwrap();
        {
            let tx = db.transaction().unwrap();
            ensure_source(&tx, 100).unwrap();
            tx.rollback().unwrap();
        }
        assert_eq!(
            db.query_row("SELECT count(*) FROM library_identity", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM entity_identities", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(ensure_source(&db, 100).is_ok());
        let aliases = || {
            db.prepare("SELECT e.entity_kind,e.entity_id,e.local_id,e.created_at FROM entity_identities e ORDER BY e.entity_kind,e.entity_id").unwrap().query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?))).unwrap().collect::<Result<Vec<_>,_>>().unwrap()
        };
        let original = aliases();
        let audio = db.query_row("SELECT a.meta_info FROM entity_identities e JOIN audio_note_sources a ON a.id=e.local_id AND a.create_time=e.created_at WHERE e.entity_kind='audio-note'",[],|r|r.get::<_,String>(0)).unwrap();
        assert_eq!(audio, "{}");
        let pdf = db.query_row("SELECT p.file_name FROM entity_identities e JOIN pdfs p ON p.id=e.local_id AND p.create_time=e.created_at WHERE e.entity_kind='pdf'",[],|r|r.get::<_,String>(0)).unwrap();
        assert_eq!(pdf, "existing.pdf");
        let source = ensure_source(&db, 200).unwrap();
        assert_eq!(source, ensure_source(&db, 300).unwrap());
        assert_eq!(aliases(), original);
        db.execute("DELETE FROM audio_note_sources WHERE id=71", [])
            .unwrap();
        assert!(db
            .query_row(
                "SELECT retired_at FROM entity_identities WHERE entity_kind='audio-note'",
                [],
                |r| r.get::<_, Option<i64>>(0)
            )
            .unwrap()
            .is_some());
    }

    fn fixture() -> (Connection, Value, Value) {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        db.execute(
            "INSERT INTO library_identity VALUES (1,'library','baseline',NULL,1)",
            [],
        )
        .unwrap();
        db.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (1,1,1,'[]',0,1)", []).unwrap();
        db.execute("INSERT INTO white_board_contents(id,create_time,update_time,data,ref_count) VALUES (7,1,1,'{}',0)", []).unwrap();
        db.execute("INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at) VALUES ('whiteboard-content','board',7,1)", []).unwrap();
        let contract = json!({"format":2,"domain":"editor-node","owner":"host.whiteboard","type":"whiteboard","dataVersion":1,"kind":"block","isVoid":true,"textFields":[],"structuredFields":[],"resources":[]});
        let id = format!(
            "{:x}",
            Sha256::digest(serialized(&contract).unwrap().as_bytes())
        );
        let contracts = json!({id.clone(): contract});
        let content = json!([{"type":"whiteboard","collabId":"node","tauContract":id,"entityRef":{"sourceId":"library","kind":"whiteboard-content","entityId":"board"},"children":[{"text":""}]}]);
        (db, content, contracts)
    }

    #[test]
    fn switching_aliases_updates_relations_without_releasing_the_same_target() {
        let (mut db, content, contracts) = fixture();
        db.execute_batch(
            "INSERT INTO entity_identities VALUES('whiteboard-content','other-alias',7,1,NULL)",
        )
        .unwrap();
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &content,
            0,
            1,
            "TEST",
            Some(&contracts),
            None,
            None,
            None,
        )
        .unwrap();
        tx.commit().unwrap();
        let (document, revision): (String, String) = db
            .query_row(
                "SELECT document_id,revision FROM content_documents WHERE content_id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        db.execute_batch("CREATE TEMP TRIGGER forbid_alias_reference_change BEFORE UPDATE OF ref_count ON white_board_contents BEGIN SELECT RAISE(ABORT,'alias-reference-changed');END").unwrap();
        let mut next = content.clone();
        next[0]["entityRef"]["entityId"] = json!("other-alias");
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &next,
            0,
            2,
            "TEST",
            Some(&contracts),
            Some(&revision),
            Some(&document),
            Some("library"),
        )
        .unwrap();
        tx.commit().unwrap();
        let target: (i64,String) = db.query_row("SELECT b.ref_count,r.entity_id FROM white_board_contents b JOIN content_entity_relations r ON r.entity_kind='whiteboard-content' WHERE b.id=7",[],|row|Ok((row.get(0)?,row.get(1)?))).unwrap();
        assert_eq!(target, (1, "other-alias".into()));
    }

    #[test]
    fn block_storage_reads_and_full_mobile_write_preserve_current_content() {
        let (mut db, content, contracts) = fixture();
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &content,
            0,
            1,
            "TEST",
            Some(&contracts),
            None,
            None,
            None,
        )
        .unwrap();
        tx.commit().unwrap();
        let (document, revision): (String, String) = db
            .query_row(
                "SELECT document_id,revision FROM content_documents WHERE content_id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        db.execute("INSERT INTO content_document_blocks(content_id,block_id,position,content,count) VALUES (1,'node',0,?1,0)", [serialized(&content[0]).unwrap()]).unwrap();
        db.execute(
            "INSERT INTO content_document_node_blocks VALUES (1,'node','node')",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO content_document_block_counts VALUES (1,'rules')",
            [],
        )
        .unwrap();
        db.execute("UPDATE contents SET content=NULL WHERE id=1", [])
            .unwrap();
        db.execute(
            "UPDATE content_documents SET format_version=5 WHERE content_id=1",
            [],
        )
        .unwrap();
        let current = super::super::query::query_content_detail(&db, 1).unwrap();
        assert_eq!(current.content, content);
        let mut edited = content.clone();
        edited[0]["custom"] = json!("移动端改写");
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &edited,
            0,
            2,
            "TEST",
            Some(&contracts),
            Some(&revision),
            Some(&document),
            Some("library"),
        )
        .unwrap();
        tx.commit().unwrap();
        assert_eq!(
            super::super::query::query_content_detail(&db, 1)
                .unwrap()
                .content,
            edited
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM content_document_blocks", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM content_document_node_blocks",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=7",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn body_contracts_and_relations_commit_together() {
        let (mut db, content, contracts) = fixture();
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &content,
            0,
            1,
            "TEST",
            Some(&contracts),
            None,
            None,
            None,
        )
        .unwrap();
        tx.commit().unwrap();
        let (document, revision): (String, String) = db
            .query_row(
                "SELECT document_id,revision FROM content_documents WHERE content_id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=7",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &json!([]),
            0,
            2,
            "TEST",
            Some(&contracts),
            Some(&revision),
            Some(&document),
            Some("library"),
        )
        .unwrap();
        tx.commit().unwrap();
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=7",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM white_board_content_pending_releases WHERE content_id=7",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn native_creation_preserves_supplied_versions_and_rejects_missing_contracts_atomically() {
        let (mut db, content, contracts) = fixture();
        let tx = db.transaction().unwrap();
        let copy =
            super::super::common::insert_content_record(&tx, &content, Some(&contracts), 0, 10)
                .unwrap();
        let stored: String = tx
            .query_row("SELECT content FROM contents WHERE id=?1", [copy], |row| {
                row.get(0)
            })
            .unwrap();
        let stored: Value = serde_json::from_str(&stored).unwrap();
        assert_eq!(stored[0]["tauContract"], content[0]["tauContract"]);
        assert_ne!(stored[0]["collabId"], content[0]["collabId"]);
        assert_eq!(tx.query_row("SELECT count(*) FROM content_entity_relations WHERE document_id=(SELECT document_id FROM content_documents WHERE content_id=?1)",[copy],|row|row.get::<_,i64>(0)).unwrap(),1);
        tx.commit().unwrap();
        let before: i64 = db
            .query_row("SELECT count(*) FROM contents", [], |row| row.get(0))
            .unwrap();
        let tx = db.transaction().unwrap();
        assert!(super::super::common::insert_content_record(
            &tx,
            &json!([{"type":"paragraph","children":[{"text":"未声明"}]}]),
            None,
            0,
            11
        )
        .is_err());
        assert!(super::super::common::insert_content_record(
            &tx,
            &json!([{"type":"unknown","children":[]}]),
            None,
            0,
            11
        )
        .is_err());
        assert!(super::super::common::insert_content_record(
            &tx,
            &json!([{"type":"paragraph","children":[{"text":"未声明"}]}]),
            Some(&json!({})),
            0,
            11
        )
        .is_err());
        drop(tx);
        assert_eq!(
            db.query_row("SELECT count(*) FROM contents", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            before
        );
    }

    #[test]
    fn stale_or_unversioned_writes_cannot_overwrite_a_contract_document() {
        let (mut db, content, contracts) = fixture();
        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            1,
            &content,
            0,
            1,
            "TEST",
            Some(&contracts),
            None,
            None,
            None,
        )
        .unwrap();
        tx.commit().unwrap();
        let before: String = db
            .query_row("SELECT content FROM contents WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        {
            let tx = db.transaction().unwrap();
            assert!(super::super::write_content_snapshot(
                &tx,
                1,
                &json!([]),
                0,
                2,
                "TEST",
                None,
                None,
                None,
                None
            )
            .unwrap_err()
            .contains("CONFLICT"));
        }
        assert_eq!(
            db.query_row("SELECT content FROM contents WHERE id=1", [], |row| row
                .get::<_, String>(
                0
            ))
            .unwrap(),
            before
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=7",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn malformed_contract_does_not_create_metadata_or_relations() {
        let (mut db, content, mut contracts) = fixture();
        contracts
            .as_object_mut()
            .unwrap()
            .values_mut()
            .next()
            .unwrap()["dataVersion"] = json!(2);
        let tx = db.transaction().unwrap();
        assert!(super::super::write_content_snapshot(
            &tx,
            1,
            &content,
            0,
            1,
            "TEST",
            Some(&contracts),
            None,
            None,
            None
        )
        .unwrap_err()
        .contains("摘要"));
        drop(tx);
        assert_eq!(
            db.query_row("SELECT count(*) FROM content_documents", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=7",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }

    #[test]
    #[ignore = "由桌面交换测试提供隔离的布局5数据库文件"]
    fn desktop_block_storage_roundtrip() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/fixtures/content-storage-roundtrip-v1.json"
        ))
        .unwrap();
        assert_eq!(fixture["fixtureVersion"], 1);
        let mut db = super::open_roundtrip_database();
        let content_id = fixture["contentId"].as_i64().unwrap();
        let source = fixture["sourceId"].as_str().unwrap();
        let document = fixture["documentId"].as_str().unwrap();
        let (stored_document, layout, contracts, revision): (String, i64, String, String) = db
            .query_row(
                "SELECT document_id,format_version,contract_ids,revision FROM content_documents WHERE content_id=?1",
                [content_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(stored_document, document);
        assert_eq!(layout, 5);
        assert_eq!(
            super::super::contract_storage::read(&db, &contracts).unwrap(),
            fixture["contracts"]
        );
        let initial = super::super::query::query_content_detail(&db, content_id).unwrap();
        assert_eq!(initial.content, fixture["desktopInitial"]);
        assert_eq!(
            initial.count,
            fixture["counts"]["initial"].as_i64().unwrap()
        );
        assert!(db
            .query_row(
                "SELECT content IS NULL FROM contents WHERE id=?1",
                [content_id],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
        assert_eq!(
            db.query_row(
                "SELECT source_id FROM library_identity WHERE id=1",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            source
        );

        let tx = db.transaction().unwrap();
        super::super::write_content_snapshot(
            &tx,
            content_id,
            &fixture["mobileExpected"],
            fixture["counts"]["mobile"].as_i64().unwrap(),
            fixture["mobileWrittenAt"].as_i64().unwrap(),
            "ROUNDTRIP",
            Some(&fixture["contracts"]),
            Some(&revision),
            Some(document),
            Some(source),
        )
        .unwrap();
        tx.commit().unwrap();

        let mobile = super::super::query::query_content_detail(&db, content_id).unwrap();
        assert_eq!(mobile.content, fixture["mobileExpected"]);
        assert_eq!(mobile.count, fixture["counts"]["mobile"].as_i64().unwrap());
        assert_eq!(
            db.query_row(
                "SELECT format_version FROM content_documents WHERE content_id=?1",
                [content_id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            4
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM contents WHERE id=?1",
                [content_id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            fixture["expectedOwnerReferences"].as_i64().unwrap()
        );
        for table in [
            "content_document_blocks",
            "content_document_node_blocks",
            "content_document_block_counts",
        ] {
            assert_eq!(
                db.query_row(
                    &format!("SELECT count(*) FROM {table} WHERE content_id=?1"),
                    [content_id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
        }
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=21",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=22",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(db.query_row("SELECT count(*) FROM content_entity_relations WHERE document_id=?1 AND node_id='roundtrip-board' AND source_id=?2 AND entity_kind='whiteboard-content' AND entity_id='roundtrip-board-22'", params![document, source], |row| row.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM white_board_content_pending_releases WHERE content_id=21",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        let committed_revision: String = db
            .query_row(
                "SELECT revision FROM content_documents WHERE content_id=?1",
                [content_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_ne!(committed_revision, revision);
        {
            let tx = db.transaction().unwrap();
            let error = super::super::write_content_snapshot(
                &tx,
                content_id,
                &fixture["desktopInitial"],
                fixture["counts"]["initial"].as_i64().unwrap(),
                fixture["mobileWrittenAt"].as_i64().unwrap() + 1,
                "ROUNDTRIP",
                Some(&fixture["contracts"]),
                Some(&revision),
                Some(document),
                Some(source),
            )
            .unwrap_err();
            assert!(error.contains("CONTENT_REVISION_CONFLICT"));
        }
        assert_eq!(
            super::super::query::query_content_detail(&db, content_id)
                .unwrap()
                .content,
            fixture["mobileExpected"]
        );
        assert_eq!(
            db.query_row(
                "SELECT revision FROM content_documents WHERE content_id=?1",
                [content_id],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            committed_revision
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=21",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT ref_count FROM white_board_contents WHERE id=22",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            db.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        db.close().unwrap();
        println!("TAU_CONTENT_STORAGE_ROUNDTRIP_RUST_OK");
    }
}
