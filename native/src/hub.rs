//! CPUI 音乐中枢界面：曲库列表 / 波形可视化 / 导入扫描 / 收藏重命名删除 / 一键启动游戏窗口。

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use cpui::{
    App, AppControl, Color, FileDialog, FileDialogOutcome, IconName, Painter, Rect, Sizing, Tone, Ui,
};
use serde_json::json;

use crate::embed::{ExitKind, GameView};
use crate::launcher::{embedded_game_url, launch_game, LaunchOpts};
use crate::model::{Song, APP_TITLE, VERSION};
use crate::server::{self, AppState};

const GOLD: u32 = 0xffd166;
const VIOLET: u32 = 0xb18cff;
const CYAN: u32 = 0x39e6ff;
const PINK: u32 = 0xff6bd6;

const SCENE_NAMES: [&str; 4] = ["星环回廊", "熔金熔炉", "霓虹矩阵", "翡翠幻境"];
const SCENE_SHORT: [&str; 4] = ["星环", "熔金", "霓虹", "翡翠"];
const DIFF_IDS: [&str; 3] = ["casual", "normal", "hard"];
const DIFF_NAMES: [&str; 3] = ["休闲", "标准", "狂潮"];

#[derive(Clone, Copy)]
struct Palette {
    accent: Color,
    fg: Color,
    muted: Color,
    surface: Color,
    border: Color,
    danger: Color,
    bg: Color,
    gold: Color,
    violet: Color,
}

fn palette(ui: &Ui<'_>) -> Palette {
    let t = ui.theme();
    Palette {
        accent: t.accent,
        fg: t.foreground,
        muted: t.muted_foreground,
        surface: t.surface,
        border: t.border,
        danger: t.danger,
        bg: t.background,
        gold: Color::hex(GOLD),
        violet: Color::hex(VIOLET),
    }
}

pub struct Hub {
    state: Arc<AppState>,
    port: u16,
    songs: Vec<Song>,
    filtered: Vec<usize>,
    search: String,
    /// 0 全部 / 1 收藏 / 2 内置 / 3 用户
    filter: usize,
    selected: Option<String>,
    renaming: Option<(String, String)>,
    confirm_del: Option<String>,
    /// 0 休闲 / 1 标准 / 2 狂潮
    difficulty: usize,
    /// 0..3
    scene_idx: usize,
    scan_input: String,
    /// 单窗口：内嵌在音乐中枢窗口内的 WebView2 游戏视图（首次启动游戏时惰性创建）
    game_view: Option<GameView>,
    /// 游戏视图当前是否显示（显示期间 CPUI 只画暗色底，WebView2 子窗口覆盖在上层）
    game_open: bool,
    /// 自动化 / 调试：PRISM_AUTOLAUNCH=tour|boss 时首帧自动启动一次游戏
    autolaunch: Option<String>,
}

