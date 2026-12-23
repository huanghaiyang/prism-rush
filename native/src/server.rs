//! 曲库存储 + 本地 HTTP 服务：内嵌前端静态资源 / 曲库 API / Range 音频流。

use std::collections::VecDeque;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Multipart, Path as AxPath, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::analyze::{analyze_file, fake_wave, make_user_id, WAVE_BUCKETS};
use crate::model::{now_ms, now_secs, Paths, Song, AUDIO_EXTS, DEFAULT_PORT, PORT_TRIES, VERSION};
use tower_http::cors::CorsLayer;

const MAX_UPLOAD_BYTES: usize = 220 * 1024 * 1024;
const MAX_SCAN_FILES: usize = 400;

#[derive(RustEmbed)]
#[folder = "../dist/"]
struct Assets;

/// 内嵌静态资源（供 server 与 hub 共用）。
/// 设置环境变量 `PRISM_STATIC_DIR` 时改为从该目录实时读取（开发模式：vite build 后无需重编译 Rust）。
pub fn asset_bytes(rel: &str) -> Option<Vec<u8>> {
    if let Ok(dir) = std::env::var("PRISM_STATIC_DIR") {
        let dir = dir.trim();
        if !dir.is_empty() && !rel.contains("..") {
            return std::fs::read(Path::new(dir).join(rel)).ok();
        }
    }
    Assets::get(rel).map(|f| f.data.into_owned())
}

pub fn asset_exists(rel: &str) -> bool {
    asset_bytes(rel).is_some()
}

/// 全局共享状态。
pub struct AppState {
    pub paths: Paths,
    pub builtin: Vec<Song>,
    pub user: Mutex<Vec<Song>>,
    pub waker: Mutex<Option<cpui::Waker>>,
    /// 音乐中枢状态栏文案
    pub status: Mutex<String>,
    /// 是否正在后台导入/分析
    pub busy: AtomicBool,
    /// 后台进度 (done, total, label)
    pub progress: Mutex<(usize, usize, String)>,
    pub port: AtomicU16,
    /// 日志（最新在后），供中枢界面展示
    pub log: Mutex<Vec<String>>,
}

impl AppState {
    pub fn new(paths: Paths) -> Arc<AppState> {
        let builtin = crate::model::builtin_songs();
        let user = load_user_songs(&paths);
        let state = Arc::new(AppState {
            paths,
            builtin,
            user: Mutex::new(user),
            waker: Mutex::new(None),
            status: Mutex::new("就绪".to_string()),
            busy: AtomicBool::new(false),
            progress: Mutex::new((0, 0, String::new())),
            port: AtomicU16::new(0),
            log: Mutex::new(Vec::new()),
        });
        state.log("音乐中枢启动完成");
        state
    }

    pub fn log(&self, msg: impl Into<String>) {
        let line = format!("[{}] {}", clock(), msg.into());
        if let Ok(mut g) = self.log.lock() {
            g.push(line);
            let n = g.len();
            if n > 80 {
                g.drain(0..n - 80);
            }
        }
    }

    pub fn set_status(&self, msg: impl Into<String>) {
        let msg = msg.into();
        if let Ok(mut g) = self.status.lock() {
            *g = msg.clone();
        }
        self.log(msg);
    }

    pub fn set_progress(&self, done: usize, total: usize, label: &str) {
        if let Ok(mut g) = self.progress.lock() {
            *g = (done, total, label.to_string());
        }
    }

    pub fn notify(&self) {
        if let Ok(g) = self.waker.lock() {
            if let Some(w) = g.as_ref() {
                w.wake();
            }
        }
    }

    pub fn all_songs(&self) -> Vec<Song> {
        let mut v = self.builtin.clone();
        if let Ok(g) = self.user.lock() {
            v.extend(g.iter().cloned());
        }
        v
    }

