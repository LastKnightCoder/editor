// 移动端协作运行时：设备身份管理 + 协作服务器 REST 网关。
//
// 网络出口收口在 Rust 侧的原因：移动端所有网络访问均已统一在 Rust（reqwest + rustls），
// 且 WebView 的 fetch 受同源策略约束会被协作服务器拒绝；WebSocket 无同源限制，
// 实时通道（/ws、/events）仍由 WebView 直连。
//
// 身份按服务器地址隔离，明文存于应用数据目录 `.editor/collaboration/identity.json`
// （与项目既有 setting.json 的存储策略一致）。

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::setting::resolve_app_dir;

const IDENTITY_FILE: &str = "collaboration/identity.json";
const DEFAULT_NICKNAME: &str = "Tau 用户";
const NICKNAME_MAX_CHARS: usize = 40;
const REQUEST_TIMEOUT_SECS: u64 = 20;
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub id: String,
    pub secret: String,
    pub nickname: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetIdentityPayload {
    pub server_url: String,
    pub nickname: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNicknamePayload {
    pub server_url: String,
    pub nickname: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabRequestPayload {
    pub server_url: String,
    pub path: String,
    pub method: Option<String>,
    pub body: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct IdentityFile {
    identities: HashMap<String, DeviceIdentity>,
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
            .build()
            .expect("failed to build collaboration http client")
    })
}

/// 与 packages/collaboration/src/protocol.ts 的 normalizeServerUrl 对齐：
/// 强制 HTTPS（回环地址可用 HTTP），拒绝凭据、路径、查询与锚点。
pub(crate) fn normalize_server_url(value: &str) -> Result<String, String> {
    let parsed = url::Url::parse(value.trim())
        .map_err(|_| "COLLAB_INVALID_URL: 协作服务器地址无效".to_string())?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("COLLAB_INVALID_URL: 协作服务器地址不能包含凭据、查询参数或锚点".to_string());
    }
    let host = parsed.host_str().unwrap_or_default();
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1");
    match parsed.scheme() {
        "https" => {}
        "http" if loopback => {}
        _ => {
            return Err(
                "COLLAB_INVALID_URL: 协作服务器必须使用 HTTPS，本机调试可使用 HTTP".to_string(),
            )
        }
    }
    if !matches!(parsed.path(), "" | "/") {
        return Err("COLLAB_INVALID_URL: 协作服务器地址不能包含路径".to_string());
    }
    Ok(parsed.origin().ascii_serialization())
}

fn validate_nickname(value: &str) -> Result<String, String> {
    let nickname = value.trim();
    let chars = nickname.chars().count();
    if chars == 0 || chars > NICKNAME_MAX_CHARS {
        return Err(format!(
            "COLLAB_INVALID_NICKNAME: 昵称需为 1-{NICKNAME_MAX_CHARS} 个字符"
        ));
    }
    Ok(nickname.to_string())
}

fn identity_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(resolve_app_dir(app)?.join(IDENTITY_FILE))
}

fn read_identities(app: &AppHandle) -> Result<HashMap<String, DeviceIdentity>, String> {
    let path = identity_path(app)?;
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("COLLAB_IDENTITY_READ_FAILED: 读取协作身份失败：{e}"))?;
    // 文件损坏时视为无身份，走重新注册，避免阻塞协作功能可用性
    Ok(serde_json::from_str::<IdentityFile>(&raw)
        .map(|file| file.identities)
        .unwrap_or_default())
}

/// 进程内身份缓存（按服务器 URL）。Tauri 异步命令并发执行，「读盘→无→注册→写盘」
/// 若无串行化，首次注册窗口内并发请求会向服务器注册两个设备（其一即作废）。
/// 全局单锁足够：注册每服务器只发生一次（之后缓存命中），低频且无重入，
/// 不值得按 URL 分锁；缓存命中也免去了每次请求读盘。
fn identity_cache() -> &'static tokio::sync::Mutex<HashMap<String, DeviceIdentity>> {
    static CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, DeviceIdentity>>> = OnceLock::new();
    CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

fn write_identities(
    app: &AppHandle,
    identities: &HashMap<String, DeviceIdentity>,
) -> Result<(), String> {
    let path = identity_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("COLLAB_IDENTITY_WRITE_FAILED: 创建协作目录失败：{e}"))?;
    }
    let payload = serde_json::to_string_pretty(&json!({ "identities": identities }))
        .map_err(|e| format!("COLLAB_IDENTITY_WRITE_FAILED: 序列化协作身份失败：{e}"))?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, payload)
        .map_err(|e| format!("COLLAB_IDENTITY_WRITE_FAILED: 写入协作身份失败：{e}"))?;
    fs::rename(&temporary, &path)
        .map_err(|e| format!("COLLAB_IDENTITY_WRITE_FAILED: 保存协作身份失败：{e}"))?;
    Ok(())
}

async fn send_json(
    server_url: &str,
    path: &str,
    method: &str,
    body: Option<&Value>,
    bearer: Option<&str>,
) -> Result<Value, String> {
    let url = format!("{server_url}{path}");
    let mut request = match method.to_ascii_uppercase().as_str() {
        "GET" => client().get(&url),
        "POST" => client().post(&url),
        "PATCH" => client().patch(&url),
        "DELETE" => client().delete(&url),
        other => return Err(format!("COLLAB_REQUEST_FAILED: 不支持的请求方法 {other}")),
    };
    request = request.header("x-tau-document-version", "2");
    if let Some(token) = bearer {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    if let Some(payload) = body {
        request = request.json(payload);
    }
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            "COLLAB_TIMEOUT: 协作服务器响应超时，请检查网络后重试".to_string()
        } else {
            format!("COLLAB_NETWORK: 无法连接协作服务器：{error}")
        }
    })?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("COLLAB_REQUEST_FAILED: 读取协作服务器响应失败：{e}"))?;
    let parsed: Value = if text.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&text).unwrap_or(Value::String(text))
    };
    if !status.is_success() {
        let message = parsed
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("协作请求失败（HTTP {}）", status.as_u16()));
        let code = parsed
            .get("code")
            .and_then(Value::as_str)
            .map(|value| value.to_ascii_uppercase().replace('-', "_"))
            .unwrap_or_else(|| format!("HTTP_{}", status.as_u16()));
        return Err(format!("COLLAB_{code}: {message}"));
    }
    Ok(parsed)
}

/// 取（必要时注册）指定服务器的设备身份。同一服务器的并发请求经缓存锁串行化，
/// 注册只发生一次。
pub(crate) async fn ensure_identity(
    app: &AppHandle,
    server_url: &str,
    nickname: Option<&str>,
) -> Result<DeviceIdentity, String> {
    let url = normalize_server_url(server_url)?;
    let mut cache = identity_cache().lock().await;
    if let Some(identity) = cache.get(&url) {
        return Ok(identity.clone());
    }
    let mut stored = read_identities(app)?;
    if let Some(identity) = stored.get(&url) {
        let identity = identity.clone();
        cache.insert(url, identity.clone());
        return Ok(identity);
    }
    let nickname = match nickname.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => validate_nickname(value)?,
        None => DEFAULT_NICKNAME.to_string(),
    };
    let created: DeviceIdentity = serde_json::from_value(
        send_json(
            &url,
            "/v1/devices",
            "POST",
            Some(&json!({ "nickname": nickname })),
            None,
        )
        .await?,
    )
    .map_err(|e| format!("COLLAB_IDENTITY_INVALID: 服务器返回的设备身份无效：{e}"))?;
    stored.insert(url.clone(), created.clone());
    write_identities(app, &stored)?;
    cache.insert(url, created.clone());
    Ok(created)
}

/// 获取本机在指定服务器的协作身份（不存在则自动注册并落盘）。
#[tauri::command]
pub async fn collab_get_identity(
    app: AppHandle,
    payload: GetIdentityPayload,
) -> Result<DeviceIdentity, String> {
    ensure_identity(&app, &payload.server_url, payload.nickname.as_deref()).await
}

/// 修改昵称：先同步服务器，成功后再落盘并更新缓存，避免本地与远端不一致。
#[tauri::command]
pub async fn collab_update_nickname(
    app: AppHandle,
    payload: UpdateNicknamePayload,
) -> Result<DeviceIdentity, String> {
    let url = normalize_server_url(&payload.server_url)?;
    let nickname = validate_nickname(&payload.nickname)?;
    let identity = ensure_identity(&app, &url, None).await?;
    let bearer = format!("{}:{}", identity.id, identity.secret);
    send_json(
        &url,
        "/v1/devices/me",
        "PATCH",
        Some(&json!({ "nickname": nickname })),
        Some(&bearer),
    )
    .await?;
    let mut updated = identity;
    updated.nickname = nickname;
    let mut stored = read_identities(&app)?;
    stored.insert(url.clone(), updated.clone());
    write_identities(&app, &stored)?;
    identity_cache().lock().await.insert(url, updated.clone());
    Ok(updated)
}

