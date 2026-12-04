use super::common::{
    ResourceSyncRateLimit, DEFAULT_RESOURCE_SYNC_RETRY_BACKOFF_MULTIPLIER,
    DEFAULT_RESOURCE_SYNC_RETRY_COUNT, DEFAULT_RESOURCE_SYNC_RETRY_DELAY_MS,
};
use super::context::SyncProvider;
use super::error::AppError;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::future::Future;
use std::path::Path;

const MANIFEST_FETCH_CONCURRENCY: usize = crate::plugin_files::MAX_FILE_TRANSFERS;

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ResourceRemoteFileInfo {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CachedRemoteManifest {
    pub(crate) name: String,
    pub(crate) size: u64,
    pub(crate) manifest_size: u64,
}

fn error(message: impl Into<String>) -> AppError {
    AppError::new("SYNC_PLUGIN_FAILED", message)
}
impl SyncProvider {
    pub(crate) async fn exists(&self, name: &str) -> Result<bool, AppError> {
        self.call("fileExists", Some(name), None)
            .await
            .map_err(error)?
            .as_bool()
            .ok_or_else(|| error("插件没有返回文件存在状态"))
    }
    pub(crate) async fn download(&self, name: &str) -> Result<Vec<u8>, AppError> {
        self.download_bytes(name).await.map_err(error)
    }

    pub(crate) async fn upload(&self, name: &str, content: &[u8]) -> Result<(), AppError> {
        if self
            .call("uploadFile", Some(name), Some(content))
            .await
            .map_err(error)?
            == true
        {
            Ok(())
        } else {
            Err(error("插件文件上传失败"))
        }
    }
}

fn load_manifest_cache(path: &Path) -> HashMap<String, CachedRemoteManifest> {
    let Ok(content) = fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

fn persist_manifest_cache(path: &Path, cache: &HashMap<String, CachedRemoteManifest>) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(content) = serde_json::to_string(cache) else {
        return;
    };
    let tmp = path.with_extension("manifests.tmp");
    if fs::write(&tmp, content).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

async fn resolve_remote_resources<F, Fut>(
    entries: Vec<ResourceRemoteFileInfo>,
    prefix: &str,
    known_local: &HashMap<String, (String, u64)>,
    cache: &mut HashMap<String, CachedRemoteManifest>,
    cache_dirty: &mut bool,
    is_cancelled: impl Fn() -> bool,
    fetch_manifest: F,
) -> Result<Vec<ResourceRemoteFileInfo>, AppError>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<(String, u64), AppError>>,
{
    let mut files = Vec::with_capacity(entries.len());
    let mut missing = Vec::new();
    let mut live_paths = HashSet::with_capacity(entries.len());

    for entry in entries {
        if !entry.path.starts_with(prefix) || !entry.path.ends_with(".json") {
            return Err(error("资源清单路径无效"));
        }
        live_paths.insert(entry.path.clone());
        if let Some(cached) = cache.get(&entry.path) {
            if entry.path == crate::chunked_sync::resource_object(&cached.name)
                && (entry.size == 0 || cached.manifest_size == entry.size)
            {
                files.push(ResourceRemoteFileInfo {
                    name: cached.name.clone(),
                    path: entry.path,
                    size: cached.size,
                });
                continue;
            }
        }
        // 本机已有的文件可直接按 sha256(name) 路径匹配，无需再拉远端清单
        if let Some((local_name, local_size)) = known_local.get(&entry.path) {
            files.push(ResourceRemoteFileInfo {
                name: local_name.clone(),
                path: entry.path,
                size: *local_size,
            });
            continue;
        }
        missing.push(entry);
    }

    if !missing.is_empty() {
        let mut stream = stream::iter(missing.into_iter().map(|entry| {
            let path = entry.path;
            let manifest_size = entry.size;
            let fut = fetch_manifest(path.clone());
            async move { (path, manifest_size, fut.await) }
        }))
        .buffer_unordered(MANIFEST_FETCH_CONCURRENCY);

        let mut first_error: Option<AppError> = None;
        while let Some((path, manifest_size, result)) = stream.next().await {
            match result {
                Ok((name, size)) => {
                    if path != crate::chunked_sync::resource_object(&name) {
                        if first_error.is_none() {
                            first_error = Some(error("资源清单身份不匹配"));
                        }
                    } else {
                        cache.insert(
                            path.clone(),
                            CachedRemoteManifest {
                                name: name.clone(),
                                size,
                                manifest_size,
                            },
                        );
                        *cache_dirty = true;
                        files.push(ResourceRemoteFileInfo { name, path, size });
                    }
                }
                Err(err) => {
                    if first_error.is_none() {
                        first_error = Some(err);
                    }
                }
            }
            if first_error.is_some() || is_cancelled() {
                if first_error.is_none() {
                    first_error = Some(AppError::new("RESOURCE_SYNC_CANCELLED", "同步已取消"));
                }
                break;
            }
        }
        if let Some(err) = first_error {
            return Err(err);
        }
    }

    let before_len = cache.len();
    cache.retain(|path, _| live_paths.contains(path));
    if cache.len() != before_len {
        *cache_dirty = true;
    }
    validate_files(&files, prefix)?;
    Ok(files)
}

pub(crate) async fn list_remote_resources(
    provider: &SyncProvider,
    known_local: &HashMap<String, (String, u64)>,
    cache_path: Option<&Path>,
    is_cancelled: impl Fn() -> bool,
) -> Result<Vec<ResourceRemoteFileInfo>, AppError> {
    let prefix = crate::chunked_sync::resource_prefix();
    let entries: Vec<ResourceRemoteFileInfo> = serde_json::from_value(
        provider
            .call("listFiles", Some(&prefix), None)
            .await
            .map_err(error)?,
    )
    .map_err(|e| error(e.to_string()))?;
    let mut cache = cache_path.map(load_manifest_cache).unwrap_or_default();
    let mut cache_dirty = false;
    let result = resolve_remote_resources(
        entries,
        &prefix,
        known_local,
        &mut cache,
        &mut cache_dirty,
        is_cancelled,
        |path| async move {
            let manifest = provider.chunk_manifest(&path).await.map_err(error)?;
            Ok((manifest.name, manifest.size))
        },
    )
    .await;
    // 即使中途断网，也保留本轮已拉取成功的清单缓存，下次续拉无需从头开始
    if cache_dirty {
        if let Some(path) = cache_path {
            persist_manifest_cache(path, &cache);
        }
    }
    result
}
pub(crate) fn sync_provider_name(_provider: &SyncProvider) -> String {
    "plugin".into()
}
pub(crate) fn sync_provider_rate_limit(_provider: &SyncProvider) -> ResourceSyncRateLimit {
    ResourceSyncRateLimit {
        retry_count: DEFAULT_RESOURCE_SYNC_RETRY_COUNT,
        retry_delay_ms: DEFAULT_RESOURCE_SYNC_RETRY_DELAY_MS,
        retry_backoff_multiplier: DEFAULT_RESOURCE_SYNC_RETRY_BACKOFF_MULTIPLIER,
    }
}
pub(crate) fn provider_status_file_name(
    provider: &SyncProvider,
) -> (String, HashMap<String, String>) {
    (
        format!(
            "chunked-v1-{}",
            crate::provider_settings::status_file_name(provider.id(), provider.config())
        ),
        HashMap::from([("pluginId".into(), provider.id().into())]),
    )
}

fn validate_files(files: &[ResourceRemoteFileInfo], prefix: &str) -> Result<(), AppError> {
    let mut names = std::collections::HashSet::new();
    for file in files {
        if file.name.is_empty()
            || matches!(file.name.as_str(), "." | "..")
            || file
                .name
                .chars()
                .any(|ch| ch == '/' || ch == '\\' || ch.is_control())
            || !names.insert(&file.name)
            || (!file.path.is_empty()
                && (!file.path.starts_with(prefix)
                    || file.path.split('/').any(|part| part == "." || part == "..")
                    || file.path.contains('\\')))
        {
            return Err(error("插件资源路径越界或文件名重复"));
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn remote_resource_paths_cannot_escape_local_directory() {
        let file = |name: &str, path: &str| ResourceRemoteFileInfo {
            name: name.into(),
            path: path.into(),
            size: 1,
        };
        assert!(
            validate_files(&[file("../setting.json", "resources/file")], "resources/").is_err()
        );
        assert!(
            validate_files(&[file("file", "resources/../setting.json")], "resources/").is_err()
        );
        assert!(validate_files(
            &[
                file("file", "resources/file"),
                file("file", "resources/other/file")
            ],
            "resources/"
        )
        .is_err());
        assert!(validate_files(&[file("图片.webp", "resources/图片.webp")], "resources/").is_ok());
    }

    #[tokio::test]
    async fn resolve_remote_resources_uses_cache_and_local_fast_path_and_preserves_partial_progress(
    ) {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };

        let prefix = crate::chunked_sync::resource_prefix();
        let local_path = crate::chunked_sync::resource_object("local.png");
        let cached_path = crate::chunked_sync::resource_object("cached.pdf");
        let fresh_path = crate::chunked_sync::resource_object("fresh.webp");
        let broken_path = crate::chunked_sync::resource_object("broken.bin");
        let stale_path = crate::chunked_sync::resource_object("stale.png");

        let known_local = HashMap::from([(local_path.clone(), ("local.png".into(), 123))]);
        let mut cache = HashMap::from([
            (
                cached_path.clone(),
                CachedRemoteManifest {
                    name: "cached.pdf".into(),
                    size: 4096,
                    manifest_size: 210,
                },
            ),
            (
                stale_path.clone(),
                CachedRemoteManifest {
                    name: "stale.png".into(),
                    size: 10,
                    manifest_size: 100,
                },
            ),
        ]);

        // 首轮：fresh 成功、broken 失败 -> 报错但 fresh 必须已记入缓存以便下次续拉
        let fetches = Arc::new(AtomicUsize::new(0));
        let mut dirty = false;
        let entries = vec![
            ResourceRemoteFileInfo {
                name: "local".into(),
                path: local_path.clone(),
                size: 180,
            },
            ResourceRemoteFileInfo {
                name: "cached".into(),
                path: cached_path.clone(),
                size: 210,
            },
            ResourceRemoteFileInfo {
                name: "fresh".into(),
                path: fresh_path.clone(),
                size: 220,
            },
            ResourceRemoteFileInfo {
                name: "broken".into(),
                path: broken_path.clone(),
                size: 230,
            },
        ];
        let err = resolve_remote_resources(
            entries,
            &prefix,
            &known_local,
            &mut cache,
            &mut dirty,
            || false,
            |path| {
                let fetches = fetches.clone();
                let fresh_path = fresh_path.clone();
                async move {
                    fetches.fetch_add(1, Ordering::SeqCst);
                    if path == fresh_path {
                        Ok(("fresh.webp".into(), 888))
                    } else {
                        Err(error("插件网络连接失败"))
                    }
                }
            },
        )
        .await
        .unwrap_err();
        assert!(err.message.contains("插件网络连接失败"));
        assert!(dirty);
        assert!(cache.contains_key(&fresh_path));
        assert_eq!(fetches.load(Ordering::SeqCst), 2);

        // 次轮：恢复后只拉取上次失败的 broken，其余命中本地与缓存；同时清理已失效的 stale
        let fetches2 = Arc::new(AtomicUsize::new(0));
        let mut dirty2 = false;
        let entries2 = vec![
            ResourceRemoteFileInfo {
                name: "local".into(),
                path: local_path.clone(),
                size: 180,
            },
            ResourceRemoteFileInfo {
                name: "cached".into(),
                path: cached_path.clone(),
                size: 210,
            },
            ResourceRemoteFileInfo {
                name: "fresh".into(),
                path: fresh_path.clone(),
                size: 220,
            },
            ResourceRemoteFileInfo {
                name: "broken".into(),
                path: broken_path.clone(),
                size: 230,
            },
        ];
        let resolved = resolve_remote_resources(
            entries2,
            &prefix,
            &known_local,
            &mut cache,
            &mut dirty2,
            || false,
            |path| {
                let fetches = fetches2.clone();
                let broken_path = broken_path.clone();
                async move {
                    fetches.fetch_add(1, Ordering::SeqCst);
                    assert_eq!(path, broken_path);
                    Ok(("broken.bin".into(), 999))
                }
            },
        )
        .await
        .expect("second pass should succeed");
        assert_eq!(fetches2.load(Ordering::SeqCst), 1);
        assert!(dirty2);
        assert!(!cache.contains_key(&stale_path));
        assert_eq!(resolved.len(), 4);

        // 第三轮：清单大小变化时缓存失效重拉，其余全部 0 请求
        let fetches3 = Arc::new(AtomicUsize::new(0));
        let mut dirty3 = false;
        let entries3 = vec![
            ResourceRemoteFileInfo {
                name: "cached".into(),
                path: cached_path.clone(),
                size: 350,
            },
            ResourceRemoteFileInfo {
                name: "fresh".into(),
                path: fresh_path.clone(),
                size: 220,
            },
        ];
        let resolved3 = resolve_remote_resources(
            entries3,
            &prefix,
            &known_local,
            &mut cache,
            &mut dirty3,
            || false,
            |path| {
                let fetches = fetches3.clone();
                let cached_path = cached_path.clone();
                async move {
                    fetches.fetch_add(1, Ordering::SeqCst);
                    assert_eq!(path, cached_path);
                    Ok(("cached.pdf".into(), 8192))
                }
            },
        )
        .await
        .expect("changed manifest size should refetch");
        assert_eq!(fetches3.load(Ordering::SeqCst), 1);
        assert_eq!(
            resolved3
                .iter()
                .find(|item| item.name == "cached.pdf")
                .map(|item| item.size),
            Some(8192)
        );
    }
}