    pub fn user_songs(&self) -> Vec<Song> {
        self.user.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn find_user(&self, id: &str) -> Option<Song> {
        self.user.lock().ok()?.iter().find(|s| s.id == id).cloned()
    }

    /// 把内存里的用户曲库写回 library.json（先写临时文件再改名）。
    pub fn save_user(&self) {
        let songs = self.user_songs();
        let doc = json!({ "version": 1, "savedAt": now_ms(), "songs": songs });
        let tmp = self.paths.library_file.with_extension("json.tmp");
        if let Ok(text) = serde_json::to_string_pretty(&doc) {
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, &self.paths.library_file);
            }
        }
    }
}

fn clock() -> String {
    let secs = now_secs();
    let h = (secs / 3600 + 8) % 24;
    let m = (secs / 60) % 60;
    let s = secs % 60;
    format!("{h:02}:{m:02}:{s:02}")
}

fn load_user_songs(paths: &Paths) -> Vec<Song> {
    let raw = match std::fs::read_to_string(&paths.library_file) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    let doc: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("[library] library.json 解析失败: {err}");
            return Vec::new();
        }
    };
    let mut songs: Vec<Song> = doc
        .get("songs")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    // 兜底修复：文件丢失或字段缺失的记录直接剔除/补齐
    songs.retain(|s| s.library_path(&paths.library_dir).map(|p| p.is_file()).unwrap_or(false));
    for s in &mut songs {
        s.source = "user".to_string();
        if s.wave.len() != WAVE_BUCKETS {
            s.wave = fake_wave(&s.id, WAVE_BUCKETS);
        }
        if s.bpm <= 0.0 {
            s.bpm = 120.0;
        }
        if s.format.is_empty() {
            s.format = s.file.as_deref().and_then(|f| ext_of_path(Path::new(f))).unwrap_or_else(|| "mp3".to_string());
        }
        if s.title.is_empty() {
            s.title = "未命名曲目".to_string();
        }
        if s.artist.is_empty() {
            s.artist = "本地曲目".to_string();
        }
        if s.created_at == 0 {
            s.created_at = now_ms();
        }
    }
    songs
}

pub fn ext_of_path(p: &Path) -> Option<String> {
    p.extension().map(|e| e.to_string_lossy().to_lowercase())
}

pub fn is_audio_ext(ext: &str) -> bool {
    AUDIO_EXTS.contains(&ext)
}

fn sanitize_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();
    let cleaned: String = base.chars().map(|c| if c == '\0' { '_' } else { c }).collect();
    if cleaned.is_empty() { "track".to_string() } else { cleaned }
}

fn split_stem_title(stem: &str) -> (String, String) {
    let parts: Vec<&str> = stem.split(" - ").map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    if parts.len() >= 2 {
        (parts[0].to_string(), parts[1..].join(" - "))
    } else {
        (String::new(), stem.trim().to_string())
    }
}

fn unique_id(state: &AppState, name: &str, salt_seed: u64) -> String {
    let mut salt = salt_seed ^ now_ms();
    for _ in 0..64 {
        let id = make_user_id(name, salt);
        let exists = state.builtin.iter().any(|s| s.id == id) || state.find_user(&id).is_some();
        if !exists {
            return id;
        }
        salt = salt.wrapping_add(0x9e3779b97f4a7c15);
    }
    format!("u-{:x}", now_ms())
}