impl Hub {
    pub fn new(state: Arc<AppState>, port: u16) -> Self {
        let autolaunch = std::env::var("PRISM_AUTOLAUNCH")
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| v == "tour" || v == "boss");
        let mut hub = Hub {
            state,
            port,
            songs: Vec::new(),
            filtered: Vec::new(),
            search: String::new(),
            filter: 0,
            selected: None,
            renaming: None,
            confirm_del: None,
            difficulty: 1,
            scene_idx: 0,
            scan_input: String::new(),
            game_view: None,
            game_open: false,
            autolaunch,
        };
        hub.refresh();
        hub
    }

    fn refresh(&mut self) {
        let mut builtin: Vec<Song> = self.state.builtin.clone();
        let mut user: Vec<Song> = self.state.user_songs();
        user.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        builtin.append(&mut user);
        self.songs = builtin;
        let exists = self.selected.as_ref().map(|id| self.songs.iter().any(|s| &s.id == id)).unwrap_or(false);
        if !exists {
            self.selected = self.songs.first().map(|s| s.id.clone());
        }
        self.rebuild_filter();
    }

    fn rebuild_filter(&mut self) {
        let q = self.search.trim().to_lowercase();
        let filter = self.filter;
        self.filtered = self
            .songs
            .iter()
            .enumerate()
            .filter(|(_, s)| {
                let pass = match filter {
                    1 => s.favorite,
                    2 => s.is_builtin(),
                    3 => !s.is_builtin(),
                    _ => true,
                };
                pass && (q.is_empty()
                    || s.title.to_lowercase().contains(&q)
                    || s.artist.to_lowercase().contains(&q)
                    || s.album.to_lowercase().contains(&q))
            })
            .map(|(i, _)| i)
            .collect();
    }

    fn selected_song(&self) -> Option<Song> {
        let id = self.selected.as_ref()?;
        self.songs.iter().find(|s| &s.id == id).cloned()
    }

    fn apply_patch(&mut self, id: &str, patch: serde_json::Value, ui: &mut Ui<'_>) {
        match server::update_user_song(&self.state, id, &patch) {
            Ok(song) => {
                self.state.log(format!("已更新《{}》设置", song.title));
                self.refresh();
                self.state.notify();
            }
            Err(e) => {
                ui.toast("修改失败").description(e).danger();
            }
        }
    }

    fn delete_song(&mut self, id: &str, ui: &mut Ui<'_>) {
        match server::delete_user_song(&self.state, id) {
            Ok(song) => {
                ui.toast("已删除曲目").description(format!("《{}》已从曲库移除", song.title)).success();
                if self.selected.as_deref() == Some(id) {
                    self.selected = None;
                }
                self.refresh();
                self.state.notify();
            }
            Err(e) => {
                ui.toast("删除失败").description(e).danger();
            }
        }
    }

    fn start_import_files(&mut self, paths: Vec<PathBuf>, ui: &mut Ui<'_>) {
        if paths.is_empty() {
            return;
        }
        if self.state.busy.swap(true, Ordering::SeqCst) {
            ui.toast("后台任务进行中").description("请等待当前导入/扫描完成").warning();
            return;
        }
        let state = self.state.clone();
        let total = paths.len();
        state.set_status(format!("开始导入 {total} 个文件…"));
        std::thread::spawn(move || {
            let mut added = 0usize;
            let mut skipped = 0usize;
            let mut errors: Vec<String> = Vec::new();
            for (i, p) in paths.iter().enumerate() {
                let name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                state.set_progress(i + 1, total, &format!("导入分析：{name}"));
                match server::import_local_path(&state, p) {
                    Ok(Some(song)) => {
                        added += 1;
                        state.log(format!("导入《{}》 {} · {:.1} BPM · {}", song.title, song.format.to_uppercase(), song.bpm, fmt_duration(song.duration)));
                    }
                    Ok(None) => skipped += 1,
                    Err(e) => errors.push(format!("{name}：{e}")),
                }
                state.notify();
            }
            state.busy.store(false, Ordering::SeqCst);
            state.set_progress(0, 0, "");
            let mut msg = format!("导入完成：新增 {added} 首");
            if skipped > 0 {
                msg.push_str(&format!("，跳过 {skipped} 首（已在曲库）"));
            }
            if !errors.is_empty() {
                msg.push_str(&format!("，失败 {} 个（{}）", errors.len(), errors[0]));
            }
            state.set_status(msg);
            state.notify();
        });
    }

    fn start_scan(&mut self, dir: PathBuf, ui: &mut Ui<'_>) {
        if !dir.is_dir() {
            ui.toast("文件夹不存在").description(dir.display().to_string()).danger();
            return;
        }
        if self.state.busy.swap(true, Ordering::SeqCst) {
            ui.toast("后台任务进行中").description("请等待当前导入/扫描完成").warning();
            return;
        }
        let state = self.state.clone();
        state.set_status(format!("开始扫描：{}", dir.display()));
        std::thread::spawn(move || {
            match server::scan_directory(&state, &dir) {
                Ok(report) => {
                    let mut msg = format!("扫描完成：新增 {} 首，跳过 {} 首", report.added.len(), report.skipped);
                    if !report.errors.is_empty() {
                        msg.push_str(&format!("，失败 {} 个（{}）", report.errors.len(), report.errors[0]));
                    }
                    state.set_status(msg);
                }
                Err(e) => {
                    state.busy.store(false, Ordering::SeqCst);
                    state.set_status(format!("扫描失败：{e}"));
                }
            }
            state.notify();
        });
    }

    fn start_scan_from_input(&mut self, ui: &mut Ui<'_>) {
        let raw = self.scan_input.trim().trim_matches('"').to_string();
        if raw.is_empty() {
            ui.toast("请输入文件夹路径").description("例如 D:\\Music 或 E:\\我的音乐").warning();
            return;
        }
        self.start_scan(PathBuf::from(raw), ui);
    }

    fn handle_dialogs(&mut self, ui: &mut Ui<'_>) {
        let import_paths: Option<Vec<PathBuf>> = ui.file_dialog_result("import").map(|p| p.to_vec());
        if let Some(paths) = import_paths {
            self.start_import_files(paths, ui);
        }
        let scan_paths: Option<Vec<PathBuf>> = ui.file_dialog_result("scan").map(|p| p.to_vec());
        if let Some(paths) = scan_paths {
            if let Some(dir) = paths.first() {
                self.start_scan(dir.clone(), ui);
            }
        }
        // 不可用的文件对话框（极少数 Linux 环境）
        if let Some(FileDialogOutcome::Unavailable) = ui.file_dialog_outcome("import") {
            ui.toast("系统文件对话框不可用").description("请把音频直接拖进游戏窗口曲库，或使用「按路径扫描」").warning();
        }
        if let Some(FileDialogOutcome::Unavailable) = ui.file_dialog_outcome("scan") {
            ui.toast("系统文件对话框不可用").description("请在下方输入文件夹路径后回车").warning();
        }
    }

    /// 「开始巡演 / 直击首领」：点击后游戏直接在**当前 CPUI 窗口内**呈现（内嵌 WebView2 游戏视图）。
    /// 仅当内嵌视图不可用（非 Windows、缺少 WebView2 Runtime、初始化失败，或设置 PRISM_EXTERNAL=1）时，
    /// 才回退到独立浏览器应用窗口。
    fn launch(&mut self, mode: &str, ui: &mut Ui<'_>) {
        if self.selected_song().is_none() {
            ui.toast("请先选择曲目").warning();
            return;
        }
        let hwnd = current_hwnd(ui);
        match self.start_game(mode, hwnd) {
            Ok((summary, embedded)) => {
                let (title, detail) = if embedded {
                    ("游戏已在本窗口内启动", summary)
                } else {
                    ("游戏窗口已启动", summary)
                };
                ui.toast(title).description(detail).success().duration(std::time::Duration::from_secs(5));
            }
            Err(e) => {
                ui.toast("启动游戏失败").description(e).danger();
            }
        }
    }

    /// 拉起游戏的实现：返回 (用于提示的摘要, 是否为内嵌单窗口模式)。
    fn start_game(&mut self, mode: &str, hwnd: isize) -> Result<(String, bool), String> {
        let Some(song) = self.selected_song() else {
            return Err("请先选择曲目".to_string());
        };
        let opts = LaunchOpts {
            song_id: song.id.clone(),
            mode: mode.to_string(),
            scene_idx: self.scene_idx.min(3),
            difficulty: DIFF_IDS[self.difficulty.min(2)].to_string(),
        };
        let mode_txt = if mode == "boss" { "直击首领" } else { "巡演" };
        let label = format!(
            "{} · {} · {} · {}",
            song.title,
            mode_txt,
            SCENE_NAMES[self.scene_idx.min(3)],
            DIFF_NAMES[self.difficulty.min(2)]
        );
        let force_external = std::env::var("PRISM_EXTERNAL").map(|v| v.trim() == "1" || v.trim().eq_ignore_ascii_case("true")).unwrap_or(false);

        // ① 首选：单窗口内嵌 WebView2 游戏视图（与音乐中枢同一个 CPUI 窗口）
        if !force_external && hwnd != 0 {
            if self.game_view.is_none() {
                let st = self.state.clone();
                let data_dir = self.state.paths.data.join("webview2");
                let notify: Box<dyn Fn() + Send + Sync> = Box::new(move || st.notify());
                match GameView::new(hwnd, &data_dir, notify) {
                    Ok(gv) => self.game_view = Some(gv),
                    Err(e) => self.state.log(format!("内嵌游戏视图不可用，回退到独立浏览器窗口：{e}")),
                }
            }
            if let Some(gv) = self.game_view.as_ref() {
                let url = embedded_game_url(self.port, &opts);
                match gv.open(&url) {
                    Ok(()) => {
                        self.game_open = true;
                        self.state.set_status(format!("已启动游戏（单窗口内嵌视图）：{label}"));
                        self.state.notify();
                        return Ok((format!("单窗口内嵌 · {label}"), true));
                    }
                    Err(e) => {
                        self.state.log(format!("内嵌游戏视图启动失败，回退到独立浏览器窗口：{e}"));
                        self.game_view = None; // 丢弃失效视图，下次重新创建
                    }
                }
            }
        }

        // ② 回退：独立的 Edge / Chrome 应用窗口
        match launch_game(self.port, &opts, &self.state.paths.browser_profile) {
            Ok(msg) => {
                self.state.set_status(format!("已启动游戏：{label}"));
                self.state.notify();
                Ok((format!("{msg} · {label}"), false))
            }
            Err(e) => {
                self.state.set_status(format!("启动游戏失败：{e}"));
                Err(e)
            }
        }
    }

    /// 轮询内嵌游戏视图：页面请求「返回音乐中枢」（按钮 / F10）或视图异常时隐藏视图，恢复音乐中枢界面。
    fn poll_game(&mut self) {
        if !self.game_open {
            return;
        }
        let Some(gv) = self.game_view.as_ref() else {
            self.game_open = false;
            return;
        };
        let Some(kind) = gv.take_exit() else {
            return;
        };
        gv.hide();
        self.game_open = false;
        match kind {
            ExitKind::ToHub => {
                self.state.set_status("已返回音乐中枢 · 可继续选择曲目并再次出发");
            }
            ExitKind::Error(e) => {
                self.state.log(format!("内嵌游戏视图异常关闭：{e}"));
                self.state.set_status(format!("游戏视图已关闭：{e}"));
            }
        }
        self.refresh();
        self.state.notify();
    }

    // ───────────────────────── 左侧：曲库 ─────────────────────────
    fn left_column(&mut self, ui: &mut Ui<'_>) {
        let p = palette(ui);
        let busy = self.state.busy.load(Ordering::SeqCst);
        let lib_dir = self.state.paths.library_dir.display().to_string();

        ui.column().fill().gap(9.0).children(|ui| {
            // 工具栏
            ui.row().w_fill().gap(8.0).items_center().children(|ui| {
                ui.text_input(&mut self.search).placeholder("搜索曲名 / 艺术家 / 专辑").w(230.0);
                let changed = ui.segmented(&mut self.filter).small().children(|g| {
                    g.item(0, "全部");
                    g.item(1, "收藏");
                    g.item(2, "内置");
                    g.item(3, "用户");
                });
                if changed {
                    self.rebuild_filter();
                }
                ui.spacer();
                if ui.button("导入音频").primary().icon(IconName::Plus).disabled(busy).clicked() {
                    ui.show_file_dialog(
                        "import",
                        FileDialog::open_files()
                            .title("选择要导入曲库的音频文件（可多选）")
                            .filter("音频文件", &["mp3", "wav", "ogg", "oga", "flac", "m4a", "aac", "opus", "webm", "weba", "wma", "aif", "aiff", "mp4"])
                            .filter("所有文件", &["*"]),
                    );
                }
                if ui.button("扫描文件夹").icon(IconName::FolderOpen).disabled(busy).clicked() {
                    ui.show_file_dialog("scan", FileDialog::open_folder().title("选择要扫描的音乐文件夹（自动递归子目录）"));
                }
                if ui.button("刷新").icon(IconName::Refresh).ghost().clicked() {
                    self.refresh();
                }
            });

            // 路径扫描 + 曲库目录提示
            ui.row().w_fill().gap(8.0).items_center().children(|ui| {
                let submitted = ui
                    .text_input(&mut self.scan_input)
                    .placeholder("或粘贴文件夹路径后回车扫描（如 D:\\Music）")
                    .submitted();
                if ui.button("按路径扫描").small().disabled(busy).clicked() || submitted {
                    self.start_scan_from_input(ui);
                }
                ui.spacer();
                ui.text(format_args!("音频落盘：{lib_dir}")).muted().text_sm().truncate();
            });

            // 列表 / 空态
            if self.filtered.is_empty() {
                ui.column().fill().items_center().justify_center().gap(6.0).children(|ui| {
                    ui.icon(IconName::Music);
                    ui.text(if self.search.trim().is_empty() { "曲库为空" } else { "没有匹配的曲目" }).font_semibold();
                    ui.text("点击右上角「导入音频」，或把音频文件直接拖进游戏窗口的曲库弹窗").muted().text_sm();
                });
            } else {
                let songs = self.songs.clone();
                let filtered = self.filtered.clone();
                let selected = self.selected.clone();
                let (accent, violet, fg, muted, bg, border) = (p.accent, p.violet, p.fg, p.muted, p.bg, p.border);
                let mut act_select: Option<String> = None;
                let mut act_fav: Option<(String, bool)> = None;
                let mut act_rename: Option<String> = None;
                let mut act_del: Option<String> = None;

                ui.list(filtered.len()).row_height(64.0).fill().bordered().rounded_md().show(|ui, row| {
                    let Some(&si) = filtered.get(row) else { return };
                    let s = &songs[si];
                    let is_sel = selected.as_deref() == Some(s.id.as_str());
                    let row_bg = if is_sel {
                        bg.mix(accent, 0.15)
                    } else if row % 2 == 1 {
                        bg.mix(fg, 0.035)
                    } else {
                        bg
                    };
                    let wave_color = if s.is_builtin() { accent } else { violet };
                    ui.row().fill().px(12.0).gap(10.0).items_center().bg(row_bg).children(|ui| {
                        // 序号
                        ui.text(format_args!("{:02}", si + 1)).muted().text_sm().mono().w(24.0);
                        // 标题 + 标签 + 副标题
                        ui.column().gap(3.0).w(238.0).children(|ui| {
                            ui.row().gap(6.0).items_center().children(|ui| {
                                ui.text(&s.title).font_semibold().truncate().w(140.0);
                                if s.is_builtin() {
                                    ui.badge("内置").primary();
                                } else {
                                    ui.badge("我的").success();
                                }
                                if s.favorite {
                                    ui.icon(IconName::Star);
                                }
                            });
                            ui.text(format_args!("{} · {}", s.artist, s.album)).muted().text_sm().truncate().w(232.0);
                        });
                        // 波形
                        let wave = s.wave.clone();
                        ui.canvas(112.0, 32.0).paint(move |p| draw_wave(p, &wave, wave_color, 1.0));
                        // BPM / 时长
                        ui.column().gap(3.0).w(86.0).children(|ui| {
                            ui.text(format_args!("{:.0} BPM", s.bpm)).text_sm().mono().tabular_nums(true);
                            ui.text(fmt_duration(s.duration)).muted().text_sm().mono().tabular_nums(true);
                        });
                        ui.badge(s.format.to_uppercase());
                        ui.spacer();
                        // 操作按钮
                        if ui.button("收藏").icon(IconName::Star).icon_only().small().ghost().tooltip("收藏 / 取消收藏").disabled(s.is_builtin()).clicked() {
                            act_fav = Some((s.id.clone(), !s.favorite));
                        }
                        let pick = ui.button(if is_sel { "已选用" } else { "选用" }).small();
                        let pick = if is_sel { pick.primary() } else { pick.outline() };
                        if pick.clicked() {
                            act_select = Some(s.id.clone());
                        }
                        if ui.button("重命名").icon(IconName::Edit).icon_only().small().ghost().tooltip("重命名").disabled(s.is_builtin()).clicked() {
                            act_rename = Some(s.id.clone());
                        }
                        if ui.button("删除").icon(IconName::Trash).icon_only().small().ghost().tooltip("删除该曲目").disabled(s.is_builtin()).clicked() {
                            act_del = Some(s.id.clone());
                        }
                    });
                });

                if let Some(id) = act_select {
                    self.selected = Some(id);
                    self.state.notify();
                }
                if let Some((id, fav)) = act_fav {
                    self.apply_patch(&id, json!({ "favorite": fav }), ui);
                }
                if let Some(id) = act_rename {
                    if let Some(s) = self.songs.iter().find(|s| s.id == id) {
                        self.renaming = Some((id.clone(), s.title.clone()));
                    }
                }
                if let Some(id) = act_del {
                    self.confirm_del = Some(id);
                }

                // 列表脚注
                let total = self.songs.len();
                let shown = self.filtered.len();
                let favs = self.songs.iter().filter(|s| s.favorite).count();
                let users = self.songs.iter().filter(|s| !s.is_builtin()).count();
                let _ = (muted, border);
                ui.row().w_fill().gap(8.0).items_center().children(|ui| {
                    ui.text(format_args!("显示 {shown} / 共 {total} 首 · 内置 {} · 我的 {users} · 收藏 {favs}", total - users)).muted().text_sm();
                    ui.spacer();
                    ui.text("支持 MP3 · WAV · FLAC · OGG · M4A · AAC · OPUS · WEBM · WMA · AIFF").muted().text_sm();
                });
            }
        });
    }

    // ───────────────────────── 右侧：详情 / 出击 / 状态 ─────────────────────────
    fn right_column(&mut self, ui: &mut Ui<'_>) {
        let p = palette(ui);
        let busy = self.state.busy.load(Ordering::SeqCst);
        let sel = self.selected_song();

        // 1) 重命名卡片
        if let Some((rid, buf0)) = self.renaming.clone() {
            let mut buf = buf0;
            let mut finished: Option<Option<String>> = None;
            ui.column().w_fill().p(12.0).gap(8.0).bg_surface().bordered().rounded_lg().children(|ui| {
                ui.row().w_fill().items_center().gap(6.0).children(|ui| {
                    ui.text("重命名曲目").font_semibold().text_sm();
                    ui.spacer();
                    ui.icon(IconName::Edit);
                });
                let submitted = ui.text_input(&mut buf).placeholder("输入新的曲名，回车保存").submitted();
                ui.row().gap(8.0).children(|ui| {
                    if ui.button("保存").primary().small().icon(IconName::Check).clicked() || submitted {
                        finished = Some(Some(buf.trim().to_string()));
                    }
                    if ui.button("取消").ghost().small().clicked() {
                        finished = Some(None);
                    }
                });
            });
            match finished {
                Some(Some(new_title)) if !new_title.is_empty() => {
                    self.apply_patch(&rid, json!({ "title": new_title }), ui);
                }
                Some(Some(_)) => {
                    ui.toast("曲名不能为空").warning();
                    self.renaming = Some((rid, buf));
                }
                Some(None) => {}
                None => self.renaming = Some((rid, buf)),
            }
        }

        // 2) 删除确认卡片
        if let Some(del_id) = self.confirm_del.clone() {
            if let Some(song) = self.songs.iter().find(|s| s.id == del_id).cloned() {
                let mut do_delete = false;
                let mut cancel = false;
                ui.column().w_fill().p(12.0).gap(8.0).rounded_lg().bg(p.surface).border(1.0, p.danger).children(|ui| {
                    ui.text(format_args!("删除《{}》？", song.title)).font_semibold().text_sm();
                    ui.text("音频文件与曲库记录会一并移除，无法恢复。").muted().text_sm();
                    ui.row().gap(8.0).children(|ui| {
                        if ui.button("确认删除").danger().small().icon(IconName::Trash).clicked() {
                            do_delete = true;
                        }
                        if ui.button("取消").ghost().small().clicked() {
                            cancel = true;
                        }
                    });
                });
                if do_delete {
                    self.confirm_del = None;
                    self.delete_song(&del_id, ui);
                } else if cancel {
                    self.confirm_del = None;
                }
            } else {
                self.confirm_del = None;
            }
        }

        // 3) 当前曲目详情卡
        let mut act_fav: Option<bool> = None;
        let mut act_bpm_delta: Option<f64> = None;
        let mut act_rename = false;
        let mut act_del: Option<String> = None;

        ui.column().w_fill().p(14.0).gap(8.0).bg_surface().bordered().rounded_lg().children(|ui| {
            ui.row().w_fill().items_center().gap(6.0).children(|ui| {
                ui.text("当前曲目").muted().text_sm();
                ui.spacer();
                match &sel {
                    Some(s) if s.is_builtin() => {
                        ui.badge("内置演示曲").primary();
                    }
                    Some(_) => {
                        ui.badge("我的曲库").success();
                    }
                    None => {}
                }
            });
            match &sel {
                Some(s) => {
                    ui.text(&s.title).font_bold().text_size(19.0).truncate();
                    ui.text(format_args!("{} · {}", s.artist, s.album)).muted().text_sm().truncate();
                    let wave = s.wave.clone();
                    let c1 = if s.is_builtin() { p.accent } else { p.violet };
                    let c2 = p.gold;
                    ui.canvas(Sizing::FILL, 76.0).paint(move |p| draw_wave(p, &wave, c1, 2.4));
                    let _ = c2;

                    // BPM 行（可微调）
                    ui.row().w_fill().justify_between().items_center().children(|ui| {
                        ui.text("BPM（节拍速度）").muted().text_sm();
                        ui.row().gap(4.0).items_center().children(|ui| {
                            if ui.button("−2").small().ghost().disabled(s.is_builtin()).clicked() {
                                act_bpm_delta = Some(-2.0);
                            }
                            ui.text(format_args!("{:.1}", s.bpm)).mono().font_semibold();
                            if ui.button("+2").small().ghost().disabled(s.is_builtin()).clicked() {
                                act_bpm_delta = Some(2.0);
                            }
                        });
                    });
                    meta_row(ui, "时长", &fmt_duration_long(s.duration));
                    meta_row(ui, "格式 / 大小", &format!("{} · {}", s.format.to_uppercase(), fmt_size(s.size)));
                    meta_row(ui, "来源", if s.is_builtin() { "内置 · 原创原声" } else { "本地导入 · 已落盘" });
                    if let Some(scene) = &s.scene {
                        meta_row(ui, "推荐场景", &scene_label(scene));
                    }
                    ui.separator();
                    ui.row().w_fill().gap(8.0).children(|ui| {
                        if ui.button(if s.favorite { "取消收藏" } else { "收藏" }).small().icon(IconName::Star).disabled(s.is_builtin()).clicked() {
                            act_fav = Some(!s.favorite);
                        }
                        if ui.button("重命名").small().icon(IconName::Edit).disabled(s.is_builtin()).clicked() {
                            act_rename = true;
                        }
                        ui.spacer();
                        if ui.button("删除").small().ghost().icon(IconName::Trash).disabled(s.is_builtin()).clicked() {
                            act_del = Some(s.id.clone());
                        }
                    });
                }
                None => {
                    ui.text("尚未选择曲目").muted();
                }
            }
        });

        if let Some(s) = &sel {
            if let Some(fav) = act_fav {
                self.apply_patch(&s.id, json!({ "favorite": fav }), ui);
            }
            if let Some(delta) = act_bpm_delta {
                let next = (s.bpm + delta).clamp(50.0, 220.0);
                self.apply_patch(&s.id, json!({ "bpm": next }), ui);
            }
            if act_rename {
                self.renaming = Some((s.id.clone(), s.title.clone()));
            }
            if let Some(id) = act_del {
                self.confirm_del = Some(id);
            }
        }

        // 4) 出击设置
        let mut act_launch: Option<&'static str> = None;
        let can_launch = sel.is_some() && !busy;
        ui.column().w_fill().p(14.0).gap(9.0).bg_surface().bordered().rounded_lg().children(|ui| {
            ui.row().w_fill().items_center().gap(6.0).children(|ui| {
                ui.text("出击设置").font_semibold();
                ui.spacer();
                ui.icon(IconName::Sparkle);
            });
            ui.text("场景（巡演起点 / 直击目标）").muted().text_sm();
            ui.segmented(&mut self.scene_idx).small().w_fill().children(|g| {
                for (i, name) in SCENE_SHORT.iter().enumerate() {
                    g.item(i, *name);
                }
            });
            ui.text(format_args!("{} · {}", SCENE_NAMES[self.scene_idx.min(3)], scene_hint(self.scene_idx))).muted().text_sm().truncate();
            ui.text("难度").muted().text_sm();
            ui.segmented(&mut self.difficulty).small().w_fill().children(|g| {
                for (i, name) in DIFF_NAMES.iter().enumerate() {
                    g.item(i, *name);
                }
            });
            if ui.button("开始巡演 · 4 场景 4 首领").primary().large().w_fill().icon(IconName::Rocket).disabled(!can_launch).clicked() {
                act_launch = Some("tour");
            }
            if ui.button("直击首领 · BOSS 战").danger().large().w_fill().icon(IconName::Flame).disabled(!can_launch).clicked() {
                act_launch = Some("boss");
            }
            ui.text("巡演：依次穿越 4 个场景并击败 4 位首领；直击首领：跳过杂兵，直接挑战所选场景的多阶段 BOSS。游戏窗口内可随时切换曲目、暂停与重开。")
                .muted()
                .text_sm();
        });
        if let Some(mode) = act_launch {
            self.launch(mode, ui);
        }

        // 5) 运行状态卡片
        let (done, total, label) = self.state.progress.lock().map(|g| g.clone()).unwrap_or((0, 0, String::new()));
        let status = self.state.status.lock().map(|g| g.clone()).unwrap_or_default();
        let logs: Vec<String> = self.state.log.lock().map(|g| g.iter().rev().take(4).cloned().collect()).unwrap_or_default();
        ui.column().w_fill().p(12.0).gap(6.0).bg_surface().bordered().rounded_lg().children(|ui| {
            ui.row().w_fill().items_center().gap(6.0).children(|ui| {
                ui.text("运行状态").font_semibold().text_sm();
                ui.spacer();
                if busy {
                    ui.spinner().size(13.0);
                    ui.badge("后台分析中").warning();
                } else {
                    ui.badge("空闲").success();
                }
            });
            ui.text(&status).text_sm().truncate();
            if busy {
                let frac = if total > 0 { Some(done as f64 / total as f64) } else { None };
                ui.progress(frac);
                if !label.is_empty() {
                    ui.text(format_args!("{label}（{done}/{total}）")).muted().text_sm().truncate();
                }
            }
            for l in &logs {
                ui.text(l).muted().text_sm().truncate();
            }
        });
    }
}

