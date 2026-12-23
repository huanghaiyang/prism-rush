//! 单窗口游戏视图（Windows · WebView2）
//!
//! 目标：点击「开始巡演 / 直击首领」后**不再另开独立浏览器窗口**——游戏画面直接出现在 CPUI
//! 「音乐中枢」的同一个顶层窗口内（WebView2 子窗口铺满父窗口客户区），退出游戏后音乐中枢界面
//! 原位恢复，整个过程始终只有一个窗口。
//!
//! 结构：
//! - [`GameView::new`]：在后台 STA 线程初始化 WebView2 `Environment` + `Controller`（父窗口 = CPUI 主窗口 HWND，
//!   用户数据目录 = `data/webview2`）。初始化失败（例如系统未安装 WebView2 Runtime）时返回 `Err`，
//!   由调用方回退到外部浏览器窗口启动。
//! - [`GameView::open`]：导航到游戏地址（带 `embed=1`）、铺满客户区、显示并聚焦。
//! - [`GameView::hide`]：隐藏视图并导航到 `about:blank`（立刻停止音频 / 释放游戏资源）。
//! - [`GameView::take_exit`]：页面内「返回音乐中枢」按钮 / F10 通过 `chrome.webview.postMessage`
//!   发送 `{"type":"hub-exit"}`，或 WebView2 进程失败 / 页面加载失败时，返回退出原因；宿主轮询后隐藏视图。
//! - 环境变量：`PRISM_WEBVIEW_DEBUG=<port>` 为 WebView2 追加 `--remote-debugging-port=<port>`
//!   （供端到端自动化用 CDP 连接内嵌页面）；`PRISM_EXTERNAL=1` 由 hub 处理，强制使用外部窗口。

#[cfg(not(windows))]
use std::path::Path;

/// 游戏视图的退出原因。
#[derive(Debug, Clone)]
pub enum ExitKind {
    /// 页面请求返回音乐中枢（「返回音乐中枢」按钮 / F10）
    ToHub,
    /// 视图异常（WebView2 进程失败 / 页面加载失败）
    Error(String),
}

