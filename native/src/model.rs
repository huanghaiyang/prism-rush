//! 数据模型与路径解析：曲目结构、内置清单、用户曲库落盘位置。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const APP_TITLE: &str = "PRISM RUSH · 音乐中枢";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_PORT: u16 = 47820;
pub const PORT_TRIES: u16 = 8;

/// 支持导入/扫描的音频扩展名（与前端 SUPPORTED_EXTS 对齐）。
pub const AUDIO_EXTS: &[&str] = &[
    "mp3", "wav", "ogg", "oga", "flac", "m4a", "aac", "opus", "webm", "weba", "wma", "aif", "aiff",
    "mp4",
];

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn default_bpm() -> f64 {
    120.0
}

fn default_source() -> String {
    "user".to_string()
}

/// 曲目。序列化为前端约定的 camelCase JSON。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default = "default_bpm")]
    pub bpm: f64,
    #[serde(default)]
    pub offset_beats: f64,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub wave: Vec<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    #[serde(default)]
    pub created_at: u64,
    /// 内置曲目：public/music 下的文件名；用户曲目：data/library 下的落盘文件名。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// 用户曲目来源路径（扫描去重用）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_path: Option<String>,
}

impl Song {
    pub fn is_builtin(&self) -> bool {
        self.source == "builtin"
    }

    /// 用户曲目在 library 目录下的绝对路径。
    pub fn library_path(&self, library_dir: &Path) -> Option<PathBuf> {
        self.file.as_ref().map(|f| library_dir.join(f))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    #[serde(default)]
    pub songs: Vec<Song>,
}

/// 内置演示曲目清单（编译期随源码嵌入，和 dist 里的 music/manifest.json 同源）。
pub fn builtin_songs() -> Vec<Song> {
    let raw = include_str!("../../public/music/manifest.json");
    match serde_json::from_str::<Manifest>(raw) {
        Ok(mut m) => {
            for s in &mut m.songs {
                s.source = "builtin".to_string();
                s.origin_path = None;
                if s.format.is_empty() {
                    s.format = s
                        .file
                        .as_deref()
                        .and_then(|f| f.rsplit('.').next())
                        .unwrap_or("wav")
                        .to_lowercase();
                }
            }
            m.songs
        }
        Err(err) => {
            eprintln!("[model] 内置曲目清单解析失败: {err}");
            Vec::new()
        }
    }
}

/// 应用目录布局。
#[derive(Debug, Clone)]
pub struct Paths {
    /// 项目根目录（含 package.json / public / dist），或 exe 所在目录。
    #[allow(dead_code)]
    pub root: PathBuf,
    /// 运行期数据目录（data/）。
    pub data: PathBuf,
    /// 用户音频存放目录（data/library）。
    pub library_dir: PathBuf,
    /// 用户曲库索引（data/library.json）。
    pub library_file: PathBuf,
    /// 游戏窗口使用的独立浏览器配置目录。
    pub browser_profile: PathBuf,
}

/// 从可执行文件位置向上寻找项目根（最多 5 层），找不到则用 exe 所在目录。
pub fn resolve_paths() -> Paths {
    if let Ok(dir) = std::env::var("PRISM_DATA_DIR") {
        if !dir.trim().is_empty() {
            let data = PathBuf::from(dir);
            let root = data.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| data.clone());
            return finish_paths(root, data);
        }
    }
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    let exe_dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."));
    let mut root = exe_dir.clone();
    let mut cur = exe_dir.clone();
    for _ in 0..5 {
        if cur.join("package.json").is_file() && cur.join("public").join("music").is_dir() {
            root = cur;
            break;
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p.to_path_buf(),
            _ => break,
        }
    }
    let data = root.join("data");
    finish_paths(root, data)
}

fn finish_paths(root: PathBuf, data: PathBuf) -> Paths {
    let library_dir = data.join("library");
    let library_file = data.join("library.json");
    let browser_profile = data.join("browser-profile");
    let _ = std::fs::create_dir_all(&library_dir);
    let _ = std::fs::create_dir_all(&browser_profile);
    Paths { root, data, library_dir, library_file, browser_profile }
}

pub fn now_secs() -> u64 {
    now_ms() / 1000
}