impl App for Hub {
    /// 用户点击关闭 CPUI 主窗口：先关闭内嵌 WebView2 游戏视图（此时父窗口仍有效，可干净收尾），再放行关闭。
    fn close_requested(&mut self, _window: cpui::Window) -> bool {
        // 注意：不能在这里阻塞等待或泵消息——winit 回调内重入式泵消息会破坏 winit 事件循环，
        // 导致关窗后进程挂住。这里只发出异步关闭通知（shutdown_detached），随后立即放行：
        // CPUI 关闭窗口 → update() 发现无窗口 → app.quit() → 进程退出，WebView2 线程随进程回收。
        if let Some(gv) = self.game_view.take() {
            if self.game_open {
                gv.hide();
            }
            gv.shutdown_detached();
            self.state.log("已关闭内嵌游戏视图，正在退出音乐中枢");
        }
        self.game_open = false;
        true
    }

    fn ui(&mut self, ui: &mut Ui<'_>) {
        // 自动化 / 调试：首帧自动拉起一次游戏（PRISM_AUTOLAUNCH=tour|boss）
        if let Some(mode) = self.autolaunch.take() {
            let hwnd = current_hwnd(ui);
            match self.start_game(&mode, hwnd) {
                Ok((summary, _)) => self.state.log(format!("[autolaunch] {summary}")),
                Err(e) => self.state.log(format!("[autolaunch] 启动失败：{e}")),
            }
        }
        // 单窗口内嵌游戏视图显示期间：WebView2 子窗口铺满整个客户区，CPUI 只画同色暗底并轮询退出请求
        if self.game_open {
            self.poll_game();
            if self.game_open {
                let p = palette(ui);
                ui.column().fill().bg(p.bg).children(|_ui| {});
                ui.request_repaint_after(std::time::Duration::from_millis(150));
                return;
            }
        }
        self.handle_dialogs(ui);
        self.refresh();
        let p = palette(ui);
        let busy = self.state.busy.load(Ordering::SeqCst);

        ui.column().fill().children(|ui| {
            // ── 顶栏 ──
            ui.row().w_fill().px(18.0).py(12.0).gap(12.0).items_center().bg(p.bg.mix(p.surface, 0.55)).children(|ui| {
                ui.canvas(46.0, 46.0).paint(draw_logo);
                ui.column().gap(2.0).children(|ui| {
                    ui.row().gap(8.0).items_center().children(|ui| {
                        ui.heading("PRISM RUSH · 音乐中枢");
                        ui.badge(format!("v{VERSION}")).primary();
                        ui.badge("CPUI 原生界面").tone(Tone::Neutral);
                        ui.badge("Rust 曲库服务").tone(Tone::Neutral);
                    });
                    ui.text("2D 俯视角音乐弹幕射击 · Vite + Three.js 渲染 + Rust 后端 + CPUI 界面 · 曲目一站式管理")
                        .muted()
                        .text_sm();
                });
                ui.spacer();
                if busy {
                    ui.spinner().size(16.0);
                    ui.text("后台分析中…").text_sm().muted();
                }
                if self.port != 0 {
                    ui.badge(format!("● 本地服务 127.0.0.1:{}", self.port)).success();
                } else {
                    ui.badge("● 本地服务未启动").danger();
                }
            });
            ui.separator();

            // ── 主体 ──
            ui.row().w_fill().fill().gap(14.0).px(16.0).py(12.0).children(|ui| {
                self.left_column(ui);
                ui.scroll().w(344.0).h_fill().gap(10.0).children(|ui| {
                    self.right_column(ui);
                });
            });
            ui.separator();

            // ── 底栏 ──
            let builtin_n = self.state.builtin.len();
            let user_n = self.songs.len().saturating_sub(builtin_n);
            let fav_n = self.songs.iter().filter(|s| s.favorite).count();
            ui.row().w_fill().px(18.0).py(8.0).gap(10.0).items_center().bg(p.bg.mix(p.surface, 0.45)).children(|ui| {
                ui.icon(IconName::Info);
                ui.text("键鼠与手柄在游戏窗口内全面支持 · 曲库数据保存在程序目录 data/ 下 · F5 刷新 · 日志与进度见右侧状态卡")
                    .muted()
                    .text_sm()
                    .truncate();
                ui.spacer();
                ui.text(format_args!("共 {} 首 · 内置 {builtin_n} · 用户 {user_n} · 收藏 {fav_n}", self.songs.len()))
                    .muted()
                    .text_sm()
                    .mono()
                    .tabular_nums(true);
            });
        });

        if busy {
            ui.request_repaint_after(std::time::Duration::from_millis(120));
        }
        let _ = APP_TITLE;
        let _ = CYAN;
        let _ = PINK;
    }

