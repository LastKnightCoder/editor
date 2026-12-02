use crate::chunked_sync::{hash, protocol, Chunk, Manifest};
use crate::plugin_files::TemporaryFile;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

pub(crate) fn id(reference: &str) -> Result<&str, String> {
    let value = reference
        .strip_prefix("tau-resource:")
        .ok_or("RESOURCE_INVALID: 资源引用无效")?;
    if value.len() != 64
        || !value
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
    {
        return Err("RESOURCE_INVALID: 资源身份无效".into());
    }
    Ok(value)
}

pub(crate) fn manifest(raw: &str, expected: &str) -> Result<Manifest, String> {
    let parsed = Manifest::parse(raw.as_bytes())?;
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    if parsed.name != "resource"
        || parsed.root_hash != expected
        || serde_json::to_value(&parsed).map_err(|e| e.to_string())? != value
    {
        return Err("RESOURCE_INVALID: 资源清单与身份不一致".into());
    }
    Ok(parsed)
}

fn directory(root: &Path, check: &impl Fn() -> Result<(), String>) -> Result<(), String> {
    for path in [root.to_owned(), root.join("chunks"), root.join("blobs")] {
        check()?;
        fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        let info = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !info.is_dir() || info.file_type().is_symlink() {
            return Err("RESOURCE_INVALID: 缓存目录不是普通目录".into());
        }
    }
    Ok(())
}

pub(crate) fn file_path(root: &Path, manifest: &Manifest) -> PathBuf {
    root.join("blobs")
        .join(format!("{}.bin", manifest.root_hash))
}
fn chunk_path(root: &Path, digest: &str) -> PathBuf {
    root.join("chunks").join(format!("{digest}.part"))
}

