//! 用户反馈：匿名身份（visitor token）+ multipart 提交到插件中心同源的 `/v1/app-feedback`。
//! 截图经 `app_feedback_image_write` 按块暂存在内存（Android 字符串 IPC 有消息大小约束），
//! 日志由 logger 收集并 gzip；字段与上限以 `apps/plugin-portal/contracts` 的 `AppFeedback*` 为准。
//! 「我的反馈」收件箱缓存在 `feedback/inbox.json`，按协议时机增量拉取 `/v1/app-feedback/mine`，
//! 可对某条反馈追加回复；未读只记在本机。
//! 网络类失败返回 `{ok:false, reason, message}` 让前端保留草稿重试，只有输入/配置错误才返回 Err。

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::future::BoxFuture;
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;
use url::Url;

use crate::plugin_center::CenterError;

const MESSAGE_LIMIT: usize = 4000;
const REPLY_LIMIT: usize = 2000;
const IMAGE_LIMIT: usize = 3;
/// 暂存区总量上限：反馈草稿与回复草稿可以同时存在，各占 IMAGE_LIMIT 张；
/// 单次提交或回复能带几张仍由各自的校验按 IMAGE_LIMIT 把关
const STAGED_IMAGE_LIMIT: usize = IMAGE_LIMIT * 2;
const IMAGE_BYTES_LIMIT: usize = 1536 * 1024;
const LOG_BYTES_LIMIT: usize = 3 * 1024 * 1024;
const VISITOR_FILE: &str = "feedback/visitor.json";
const INBOX_FILE: &str = "feedback/inbox.json";
const SUBMIT_TIMEOUT: Duration = Duration::from_secs(60);
const VISITOR_TIMEOUT: Duration = Duration::from_secs(5);
const INBOX_TIMEOUT: Duration = Duration::from_secs(20);
const OFFLINE_MESSAGE: &str = "没能连上服务器，内容已保留，联网后再发一次就行";
/// GET mine 单页上限：拉满一页要立即续拉
const INBOX_PAGE: usize = 50;
/// 已处理的反馈超过这么久且再无变化时不再轮询
const DONE_QUIET_MS: i64 = 30 * 24 * 3600 * 1000;
/// 回到前台时距上次成功拉取不足这么久不请求；打开「我的反馈」只需间隔一分钟
const FOREGROUND_INTERVAL_MS: i64 = 3600 * 1000;
const OPEN_INTERVAL_MS: i64 = 60 * 1000;

#[derive(Debug, Serialize)]
pub struct FeedbackError {
    status: u16,
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    params: Option<Value>,
}

fn error(status: u16, code: &str, message: &str) -> FeedbackError {
    FeedbackError {
        status,
        code: code.into(),
        message: message.into(),
        params: None,
    }
}

fn invalid(message: &str) -> FeedbackError {
    error(400, "INVALID_INPUT", message)
}

fn invalid_issue(message: &str, issue: &str, extra: Value) -> FeedbackError {
    let mut value = invalid(message);
    let mut params = extra.as_object().cloned().unwrap_or_default();
    params.insert("issue".into(), json!(issue));
    value.params = Some(Value::Object(params));
    value
}

impl From<CenterError> for FeedbackError {
    fn from(value: CenterError) -> Self {
        FeedbackError {
            status: value.status,
            code: value.code,
            message: value.message,
            params: None,
        }
    }
}

static IMAGES: Mutex<BTreeMap<String, Vec<u8>>> = Mutex::new(BTreeMap::new());

fn images() -> MutexGuard<'static, BTreeMap<String, Vec<u8>>> {
    IMAGES.lock().unwrap_or_else(PoisonError::into_inner)
}

fn is_token_like(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// 截图分块写入：`offset == 0` 新建（或重置）该图，后续块必须按顺序追加。
#[tauri::command]
pub fn app_feedback_image_write(
    id: String,
    offset: usize,
    chunk: String,
) -> Result<usize, FeedbackError> {
    if !is_token_like(&id, 1, 64) {
        return Err(invalid_issue("截图标识无效", "image-id", json!({})));
    }
    let bytes = STANDARD
        .decode(chunk)
        .map_err(|_| invalid_issue("截图数据无效", "image-data", json!({})))?;
    let mut store = images();
    if offset == 0 {
        if !store.contains_key(&id) && store.len() >= STAGED_IMAGE_LIMIT {
            return Err(invalid_issue(
                &format!("最多暂存 {STAGED_IMAGE_LIMIT} 张截图"),
                "image-count",
                json!({"count": STAGED_IMAGE_LIMIT}),
            ));
        }
        store.insert(id.clone(), Vec::new());
    }
    let buffer = store
        .get_mut(&id)
        .ok_or_else(|| invalid_issue("截图尚未开始写入", "image-not-started", json!({})))?;
    if buffer.len() != offset {
        store.remove(&id);
        return Err(invalid_issue("截图数据顺序错误", "image-order", json!({})));
    }
    if buffer.len() + bytes.len() > IMAGE_BYTES_LIMIT {
        store.remove(&id);
        let mut issue = error(413, "UPLOAD_TOO_LARGE", "单张截图超过大小限制");
        issue.params = Some(json!({"issue":"image-size","limitBytes":IMAGE_BYTES_LIMIT}));
        return Err(issue);
    }
    buffer.extend_from_slice(&bytes);
    Ok(buffer.len())
}

#[tauri::command]
pub fn app_feedback_image_discard(id: String) {
    images().remove(&id);
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiContext {
    #[serde(default)]
    os_version: Option<String>,
    #[serde(default)]
    theme: Option<String>,
    #[serde(default)]
    locale: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeedbackInput {
    kind: String,
    message: String,
    include_context: bool,
    #[serde(default)]
    ui_context: UiContext,
    client_request_id: String,
    #[serde(default)]
    image_ids: Vec<String>,
    include_logs: bool,
}

#[derive(Debug)]
struct Validated {
    kind: String,
    message: String,
    client_request_id: String,
}

fn validate(input: &FeedbackInput) -> Result<Validated, FeedbackError> {
    if !["bug", "idea", "other"].contains(&input.kind.as_str()) {
        return Err(invalid_issue("反馈类型无效", "kind", json!({})));
    }
    let message = input.message.trim();
    if message.is_empty() || message.chars().count() > MESSAGE_LIMIT {
        return Err(invalid_issue(
            &format!("反馈内容需要 1 至 {MESSAGE_LIMIT} 字"),
            "message-length",
            json!({"min":1,"max":MESSAGE_LIMIT}),
        ));
    }
    if !is_token_like(&input.client_request_id, 16, 80) {
        return Err(invalid_issue("反馈请求 ID 无效", "request-id", json!({})));
    }
    if input.image_ids.len() > IMAGE_LIMIT {
        return Err(invalid_issue(
            &format!("最多附带 {IMAGE_LIMIT} 张截图"),
            "image-count",
            json!({"count": IMAGE_LIMIT}),
        ));
    }
    Ok(Validated {
        kind: input.kind.clone(),
        message: message.to_string(),
        client_request_id: input.client_request_id.clone(),
    })
}

/// 只认文件头魔数，与服务端一致；返回 (MIME, 扩展名)
fn image_mime(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", "webp"));
    }
    if bytes.len() >= 4 && bytes[0] == 0x89 && &bytes[1..4] == b"PNG" {
        return Some(("image/png", "png"));
    }
    if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        return Some(("image/jpeg", "jpg"));
    }
    None
}

type Attachment = (Vec<u8>, &'static str, &'static str);

fn collect_images(ids: &[String]) -> Result<Vec<Attachment>, FeedbackError> {
    let store = images();
    ids.iter()
        .map(|id| {
            let bytes = store.get(id).ok_or_else(|| {
                invalid_issue("截图数据缺失，请重新选择图片", "image-missing", json!({}))
            })?;
            let (mime, extension) = image_mime(bytes).ok_or_else(|| {
                invalid_issue("截图只支持 PNG、JPEG 或 WebP", "image-type", json!({}))
            })?;
            Ok((bytes.clone(), mime, extension))
        })
        .collect()
}

fn build_context(app: &AppHandle, ui: &UiContext) -> Value {
    let platform = match crate::plugin_center::platform() {
        "unknown" => std::env::consts::OS,
        platform => platform,
    };
    let mut context = json!({
        "appVersion": app.package_info().version.to_string(),
        "platform": platform,
        "arch": std::env::consts::ARCH,
    });
    for (key, value) in [
        ("osVersion", &ui.os_version),
        ("theme", &ui.theme),
        ("locale", &ui.locale),
    ] {
        if let Some(value) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            context[key] = json!(value);
        }
    }
    context
}