/// 分析已落盘的文件并注册成用户曲目。
fn register_song(
    state: &AppState,
    id: String,
    stored_name: String,
    original_name: String,
    dest: &Path,
    size: u64,
    origin_path: Option<String>,
) -> Result<Song, String> {
    let analysis = analyze_file(dest);
    let stem = Path::new(&original_name)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| original_name.clone());
    let (a_artist, a_title) = split_stem_title(&stem);
    let ext = ext_of_path(dest).unwrap_or_else(|| "mp3".to_string());
    let title = analysis
        .title
        .clone()
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| if a_title.is_empty() { "未命名曲目".to_string() } else { a_title });
    let artist = analysis
        .artist
        .clone()
        .filter(|a| !a.is_empty())
        .unwrap_or_else(|| if a_artist.is_empty() { "本地曲目".to_string() } else { a_artist });
    let album = analysis.album.clone().filter(|a| !a.is_empty()).unwrap_or_else(|| "我的曲库".to_string());
    let song = Song {
        id,
        title,
        artist,
        album,
        duration: analysis.duration,
        format: ext,
        size,
        bpm: ((analysis.bpm as f64) * 10.0).round() / 10.0,
        offset_beats: 0.0,
        source: "user".to_string(),
        favorite: false,
        wave: analysis.wave,
        scene: None,
        desc: None,
        created_at: now_ms(),
        file: Some(stored_name),
        origin_path,
    };
    if let Ok(mut g) = state.user.lock() {
        g.push(song.clone());
    }
    state.save_user();
    Ok(song)
}

/// 从字节导入（HTTP multipart 上传）。
pub fn import_uploaded(state: &AppState, raw_name: &str, bytes: &[u8]) -> Result<Song, String> {
    let name = sanitize_file_name(raw_name);
    let ext = ext_of_path(Path::new(&name)).unwrap_or_default();
    if !is_audio_ext(&ext) {
        return Err(format!("不支持的音频格式 .{ext}"));
    }
    if bytes.is_empty() {
        return Err("空文件".to_string());
    }
    if bytes.len() > MAX_UPLOAD_BYTES {
        return Err("文件超过 220MB 上限".to_string());
    }
    let id = unique_id(state, &name, bytes.len() as u64);
    let stored = format!("{id}.{ext}");
    let dest = state.paths.library_dir.join(&stored);
    std::fs::write(&dest, bytes).map_err(|e| format!("写入曲库失败：{e}"))?;
    register_song(state, id, stored, name, &dest, bytes.len() as u64, None)
}

/// 从本地路径导入（复制进曲库）。已导入过则返回 Ok(None) 表示跳过。
pub fn import_local_path(state: &AppState, src: &Path) -> Result<Option<Song>, String> {
    let canon = std::fs::canonicalize(src).unwrap_or_else(|_| src.to_path_buf());
    let ext = ext_of_path(&canon).unwrap_or_default();
    if !is_audio_ext(&ext) {
        return Err(format!("不支持的音频格式 .{ext}"));
    }
    let origin = canon.to_string_lossy().to_string();
    {
        let g = state.user.lock().map_err(|_| "曲库锁异常".to_string())?;
        if g.iter().any(|s| s.origin_path.as_deref() == Some(origin.as_str())) {
            return Ok(None);
        }
    }
    // 已在曲库目录内：直接跳过复制
    let in_library = canon.parent().map(|p| p == state.paths.library_dir).unwrap_or(false);
    let meta = std::fs::metadata(&canon).map_err(|e| format!("无法读取文件：{e}"))?;
    if meta.len() == 0 {
        return Err("空文件".to_string());
    }
    if meta.len() > MAX_UPLOAD_BYTES as u64 {
        return Err("文件超过 220MB 上限".to_string());
    }
    let name = canon.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "track".into());
    let id = unique_id(state, &name, meta.len());
    let stored = format!("{id}.{ext}");
    let dest = state.paths.library_dir.join(&stored);
    if in_library {
        // 库内文件改名为规范名
        if canon != dest {
            std::fs::rename(&canon, &dest).or_else(|_| std::fs::copy(&canon, &dest).map(|_| ())).map_err(|e| e.to_string())?;
        }
    } else {
        std::fs::copy(&canon, &dest).map_err(|e| format!("复制失败：{e}"))?;
    }
    register_song(state, id, stored, name, &dest, meta.len(), Some(origin)).map(Some)
}

#[derive(Debug)]
pub struct ScanReport {
    pub added: Vec<Song>,
    pub skipped: usize,
    pub errors: Vec<String>,
}

