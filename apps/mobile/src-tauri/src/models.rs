use std::collections::HashMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseItem {
    pub name: String,
    pub version: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapResponse {
    pub app_dir: String,
    pub setting_path: String,
    pub active_database: String,
    pub databases: Vec<DatabaseItem>,
    pub needs_database: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseListResponse {
    pub active_database: String,
    pub databases: Vec<DatabaseItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveDatabaseResponse {
    pub active_database: String,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardListItem {
    pub id: i64,
    pub content_id: i64,
    pub update_time: i64,
    pub tags: Vec<String>,
    pub excerpt: String,
    pub content: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardDetailResponse {
    pub id: i64,
    pub content_id: i64,
    pub create_time: i64,
    pub update_time: i64,
    pub tags: Vec<String>,
    pub links: Vec<i64>,
    pub content: serde_json::Value,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentCardMeta {
    pub id: i64,
    pub create_time: i64,
    pub update_time: i64,
    pub tags: Vec<String>,
    pub links: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentDetailResponse {
    pub library_source_id: Option<String>,
    pub contracts: Option<serde_json::Value>,
    pub revision: Option<String>,
    pub document_id: Option<String>,
    pub content_id: i64,
    pub create_time: i64,
    pub update_time: i64,
    pub content: serde_json::Value,
    pub count: i64,
    pub card: Option<ContentCardMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardsOverviewResponse {
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
    pub query: String,
    pub search_mode: String,
    pub items: Vec<CardListItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntityKindFilter {
    pub plugin_id: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntityMetadata {
    pub plugin_id: String,
    pub kind: String,
    pub label: String,
    pub icon: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntityTarget {
    pub kind: String,
    pub id: i64,
    pub plugin_id: String,
    pub entity_kind: String,
    pub created_at: i64,
    pub content_id: i64,
    pub content_created_at: i64,
    pub title: String,
    pub label: String,
    pub icon: String,
}

impl PluginEntityTarget {
    pub fn metadata(&self) -> PluginEntityMetadata {
        PluginEntityMetadata {
            plugin_id: self.plugin_id.clone(),
            kind: self.entity_kind.clone(),
            label: self.label.clone(),
            icon: self.icon.clone(),
            created_at: self.created_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSearchResult {
    pub id: i64,
    #[serde(rename = "type")]
    pub result_type: String,
    pub title: String,
    pub excerpt: String,
    pub content_id: Option<i64>,
    pub update_time: i64,
    pub score: f64,
    pub date: Option<String>,
    pub container_id: Option<i64>,
    pub container_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_entity: Option<PluginEntityMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSearchResponse {
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
    pub query: String,
    pub search_mode: String,
    pub items: Vec<UnifiedSearchResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncVersionResponse {
    pub database_name: String,
    pub local_version: u64,
    pub remote_version: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncActionResponse {
    pub ok: bool,
    pub code: Option<String>,
    pub message: String,
    pub database_name: String,
    pub local_version: u64,
    pub remote_version: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum DatabaseSyncStatus {
    PrepareUpload,
    PrepareDownload,
    CheckLocalSessions,
    CreateSnapshot,
    VerifyRemote,
    PublishVersion,
    SaveState,
    UploadComplete,
    ReadDatabaseManifest,
    ReadSessionsManifest,
    BackupReplace,
    UpdateIndexVersion,
    DownloadComplete,
    UploadDatabaseProgress {
        done: u64,
        total: u64,
    },
    DownloadDatabase {
        done: u64,
        total: u64,
    },
    UploadSessionsProgress {
        done: u64,
        total: u64,
        skipped: u64,
    },
    DownloadSessions {
        done: u64,
        total: u64,
        reused: u64,
        downloaded: u64,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncProgress {
    pub value: f64,
    pub status: DatabaseSyncStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSchemaStatusResponse {
    pub database_name: String,
    pub main_schema_version: i64,
    pub index_schema_version: i64,
    pub main_schema_hash: String,
    pub index_schema_hash: String,
    pub main_table_count: i64,
    pub index_table_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ResourceSyncStatus {
    Pending,
    Syncing,
    Synced,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceFileSyncStatus {
    pub sync_status: ResourceSyncStatus,
    pub sync_direction: Option<String>,
    pub file_size: Option<u64>,
    pub last_sync_time: Option<u64>,
    pub error_message: Option<String>,
    pub retry_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSyncStatusFile {
    pub provider: String,
    pub config: HashMap<String, String>,
    pub last_sync_time: Option<u64>,
    pub files: HashMap<String, ResourceFileSyncStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSyncProgress {
    pub total_files: u64,
    pub processed_files: u64,
    pub current_file: Option<String>,
    pub status: String,
    pub upload_count: u64,
    pub download_count: u64,
    pub skipped_count: u64,
    pub error_count: u64,
    pub start_time: Option<u64>,
    #[serde(default)]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSyncActionResponse {
    pub ok: bool,
    pub code: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LargeFileCandidate {
    pub name: String,
    pub direction: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSyncPlan {
    pub threshold_mb: u64,
    pub normal_upload_count: u64,
    pub normal_download_count: u64,
    pub normal_total_bytes: u64,
    pub large_pending: Vec<LargeFileCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLargeScanResult {
    pub threshold_mb: u64,
    pub normal_upload_count: u64,
    pub normal_total_bytes: u64,
    pub large_pending: Vec<LargeFileCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSyncBlacklistItem {
    pub id: i64,
    pub file_name: String,
    pub create_time: i64,
    pub update_time: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSkipDownloadItem {
    pub file_name: String,
    pub file_size: Option<u64>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSkipDownloadInput {
    pub file_name: String,
    pub file_size: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSyncStartOptions {
    #[serde(default)]
    pub approved_large_files: Option<Vec<String>>,
    #[serde(default)]
    pub large_file_threshold_mb: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingResourceInfo {
    pub file_name: String,
    pub reason: String,
    pub file_size: Option<u64>,
    pub can_download: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingWriteResponse {
    pub ok: bool,
    pub code: Option<String>,
    pub message: String,
}

#[cfg(test)]
mod sync_progress_contract_tests {
    use super::{DatabaseSyncStatus, SyncProgress};

    #[test]
    fn transfer_progress_serializes_identity_and_raw_counts() {
        let progress = SyncProgress {
            value: 72.5,
            status: DatabaseSyncStatus::DownloadSessions {
                done: 3,
                total: 7,
                reused: 1_048_576,
                downloaded: 17,
            },
        };
        let encoded = serde_json::to_value(progress).unwrap();
        assert_eq!(
            encoded,
            serde_json::json!({
                "value": 72.5,
                "status": {
                    "kind": "download-sessions",
                    "done": 3,
                    "total": 7,
                    "reused": 1_048_576,
                    "downloaded": 17,
                }
            })
        );
        println!("SYNC_PROGRESS_PAYLOAD={encoded}");
    }
}