/// 协作服务器 REST 网关：自动附带 Bearer 身份，统一错误码前缀 COLLAB_。
#[tauri::command]
pub async fn collab_request(
    app: AppHandle,
    payload: CollabRequestPayload,
) -> Result<Value, String> {
    let server_url = normalize_server_url(&payload.server_url)?;
    if !payload.path.starts_with("/v1/") {
        return Err("COLLAB_REQUEST_FAILED: 非法接口路径".to_string());
    }
    let bearer = if payload.path == "/v1/devices" {
        None
    } else {
        let identity = ensure_identity(&app, &server_url, None).await?;
        Some(format!("{}:{}", identity.id, identity.secret))
    };
    let method = payload.method.unwrap_or_else(|| "GET".to_string());
    send_json(
        &server_url,
        &payload.path,
        &method,
        payload.body.as_ref(),
        bearer.as_deref(),
    )
    .await
}

pub(crate) fn session_store(app: &AppHandle) -> Result<rusqlite::Connection, String> {
    let directory = resolve_app_dir(app)?.join("collaboration");
    fs::create_dir_all(&directory).map_err(|e| format!("COLLAB_CACHE_FAILED: {e}"))?;
    open_session_store(&directory)
}

fn recovery_metadata(metadata: &Value) -> Option<Value> {
    if metadata["mode"] == "local"
        || metadata["serverUrl"].as_str().unwrap_or("").is_empty()
        || !matches!(metadata["role"].as_str(), Some("owner" | "editor"))
    {
        return None;
    }
    let mut value = metadata.clone();
    let object = value.as_object_mut()?;
    object.remove("resources");
    object.remove("resourcePaths");
    object.insert("members".into(), json!([]));
    Some(value)
}

fn read_recovery(conn: &rusqlite::Connection, id: &str) -> Result<Option<Value>, String> {
    use rusqlite::OptionalExtension;
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key=?1",
            [format!("session-recovery:{id}")],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|raw| {
        serde_json::from_str::<Value>(&raw).map_err(|e| format!("共享恢复记录不可读：{e}"))
    })
    .transpose()
}

