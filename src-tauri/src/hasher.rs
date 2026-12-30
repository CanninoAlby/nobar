use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use nobar_protocol::FileIdentity;
use thiserror::Error;

pub const PARTIAL_HASH_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Debug, Error)]
pub enum HashError {
    #[error("Could not find or open this video file: {0}")]
    Io(#[from] std::io::Error),
    #[error("Could not finish checking this video file: {0}")]
    Join(#[from] tokio::task::JoinError),
}

pub async fn compute_partial_file_identity(
    path: impl AsRef<Path>,
    duration_secs: Option<f64>,
) -> Result<FileIdentity, HashError> {
    let owned = path.as_ref().to_path_buf();
    tokio::task::spawn_blocking(move || compute_partial_file_identity_sync(&owned, duration_secs))
        .await?
}

pub fn compute_partial_file_identity_sync(
    path: &Path,
    duration_secs: Option<f64>,
) -> Result<FileIdentity, HashError> {
    let mut file = File::open(path)?;
    let file_size = file.metadata()?.len();
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown".to_string());

    let mut hasher = blake3::Hasher::new();
    hasher.update(&file_size.to_le_bytes());

    let mut buf = vec![0u8; PARTIAL_HASH_CHUNK_BYTES];
    let head_read = read_up_to(&mut file, &mut buf)?;
    hasher.update(&buf[..head_read]);

    if file_size > PARTIAL_HASH_CHUNK_BYTES as u64 {
        let tail_offset = file_size - PARTIAL_HASH_CHUNK_BYTES as u64;
        file.seek(SeekFrom::Start(tail_offset))?;
        let tail_read = read_up_to(&mut file, &mut buf)?;
        hasher.update(&buf[..tail_read]);
    }

    Ok(FileIdentity {
        file_name,
        file_size,
        partial_hash: hasher.finalize().to_hex().to_string(),
        duration_secs,
    })
}

fn read_up_to(file: &mut File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        let n = file.read(&mut buf[total..])?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn hashes_small_files_under_chunk_size() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.mkv");
        let b = dir.path().join("b.mkv");
        let c = dir.path().join("c.mkv");
        std::fs::write(&a, b"hello world").unwrap();
        std::fs::write(&b, b"hello world").unwrap();
        std::fs::write(&c, b"hello worlX").unwrap();

        let id_a = compute_partial_file_identity(&a, Some(10.0)).await.unwrap();
        let id_b = compute_partial_file_identity(&b, Some(10.0)).await.unwrap();
        let id_c = compute_partial_file_identity(&c, Some(10.0)).await.unwrap();

        assert_eq!(id_a.file_size, 11);
        assert_eq!(id_a.partial_hash, id_b.partial_hash);
        assert_ne!(id_a.partial_hash, id_c.partial_hash);
    }

    #[tokio::test]
    async fn hashes_head_and_tail_of_large_files() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("large_a.mkv");
        let b = dir.path().join("large_b.mkv");

        let size = PARTIAL_HASH_CHUNK_BYTES * 3;
        let mut data_a = vec![1u8; size];
        let mut data_b = data_a.clone();
        data_b[size - 1] = 2u8; // mutate last byte only

        std::fs::write(&a, &data_a).unwrap();
        std::fs::write(&b, &data_b).unwrap();

        let id_a = compute_partial_file_identity(&a, None).await.unwrap();
        let id_b = compute_partial_file_identity(&b, None).await.unwrap();
        assert_ne!(id_a.partial_hash, id_b.partial_hash);

        // Mutating middle byte only stays identical because partial hash covers head + tail 64 KiB
        data_a[PARTIAL_HASH_CHUNK_BYTES + 100] = 9u8;
        std::fs::write(&b, &data_a).unwrap();
        let id_mid = compute_partial_file_identity(&b, None).await.unwrap();
        assert_eq!(id_a.partial_hash, id_mid.partial_hash);
    }
}
