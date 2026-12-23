//! PRISM RUSH · 棱镜狂潮 —— Rust 音乐中枢入口。
//!
//! 两种运行模式：
//! - 默认：启动内嵌本地服务（127.0.0.1:47820）+ CPUI 原生「音乐中枢」界面；
//! - `--serve`：只启动本地服务（无界面），用于自动化测试或浏览器直连。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analyze;
mod embed;
mod hub;
mod launcher;
mod model;
mod server;

use cpui::{Appearance, Color, Locale, Options, Theme};

fn build_theme() -> Theme {
    let accent = Color::hex(0x39e6ff);
    let mut dark = Theme::dark().with_accent(accent).with_radius(12.0);
    dark.background = Color::hex(0x070917);
    dark.foreground = Color::hex(0xf2f5ff);
    dark.surface = Color::hex(0x121736);
    dark.muted = Color::hex(0x1b2148);
    dark.muted_foreground = Color::hex(0x97a3d6);
    dark.border = Color::hex(0x283163);
    dark.border_strong = Color::hex(0x3f4d94);
    dark
}

fn main() -> Result<(), cpui::Error> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let serve_only = args.iter().any(|a| a == "--serve" || a == "--headless");

    let paths = model::resolve_paths();
    let state = server::AppState::new(paths);
    let (port, _fresh) = server::start_server(state.clone());

    if serve_only {
        server::serve_forever(state);
        return Ok(());
    }

    if !server::asset_exists("index.html") {
        eprintln!("[prism-rush] 警告：内嵌前端资源缺失（dist/index.html）。请先执行 npm run build:web 后重新编译。");
    }

    let theme = build_theme();
    let options = Options::new(model::APP_TITLE)
        .size(1240, 800)
        .min_size(1060, 700)
        .appearance(Appearance::Dark)
        .themes(theme.clone(), theme)
        .locale(Locale::zh_cn());

    let hub = hub::Hub::new(state.clone(), port);
    cpui::run(options, hub)
}