use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::AppHandle;

use crate::models::{
    LargeFileCandidate, LocalLargeScanResult, LocalSkipDownloadInput, LocalSkipDownloadItem,
    MissingResourceInfo, ResourceFileSyncStatus, ResourceSyncBlacklistItem, ResourceSyncPlan,
    ResourceSyncProgress, ResourceSyncStatus, ResourceSyncStatusFile,
};
use crate::setting::{load_or_init_setting, resolve_app_dir};

use super::common::{empty_resource_progress, now_millis_u64, RESOURCE_PREFIX, STATUS_DIR_NAME};
use super::context::SyncProvider;
use super::error::AppError;
use super::providers::{
    list_remote_resources, provider_status_file_name, sync_provider_name, sync_provider_rate_limit,
    ResourceRemoteFileInfo,
};

const DEFAULT_LARGE_FILE_THRESHOLD_MB: u64 = 50;
const BYTES_PER_MIB: u64 = 1024 * 1024;
const LOCAL_SKIP_DOWNLOADS_FILE: &str = "local-skip-downloads.json";

pub(crate) fn is_large_resource_file(size: u64, threshold_mb: u64) -> bool {
    if threshold_mb == 0 {
        return false;
    }
    size > threshold_mb.saturating_mul(BYTES_PER_MIB)
}

pub(crate) fn resolve_threshold_mb(app: &AppHandle, override_mb: Option<u64>) -> u64 {
    if let Some(value) = override_mb {
        return value;
    }
    load_or_init_setting(app)
        .ok()
        .and_then(|setting| {
            setting
                .pointer("/sync/largeFileThresholdMB")
                .and_then(|v| v.as_u64())
        })
        .unwrap_or(DEFAULT_LARGE_FILE_THRESHOLD_MB)
}

fn local_skip_downloads_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(resource_status_dir(app)?.join(LOCAL_SKIP_DOWNLOADS_FILE))
}

pub(crate) fn load_local_skip_downloads(app: &AppHandle) -> Vec<LocalSkipDownloadItem> {
    let Ok(path) = local_skip_downloads_path(app) else {
        return Vec::new();
    };
    if !path.exists() {
        return Vec::new();
    }
    let Ok(content) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<LocalSkipDownloadItem>>(&content)
        .unwrap_or_default()
        .into_iter()
        .filter(|item| !item.file_name.trim().is_empty())
        .collect()
}

fn persist_local_skip_downloads(
    app: &AppHandle,
    items: &[LocalSkipDownloadItem],
) -> Result<(), AppError> {
    let path = local_skip_downloads_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("创建状态目录失败: {e}")))?;
    }
    let content = serde_json::to_string_pretty(items)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("序列化跳过名单失败: {e}")))?;
    fs::write(&path, content)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("写入跳过名单失败: {e}")))?;
    Ok(())
}

pub(crate) fn add_local_skip_downloads(
    app: &AppHandle,
    incoming: Vec<LocalSkipDownloadInput>,
) -> Result<Vec<LocalSkipDownloadItem>, AppError> {
    let mut map: HashMap<String, LocalSkipDownloadItem> = load_local_skip_downloads(app)
        .into_iter()
        .map(|item| (item.file_name.clone(), item))
        .collect();
    let now = now_millis_u64();
    for raw in incoming {
        let name = raw.file_name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let existing_size = map.get(&name).and_then(|item| item.file_size);
        map.insert(
            name.clone(),
            LocalSkipDownloadItem {
                file_name: name,
                file_size: raw.file_size.or(existing_size),
                updated_at: now,
            },
        );
    }
    let mut next: Vec<LocalSkipDownloadItem> = map.into_values().collect();
    next.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.file_name.cmp(&b.file_name))
    });
    persist_local_skip_downloads(app, &next)?;
    Ok(next)
}

pub(crate) fn remove_local_skip_downloads(
    app: &AppHandle,
    file_names: Vec<String>,
) -> Result<Vec<LocalSkipDownloadItem>, AppError> {
    let remove_set: HashSet<String> = file_names
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let next: Vec<LocalSkipDownloadItem> = load_local_skip_downloads(app)
        .into_iter()
        .filter(|item| !remove_set.contains(&item.file_name))
        .collect();
    persist_local_skip_downloads(app, &next)?;
    Ok(next)
}

