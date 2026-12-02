// 隔离对端直接编译移动端同步源文件，文件存储替代插件传输，目录布局保持移动端现状。
#![allow(dead_code)]
extern crate self as tauri;
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub struct AppHandle {
    root: PathBuf,
}
mod setting {
    pub fn resolve_app_dir(app: &crate::AppHandle) -> Result<std::path::PathBuf, String> {
        Ok(app.root.clone())
    }
}
mod logger {
    pub fn info(_: String) {}
    pub fn warn(_: String) {}
}
mod models {
    include!(concat!(
        env!("TAU_REPOSITORY_ROOT"),
        "/apps/mobile/src-tauri/src/models.rs"
    ));
}
mod resource_upload {
    pub const THUMB_SUFFIX: &str = "_thumb.webp";
}
mod ai {
    pub mod store {
        pub fn safe_file(name: &str) -> Result<(), String> {
            if name.is_empty() || matches!(name, "." | "..") || name.contains(['/', '\\']) {
                Err("invalid fixture file".into())
            } else {
                Ok(())
            }
        }
    }
}
mod provider_settings {
    pub fn status_file_name(id: &str, _: &serde_json::Value) -> String {
        format!("fixture-{id}.json")
    }
}
mod plugin_files {
    pub struct TemporaryFile {
        pub path: std::path::PathBuf,
    }
    impl Drop for TemporaryFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}