fn collect_audio_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut queue = VecDeque::new();
    queue.push_back((dir.to_path_buf(), 0usize));
    while let Some((cur, depth)) = queue.pop_front() {
        if depth > 6 || out.len() >= MAX_SCAN_FILES * 2 {
            continue;
        }
        let rd = match std::fs::read_dir(&cur) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let ft = match entry.file_type() {
                Ok(f) => f,
                Err(_) => continue,
            };
            if ft.is_dir() {
                queue.push_back((p, depth + 1));
            } else if ft.is_file() {
                if let Some(ext) = ext_of_path(&p) {
                    if is_audio_ext(&ext) {
                        out.push(p);
                        if out.len() >= MAX_SCAN_FILES * 2 {
                            return out;
                        }
                    }
                }
            } else if ft.is_symlink() {
                if let Ok(md) = std::fs::metadata(&p) {
                    if md.is_dir() {
                        queue.push_back((p, depth + 1));
                    } else if let Some(ext) = ext_of_path(&p) {
                        if is_audio_ext(&ext) {
                            out.push(p);
                        }
                    }
                }
            }
        }
    }
    out.sort();
    out.truncate(MAX_SCAN_FILES);
    out
}

/// 同步扫描目录（阻塞，放到后台线程/tokio blocking 里调用）。
pub fn scan_directory(state: &AppState, dir: &Path) -> Result<ScanReport, String> {
    let dir = dir.to_path_buf();
    if !dir.is_dir() {
        return Err(format!("文件夹不存在：{}", dir.display()));
    }
    let files = collect_audio_files(&dir);
    let total = files.len();
    let mut report = ScanReport { added: Vec::new(), skipped: 0, errors: Vec::new() };
    state.busy.store(true, Ordering::SeqCst);
    for (i, f) in files.iter().enumerate() {
        let fname = f.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        state.set_progress(i + 1, total.max(1), &format!("扫描分析：{fname}"));
        match import_local_path(state, f) {
            Ok(Some(song)) => report.added.push(song),
            Ok(None) => report.skipped += 1,
            Err(e) => report.errors.push(format!("{fname}：{e}")),
        }
        state.notify();
    }
    state.busy.store(false, Ordering::SeqCst);
    state.set_progress(0, 0, "");
    Ok(report)
}

// ══════════════════════════ HTTP 处理器 ══════════════════════════

async fn health(State(st): State<Arc<AppState>>) -> Json<Value> {
    let total = st.builtin.len() + st.user_songs().len();
    Json(json!({
        "ok": true,
        "service": "prism-rush",
        "name": "PRISM RUSH",
        "version": VERSION,
        "mode": "desktop",
        "port": st.port.load(Ordering::Relaxed),
        "builtin": st.builtin.len(),
        "userSongs": st.user_songs().len(),
        "songs": total,
        "dataDir": st.paths.data.to_string_lossy(),
    }))
}

async fn list_songs(State(st): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "songs": st.all_songs() }))
}