pub(crate) fn list_upload_blacklist(
    app: &AppHandle,
) -> Result<Vec<ResourceSyncBlacklistItem>, AppError> {
    let conn = crate::database::open_active_database(app)
        .map_err(|e| AppError::new("DB_OPEN_FAILED", e))?;
    let mut stmt = conn
        .prepare(
            "SELECT id, file_name, create_time, update_time \
             FROM resource_sync_blacklist ORDER BY update_time DESC, create_time DESC",
        )
        .map_err(|e| AppError::new("DB_QUERY_FAILED", e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ResourceSyncBlacklistItem {
                id: row.get(0)?,
                file_name: row.get(1)?,
                create_time: row.get(2)?,
                update_time: row.get(3)?,
            })
        })
        .map_err(|e| AppError::new("DB_QUERY_FAILED", e.to_string()))?;
    let mut items = Vec::new();
    for row in rows {
        if let Ok(item) = row {
            items.push(item);
        }
    }
    Ok(items)
}

fn load_upload_blacklist_set(app: &AppHandle) -> HashSet<String> {
    list_upload_blacklist(app)
        .unwrap_or_default()
        .into_iter()
        .map(|item| item.file_name)
        .collect()
}

pub(crate) fn add_upload_blacklist(
    app: &AppHandle,
    file_names: Vec<String>,
) -> Result<Vec<ResourceSyncBlacklistItem>, AppError> {
    let normalized: Vec<String> = file_names
        .into_iter()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    if normalized.is_empty() {
        return list_upload_blacklist(app);
    }
    let conn = crate::database::open_active_database(app)
        .map_err(|e| AppError::new("DB_OPEN_FAILED", e))?;
    let now = now_millis_u64() as i64;
    for name in normalized {
        conn.execute(
            "INSERT INTO resource_sync_blacklist (file_name, create_time, update_time) \
             VALUES (?1, ?2, ?3) \
             ON CONFLICT(file_name) DO UPDATE SET update_time = excluded.update_time",
            rusqlite::params![name, now, now],
        )
        .map_err(|e| AppError::new("DB_WRITE_FAILED", e.to_string()))?;
    }
    list_upload_blacklist(app)
}

pub(crate) fn remove_upload_blacklist(
    app: &AppHandle,
    file_names: Vec<String>,
) -> Result<Vec<ResourceSyncBlacklistItem>, AppError> {
    let normalized: Vec<String> = file_names
        .into_iter()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    if normalized.is_empty() {
        return list_upload_blacklist(app);
    }
    let conn = crate::database::open_active_database(app)
        .map_err(|e| AppError::new("DB_OPEN_FAILED", e))?;
    for name in normalized {
        conn.execute(
            "DELETE FROM resource_sync_blacklist WHERE file_name = ?1",
            rusqlite::params![name],
        )
        .map_err(|e| AppError::new("DB_WRITE_FAILED", e.to_string()))?;
    }
    list_upload_blacklist(app)
}

#[derive(Debug, Clone)]
pub(crate) struct ResourceSyncTask {
    name: String,
    direction: String,
    local_path: PathBuf,
    remote_path: String,
    size: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct ResourceSyncState {
    pub(crate) running: bool,
    pub(crate) cancel_requested: bool,
    pub(crate) progress: ResourceSyncProgress,
    pub(crate) status_file: Option<ResourceSyncStatusFile>,
}

#[derive(Debug, Clone)]
struct ResourceStatusFileMeta {
    path: PathBuf,
    file: ResourceSyncStatusFile,
}

static RESOURCE_SYNC_RUNTIME: OnceLock<Mutex<ResourceSyncState>> = OnceLock::new();

pub(crate) fn resource_runtime() -> &'static Mutex<ResourceSyncState> {
    RESOURCE_SYNC_RUNTIME.get_or_init(|| {
        Mutex::new(ResourceSyncState {
            running: false,
            cancel_requested: false,
            progress: empty_resource_progress(),
            status_file: None,
        })
    })
}

fn resource_local_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let app_dir = resolve_app_dir(app)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("解析应用目录失败: {e}")))?;
    Ok(app_dir.join(RESOURCE_PREFIX))
}

fn resource_status_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let app_dir = resolve_app_dir(app)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("解析应用目录失败: {e}")))?;
    Ok(app_dir.join(STATUS_DIR_NAME))
}

fn normalize_resource_status_files(statuses: &mut HashMap<String, ResourceFileSyncStatus>) {
    for status in statuses.values_mut() {
        if status.sync_status == ResourceSyncStatus::Syncing {
            status.sync_status = ResourceSyncStatus::Pending;
            status.error_message = None;
        }
    }
}

