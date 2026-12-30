use std::path::{Path, PathBuf};

use directories::ProjectDirs;
use nobar_protocol::IceServerConfig;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const DEFAULT_SIGNALING_URL: &str = match option_env!("NOBAR_DEFAULT_SIGNALING_URL") {
    Some(url) => url,
    None => "ws://127.0.0.1:8787/ws",
};

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("Server address must start with ws:// or wss://: {0}")]
    InvalidSignalingUrl(String),
    #[error("Network relay setting is invalid: {0}")]
    InvalidIceServer(String),
    #[error("App file path is invalid: {0}")]
    InvalidBinaryPath(String),
    #[error("Could not read or save settings file: {0}")]
    Io(#[from] std::io::Error),
    #[error("Settings file format could not be read: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub signaling_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mpv_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ytdlp_path: Option<String>,
    #[serde(default)]
    pub ice_servers: Vec<IceServerConfig>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            signaling_url: DEFAULT_SIGNALING_URL.to_string(),
            default_nickname: None,
            mpv_path: None,
            ytdlp_path: None,
            ice_servers: IceServerConfig::default_public_stun(),
        }
    }
}

impl AppConfig {
    pub fn validate(&self) -> Result<(), ConfigError> {
        let ws_url = self.signaling_url.trim();
        if !(ws_url.starts_with("ws://") || ws_url.starts_with("wss://")) || ws_url.len() < 8 {
            return Err(ConfigError::InvalidSignalingUrl(self.signaling_url.clone()));
        }

        for server in &self.ice_servers {
            if server.urls.is_empty() {
                return Err(ConfigError::InvalidIceServer(
                    "server address cannot be empty".to_string(),
                ));
            }
            for u in &server.urls {
                let ut = u.trim();
                let ok = ut.starts_with("stun:")
                    || ut.starts_with("stuns:")
                    || ut.starts_with("turn:")
                    || ut.starts_with("turns:");
                if !ok {
                    return Err(ConfigError::InvalidIceServer(format!(
                        "address must start with stun: or turn: ({u})"
                    )));
                }
            }
        }

        for (label, path_opt) in [("mpv", &self.mpv_path), ("yt-dlp", &self.ytdlp_path)] {
            if let Some(p) = path_opt {
                if p.trim().is_empty() {
                    return Err(ConfigError::InvalidBinaryPath(format!(
                        "{label} path cannot be blank spaces"
                    )));
                }
            }
        }

        Ok(())
    }

    pub fn normalized(mut self) -> Self {
        self.signaling_url = self.signaling_url.trim().to_string();
        self.default_nickname = self
            .default_nickname
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty());
        self.mpv_path = self
            .mpv_path
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        self.ytdlp_path = self
            .ytdlp_path
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        self
    }
}

pub fn default_config_path() -> PathBuf {
    if let Some(dirs) = ProjectDirs::from("com", "nobar", "Nobar") {
        dirs.config_dir().join("config.json")
    } else {
        PathBuf::from("nobar-config.json")
    }
}

pub fn load_config_from(path: &Path) -> Result<AppConfig, ConfigError> {
    if !path.exists() {
        return Ok(AppConfig::default());
    }
    let raw = std::fs::read_to_string(path)?;
    let cfg: AppConfig = serde_json::from_str(&raw)?;
    let cfg = cfg.normalized();
    cfg.validate()?;
    Ok(cfg)
}

pub fn save_config_to(path: &Path, config: &AppConfig) -> Result<AppConfig, ConfigError> {
    let normalized = config.clone().normalized();
    normalized.validate()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(&normalized)?;
    std::fs::write(path, json)?;
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_signaling_and_ice_urls() {
        let valid = AppConfig::default();
        assert!(valid.validate().is_ok());

        let bad_ws = AppConfig {
            signaling_url: "http://127.0.0.1:8787".to_string(),
            ..Default::default()
        };
        assert!(matches!(
            bad_ws.validate(),
            Err(ConfigError::InvalidSignalingUrl(_))
        ));

        let bad_ice = AppConfig {
            ice_servers: vec![IceServerConfig {
                urls: vec!["ftp://invalid".to_string()],
                username: None,
                credential: None,
            }],
            ..Default::default()
        };
        assert!(matches!(
            bad_ice.validate(),
            Err(ConfigError::InvalidIceServer(_))
        ));
    }

    #[test]
    fn saves_and_loads_config_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("config.json");

        let cfg = AppConfig {
            signaling_url: "  wss://nobar.example.com/ws  ".to_string(),
            default_nickname: Some("  Nadia ".to_string()),
            mpv_path: Some("C:\\mpv\\mpv.exe".to_string()),
            ytdlp_path: None,
            ice_servers: vec![IceServerConfig {
                urls: vec!["turn:turn.example.com:3478".to_string()],
                username: Some("u".to_string()),
                credential: Some("p".to_string()),
            }],
        };

        let saved = save_config_to(&path, &cfg).unwrap();
        assert_eq!(saved.signaling_url, "wss://nobar.example.com/ws");
        assert_eq!(saved.default_nickname.as_deref(), Some("Nadia"));

        let loaded = load_config_from(&path).unwrap();
        assert_eq!(loaded, saved);
    }

    #[test]
    fn missing_config_returns_default() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = load_config_from(&dir.path().join("absent.json")).unwrap();
        assert_eq!(loaded, AppConfig::default());
    }

    #[test]
    fn normalized_preserves_empty_ice_servers() {
        let cfg = AppConfig {
            ice_servers: Vec::new(),
            ..Default::default()
        };
        assert!(cfg.normalized().ice_servers.is_empty());
    }
}