fn http_client() -> Result<reqwest::Client, FeedbackError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(SUBMIT_TIMEOUT)
        .build()
        .map_err(|_| error(0, "NETWORK_ERROR", "无法创建网络连接"))
}

fn visitor_path(app: &AppHandle) -> Result<PathBuf, FeedbackError> {
    crate::setting::resolve_app_dir(app)
        .map(|dir| dir.join(VISITOR_FILE))
        .map_err(|reason| error(500, "STORAGE_ERROR", &reason))
}

fn saved_visitor(file: &Path, origin: &str) -> Option<String> {
    let saved: Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    let token = saved["token"].as_str()?;
    (saved["origin"] == origin && is_token_like(token, 64, 128)).then(|| token.to_string())
}

/// 原子写入且仅本用户可读：先写临时文件再 rename
fn write_private(file: &Path, payload: &str) -> Result<(), String> {
    let parent = file.parent().ok_or("文件路径无效")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut handle = options.open(&temporary).map_err(|e| e.to_string())?;
    let written = handle
        .write_all(payload.as_bytes())
        .and_then(|()| handle.sync_all())
        .and_then(|()| fs::rename(&temporary, file));
    if let Err(reason) = written {
        let _ = fs::remove_file(&temporary);
        return Err(reason.to_string());
    }
    Ok(())
}

/// 安装级匿名凭证只保存在应用私有目录
fn save_visitor(file: &Path, origin: &str, token: &str) -> Result<(), String> {
    write_private(
        file,
        &json!({ "origin": origin, "token": token }).to_string(),
    )
}

async fn ensure_visitor_token(
    client: &reqwest::Client,
    origin: &Url,
    file: &Path,
) -> Result<String, TransportFailure> {
    let origin_name = origin.origin().ascii_serialization();
    if let Some(token) = saved_visitor(file, &origin_name) {
        return Ok(token);
    }
    let url = origin
        .join("/v1/visitor-session")
        .map_err(|_| TransportFailure {
            message: "匿名身份地址无效".into(),
            code: Some("FEEDBACK_ADDRESS_INVALID"),
        })?;
    let response = client
        .post(url)
        .header("X-Tau-Visitor", "1")
        .timeout(VISITOR_TIMEOUT)
        .json(&json!({ "client": "mobile" }))
        .send()
        .await
        .map_err(|_| TransportFailure {
            message: OFFLINE_MESSAGE.into(),
            code: Some("FEEDBACK_NETWORK_UNAVAILABLE"),
        })?;
    let status = response.status();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    let token = body["data"]["token"].as_str().unwrap_or_default();
    if !status.is_success() || !is_token_like(token, 64, 128) {
        let message = body["error"]["message"].as_str();
        return Err(TransportFailure {
            message: message
                .map(str::to_string)
                .unwrap_or_else(|| format!("匿名身份申请失败（{}）", status.as_u16())),
            code: if message.is_none() {
                Some("FEEDBACK_VISITOR_UNAVAILABLE")
            } else {
                None
            },
        });
    }
    save_visitor(file, &origin_name, token).map_err(TransportFailure::raw)?;
    Ok(token.to_string())
}

fn failure(reason: &str, message: &str) -> Value {
    json!({ "ok": false, "reason": reason, "message": message })
}

fn failure_response(status: u16, body: &Value) -> Value {
    let reason = match status {
        429 => "limit",
        400 | 413 => "invalid",
        403 => "forbidden",
        _ => "server",
    };
    let fallback = format!("反馈服务暂时不可用（{status}）");
    let message = body["error"]["message"].as_str();
    let mut result = failure(reason, message.unwrap_or(&fallback));
    if message.is_none() {
        result["code"] = json!("FEEDBACK_SERVICE_UNAVAILABLE");
        result["params"] = json!({"status": status});
    }
    result
}

/// 服务端状态码归类：前端据 reason 决定文案与是否允许原样重试
fn read_response(status: u16, body: &Value) -> Value {
    if (200..300).contains(&status) {
        if let Some(id) = body["data"]["id"].as_str() {
            return json!({ "ok": true, "id": id });
        }
    }
    failure_response(status, body)
}

/// 回复成功时带回这条反馈的最新状态；2xx 但数据不合规约同样按失败处理
fn read_reply_response(status: u16, body: &Value) -> Value {
    if (200..300).contains(&status)
        && serde_json::from_value::<MineItem>(body["data"].clone()).is_ok()
    {
        return json!({ "ok": true, "item": body["data"] });
    }
    failure_response(status, body)
}

#[derive(Debug)]
struct TransportFailure {
    message: String,
    code: Option<&'static str>,
}

impl TransportFailure {
    fn raw(message: String) -> Self {
        Self {
            message,
            code: None,
        }
    }
}

/// 提交与回复共用同一套字段：meta + image×N + log
fn feedback_form(
    meta: Value,
    images: Vec<Attachment>,
    log: Option<Vec<u8>>,
) -> Result<Form, TransportFailure> {
    let mut form = Form::new().text("meta", meta.to_string());
    for (bytes, mime, extension) in images {
        let part = Part::bytes(bytes)
            .file_name(format!("screenshot.{extension}"))
            .mime_str(mime)
            .map_err(|e| TransportFailure::raw(e.to_string()))?;
        form = form.part("image", part);
    }
    if let Some(bytes) = log {
        let part = Part::bytes(bytes)
            .file_name("app.log.gz")
            .mime_str("application/gzip")
            .map_err(|e| TransportFailure::raw(e.to_string()))?;
        form = form.part("log", part);
    }
    Ok(form)
}

async fn post_form(
    client: &reqwest::Client,
    url: Url,
    token: &str,
    form: Form,
    read: fn(u16, &Value) -> Value,
) -> Result<Value, TransportFailure> {
    let response = client
        .post(url)
        .bearer_auth(token)
        .header("X-Tau-Visitor", "1")
        .multipart(form)
        .send()
        .await
        .map_err(|_| TransportFailure {
            message: OFFLINE_MESSAGE.into(),
            code: Some("FEEDBACK_NETWORK_UNAVAILABLE"),
        })?;
    let status = response.status().as_u16();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    Ok(read(status, &body))
}