fn load_resource_status_meta(
    app: &AppHandle,
    provider: &SyncProvider,
) -> Result<ResourceStatusFileMeta, AppError> {
    let status_dir = resource_status_dir(app)?;
    fs::create_dir_all(&status_dir)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("创建状态目录失败: {e}")))?;
    let (file_name, config) = provider_status_file_name(provider);
    let status_path = status_dir.join(file_name);
    let provider_name = sync_provider_name(provider);
    let mut status_file = ResourceSyncStatusFile {
        provider: provider_name,
        config,
        last_sync_time: None,
        files: HashMap::new(),
    };

    if status_path.exists() {
        if let Ok(content) = fs::read_to_string(&status_path) {
            if let Ok(parsed) = serde_json::from_str::<ResourceSyncStatusFile>(&content) {
                status_file.last_sync_time = parsed.last_sync_time;
                status_file.files = parsed.files;
            }
        }
    }

    normalize_resource_status_files(&mut status_file.files);
    Ok(ResourceStatusFileMeta {
        path: status_path,
        file: status_file,
    })
}

fn persist_resource_status_meta(
    meta: &mut ResourceStatusFileMeta,
    statuses: HashMap<String, ResourceFileSyncStatus>,
) -> Result<(), AppError> {
    meta.file.files = statuses;
    let content = serde_json::to_string_pretty(&meta.file)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("序列化状态失败: {e}")))?;
    fs::write(&meta.path, content)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("写入状态文件失败: {e}")))?;
    Ok(())
}

fn scan_local_resource_files(
    resources_dir: &Path,
) -> Result<Vec<(String, PathBuf, u64)>, AppError> {
    fs::create_dir_all(resources_dir)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("创建资源目录失败: {e}")))?;
    let mut files = Vec::new();
    let entries = fs::read_dir(resources_dir)
        .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", format!("扫描资源目录失败: {e}")))?;
    for entry in entries {
        let entry = entry.map_err(|error| {
            AppError::new(
                "RESOURCE_SYNC_LOCAL_IO_FAILED",
                format!("读取资源目录项失败: {error}"),
            )
        })?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.trim().is_empty() {
            continue;
        }
        // 缩略图是本地派生缓存（由原图随时可重建），不参与云同步
        if name.ends_with(crate::resource_upload::THUMB_SUFFIX) {
            continue;
        }
        let size = fs::metadata(&path)
            .map_err(|error| {
                AppError::new(
                    "RESOURCE_SYNC_LOCAL_IO_FAILED",
                    format!("读取资源文件信息失败: {error}"),
                )
            })?
            .len();
        files.push((name, path, size));
    }
    Ok(files)
}

fn init_resource_file_status(
    existing: Option<&ResourceFileSyncStatus>,
    direction: &str,
    size: u64,
) -> ResourceFileSyncStatus {
    let mut status = existing.cloned().unwrap_or(ResourceFileSyncStatus {
        sync_status: ResourceSyncStatus::Pending,
        sync_direction: Some(direction.to_string()),
        file_size: Some(size),
        last_sync_time: None,
        error_message: None,
        retry_count: 0,
    });
    status.sync_direction = Some(direction.to_string());
    status.file_size = Some(size);
    if status.sync_status != ResourceSyncStatus::Error {
        status.sync_status = ResourceSyncStatus::Pending;
        status.error_message = None;
    }
    status
}

fn recalculate_resource_progress(
    progress: &mut ResourceSyncProgress,
    statuses: &HashMap<String, ResourceFileSyncStatus>,
) {
    let mut total_files = 0_u64;
    let mut upload_count = 0_u64;
    let mut download_count = 0_u64;
    let mut skipped_count = 0_u64;
    let mut error_count = 0_u64;
    let mut processed_files = 0_u64;

    for status in statuses.values() {
        total_files += 1;
        match status.sync_direction.as_deref() {
            Some("upload") => upload_count += 1,
            Some("download") => download_count += 1,
            _ => skipped_count += 1,
        }
        if status.sync_status == ResourceSyncStatus::Error {
            error_count += 1;
        }
        if status.sync_status == ResourceSyncStatus::Synced
            || status.sync_status == ResourceSyncStatus::Error
        {
            processed_files += 1;
        }
    }

    progress.total_files = total_files;
    progress.upload_count = upload_count;
    progress.download_count = download_count;
    progress.skipped_count = skipped_count;
    progress.error_count = error_count;
    progress.processed_files = processed_files;
}