#[cfg(windows)]
mod platform {
    use super::ExitKind;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    use webview2_com::{
        CoTaskMemPWSTR, CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler,
        CreateCoreWebView2EnvironmentCompletedHandler, NavigationCompletedEventHandler, ProcessFailedEventHandler,
        WebMessageReceivedEventHandler,
    };
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetClientRect, PeekMessageW, PostThreadMessageW, SetForegroundWindow, TranslateMessage, MSG, PM_REMOVE, WM_APP,
    };

    /// 页面 → 宿主 的退出消息标记（`chrome.webview.postMessage(JSON.stringify({type:'hub-exit'}))`）
    pub const EXIT_MESSAGE: &str = "hub-exit";
    /// 游戏画面出现前的底色（与游戏背景一致，避免白屏闪烁）
    const DARK_BG: COREWEBVIEW2_COLOR = COREWEBVIEW2_COLOR { A: 255, R: 7, G: 9, B: 23 };

    enum Cmd {
        Open(String),
        Hide,
        Shutdown,
    }

    struct Shared {
        exit_flag: AtomicBool,
        exit_error: AtomicBool,
        exit_reason: Mutex<Option<String>>,
        /// 视图是否处于「显示游戏」状态（用于忽略隐藏后的导航/进程事件）
        visible: AtomicBool,
        /// 唤醒宿主（CPUI waker.wake()）
        notify: Box<dyn Fn() + Send + Sync>,
    }

    impl Shared {
        fn request_exit(&self, error: bool, reason: &str) {
            self.exit_error.store(error, Ordering::SeqCst);
            if let Ok(mut g) = self.exit_reason.lock() {
                *g = Some(reason.to_string());
            }
            self.exit_flag.store(true, Ordering::SeqCst);
            (self.notify)();
        }

        fn reset(&self) {
            self.exit_flag.store(false, Ordering::SeqCst);
            self.exit_error.store(false, Ordering::SeqCst);
            if let Ok(mut g) = self.exit_reason.lock() {
                *g = None;
            }
        }
    }

    /// 内嵌游戏视图句柄（持有后台 WebView2 线程；Drop 时通知线程关闭 WebView2 控制器）。
    pub struct GameView {
        tx: mpsc::Sender<Cmd>,
        thread_id: u32,
        shared: Arc<Shared>,
        /// WebView2 线程完成关闭后，其 done_tx 被丢弃 → 这里收到断开（用于有界等待）
        done: mpsc::Receiver<()>,
    }

    // GameView 只在 CPUI 主线程使用；内部仅通过 channel / 原子量跨线程通信。
    unsafe impl Send for GameView {}
    unsafe impl Sync for GameView {}

    impl GameView {
        /// 创建（或复用）内嵌游戏视图。`parent_hwnd` 为 CPUI 主窗口句柄；`user_data` 为 WebView2 用户数据目录。
        /// 初始化是同步的（首次约 0.3–2 秒）；失败时返回中文原因，调用方应回退到外部浏览器窗口。
        pub fn new(parent_hwnd: isize, user_data: &Path, notify: Box<dyn Fn() + Send + Sync>) -> Result<Self, String> {
            if parent_hwnd == 0 {
                return Err("未取得 CPUI 主窗口句柄".to_string());
            }
            let shared = Arc::new(Shared {
                exit_flag: AtomicBool::new(false),
                exit_error: AtomicBool::new(false),
                exit_reason: Mutex::new(None),
                visible: AtomicBool::new(false),
                notify,
            });
            let (tx, rx) = mpsc::channel::<Cmd>();
            let (done_tx, done_rx) = mpsc::channel::<()>();
            let user_data = user_data.to_path_buf();
            let shared_thread = shared.clone();
            let (ready_tx, ready_rx) = mpsc::channel::<(u32, Result<(), String>)>();
            let handle = thread::Builder::new()
                .name("prism-webview".to_string())
                .spawn(move || {
                    let (sid, co) = unsafe {
                        let co = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                        (GetCurrentThreadId(), co)
                    };
                    dlog(&user_data, &format!("[webview] 线程启动 tid={sid} CoInitializeEx={co:?}"));
                    match create_webview(parent_hwnd, &user_data, &shared_thread) {
                        Ok((controller, webview, environment)) => {
                            dlog(&user_data, "init: 成功 → 进入消息循环");
                            let _ = ready_tx.send((sid, Ok(())));
                            run_loop(parent_hwnd, controller, webview, environment, shared_thread, rx, user_data.clone());
                            dlog(&user_data, "shutdown: 线程退出");
                        }
                        Err(e) => {
                            dlog(&user_data, &format!("init: 失败 {e}"));
                            let _ = ready_tx.send((sid, Err(e)));
                        }
                    }
                    drop(done_tx);
                })
                .map_err(|e| format!("无法创建 WebView2 线程：{e}"))?;
            drop(handle); // 线程句柄分离：Drop 时用 done 通道做有界等待，不阻塞退出
            // 等待初始化结果：等待期间必须继续泵本线程（CPUI 主线程）的消息——WebView2 创建控制器时
            // 会向父窗口线程发送同步消息，若主线程阻塞不泵消息会死锁；超时或失败时返回中文原因，
            // 调用方回退到外部浏览器窗口。
            let mut msg = MSG::default();
            let deadline = Instant::now() + Duration::from_secs(15);
            let outcome = loop {
                match ready_rx.try_recv() {
                    Ok(v) => break Some(v),
                    Err(mpsc::TryRecvError::Disconnected) => break None,
                    Err(mpsc::TryRecvError::Empty) => {}
                }
                unsafe {
                    while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&msg);
                        let _ = DispatchMessageW(&msg);
                    }
                }
                if Instant::now() >= deadline {
                    break None;
                }
                thread::sleep(Duration::from_millis(6));
            };
            match outcome {
                Some((tid, Ok(()))) => Ok(GameView { tx, thread_id: tid, shared, done: done_rx }),
                Some((_, Err(e))) => Err(e),
                None => Err("WebView2 初始化超时（15 秒）".to_string()),
            }
        }

        /// 打开游戏页面：显示视图、铺满父窗口客户区、导航并聚焦。
        pub fn open(&self, url: &str) -> Result<(), String> {
            self.shared.reset();
            self.shared.visible.store(true, Ordering::SeqCst);
            self.tx.send(Cmd::Open(url.to_string())).map_err(|_| "WebView2 线程已退出".to_string())?;
            self.wake();
            Ok(())
        }

        /// 隐藏视图并卸载页面（停止声音、释放渲染资源）。
        pub fn hide(&self) {
            self.shared.visible.store(false, Ordering::SeqCst);
            self.shared.reset();
            if self.tx.send(Cmd::Hide).is_ok() {
                self.wake();
            }
        }

        /// 取出并清除退出请求：`None` = 无；`Some(ToHub)` = 页面请求返回音乐中枢；`Some(Error(..))` = 视图异常。
        pub fn take_exit(&self) -> Option<ExitKind> {
            if !self.shared.exit_flag.swap(false, Ordering::SeqCst) {
                return None;
            }
            let error = self.shared.exit_error.swap(false, Ordering::SeqCst);
            let reason = self.shared.exit_reason.lock().ok().and_then(|mut g| g.take()).unwrap_or_default();
            if error { Some(ExitKind::Error(reason)) } else { Some(ExitKind::ToHub) }
        }

        /// 非阻塞关闭：通知 WebView2 线程关闭控制器后立即返回，不等待、不泵消息（线程随进程退出被系统回收）。
        /// 用于 CPUI 关闭主窗口时——绝不能在 winit 事件回调里重入式泵消息（会破坏 winit 事件循环导致进程挂住）。
        pub fn shutdown_detached(self) {
            let _ = self.tx.send(Cmd::Shutdown);
            self.wake();
            std::mem::forget(self);
        }

        /// 阻塞式关闭（在 CPUI 主线程调用）：通知 WebView2 线程关闭控制器并等待其结束（有上限）。
        /// 等待期间持续泵主线程消息，避免 WebView2 的跨线程调用反向等待主线程而死锁。
        /// 注意：仅可在 winit 事件回调之外调用（回调内泵消息会重入 winit 的窗口过程）。
        pub fn shutdown_blocking(&mut self, timeout_ms: u64) {
            if self.tx.send(Cmd::Shutdown).is_err() {
                return;
            }
            self.wake();
            let deadline = Instant::now() + Duration::from_millis(timeout_ms);
            let mut msg = MSG::default();
            loop {
                match self.done.recv_timeout(Duration::from_millis(8)) {
                    Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
                unsafe {
                    while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&msg);
                        let _ = DispatchMessageW(&msg);
                    }
                }
                if Instant::now() >= deadline {
                    break;
                }
            }
        }

        fn wake(&self) {
            unsafe {
                let _ = PostThreadMessageW(self.thread_id, WM_APP, WPARAM(0), LPARAM(0));
            }
        }
    }

    impl Drop for GameView {
        fn drop(&mut self) {
            if self.tx.send(Cmd::Shutdown).is_err() {
                return; // WebView2 线程已退出
            }
            self.wake();
            // 有界等待（≤1.5 秒）：正常情况下线程会调用 controller.Close() 并退出；
            // 即使 WebView2 关闭过程偶发卡顿，也不阻塞 CPUI / 进程退出（线程随进程结束被系统回收）。
            let _ = self.done.recv_timeout(Duration::from_millis(1500));
        }
    }

    /// 调试构建下的诊断日志（写入 `<数据目录>/embed-debug.log`；release 构建为空操作）。
    fn dlog(user_data: &Path, msg: &str) {
        if !cfg!(debug_assertions) {
            return;
        }
        use std::io::Write;
        let path = match user_data.parent() {
            Some(p) => p.join("embed-debug.log"),
            None => user_data.join("embed-debug.log"),
        };
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
            let _ = writeln!(f, "{ms} {msg}");
        }
    }

    fn client_rect(parent: HWND) -> RECT {
        let mut rc = RECT::default();
        unsafe {
            let _ = GetClientRect(parent, &mut rc);
        }
        rc
    }

    fn rect_eq(a: &RECT, b: &RECT) -> bool {
        a.left == b.left && a.top == b.top && a.right == b.right && a.bottom == b.bottom
    }

    /// 追加给 WebView2 浏览器的启动参数（主题、自动播放、滚动条等；调试时开放远程调试端口）。
    fn browser_args() -> String {
        let mut args = String::from(
            "--autoplay-policy=no-user-gesture-required \
             --disable-features=Translate,TranslateUI,msEdgeTranslate,msWebOOUI,msPdfOOUI \
             --disable-pinch --overscroll-history-navigation=0 --hide-scrollbars \
             --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows \
             --force-color-profile=srgb",
        );
        if let Ok(port) = std::env::var("PRISM_WEBVIEW_DEBUG") {
            let port = port.trim();
            if !port.is_empty() {
                args.push_str(&format!(" --remote-debugging-port={port} --remote-allow-origins=*"));
            }
        }
        args
    }

    fn create_webview(
        parent: isize,
        user_data: &Path,
        shared: &Arc<Shared>,
    ) -> Result<(ICoreWebView2Controller, ICoreWebView2, ICoreWebView2Environment), String> {
        let parent_hwnd = HWND(parent as *mut c_void);
        let _ = std::fs::create_dir_all(user_data);
        let data_w: Vec<u16> = user_data.as_os_str().encode_wide().chain(std::iter::once(0)).collect();

        // ① 环境（浏览器进程 + 用户数据目录）
        let environment: ICoreWebView2Environment = {
            let options = CoreWebView2EnvironmentOptions::default();
            unsafe {
                options.set_additional_browser_arguments(browser_args());
            }
            let options: ICoreWebView2EnvironmentOptions = options.into();
            let (tx, rx) = mpsc::channel::<Result<ICoreWebView2Environment, String>>();
            let data_w = data_w.clone();
            let (ld1, ld2) = (user_data.to_path_buf(), user_data.to_path_buf());
            dlog(user_data, "env: 调用 CreateCoreWebView2EnvironmentWithOptions");
            let outcome = CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
                Box::new(move |handler| unsafe {
                    let r = CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), PCWSTR(data_w.as_ptr()), &options, &handler);
                    dlog(&ld1, &format!("env: 调用返回 {r:?}"));
                    r.map_err(webview2_com::Error::WindowsError)
                }),
                Box::new(move |error_code, env| {
                    dlog(&ld2, &format!("env: 回调 error_code={error_code:?} has_env={}", env.is_some()));
                    let r = match error_code {
                        Ok(()) => env.ok_or_else(|| "WebView2 环境创建返回空对象".to_string()),
                        Err(e) => Err(format!("WebView2 环境创建失败（系统可能未安装 WebView2 Runtime）：{e}")),
                    };
                    let _ = tx.send(r);
                    Ok(())
                }),
            );
            if let Err(e) = outcome {
                return Err(format!("WebView2 环境创建失败（系统可能未安装 WebView2 Runtime）：{e}"));
            }
            rx.recv().map_err(|_| "WebView2 环境创建无响应".to_string())??
        };
        dlog(user_data, "env: 已就绪");

        // ② 控制器（父窗口 = CPUI 主窗口，子窗口铺在客户区之上）
        let controller: ICoreWebView2Controller = {
            let (tx, rx) = mpsc::channel::<Result<ICoreWebView2Controller, String>>();
            let env_for_ctrl = environment.clone();
            let (ld1, ld2) = (user_data.to_path_buf(), user_data.to_path_buf());
            dlog(user_data, "controller: 调用 CreateCoreWebView2Controller");
            let outcome = CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
                Box::new(move |handler| unsafe {
                    let r = env_for_ctrl.CreateCoreWebView2Controller(parent_hwnd, &handler);
                    dlog(&ld1, &format!("controller: 调用返回 {r:?}"));
                    r.map_err(webview2_com::Error::WindowsError)
                }),
                Box::new(move |error_code, ctrl| {
                    dlog(&ld2, &format!("controller: 回调 error_code={error_code:?} has_ctrl={}", ctrl.is_some()));
                    let r = match error_code {
                        Ok(()) => ctrl.ok_or_else(|| "WebView2 控制器为空".to_string()),
                        Err(e) => Err(format!("WebView2 控制器创建失败：{e}")),
                    };
                    let _ = tx.send(r);
                    Ok(())
                }),
            );
            if let Err(e) = outcome {
                return Err(format!("WebView2 控制器创建失败：{e}"));
            }
            rx.recv().map_err(|_| "WebView2 控制器创建无响应".to_string())??
        };
        let webview = unsafe { controller.CoreWebView2().map_err(|e| format!("CoreWebView2 不可用：{e}"))? };
        dlog(user_data, "controller: 已就绪");

        // ③ 外观与交互设置：游戏用不到浏览器功能区（右键菜单 / 状态栏 / 缩放 / 快捷键 / 侧滑），全部关闭
        unsafe {
            if let Ok(s) = webview.Settings() {
                let _ = s.SetAreDefaultContextMenusEnabled(false);
                let _ = s.SetAreDevToolsEnabled(false);
                let _ = s.SetIsStatusBarEnabled(false);
                let _ = s.SetIsZoomControlEnabled(false);
                let _ = s.SetIsBuiltInErrorPageEnabled(false);
            }
            if let Ok(s3) = webview.Settings().and_then(|s| s.cast::<ICoreWebView2Settings3>()) {
                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
            }
            if let Ok(s4) = webview.Settings().and_then(|s| s.cast::<ICoreWebView2Settings4>()) {
                let _ = s4.SetIsGeneralAutofillEnabled(false);
                let _ = s4.SetIsPasswordAutosaveEnabled(false);
            }
            if let Ok(s5) = webview.Settings().and_then(|s| s.cast::<ICoreWebView2Settings5>()) {
                let _ = s5.SetIsPinchZoomEnabled(false);
            }
            if let Ok(s6) = webview.Settings().and_then(|s| s.cast::<ICoreWebView2Settings6>()) {
                let _ = s6.SetIsSwipeNavigationEnabled(false);
            }
            if let Ok(c2) = controller.cast::<ICoreWebView2Controller2>() {
                let _ = c2.SetDefaultBackgroundColor(DARK_BG);
            }
            if let Ok(c3) = controller.cast::<ICoreWebView2Controller3>() {
                let _ = c3.SetShouldDetectMonitorScaleChanges(false);
            }
            let _ = controller.SetBounds(client_rect(parent_hwnd));
            let _ = controller.SetIsVisible(false);
        }
        dlog(user_data, "settings: 完成");

        // ④ 页面 → 宿主 消息：{"type":"hub-exit"} 表示玩家要返回音乐中枢
        {
            let shared_msg = shared.clone();
            let mut token = 0;
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
                if let Some(args) = args {
                    let mut p = PWSTR::null();
                    let got = unsafe { args.TryGetWebMessageAsString(&mut p) };
                    if got.is_ok() && !p.is_null() {
                        let text = CoTaskMemPWSTR::from(p).to_string();
                        if text.contains(EXIT_MESSAGE) {
                            shared_msg.request_exit(false, EXIT_MESSAGE);
                        }
                    }
                }
                Ok(())
            }));
            unsafe {
                webview
                    .add_WebMessageReceived(&handler, &mut token)
                    .map_err(|e| format!("注册 WebMessageReceived 失败：{e}"))?;
            }
        }

        // ⑤ 浏览器/渲染进程异常退出 → 通知宿主关闭视图（下次启动会重新创建干净的环境）
        {
            let shared_pf = shared.clone();
            let mut token = 0;
            let handler = ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
                let mut detail = String::from("未知");
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    if unsafe { args.ProcessFailedKind(&mut kind) }.is_ok() {
                        detail = format!("{}", kind.0);
                    }
                }
                if shared_pf.visible.load(Ordering::SeqCst) {
                    shared_pf.request_exit(true, &format!("WebView2 进程异常退出（kind={detail}）"));
                }
                Ok(())
            }));
            unsafe {
                let _ = webview.add_ProcessFailed(&handler, &mut token);
            }
        }

        // ⑥ 页面加载失败（导航失败）→ 仅当视图处于显示状态时上报
        {
            let shared_nav = shared.clone();
            let mut token = 0;
            let handler = NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
                if let Some(args) = args {
                    let mut ok = BOOL(0);
                    let got = unsafe { args.IsSuccess(&mut ok) };
                    if got.is_ok() && !ok.as_bool() && shared_nav.visible.load(Ordering::SeqCst) {
                        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                        let _ = unsafe { args.WebErrorStatus(&mut status) };
                        shared_nav.request_exit(true, &format!("游戏页面加载失败（status={}）", status.0));
                    }
                }
                Ok(())
            }));
            unsafe {
                let _ = webview.add_NavigationCompleted(&handler, &mut token);
            }
        }

        Ok((controller, webview, environment))
    }

    // （调试日志见 dlog）

    fn run_loop(
        parent: isize,
        controller: ICoreWebView2Controller,
        webview: ICoreWebView2,
        _environment: ICoreWebView2Environment,
        shared: Arc<Shared>,
        rx: mpsc::Receiver<Cmd>,
        log_dir: PathBuf,
    ) {
        let parent_hwnd = HWND(parent as *mut c_void);
        let mut msg = MSG::default();
        let mut last_rect = client_rect(parent_hwnd);
        let mut last_check = Instant::now();
        let mut focus_pending: Option<Instant> = None;

        loop {
            while let Ok(cmd) = rx.try_recv() {
                match cmd {
                    Cmd::Open(url) => {
                        let rc = client_rect(parent_hwnd);
                        last_rect = rc;
                        unsafe {
                            let _ = controller.SetBounds(rc);
                            let _ = controller.SetIsVisible(true);
                            let _ = webview.Navigate(&HSTRING::from(url.as_str()));
                            let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                            let _ = SetForegroundWindow(parent_hwnd);
                        }
                        focus_pending = Some(Instant::now());
                    }
                    Cmd::Hide => {
                        unsafe {
                            let _ = controller.SetIsVisible(false);
                            let _ = webview.Navigate(&HSTRING::from("about:blank"));
                            let _ = SetFocus(Some(parent_hwnd));
                        }
                        focus_pending = None;
                    }
                    Cmd::Shutdown => {
                        dlog(&log_dir, "shutdown: begin");
                        unsafe {
                            let _ = controller.SetIsVisible(false);
                            dlog(&log_dir, "shutdown: hidden");
                            let _ = webview.Navigate(&HSTRING::from("about:blank"));
                            dlog(&log_dir, "shutdown: navigated");
                            let _ = controller.Close();
                            dlog(&log_dir, "shutdown: closed");
                        }
                        return;
                    }
                }
            }

            // 泵线程消息（WebView2 事件回调在本线程派发）
            unsafe {
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }

            // 页面加载后补一次聚焦：确保键盘（WASD / 空格 / F10）直接进入游戏页面
            if let Some(t0) = focus_pending {
                if t0.elapsed() >= Duration::from_millis(400) {
                    focus_pending = None;
                    if shared.visible.load(Ordering::SeqCst) {
                        unsafe {
                            let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                        }
                    }
                }
            }

            // 跟随父窗口尺寸变化（最大化 / 还原 / 拖拽边框）
            if shared.visible.load(Ordering::SeqCst) && last_check.elapsed() >= Duration::from_millis(100) {
                last_check = Instant::now();
                let rc = client_rect(parent_hwnd);
                if !rect_eq(&rc, &last_rect) {
                    last_rect = rc;
                    unsafe {
                        let _ = controller.SetBounds(rc);
                    }
                }
            }

            thread::sleep(Duration::from_millis(8));
        }
    }
}

#[cfg(windows)]
pub use platform::GameView;

// ───────────────────────── 非 Windows 平台：占位实现（始终回退外部浏览器窗口） ─────────────────────────
#[cfg(not(windows))]
pub struct GameView;

#[cfg(not(windows))]
impl GameView {
    pub fn new(_parent_hwnd: isize, _user_data: &Path, _notify: Box<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        Err("内嵌 WebView2 游戏视图仅支持 Windows".to_string())
    }
    pub fn open(&self, _url: &str) -> Result<(), String> {
        Err("内嵌 WebView2 游戏视图仅支持 Windows".to_string())
    }
    pub fn hide(&self) {}
    pub fn shutdown_detached(self) {}
    pub fn shutdown_blocking(&mut self, _timeout_ms: u64) {}
    pub fn take_exit(&self) -> Option<ExitKind> {
        None
    }
}