fn remember_recovery(conn: &rusqlite::Connection, metadata: &Value) -> Result<(), String> {
    let Some(mut value) = recovery_metadata(metadata) else {
        return Ok(());
    };
    let id = value["id"]
        .as_str()
        .ok_or("共享恢复记录缺少身份")?
        .to_string();
    if let Some(previous) = read_recovery(conn, &id)? {
        // 已发起的关闭只能由明确回执推进，迟到的缓存写入不能撤销它。
        if previous["close"].is_object() {
            return Ok(());
        }
        preserve_source_version(&mut value, &previous);
        if value["source"].is_null() && previous["source"].is_object() {
            value["source"] = previous["source"].clone();
        }
    }
    conn.execute(
        "INSERT OR REPLACE INTO settings(key,value) VALUES (?1,?2)",
        rusqlite::params![format!("session-recovery:{id}"), value.to_string()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn preserve_source_version(metadata: &mut Value, previous: &Value) {
    // 覆盖或重新绑定后，迟到的缓存写入只能保存内容，不能恢复旧来源。
    if previous["sourceVersion"].is_string()
        && metadata["sourceVersion"] != previous["sourceVersion"]
    {
        metadata["sourceVersion"] = previous["sourceVersion"].clone();
        if let Some(source) = previous.get("source") {
            metadata["source"] = source.clone();
        } else {
            metadata.as_object_mut().unwrap().remove("source");
        }
    }
}

pub(crate) fn source_version(conn: &rusqlite::Connection, id: &str) -> Result<Value, String> {
    Ok(read_recovery(conn, id)?
        .map(|record| record["sourceVersion"].clone())
        .unwrap_or(Value::Null))
}

fn resolve_recovery_source(
    conn: &mut rusqlite::Connection,
    main: &rusqlite::Connection,
    id: &str,
) -> Result<Value, String> {
    use rusqlite::OptionalExtension;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let Some(mut record) = read_recovery(&tx, id)? else {
        return Ok(Value::Null);
    };
    let source = crate::database::resolve_collaboration_source(main, &record)?;
    if source != record["source"] || !record["sourceVersion"].is_string() {
        if source.is_null() {
            record.as_object_mut().unwrap().remove("source");
        } else {
            record["source"] = source;
        }
        record["sourceVersion"] = json!(uuid::Uuid::new_v4().to_string());
        tx.execute(
            "UPDATE settings SET value=?1 WHERE key=?2",
            rusqlite::params![record.to_string(), format!("session-recovery:{id}")],
        )
        .map_err(|e| e.to_string())?;
        let cached: Option<String> = tx
            .query_row("SELECT metadata FROM sessions WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(mut cached) = cached
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .filter(Value::is_object)
        {
            preserve_source_version(&mut cached, &record);
            tx.execute(
                "UPDATE sessions SET metadata=?1 WHERE id=?2",
                rusqlite::params![cached.to_string(), id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(record)
}

fn update_recovery(
    conn: &mut rusqlite::Connection,
    id: &str,
    action: &str,
) -> Result<Value, String> {
    use rusqlite::OptionalExtension;
    if action == "read" {
        return Ok(read_recovery(conn, id)?.unwrap_or(Value::Null));
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let Some(mut record) = read_recovery(&tx, id)? else {
        return if action == "release" {
            Ok(Value::Null)
        } else {
            Err("共享恢复记录不存在".into())
        };
    };
    match action {
        "confirm-close" => {
            if !record["close"].is_object() {
                return Err("关闭请求尚未持久保存".into());
            }
            record["close"]["confirmed"] = json!(true);
            record["status"] = json!("closed");
            record["leaving"] = json!(true);
        }
        "clear-close" => {
            if record["close"]["confirmed"] == true {
                return Err("已经结束的共享不能恢复编辑".into());
            }
            record
                .as_object_mut()
                .ok_or("共享恢复记录无效")?
                .remove("close");
            record["leaving"] = json!(false);
        }
        "release" => {
            if record["close"]["confirmed"] != true
                && !(record["status"] == "closed" && record["close"].is_null())
            {
                return Err("关闭结果尚未确认，不能清理共享记录".into());
            }
            record
                .as_object_mut()
                .ok_or("共享恢复记录无效")?
                .remove("close");
            record["status"] = json!("closed");
            record["leaving"] = json!(false);
        }
        _ => return Err("共享恢复操作无效".into()),
    }
    let cached: Option<String> = tx
        .query_row("SELECT metadata FROM sessions WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(mut cached) = cached
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .filter(Value::is_object)
    {
        for key in ["close", "status", "leaving"] {
            if let Some(value) = record.get(key) {
                cached[key] = value.clone();
            } else {
                cached.as_object_mut().unwrap().remove(key);
            }
        }
        tx.execute(
            "UPDATE sessions SET metadata=?1 WHERE id=?2",
            rusqlite::params![cached.to_string(), id],
        )
        .map_err(|e| e.to_string())?;
    }
    if action == "release" {
        tx.execute(
            "DELETE FROM settings WHERE key=?1",
            [format!("session-recovery:{id}")],
        )
        .map_err(|e| e.to_string())?;
    } else {
        tx.execute(
            "INSERT OR REPLACE INTO settings(key,value) VALUES (?1,?2)",
            rusqlite::params![format!("session-recovery:{id}"), record.to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(record)
}

#[tauri::command]
pub fn collab_recovery(
    app: AppHandle,
    window: tauri::WebviewWindow,
    document_id: String,
    action: String,
) -> Result<Value, String> {
    crate::plugin_transport::window_allowed(&window)?;
    session_id(&document_id)?;
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    if action == "resolve-source" {
        let main = crate::database::open_active_database(&app)?;
        return resolve_recovery_source(&mut session_store(&app)?, &main, &document_id);
    }
    update_recovery(&mut session_store(&app)?, &document_id, &action)
}

/// 协作缓存可重建：文件版本不是当前格式（含较新版本写入）时整体移入 discarded/ 后新建，不阻断协作。
fn open_session_store(directory: &std::path::Path) -> Result<rusqlite::Connection, String> {
    let path = directory.join("collaboration.db");
    let conn =
        rusqlite::Connection::open(&path).map_err(|e| format!("COLLAB_CACHE_FAILED: {e}"))?;
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap_or(-1);
    let existing: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(true);
    let mut settings = Vec::<(String, String)>::new();
    let mut resources = Vec::<(String, String, String, String, String, i64)>::new();
    let conn = if existing && version != 2 {
        settings = conn
            .prepare("SELECT key,value FROM settings")
            .and_then(|mut query| {
                query
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .unwrap_or_default();
        let metadata = conn
            .prepare("SELECT metadata FROM sessions")
            .and_then(|mut query| {
                query
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .unwrap_or_default();
        for value in metadata
            .into_iter()
            .filter_map(|raw| serde_json::from_str::<Value>(&raw).ok())
            .filter_map(|value| recovery_metadata(&value))
        {
            if let Some(id) = value["id"].as_str() {
                let key = format!("session-recovery:{id}");
                if !settings.iter().any(|(existing, _)| existing == &key) {
                    settings.push((key, value.to_string()));
                }
            }
        }
        resources = conn
            .prepare("SELECT id,document_id,name,mime,path,uploaded FROM resources")
            .and_then(|mut query| {
                query
                    .query_map([], |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .unwrap_or_default();
        drop(conn);
        let discarded = directory.join("discarded");
        fs::create_dir_all(&discarded).map_err(|e| format!("COLLAB_CACHE_FAILED: {e}"))?;
        let stamp = chrono::Local::now().format("%Y-%m-%d-%H-%M-%S");
        for suffix in ["", "-wal", "-shm"] {
            let source = directory.join(format!("collaboration.db{suffix}"));
            if source.exists() {
                fs::rename(
                    &source,
                    discarded.join(format!(
                        "{stamp}-version-{version}-collaboration.db{suffix}"
                    )),
                )
                .map_err(|e| format!("COLLAB_CACHE_FAILED: 备份旧协作缓存失败: {e}"))?;
            }
        }
        crate::logger::warn(format!(
            "[collaboration] 协作缓存版本 {version} 不是当前格式，已备份到 discarded/ 后重建"
        ));
        rusqlite::Connection::open(&path).map_err(|e| format!("COLLAB_CACHE_FAILED: {e}"))?
    } else {
        conn
    };
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "synchronous", "FULL")
        .map_err(|e| e.to_string())?;
    conn.execute_batch(include_str!(
        "../../../../packages/db-schema/schema/collaboration.sql"
    ))
    .map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    crate::content_history::prepare(&tx).map_err(|error| error.to_string())?;
    for (key, value) in settings {
        tx.execute(
            "INSERT OR IGNORE INTO settings(key,value) VALUES (?1,?2)",
            rusqlite::params![key, value],
        )
        .map_err(|e| e.to_string())?;
    }
    for (id, document, name, mime, path, uploaded) in resources {
        tx.execute("INSERT OR IGNORE INTO resources(id,document_id,name,mime,path,uploaded) VALUES (?1,?2,?3,?4,?5,?6)", rusqlite::params![id,document,name,mime,path,uploaded])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    conn.pragma_update(None, "user_version", 2)
        .map_err(|e| e.to_string())?;
    Ok(conn)
}
fn session_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 256 || id.chars().any(char::is_control) {
        return Err("COLLAB_CACHE_ID: 文档身份无效".into());
    }
    Ok(())
}
fn last_sequence(conn: &rusqlite::Connection, id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT coalesce(max(id),0) FROM updates WHERE document_id=?1",
        [id],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn collab_cache_read(app: AppHandle, document_id: String) -> Result<Value, String> {
    session_id(&document_id)?;
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    let directory = resolve_app_dir(&app)?.join("collaboration");
    let mut connection = session_store(&app)?;
    read_cache_or_discard(&mut connection, &directory, &document_id)
}

/// 读不出的缓存（摘要不符、元数据损坏）备份到 discarded/ 后删除并返回空，调用方按主库或服务器重建。
fn read_cache_or_discard(
    connection: &mut rusqlite::Connection,
    directory: &std::path::Path,
    document_id: &str,
) -> Result<Value, String> {
    match read_cache(connection, document_id) {
        Ok(value) => Ok(value),
        Err(reason) => {
            discard_cache(connection, directory, document_id, &reason)?;
            Ok(Value::Null)
        }
    }
}

fn read_cache(connection: &mut rusqlite::Connection, document_id: &str) -> Result<Value, String> {
    use base64::Engine;
    use rusqlite::OptionalExtension;
    let document_id = document_id.to_string();
    let conn = connection.transaction().map_err(|e| e.to_string())?;
    let row: Option<(String, Vec<u8>, Option<String>)> = conn
        .query_row(
            "SELECT metadata,state,state_hash FROM sessions WHERE id=?1",
            [&document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((metadata, state, hash)) = row else {
        return Ok(Value::Null);
    };
    if hash.as_deref() != Some(format!("{:x}", Sha256::digest(&state)).as_str()) {
        return Err("COLLAB_CACHE_CORRUPT: 本机快照校验失败，原文件已保留".into());
    }
    let mut statement = conn
        .prepare("SELECT state,hash FROM updates WHERE document_id=?1 ORDER BY id")
        .map_err(|e| e.to_string())?;
    let updates = statement
        .query_map([&document_id], |row| {
            Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut values = Vec::new();
    for update in updates {
        let (bytes, hash) = update.map_err(|e| e.to_string())?;
        if hash != format!("{:x}", Sha256::digest(&bytes)) {
            return Err("COLLAB_CACHE_CORRUPT: 本机增量校验失败，原文件已保留".into());
        }
        values.push(base64::engine::general_purpose::STANDARD.encode(bytes));
    }
    let metadata: Value = serde_json::from_str(&metadata).map_err(|e| e.to_string())?;
    let mut statement = conn.prepare("SELECT view_id,node_id,field,value,revision,sequence FROM input_drafts WHERE document_id=?1 AND baseline_id=?2 AND epoch=?3 AND applied=0").map_err(|e|e.to_string())?;
    let drafts = statement
        .query_map(
            rusqlite::params![
                document_id,
                metadata["baselineId"].as_str(),
                metadata["epoch"].as_i64()
            ],
            |row| {
                Ok(DraftConfirmation {
                    view_id: row.get(0)?,
                    node_id: row.get(1)?,
                    field: row.get(2)?,
                    value: row.get(3)?,
                    revision: row.get(4)?,
                    sequence: row.get(5)?,
                })
            },
        )
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(
        json!({"metadata":metadata,"state":base64::engine::general_purpose::STANDARD.encode(state),"updates":values,"revision":cache_revision(&conn,&document_id)?,"inputDrafts":drafts}),
    )
}

/// 把一篇缓存的原始快照、增量与未确认草稿写入 discarded/ 后删除；没有这篇缓存时不做任何事。
fn discard_cache(
    conn: &mut rusqlite::Connection,
    directory: &std::path::Path,
    document_id: &str,
    reason: &str,
) -> Result<(), String> {
    use base64::Engine;
    use rusqlite::OptionalExtension;
    let encode = |bytes: Vec<u8>| base64::engine::general_purpose::STANDARD.encode(bytes);
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let row: Option<(String, Vec<u8>)> = tx
        .query_row(
            "SELECT metadata,state FROM sessions WHERE id=?1",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((metadata, state)) = row else {
        return Ok(());
    };
    if let Ok(value) = serde_json::from_str::<Value>(&metadata) {
        if read_recovery(&tx, document_id)?.is_none() {
            remember_recovery(&tx, &value)?;
        }
    }
    let updates = tx
        .prepare("SELECT state FROM updates WHERE document_id=?1 ORDER BY id")
        .and_then(|mut statement| {
            statement
                .query_map([document_id], |row| row.get::<_, Vec<u8>>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?;
    let drafts = tx
        .prepare("SELECT node_id,field,value FROM input_drafts WHERE document_id=?1 AND applied=0")
        .and_then(|mut statement| {
            statement
                .query_map([document_id], |row| {
                    Ok(json!({"nodeId":row.get::<_, String>(0)?,"field":row.get::<_, String>(1)?,"value":row.get::<_, String>(2)?}))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?;
    let discarded = directory.join("discarded");
    let resources = tx
        .prepare("SELECT id,name,mime,path,uploaded FROM resources WHERE document_id=?1")
        .and_then(|mut query| {
            query
                .query_map([document_id], |row| {
                    Ok(json!({
                        "id": row.get::<_, String>(0)?, "name": row.get::<_, String>(1)?,
                        "mime": row.get::<_, String>(2)?, "path": row.get::<_, String>(3)?,
                        "uploaded": row.get::<_, i64>(4)?,
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?;
    fs::create_dir_all(&discarded).map_err(|e| format!("COLLAB_CACHE_FAILED: {e}"))?;
    let name = format!(
        "{}-{}.json",
        chrono::Local::now().format("%Y-%m-%d-%H-%M-%S"),
        &format!("{:x}", Sha256::digest(document_id.as_bytes()))[..16]
    );
    let backup = json!({
        "id": document_id,
        "reason": reason,
        "metadata": metadata,
        "state": encode(state),
        "updates": updates.into_iter().map(encode).collect::<Vec<_>>(),
        "inputDrafts": drafts,
        "resources": resources,
    });
    fs::write(discarded.join(name), backup.to_string())
        .map_err(|e| format!("COLLAB_CACHE_FAILED: 备份协作缓存失败: {e}"))?;
    // 资源队列与本机附件不可由远端正文重建，保留到明确退出共享时再释放。
    for table in ["updates", "input_drafts", "document_drafts"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE document_id=?1"),
            [document_id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "DELETE FROM entity_holds WHERE holder=?1",
        [format!("document:{document_id}")],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM sessions WHERE id=?1", [document_id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    crate::logger::warn(format!("[collaboration] 协作缓存已备份后丢弃: {reason}"));
    Ok(())
}

/// 前端发现缓存与主库或服务器对不上时调用：备份后丢弃，随后按权威数据重建。
#[tauri::command]
pub fn collab_cache_discard(
    app: AppHandle,
    document_id: String,
    reason: String,
) -> Result<(), String> {
    session_id(&document_id)?;
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    let directory = resolve_app_dir(&app)?.join("collaboration");
    let mut conn = session_store(&app)?;
    discard_cache(
        &mut conn,
        &directory,
        &document_id,
        &reason.chars().take(200).collect::<String>(),
    )
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftConfirmation {
    view_id: String,
    node_id: String,
    field: String,
    value: String,
    revision: String,
    sequence: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCacheWrite {
    #[serde(default)]
    confirmed_drafts: Vec<DraftConfirmation>,
    #[serde(default)]
    resources: Vec<String>,
    #[serde(default)]
    references: Vec<Value>,
    document_id: String,
    metadata: Value,
    state: String,
    expected_revision: Option<String>,
    history: Option<crate::content_history::ContentHistoryWrite>,
}
fn cache_bytes(input: &SessionCacheWrite) -> Result<Vec<u8>, String> {
    use base64::Engine;
    session_id(&input.document_id)?;
    if input.metadata["id"] != input.document_id
        || !input.metadata.is_object()
        || input.state.len() > 12 * 1024 * 1024
        || input.metadata.to_string().len() > 1024 * 1024
    {
        return Err("COLLAB_CACHE_INVALID: 本机文档记录无效".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&input.state)
        .map_err(|_| "COLLAB_CACHE_INVALID: 增量编码无效".to_string())?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("COLLAB_CACHE_CAPACITY: 文档超过容量".into());
    }
    Ok(bytes)
}
fn cache_metadata(tx: &rusqlite::Transaction, input: &SessionCacheWrite) -> Result<String, String> {
    use rusqlite::OptionalExtension;
    if input.resources.len() > 100_000 || input.references.len() > 150_000 {
        return Err("COLLAB_CACHE_CAPACITY: 持有关系超过容量".into());
    }
    let previous: Option<String> = tx
        .query_row(
            "SELECT metadata FROM sessions WHERE id=?1",
            [&input.document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let mut resources = BTreeSet::new();
    if let Some(previous) = previous {
        let previous: Value = serde_json::from_str(&previous).map_err(|e| e.to_string())?;
        if let Some(entries) = previous["resources"].as_array() {
            for value in entries {
                if let Some(value) = value.as_str() {
                    resources.insert(value.to_string());
                }
            }
        }
    }
    for resource in &input.resources {
        if resource.len() > 8192 {
            return Err("COLLAB_CACHE_CAPACITY: 资源引用过长".into());
        }
        resources.insert(resource.clone());
    }
    let mut metadata = input.metadata.clone();
    if let Some(previous) = read_recovery(tx, &input.document_id)? {
        preserve_source_version(&mut metadata, &previous);
    }
    let workspace = metadata["source"]["librarySourceId"]
        .as_str()
        .unwrap_or("application");
    for reference in &input.references {
        let source = reference["sourceId"]
            .as_str()
            .ok_or("COLLAB_REFERENCE_INVALID")?;
        let kind = reference["kind"]
            .as_str()
            .ok_or("COLLAB_REFERENCE_INVALID")?;
        let entity = reference["entityId"]
            .as_str()
            .ok_or("COLLAB_REFERENCE_INVALID")?;
        session_id(source)?;
        session_id(entity)?;
        if ![
            "whiteboard-content",
            "data-table",
            "project-item",
            "card",
            "article",
            "diary-moment",
            "whiteboard",
            "content",
            "video-note",
        ]
        .contains(&kind)
        {
            return Err("COLLAB_REFERENCE_INVALID".into());
        }
        tx.execute(
            "INSERT OR IGNORE INTO entity_holds VALUES (?1,?2,?3,?4,?5,?6)",
            rusqlite::params![
                workspace,
                format!("document:{}", input.document_id),
                if input.metadata["mode"] == "local" {
                    "undo"
                } else {
                    "shared-membership"
                },
                source,
                kind,
                entity
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    metadata["resources"] = json!(resources);
    remember_recovery(tx, &metadata)?;
    let result = metadata.to_string();
    if result.len() > 1024 * 1024 {
        return Err("COLLAB_CACHE_CAPACITY: 缓存元数据超过容量".into());
    }
    Ok(result)
}

fn cache_baseline(tx: &rusqlite::Transaction, input: &SessionCacheWrite) -> Result<bool, String> {
    use rusqlite::OptionalExtension;
    if let Some(record) = read_recovery(tx, &input.document_id)? {
        if record["close"].is_object()
            && (!input.state.is_empty() || input.metadata["close"] != record["close"])
        {
            return Err("COLLAB_CLOSING: 共享正在结束，不能继续写入正文".into());
        }
    }
    let previous: Option<String> = tx
        .query_row(
            "SELECT metadata FROM sessions WHERE id=?1",
            [&input.document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(previous) = previous else {
        return Ok(false);
    };
    let previous: Value = serde_json::from_str(&previous)
        .map_err(|_| "COLLAB_CACHE_CORRUPT: 本机元数据损坏".to_string())?;
    if previous["baselineId"] != input.metadata["baselineId"]
        || previous["epoch"] != input.metadata["epoch"]
    {
        return Err("COLLAB_BASELINE_CHANGED: 必须先保全原副本再接收新代次".into());
    }
    Ok(true)
}
fn cache_revision(conn: &rusqlite::Connection, id: &str) -> Result<String, String> {
    let (hash, metadata): (String, String) = conn
        .query_row(
            "SELECT state_hash,metadata FROM sessions WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(format!(
        "{}:{:x}:{}",
        hash,
        Sha256::digest(metadata.as_bytes()),
        last_sequence(conn, id)?
    ))
}

#[tauri::command]
pub fn collab_cache_snapshot(app: AppHandle, payload: SessionCacheWrite) -> Result<String, String> {
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    let mut conn = session_store(&app)?;
    write_cache_snapshot(&mut conn, payload)
}
fn write_cache_snapshot(
    conn: &mut rusqlite::Connection,
    payload: SessionCacheWrite,
) -> Result<String, String> {
    let bytes = cache_bytes(&payload)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if cache_baseline(&tx, &payload)?
        && payload.expected_revision.as_deref()
            != Some(cache_revision(&tx, &payload.document_id)?.as_str())
    {
        return Err("COLLAB_CACHE_CONFLICT: 本机增量仍在变化".into());
    }
    let metadata = cache_metadata(&tx, &payload)?;
    tx.execute("INSERT INTO sessions(id,metadata,state,state_hash) VALUES (?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,state=excluded.state,state_hash=excluded.state_hash", rusqlite::params![payload.document_id,metadata,bytes,format!("{:x}",Sha256::digest(&bytes))]).map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM updates WHERE document_id=?1",
        [&payload.document_id],
    )
    .map_err(|e| e.to_string())?;
    confirm_input_drafts(&tx, &payload)?;
    crate::content_history::record(&tx, &payload.metadata, &bytes, true, None)?;
    let revision = cache_revision(&tx, &payload.document_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(revision)
}
#[tauri::command]
pub fn collab_cache_append(app: AppHandle, payload: SessionCacheWrite) -> Result<String, String> {
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    let mut conn = session_store(&app)?;
    write_cache_update(&mut conn, payload)
}
fn write_cache_update(
    conn: &mut rusqlite::Connection,
    payload: SessionCacheWrite,
) -> Result<String, String> {
    let bytes = cache_bytes(&payload)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if !cache_baseline(&tx, &payload)? {
        return Err("COLLAB_CACHE_MISSING: 本机快照尚未建立".into());
    }
    if !bytes.is_empty() {
        let appended = tx
            .execute(
                "INSERT OR IGNORE INTO updates(document_id,state,hash) VALUES (?1,?2,?3)",
                rusqlite::params![
                    payload.document_id,
                    bytes,
                    format!("{:x}", Sha256::digest(&bytes))
                ],
            )
            .map_err(|e| e.to_string())?;
        if appended != 0 {
            crate::content_history::record(
                &tx,
                &payload.metadata,
                &bytes,
                false,
                payload.history.as_ref(),
            )?;
        }
    }
    let metadata = cache_metadata(&tx, &payload)?;
    tx.execute(
        "UPDATE sessions SET metadata=?1 WHERE id=?2",
        rusqlite::params![metadata, payload.document_id],
    )
    .map_err(|e| e.to_string())?;
    confirm_input_drafts(&tx, &payload)?;
    let revision = cache_revision(&tx, &payload.document_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(revision)
}

fn confirm_input_drafts(
    conn: &rusqlite::Connection,
    payload: &SessionCacheWrite,
) -> Result<(), String> {
    for draft in &payload.confirmed_drafts {
        for value in [&draft.view_id, &draft.node_id, &draft.field] {
            session_id(value)?;
        }
        if draft.sequence < 1 || draft.value.len() > 1024 * 1024 {
            return Err("输入草稿确认无效".into());
        }
        conn.execute("UPDATE input_drafts SET applied=1 WHERE document_id=?1 AND baseline_id=?2 AND epoch=?3 AND view_id=?4 AND node_id=?5 AND field=?6 AND sequence=?7 AND value=?8 AND revision=?9",rusqlite::params![payload.document_id,payload.metadata["baselineId"].as_str(),payload.metadata["epoch"].as_i64(),draft.view_id,draft.node_id,draft.field,draft.sequence,draft.value,draft.revision]).map_err(|e|e.to_string())?;
    }
    Ok(())
}
#[tauri::command]
pub fn collab_cache_list(app: AppHandle) -> Result<Vec<Value>, String> {
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    let directory = resolve_app_dir(&app)?.join("collaboration");
    let mut conn = session_store(&app)?;
    list_cache(&mut conn, &directory)
}
/// 元数据读不出的缓存行备份后丢弃，不让整份列表失败。
fn list_cache(
    conn: &mut rusqlite::Connection,
    directory: &std::path::Path,
) -> Result<Vec<Value>, String> {
    let rows = conn
        .prepare("SELECT id,metadata FROM sessions WHERE json_valid(metadata)=0 OR coalesce(json_extract(metadata,'$.mode'),'shared')='shared' ORDER BY id")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?;
    let mut values = Vec::new();
    for (id, metadata) in rows {
        match serde_json::from_str::<Value>(&metadata) {
            Ok(value) if value.is_object() => {
                remember_recovery(conn, &value)?;
                values.push(read_recovery(conn, &id)?.unwrap_or(value));
            }
            _ => discard_cache(conn, directory, &id, "协作缓存元数据不可读")?,
        }
    }
    let recovery = conn
        .prepare("SELECT value FROM settings WHERE key LIKE 'session-recovery:%'")
        .and_then(|mut query| {
            query
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?;
    for value in recovery
        .into_iter()
        .filter_map(|raw| serde_json::from_str::<Value>(&raw).ok())
    {
        if !values.iter().any(|cached| cached["id"] == value["id"]) {
            values.push(value);
        }
    }
    Ok(values)
}

#[cfg(test)]
mod cache_tests {
    use super::*;
    use base64::Engine;
    fn database() -> rusqlite::Connection {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../../../packages/db-schema/schema/collaboration.sql"
        ))
        .unwrap();
        crate::content_history::prepare(&db).unwrap();
        db
    }
    fn payload(bytes: &[u8], expected: Option<String>) -> SessionCacheWrite {
        SessionCacheWrite {
            confirmed_drafts: vec![],
            resources: vec![],
            references: vec![],
            document_id: "doc".into(),
            metadata: json!({"id":"doc","baselineId":"base","epoch":0}),
            state: base64::engine::general_purpose::STANDARD.encode(bytes),
            expected_revision: expected,
            history: None,
        }
    }
    #[test]
    fn downloading_a_double_suffix_library_preserves_ambiguous_and_foreign_sessions() {
        let db = database();
        for (id, source) in [
            (
                "mine",
                json!({"librarySourceId":"B", "databaseName":"archive.db"}),
            ),
            (
                "foreign",
                json!({"librarySourceId":"A", "databaseName":"archive.db.db"}),
            ),
            ("ambiguous", json!({"databaseName":"archive.db"})),
            ("legacy", json!({"databaseName":"archive.db.db"})),
        ] {
            db.execute(
                "INSERT INTO sessions(id,metadata,state) VALUES(?1,?2,X'00')",
                rusqlite::params![id, json!({"mode":"local","source":source}).to_string()],
            )
            .unwrap();
        }
        let registered = ["archive.db", "archive.db.db"].map(|name| crate::models::DatabaseItem {
            name: name.into(),
            version: 0,
        });
        release_library_sessions(&db, "archive.db.db", Some("B"), &registered).unwrap();
        let remaining: Vec<String> = db
            .prepare("SELECT id FROM sessions ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(remaining, ["ambiguous", "foreign"]);
    }

    fn shared_payload() -> SessionCacheWrite {
        let mut initial = payload(&[1, 2], None);
        initial.metadata = json!({
            "id":"doc", "baselineId":"base", "epoch":0, "mode":"shared",
            "role":"owner", "status":"active", "serverUrl":"https://collab.test",
            "source": {"librarySourceId":"library", "databaseName":"data.db", "contentId":7,
                "contentCreatedAt":10, "contentDocumentId":"body", "projectionRevision":"observed"}
        });
        initial
    }

    #[test]
    fn downloading_detaches_recovery_and_late_writes_keep_shared_edits_and_drafts() {
        // 整库下载曾只清缓存来源，重启又从恢复记录取回旧关联，导致无法结束共享。
        let mut db = database();
        let stale = shared_payload();
        write_cache_snapshot(&mut db, shared_payload()).unwrap();
        db.execute_batch("INSERT INTO input_drafts VALUES('library','doc','base',0,'view','node','code','draft','revision',1,0,1);
            INSERT INTO document_drafts VALUES('source-view','library','doc','base',0,X'03','digest',1,0);
            INSERT INTO entity_holds VALUES('library','document:doc','shared-membership','library','content','body');
            INSERT INTO resources VALUES('image','doc','image.png','image/png','/image.png',0);").unwrap();
        release_library_sessions(&db, "data.db", Some("library"), &[]).unwrap();
        assert!(read_recovery(&db, "doc")
            .unwrap()
            .unwrap()
            .get("source")
            .is_none());
        let mut late = stale;
        late.state = "Aw==".into();
        write_cache_update(&mut db, late).unwrap();
        let metadata: String = db
            .query_row("SELECT metadata FROM sessions WHERE id='doc'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(serde_json::from_str::<Value>(&metadata)
            .unwrap()
            .get("source")
            .is_none());
        assert!(read_recovery(&db, "doc")
            .unwrap()
            .unwrap()
            .get("source")
            .is_none());
        for table in [
            "input_drafts",
            "document_drafts",
            "entity_holds",
            "resources",
            "updates",
        ] {
            let retained: bool = db
                .query_row(
                    &format!("SELECT EXISTS(SELECT 1 FROM {table})"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(retained, "整库覆盖不能清除共享房间的 {table}");
        }
    }

    fn shared_main_database() -> rusqlite::Connection {
        let main = rusqlite::Connection::open_in_memory().unwrap();
        main.execute_batch("CREATE TABLE library_identity(id INTEGER,source_id TEXT);
            INSERT INTO library_identity VALUES(1,'library');
            CREATE TABLE contents(id INTEGER,create_time INTEGER);
            INSERT INTO contents VALUES(7,10);
            CREATE TABLE content_documents(content_id INTEGER,document_id TEXT,revision TEXT);
            INSERT INTO content_documents VALUES(7,'body','downloaded');
            CREATE TABLE collaboration_bindings(content_id INTEGER,content_created_at INTEGER,
                document_id TEXT,server_url TEXT,source_type TEXT,source_id INTEGER,source_title TEXT);
            INSERT INTO collaboration_bindings VALUES(7,10,'doc','https://collab.test','article',1,'Title');").unwrap();
        main
    }

    #[test]
    fn downloading_rebinds_from_the_new_library_without_rebasing_later_conflicts() {
        let mut db = database();
        let main = shared_main_database();
        write_cache_snapshot(&mut db, shared_payload()).unwrap();
        release_library_sessions(&db, "data.db", Some("library"), &[]).unwrap();
        let rebound = resolve_recovery_source(&mut db, &main, "doc").unwrap();
        assert_eq!(rebound["source"]["projectionRevision"], "downloaded");
        main.execute("UPDATE content_documents SET revision='concurrent'", [])
            .unwrap();
        let observed = resolve_recovery_source(&mut db, &main, "doc").unwrap();
        assert_eq!(observed["source"]["projectionRevision"], "downloaded");
        assert_eq!(observed["sourceVersion"], rebound["sourceVersion"]);
        main.execute(
            "UPDATE collaboration_bindings SET content_created_at=11",
            [],
        )
        .unwrap();
        let detached = resolve_recovery_source(&mut db, &main, "doc").unwrap();
        assert!(detached.get("source").is_none());
        assert_ne!(detached["sourceVersion"], rebound["sourceVersion"]);
        let invalid_binding: bool = main
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM collaboration_bindings)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!invalid_binding);
        let mut late = shared_payload();
        late.metadata = rebound;
        write_cache_update(&mut db, late).unwrap();
        assert!(read_recovery(&db, "doc")
            .unwrap()
            .unwrap()
            .get("source")
            .is_none());
    }

    #[test]
    fn downloading_keeps_pending_close_receipts_after_detaching_the_original_content() {
        let mut db = database();
        let main = shared_main_database();
        main.execute("DELETE FROM collaboration_bindings", [])
            .unwrap();
        let mut closing = shared_payload();
        closing.metadata["close"] = json!({"revision":"closing","confirmed":false});
        closing.metadata["leaving"] = json!(true);
        write_cache_snapshot(&mut db, closing).unwrap();
        release_library_sessions(&db, "data.db", Some("library"), &[]).unwrap();
        db.execute("UPDATE sessions SET metadata='{broken'", [])
            .unwrap();
        let detached = resolve_recovery_source(&mut db, &main, "doc").unwrap();
        assert_eq!(detached["close"]["revision"], "closing");
        assert!(detached.get("source").is_none());
        assert!(update_recovery(&mut db, "doc", "release").is_err());
        update_recovery(&mut db, "doc", "confirm-close").unwrap();
        update_recovery(&mut db, "doc", "release").unwrap();
        assert!(read_recovery(&db, "doc").unwrap().is_none());
    }

    #[test]
    fn local_history_keeps_previous_edits_after_cache_snapshot_compaction() {
        let mut db = database();
        let local = |bytes: &[u8], expected| {
            let mut payload = payload(bytes, expected);
            payload.metadata["mode"] = json!("local");
            payload.metadata["source"] = json!({
                "librarySourceId": "library",
                "contentDocumentId": "body",
            });
            payload
        };
        write_cache_snapshot(&mut db, local(&[1], None)).unwrap();
        let revision = write_cache_update(&mut db, local(&[2], None)).unwrap();
        write_cache_update(&mut db, local(&[2], None)).unwrap();
        write_cache_snapshot(&mut db, local(&[1, 2], Some(revision))).unwrap();
        let archive = db
            .prepare("SELECT state FROM local_content_history ORDER BY sequence")
            .unwrap()
            .query_map([], |row| row.get::<_, Vec<u8>>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(archive, vec![vec![1], vec![2]]);
    }
    #[test]
    fn local_history_merges_into_expected_unsealed_head_and_appends_otherwise() {
        let mut db = database();
        let write = |bytes: &[u8], operation: &str, merge: Option<(&str, &[u8])>| {
            let mut payload = payload(bytes, None);
            payload.metadata["mode"] = json!("local");
            payload.metadata["source"] = json!({
                "librarySourceId": "library",
                "contentDocumentId": "body",
            });
            payload.history = Some(serde_json::from_value(json!({
                "operationId": operation,
                "mergeInto": merge.map(|(target, _)| target),
                "mergedState": merge.map(|(_, state)| base64::engine::general_purpose::STANDARD.encode(state)),
            })).unwrap());
            payload
        };
        write_cache_snapshot(&mut db, write(&[1], "seed", None)).unwrap();
        write_cache_update(&mut db, write(&[2], "a", None)).unwrap();
        write_cache_update(&mut db, write(&[3], "b", Some(("a", &[2, 3])))).unwrap();
        crate::content_history::seal(&db, &json!(["library", "body"]).to_string(), 1).unwrap();
        write_cache_update(&mut db, write(&[4], "c", Some(("b", &[2, 3, 4])))).unwrap();
        // 客户端以为最新记录仍是 b，实际已是 c：不改写，另起一条。
        write_cache_update(&mut db, write(&[5], "d", Some(("b", &[2, 3, 5])))).unwrap();
        let rows = db
            .prepare("SELECT operation_id,state FROM local_content_history ORDER BY sequence")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![
                ("baseline:0".into(), vec![1]),
                ("b".into(), vec![2, 3]),
                ("c".into(), vec![4]),
                ("d".into(), vec![5]),
            ]
        );
    }
    #[test]
    fn recovery_preserves_source_close_and_retry_after_cache_corruption() {
        let directory = std::env::temp_dir().join(format!("tau-recovery-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let mut db = open_session_store(&directory).unwrap();
        let mut initial = payload(&[1, 2], None);
        initial.metadata["mode"] = json!("shared");
        initial.metadata["role"] = json!("owner");
        initial.metadata["status"] = json!("active");
        initial.metadata["serverUrl"] = json!("https://collab.test");
        initial.metadata["source"] = json!({"librarySourceId":"library","contentDocumentId":"body","projectionRevision":"observed","contentId":7});
        write_cache_snapshot(&mut db, initial).unwrap();
        db.execute("UPDATE sessions SET metadata='{broken'", [])
            .unwrap();
        assert!(read_cache_or_discard(&mut db, &directory, "doc")
            .unwrap()
            .is_null());
        let record = read_recovery(&db, "doc").unwrap().unwrap();
        assert_eq!(record["source"]["projectionRevision"], "observed");
        assert_eq!(
            list_cache(&mut db, &directory).unwrap()[0]["source"],
            record["source"]
        );
        let mut rebuilt = payload(&[3], None);
        rebuilt.metadata = record;
        write_cache_snapshot(&mut db, rebuilt).unwrap();
        let mut closing = payload(&[], None);
        closing.metadata = read_recovery(&db, "doc").unwrap().unwrap();
        closing.metadata["close"] = json!({"revision":"final-revision","confirmed":false});
        closing.metadata["leaving"] = json!(true);
        write_cache_update(&mut db, closing).unwrap();
        assert!(write_cache_update(&mut db, payload(&[4], None))
            .unwrap_err()
            .contains("CLOSING"));
        db.execute("UPDATE sessions SET state_hash='broken'", [])
            .unwrap();
        assert!(read_cache_or_discard(&mut db, &directory, "doc")
            .unwrap()
            .is_null());
        drop(db);
        let mut db = open_session_store(&directory).unwrap();
        assert_eq!(
            list_cache(&mut db, &directory).unwrap()[0]["close"]["revision"],
            "final-revision"
        );
        assert!(update_recovery(&mut db, "doc", "release").is_err());
        update_recovery(&mut db, "doc", "confirm-close").unwrap();
        assert!(update_recovery(&mut db, "doc", "clear-close").is_err());
        update_recovery(&mut db, "doc", "release").unwrap();
        assert!(read_recovery(&db, "doc").unwrap().is_none());
        assert!(update_recovery(&mut db, "doc", "release")
            .unwrap()
            .is_null());
        drop(db);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn drafts_are_confirmed_with_durable_state_and_late_receipts_keep_newer_input() {
        let mut db = database();
        write_cache_snapshot(&mut db, payload(&[1], None)).unwrap();
        let draft = |sequence, value: &str| InputDraft {
            document_id: "doc".into(),
            baseline_id: "base".into(),
            epoch: 0,
            view_id: "view".into(),
            node_id: "node".into(),
            field: "code".into(),
            value: value.into(),
            revision: format!("r{sequence}"),
            sequence,
        };
        let confirmation = |sequence, value: &str| DraftConfirmation {
            view_id: "view".into(),
            node_id: "node".into(),
            field: "code".into(),
            value: value.into(),
            revision: format!("r{sequence}"),
            sequence,
        };
        let applied = |db: &rusqlite::Connection| {
            db.query_row("SELECT applied FROM input_drafts", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap()
        };
        save_input_draft(&db, draft(1, "A")).unwrap();
        let mut failed = payload(&[2], None);
        failed.confirmed_drafts = vec![confirmation(1, "A")];
        failed.references = vec![json!({"bad":"reference"})];
        assert!(write_cache_update(&mut db, failed).is_err());
        assert_eq!(applied(&db), 0);
        assert_eq!(
            db.query_row("SELECT count(*) FROM updates", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let mut saved = payload(&[2], None);
        saved.confirmed_drafts = vec![confirmation(1, "A")];
        write_cache_update(&mut db, saved).unwrap();
        assert_eq!(applied(&db), 1);
        save_input_draft(&db, draft(1, "A")).unwrap();
        assert_eq!(applied(&db), 1);
        save_input_draft(&db, draft(2, "AB")).unwrap();
        assert_eq!(applied(&db), 0);
        let mut late = payload(&[3], None);
        late.confirmed_drafts = vec![confirmation(1, "A")];
        write_cache_update(&mut db, late).unwrap();
        assert_eq!(applied(&db), 0);
        let mut wrong = payload(&[4], None);
        wrong.metadata["baselineId"] = json!("other");
        wrong.confirmed_drafts = vec![confirmation(2, "AB")];
        assert!(write_cache_update(&mut db, wrong).is_err());
        assert_eq!(applied(&db), 0);
        let mut saved = payload(&[5], Some(cache_revision(&db, "doc").unwrap()));
        saved.confirmed_drafts = vec![confirmation(2, "AB")];
        write_cache_snapshot(&mut db, saved).unwrap();
        assert_eq!(applied(&db), 1);
    }
    #[test]
    fn stale_compaction_cannot_delete_new_updates_or_new_snapshot() {
        let mut db = database();
        let original = write_cache_snapshot(&mut db, payload(&[1], None)).unwrap();
        write_cache_update(&mut db, payload(&[2], None)).unwrap();
        assert!(write_cache_snapshot(&mut db, payload(&[3], Some(original))).is_err());
        let observed = cache_revision(&db, "doc").unwrap();
        let installed =
            write_cache_snapshot(&mut db, payload(&[3], Some(observed.clone()))).unwrap();
        assert!(write_cache_snapshot(&mut db, payload(&[4], Some(observed))).is_err());
        assert_eq!(cache_revision(&db, "doc").unwrap(), installed);
        assert_eq!(last_sequence(&db, "doc").unwrap(), 0);
    }
    #[test]
    fn baseline_conflict_preserves_original_and_repeated_update_is_idempotent() {
        let mut db = database();
        write_cache_snapshot(&mut db, payload(&[1], None)).unwrap();
        write_cache_update(&mut db, payload(&[2], None)).unwrap();
        write_cache_update(&mut db, payload(&[2], None)).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM updates", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        let before = cache_revision(&db, "doc").unwrap();
        let mut changed = payload(&[3], Some(before.clone()));
        changed.metadata["baselineId"] = json!("new");
        assert!(write_cache_snapshot(&mut db, changed).is_err());
        assert_eq!(cache_revision(&db, "doc").unwrap(), before);
    }
    #[test]
    fn replaced_references_and_resources_remain_held_for_undo() {
        let mut db = database();
        let mut first = payload(&[1], None);
        first.resources = vec!["tau-collab-local:first".into()];
        first.references =
            vec![json!({"sourceId":"source","kind":"data-table","entityId":"first"})];
        write_cache_snapshot(&mut db, first).unwrap();
        let mut second = payload(&[2], None);
        second.resources = vec!["tau-collab-local:second".into()];
        second.references =
            vec![json!({"sourceId":"source","kind":"data-table","entityId":"second"})];
        write_cache_update(&mut db, second).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM entity_holds", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            2
        );
        let metadata: String = db
            .query_row("SELECT metadata FROM sessions WHERE id='doc'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&metadata).unwrap()["resources"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let mut bad = payload(&[3], None);
        bad.references = vec![json!({"sourceId":"source","kind":"unknown","entityId":"wrong"})];
        assert!(write_cache_update(&mut db, bad).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM updates", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    fn discarded(directory: &std::path::Path) -> Vec<Value> {
        fs::read_dir(directory.join("discarded"))
            .map(|entries| {
                entries
                    .filter_map(|entry| fs::read_to_string(entry.ok()?.path()).ok())
                    .filter_map(|text| serde_json::from_str(&text).ok())
                    .collect()
            })
            .unwrap_or_default()
    }
    #[test]
    fn corrupt_cache_is_backed_up_and_read_as_missing() {
        let directory = std::env::temp_dir().join(format!("tau-collab-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let mut db = open_session_store(&directory).unwrap();
        write_cache_snapshot(&mut db, payload(&[1, 2], None)).unwrap();
        write_cache_update(&mut db, payload(&[3], None)).unwrap();
        db.execute("INSERT INTO resources VALUES ('queued','doc','image.png','image/png','/resources/image.png',0)", []).unwrap();
        db.execute("INSERT INTO resources VALUES ('video','doc','clip.mp4','video/mp4','/resources/clip.mp4',2)", []).unwrap();
        db.execute("UPDATE sessions SET state_hash='broken'", [])
            .unwrap();
        assert_eq!(
            read_cache_or_discard(&mut db, &directory, "doc").unwrap(),
            Value::Null
        );
        let backups = discarded(&directory);
        assert_eq!(backups.len(), 1);
        assert_eq!(backups[0]["updates"].as_array().unwrap().len(), 1);
        assert_eq!(backups[0]["resources"].as_array().unwrap().len(), 2);
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM resources WHERE document_id='doc'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM updates", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        // 丢弃后可按权威数据重新建立同一篇缓存
        write_cache_snapshot(&mut db, payload(&[4], None)).unwrap();
        assert!(read_cache_or_discard(&mut db, &directory, "doc")
            .unwrap()
            .is_object());
        // Windows 不允许删除仍被 SQLite 打开着的数据库文件，清理前先关闭连接
        drop(db);
        fs::remove_dir_all(&directory).unwrap();
    }
    #[test]
    fn unreadable_metadata_does_not_fail_the_list() {
        let directory = std::env::temp_dir().join(format!("tau-collab-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let mut db = open_session_store(&directory).unwrap();
        write_cache_snapshot(&mut db, payload(&[1], None)).unwrap();
        db.execute(
            "INSERT INTO sessions(id,metadata,state,state_hash) VALUES ('bad','{oops',x'00',NULL)",
            [],
        )
        .unwrap();
        let listed = list_cache(&mut db, &directory).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(discarded(&directory).len(), 1);
        drop(db);
        fs::remove_dir_all(&directory).unwrap();
    }
    #[test]
    fn unexpected_cache_version_is_backed_up_and_recreated() {
        let directory = std::env::temp_dir().join(format!("tau-collab-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        {
            let old = rusqlite::Connection::open(directory.join("collaboration.db")).unwrap();
            old.execute_batch(include_str!(
                "../../../../packages/db-schema/schema/collaboration.sql"
            ))
            .unwrap();
            old.execute_batch("PRAGMA user_version=9; INSERT INTO settings VALUES ('owner-image:doc:asset','https://owner.test/image.png'); INSERT INTO resources VALUES ('queued','doc','image.png','image/png','/resources/image.png',0);")
                .unwrap();
            old.execute("INSERT INTO sessions(id,metadata,state) VALUES ('doc',?1,x'00')", [json!({
                "id":"doc","mode":"shared","role":"owner","status":"active","serverUrl":"https://collab.test",
                "source":{"librarySourceId":"original-library","contentDocumentId":"body","projectionRevision":"observed"}
            }).to_string()]).unwrap();
        }
        let mut db = open_session_store(&directory).unwrap();
        assert_eq!(
            read_recovery(&db, "doc").unwrap().unwrap()["source"]["projectionRevision"],
            "observed"
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM resources", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            db.query_row(
                "SELECT value FROM settings WHERE key='owner-image:doc:asset'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "https://owner.test/image.png"
        );
        write_cache_snapshot(&mut db, payload(&[1], None)).unwrap();
        assert_eq!(
            db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert!(fs::read_dir(directory.join("discarded"))
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains("version-9")));
        drop(db);
        fs::remove_dir_all(&directory).unwrap();
    }
    #[test]
    fn metadata_only_update_invalidates_old_compaction() {
        let mut db = database();
        let before = write_cache_snapshot(&mut db, payload(&[1], None)).unwrap();
        let mut update = payload(&[], None);
        update.metadata["source"] = json!({"projectionRevision":"new"});
        write_cache_update(&mut db, update).unwrap();
        assert!(write_cache_snapshot(&mut db, payload(&[1], Some(before))).is_err());
    }
}

fn view_scope(conn: &rusqlite::Connection, document_id: &str) -> Result<(String, String), String> {
    session_id(document_id)?;
    let metadata: String = conn
        .query_row(
            "SELECT metadata FROM sessions WHERE id=?1",
            [document_id],
            |row| row.get(0),
        )
        .map_err(|_| "COLLAB_CACHE_MISSING: 本机文档尚未就绪".to_string())?;
    let value: Value = serde_json::from_str(&metadata).map_err(|e| e.to_string())?;
    let mut document = value["source"]["contentDocumentId"]
        .as_str()
        .unwrap_or(document_id)
        .to_string();
    if let Some(generation) = value["source"]["generation"]
        .as_str()
        .filter(|value| !value.is_empty())
    {
        document.push(':');
        document.push_str(generation);
    }
    Ok((
        value["source"]["librarySourceId"]
            .as_str()
            .unwrap_or("application")
            .to_string(),
        document,
    ))
}
#[tauri::command]
pub fn collab_node_views(app: AppHandle, document_id: String) -> Result<Value, String> {
    let conn = session_store(&app)?;
    let (workspace, document) = view_scope(&conn, &document_id)?;
    let mut query = conn
        .prepare("SELECT node_id,value FROM node_views WHERE workspace_id=?1 AND document_id=?2")
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map(rusqlite::params![workspace, document], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut result = serde_json::Map::new();
    for row in rows {
        let (id, value) = row.map_err(|e| e.to_string())?;
        result.insert(id, serde_json::from_str(&value).map_err(|e| e.to_string())?);
    }
    Ok(Value::Object(result))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeViewPatch {
    document_id: String,
    node_id: String,
    owner: String,
    patch: Value,
}
#[tauri::command]
pub fn collab_update_node_view(app: AppHandle, payload: NodeViewPatch) -> Result<Value, String> {
    use rusqlite::OptionalExtension;
    session_id(&payload.node_id)?;
    session_id(&payload.owner)?;
    let patch = payload
        .patch
        .as_object()
        .ok_or("COLLAB_VIEW_INVALID: 视图状态必须是对象")?;
    if payload.patch.to_string().len() > 65536
        || patch
            .keys()
            .any(|key| ["__proto__", "constructor", "prototype"].contains(&key.as_str()))
    {
        return Err("COLLAB_VIEW_INVALID: 视图状态超过限制或包含保留键".into());
    }
    let mut conn = session_store(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let (workspace, document) = view_scope(&tx, &payload.document_id)?;
    let old: Option<String> = tx.query_row("SELECT value FROM node_views WHERE workspace_id=?1 AND document_id=?2 AND node_id=?3 AND owner=?4", rusqlite::params![workspace,document,payload.node_id,payload.owner], |row| row.get(0)).optional().map_err(|e| e.to_string())?;
    let mut value: Value =
        serde_json::from_str(old.as_deref().unwrap_or("{}")).map_err(|e| e.to_string())?;
    let object = value
        .as_object_mut()
        .ok_or("COLLAB_VIEW_INVALID: 原视图状态损坏")?;
    object.extend(patch.clone());
    if value.to_string().len() > 65536 {
        return Err("COLLAB_VIEW_INVALID: 视图状态超过限制".into());
    }
    let json = value.to_string();
    tx.execute("INSERT INTO node_views(workspace_id,document_id,node_id,owner,value,revision) VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(workspace_id,document_id,node_id,owner) DO UPDATE SET value=excluded.value,revision=excluded.revision", rusqlite::params![workspace,document,payload.node_id,payload.owner,json,format!("{:x}",Sha256::digest(json.as_bytes()))]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(value)
}

pub(crate) static CACHE_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 整库被同步下载替换后，本库的正文缓存对应的是旧库：本地会话删除，共享会话解除来源。
pub(crate) fn release_library_sessions(
    conn: &rusqlite::Connection,
    name: &str,
    workspace: Option<&str>,
    registered: &[crate::models::DatabaseItem],
) -> Result<(), String> {
    let unambiguous = |alias: &str| {
        !registered.iter().any(|item| {
            item.name != name
                && (item.name == alias || item.name.strip_suffix(".db") == Some(alias))
        })
    };
    let stem = name.strip_suffix(".db").unwrap_or(name);
    let stem = unambiguous(stem).then_some(stem);
    let full = unambiguous(name).then_some(name);
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let source_version = uuid::Uuid::new_v4().to_string();
        let owned = "(json_extract(metadata,'$.source.librarySourceId')=?3 OR (json_extract(metadata,'$.source.librarySourceId') IS NULL AND json_extract(metadata,'$.source.databaseName') IN (?1,?2)))";
        let local =
            format!("{owned} AND coalesce(json_extract(metadata,'$.mode'),'shared')='local'");
        for table in ["updates", "resources", "input_drafts", "document_drafts"] {
            conn.execute(
                &format!("DELETE FROM {table} WHERE document_id IN (SELECT id FROM sessions WHERE {local})"),
                rusqlite::params![stem, full,workspace],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            &format!("DELETE FROM entity_holds WHERE holder IN (SELECT 'document:' || id FROM sessions WHERE {local})"),
            rusqlite::params![stem, full,workspace],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            &format!("DELETE FROM sessions WHERE {local}"),
            rusqlite::params![stem, full, workspace],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            &format!("UPDATE sessions SET metadata=json_set(json_remove(metadata,'$.source'),'$.sourceVersion',?4) WHERE {owned}"),
            rusqlite::params![stem, full, workspace, source_version],
        )
        .map_err(|e| e.to_string())?;
        let recovery_owned = owned.replace("metadata", "value");
        conn.execute(
            &format!("UPDATE settings SET value=json_set(json_remove(value,'$.source'),'$.sourceVersion',?4) WHERE key LIKE 'session-recovery:%' AND {recovery_owned}"),
            rusqlite::params![stem, full, workspace, source_version],
        )
        .map_err(|e| e.to_string())?;
        for table in ["node_views", "migrations"] {
            conn.execute(
                &format!("DELETE FROM {table} WHERE workspace_id=?1"),
                rusqlite::params![workspace],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    })();
    conn.execute_batch(if result.is_ok() { "COMMIT" } else { "ROLLBACK" })
        .map_err(|e| e.to_string())?;
    result
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputDraft {
    document_id: String,
    baseline_id: String,
    epoch: i64,
    view_id: String,
    node_id: String,
    field: String,
    value: String,
    revision: String,
    sequence: i64,
}
#[tauri::command]
pub fn collab_input_draft(app: AppHandle, payload: InputDraft) -> Result<(), String> {
    let _lock = CACHE_WRITE_LOCK.lock().map_err(|_| "缓存保存锁不可用")?;
    let mut conn = session_store(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    save_input_draft(&tx, payload)?;
    tx.commit().map_err(|e| e.to_string())
}
fn save_input_draft(conn: &rusqlite::Connection, payload: InputDraft) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    for value in [
        &payload.document_id,
        &payload.view_id,
        &payload.node_id,
        &payload.field,
    ] {
        session_id(value)?;
    }
    if payload.value.len() > 1024 * 1024 || payload.sequence < 1 || payload.revision.len() > 256 {
        return Err("输入草稿超过容量".into());
    }
    let metadata: String = conn
        .query_row(
            "SELECT metadata FROM sessions WHERE id=?1",
            [&payload.document_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let metadata: Value = serde_json::from_str(&metadata).map_err(|e| e.to_string())?;
    if metadata["baselineId"] != payload.baseline_id || metadata["epoch"] != payload.epoch {
        return Err("输入草稿基线已变更".into());
    }
    let workspace = metadata["source"]["librarySourceId"]
        .as_str()
        .unwrap_or("application");
    let previous: Option<(String,String,i64,i64,String,String)> = conn.query_row("SELECT document_id,baseline_id,epoch,sequence,value,revision FROM input_drafts WHERE view_id=?1 AND node_id=?2 AND field=?3",rusqlite::params![payload.view_id,payload.node_id,payload.field],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?))).optional().map_err(|e|e.to_string())?;
    if let Some((document, baseline, epoch, sequence, value, revision)) = previous {
        if document != payload.document_id
            || baseline != payload.baseline_id
            || epoch != payload.epoch
        {
            return Err("输入草稿不能更换来源".into());
        }
        if sequence > payload.sequence {
            return Ok(());
        }
        if sequence == payload.sequence {
            if value != payload.value || revision != payload.revision {
                return Err("输入草稿批次冲突".into());
            }
            return Ok(());
        }
    }
    conn.execute("INSERT INTO input_drafts VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,0,?11) ON CONFLICT(view_id,node_id,field) DO UPDATE SET value=excluded.value,revision=excluded.revision,sequence=excluded.sequence,applied=0,updated_at=excluded.updated_at",rusqlite::params![workspace,payload.document_id,payload.baseline_id,payload.epoch,payload.view_id,payload.node_id,payload.field,payload.value,payload.revision,payload.sequence,chrono::Utc::now().timestamp_millis()]).map_err(|e|e.to_string())?;
    Ok(())
}