async fn import_songs(State(st): State<Arc<AppState>>, mut multipart: Multipart) -> Response {
    let mut uploads: Vec<(String, Vec<u8>)> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    loop {
        match multipart.next_field().await {
            Ok(Some(field)) => {
                let name = field.file_name().map(|s| s.to_string()).unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                match field.bytes().await {
                    Ok(bytes) => uploads.push((name, bytes.to_vec())),
                    Err(e) => errors.push(json!({ "name": name, "error": format!("上传中断：{e}") })),
                }
            }
            Ok(None) => break,
            Err(e) => {
                errors.push(json!({ "name": "请求", "error": format!("表单解析失败：{e}") }));
                break;
            }
        }
    }
    if uploads.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "没有收到音频文件（字段名应为 files）", "songs": [], "errors": errors }))).into_response();
    }
    let total = uploads.len();
    let st2 = st.clone();
    let joined = tokio::task::spawn_blocking(move || {
        let st = st2;
        let mut songs: Vec<Song> = Vec::new();
        let mut errs: Vec<Value> = Vec::new();
        st.busy.store(true, Ordering::SeqCst);
        for (i, (name, bytes)) in uploads.iter().enumerate() {
            st.set_progress(i + 1, total, &format!("上传分析：{name}"));
            match import_uploaded(&st, name, bytes) {
                Ok(song) => {
                    st.log(format!("导入《{}》 {} · {:.1} BPM", song.title, song.format.to_uppercase(), song.bpm));
                    songs.push(song);
                }
                Err(e) => errs.push(json!({ "name": name, "error": e })),
            }
            st.notify();
        }
        st.busy.store(false, Ordering::SeqCst);
        st.set_progress(0, 0, "");
        let n = songs.len();
        if n > 0 {
            st.set_status(format!("已导入 {n} 首曲目"));
        }
        (songs, errs)
    })
    .await;
    match joined {
        Ok((songs, errs)) => {
            errors.extend(errs);
            Json(json!({ "songs": songs, "errors": errors })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("后台任务失败：{e}"), "songs": [], "errors": errors }))).into_response(),
    }
}

#[derive(Deserialize)]
struct ScanReq {
    path: String,
}

async fn scan_songs(State(st): State<Arc<AppState>>, Json(req): Json<ScanReq>) -> Response {
    let raw = req.path.trim().trim_matches('"').to_string();
    if raw.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "路径为空" }))).into_response();
    }
    let dir = PathBuf::from(&raw);
    if !dir.is_dir() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("文件夹不存在：{raw}") }))).into_response();
    }
    st.log(format!("开始扫描：{raw}"));
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || scan_directory(&st2, &dir)).await;
    match res {
        Ok(Ok(report)) => {
            let msg = format!("扫描完成：新增 {} 首，跳过 {} 首{}", report.added.len(), report.skipped, if report.errors.is_empty() { String::new() } else { format!("，失败 {} 个", report.errors.len()) });
            st.set_status(msg);
            st.notify();
            Json(json!({ "added": report.added, "skipped": report.skipped, "errors": report.errors })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("后台任务失败：{e}") }))).into_response(),
    }
}

/// 同步更新用户曲目字段（HTTP PATCH 与 CPUI 中枢共用）。
pub fn update_user_song(state: &AppState, id: &str, patch: &Value) -> Result<Song, String> {
    if state.builtin.iter().any(|s| s.id == id) {
        return Err("内置曲目不可修改（仅在当前会话生效）".to_string());
    }
    let updated = {
        let mut g = state.user.lock().map_err(|_| "曲库锁异常".to_string())?;
        let Some(song) = g.iter_mut().find(|s| s.id == id) else {
            return Err("曲目不存在".to_string());
        };
        if let Some(v) = patch.get("title").and_then(|v| v.as_str()) {
            let t = v.trim();
            if !t.is_empty() {
                song.title = t.chars().take(120).collect();
            }
        }
        if let Some(v) = patch.get("artist").and_then(|v| v.as_str()) {
            let t = v.trim();
            if !t.is_empty() {
                song.artist = t.chars().take(120).collect();
            }
        }
        if let Some(v) = patch.get("album").and_then(|v| v.as_str()) {
            song.album = v.trim().chars().take(120).collect();
        }
        if let Some(v) = patch.get("favorite").and_then(|v| v.as_bool()) {
            song.favorite = v;
        }
        if let Some(v) = patch.get("bpm").and_then(|v| v.as_f64()) {
            song.bpm = (v.clamp(50.0, 220.0) * 10.0).round() / 10.0;
        }
        if let Some(v) = patch.get("offsetBeats").and_then(|v| v.as_f64()) {
            song.offset_beats = v.clamp(-16.0, 16.0);
        }
        if let Some(v) = patch.get("scene") {
            song.scene = v.as_str().map(|s| s.to_string());
        }
        song.clone()
    };
    state.save_user();
    state.notify();
    Ok(updated)
}

