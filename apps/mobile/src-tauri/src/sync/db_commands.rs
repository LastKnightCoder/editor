use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::models::{DatabaseSyncStatus, SyncActionResponse, SyncProgress, SyncVersionResponse};
use crate::plugin_files::TemporaryFile;
use crate::setting::{set_database_version, update_setting_value};
use tauri::ipc::Channel;

use super::common::{response_err, response_ok, DEFAULT_DB_NAME, SYNC_CHECK_TIMEOUT_SECS};
use super::context::{build_sync_context, build_sync_context_for, SyncContext, SyncProvider};
use super::error::AppError;

/// 云端版本文件 `{version, updatedAt}`；不存在时视为 0（尚未上传）。
async fn read_remote_version(provider: &SyncProvider, object: &str) -> Result<u64, AppError> {
    if !provider.exists(object).await? {
        return Ok(0);
    }
    let info: Value = serde_json::from_slice(&provider.download(object).await?).map_err(|e| {
        AppError::new(
            "REMOTE_VERSION_PARSE_FAILED",
            format!("云端版本文件解析失败: {e}"),
        )
    })?;
    Ok(info["version"].as_u64().unwrap_or(0))
}

fn version_payload(version: u64) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "version": version,
        "updatedAt": chrono::Utc::now().timestamp_millis(),
    }))
    .expect("版本信息可序列化")
}

fn save_local_version(app: &AppHandle, ctx: &SyncContext, version: u64) -> Result<(), AppError> {
    update_setting_value(app, |setting| {
        set_database_version(setting, &ctx.database_name, version)
    })
    .map_err(|err| AppError::new("SETTING_INVALID", format!("更新本地版本失败: {err}")))
}

/// WebView IPC（JavaBridge）线程栈很小，同步命令的 async 状态机会捕获
/// SyncContext、provider 配置等大量变量；胖 future 在该线程按值穿过 tauri
/// 的 respond 链会栈溢出（SIGSEGV 闪退）。命令只留薄壳，完整流程
/// 移入 spawn_blocking 的大栈线程执行。
#[tauri::command]
pub async fn sync_check_versions(
    app: AppHandle,
    provider: Option<String>,
) -> Result<SyncVersionResponse, String> {
    let handle = tauri::async_runtime::handle();
    tauri::async_runtime::spawn_blocking(move || {
        handle.block_on(sync_check_versions_impl(app, provider))
    })
    .await
    .map_err(|err| format!("SYNC_INTERNAL:同步任务异常退出: {err}"))?
}

async fn sync_check_versions_impl(
    app: AppHandle,
    provider: Option<String>,
) -> Result<SyncVersionResponse, String> {
    let ctx = build_sync_context_for(&app, provider.as_deref())
        .map_err(|e| format!("{}:{}", e.code, e.message))?;
    let remote_version = tokio::time::timeout(
        Duration::from_secs(SYNC_CHECK_TIMEOUT_SECS),
        read_remote_version(&ctx.provider, &ctx.version_object_name),
    )
    .await
    .map_err(|_| {
        format!(
            "SYNC_CHECK_FAILED:同步状态刷新超时（{} 秒），请检查网络、Endpoint 或 URL 风格",
            SYNC_CHECK_TIMEOUT_SECS
        )
    })?
    .map_err(|e| format!("{}:{}", e.code, e.message))?;
    Ok(SyncVersionResponse {
        database_name: ctx.database_name,
        local_version: ctx.local_version,
        remote_version,
    })
}

#[tauri::command]
pub async fn sync_upload_database(
    app: AppHandle,
    on_progress: Channel<SyncProgress>,
) -> SyncActionResponse {
    let handle = tauri::async_runtime::handle();
    match tauri::async_runtime::spawn_blocking(move || {
        handle.block_on(sync_upload_database_impl(app, on_progress))
    })
    .await
    {
        Ok(response) => response,
        Err(err) => response_err(
            DEFAULT_DB_NAME,
            0,
            0,
            AppError::new("SYNC_INTERNAL", format!("同步任务异常退出: {err}")),
        ),
    }
}