    fn update(&mut self, app: &mut AppControl<'_>) {
        // 主窗口被关闭后退出整个进程（否则本地服务线程会让进程变成没有窗口的后台残留）。
        if app.windows().is_empty() {
            app.quit();
            return;
        }
        let waker = app.waker();
        if let Ok(mut g) = self.state.waker.lock() {
            *g = Some(waker);
        }
        if self.game_open {
            // 页面「返回音乐中枢」（按钮 / F10）或视图异常 → 隐藏视图并唤醒 CPUI 重绘音乐中枢界面
            self.poll_game();
            if !self.game_open {
                app.waker().wake();
            }
        }
    }
}

/// 取 CPUI 主窗口的 Win32 HWND（内嵌 WebView2 游戏视图的父窗口）；非 Windows 或不可用时为 0。
fn current_hwnd(ui: &Ui<'_>) -> isize {
    #[cfg(windows)]
    {
        use cpui::raw_window_handle::{HasWindowHandle, RawWindowHandle};
        if let Ok(h) = ui.window_handle() {
            if let RawWindowHandle::Win32(w) = h.as_raw() {
                return w.hwnd.get() as isize;
            }
        }
    }
    let _ = ui;
    0
}

// ══════════════════════════ 绘制辅助 ══════════════════════════

fn scene_hint(idx: usize) -> &'static str {
    match idx {
        0 => "深空观测站 · 失重环形回廊",
        1 => "恒星铸炉 · 永昼熔金裂谷",
        2 => "赛博核心 · 永夜霓虹网格",
        _ => "原初花园 · 翡翠水晶圣所",
    }
}