fn mark_failed_resource_statuses_pending(
    statuses: &mut HashMap<String, ResourceFileSyncStatus>,
) -> HashMap<String, bool> {
    let mut retry_targets = HashMap::new();
    for (name, status) in statuses.iter_mut() {
        if status.sync_status == ResourceSyncStatus::Error
            || status.sync_status == ResourceSyncStatus::Syncing
        {
            status.sync_status = ResourceSyncStatus::Pending;
            status.error_message = None;
            retry_targets.insert(name.clone(), true);
        }
    }
    retry_targets
}

async fn build_resource_sync_plan(
    app: &AppHandle,
    provider: &SyncProvider,
    previous_statuses: &HashMap<String, ResourceFileSyncStatus>,
    retry_targets: Option<&HashMap<String, bool>>,
    threshold_mb: u64,
    approved_large_files: &HashSet<String>,
) -> Result<
    (
        Vec<ResourceSyncTask>,
        HashMap<String, ResourceFileSyncStatus>,
        ResourceSyncPlan,
    ),
    AppError,
> {
    let resources_dir = resource_local_dir(app)?;
    let local_files = scan_local_resource_files(&resources_dir)?;
    let remote_files = list_remote_resources(provider).await?;
    let mut remote_map: HashMap<String, ResourceRemoteFileInfo> = HashMap::new();
    for item in remote_files {
        remote_map.insert(item.name.clone(), item);
    }

    let upload_blacklist = load_upload_blacklist_set(app);
    let local_skip_downloads: HashSet<String> = load_local_skip_downloads(app)
        .into_iter()
        .map(|item| item.file_name)
        .collect();

    let limit_to_retry = retry_targets.is_some();
    let mut new_statuses = HashMap::new();
    let mut tasks = Vec::new();
    let mut large_pending = Vec::new();
    let mut normal_upload_count = 0_u64;
    let mut normal_download_count = 0_u64;
    let mut normal_total_bytes = 0_u64;

    for (name, local_path, size) in local_files {
        if upload_blacklist.contains(&name) {
            remote_map.remove(&name);
            continue;
        }
        if remote_map.remove(&name).is_some() {
            let previous = previous_statuses.get(&name);
            new_statuses.insert(
                name,
                ResourceFileSyncStatus {
                    sync_status: ResourceSyncStatus::Synced,
                    sync_direction: None,
                    file_size: Some(size),
                    last_sync_time: previous
                        .and_then(|v| v.last_sync_time)
                        .or(Some(now_millis_u64())),
                    error_message: None,
                    retry_count: previous.map(|v| v.retry_count).unwrap_or(0),
                },
            );
            continue;
        }

        let status = init_resource_file_status(previous_statuses.get(&name), "upload", size);
        let eligible = status.sync_status == ResourceSyncStatus::Pending
            && (!limit_to_retry
                || retry_targets
                    .and_then(|targets| targets.get(&name))
                    .copied()
                    .unwrap_or(false));
        if eligible {
            if is_large_resource_file(size, threshold_mb) && !approved_large_files.contains(&name) {
                large_pending.push(LargeFileCandidate {
                    name: name.clone(),
                    direction: "upload".to_string(),
                    size,
                });
            } else {
                if !is_large_resource_file(size, threshold_mb) {
                    normal_upload_count += 1;
                    normal_total_bytes = normal_total_bytes.saturating_add(size);
                }
                tasks.push(ResourceSyncTask {
                    name: name.clone(),
                    direction: "upload".to_string(),
                    local_path,
                    remote_path: crate::chunked_sync::resource_object(&name),
                    size,
                });
            }
        }
        new_statuses.insert(name, status);
    }

    for (name, remote) in remote_map {
        if upload_blacklist.contains(&name) || local_skip_downloads.contains(&name) {
            continue;
        }
        let status =
            init_resource_file_status(previous_statuses.get(&name), "download", remote.size);
        let eligible = status.sync_status == ResourceSyncStatus::Pending
            && (!limit_to_retry
                || retry_targets
                    .and_then(|targets| targets.get(&name))
                    .copied()
                    .unwrap_or(false));
        if eligible {
            if is_large_resource_file(remote.size, threshold_mb)
                && !approved_large_files.contains(&name)
            {
                large_pending.push(LargeFileCandidate {
                    name: name.clone(),
                    direction: "download".to_string(),
                    size: remote.size,
                });
            } else {
                if !is_large_resource_file(remote.size, threshold_mb) {
                    normal_download_count += 1;
                    normal_total_bytes = normal_total_bytes.saturating_add(remote.size);
                }
                tasks.push(ResourceSyncTask {
                    name: name.clone(),
                    direction: "download".to_string(),
                    local_path: resources_dir.join(&name),
                    remote_path: if remote.path.trim().is_empty() {
                        format!("{RESOURCE_PREFIX}/{name}")
                    } else {
                        remote.path
                    },
                    size: remote.size,
                });
            }
        }
        new_statuses.insert(name, status);
    }

    large_pending.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)));
    let summary = ResourceSyncPlan {
        threshold_mb,
        normal_upload_count,
        normal_download_count,
        normal_total_bytes,
        large_pending,
    };

    Ok((tasks, new_statuses, summary))
}