mod plugin_provider {
    use super::*;
    #[derive(Clone)]
    pub struct PluginProvider {
        pub cloud: PathBuf,
        pub temporary: PathBuf,
        pub fault: Option<String>,
    }
    impl PluginProvider {
        fn object(&self, name: &str) -> Result<PathBuf, String> {
            if name.starts_with('/')
                || name.contains('\\')
                || name.split('/').any(|part| matches!(part, "" | "." | ".."))
            {
                return Err("invalid object".into());
            }
            Ok(self.cloud.join(name))
        }
        fn check(&self, method: &str, name: &str) -> Result<(), String> {
            if self.fault.as_deref() == Some(method) && name.contains("/chunks/") {
                return Err("injected transfer failure".into());
            }
            Ok(())
        }
        pub fn id(&self) -> &str {
            "test.sync"
        }
        pub fn config(&self) -> &Value {
            static CONFIG: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
            CONFIG.get_or_init(|| json!({}))
        }
        pub async fn call(
            &self,
            method: &str,
            name: Option<&str>,
            bytes: Option<&[u8]>,
        ) -> Result<Value, String> {
            let name = name.unwrap_or("");
            self.check(method, name)?;
            if method == "listFiles" {
                fn visit(root: &Path, dir: &Path, out: &mut Vec<Value>) -> io::Result<()> {
                    if !dir.exists() {
                        return Ok(());
                    }
                    for entry in fs::read_dir(dir)? {
                        let entry = entry?;
                        let info = entry.file_type()?;
                        if info.is_dir() {
                            visit(root, &entry.path(), out)?;
                        } else if info.is_file() {
                            out.push(json!({"name":entry.file_name().to_string_lossy(),"path":entry.path().strip_prefix(root).unwrap().to_string_lossy().replace('\\',"/"),"size":entry.metadata()?.len()}));
                        }
                    }
                    Ok(())
                }
                let mut files = Vec::new();
                visit(
                    &self.cloud,
                    &self.object(name.trim_end_matches('/'))?,
                    &mut files,
                )
                .map_err(|e| e.to_string())?;
                return Ok(json!(files));
            }
            let filename = self.object(name)?;
            match method {
                "fileExists" => Ok(json!(filename.is_file())),
                "uploadFile" => {
                    fs::create_dir_all(filename.parent().unwrap()).map_err(|e| e.to_string())?;
                    fs::write(filename, bytes.ok_or("missing bytes")?)
                        .map_err(|e| e.to_string())?;
                    Ok(json!(true))
                }
                _ => Err(format!("unsupported transport method {method}")),
            }
        }
        pub async fn download_object(&self, object: &str, limit: u64) -> Result<Vec<u8>, String> {
            self.check("downloadFile", object)?;
            let filename = self.object(object)?;
            if fs::metadata(&filename).map_err(|e| e.to_string())?.len() > limit {
                return Err("object exceeds limit".into());
            }
            fs::read(filename).map_err(|e| e.to_string())
        }
        pub async fn download_bytes(&self, object: &str) -> Result<Vec<u8>, String> {
            self.download_object(
                object,
                crate::chunked_sync::protocol().manifest_bytes as u64,
            )
            .await
        }
        pub fn new_temporary(&self) -> Result<crate::plugin_files::TemporaryFile, String> {
            fs::create_dir_all(&self.temporary).map_err(|e| e.to_string())?;
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let path = self.temporary.join(format!(
                "{}-{}.tmp",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|e| e.to_string())?;
            Ok(crate::plugin_files::TemporaryFile { path })
        }
    }
}
mod chunked_sync {
    include!(concat!(
        env!("TAU_REPOSITORY_ROOT"),
        "/apps/mobile/src-tauri/src/chunked_sync.rs"
    ));
}
mod sync {
    pub mod context {
        pub use crate::plugin_provider::PluginProvider as SyncProvider;
    }
    pub mod error {
        include!(concat!(
            env!("TAU_REPOSITORY_ROOT"),
            "/apps/mobile/src-tauri/src/sync/error.rs"
        ));
    }
    pub mod common {
        include!(concat!(
            env!("TAU_REPOSITORY_ROOT"),
            "/apps/mobile/src-tauri/src/sync/common.rs"
        ));
    }
    pub mod providers {
        include!(concat!(
            env!("TAU_REPOSITORY_ROOT"),
            "/apps/mobile/src-tauri/src/sync/providers/mod.rs"
        ));
    }
    pub mod resource_core {
        include!(concat!(
            env!("TAU_REPOSITORY_ROOT"),
            "/apps/mobile/src-tauri/src/sync/resource_core.rs"
        ));
    }
    pub(crate) use resource_core::should_cancel_resource_sync;
}

async fn execute(input: Value) -> Result<Value, String> {
    let text = |key: &str| input[key].as_str().ok_or_else(|| format!("missing {key}"));
    let root = PathBuf::from(text("root")?);
    let provider = plugin_provider::PluginProvider {
        cloud: PathBuf::from(text("cloud")?),
        temporary: root.join("plugin-transfers"),
        fault: input["fault"].as_str().map(str::to_owned),
    };
    match text("action")? {
        "resources" => {
            sync::resource_core::set_resource_sync_running(false);
            sync::resource_core::run_resource_sync_job(
                AppHandle { root },
                provider,
                input["retry"].as_bool().unwrap_or(false),
            )
            .await
            .map_err(|e| format!("{}:{}", e.code, e.message))?;
            let state = sync::resource_core::resource_runtime().lock().unwrap();
            Ok(json!({"progress":state.progress,"status":state.status_file}))
        }
        "download" => {
            let temp = provider
                .download_resource_chunked(text("object")?, text("name")?)
                .await?;
            let target = root.join(text("target")?);
            fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
            fs::rename(&temp.path, target).map_err(|e| e.to_string())?;
            Ok(json!({"ok":true}))
        }
        "upload" => {
            provider
                .upload_chunked_named(text("object")?, text("name")?, &root.join(text("target")?))
                .await?;
            Ok(json!({"ok":true}))
        }
        "objects" => {
            let name = text("name")?;
            Ok(
                json!({"database":chunked_sync::database_file_object(name),"version":chunked_sync::database_version_object(name),"sessions":chunked_sync::database_sessions_object(name)}),
            )
        }
        _ => Err("unknown fixture action".into()),
    }
}
#[tokio::main(flavor = "current_thread")]
async fn main() {
    for line in io::stdin().lock().lines() {
        let output = match line
            .map_err(|e| e.to_string())
            .and_then(|line| serde_json::from_str::<Value>(&line).map_err(|e| e.to_string()))
        {
            Ok(value) => match execute(value).await {
                Ok(result) => json!({"ok":true,"result":result}),
                Err(error) => json!({"ok":false,"error":error}),
            },
            Err(error) => json!({"ok":false,"error":error}),
        };
        println!("{}", output);
        let _ = io::stdout().flush();
    }
}