/// 把曲目里的场景 id / 名称（astral / solar / neon / emerald 或中文）转成可读的场景名。
fn scene_label(raw: &str) -> String {
    let key = raw.trim();
    match key.to_ascii_lowercase().as_str() {
        "astral" | "astral-ring" | "astral_ring" => "第 1 幕 · 星环回廊".to_string(),
        "solar" | "solar-forge" | "solar_forge" => "第 2 幕 · 熔金熔炉".to_string(),
        "neon" | "neon-matrix" | "neon_matrix" => "第 3 幕 · 霓虹矩阵".to_string(),
        "emerald" | "emerald-dream" | "emerald_dream" => "第 4 幕 · 翡翠幻境".to_string(),
        _ => key.to_string(),
    }
}

fn fmt_duration(sec: f64) -> String {
    let s = if sec.is_finite() && sec > 0.0 { sec as u64 } else { 0 };
    format!("{}:{:02}", s / 60, s % 60)
}

fn fmt_duration_long(sec: f64) -> String {
    if !sec.is_finite() || sec <= 0.0 {
        return "未知".to_string();
    }
    let m = (sec / 60.0).floor() as u64;
    let s = sec - m as f64 * 60.0;
    format!("{m} 分 {s:04.1} 秒")
}

fn fmt_size(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.0} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