/// 把本机库文件覆盖到云端固定位置，版本号最后写入；云端比本机新时由界面先确认。
async fn sync_upload_database_impl(
    app: AppHandle,
    on_progress: Channel<SyncProgress>,
) -> SyncActionResponse {
    let report = |value: f64, status: DatabaseSyncStatus| {
        let _ = on_progress.send(SyncProgress { value, status });
    };
    report(0.0, DatabaseSyncStatus::PrepareUpload);
    let started = Instant::now();
    let ctx = match build_sync_context(&app) {
        Ok(ctx) => ctx,
        Err(error) => return response_err(DEFAULT_DB_NAME, 0, 0, error),
    };
    let fail = |remote: u64, error: AppError| {
        crate::logger::warn(format!(
            "[sync] upload-failed db={} elapsed_ms={}",
            ctx.database_name,
            started.elapsed().as_millis()
        ));
        response_err(&ctx.database_name, ctx.local_version, remote, error)
    };
    crate::logger::info(format!(
        "[sync] upload-start db={} plugin={} local={}",
        ctx.database_name,
        ctx.provider.id(),
        ctx.local_version
    ));
    let _maintenance = match crate::ai::lifecycle::maintenance(&ctx.database_name) {
        Ok(value) => value,
        Err(error) => return fail(0, AppError::new("AI_LIBRARY_BUSY", error)),
    };
    report(1.0, DatabaseSyncStatus::CheckLocalSessions);
    let sessions = match crate::setting::resolve_app_dir(&app).and_then(|root| {
        crate::ai::store::Store {
            root,
            database: ctx.database_name.clone(),
        }
        .sync_files()
    }) {
        Ok(files) => files,
        Err(error) => return fail(0, AppError::new("AI_SESSION_FILE_MISSING", error)),
    };
    let remote_version = match read_remote_version(&ctx.provider, &ctx.version_object_name).await {
        Ok(version) => version,
        Err(error) => return fail(0, error),
    };
    let target =
        crate::provider_settings::status_file_name(ctx.provider.id(), ctx.provider.config());
    let plan = match crate::setting::resolve_app_dir(&app).and_then(|root| {
        crate::ai::sync_cache::UploadPlan::prepare(
            &root,
            &ctx.database_name,
            &target,
            remote_version,
            &sessions,
        )
    }) {
        Ok(plan) => plan,
        Err(error) => return fail(remote_version, AppError::new("AI_STORAGE_FAILED", error)),
    };
    if !ctx.database_path.exists() {
        return fail(
            remote_version,
            AppError::new("DB_OPEN_FAILED", "本地数据库文件不存在"),
        );
    }
    let snapshot_started = Instant::now();
    report(3.0, DatabaseSyncStatus::CreateSnapshot);
    crate::logger::info(format!("[sync] snapshot-start db={}", ctx.database_name));
    let snapshot = match (|| -> Result<TemporaryFile, String> {
        let _cache = crate::collaboration::CACHE_WRITE_LOCK
            .lock()
            .map_err(|_| "缓存保存锁不可用")?;
        let cache = crate::collaboration::session_store(&app)?;
        let mut db = crate::database::open_active_database(&app)?;
        if db.database_name() != ctx.database_name {
            return Err("资料库已切换".into());
        }
        crate::history_archive::capture(
            &mut db,
            std::path::Path::new(cache.path().ok_or("本机历史路径缺失")?),
            None,
            false,
            None,
        )?;
        crate::history_compression::request(app.clone(), ctx.database_name.clone());
        create_database_snapshot(&ctx.database_path, TemporaryFile::new(&app)?)
    })() {
        Ok(file) => file,
        Err(err) => {
            return fail(
                remote_version,
                AppError::new("DB_OPEN_FAILED", format!("读取本地数据库失败: {err}")),
            )
        }
    };
    crate::logger::info(format!(
        "[sync] snapshot-done db={} bytes={} elapsed_ms={}",
        ctx.database_name,
        std::fs::metadata(&snapshot.path)
            .map(|metadata| metadata.len())
            .unwrap_or(0),
        snapshot_started.elapsed().as_millis()
    ));
    if let Err(error) = plan.invalidate() {
        return fail(remote_version, AppError::new("AI_STORAGE_FAILED", error));
    }
    let data_object = crate::chunked_sync::database_file_object(&ctx.database_name);
    if let Err(error) = ctx
        .provider
        .upload_chunked(
            &data_object,
            &ctx.database_name,
            &snapshot.path,
            &|done, total| {
                let fraction = if total == 0 {
                    1.0
                } else {
                    done as f64 / total as f64
                };
                report(
                    5.0 + fraction * 55.0,
                    DatabaseSyncStatus::UploadDatabaseProgress { done, total },
                );
            },
        )
        .await
    {
        return fail(remote_version, AppError::new("SYNC_UPLOAD_FAILED", error));
    }
    let next_version = ctx.local_version.max(remote_version) + 1;
    if let Err(error) = crate::ai::sync::upload(
        &app,
        &ctx.database_name,
        &ctx.provider,
        &sessions,
        &plan,
        &|fraction, done, total| {
            let skipped = sessions.len() - total;
            report(
                60.0 + fraction * 30.0,
                DatabaseSyncStatus::UploadSessionsProgress {
                    done: done as u64,
                    total: total as u64,
                    skipped: skipped as u64,
                },
            );
        },
    )
    .await
    {
        return fail(remote_version, AppError::new("SYNC_UPLOAD_FAILED", error));
    }
    report(92.0, DatabaseSyncStatus::VerifyRemote);
    match read_remote_version(&ctx.provider, &ctx.version_object_name).await {
        Ok(version) if version == remote_version => {}
        Ok(version) => {
            return fail(
                version,
                AppError::new(
                    "SYNC_REMOTE_CHANGED",
                    "传输期间云端版本发生变化，请重新同步",
                ),
            )
        }
        Err(error) => return fail(remote_version, error),
    }
    report(95.0, DatabaseSyncStatus::PublishVersion);
    if let Err(error) = ctx
        .provider
        .upload(&ctx.version_object_name, &version_payload(next_version))
        .await
    {
        return fail(remote_version, error);
    }
    report(98.0, DatabaseSyncStatus::SaveState);
    if let Err(error) = save_local_version(&app, &ctx, next_version) {
        return fail(next_version, error);
    }
    if plan.commit(next_version).is_err() {
        crate::logger::warn(format!(
            "[sync] session-cache-save-failed db={}",
            ctx.database_name
        ));
    }
    crate::logger::info(format!(
        "[sync] upload-done db={} version={next_version} elapsed_ms={}",
        ctx.database_name,
        started.elapsed().as_millis()
    ));
    report(100.0, DatabaseSyncStatus::UploadComplete);
    response_ok(
        &ctx.database_name,
        next_version,
        next_version,
        "上传成功，版本已更新",
    )
}