pub(crate) fn update_resource_runtime_snapshot(
    progress: ResourceSyncProgress,
    status_file: Option<ResourceSyncStatusFile>,
) {
    let mut runtime = resource_runtime().lock().unwrap();
    runtime.progress = progress;
    runtime.status_file = status_file;
}

pub(crate) fn should_cancel_resource_sync() -> bool {
    let runtime = resource_runtime().lock().unwrap();
    runtime.cancel_requested
}

pub(crate) fn set_resource_sync_running(running: bool) {
    let mut runtime = resource_runtime().lock().unwrap();
    runtime.running = running;
    if !running {
        runtime.cancel_requested = false;
    }
}

async fn execute_resource_sync_task_with_retry(
    provider: &SyncProvider,
    task: &ResourceSyncTask,
) -> Result<(), AppError> {
    let policy = sync_provider_rate_limit(provider);
    let mut last_error: Option<AppError> = None;

    for attempt in 0..=policy.retry_count {
        if should_cancel_resource_sync() {
            return Err(AppError::new("RESOURCE_SYNC_CANCELLED", "同步已取消"));
        }
        let result = async {
            if task.direction == "upload" {
                provider
                    .upload_chunked_named(&task.remote_path, &task.name, &task.local_path)
                    .await
                    .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", e))
            } else {
                let temp = provider
                    .download_resource_chunked(&task.remote_path, &task.name)
                    .await
                    .map_err(|e| AppError::new("RESOURCE_SYNC_FAILED", e))?;
                if let Some(directory) = task.local_path.parent() {
                    fs::create_dir_all(directory).map_err(|e| {
                        AppError::new("RESOURCE_SYNC_LOCAL_IO_FAILED", e.to_string())
                    })?;
                }
                if should_cancel_resource_sync() {
                    return Err(AppError::new("RESOURCE_SYNC_CANCELLED", "同步已取消"));
                }
                fs::rename(&temp.path, &task.local_path).map_err(|e| {
                    AppError::new(
                        "RESOURCE_SYNC_LOCAL_IO_FAILED",
                        format!("保存资源文件失败: {e}"),
                    )
                })
            }
        }
        .await;

        match result {
            Ok(_) => return Ok(()),
            Err(error) => {
                last_error = Some(error);
                if attempt < policy.retry_count {
                    let delay = policy
                        .retry_delay_ms
                        .saturating_mul(policy.retry_backoff_multiplier.pow(attempt));
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
            }
        }
    }

    Err(last_error.unwrap_or_else(|| AppError::new("RESOURCE_SYNC_FAILED", "资源同步失败")))
}

pub(crate) async fn run_resource_sync_job(
    app: AppHandle,
    provider: SyncProvider,
    retry_failed_only: bool,
    threshold_override: Option<u64>,
    approved_large_files: HashSet<String>,
) -> Result<(), AppError> {
    let mut status_meta = load_resource_status_meta(&app, &provider)?;
    let mut statuses = status_meta.file.files.clone();
    let retry_targets = if retry_failed_only {
        Some(mark_failed_resource_statuses_pending(&mut statuses))
    } else {
        None
    };
    let threshold_mb = resolve_threshold_mb(&app, threshold_override);
    let (tasks, mut statuses, summary) = build_resource_sync_plan(
        &app,
        &provider,
        &statuses,
        retry_targets.as_ref(),
        threshold_mb,
        &approved_large_files,
    )
    .await?;
    let deferred_large: HashSet<String> = summary
        .large_pending
        .iter()
        .map(|item| item.name.clone())
        .collect();

    status_meta.file.files = statuses.clone();
    persist_resource_status_meta(&mut status_meta, statuses.clone())?;

    let mut progress = {
        let runtime = resource_runtime().lock().unwrap();
        runtime.progress.clone()
    };
    recalculate_resource_progress(&mut progress, &statuses);

    let has_remaining_normal = |map: &HashMap<String, ResourceFileSyncStatus>| -> bool {
        map.iter().any(|(name, item)| {
            !deferred_large.contains(name) && item.sync_status != ResourceSyncStatus::Synced
        })
    };

    if tasks.is_empty() {
        progress.status = if progress.error_count > 0 {
            "error".to_string()
        } else if has_remaining_normal(&statuses) {
            "idle".to_string()
        } else {
            "completed".to_string()
        };
        if progress.status == "completed" {
            status_meta.file.last_sync_time = Some(now_millis_u64());
            persist_resource_status_meta(&mut status_meta, statuses.clone())?;
        }
        update_resource_runtime_snapshot(progress, Some(status_meta.file.clone()));
        return Ok(());
    }

    progress.status = "syncing".to_string();
    update_resource_runtime_snapshot(progress.clone(), Some(status_meta.file.clone()));

    for task in tasks {
        if should_cancel_resource_sync() {
            progress.status = "cancelled".to_string();
            break;
        }

        statuses.insert(
            task.name.clone(),
            ResourceFileSyncStatus {
                sync_status: ResourceSyncStatus::Syncing,
                sync_direction: Some(task.direction.clone()),
                file_size: Some(task.size),
                last_sync_time: statuses.get(&task.name).and_then(|v| v.last_sync_time),
                error_message: None,
                retry_count: statuses.get(&task.name).map(|v| v.retry_count).unwrap_or(0),
            },
        );
        progress.current_file = Some(task.name.clone());
        recalculate_resource_progress(&mut progress, &statuses);
        persist_resource_status_meta(&mut status_meta, statuses.clone())?;
        update_resource_runtime_snapshot(progress.clone(), Some(status_meta.file.clone()));

        let task_result = execute_resource_sync_task_with_retry(&provider, &task).await;
        let previous = statuses
            .get(&task.name)
            .cloned()
            .unwrap_or(ResourceFileSyncStatus {
                sync_status: ResourceSyncStatus::Pending,
                sync_direction: Some(task.direction.clone()),
                file_size: Some(task.size),
                last_sync_time: None,
                error_message: None,
                retry_count: 0,
            });

        match task_result {
            Ok(_) => {
                statuses.insert(
                    task.name.clone(),
                    ResourceFileSyncStatus {
                        sync_status: ResourceSyncStatus::Synced,
                        sync_direction: Some(task.direction.clone()),
                        file_size: Some(task.size),
                        last_sync_time: Some(now_millis_u64()),
                        error_message: None,
                        retry_count: 0,
                    },
                );
            }
            Err(error) => {
                if error.code == "RESOURCE_SYNC_CANCELLED" {
                    statuses.insert(
                        task.name.clone(),
                        ResourceFileSyncStatus {
                            sync_status: ResourceSyncStatus::Pending,
                            sync_direction: Some(task.direction.clone()),
                            file_size: Some(task.size),
                            last_sync_time: previous.last_sync_time,
                            error_message: None,
                            retry_count: previous.retry_count,
                        },
                    );
                    progress.status = "cancelled".to_string();
                    break;
                }
                statuses.insert(
                    task.name.clone(),
                    ResourceFileSyncStatus {
                        sync_status: ResourceSyncStatus::Error,
                        sync_direction: Some(task.direction.clone()),
                        file_size: Some(task.size),
                        last_sync_time: previous.last_sync_time,
                        error_message: Some(error.message),
                        retry_count: previous.retry_count.saturating_add(1),
                    },
                );
            }
        }

        progress.current_file = None;
        recalculate_resource_progress(&mut progress, &statuses);
        persist_resource_status_meta(&mut status_meta, statuses.clone())?;
        update_resource_runtime_snapshot(progress.clone(), Some(status_meta.file.clone()));
    }

    if progress.status != "cancelled" {
        progress.status = if progress.error_count > 0 {
            "error".to_string()
        } else if has_remaining_normal(&statuses) {
            "idle".to_string()
        } else {
            "completed".to_string()
        };
    }
    if progress.status == "completed" {
        status_meta.file.last_sync_time = Some(now_millis_u64());
    }
    progress.current_file = None;
    persist_resource_status_meta(&mut status_meta, statuses.clone())?;
    recalculate_resource_progress(&mut progress, &statuses);
    update_resource_runtime_snapshot(progress, Some(status_meta.file.clone()));
    Ok(())
}

pub(crate) async fn refresh_resource_status(
    app: &AppHandle,
    provider: &SyncProvider,
) -> Result<ResourceSyncStatusFile, AppError> {
    let (status_file, _plan) = compare_resource_status(app, provider, None).await?;
    Ok(status_file)
}

pub(crate) async fn plan_resource_sync(
    app: &AppHandle,
    provider: &SyncProvider,
    threshold_override: Option<u64>,
) -> Result<ResourceSyncPlan, AppError> {
    let (_status_file, plan) = compare_resource_status(app, provider, threshold_override).await?;
    Ok(plan)
}

async fn compare_resource_status(
    app: &AppHandle,
    provider: &SyncProvider,
    threshold_override: Option<u64>,
) -> Result<(ResourceSyncStatusFile, ResourceSyncPlan), AppError> {
    {
        let runtime = resource_runtime().lock().unwrap();
        if runtime.running {
            return Err(AppError::new(
                "RESOURCE_SYNC_ALREADY_RUNNING",
                "正在比对资源文件，请稍候",
            ));
        }
    }
    let mut status_meta = load_resource_status_meta(app, provider)?;
    let previous = status_meta.file.files.clone();
    let threshold_mb = resolve_threshold_mb(app, threshold_override);
    let (_tasks, statuses, plan) = build_resource_sync_plan(
        app,
        provider,
        &previous,
        None,
        threshold_mb,
        &HashSet::new(),
    )
    .await?;
    // 云端列举期间可能已启动同步，不能用旧计划覆盖正在运行的任务。
    let mut runtime = resource_runtime().lock().unwrap();
    if runtime.running {
        return Err(AppError::new(
            "RESOURCE_SYNC_ALREADY_RUNNING",
            "正在比对资源文件，请稍候",
        ));
    }
    persist_resource_status_meta(&mut status_meta, statuses.clone())?;
    let mut progress = empty_resource_progress();
    progress.status = "idle".to_string();
    recalculate_resource_progress(&mut progress, &statuses);
    runtime.progress = progress;
    runtime.status_file = Some(status_meta.file.clone());
    Ok((status_meta.file, plan))
}

pub(crate) fn scan_local_large_resources(
    app: &AppHandle,
    provider: &SyncProvider,
    threshold_override: Option<u64>,
) -> Result<LocalLargeScanResult, AppError> {
    let threshold_mb = resolve_threshold_mb(app, threshold_override);
    let resources_dir = resource_local_dir(app)?;
    let local_files = scan_local_resource_files(&resources_dir)?;
    let status_meta = load_resource_status_meta(app, provider)?;
    let blacklist = load_upload_blacklist_set(app);

    let mut large_pending = Vec::new();
    let mut normal_upload_count = 0_u64;
    let mut normal_total_bytes = 0_u64;

    for (name, _path, size) in local_files {
        if blacklist.contains(&name) {
            continue;
        }
        if status_meta
            .file
            .files
            .get(&name)
            .is_some_and(|item| item.sync_status == ResourceSyncStatus::Synced)
        {
            continue;
        }
        if is_large_resource_file(size, threshold_mb) {
            large_pending.push(LargeFileCandidate {
                name,
                direction: "upload".to_string(),
                size,
            });
        } else {
            normal_upload_count += 1;
            normal_total_bytes = normal_total_bytes.saturating_add(size);
        }
    }

    large_pending.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)));
    Ok(LocalLargeScanResult {
        threshold_mb,
        normal_upload_count,
        normal_total_bytes,
        large_pending,
    })
}