fn meta_row(ui: &mut Ui<'_>, k: &str, v: &str) {
    ui.row().w_fill().justify_between().items_center().children(|ui| {
        ui.text(k).muted().text_sm();
        ui.text(v).text_sm().mono();
    });
}

/// 镜像柱状波形：中间向上下延伸。
fn draw_wave(p: &mut Painter<'_>, wave: &[u8], color: Color, gain: f32) {
    let (w, h) = p.size();
    if wave.is_empty() || w <= 2.0 || h <= 2.0 {
        return;
    }
    let n = wave.len();
    let bars = ((w / 2.6).floor() as usize).clamp(8, n.max(8));
    let step = w / bars as f32;
    let bw = (step * 0.58).max(1.0);
    let mid = h * 0.5;
    let max_h = (h - 2.0).max(2.0);
    for i in 0..bars {
        let idx = (i * n / bars).min(n - 1);
        let v = (wave[idx] as f32 / 100.0).clamp(0.0, 1.0);
        let bh = (v * max_h * gain).clamp(2.0, max_h);
        let x = i as f32 * step + (step - bw) * 0.5;
        let c = color.mix(Color::hex(0xffffff), 0.10 + 0.22 * v);
        p.rounded(Rect::new(x, mid - bh * 0.5, bw, bh), (bw * 0.5).min(2.0), c);
    }
}