fn ordinary_file(path: &Path, size: u64) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(info) => Ok(info.is_file() && !info.file_type().is_symlink() && info.len() == size),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn read_chunk(
    root: &Path,
    chunk: &Chunk,
    check: &impl Fn() -> Result<(), String>,
) -> Result<Option<Vec<u8>>, String> {
    check()?;
    let path = chunk_path(root, &chunk.sha256);
    if !ordinary_file(&path, chunk.size)? {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    check()?;
    Ok((bytes.len() as u64 == chunk.size && hash(&bytes) == chunk.sha256).then_some(bytes))
}

pub(crate) fn install_chunk(
    root: &Path,
    chunk: &Chunk,
    bytes: &[u8],
    check: &impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    if bytes.len() as u64 != chunk.size || hash(bytes) != chunk.sha256 {
        return Err("RESOURCE_CORRUPT: 资源分片校验失败".into());
    }
    directory(root, check)?;
    if read_chunk(root, chunk, check)?.is_some() {
        return Ok(());
    }
    let temporary = TemporaryFile::new_in(root)?;
    let mut file = File::options()
        .write(true)
        .truncate(true)
        .open(&temporary.path)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    drop(file);
    check()?;
    fs::rename(&temporary.path, chunk_path(root, &chunk.sha256)).map_err(|e| e.to_string())
}

pub(crate) fn verify(
    root: &Path,
    manifest: &Manifest,
    check: &impl Fn() -> Result<(), String>,
) -> Result<bool, String> {
    check()?;
    let path = file_path(root, manifest);
    if !ordinary_file(&path, manifest.size)? {
        return Ok(false);
    }
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    for chunk in &manifest.chunks {
        check()?;
        let mut bytes = vec![0; chunk.size as usize];
        if let Err(error) = file.read_exact(&mut bytes) {
            if error.kind() == std::io::ErrorKind::UnexpectedEof {
                return Ok(false);
            }
            return Err(error.to_string());
        }
        if hash(&bytes) != chunk.sha256 {
            return Ok(false);
        }
    }
    let mut trailing = [0];
    check()?;
    Ok(file.read(&mut trailing).map_err(|e| e.to_string())? == 0)
}

pub(crate) fn recover_chunk(
    root: &Path,
    manifest: &Manifest,
    index: usize,
    check: &impl Fn() -> Result<(), String>,
) -> Result<Option<Vec<u8>>, String> {
    let chunk = manifest
        .chunks
        .get(index)
        .ok_or("RESOURCE_INVALID: 分片位置无效")?;
    if let Some(bytes) = read_chunk(root, chunk, check)? {
        return Ok(Some(bytes));
    }
    let path = file_path(root, manifest);
    if !ordinary_file(&path, manifest.size)? {
        return Ok(None);
    }
    let offset = manifest
        .chunks
        .iter()
        .take(index)
        .map(|chunk| chunk.size)
        .sum();
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut bytes = vec![0; chunk.size as usize];
    if let Err(error) = file.read_exact(&mut bytes) {
        if error.kind() == std::io::ErrorKind::UnexpectedEof {
            return Ok(None);
        }
        return Err(error.to_string());
    }
    if hash(&bytes) != chunk.sha256 {
        return Ok(None);
    }
    install_chunk(root, chunk, &bytes, check)?;
    Ok(Some(bytes))
}

/** 只从已校验分片装配；中断时保留分片，完整原件落盘前不记可用回执。 */
pub(crate) fn assemble(
    root: &Path,
    manifest: &Manifest,
    check: &impl Fn() -> Result<(), String>,
) -> Result<bool, String> {
    directory(root, check)?;
    if verify(root, manifest, check)? {
        return Ok(true);
    }
    let temporary = TemporaryFile::new_in(root)?;
    let mut file = File::options()
        .write(true)
        .truncate(true)
        .open(&temporary.path)
        .map_err(|e| e.to_string())?;
    for chunk in &manifest.chunks {
        let Some(bytes) = read_chunk(root, chunk, check)? else {
            return Ok(false);
        };
        file.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    check()?;
    fs::rename(&temporary.path, file_path(root, manifest)).map_err(|e| e.to_string())?;
    Ok(true)
}

pub(crate) fn import(
    root: &Path,
    source: &Path,
    check: &impl Fn() -> Result<(), String>,
) -> Result<Manifest, String> {
    directory(root, check)?;
    let mut file = File::open(source).map_err(|e| e.to_string())?;
    let before = file.metadata().map_err(|e| e.to_string())?;
    if !before.is_file() || before.len() > 9_007_199_254_740_991 {
        return Err("RESOURCE_INVALID: 来源不是普通文件".into());
    }
    let mut manifest = Manifest {
        format: protocol().format.clone(),
        version: protocol().version,
        name: "resource".into(),
        size: before.len(),
        root_hash: String::new(),
        chunks: vec![],
    };
    let mut offset = 0;
    while offset < before.len() {
        check()?;
        let mut bytes =
            vec![0; std::cmp::min(protocol().chunk_bytes as u64, before.len() - offset) as usize];
        file.read_exact(&mut bytes)
            .map_err(|_| "RESOURCE_CHANGED: 导入期间来源长度变化，原件保留")?;
        let chunk = Chunk {
            size: bytes.len() as u64,
            sha256: hash(&bytes),
        };
        install_chunk(root, &chunk, &bytes, check)?;
        offset += chunk.size;
        manifest.chunks.push(chunk);
        if manifest.chunks.len() * 100 > protocol().manifest_bytes {
            return Err("RESOURCE_CAPACITY: 资源清单超过预算".into());
        }
    }
    let mut trailing = [0];
    let after = file.metadata().map_err(|e| e.to_string())?;
    if file.read(&mut trailing).map_err(|e| e.to_string())? != 0
        || before.len() != after.len()
        || before.modified().map_err(|e| e.to_string())?
            != after.modified().map_err(|e| e.to_string())?
    {
        return Err("RESOURCE_CHANGED: 导入期间来源变化，原件保留".into());
    }
    manifest.root_hash = hash(&manifest.root_payload());
    let raw = serde_json::to_value(&manifest)
        .map_err(|e| e.to_string())?
        .to_string();
    self::manifest(&raw, &manifest.root_hash)?;
    check()?;
    if !assemble(root, &manifest, check)? {
        return Err("RESOURCE_CORRUPT: 本机分片不完整".into());
    }
    Ok(manifest)
}

#[cfg(test)]
#[path = "replica_resource_files_tests.rs"]
mod tests;
