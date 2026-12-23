//! 找到可用的 Chromium 内核浏览器，用独立应用窗口（--app）打开游戏。

use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone)]
pub struct LaunchOpts {
    pub song_id: String,
    /// "tour" | "boss"
    pub mode: String,
    pub scene_idx: usize,
    /// "casual" | "normal" | "hard"
    pub difficulty: String,
}

impl Default for LaunchOpts {
    fn default() -> Self {
        LaunchOpts {
            song_id: String::new(),
            mode: "tour".to_string(),
            scene_idx: 0,
            difficulty: "normal".to_string(),
        }
    }
}

pub fn game_url(port: u16, o: &LaunchOpts) -> String {
    let song = if o.song_id.is_empty() { String::new() } else { format!("&song={}", url_encode(&o.song_id)) };
    format!(
        "http://127.0.0.1:{port}/?desktop=1{song}&mode={}&scene={}&difficulty={}&autostart=1",
        url_encode(&o.mode),
        o.scene_idx,
        url_encode(&o.difficulty)
    )
}

/// 内嵌 WebView2 游戏视图使用的地址：在桌面启动地址基础上附加 `embed=1`，
/// 页面据此识别自己运行在 CPUI 同一窗口内（显示「返回音乐中枢」按钮，并通过 chrome.webview.postMessage 通知宿主）。
pub fn embedded_game_url(port: u16, o: &LaunchOpts) -> String {
    format!("{}&embed=1", game_url(port, o))
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let keep = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if keep {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// 返回 (浏览器路径, 名称)。
pub fn find_browser() -> Option<(PathBuf, &'static str)> {
    if let Ok(custom) = std::env::var("PRISM_BROWSER") {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Some((p, "自定义浏览器"));
        }
    }
    let mut cands: Vec<(PathBuf, &'static str)> = Vec::new();
    #[cfg(target_os = "windows")]
    {
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".to_string());
        let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| r"C:\Program Files (x86)".to_string());
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let add_win = |cands: &mut Vec<(PathBuf, &'static str)>, rel: &str, name: &'static str| {
            for base in [&pf86, &pf] {
                let p = Path::new(base).join(rel);
                cands.push((p, name));
            }
            if !local.is_empty() {
                cands.push((Path::new(&local).join(rel), name));
            }
        };
        add_win(&mut cands, r"Microsoft\Edge\Application\msedge.exe", "Microsoft Edge");
        add_win(&mut cands, r"Google\Chrome\Application\chrome.exe", "Google Chrome");
        add_win(&mut cands, r"Chromium\Application\chrome.exe", "Chromium");
        add_win(&mut cands, r"BraveSoftware\Brave-Browser\Application\brave.exe", "Brave");
    }
    #[cfg(target_os = "macos")]
    {
        cands.push((PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"), "Microsoft Edge"));
        cands.push((PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), "Google Chrome"));
        cands.push((PathBuf::from("/Applications/Chromium.app/Contents/MacOS/Chromium"), "Chromium"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for (bin, name) in [("microsoft-edge", "Microsoft Edge"), ("google-chrome", "Google Chrome"), ("chromium", "Chromium"), ("chromium-browser", "Chromium")] {
            if let Some(p) = find_in_path(bin) {
                cands.push((p, name));
            }
        }
    }
    cands.into_iter().find(|(p, _)| p.is_file())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn find_in_path(bin: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(bin)).find(|p| p.is_file())
}

fn open_with_default(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法打开默认浏览器：{e}"))
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(url).spawn().map(|_| ()).map_err(|e| format!("无法打开默认浏览器：{e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(url).spawn().map(|_| ()).map_err(|e| format!("无法打开默认浏览器：{e}"))
    }
}

/// 启动游戏窗口。成功返回状态描述。
pub fn launch_game(port: u16, opts: &LaunchOpts, profile_dir: &Path) -> Result<String, String> {
    let url = game_url(port, opts);
    if let Some((exe, name)) = find_browser() {
        let _ = std::fs::create_dir_all(profile_dir);
        let mut cmd = Command::new(&exe);
        cmd.arg(format!("--app={url}"))
            .arg("--window-size=1480,880")
            .arg("--autoplay-policy=no-user-gesture-required")
            .arg(format!("--user-data-dir={}", profile_dir.display()))
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--disable-background-timer-throttling")
            .arg("--disable-renderer-backgrounding")
            .arg("--disable-backgrounding-occluded-windows")
            .arg("--disable-pinch")
            .arg("--overscroll-history-navigation=0")
            .arg("--hide-scrollbars")
            .arg("--disable-features=Translate,TranslateUI,msEdgeTranslate");
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            // DETACHED_PROCESS：游戏窗口与音乐中枢进程解耦（浏览器是 GUI 进程，不会弹控制台）
            cmd.creation_flags(0x0000_0008);
        }
        match cmd.spawn() {
            Ok(_) => Ok(format!("已用 {name} 应用窗口启动游戏")),
            Err(e) => {
                // 某些环境不让带 CREATE_NO_WINDOW/DETACHED 启动 GUI，再试一次普通方式
                let mut plain = Command::new(&exe);
                plain
                    .arg(format!("--app={url}"))
                    .arg("--window-size=1480,880")
                    .arg("--autoplay-policy=no-user-gesture-required")
                    .arg(format!("--user-data-dir={}", profile_dir.display()))
                    .arg("--no-first-run")
                    .arg("--no-default-browser-check");
                match plain.spawn() {
                    Ok(_) => Ok(format!("已用 {name} 应用窗口启动游戏")),
                    Err(e2) => {
                        open_with_default(&url)?;
                        Err(format!("{name} 启动失败（{e} / {e2}），已改用系统默认浏览器"))
                    }
                }
            }
        }
    } else {
        open_with_default(&url)?;
        Ok("未找到 Edge / Chrome，已用系统默认浏览器打开游戏（可能需要在窗口内按任意键解锁声音）".to_string())
    }
}