pub(crate) async fn download_single_resource_file(
    app: &AppHandle,
    provider: &SyncProvider,
    file_name: String,
) -> Result<(), AppError> {
    let trimmed = file_name.trim().to_string();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed == "."
        || trimmed == ".."
    {
        return Err(AppError::new("RESOURCE_SYNC_INVALID_NAME", "无效的资源文件名"));
    }
    let resources_dir = resource_local_dir(app)?;
    let local_path = resources_dir.join(&trimmed);
    let remote_path = crate::chunked_sync::resource_object(&trimmed);
    let task = ResourceSyncTask {
        name: trimmed.clone(),
        direction: "download".to_string(),
        local_path: local_path.clone(),
        remote_path,
        size: 0,
    };
    execute_resource_sync_task_with_retry(provider, &task).await?;
    let size = fs::metadata(&local_path).map(|m| m.len()).unwrap_or(0);
    let mut status_meta = load_resource_status_meta(app, provider)?;
    status_meta.file.files.insert(
        trimmed.clone(),
        ResourceFileSyncStatus {
            sync_status: ResourceSyncStatus::Synced,
            sync_direction: Some("download".to_string()),
            file_size: Some(size),
            last_sync_time: Some(now_millis_u64()),
            error_message: None,
            retry_count: 0,
        },
    );
    let next_files = status_meta.file.files.clone();
    persist_resource_status_meta(&mut status_meta, next_files)?;
    let _ = remove_local_skip_downloads(app, vec![trimmed]);
    let mut runtime = resource_runtime().lock().unwrap();
    if !runtime.running {
        recalculate_resource_progress(&mut runtime.progress, &status_meta.file.files);
        runtime.status_file = Some(status_meta.file);
    }
    Ok(())
}