/// 同步删除用户曲目（含音频文件）。
pub fn delete_user_song(state: &AppState, id: &str) -> Result<Song, String> {
    if state.builtin.iter().any(|s| s.id == id) {
        return Err("内置曲目不可删除".to_string());
    }
    let removed = {
        let mut g = state.user.lock().map_err(|_| "曲库锁异常".to_string())?;
        match g.iter().position(|s| s.id == id) {
            Some(i) => g.remove(i),
            None => return Err("曲目不存在".to_string()),
        }
    };
    if let Some(p) = removed.library_path(&state.paths.library_dir) {
        let _ = std::fs::remove_file(p);
    }
    state.save_user();
    state.set_status(format!("已删除《{}》", removed.title));
    state.notify();
    Ok(removed)
}

async fn patch_song(State(st): State<Arc<AppState>>, AxPath(id): AxPath<String>, Json(patch): Json<Value>) -> Response {
    if st.builtin.iter().any(|s| s.id == id) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "内置曲目不可修改（仅在当前会话生效）" }))).into_response();
    }
    match update_user_song(&st, &id, &patch) {
        Ok(updated) => {
            st.log(format!("已更新《{}》设置", updated.title));
            Json(json!({ "song": updated })).into_response()
        }
        Err(e) if e == "曲目不存在" => (StatusCode::NOT_FOUND, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn delete_song(State(st): State<Arc<AppState>>, AxPath(id): AxPath<String>) -> Response {
    if st.builtin.iter().any(|s| s.id == id) {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "内置曲目不可删除" }))).into_response();
    }
    match delete_user_song(&st, &id) {
        Ok(_) => Json(json!({ "ok": true, "id": id })).into_response(),
        Err(e) if e == "曲目不存在" => (StatusCode::NOT_FOUND, Json(json!({ "error": e }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

/// 解析单段 Range 头，返回闭区间 [start, end]。
fn parse_range(header_value: Option<&str>, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(hv) = header_value else { return Ok(None) };
    let Some(rest) = hv.trim().strip_prefix("bytes=") else { return Ok(None) };
    let first = rest.split(',').next().unwrap_or("").trim();
    let Some((a, b)) = first.split_once('-') else { return Ok(None) };
    if len == 0 {
        return Err(());
    }
    let (start, end) = if a.is_empty() {
        // 后缀范围：bytes=-N
        let n: u64 = b.trim().parse().map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        (len.saturating_sub(n), len - 1)
    } else {
        let s: u64 = a.trim().parse().map_err(|_| ())?;
        let e = if b.trim().is_empty() { len - 1 } else { b.trim().parse::<u64>().map_err(|_| ())?.min(len - 1) };
        (s, e)
    };
    if start >= len || start > end {
        return Err(());
    }
    Ok(Some((start, end)))
}

fn content_type_for(file: &str) -> &'static str {
    let ext = ext_of_path(Path::new(file)).unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" | "mp4" | "aac" => "audio/mp4",
        "opus" => "audio/opus",
        "webm" | "weba" => "audio/webm",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => mime_guess::from_path(file).first_raw().unwrap_or("application/octet-stream"),
    }
}

fn build_audio_response(
    body: Vec<u8>,
    total_len: u64,
    range: Option<(u64, u64)>,
    mime: &'static str,
    cache: &'static str,
) -> Response {
    let mut builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, cache);
    match range {
        Some((start, end)) => {
            builder = builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total_len}"))
                .header(header::CONTENT_LENGTH, body.len().to_string());
        }
        None => {
            builder = builder.status(StatusCode::OK).header(header::CONTENT_LENGTH, body.len().to_string());
        }
    }
    builder.body(axum::body::Body::from(body)).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn song_audio(State(st): State<Arc<AppState>>, AxPath(id): AxPath<String>, headers: HeaderMap) -> Response {
    let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(|s| s.to_string());

    // 内置曲目：从内嵌 dist/music 读取
    if let Some(song) = st.builtin.iter().find(|s| s.id == id) {
        let Some(file) = song.file.clone() else {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "内置曲目文件缺失" }))).into_response();
        };
        let rel = format!("music/{file}");
        let Some(bytes) = asset_bytes(&rel) else {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "内置曲目文件缺失" }))).into_response();
        };
        let len = bytes.len() as u64;
        let range = match parse_range(range_hdr.as_deref(), len) {
            Ok(r) => r,
            Err(()) => return range_not_satisfiable(len),
        };
        let body = match range {
            Some((s, e)) => bytes[s as usize..=(e as usize)].to_vec(),
            None => bytes,
        };
        let mime = content_type_for(&file);
        return build_audio_response(body, len, range, mime, "public, max-age=86400");
    }

    // 用户曲目：从 data/library 读文件（blocking）
    let Some(song) = st.find_user(&id) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "曲目不存在" }))).into_response();
    };
    let Some(path) = song.library_path(&st.paths.library_dir) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "曲目文件缺失" }))).into_response();
    };
    let mime = content_type_for(song.file.as_deref().unwrap_or("audio.mp3"));
    let len = match std::fs::metadata(&path) {
        Ok(m) => m.len(),
        Err(e) => return (StatusCode::NOT_FOUND, Json(json!({ "error": format!("音频文件不可读：{e}") }))).into_response(),
    };
    let range = match parse_range(range_hdr.as_deref(), len) {
        Ok(r) => r,
        Err(()) => return range_not_satisfiable(len),
    };
    let join = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, std::io::Error> {
        let mut f = std::fs::File::open(&path)?;
        let (start, end) = range.unwrap_or((0, len.saturating_sub(1)));
        if len == 0 {
            return Ok(Vec::new());
        }
        let mut buf = vec![0u8; (end - start + 1) as usize];
        f.seek(SeekFrom::Start(start))?;
        f.read_exact(&mut buf)?;
        Ok(buf)
    })
    .await;
    match join {
        Ok(Ok(buf)) => build_audio_response(buf, len, range, mime, "no-cache"),
        Ok(Err(e)) => (StatusCode::NOT_FOUND, Json(json!({ "error": format!("读取音频失败：{e}") }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": format!("后台任务失败：{e}") }))).into_response(),
    }
}

fn range_not_satisfiable(len: u64) -> Response {
    Response::builder()
        .status(StatusCode::RANGE_NOT_SATISFIABLE)
        .header(header::CONTENT_RANGE, format!("bytes */{len}"))
        .body(axum::body::Body::empty())
        .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response())
}

async fn static_handler(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    if raw_path == "api" || raw_path.starts_with("api/") {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "接口不存在" }))).into_response();
    }
    let decoded = percent_decode(raw_path);
    let candidate = if decoded.is_empty() { "index.html".to_string() } else { decoded };
    if candidate.contains("..") {
        return (StatusCode::BAD_REQUEST, "bad path").into_response();
    }
    let (body, mime, cache): (Vec<u8>, &'static str, &'static str) = if let Some(b) = asset_bytes(&candidate) {
        let cache = if candidate.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else if candidate.starts_with("music/") {
            "public, max-age=3600"
        } else {
            "no-cache"
        };
        (b, content_type_for(&candidate), cache)
    } else if asset_exists("index.html") && !candidate.contains('.') {
        // SPA fallback（不带扩展名的路由交给前端）
        (asset_bytes("index.html").unwrap_or_default(), "text/html; charset=utf-8", "no-cache")
    } else {
        return (StatusCode::NOT_FOUND, "404 Not Found").into_response();
    };
    let mut resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache)
        .header(header::CONTENT_LENGTH, body.len().to_string());
    if candidate == "index.html" || mime.starts_with("text/html") {
        resp = resp.header(header::HeaderName::from_static("x-content-type-options"), "nosniff");
    }
    resp.body(axum::body::Body::from(body)).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/songs", get(list_songs))
        .route("/api/songs/import", post(import_songs))
        .route("/api/songs/scan", post(scan_songs))
        .route("/api/songs/{id}", patch(patch_song).delete(delete_song))
        .route("/api/songs/{id}/audio", get(song_audio))
        .fallback(get(static_handler))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES + 4 * 1024 * 1024))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

