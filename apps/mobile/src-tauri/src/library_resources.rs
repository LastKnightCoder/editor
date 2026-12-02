use crate::chunked_sync::{hash, Manifest};
use crate::replica_resource_files as files;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, WebviewWindow};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceScope {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub expected_source_id: Option<String>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResourceAction {
    Prepare,
    Resolve,
    ReadChunk,
    InstallChunk,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRequest {
    pub scope: ResourceScope,
    pub action: ResourceAction,
    pub reference: String,
    pub chunk: Option<usize>,
    pub bytes: Option<String>,
}

fn generation(db: &Connection, scope: &ResourceScope) -> Result<(), String> {
    if scope.expected_database_name.is_empty()
        || scope.expected_database_name.len() > 256
        || scope.expected_generation.is_empty()
        || scope.expected_generation.len() > 256
    {
        return Err("RESOURCE_INVALID: 资源资料库上下文无效".into());
    }
    if crate::database::history_generation(db)? != scope.expected_generation {
        return Err("DATABASE_REPLACED: 资源准备上下文已失效".into());
    }
    Ok(())
}
pub(crate) fn scope(db: &Connection, scope: &ResourceScope) -> Result<String, String> {
    generation(db, scope)?;
    let source: String = db
        .query_row(
            "SELECT source_id FROM library_identity WHERE id=1",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "CONTENT_SOURCE_CONFLICT: 资源资料库身份缺失")?;
    if scope
        .expected_source_id
        .as_ref()
        .is_some_and(|expected| expected != &source)
    {
        return Err("CONTENT_SOURCE_CONFLICT: 资源资料库来源已变化".into());
    }
    Ok(source)
}

pub(crate) fn check_write_scope(
    db: &Connection,
    name: &str,
    request: Option<&ResourceScope>,
) -> Result<(), String> {
    if let Some(request) = request {
        if request.expected_database_name != name {
            return Err("DATABASE_REPLACED: 资源输入资料库已切换".into());
        }
        generation(db, request)?;
        if request.expected_source_id.is_some() {
            scope(db, request)?;
        }
    }
    Ok(())
}

pub(crate) fn directory(app_root: &Path, source: &str) -> PathBuf {
    app_root
        .join("replica-resources")
        .join(hash(source.as_bytes()))
}

pub(crate) fn read_manifest(db: &Connection, reference: &str) -> Result<Option<Manifest>, String> {
    let id = files::id(reference)?;
    let raw: Option<String> = db
        .query_row(
            "SELECT manifest FROM resource_blobs WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|raw| files::manifest(&raw, id)).transpose()
}

pub(crate) fn check_content_references(
    db: &Connection,
    content: &Value,
    contracts: &Value,
) -> Result<(), String> {
    fn reference(db: &Connection, value: &Value) -> Result<(), String> {
        if let Some(value) = value.as_str().filter(|v| v.starts_with("tau-resource:")) {
            if read_manifest(db, value)?.is_none() {
                return Err("RESOURCE_PENDING: 正文资源缺少原始清单".into());
            }
        }
        Ok(())
    }
    fn resource(
        db: &Connection,
        node: &Value,
        parts: &[&str],
        preview: Option<&str>,
    ) -> Result<(), String> {
        let Some((part, rest)) = parts.split_first() else {
            return Ok(());
        };
        if rest.is_empty() {
            reference(db, &node[*part])?;
            if let Some(preview) = preview {
                reference(db, &node[preview])?;
            }
            return Ok(());
        }
        if let Some(key) = part.strip_suffix("[]") {
            if let Some(values) = node[key].as_array() {
                for value in values {
                    resource(db, value, rest, preview)?;
                }
            }
        } else {
            resource(db, &node[*part], rest, preview)?;
        }
        Ok(())
    }
    fn visit(
        db: &Connection,
        nodes: &Value,
        contracts: &Value,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("CONTENT_CONTRACT_INVALID: 正文资源层级过深".into());
        }
        let Some(nodes) = nodes.as_array() else {
            return Ok(());
        };
        for node in nodes {
            if !node["children"].is_array() {
                continue;
            }
            let contract = &contracts[node["tauContract"]
                .as_str()
                .ok_or("CONTENT_CONTRACT_INVALID: 资源节点缺少契约")?];
            if let Some(specs) = contract["resources"].as_array() {
                for spec in specs {
                    let path = spec["path"]
                        .as_str()
                        .ok_or("CONTENT_CONTRACT_INVALID: 资源声明无路径")?;
                    resource(
                        db,
                        node,
                        &path.split('.').collect::<Vec<_>>(),
                        spec["preview"].as_str(),
                    )?;
                }
            }
            visit(db, &node["children"], contracts, depth + 1)?;
        }
        Ok(())
    }
    visit(db, content, contracts, 0)
}

pub(crate) fn remember(
    db: &mut Connection,
    scope_value: &ResourceScope,
    source: &str,
    manifest: &Manifest,
    path: &Path,
    importing: bool,
) -> Result<(), String> {
    let tx =
        crate::database::capture::transaction_with_behavior(db, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
    if scope(&tx, scope_value)? != source {
        return Err("CONTENT_SOURCE_CONFLICT: 资源所属库已变化".into());
    }
    if importing
        && !crate::database::capture::replica_writes_allowed(
            &tx,
            &["resource_blobs", "resource_local_files"],
        )?
    {
        return Err("RESOURCE_MIGRATION_REQUIRED: 资源捕获尚未接管旧复制日志".into());
    }
    let raw = serde_json::to_value(manifest)
        .map_err(|e| e.to_string())?
        .to_string();
    if importing {
        tx.execute(
            "INSERT OR IGNORE INTO resource_blobs(id,manifest)VALUES(?1,?2)",
            params![manifest.root_hash, raw],
        )
        .map_err(|e| e.to_string())?;
    }
    let known: Option<String> = tx
        .query_row(
            "SELECT manifest FROM resource_blobs WHERE id=?1",
            [&manifest.root_hash],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if known.as_deref() != Some(raw.as_str()) {
        return Err("RESOURCE_CONFLICT: 同一资源清单矛盾或已移除".into());
    }
    tx.execute("INSERT INTO resource_local_files(blob_id,file_path)VALUES(?1,?2) ON CONFLICT(blob_id)DO UPDATE SET file_path=excluded.file_path WHERE file_path<>excluded.file_path",params![manifest.root_hash,path.to_string_lossy()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub(crate) fn guard_plugin<T>(
    token: Option<&str>,
    database: &str,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    match token {
        Some(token) => crate::plugin_transport::with_database(token, database, operation),
        None => operation(),
    }
}

fn active_source(
    app: &AppHandle,
    request: &ResourceScope,
    token: Option<&str>,
) -> Result<String, String> {
    guard_plugin(token, &request.expected_database_name, || {
        let db = crate::database::open_active_database(app)?;
        if db.database_name() != request.expected_database_name {
            return Err("DATABASE_REPLACED: 资源资料库已切换".into());
        }
        scope(&db, request)
    })
}

fn with_active<T>(
    app: &AppHandle,
    request: &ResourceScope,
    source: &str,
    token: Option<&str>,
    operation: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    guard_plugin(token, &request.expected_database_name, || {
        let mut db = crate::database::open_active_database(app)?;
        if db.database_name() != request.expected_database_name {
            return Err("DATABASE_REPLACED: 资源资料库已切换".into());
        }
        if scope(&db, request)? != source {
            return Err("CONTENT_SOURCE_CONFLICT: 资源所属库已变化".into());
        }
        operation(&mut db)
    })
}

pub(crate) fn managed_source(root: &Path, reference: &str) -> Result<PathBuf, String> {
    let source = crate::collaboration_assets::local_path_in(root, reference)?;
    let resources = root
        .join("resources")
        .canonicalize()
        .map_err(|_| "RESOURCE_INVALID: 托管资源目录不存在")?;
    if !source.starts_with(&resources) || source == resources {
        return Err("RESOURCE_INVALID: 来源尚未导入托管资源".into());
    }
    Ok(source)
}

fn run(app: &AppHandle, request: &ResourceRequest, token: Option<&str>) -> Result<Value, String> {
    if matches!(request.action, ResourceAction::Prepare)
        && request.scope.expected_source_id.is_none()
    {
        guard_plugin(token, &request.scope.expected_database_name, || {
            let mut db = crate::database::open_active_database(app)?;
            check_write_scope(&db, db.database_name(), Some(&request.scope))?;
            if !db
                .query_row("SELECT EXISTS(SELECT 1 FROM library_identity)", [], |row| {
                    row.get::<_, bool>(0)
                })
                .map_err(|e| e.to_string())?
            {
                crate::database::ensure_resource_source(&mut db)?;
            }
            Ok(())
        })?;
    }
    let source = active_source(app, &request.scope, token)?;
    let app_root = crate::setting::resolve_app_dir(app)?;
    let root = directory(&app_root, &source);
    let check = || {
        if active_source(app, &request.scope, token)? != source {
            return Err("CONTENT_SOURCE_CONFLICT: 资源资料库来源已变化".into());
        }
        Ok(())
    };
    if matches!(request.action, ResourceAction::Prepare) {
        if request.reference.starts_with("tau-resource:") {
            if with_active(app, &request.scope, &source, token, |db| {
                read_manifest(db, &request.reference)
            })?
            .is_none()
            {
                return Err("RESOURCE_PENDING: 资源清单尚未接收".into());
            }
            return Ok(json!(request.reference));
        }
        let path = managed_source(&app_root, &request.reference)?;
        let manifest = files::import(&root, &path, &check)?;
        check()?;
        with_active(app, &request.scope, &source, token, |db| {
            remember(
                db,
                &request.scope,
                &source,
                &manifest,
                &files::file_path(&root, &manifest),
                true,
            )
        })?;
        return Ok(json!(format!("tau-resource:{}", manifest.root_hash)));
    }
    let manifest = with_active(app, &request.scope, &source, token, |db| {
        read_manifest(db, &request.reference)
    })?;
    let Some(manifest) = manifest else {
        return Ok(Value::Null);
    };
    match request.action {
        ResourceAction::Resolve => {
            if !files::assemble(&root, &manifest, &check)? {
                check()?;
                with_active(app, &request.scope, &source, token, |db| {
                    db.execute(
                        "DELETE FROM resource_local_files WHERE blob_id=?1",
                        [&manifest.root_hash],
                    )
                    .map_err(|e| e.to_string())?;
                    Ok(())
                })?;
                return Ok(Value::Null);
            }
            let path = files::file_path(&root, &manifest);
            check()?;
            with_active(app, &request.scope, &source, token, |db| {
                remember(db, &request.scope, &source, &manifest, &path, false)
            })?;
            Ok(json!(path.to_string_lossy()))
        }
        ResourceAction::ReadChunk | ResourceAction::InstallChunk => {
            let chunk = manifest
                .chunks
                .get(request.chunk.ok_or("RESOURCE_INVALID: 缺少分片位置")?)
                .ok_or("RESOURCE_INVALID: 分片位置无效")?;
            match request.action {
                ResourceAction::ReadChunk => Ok(files::recover_chunk(
                    &root,
                    &manifest,
                    request.chunk.ok_or("RESOURCE_INVALID: 缺少分片位置")?,
                    &check,
                )?
                .map(|bytes| json!(STANDARD.encode(bytes)))
                .unwrap_or(Value::Null)),
                _ => {
                    let raw = request
                        .bytes
                        .as_ref()
                        .ok_or("RESOURCE_INVALID: 缺少分片原件")?;
                    if raw.len() > (crate::chunked_sync::protocol().chunk_bytes / 3 + 1) * 4 {
                        return Err("RESOURCE_INVALID: 分片超过预算".into());
                    }
                    let bytes = STANDARD
                        .decode(raw)
                        .map_err(|_| "RESOURCE_INVALID: 分片编码无效")?;
                    files::install_chunk(&root, chunk, &bytes, &check)?;
                    Ok(json!(true))
                }
            }
        }
        ResourceAction::Prepare => unreachable!(),
    }
}

#[tauri::command]
pub async fn library_resource(app: AppHandle, payload: ResourceRequest) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run(&app, &payload, None))
        .await
        .map_err(|_| "RESOURCE_FAILED: 原生资源任务中断，原件保留".to_string())?
}

#[tauri::command]
pub async fn plugin_library_resource(
    app: AppHandle,
    window: WebviewWindow,
    token: String,
    database: String,
    plugin_id: String,
    reference: String,
) -> Result<String, String> {
    crate::plugin_transport::window_allowed(&window)?;
    crate::provider_settings::validate_plugin_id(&plugin_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let scope = guard_plugin(Some(&token), &database, || {
            let db = crate::database::open_active_database(&app)?;
            if db.database_name() != database {
                return Err("插件工作区已失效".into());
            }
            Ok(ResourceScope {
                expected_database_name: database.clone(),
                expected_generation: crate::database::history_generation(&db)?,
                expected_source_id: None,
            })
        })?;
        let value = run(
            &app,
            &ResourceRequest {
                scope,
                action: ResourceAction::Prepare,
                reference,
                chunk: None,
                bytes: None,
            },
            Some(&token),
        )?;
        value
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "RESOURCE_INVALID: 插件资源准备未返回规范引用".into())
    })
    .await
    .map_err(|_| "RESOURCE_FAILED: 插件资源任务中断，原件保留".to_string())?
}
