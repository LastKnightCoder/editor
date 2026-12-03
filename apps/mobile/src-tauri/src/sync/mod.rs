mod common;
mod context;
mod db_commands;
mod error;
mod providers;
mod resource_commands;
mod resource_core;

pub use db_commands::{
    __cmd__sync_check_versions, __cmd__sync_download_database, __cmd__sync_upload_database,
    __tauri_command_name_sync_check_versions, __tauri_command_name_sync_download_database,
    __tauri_command_name_sync_upload_database,
};
pub use db_commands::{sync_check_versions, sync_download_database, sync_upload_database};
pub use resource_commands::{
    __cmd__resource_sync_blacklist_add, __cmd__resource_sync_blacklist_list,
    __cmd__resource_sync_blacklist_remove, __cmd__resource_sync_cancel,
    __cmd__resource_sync_download_file, __cmd__resource_sync_get_progress,
    __cmd__resource_sync_get_status, __cmd__resource_sync_inspect_file,
    __cmd__resource_sync_plan, __cmd__resource_sync_refresh,
    __cmd__resource_sync_retry_failed, __cmd__resource_sync_scan_local_large,
    __cmd__resource_sync_skip_downloads_add, __cmd__resource_sync_skip_downloads_list,
    __cmd__resource_sync_skip_downloads_remove, __cmd__resource_sync_start,
    __tauri_command_name_resource_sync_blacklist_add,
    __tauri_command_name_resource_sync_blacklist_list,
    __tauri_command_name_resource_sync_blacklist_remove,
    __tauri_command_name_resource_sync_cancel, __tauri_command_name_resource_sync_download_file,
    __tauri_command_name_resource_sync_get_progress,
    __tauri_command_name_resource_sync_get_status, __tauri_command_name_resource_sync_inspect_file,
    __tauri_command_name_resource_sync_plan,
    __tauri_command_name_resource_sync_refresh, __tauri_command_name_resource_sync_retry_failed,
    __tauri_command_name_resource_sync_scan_local_large,
    __tauri_command_name_resource_sync_skip_downloads_add,
    __tauri_command_name_resource_sync_skip_downloads_list,
    __tauri_command_name_resource_sync_skip_downloads_remove,
    __tauri_command_name_resource_sync_start,
};
pub use resource_commands::{
    resource_sync_blacklist_add, resource_sync_blacklist_list, resource_sync_blacklist_remove,
    resource_sync_cancel, resource_sync_download_file, resource_sync_get_progress,
    resource_sync_get_status, resource_sync_inspect_file, resource_sync_plan,
    resource_sync_refresh,
    resource_sync_retry_failed, resource_sync_scan_local_large, resource_sync_skip_downloads_add,
    resource_sync_skip_downloads_list, resource_sync_skip_downloads_remove, resource_sync_start,
};

pub(crate) use resource_core::should_cancel_resource_sync;