async fn post_feedback(
    client: &reqwest::Client,
    origin: &Url,
    token: &str,
    meta: Value,
    images: Vec<Attachment>,
    log: Option<Vec<u8>>,
) -> Result<Value, TransportFailure> {
    let url = origin
        .join("/v1/app-feedback")
        .map_err(|_| TransportFailure {
            message: "反馈地址无效".into(),
            code: Some("FEEDBACK_ADDRESS_INVALID"),
        })?;
    post_form(
        client,
        url,
        token,
        feedback_form(meta, images, log)?,
        read_response,
    )
    .await
}

async fn post_reply(
    client: &reqwest::Client,
    origin: &Url,
    token: &str,
    feedback_id: &str,
    meta: Value,
    images: Vec<Attachment>,
    log: Option<Vec<u8>>,
) -> Result<Value, TransportFailure> {
    let url = origin
        .join(&format!("/v1/app-feedback/{feedback_id}/replies"))
        .map_err(|_| TransportFailure {
            message: "反馈地址无效".into(),
            code: Some("FEEDBACK_ADDRESS_INVALID"),
        })?;
    post_form(
        client,
        url,
        token,
        feedback_form(meta, images, log)?,
        read_reply_response,
    )
    .await
}

/// 勾选日志时的收集与大小校验（提交与回复相同）
fn collect_log(include: bool) -> Result<Option<Vec<u8>>, FeedbackError> {
    let log = include.then(crate::logger::collect_feedback_log);
    if log
        .as_ref()
        .is_some_and(|bytes| bytes.len() > LOG_BYTES_LIMIT)
    {
        let mut issue = error(413, "UPLOAD_TOO_LARGE", "日志过大，请取消勾选后再发送");
        issue.params = Some(json!({"issue":"log-size","limitBytes":LOG_BYTES_LIMIT}));
        return Err(issue);
    }
    Ok(log)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[tauri::command]
pub async fn app_feedback_submit(
    app: AppHandle,
    input: FeedbackInput,
) -> Result<Value, FeedbackError> {
    let validated = validate(&input)?;
    let attachments = collect_images(&input.image_ids)?;
    let log = collect_log(input.include_logs)?;
    let origin = crate::plugin_center::center_origin()?;
    let visitor_file = visitor_path(&app)?;
    let client = http_client()?;
    let context = input
        .include_context
        .then(|| build_context(&app, &input.ui_context));
    let meta = json!({
        "kind": validated.kind,
        "message": validated.message,
        "contact": null,
        "context": context,
        "clientRequestId": validated.client_request_id,
    });
    let outcome = async {
        let token = ensure_visitor_token(&client, &origin, &visitor_file).await?;
        post_feedback(&client, &origin, &token, meta, attachments, log).await
    }
    .await;
    let result = outcome.unwrap_or_else(|issue| {
        let mut result = failure("network", &issue.message);
        if let Some(code) = issue.code {
            result["code"] = json!(code);
        }
        result
    });
    if result["ok"] == true {
        images().retain(|id, _| !input.image_ids.contains(id));
        // 刚提交的反馈要等下一次增量才会出现在列表里，先记下来才有资格轮询
        let id = result["id"].as_str().unwrap_or("");
        if let Err(reason) = note_submitted(&app, id) {
            crate::logger::warn(format!("[feedback] 登记已提交反馈失败: {reason}"));
        }
        crate::logger::info(format!(
            "[feedback] 已提交 id={} kind={} images={} logs={}",
            result["id"].as_str().unwrap_or(""),
            validated.kind,
            input.image_ids.len(),
            input.include_logs
        ));
    } else {
        crate::logger::warn(format!(
            "[feedback] 提交失败 reason={} message={}",
            result["reason"].as_str().unwrap_or(""),
            result["message"].as_str().unwrap_or("")
        ));
    }
    Ok(result)
}

// ─── 我的反馈：收件箱缓存、增量拉取与回复 ─────────────────────────

/// 反馈者看到的对外状态；内部状态只有管理员可见
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PublicStatus {
    Received,
    Doing,
    WaitingUser,
    Done,
}

impl<'de> Deserialize<'de> for PublicStatus {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = Value::deserialize(deserializer)?;
        // 服务端以后新增的状态按「已收到」处理：旧版客户端的同步不至于整页解析失败
        Ok(match raw.as_str() {
            Some("doing") => Self::Doing,
            Some("waiting_user") => Self::WaitingUser,
            Some("done") => Self::Done,
            _ => Self::Received,
        })
    }
}

