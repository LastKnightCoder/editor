use flate2::read::MultiGzDecoder;
use sha2::{Digest, Sha256};
use std::io::Read;

pub(crate) fn decode(codec: &str, payload: &[u8]) -> Result<Vec<u8>, String> {
    let invalid = || "HISTORY_PAYLOAD_INVALID: 历史载荷损坏、编码不支持或超过大小上限".to_owned();
    let maximum = 8 * 1024 * 1024;
    if payload.is_empty() || payload.len() > maximum {
        return Err(invalid());
    }
    if codec == "raw" {
        return Ok(payload.to_vec());
    }
    if codec != "gzip-v1" || payload.len() < 54 {
        return Err(invalid());
    }
    let length = u32::from_le_bytes(payload[..4].try_into().map_err(|_| invalid())?) as usize;
    if length == 0 || length > maximum {
        return Err(invalid());
    }
    let mut state = Vec::with_capacity(length.min(64 * 1024));
    MultiGzDecoder::new(&payload[36..])
        .take(length as u64 + 1)
        .read_to_end(&mut state)
        .map_err(|_| invalid())?;
    if state.len() != length || Sha256::digest(&state)[..] != payload[4..36] {
        return Err(invalid());
    }
    Ok(state)
}
