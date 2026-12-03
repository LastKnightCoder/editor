use std::collections::HashSet;

use tauri::AppHandle;

use crate::models::{
    LocalLargeScanResult, LocalSkipDownloadInput, LocalSkipDownloadItem, MissingResourceInfo,
    ResourceSyncActionResponse, ResourceSyncBlacklistItem, ResourceSyncPlan, ResourceSyncProgress,
    ResourceSyncStartOptions, ResourceSyncStatusFile,
};

use super::common::{
    empty_resource_progress, now_millis_u64, resource_response_err, resource_response_ok,
};
use super::context::build_resource_provider;
use super::resource_core::{
    add_local_skip_downloads, add_upload_blacklist, download_single_resource_file,
    inspect_missing_resource_file, list_upload_blacklist, load_local_skip_downloads,
    plan_resource_sync, refresh_resource_status, remove_local_skip_downloads,
    remove_upload_blacklist, resource_runtime, run_resource_sync_job, scan_local_large_resources,
    set_resource_sync_running,
};

#[tauri::command]
pub async fn resource_sync_start(
    app: AppHandle,
    options: Option<ResourceSyncStartOptions>,
) -> ResourceSyncActionResponse {
    start_job(app, false, options.unwrap_or_default())
}

#[tauri::command]
pub async fn resource_sync_retry_failed(app: AppHandle) -> ResourceSyncActionResponse {
    start_job(app, true, ResourceSyncStartOptions::default())
}

fn start_job(
    app: AppHandle,
    retry: bool,
    options: ResourceSyncStartOptions,
) -> ResourceSyncActionResponse {
    let guard = match crate::ai::lifecycle::begin_resource_sync() {
        Ok(guard) => guard,
        Err(message) => {
            return resource_response_err(super::error::AppError::new(
                "RESOURCE_SYNC_ALREADY_RUNNING",
                message,
            ))
        }
    };
    let provider = match build_resource_provider(&app) {
        Ok(provider) => provider,
        Err(error) => return resource_response_err(error),
    };
    {
        let mut runtime = resource_runtime().lock().unwrap();
        if runtime.running {
            return resource_response_err(super::error::AppError::new(
                "RESOURCE_SYNC_ALREADY_RUNNING",
                "资源同步正在进行中",
            ));
        }
        runtime.running = true;
        runtime.cancel_requested = false;
        runtime.progress = empty_resource_progress();
        runtime.progress.status = "scanning".to_string();
        runtime.progress.start_time = Some(now_millis_u64());
    }

    let approved_large: HashSet<String> = options
        .approved_large_files
        .unwrap_or_default()
        .into_iter()
        .collect();
    let threshold_override = options.large_file_threshold_mb;

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _guard = guard;
        let result = run_resource_sync_job(
            app_handle,
            provider,
            retry,
            threshold_override,
            approved_large,
        )
        .await;
        if let Err(error) = result {
            let mut runtime = resource_runtime().lock().unwrap();
            runtime.progress.status = "error".to_string();
            runtime.progress.current_file = None;
            runtime.progress.error_message = Some(error.message.clone());
            println!(
                "[resource-sync] start failed: {}:{}",
                error.code, error.message
            );
        }
        set_resource_sync_running(false);
    });
    resource_response_ok(if retry {
        "失败文件重试已启动"
    } else {
        "资源同步已启动"
    })
}

#[tauri::command]
pub async fn resource_sync_cancel() -> ResourceSyncActionResponse {
    let mut runtime = resource_runtime().lock().unwrap();
    if !runtime.running {
        return resource_response_ok("当前没有运行中的资源同步任务");
    }
    runtime.cancel_requested = true;
    resource_response_ok("已发送停止信号")
}

#[tauri::command]
pub async fn resource_sync_get_progress() -> ResourceSyncProgress {
    let runtime = resource_runtime().lock().unwrap();
    runtime.progress.clone()
}

#[tauri::command]
pub async fn resource_sync_get_status() -> Option<ResourceSyncStatusFile> {
    let runtime = resource_runtime().lock().unwrap();
    runtime.status_file.clone()
}

#[tauri::command]
pub async fn resource_sync_refresh(
    app: AppHandle,
) -> Result<Option<ResourceSyncStatusFile>, String> {
    let provider =
        build_resource_provider(&app).map_err(|e| format!("{}:{}", e.code, e.message))?;
    let status_file = refresh_resource_status(&app, &provider)
        .await
        .map_err(|e| format!("{}:{}", e.code, e.message))?;
    Ok(Some(status_file))
}

#[tauri::command]
pub async fn resource_sync_scan_local_large(
    app: AppHandle,
    threshold_mb: Option<u64>,
) -> Result<LocalLargeScanResult, String> {
    let provider =
        build_resource_provider(&app).map_err(|e| format!("{}:{}", e.code, e.message))?;
    scan_local_large_resources(&app, &provider, threshold_mb)
        .map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_plan(
    app: AppHandle,
    threshold_mb: Option<u64>,
) -> Result<ResourceSyncPlan, String> {
    let provider =
        build_resource_provider(&app).map_err(|e| format!("{}:{}", e.code, e.message))?;
    plan_resource_sync(&app, &provider, threshold_mb)
        .await
        .map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_download_file(
    app: AppHandle,
    file_name: String,
) -> ResourceSyncActionResponse {
    let provider = match build_resource_provider(&app) {
        Ok(provider) => provider,
        Err(error) => return resource_response_err(error),
    };
    match download_single_resource_file(&app, &provider, file_name).await {
        Ok(()) => resource_response_ok("文件下载完成"),
        Err(error) => resource_response_err(error),
    }
}

#[tauri::command]
pub async fn resource_sync_blacklist_list(
    app: AppHandle,
) -> Result<Vec<ResourceSyncBlacklistItem>, String> {
    list_upload_blacklist(&app).map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_blacklist_add(
    app: AppHandle,
    file_names: Vec<String>,
) -> Result<Vec<ResourceSyncBlacklistItem>, String> {
    add_upload_blacklist(&app, file_names).map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_blacklist_remove(
    app: AppHandle,
    file_names: Vec<String>,
) -> Result<Vec<ResourceSyncBlacklistItem>, String> {
    remove_upload_blacklist(&app, file_names).map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_skip_downloads_list(
    app: AppHandle,
) -> Result<Vec<LocalSkipDownloadItem>, String> {
    Ok(load_local_skip_downloads(&app))
}

#[tauri::command]
pub async fn resource_sync_skip_downloads_add(
    app: AppHandle,
    items: Vec<LocalSkipDownloadInput>,
) -> Result<Vec<LocalSkipDownloadItem>, String> {
    add_local_skip_downloads(&app, items).map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_skip_downloads_remove(
    app: AppHandle,
    file_names: Vec<String>,
) -> Result<Vec<LocalSkipDownloadItem>, String> {
    remove_local_skip_downloads(&app, file_names).map_err(|e| format!("{}:{}", e.code, e.message))
}

#[tauri::command]
pub async fn resource_sync_inspect_file(
    app: AppHandle,
    file_name: String,
) -> Result<MissingResourceInfo, String> {
    let provider = build_resource_provider(&app).ok();
    inspect_missing_resource_file(&app, provider.as_ref(), file_name)
        .map_err(|e| format!("{}:{}", e.code, e.message))
}