/// 本地快速查询缺失资源的同步原因（零网络开销），供正文占位卡片决定展示「单独下载」还是「仅存于原设备」。
pub(crate) fn inspect_missing_resource_file(
    app: &AppHandle,
    provider: Option<&SyncProvider>,
    file_name: String,
) -> Result<MissingResourceInfo, AppError> {
    let trimmed = file_name.trim().to_string();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed == "."
        || trimmed == ".."
    {
        return Ok(MissingResourceInfo {
            file_name: trimmed,
            reason: "missing".to_string(),
            file_size: None,
            can_download: false,
        });
    }
    let resources_dir = resource_local_dir(app)?;
    if resources_dir.join(&trimmed).is_file() {
        return Ok(MissingResourceInfo {
            file_name: trimmed,
            reason: "present".to_string(),
            file_size: None,
            can_download: false,
        });
    }
    let blacklist = load_upload_blacklist_set(app);
    if blacklist.contains(&trimmed) {
        return Ok(MissingResourceInfo {
            file_name: trimmed,
            reason: "upload-excluded".to_string(),
            file_size: None,
            can_download: false,
        });
    }
    let skip_downloads = load_local_skip_downloads(app);
    if let Some(skipped) = skip_downloads.into_iter().find(|item| item.file_name == trimmed) {
        return Ok(MissingResourceInfo {
            file_name: trimmed,
            reason: "download-skipped".to_string(),
            file_size: skipped.file_size,
            can_download: provider.is_some(),
        });
    }
    if let Some(active_provider) = provider {
        if let Ok(meta) = load_resource_status_meta(app, active_provider) {
            if let Some(entry) = meta.file.files.get(&trimmed) {
                if entry.sync_direction.as_deref() == Some("download")
                    && entry.sync_status != ResourceSyncStatus::Synced
                {
                    return Ok(MissingResourceInfo {
                        file_name: trimmed,
                        reason: "not-downloaded".to_string(),
                        file_size: entry.file_size,
                        can_download: true,
                    });
                }
            }
        }
    }
    Ok(MissingResourceInfo {
        file_name: trimmed,
        reason: "missing".to_string(),
        file_size: None,
        can_download: false,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use crate::models::{ResourceFileSyncStatus, ResourceSyncStatus};

    use super::{is_large_resource_file, normalize_resource_status_files, BYTES_PER_MIB};

    #[test]
    fn normalize_resource_status_files_turns_syncing_into_pending() {
        let mut statuses = HashMap::new();
        statuses.insert(
            "a".to_string(),
            ResourceFileSyncStatus {
                sync_status: ResourceSyncStatus::Syncing,
                sync_direction: Some("upload".to_string()),
                file_size: Some(1),
                last_sync_time: None,
                error_message: Some("x".to_string()),
                retry_count: 0,
            },
        );
        normalize_resource_status_files(&mut statuses);
        let status = statuses.get("a").expect("status should exist");
        assert_eq!(status.sync_status, ResourceSyncStatus::Pending);
        assert!(status.error_message.is_none());
    }

    #[test]
    fn large_file_threshold_matches_shared_contract() {
        assert!(!is_large_resource_file(50 * BYTES_PER_MIB, 50));
        assert!(is_large_resource_file(50 * BYTES_PER_MIB + 1, 50));
        assert!(!is_large_resource_file(500 * BYTES_PER_MIB, 0));
    }
}
