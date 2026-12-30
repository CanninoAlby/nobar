use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::config::AppConfig;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BinarySource {
    Manual,
    AppLocal,
    SystemPath,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryInfo {
    pub name: String,
    pub available: bool,
    pub source: BinarySource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub download_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryReport {
    pub mpv: BinaryInfo,
    pub ytdlp: BinaryInfo,
}

pub fn detect_binaries(config: &AppConfig, local_bin_dir: Option<&Path>) -> BinaryReport {
    BinaryReport {
        mpv: detect_single(
            "mpv",
            config.mpv_path.as_deref(),
            local_bin_dir,
            "https://mpv.io/installation/",
            "--version",
        ),
        ytdlp: detect_single(
            "yt-dlp",
            config.ytdlp_path.as_deref(),
            local_bin_dir,
            "https://github.com/yt-dlp/yt-dlp/releases",
            "--version",
        ),
    }
}

fn executable_names(base: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        if base.to_lowercase().ends_with(".exe") {
            vec![base.to_string()]
        } else {
            vec![format!("{base}.exe"), base.to_string()]
        }
    }
    #[cfg(not(windows))]
    {
        vec![base.to_string()]
    }
}

fn find_in_dir(dir: &Path, base: &str) -> Option<PathBuf> {
    for candidate_name in executable_names(base) {
        let p = dir.join(candidate_name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn find_in_path(base: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        if let Some(found) = find_in_dir(&dir, base) {
            return Some(found);
        }
    }
    None
}

fn probe_version(path: &Path, flag: &str) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg(flag);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|s| s.to_string())
}

fn detect_single(
    name: &str,
    manual_path: Option<&str>,
    local_bin_dir: Option<&Path>,
    download_url: &str,
    version_flag: &str,
) -> BinaryInfo {
    if let Some(raw) = manual_path {
        let p = PathBuf::from(raw);
        if p.is_file() {
            let version = probe_version(&p, version_flag);
            return BinaryInfo {
                name: name.to_string(),
                available: true,
                source: BinarySource::Manual,
                path: Some(p.to_string_lossy().to_string()),
                version,
                download_url: download_url.to_string(),
            };
        }
    }

    if let Some(dir) = local_bin_dir {
        if let Some(found) = find_in_dir(dir, name) {
            let version = probe_version(&found, version_flag);
            return BinaryInfo {
                name: name.to_string(),
                available: true,
                source: BinarySource::AppLocal,
                path: Some(found.to_string_lossy().to_string()),
                version,
                download_url: download_url.to_string(),
            };
        }
    }

    if let Some(found) = find_in_path(name) {
        let version = probe_version(&found, version_flag);
        return BinaryInfo {
            name: name.to_string(),
            available: true,
            source: BinarySource::SystemPath,
            path: Some(found.to_string_lossy().to_string()),
            version,
            download_url: download_url.to_string(),
        };
    }

    BinaryInfo {
        name: name.to_string(),
        available: false,
        source: BinarySource::Missing,
        path: None,
        version: None,
        download_url: download_url.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_manual_then_local_bin_dir() {
        let dir = tempfile::tempdir().unwrap();
        let fake_name = if cfg!(windows) { "mpv.exe" } else { "mpv" };
        let local_mpv = dir.path().join(fake_name);
        std::fs::write(&local_mpv, b"fake").unwrap();

        let cfg = AppConfig::default();
        let report = detect_binaries(&cfg, Some(dir.path()));
        assert!(report.mpv.available);
        assert_eq!(report.mpv.source, BinarySource::AppLocal);

        let manual = dir.path().join("custom-mpv.exe");
        std::fs::write(&manual, b"fake").unwrap();
        let manual_cfg = AppConfig {
            mpv_path: Some(manual.to_string_lossy().to_string()),
            ..Default::default()
        };
        let report2 = detect_binaries(&manual_cfg, Some(dir.path()));
        assert_eq!(report2.mpv.source, BinarySource::Manual);
        assert_eq!(
            report2.mpv.path.as_deref(),
            Some(manual.to_string_lossy().as_ref())
        );
    }
}