/// 品牌棱镜标志。
fn draw_logo(p: &mut Painter<'_>) {
    let (w, h) = p.size();
    if w <= 2.0 || h <= 2.0 {
        return;
    }
    p.rounded(Rect::new(0.0, 0.0, w, h), 12.0, Color::hex(0x1b1550));
    let cx = w * 0.5;
    let cy = h * 0.54;
    let r = w.min(h) * 0.30;
    let a = (cx, cy - r * 1.05);
    let b = (cx - r * 0.95, cy + r * 0.72);
    let c = (cx + r * 0.95, cy + r * 0.72);
    let lw = (w * 0.055).clamp(1.5, 3.0);
    p.line(a, b, lw, Color::hex(CYAN));
    p.line(b, c, lw, Color::hex(VIOLET));
    p.line(c, a, lw, Color::hex(GOLD));
    // 内部折射光束
    p.line((cx - r * 0.52, cy - r * 0.08), (cx + r * 0.52, cy - r * 0.08), lw * 0.8, Color::hex(PINK));
    p.line((cx - r * 0.52, cy - r * 0.08), (cx + r * 0.86, cy + r * 0.56), lw * 0.7, Color::hex(0xffffff));
    p.line((cx + r * 0.30, cy + r * 0.40), (cx + r * 0.86, cy + r * 0.56), lw * 0.6, Color::hex(GOLD));
}