impl PublicStatus {
    /// 变为这两个状态才提醒用户
    fn notice_kind(self) -> Option<&'static str> {
        match self {
            Self::WaitingUser => Some("waiting_user"),
            Self::Done => Some("done"),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyAttachment {
    pub id: String,
    pub kind: String,
    pub mime: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackReply {
    pub id: String,
    /// staff | user
    pub author: String,
    pub body: String,
    /// 开发者请求补充时希望附带的内容（image / log / perf）
    #[serde(default)]
    pub requests: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<ReplyAttachment>,
    pub created_at: String,
}

/// 反馈者自己能看到的一条反馈：不含联系方式、环境与内部状态
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MineItem {
    pub id: String,
    pub kind: String,
    pub message: String,
    #[serde(default)]
    pub image_count: u32,
    pub status: PublicStatus,
    #[serde(default)]
    pub replies: Vec<FeedbackReply>,
    pub created_at: String,
    pub public_updated_at: String,
}

/// 需要提醒用户的变化：reply | waiting_user | done
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub feedback_id: String,
    pub kind: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxPage {
    pub items: Vec<MineItem>,
    pub server_time: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct InboxState {
    revision: u64,
    /// 下次增量拉取的 since；None 表示从未全量拉过
    since: Option<String>,
    /// 本机提交过但还没在服务端列表里出现过的反馈
    known: Vec<String>,
    items: Vec<MineItem>,
    /// 反馈 ID → 用户最后看过的 publicUpdatedAt
    seen: BTreeMap<String, String>,
    last_synced_at: Option<i64>,
}

fn staff_replies(item: &MineItem) -> usize {
    item.replies
        .iter()
        .filter(|reply| reply.author == "staff")
        .count()
}

fn is_unread(state: &InboxState, item: &MineItem) -> bool {
    state
        .seen
        .get(&item.id)
        .is_some_and(|seen| seen < &item.public_updated_at)
}

/// 整条替换地并入一页反馈，返回需要提醒的变化：对外状态变为等待补充或已处理，或开发者有新回复
fn merge_page(
    state: &mut InboxState,
    items: Vec<MineItem>,
    server_time: &str,
    initial: bool,
    now: i64,
) -> Vec<Notice> {
    let mut merged: BTreeMap<String, MineItem> = std::mem::take(&mut state.items)
        .into_iter()
        .map(|item| (item.id.clone(), item))
        .collect();
    let mut notices = Vec::new();
    for item in items {
        let before = merged.get(&item.id).cloned();
        // 后到的旧版本不回退：请求在锁外发出，并发同步时较晚返回的那一份可能落后于已并入的
        if before
            .as_ref()
            .is_some_and(|before| before.public_updated_at > item.public_updated_at)
        {
            continue;
        }
        merged.insert(item.id.clone(), item.clone());
        let history = initial && !state.known.contains(&item.id);
        if before.is_none() {
            state.seen.entry(item.id.clone()).or_insert_with(|| {
                if history {
                    item.public_updated_at.clone()
                } else {
                    item.created_at.clone()
                }
            });
        }
        if history
            || before
                .as_ref()
                .is_some_and(|before| before.public_updated_at == item.public_updated_at)
        {
            continue;
        }
        let staff_before = before.as_ref().map(staff_replies).unwrap_or(0);
        let staff_now = staff_replies(&item);
        let status_changed =
            before.as_ref().map_or(PublicStatus::Received, |v| v.status) != item.status;
        let users_before = before.as_ref().map_or(0, |before| {
            before
                .replies
                .iter()
                .filter(|reply| reply.author == "user")
                .count()
        });
        let users: Vec<_> = item
            .replies
            .iter()
            .filter(|reply| reply.author == "user")
            .collect();
        let own_update = users.len() > users_before
            && users
                .last()
                .is_some_and(|reply| reply.created_at == item.public_updated_at)
            && staff_now == staff_before
            && (!status_changed
                || (item.status == PublicStatus::Received
                    && before.as_ref().is_some_and(|before| {
                        matches!(
                            before.status,
                            PublicStatus::WaitingUser | PublicStatus::Done
                        )
                    })));
        // 回执丢失后由轮询找回的用户回复不制造未读，已有的开发者未读仍保留。
        if own_update
            && before
                .as_ref()
                .is_none_or(|before| !is_unread(state, before))
        {
            state
                .seen
                .insert(item.id.clone(), item.public_updated_at.clone());
        }
        let status_notice = status_changed.then(|| item.status.notice_kind()).flatten();
        let kind = match status_notice {
            Some(kind) => Some(kind),
            None if staff_now > staff_before => Some("reply"),
            None => None,
        };
        if let Some(kind) = kind {
            notices.push(Notice {
                feedback_id: item.id.clone(),
                kind: kind.into(),
                message: item.message.clone(),
            });
        }
    }
    let mut items: Vec<MineItem> = merged.into_values().collect();
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let listed: BTreeSet<String> = items.iter().map(|item| item.id.clone()).collect();
    state.known.retain(|id| !listed.contains(id));
    state.items = items;
    state.since = Some(server_time.to_string());
    state.last_synced_at = Some(now);
    notices
}

/// 拉满一页（带 since 时）以最后一条的 publicUpdatedAt 续拉；首次全量只有最新的一页
fn next_cursor(full_pull: bool, page: &InboxPage) -> Option<String> {
    if full_pull || page.items.len() < INBOX_PAGE {
        return None;
    }
    page.items.last().map(|item| item.public_updated_at.clone())
}

/// 逐页拉取；任一页失败即停，带上已经拉到的页。complete 表示这次拉取是否完整
async fn fetch_pages<'a>(
    since: Option<String>,
    mut fetch: impl FnMut(Option<String>) -> BoxFuture<'a, Option<InboxPage>>,
) -> (Vec<InboxPage>, bool) {
    let full_pull = since.is_none();
    let mut cursor = since;
    let mut pages = Vec::new();
    loop {
        let Some(page) = fetch(cursor.clone()).await else {
            return (pages, false);
        };
        let next = next_cursor(full_pull, &page);
        pages.push(page);
        let Some(next) = next else {
            return (pages, true);
        };
        cursor = Some(next);
    }
}

/// 依次并入拉到的页；没拉完时保留已并入的部分，但轮询时钟不动，下次到点重试
fn apply_pages(
    state: &mut InboxState,
    pages: Vec<InboxPage>,
    complete: bool,
    now: i64,
) -> Vec<Notice> {
    let clock = state.last_synced_at;
    let full_pull = state.since.is_none();
    let last_merged = pages
        .last()
        .and_then(|page| page.items.last())
        .map(|item| item.public_updated_at.clone());
    let mut initial = full_pull;
    let mut notices = Vec::new();
    for page in pages {
        notices.extend(merge_page(
            state,
            page.items,
            &page.server_time,
            initial,
            now,
        ));
        initial = false;
    }
    if !complete {
        state.last_synced_at = clock;
        // 游标停在最后一条已并入的条目上：失败那页之后的变更下次从这里继续，
        // 不会因为更新时间早于上一页的 serverTime 被跳过
        if !full_pull {
            if let Some(last) = last_merged {
                state.since = Some(last);
            }
        }
    }
    notices
}

/// 回复成功后并入服务端返回的条目并标为已读：自己的回复不算未读，也不改变拉取游标与轮询时钟
fn apply_own_reply(state: &mut InboxState, item: MineItem, now: i64) {
    let since = state.since.take();
    let clock = state.last_synced_at;
    merge_page(
        state,
        vec![item.clone()],
        since.as_deref().unwrap_or(""),
        false,
        now,
    );
    state.since = since;
    state.last_synced_at = clock;
    // 已读以本地保留的最新版本为准（并入的条目可能比缓存的旧）
    if let Some(latest) = state.items.iter().find(|entry| entry.id == item.id) {
        let updated_at = latest.public_updated_at.clone();
        state.seen.insert(item.id.clone(), updated_at);
    }
}

fn epoch_ms(value: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.timestamp_millis())
}

/// 只在还有可能收到回复时轮询：刚提交、未结束，或已处理未满 30 天
fn should_poll(state: &InboxState, now: i64) -> bool {
    if !state.known.is_empty() {
        return true;
    }
    state.items.iter().any(|item| {
        item.status != PublicStatus::Done
            || epoch_ms(&item.public_updated_at).is_some_and(|at| now - at < DONE_QUIET_MS)
    })
}

/// 打开对话即标为已读；返回是否有变化
fn mark_seen(state: &mut InboxState, feedback_id: &str) -> bool {
    match state.items.iter().find(|item| item.id == feedback_id) {
        Some(item) if is_unread(state, item) => {
            let updated_at = item.public_updated_at.clone();
            state.seen.insert(feedback_id.to_string(), updated_at);
            true
        }
        _ => false,
    }
}

/// 收件箱的读改写串行执行；文件即事实来源，每次整份加载
static INBOX: Mutex<()> = Mutex::new(());

fn inbox_path(app: &AppHandle) -> Result<PathBuf, FeedbackError> {
    crate::setting::resolve_app_dir(app)
        .map(|dir| dir.join(INBOX_FILE))
        .map_err(|reason| error(500, "STORAGE_ERROR", &reason))
}

fn load_inbox(file: &Path) -> InboxState {
    fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn with_inbox<T>(file: &Path, read: impl FnOnce(&InboxState) -> T) -> T {
    let _guard = INBOX.lock().unwrap_or_else(PoisonError::into_inner);
    read(&load_inbox(file))
}

/// 闭包返回值随写盘结果一并返回
fn update_inbox<T>(
    file: &Path,
    change: impl FnOnce(&mut InboxState) -> T,
) -> Result<T, FeedbackError> {
    let _guard = INBOX.lock().unwrap_or_else(PoisonError::into_inner);
    let mut state = load_inbox(file);
    state.revision += 1;
    let outcome = change(&mut state);
    let payload = serde_json::to_string(&state)
        .map_err(|reason| error(500, "STORAGE_ERROR", &reason.to_string()))?;
    write_private(file, &payload).map_err(|reason| error(500, "STORAGE_ERROR", &reason))?;
    Ok(outcome)
}

fn note_submitted(app: &AppHandle, id: &str) -> Result<(), String> {
    let file = inbox_path(app).map_err(|issue| issue.message)?;
    update_inbox(&file, |state| {
        if !id.is_empty() && !state.known.iter().any(|known| known == id) {
            state.known.push(id.to_string());
        }
    })
    .map_err(|issue| issue.message)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotItem<'a> {
    #[serde(flatten)]
    item: &'a MineItem,
    unread: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot<'a> {
    revision: u64,
    items: Vec<SnapshotItem<'a>>,
    /// 最近一次成功拉取的本机时间（毫秒）；从未拉取为 null
    last_synced_at: Option<i64>,
}

fn snapshot_value(state: &InboxState) -> Value {
    let items = state
        .items
        .iter()
        .map(|item| SnapshotItem {
            item,
            unread: is_unread(state, item),
        })
        .collect();
    serde_json::to_value(Snapshot {
        revision: state.revision,
        items,
        last_synced_at: state.last_synced_at,
    })
    .unwrap_or(Value::Null)
}

async fn get_inbox(
    client: &reqwest::Client,
    origin: &Url,
    token: &str,
    since: Option<String>,
) -> Option<InboxPage> {
    let mut url = origin.join("/v1/app-feedback/mine").ok()?;
    if let Some(since) = &since {
        url.query_pairs_mut().append_pair("since", since);
    }
    let response = client
        .get(url)
        .bearer_auth(token)
        .header("X-Tau-Visitor", "1")
        .timeout(INBOX_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: Value = response.json().await.ok()?;
    serde_json::from_value::<InboxPage>(body.get("data")?.clone()).ok()
}

/// 本机缓存的收件箱快照：启动时先读缓存，红点与列表不必等网络
#[tauri::command]
pub async fn app_feedback_inbox(app: AppHandle) -> Result<Value, FeedbackError> {
    let file = inbox_path(&app)?;
    Ok(with_inbox(&file, snapshot_value))
}

/// 按协议时机拉取收件箱。reason 为 "open"（打开「我的反馈」）时只需距上次成功拉取一分钟，
/// 其余（回到前台）需一小时；只有存在未结束的反馈才请求。
/// 返回本地快照、这次拉取产生的提醒与是否完整拉取成功；拉取失败不打扰用户。
#[tauri::command]
pub async fn app_feedback_inbox_sync(
    app: AppHandle,
    reason: Option<String>,
) -> Result<Value, FeedbackError> {
    let file = inbox_path(&app)?;
    let now = now_ms();
    let since = with_inbox(&file, |state| {
        let interval = if reason.as_deref() == Some("open") {
            OPEN_INTERVAL_MS
        } else {
            FOREGROUND_INTERVAL_MS
        };
        let due = state.last_synced_at.is_none_or(|at| now - at >= interval);
        (should_poll(state, now) && due).then(|| state.since.clone())
    });
    let Some(since) = since else {
        let snapshot = with_inbox(&file, snapshot_value);
        return Ok(json!({ "snapshot": snapshot, "notices": [], "synced": false }));
    };
    let origin = crate::plugin_center::center_origin()?;
    let visitor_file = visitor_path(&app)?;
    let client = http_client()?;
    let token = ensure_visitor_token(&client, &origin, &visitor_file).await;
    let (pages, complete) = match token {
        Ok(token) => {
            let client = &client;
            let origin = &origin;
            let token = &token;
            fetch_pages(since, move |cursor| {
                Box::pin(get_inbox(client, origin, token, cursor))
            })
            .await
        }
        Err(_) => (Vec::new(), false),
    };
    let (notices, snapshot) = update_inbox(&file, |state| {
        let notices = apply_pages(state, pages, complete, now);
        (notices, snapshot_value(state))
    })?;
    crate::logger::info(format!(
        "[feedback] 收件箱同步 complete={complete} notices={}",
        notices.len()
    ));
    Ok(json!({ "snapshot": snapshot, "notices": notices, "synced": complete }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplyInput {
    feedback_id: String,
    body: String,
    client_request_id: String,
    #[serde(default)]
    image_ids: Vec<String>,
    include_logs: bool,
}

#[derive(Debug)]
struct ValidatedReply<'a> {
    feedback_id: &'a str,
    body: String,
    client_request_id: String,
}

fn validate_reply(input: &ReplyInput) -> Result<ValidatedReply<'_>, FeedbackError> {
    if !is_token_like(&input.feedback_id, 1, 80) {
        return Err(invalid_issue("反馈请求 ID 无效", "request-id", json!({})));
    }
    let body = input.body.trim();
    if body.chars().count() > REPLY_LIMIT {
        return Err(invalid_issue(
            &format!("回复需要不超过 {REPLY_LIMIT} 字"),
            "reply-length",
            json!({"max": REPLY_LIMIT}),
        ));
    }
    if body.is_empty() && input.image_ids.is_empty() && !input.include_logs {
        return Err(invalid("回复需要文字或附件"));
    }
    if input.image_ids.len() > IMAGE_LIMIT {
        return Err(invalid_issue(
            &format!("最多附带 {IMAGE_LIMIT} 张截图"),
            "image-count",
            json!({"count": IMAGE_LIMIT}),
        ));
    }
    if !is_token_like(&input.client_request_id, 16, 80) {
        return Err(invalid_issue("回复请求 ID 无效", "request-id", json!({})));
    }
    Ok(ValidatedReply {
        feedback_id: &input.feedback_id,
        body: body.to_string(),
        client_request_id: input.client_request_id.clone(),
    })
}

/// 对自己的反馈追加回复（可带截图与日志），成功后把返回的条目并入收件箱并标为已读
#[tauri::command]
pub async fn app_feedback_reply(app: AppHandle, input: ReplyInput) -> Result<Value, FeedbackError> {
    let validated = validate_reply(&input)?;
    let attachments = collect_images(&input.image_ids)?;
    let log = collect_log(input.include_logs)?;
    let origin = crate::plugin_center::center_origin()?;
    let visitor_file = visitor_path(&app)?;
    let client = http_client()?;
    let meta = json!({
        "body": validated.body,
        "clientRequestId": validated.client_request_id,
    });
    let outcome = async {
        let token = ensure_visitor_token(&client, &origin, &visitor_file).await?;
        post_reply(
            &client,
            &origin,
            &token,
            validated.feedback_id,
            meta,
            attachments,
            log,
        )
        .await
    }
    .await;
    let result = outcome.unwrap_or_else(|issue| {
        let mut result = failure("network", &issue.message);
        if let Some(code) = issue.code {
            result["code"] = json!(code);
        }
        result
    });
    if result["ok"] == true {
        let item = serde_json::from_value::<MineItem>(result["item"].clone()).map_err(|_| {
            error(
                502,
                "FEEDBACK_SERVICE_UNAVAILABLE",
                "反馈服务暂时不可用（502）",
            )
        })?;
        images().retain(|id, _| !input.image_ids.contains(id));
        // 回复已经写进服务端：收件箱落盘失败只记日志，不让界面误报回复失败
        let merged = inbox_path(&app)
            .and_then(|file| update_inbox(&file, |state| apply_own_reply(state, item, now_ms())));
        if let Err(issue) = merged {
            crate::logger::warn(format!(
                "[feedback] 回复已发送，但收件箱落盘失败: {}",
                issue.message
            ));
        }
        crate::logger::info(format!("[feedback] 已回复 id={}", validated.feedback_id));
    } else {
        crate::logger::warn(format!(
            "[feedback] 回复失败 reason={} message={}",
            result["reason"].as_str().unwrap_or(""),
            result["message"].as_str().unwrap_or("")
        ));
    }
    Ok(result)
}

#[tauri::command]
pub async fn app_feedback_mark_seen(
    app: AppHandle,
    feedback_id: String,
) -> Result<Value, FeedbackError> {
    let file = inbox_path(&app)?;
    update_inbox(&file, |state| {
        mark_seen(state, &feedback_id);
        snapshot_value(state)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};

    fn temp_file() -> PathBuf {
        std::env::temp_dir().join(format!(
            "tau-feedback-{}/visitor.json",
            uuid::Uuid::new_v4()
        ))
    }

    fn input(message: &str) -> FeedbackInput {
        FeedbackInput {
            kind: "bug".into(),
            message: message.into(),
            include_context: true,
            ui_context: UiContext::default(),
            client_request_id: "a".repeat(32),
            image_ids: Vec::new(),
            include_logs: false,
        }
    }

    /// 读完整请求：先到头部结束，再按 Content-Length 补齐正文
    fn read_request(stream: &mut TcpStream) -> (String, Vec<u8>) {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 8192];
        let header_end = loop {
            let read = stream.read(&mut chunk).unwrap();
            assert!(read > 0, "连接提前关闭");
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(position) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                break position + 4;
            }
        };
        let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
        let length = head
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .map(|value| value.trim().parse::<usize>().unwrap())
            })
            .unwrap_or(0);
        while buffer.len() < header_end + length {
            let read = stream.read(&mut chunk).unwrap();
            assert!(read > 0, "正文不完整");
            buffer.extend_from_slice(&chunk[..read]);
        }
        (head, buffer[header_end..header_end + length].to_vec())
    }

    fn respond(stream: &mut TcpStream, status: &str, body: &str) {
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).unwrap();
    }

    fn local_origin(listener: &TcpListener) -> Url {
        crate::plugin_center::validate_origin(
            &format!("http://{}", listener.local_addr().unwrap()),
            true,
        )
        .unwrap()
    }

    #[test]
    fn validates_fields_like_the_server() {
        assert!(validate(&input("有个问题")).is_ok());
        assert_eq!(validate(&input("   ")).unwrap_err().code, "INVALID_INPUT");
        assert!(validate(&input(&"字".repeat(MESSAGE_LIMIT + 1))).is_err());
        let mut bad_kind = input("x");
        bad_kind.kind = "praise".into();
        assert!(validate(&bad_kind).is_err());
        let mut bad_request = input("x");
        bad_request.client_request_id = "short".into();
        assert!(validate(&bad_request).is_err());
        let mut too_many = input("x");
        too_many.image_ids = vec!["a".into(), "b".into(), "c".into(), "d".into()];
        assert!(too_many.image_ids.len() > IMAGE_LIMIT && validate(&too_many).is_err());
    }

    #[test]
    fn detects_image_type_by_magic_bytes() {
        assert_eq!(
            image_mime(b"\x89PNG\r\n\x1a\n").map(|v| v.0),
            Some("image/png")
        );
        assert_eq!(image_mime(b"\xff\xd8\xff\xe0").map(|v| v.1), Some("jpg"));
        assert_eq!(
            image_mime(b"RIFF\0\0\0\0WEBPVP8 ").map(|v| v.0),
            Some("image/webp")
        );
        assert_eq!(image_mime(b"<svg"), None);
    }

    #[test]
    fn stages_images_in_order_and_enforces_limits() {
        images().clear();
        let id = format!("img-{}", uuid::Uuid::new_v4().simple());
        let png = STANDARD.encode(b"\x89PNG\r\n\x1a\n");
        assert_eq!(
            app_feedback_image_write(id.clone(), 0, png.clone()).unwrap(),
            8
        );
        assert_eq!(
            app_feedback_image_write(id.clone(), 8, STANDARD.encode(b"tail")).unwrap(),
            12
        );
        // 乱序写入丢弃该图
        assert!(app_feedback_image_write(id.clone(), 4, png.clone()).is_err());
        assert!(images().get(&id).is_none());
        assert!(app_feedback_image_write("bad id".into(), 0, png.clone()).is_err());
        assert!(app_feedback_image_write(id.clone(), 0, "***".into()).is_err());
        // 超过单张上限
        app_feedback_image_write(id.clone(), 0, png.clone()).unwrap();
        let oversized = STANDARD.encode(vec![0u8; IMAGE_BYTES_LIMIT]);
        assert_eq!(
            app_feedback_image_write(id.clone(), 8, oversized)
                .unwrap_err()
                .code,
            "UPLOAD_TOO_LARGE"
        );
        // 暂存区总量有上限（反馈草稿与回复草稿合计）
        for index in 0..STAGED_IMAGE_LIMIT {
            app_feedback_image_write(format!("slot-{index}"), 0, png.clone()).unwrap();
        }
        assert!(app_feedback_image_write("slot-extra".into(), 0, png.clone()).is_err());
        app_feedback_image_discard("slot-0".into());
        assert!(app_feedback_image_write("slot-extra".into(), 0, png).is_ok());
        images().clear();
    }

    #[test]
    fn maps_status_codes_to_retry_reasons() {
        let ok = read_response(200, &json!({"data":{"id":"fb-1"}}));
        assert_eq!(ok, json!({"ok":true,"id":"fb-1"}));
        assert_eq!(
            read_response(429, &json!({"error":{"message":"今天已经发了不少反馈"}}))["reason"],
            "limit"
        );
        assert_eq!(read_response(413, &Value::Null)["reason"], "invalid");
        assert_eq!(read_response(403, &Value::Null)["reason"], "forbidden");
        let server = read_response(500, &Value::Null);
        assert_eq!(server["reason"], "server");
        assert_eq!(server["message"], "反馈服务暂时不可用（500）");
        // 2xx 但没有 id 也按失败处理
        assert_eq!(read_response(200, &json!({"data":{}}))["ok"], false);
    }

    #[tokio::test]
    async fn requests_visitor_once_and_reuses_saved_token() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = local_origin(&listener);
        let token = "t".repeat(64);
        let expected = token.clone();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let (head, body) = read_request(&mut stream);
            assert!(head.starts_with("POST /v1/visitor-session "));
            assert!(head.to_ascii_lowercase().contains("x-tau-visitor: 1"));
            assert!(!head.to_ascii_lowercase().contains("\norigin:"));
            assert_eq!(
                serde_json::from_slice::<Value>(&body).unwrap(),
                json!({"client":"mobile"})
            );
            respond(
                &mut stream,
                "200 OK",
                &json!({"data":{"visitorId":"v1","token":expected}}).to_string(),
            );
        });
        let file = temp_file();
        let client = http_client().unwrap();
        let first = ensure_visitor_token(&client, &origin, &file).await.unwrap();
        thread.join().unwrap();
        assert_eq!(first, token);
        let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["origin"], origin.origin().ascii_serialization());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // 监听已关闭，第二次只能来自本地文件
        let second = ensure_visitor_token(&client, &origin, &file).await.unwrap();
        assert_eq!(second, token);
        // 不同来源的凭证不复用
        let other = Url::parse("https://other.example/").unwrap();
        assert!(saved_visitor(&file, &other.origin().ascii_serialization()).is_none());
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[tokio::test]
    async fn rejects_visitor_without_valid_token() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = local_origin(&listener);
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read_request(&mut stream);
            respond(
                &mut stream,
                "400 Bad Request",
                r#"{"error":{"code":"INVALID_INPUT","message":"匿名会话客户端类型无效"}}"#,
            );
        });
        let file = temp_file();
        let result = ensure_visitor_token(&http_client().unwrap(), &origin, &file).await;
        thread.join().unwrap();
        assert_eq!(result.unwrap_err().message, "匿名会话客户端类型无效");
        assert!(!file.exists());
    }

    #[tokio::test]
    async fn posts_multipart_with_meta_images_and_gzip_log() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = local_origin(&listener);
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let (head, body) = read_request(&mut stream);
            let lower = head.to_ascii_lowercase();
            assert!(head.starts_with("POST /v1/app-feedback "));
            assert!(lower.contains(&format!("authorization: bearer {}", "t".repeat(64))));
            assert!(lower.contains("x-tau-visitor: 1"));
            assert!(lower.contains("content-type: multipart/form-data; boundary="));
            let text = String::from_utf8_lossy(&body);
            assert!(text.contains("name=\"meta\""));
            assert!(text.contains(r#""kind":"bug""#));
            assert!(text.contains(r#""clientRequestId":"#));
            assert!(text.contains("name=\"image\"; filename=\"screenshot.png\""));
            assert!(text.contains("Content-Type: image/png"));
            assert!(text.contains("name=\"log\"; filename=\"app.log.gz\""));
            assert!(text.contains("Content-Type: application/gzip"));
            // gzip 魔数紧跟 log 部分的空行之后
            let log_start = body
                .windows(b"application/gzip\r\n\r\n".len())
                .position(|w| w == b"application/gzip\r\n\r\n")
                .unwrap()
                + b"application/gzip\r\n\r\n".len();
            assert_eq!(&body[log_start..log_start + 2], &[0x1f, 0x8b]);
            respond(
                &mut stream,
                "200 OK",
                r#"{"data":{"id":"fb-42","createdAt":"2026-10-26T00:00:00.000Z"}}"#,
            );
        });
        let meta = json!({"kind":"bug","message":"hi","contact":null,"context":null,"clientRequestId":"a".repeat(32)});
        let images = vec![(b"\x89PNG\r\n\x1a\nxx".to_vec(), "image/png", "png")];
        let log = Some(vec![0x1f, 0x8b, 0x08, 0x00]);
        let result = post_feedback(
            &http_client().unwrap(),
            &origin,
            &"t".repeat(64),
            meta,
            images,
            log,
        )
        .await
        .unwrap();
        thread.join().unwrap();
        assert_eq!(result, json!({"ok":true,"id":"fb-42"}));
    }

    #[tokio::test]
    async fn offline_submission_is_reported_as_network_failure() {
        // 绑定后立刻释放端口，连接必然失败
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = local_origin(&listener);
        drop(listener);
        let result = post_feedback(
            &http_client().unwrap(),
            &origin,
            "token",
            json!({}),
            Vec::new(),
            None,
        )
        .await;
        let issue = result.unwrap_err();
        assert_eq!(issue.message, OFFLINE_MESSAGE);
        assert_eq!(issue.code, Some("FEEDBACK_NETWORK_UNAVAILABLE"));
    }

    fn mine(id: &str, updated_at: &str) -> MineItem {
        MineItem {
            id: id.into(),
            kind: "bug".into(),
            message: format!("反馈 {id}"),
            image_count: 0,
            status: PublicStatus::Received,
            replies: Vec::new(),
            created_at: "2026-11-20T00:00:00.000Z".into(),
            public_updated_at: updated_at.into(),
        }
    }

    fn staff(id: &str, created_at: &str) -> FeedbackReply {
        FeedbackReply {
            id: id.into(),
            author: "staff".into(),
            body: String::new(),
            requests: Vec::new(),
            attachments: Vec::new(),
            created_at: created_at.into(),
        }
    }

    fn notice(kind: &str) -> Notice {
        Notice {
            feedback_id: "a".into(),
            kind: kind.into(),
            message: "反馈 a".into(),
        }
    }

    #[test]
    fn first_full_pull_treats_history_as_read_and_later_changes_raise_notices() {
        let mut state = InboxState::default();
        let mut item = mine("a", "2026-11-20T00:05:00.000Z");
        item.replies.push(staff("r1", "2026-11-20T00:05:00.000Z"));
        assert!(merge_page(&mut state, vec![item.clone()], "server-1", true, 1).is_empty());
        assert!(!is_unread(&state, &state.items[0]));
        assert_eq!(state.since.as_deref(), Some("server-1"));

        item.replies.push(staff("r2", "2026-11-20T00:08:00.000Z"));
        item.public_updated_at = "2026-11-20T00:08:00.000Z".into();
        assert_eq!(
            merge_page(&mut state, vec![item.clone()], "server-2", false, 2),
            vec![notice("reply")]
        );
        assert!(is_unread(&state, &state.items[0]));

        item.status = PublicStatus::WaitingUser;
        item.public_updated_at = "2026-11-20T00:12:00.000Z".into();
        assert_eq!(
            merge_page(&mut state, vec![item.clone()], "server-3", false, 3),
            vec![notice("waiting_user")]
        );
        // 原样重拉同一页不会重复提醒
        assert!(merge_page(&mut state, vec![item], "server-4", false, 4).is_empty());
    }

    #[test]
    fn only_a_full_deltas_page_continues_from_its_last_item() {
        let full = InboxPage {
            items: (0..INBOX_PAGE)
                .map(|index| mine(&format!("f{index}"), "last"))
                .collect(),
            server_time: "server-1".into(),
        };
        assert_eq!(next_cursor(false, &full).as_deref(), Some("last"));
        assert_eq!(next_cursor(true, &full), None);
        let mut short = full.clone();
        short.items.truncate(INBOX_PAGE - 1);
        assert_eq!(next_cursor(false, &short), None);
    }

    #[tokio::test]
    async fn failed_page_keeps_what_was_merged_but_not_the_poll_clock() {
        let full = InboxPage {
            items: (0..INBOX_PAGE)
                .map(|index| mine(&format!("f{index}"), "last"))
                .collect(),
            server_time: "server-1".into(),
        };
        let asked = RefCell::new(Vec::new());
        let (pages, complete) = fetch_pages(Some("cursor".into()), |cursor| {
            asked.borrow_mut().push(cursor);
            let page = (asked.borrow().len() == 1).then(|| full.clone());
            Box::pin(std::future::ready(page))
        })
        .await;
        assert!(!complete);
        assert_eq!(pages.len(), 1);
        assert_eq!(
            *asked.borrow(),
            vec![Some("cursor".into()), Some("last".into())]
        );
        let mut state = InboxState {
            since: Some("cursor".into()),
            last_synced_at: Some(7),
            ..Default::default()
        };
        assert!(apply_pages(&mut state, pages, complete, 100).is_empty());
        assert_eq!(state.items.len(), INBOX_PAGE);
        assert_eq!(state.last_synced_at, Some(7));
        // 游标停在最后一条已并入的条目上，而不是上一页的 serverTime
        assert_eq!(state.since.as_deref(), Some("last"));

        // 首次全量只有一页：最新的若干条即全部
        let (pages, complete) =
            fetch_pages(None, |_| Box::pin(std::future::ready(Some(full.clone())))).await;
        assert!(complete);
        assert_eq!(pages.len(), 1);
        let mut state = InboxState::default();
        apply_pages(&mut state, pages, complete, 100);
        assert_eq!(state.last_synced_at, Some(100));
    }

    #[test]
    fn own_reply_clears_known_stays_read_and_keeps_cursor() {
        let mut state = InboxState {
            since: Some("cursor".into()),
            known: vec!["a".into()],
            last_synced_at: Some(1),
            ..Default::default()
        };
        let mut item = mine("a", "2026-11-20T00:03:00.000Z");
        item.replies.push(FeedbackReply {
            author: "user".into(),
            ..staff("r1", "2026-11-20T00:03:00.000Z")
        });
        apply_own_reply(&mut state, item, 5);
        assert!(state.known.is_empty());
        assert_eq!(state.since.as_deref(), Some("cursor"));
        assert_eq!(state.last_synced_at, Some(1));
        assert!(!is_unread(&state, &state.items[0]));
    }

    #[test]
    fn a_stale_page_never_rolls_back_a_newer_item() {
        let mut newer = mine("a", "2026-11-20T00:10:00.000Z");
        newer.status = PublicStatus::Done;
        let mut state = InboxState::default();
        assert!(merge_page(&mut state, vec![newer.clone()], "server-1", true, 1).is_empty());
        let stale = mine("a", "2026-11-20T00:04:00.000Z");
        assert!(merge_page(&mut state, vec![stale], "server-2", false, 2).is_empty());
        assert_eq!(state.items, vec![newer]);
    }

    #[test]
    fn unknown_public_status_falls_back_to_received_and_known_ones_round_trip() {
        let mut item = serde_json::to_value(mine("a", "2026-11-20T00:00:00.000Z")).unwrap();
        item["status"] = json!("closed");
        assert_eq!(
            serde_json::from_value::<MineItem>(item).unwrap().status,
            PublicStatus::Received
        );
        assert_eq!(
            serde_json::to_value(PublicStatus::WaitingUser).unwrap(),
            json!("waiting_user")
        );
    }

    #[test]
    fn polls_only_while_replies_are_still_possible() {
        let base = epoch_ms("2026-11-20T00:00:00.000Z").unwrap();
        assert!(should_poll(
            &InboxState {
                known: vec!["pending".into()],
                ..Default::default()
            },
            base
        ));
        assert!(should_poll(
            &InboxState {
                items: vec![mine("a", "2026-11-20T00:00:00.000Z")],
                ..Default::default()
            },
            base
        ));
        let done = MineItem {
            status: PublicStatus::Done,
            ..mine("a", "2026-11-20T00:00:00.000Z")
        };
        let closed = |items| InboxState {
            items,
            ..Default::default()
        };
        assert!(should_poll(
            &closed(vec![done.clone()]),
            base + DONE_QUIET_MS - 1
        ));
        assert!(!should_poll(&closed(vec![done]), base + DONE_QUIET_MS));
        assert!(!should_poll(&InboxState::default(), base));
    }

    #[test]
    fn validates_replies_like_the_server() {
        let reply = |body: &str| ReplyInput {
            feedback_id: "fb-1".into(),
            body: body.into(),
            client_request_id: "a".repeat(32),
            image_ids: Vec::new(),
            include_logs: false,
        };
        assert_eq!(validate_reply(&reply(" 补充 ")).unwrap().body, "补充");
        assert_eq!(
            validate_reply(&reply("  ")).unwrap_err().code,
            "INVALID_INPUT"
        );
        assert!(validate_reply(&reply(&"字".repeat(REPLY_LIMIT + 1))).is_err());
        let mut attached = reply("");
        attached.image_ids.push("img".into());
        assert!(validate_reply(&attached).is_ok());
        attached.image_ids = (0..IMAGE_LIMIT)
            .map(|index| format!("img-{index}"))
            .collect();
        assert!(validate_reply(&attached).is_ok());
        attached.image_ids.push("extra".into());
        assert_eq!(
            validate_reply(&attached).unwrap_err().params.unwrap()["issue"],
            "image-count"
        );
        let mut logs_only = reply("");
        logs_only.include_logs = true;
        assert!(validate_reply(&logs_only).is_ok());
        let mut bad_request = reply("x");
        bad_request.client_request_id = "short".into();
        assert!(validate_reply(&bad_request).is_err());
    }

    #[test]
    fn a_known_submission_still_notifies_when_its_first_cached_version_has_a_staff_reply() {
        let mut item = mine("a", "2026-11-20T00:05:00.000Z");
        item.status = PublicStatus::WaitingUser;
        item.replies.push(staff("staff", &item.public_updated_at));
        for initial in [true, false] {
            let mut state = InboxState {
                known: vec![item.id.clone()],
                ..Default::default()
            };
            assert_eq!(
                merge_page(&mut state, vec![item.clone()], "server", initial, 1),
                vec![notice("waiting_user")]
            );
            assert!(is_unread(&state, &item));
        }
        let mut history = InboxState::default();
        assert!(merge_page(&mut history, vec![item.clone()], "server", true, 1).is_empty());
        assert!(!is_unread(&history, &item));
    }

    #[test]
    fn a_polled_own_reply_does_not_create_unread_or_clear_unseen_staff_replies() {
        let original = mine("a", "2026-11-20T00:00:00.000Z");
        let mut state = InboxState::default();
        merge_page(&mut state, vec![original], "server-1", true, 1);
        let mut own = mine("a", "2026-11-20T00:05:00.000Z");
        own.replies.push(FeedbackReply {
            author: "user".into(),
            ..staff("own", &own.public_updated_at)
        });
        let mut read = state.clone();
        assert!(merge_page(&mut read, vec![own.clone()], "server-2", false, 2).is_empty());
        assert!(!is_unread(&read, &own));

        let mut external = mine("a", "2026-11-20T00:03:00.000Z");
        external
            .replies
            .push(staff("staff", &external.public_updated_at));
        merge_page(&mut state, vec![external.clone()], "server-2", false, 2);
        own.replies.insert(0, external.replies[0].clone());
        assert!(merge_page(&mut state, vec![own.clone()], "server-3", false, 3).is_empty());
        assert!(is_unread(&state, &own));
    }

    #[test]
    fn legacy_inbox_keeps_items_and_seen_while_snapshots_advance_for_read_changes() {
        let file = temp_file();
        let item = mine("a", "2026-11-20T00:05:00.000Z");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            json!({ "items": [item], "seen": { "a": "2026-11-20T00:00:00.000Z" } }).to_string(),
        )
        .unwrap();
        let before = with_inbox(&file, snapshot_value);
        let after = update_inbox(&file, |state| {
            assert!(mark_seen(state, "a"));
            snapshot_value(state)
        })
        .unwrap();
        assert_eq!(before["items"][0]["unread"], true);
        assert_eq!(after["items"][0]["unread"], false);
        assert!(after["revision"].as_u64().unwrap() > before["revision"].as_u64().unwrap());
        assert_eq!(after["lastSyncedAt"], before["lastSyncedAt"]);
        assert_eq!(after, with_inbox(&file, snapshot_value));
        let _ = fs::remove_file(file);
    }
}