/// 探测某端口上是否已经运行着 PRISM RUSH 后端。
pub fn probe_existing(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    let req = "GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 1024];
    let mut got = Vec::new();
    if let Ok(n) = stream.read(&mut buf) {
        got.extend_from_slice(&buf[..n]);
    }
    let text = String::from_utf8_lossy(&got);
    text.contains("200") && text.contains("prism-rush")
}

/// 启动（或复用）本地服务，返回 (端口, 是否新启动)。
pub fn start_server(state: Arc<AppState>) -> (u16, bool) {
    // 先看默认端口是否已有同款后端
    for offset in 0..PORT_TRIES {
        let port = DEFAULT_PORT + offset;
        if probe_existing(port) {
            state.port.store(port, Ordering::SeqCst);
            state.set_status(format!("复用运行中的本地服务 · 127.0.0.1:{port}"));
            return (port, false);
        }
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let listener = match TcpListener::bind(addr) {
            Ok(l) => l,
            Err(_) => continue,
        };
        let _ = listener.set_nonblocking(true);
        state.port.store(port, Ordering::SeqCst);
        let st = state.clone();
        std::thread::Builder::new()
            .name("prism-server".into())
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() {
                    Ok(rt) => rt,
                    Err(e) => {
                        eprintln!("[server] tokio runtime 启动失败: {e}");
                        return;
                    }
                };
                rt.block_on(async move {
                    let listener = match tokio::net::TcpListener::from_std(listener) {
                        Ok(l) => l,
                        Err(e) => {
                            eprintln!("[server] listener 转换失败: {e}");
                            return;
                        }
                    };
                    let router = build_router(st.clone());
                    eprintln!("[server] PRISM RUSH 本地服务已启动: http://127.0.0.1:{port}");
                    let _ = axum::serve(listener, router).await;
                });
            })
            .ok();
        state.set_status(format!("本地服务已启动 · 127.0.0.1:{port}"));
        return (port, true);
    }
    state.set_status("本地端口被占用，无法启动曲库服务");
    (DEFAULT_PORT, false)
}

/// 供测试/无界面模式使用：阻塞运行服务直到进程被结束。
pub fn serve_forever(state: Arc<AppState>) {
    let port = state.port.load(Ordering::SeqCst);
    eprintln!("PRISM RUSH 后端 · http://127.0.0.1:{port}  (数据目录: {})", state.paths.data.display());
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range(None, 1000), Ok(None));
        assert_eq!(parse_range(Some("bytes=0-99"), 1000), Ok(Some((0, 99))));
        assert_eq!(parse_range(Some("bytes=500-"), 1000), Ok(Some((500, 999))));
        assert_eq!(parse_range(Some("bytes=-100"), 1000), Ok(Some((900, 999))));
        assert_eq!(parse_range(Some("bytes=900-5000"), 1000), Ok(Some((900, 999))));
        assert_eq!(parse_range(Some("bytes=1000-"), 1000), Err(()));
        assert_eq!(parse_range(Some("bytes=abc"), 1000), Ok(None));
    }

    #[test]
    fn percent_decoding() {
        assert_eq!(percent_decode("assets/a%20b.js"), "assets/a b.js");
        assert_eq!(percent_decode("music/%E6%98%9F.wav"), "music/星.wav");
    }
}