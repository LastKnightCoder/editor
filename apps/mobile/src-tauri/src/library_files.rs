//! 本机新库按规范名摘要隔离。旧版根目录主库按原路径打开，派生索引单独存放。
use rusqlite::{Connection, OpenFlags};
use std::fs;
use std::path::{Path, PathBuf};

fn library_dir(root: &Path, name: &str) -> PathBuf {
    root.join("libraries")
        .join(crate::chunked_sync::hash(name.as_bytes()))
}

fn main_filename(name: &str) -> &str {
    // Android 的路径分量最多 255 字节，SQLite 还会追加 -journal、-wal 或 -shm。
    if name.len() + "-journal".len() <= 255 {
        name
    } else {
        "data.db"
    }
}

pub fn main_path(root: &Path, name: &str) -> PathBuf {
    let directory = library_dir(root, name);
    if directory.is_dir() {
        directory.join(main_filename(name))
    } else {
        root.join(name)
    }
}

pub fn auxiliary_path(root: &Path, name: &str, group: &str, legacy: &str) -> PathBuf {
    let directory = library_dir(root, name);
    if directory.is_dir() {
        directory.join(group)
    } else {
        root.join(group).join(legacy)
    }
}

pub fn install_journal(root: &Path, name: &str) -> PathBuf {
    let dir = library_dir(root, name);
    if dir.is_dir() {
        dir.join("install.json")
    } else {
        root.join("ai-installs").join(format!("{name}.json"))
    }
}

pub fn index_path(main: &Path) -> PathBuf {
    main.with_file_name("indexes")
        .join(main.file_name().expect("主库文件名缺失"))
}

#[derive(PartialEq, Eq)]
enum DatabaseKind {
    Library,
    Index,
    Other,
}

fn database_kind(path: &Path) -> Result<DatabaseKind, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| error.to_string())?;
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='cards'),
                EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='index_meta')",
        [],
        |row| {
            Ok(if row.get::<_, bool>(0)? {
                DatabaseKind::Library
            } else if row.get::<_, bool>(1)? {
                DatabaseKind::Index
            } else {
                DatabaseKind::Other
            })
        },
    )
    .map_err(|error| error.to_string())
}

fn entries(directory: &Path) -> Result<Vec<fs::DirEntry>, String> {
    match fs::read_dir(directory) {
        Ok(entries) => entries
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

pub fn discover(root: &Path) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for entry in entries(root)? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().map_err(|e| e.to_string())?.is_file()
            && name.ends_with(".db")
            && crate::setting::stored_database_name(&name).as_ref() == Ok(&name)
            && (name == crate::setting::DEFAULT_DATABASE_NAME
                || database_kind(&entry.path())? == DatabaseKind::Library)
        {
            names.push(name);
        }
    }
    names.extend(managed_names(root)?);
    names.sort();
    names.dedup();
    Ok(names)
}

pub fn managed_names(root: &Path) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for entry in entries(&root.join("libraries"))? {
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir()
            || entry.file_name().to_string_lossy().starts_with('.')
        {
            continue;
        }
        let name = fs::read_to_string(entry.path().join("name")).map_err(|e| e.to_string())?;
        if crate::setting::stored_database_name(&name).as_ref() != Ok(&name)
            || library_dir(root, &name) != entry.path()
        {
            return Err("DB_OPEN_FAILED: 数据库目录与登记名称不匹配".into());
        }
        if entry.path().join(main_filename(&name)).is_file() {
            names.push(name);
        }
    }
    Ok(names)
}

pub fn create(
    root: &Path,
    name: &str,
    initialize: impl FnOnce(&Path) -> Result<(), String>,
    register: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let destination = library_dir(root, name);
    let legacy = root.join(name);
    if destination.exists()
        || (legacy.exists()
            && (!name.ends_with(".index.db") || database_kind(&legacy)? != DatabaseKind::Index))
    {
        return Err("DB_ALREADY_EXISTS: 该数据库已存在".into());
    }
    let parent = destination.parent().unwrap();
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let stage = parent.join(format!(".{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let result = (|| {
        fs::write(stage.join("name"), name).map_err(|e| e.to_string())?;
        initialize(&stage.join(main_filename(name)))?;
        fs::rename(&stage, &destination).map_err(|e| e.to_string())?;
        if let Err(error) = register() {
            // 退回本次创建的暂存目录；中断遗留的完整主库可在启动时重新登记。
            fs::rename(&destination, &stage)
                .map_err(|e| format!("{error}（回滚登记失败：{e}）"))?;
            return Err(error);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}