fn create_database_snapshot(
    path: &PathBuf,
    snapshot: TemporaryFile,
) -> Result<TemporaryFile, String> {
    let conn = rusqlite::Connection::open(path).map_err(|e| e.to_string())?;
    conn.execute("VACUUM INTO ?1", [snapshot.path.to_string_lossy().as_ref()])
        .map_err(|e| e.to_string())?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn sync_download_database(
    app: AppHandle,
    on_progress: Channel<SyncProgress>,
) -> SyncActionResponse {
    let handle = tauri::async_runtime::handle();
    match tauri::async_runtime::spawn_blocking(move || {
        handle.block_on(sync_download_database_impl(app, on_progress))
    })
    .await
    {
        Ok(response) => response,
        Err(err) => response_err(
            DEFAULT_DB_NAME,
            0,
            0,
            AppError::new("SYNC_INTERNAL", format!("同步任务异常退出: {err}")),
        ),
    }
}

/// 下载云端库文件覆盖本机，覆盖前旧库复制进 backup/；本机比云端新时由界面先确认。
async fn sync_download_database_impl(
    app: AppHandle,
    on_progress: Channel<SyncProgress>,
) -> SyncActionResponse {
    let report = |value: f64, status: DatabaseSyncStatus| {
        let _ = on_progress.send(SyncProgress { value, status });
    };
    report(0.0, DatabaseSyncStatus::PrepareDownload);
    let ctx = match build_sync_context(&app) {
        Ok(ctx) => ctx,
        Err(error) => return response_err(DEFAULT_DB_NAME, 0, 0, error),
    };
    let fail = |remote: u64, error: AppError| {
        response_err(&ctx.database_name, ctx.local_version, remote, error)
    };
    let _maintenance = match crate::ai::lifecycle::maintenance(&ctx.database_name) {
        Ok(value) => value,
        Err(error) => return fail(0, AppError::new("AI_LIBRARY_BUSY", error)),
    };
    if let Err(error) = crate::setting::resolve_app_dir(&app).and_then(|root| {
        crate::ai::store::Store {
            root,
            database: ctx.database_name.clone(),
        }
        .recover()
    }) {
        return fail(0, AppError::new("AI_STORAGE_FAILED", error));
    }
    let remote_version = match read_remote_version(&ctx.provider, &ctx.version_object_name).await {
        Ok(version) => version,
        Err(error) => return fail(0, error),
    };
    if remote_version == 0 {
        return fail(
            0,
            AppError::new(
                "REMOTE_FILE_NOT_FOUND",
                "云端还没有这个数据库，请先在另一台设备上传",
            ),
        );
    }
    report(5.0, DatabaseSyncStatus::ReadDatabaseManifest);
    let data_object = crate::chunked_sync::database_file_object(&ctx.database_name);
    let downloaded = match ctx
        .provider
        .download_chunked(&data_object, &|done, total| {
            let fraction = if total == 0 {
                1.0
            } else {
                done as f64 / total as f64
            };
            report(
                5.0 + fraction * 55.0,
                DatabaseSyncStatus::DownloadDatabase { done, total },
            );
        })
        .await
    {
        Ok(file) => file,
        Err(error) => return fail(remote_version, AppError::new("SYNC_DOWNLOAD_FAILED", error)),
    };
    report(60.0, DatabaseSyncStatus::ReadSessionsManifest);
    let downloaded_sessions = match crate::ai::sync::download(
        &app,
        &ctx.database_name,
        &ctx.provider,
        &|fraction, done, total, reused, downloaded| {
            report(
                60.0 + fraction * 25.0,
                DatabaseSyncStatus::DownloadSessions {
                    done: done as u64,
                    total: total as u64,
                    reused,
                    downloaded,
                },
            );
        },
    )
    .await
    {
        Ok(sessions) => sessions,
        Err(error) => return fail(remote_version, AppError::new("SYNC_DOWNLOAD_FAILED", error)),
    };
    report(85.0, DatabaseSyncStatus::VerifyRemote);
    match read_remote_version(&ctx.provider, &ctx.version_object_name).await {
        Ok(version) if version == remote_version => {}
        Ok(version) => {
            return fail(
                version,
                AppError::new(
                    "SYNC_REMOTE_CHANGED",
                    "下载期间云端版本发生变化，请重新同步",
                ),
            )
        }
        Err(error) => return fail(remote_version, error),
    }
    report(90.0, DatabaseSyncStatus::BackupReplace);
    if let Err(err) = crate::database::install_download(
        &app,
        &ctx.database_name,
        ctx.local_version,
        &downloaded.path,
        downloaded_sessions
            .as_ref()
            .map(|sessions| sessions.path.as_path()),
    ) {
        return fail(
            remote_version,
            AppError::new("SYNC_INSTALL_FAILED", format!("替换本地数据库失败: {err}")),
        );
    }
    report(95.0, DatabaseSyncStatus::UpdateIndexVersion);
    crate::ai::lifecycle::invalidate_database(&ctx.database_name);
    // 主库已被远端内容替换，本地索引的 ID 空间整体失效，重置后按需全量重建
    if let Err(err) = crate::database::reset_index_database(&app, &ctx.database_name) {
        crate::logger::error(format!("[sync] reset index database failed: {}", err));
    }
    if let Err(error) = save_local_version(&app, &ctx, remote_version) {
        return fail(remote_version, error);
    }
    if let Some(sessions) = downloaded_sessions.as_ref() {
        let saved = crate::setting::resolve_app_dir(&app).and_then(|root| {
            let target = crate::provider_settings::status_file_name(
                ctx.provider.id(),
                ctx.provider.config(),
            );
            crate::ai::sync_cache::UploadPlan::prepare(
                &root,
                &ctx.database_name,
                &target,
                remote_version,
                &sessions.files,
            )?
            .commit(remote_version)
        });
        if saved.is_err() {
            crate::logger::warn(format!(
                "[sync] session-cache-save-failed db={}",
                ctx.database_name
            ));
        }
    }
    crate::database::trigger_reconcile_for_database(&app, &ctx.database_name);
    report(100.0, DatabaseSyncStatus::DownloadComplete);
    response_ok(
        &ctx.database_name,
        remote_version,
        remote_version,
        "下载成功，数据库已更新",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn large_database_snapshot_stays_on_disk() {
        let dir = std::env::temp_dir().join(format!("tau-large-snapshot-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("large.db");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE large(payload BLOB);").unwrap();
        let length = 129_i64 * 1024 * 1024;
        conn.execute("INSERT INTO large VALUES(zeroblob(?1))", [length])
            .unwrap();
        let snapshot =
            create_database_snapshot(&path, TemporaryFile::new_in(&dir).unwrap()).unwrap();
        assert!(fs::metadata(&snapshot.path).unwrap().len() > 128 * 1024 * 1024);
        let check = rusqlite::Connection::open(&snapshot.path).unwrap();
        assert_eq!(
            check
                .query_row("SELECT length(payload) FROM large", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            length
        );
        drop(check);
        drop(conn);
        drop(snapshot);
        assert_eq!(
            fs::read_dir(&dir)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext == "transfer"))
                .count(),
            0
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn upload_snapshot_includes_committed_wal_records() {
        let dir = std::env::temp_dir().join(format!("tau-snapshot-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("data.db");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES('committed');").unwrap();
        let file = create_database_snapshot(&path, TemporaryFile::new_in(&dir).unwrap()).unwrap();
        let snapshot = rusqlite::Connection::open(&file.path).unwrap();
        assert_eq!(
            snapshot
                .query_row("SELECT value FROM sample", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "committed"
        );
        drop(snapshot);
        drop(conn);
        fs::remove_dir_all(dir).unwrap();
    }
}
