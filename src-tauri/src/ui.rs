//! 弹窗（panel 窗口）桥：状态推送、定位、焦点控制、向用户提问（选文件夹/确认/选项）。
//!
//! 焦点策略：
//! - 听写 / 转写 / 执行中：窗口带 WS_EX_NOACTIVATE，**绝不抢焦点**（用户的选区还在原程序里）。
//! - 需要交互（输入框 / 提问 / 结果可点）：去掉 NOACTIVATE，让点击能正常工作；只有"输入框"会主动 set_focus。

use crate::capture::{FgInfo, Selection};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize};

// ───────────────────────── 视图模型 ─────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub ext: String,
    pub size: u64,
    pub is_dir: bool,
}

pub fn file_view(path: &str) -> FileView {
    let p = std::path::Path::new(path);
    let md = std::fs::metadata(p).ok();
    FileView {
        path: path.to_string(),
        name: p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string()),
        dir: p.parent().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        ext: p.extension().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default(),
        size: md.as_ref().map(|m| m.len()).unwrap_or(0),
        is_dir: md.map(|m| m.is_dir()).unwrap_or(false),
    }
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CtxView {
    /// none | text | files | screen
    pub kind: String,
    pub label: String,
    pub preview: String,
    pub files: Vec<FileView>,
    pub app: String,
    pub title: String,
}

pub fn ctx_view(fg: &FgInfo, sel: &Selection, screen: bool) -> CtxView {
    let mut v = CtxView { kind: "none".into(), app: fg.exe.clone(), title: fg.title.clone(), ..Default::default() };
    if screen {
        v.kind = "screen".into();
        v.label = "当前屏幕 / 页面".into();
        return v;
    }
    match sel {
        Selection::None => v.label = "未选中内容".into(),
        Selection::Text(t) => {
            v.kind = "text".into();
            v.label = format!("已选中 {} 字", t.chars().count());
            v.preview = t.chars().take(120).collect();
        }
        Selection::Files(fs) => {
            v.kind = "files".into();
            v.files = fs.iter().map(|f| file_view(f)).collect();
            v.label = if fs.len() == 1 { v.files[0].name.clone() } else { format!("{} 个文件", fs.len()) };
        }
    }
    v
}

// ───────────────────────── 事件 ─────────────────────────

pub fn emit(app: &AppHandle, v: Value) {
    let _ = app.emit_to("panel", "panel-state", v);
}

pub fn emit_error(app: &AppHandle, msg: &str) {
    interactive(app, false);
    CANCELLABLE.store(false, Ordering::Relaxed); // 报错卡不需要 Esc 取消
    emit(app, json!({ "phase": "error", "message": msg }));
}

// ───────────────────────── 窗口 ─────────────────────────

#[cfg(windows)]
pub(crate) fn set_noactivate(w: &tauri::WebviewWindow, on: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW};
    if let Ok(h) = w.hwnd() {
        let hwnd = HWND(h.0 as *mut core::ffi::c_void);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let flag = WS_EX_NOACTIVATE.0 as isize;
            let new = if on { ex | flag | WS_EX_TOOLWINDOW.0 as isize } else { ex & !flag };
            if new != ex {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new);
            }
        }
    }
}

/// macOS：没有 WS_EX_NOACTIVATE。面板窗口设成"不能成为 key window"，再加上 App 是不进 Dock 的辅助程序（Accessory），
/// 显示面板就不会把键盘焦点从原程序手里抢走；需要交互时再放开。
#[cfg(not(windows))]
pub(crate) fn set_noactivate(w: &tauri::WebviewWindow, on: bool) {
    let _ = w.set_focusable(!on);
}

/// 切换面板是否可交互（false = 不抢焦点的纯展示）
pub fn interactive(app: &AppHandle, yes: bool) {
    CANCELLABLE.store(!yes, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("panel") {
        set_noactivate(&w, !yes);
    }
}

pub fn focus_panel(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("panel") {
        set_noactivate(&w, false);
        let _ = w.set_focus();
    }
}

/// 面板是否显示着 / 是否处于"不可交互"（聆听、转写、执行中）——此时全局 Esc 可取消整个任务
static PANEL_SHOWN: AtomicBool = AtomicBool::new(false);
static CANCELLABLE: AtomicBool = AtomicBool::new(false);
pub fn esc_cancellable() -> bool {
    PANEL_SHOWN.load(Ordering::Relaxed) && CANCELLABLE.load(Ordering::Relaxed)
}

/// 面板正显示着"结果 / 报错 / 提问"这类静态卡片（不是在聆听、转写、执行中）。
/// 这时再按热键 = 接着当前这段对话说话；面板已经收起（看完关掉了）才是新对话。
pub fn result_showing() -> bool {
    PANEL_SHOWN.load(Ordering::Relaxed) && !CANCELLABLE.load(Ordering::Relaxed)
}

/// 面板是否固定停靠在屏幕底部正中（用户拖动过就变成 false，下次按热键再停靠）
static DOCKED: AtomicBool = AtomicBool::new(true);
static MON_PT: Mutex<(i32, i32)> = Mutex::new((0, 0));
/// 页面最近一次上报的布局（逻辑像素）
static LAYOUT: Mutex<(f64, f64)> = Mutex::new((380.0, 70.0));
use std::sync::atomic::AtomicBool;

pub(crate) fn monitor_at(w: &tauri::WebviewWindow, pt: (i32, i32)) -> Option<tauri::Monitor> {
    let mons = w.available_monitors().ok()?;
    mons.iter()
        .find(|m| {
            let (p, s) = (m.position(), m.size());
            // macOS 的光标坐标是"点"（逻辑像素），显示器的位置 / 尺寸是物理像素 → 先除以缩放比再比较
            #[cfg(target_os = "macos")]
            let (px, py, sw, sh) = {
                let k = m.scale_factor();
                ((p.x as f64 / k) as i32, (p.y as f64 / k) as i32, (s.width as f64 / k) as i32, (s.height as f64 / k) as i32)
            };
            #[cfg(not(target_os = "macos"))]
            let (px, py, sw, sh) = (p.x, p.y, s.width as i32, s.height as i32);
            pt.0 >= px && pt.0 < px + sw && pt.1 >= py && pt.1 < py + sh
        })
        .cloned()
        .or_else(|| w.primary_monitor().ok().flatten())
}

/// 底部正中：水平居中，底边距工作区底部 28 逻辑像素；高度变化时向上生长
#[cfg(not(target_os = "macos"))]
fn dock(w: &tauri::WebviewWindow) {
    let (lw, lh) = *LAYOUT.lock().unwrap();
    let pt = *MON_PT.lock().unwrap();
    let Some(m) = monitor_at(w, pt) else { return };
    let scale = m.scale_factor();
    let (pw, ph) = ((lw * scale).round() as i32, (lh * scale).round() as i32);
    let wa = m.work_area();
    let (l, r, b) = (wa.position.x, wa.position.x + wa.size.width as i32, wa.position.y + wa.size.height as i32);
    let x = l + (r - l - pw) / 2;
    let y = b - (28.0 * scale).round() as i32 - ph;
    let _ = w.set_size(PhysicalSize::new(pw.max(1) as u32, ph.max(1) as u32));
    let _ = w.set_position(PhysicalPosition::new(x, y));
}

/// macOS：窗口坐标本来就是逻辑像素（点），全程用逻辑单位算，多块不同缩放比的屏幕也不会错位。
/// 工作区已经扣掉了菜单栏和程序坞，所以面板会停在程序坞上方。
#[cfg(target_os = "macos")]
fn dock(w: &tauri::WebviewWindow) {
    let (lw, lh) = *LAYOUT.lock().unwrap();
    let pt = *MON_PT.lock().unwrap();
    let Some(m) = monitor_at(w, pt) else { return };
    let k = m.scale_factor();
    let wa = m.work_area();
    let (l, t) = (wa.position.x as f64 / k, wa.position.y as f64 / k);
    let (ww, wh) = (wa.size.width as f64 / k, wa.size.height as f64 / k);
    let x = l + (ww - lw) / 2.0;
    let y = t + wh - 28.0 - lh;
    let _ = w.set_size(tauri::LogicalSize::new(lw.max(1.0), lh.max(1.0)));
    let _ = w.set_position(tauri::LogicalPosition::new(x, y));
}

/// 按热键时显示面板：停靠在光标所在屏幕的底部正中，不抢焦点
pub fn show_panel_at(app: &AppHandle, cursor: (i32, i32)) {
    let Some(w) = app.get_webview_window("panel") else { return };
    DOCKED.store(true, Ordering::Relaxed);
    *MON_PT.lock().unwrap() = cursor;
    set_noactivate(&w, true);
    dock(&w);
    let _ = w.show();
    PANEL_SHOWN.store(true, Ordering::Relaxed);
    let _ = w.set_always_on_top(true);
    // macOS：全屏应用在独立的桌面空间里，要在主线程上把面板的层级和空间行为设好，才不会被盖在全屏窗口下面。
    // （set_always_on_top 每次都会把层级重置成普通浮动层，所以每次显示后都要设一遍）
    #[cfg(target_os = "macos")]
    {
        let w2 = w.clone();
        let _ = app.run_on_main_thread(move || {
            if let Ok(p) = w2.ns_window() {
                crate::mac::float_over_fullscreen(p);
            }
        });
    }
}

pub fn hide_panel(app: &AppHandle) {
    PANEL_SHOWN.store(false, Ordering::Relaxed);
    CANCELLABLE.store(false, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("panel") {
        let _ = w.hide();
    }
}

pub fn panel_visible(app: &AppHandle) -> bool {
    app.get_webview_window("panel").and_then(|w| w.is_visible().ok()).unwrap_or(false)
}

/// 页面上报内容尺寸（逻辑像素）；窗口随内容缩放，停靠时保持底部正中
#[tauri::command]
pub fn panel_layout(app: AppHandle, w: f64, h: f64) {
    let Some(win) = app.get_webview_window("panel") else { return };
    if !(w.is_finite() && h.is_finite()) || w < 20.0 || h < 20.0 {
        return;
    }
    *LAYOUT.lock().unwrap() = (w.min(900.0), h.min(900.0));
    if DOCKED.load(Ordering::Relaxed) {
        dock(&win);
    } else {
        let _ = win.set_size(tauri::LogicalSize::new(w.min(900.0), h.min(900.0)));
    }
}

/// 鼠标现在是不是在面板窗口范围内。前端用它判断"悬停"：系统的指针进出事件在窗口被隐藏 / 程序不在前台时会丢，
/// 悬停状态就会卡住；直接问鼠标位置最可靠。坐标换算和 monitor_at 一致（macOS：点；其它：物理像素）。
#[tauri::command]
pub fn panel_cursor_inside(app: AppHandle) -> bool {
    let Some(w) = app.get_webview_window("panel") else { return false };
    if !w.is_visible().unwrap_or(false) {
        return false;
    }
    let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) else { return false };
    let (cx, cy) = crate::capture::cursor_xy();
    #[cfg(target_os = "macos")]
    let (x, y, ww, hh) = {
        let k = w.scale_factor().unwrap_or(1.0);
        (p.x as f64 / k, p.y as f64 / k, s.width as f64 / k, s.height as f64 / k)
    };
    #[cfg(not(target_os = "macos"))]
    let (x, y, ww, hh) = (p.x as f64, p.y as f64, s.width as f64, s.height as f64);
    let m = 6.0; // 边缘留一点余量
    let (cx, cy) = (cx as f64, cy as f64);
    cx >= x - m && cx < x + ww + m && cy >= y - m && cy < y + hh + m
}

/// 用户按住面板拖动
#[tauri::command]
pub fn panel_drag(app: AppHandle) {
    if let Some(w) = app.get_webview_window("panel") {
        DOCKED.store(false, Ordering::Relaxed);
        let _ = w.start_dragging();
    }
}

#[tauri::command]
pub fn panel_focus(app: AppHandle) {
    focus_panel(&app);
}

#[tauri::command]
pub fn panel_hide(app: AppHandle) {
    crate::session::cancel_current(&app);
    hide_panel(&app);
    emit(&app, json!({ "phase": "idle" }));
}

// ───────────────────────── 向用户提问 ─────────────────────────

static PENDING: OnceLock<Mutex<HashMap<String, Sender<Value>>>> = OnceLock::new();
fn pending() -> &'static Mutex<HashMap<String, Sender<Value>>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}
static ASK_ID: AtomicU64 = AtomicU64::new(1);

/// 当前有几张"向用户提问"的卡片在等回答。有的时候，进度推送（Sink）必须停，
/// 否则它每 0.4 秒推一次"执行中"，会把刚弹出的确认卡立刻清掉，用户根本看不到。
static ASKS_OPEN: AtomicUsize = AtomicUsize::new(0);
pub fn ask_pending() -> bool {
    ASKS_OPEN.load(Ordering::Relaxed) > 0
}
struct AskGuard;
impl Drop for AskGuard {
    fn drop(&mut self) {
        ASKS_OPEN.fetch_sub(1, Ordering::Relaxed);
    }
}

/// 阻塞等待用户在弹窗里作答。spec 至少含 kind/title；返回前端回传的 value。
pub fn ask(app: &AppHandle, mut spec: Value) -> Result<Value, String> {
    let id = format!("ask{}", ASK_ID.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = channel::<Value>();
    pending().lock().unwrap().insert(id.clone(), tx);
    spec["phase"] = json!("ask");
    spec["id"] = json!(id);
    if spec["kind"] == "folder" && spec.get("suggestions").is_none() {
        spec["suggestions"] = json!(folder_suggestions());
    }
    ASKS_OPEN.fetch_add(1, Ordering::Relaxed);
    let _guard = AskGuard; // 函数结束（回答 / 超时 / 取消）时自动减一
    if !panel_visible(app) {
        show_panel_at(app, crate::capture::cursor_xy());
    }
    interactive(app, true);
    emit(app, spec);
    match rx.recv_timeout(Duration::from_secs(600)) {
        Ok(v) => Ok(v),
        Err(_) => {
            pending().lock().unwrap().remove(&id);
            Err("等待用户选择超时，或已被取消".into())
        }
    }
}

pub fn cancel_asks() {
    pending().lock().unwrap().clear(); // 丢掉 Sender → 等待方立刻收到断开错误
}

#[tauri::command]
pub fn ask_reply(id: String, value: Value) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) {
        let _ = tx.send(value);
    }
}

// ───────────────────────── 文件夹 ─────────────────────────

#[derive(Serialize, Clone)]
pub struct FolderItem {
    pub path: String,
    pub name: String,
    pub kind: String,
}

#[tauri::command]
pub fn folder_suggestions() -> Vec<FolderItem> {
    let mut out: Vec<FolderItem> = vec![];
    let mut seen: Vec<String> = vec![];
    let mut add = |path: String, name: &str, kind: &str, out: &mut Vec<FolderItem>| {
        let key = path.to_lowercase();
        if std::path::Path::new(&path).is_dir() && !seen.contains(&key) {
            seen.push(key);
            out.push(FolderItem { path, name: name.to_string(), kind: kind.to_string() });
        }
    };
    // 源文件所在目录
    if let Some(dir) = crate::session::current_source_dir() {
        add(dir, "源文件所在文件夹", "source", &mut out);
    }
    for f in crate::config::get().recent_folders {
        let name = std::path::Path::new(&f).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| f.clone());
        add(f, &name, "recent", &mut out);
    }
    if let Ok(home) = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        // macOS 的"视频"文件夹叫 Movies；不存在的目录 add 里会自动跳过
        for (sub, name) in [("Desktop", "桌面"), ("Documents", "文档"), ("Downloads", "下载"), ("Pictures", "图片"), ("Videos", "视频"), ("Movies", "影片"), ("Music", "音乐")] {
            add(std::path::Path::new(&home).join(sub).to_string_lossy().to_string(), name, "known", &mut out);
        }
    }
    out
}

/// 系统文件夹选择器（挂在面板上，避免被置顶面板盖住）
#[tauri::command]
pub async fn browse_folder(app: AppHandle, start: Option<String>) -> Option<String> {
    let win = app.get_webview_window("panel");
    if let Some(w) = &win {
        let _ = w.set_always_on_top(false);
    }
    let win2 = win.clone();
    let r = tokio::task::spawn_blocking(move || {
        let mut d = rfd::FileDialog::new().set_title("选择文件夹");
        if let Some(s) = start {
            if std::path::Path::new(&s).is_dir() {
                d = d.set_directory(s);
            }
        }
        if let Some(w) = &win2 {
            d = d.set_parent(w);
        }
        d.pick_folder()
    })
    .await
    .ok()
    .flatten();
    if let Some(w) = &win {
        let _ = w.set_always_on_top(true);
    }
    r.map(|p| p.to_string_lossy().to_string())
}

// ───────────────────────── 文件操作（弹窗里的按钮） ─────────────────────────

/// 解码 %XX（链接里的路径常被 URL 编码）
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() + 0 {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 点击回答里的链接 / 文件：
///  - http(s) → 系统默认浏览器
///  - 本地路径（C:/x、C:\x、/Users/x、file:///x，可能带 URL 编码）→ 默认程序打开
///  - 可执行 / 脚本类文件**不运行**，只在资源管理器 / 访达里定位（链接内容来自模型输出，不能当可信指令）
/// Windows 一律经 explorer 启动、不经 cmd；macOS 经 /usr/bin/open，参数不过 shell，`&` 之类的元字符不会被解释。
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    let p = path.trim().trim_matches(|c| c == '`' || c == '"' || c == '\'').to_string();
    if p.is_empty() {
        return Err("空路径".into());
    }
    if p.starts_with("http://") || p.starts_with("https://") {
        return sys_open(&[&p]);
    }
    let s = local_path(&p);
    let target = std::path::Path::new(&s);
    if !target.exists() {
        return Err(format!("找不到：{s}"));
    }
    let ext = target.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let risky = [
        "exe", "bat", "cmd", "com", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msi", "msc", "lnk", "scr", "hta", "reg", "cpl", "jar", "dll", "url", "pif", "appref-ms",
        // macOS：应用、安装包、脚本、自动化流程
        "app", "command", "sh", "zsh", "bash", "tool", "scpt", "scptd", "applescript", "workflow", "action", "pkg", "mpkg", "dmg", "terminal", "inetloc", "webloc", "fileloc", "py", "rb", "pl",
    ];
    // 没有扩展名但带可执行权限的文件（Unix 可执行文件），双击会在终端里运行 → 也只定位
    #[cfg(unix)]
    let risky_mode = {
        use std::os::unix::fs::PermissionsExt;
        ext.is_empty() && target.is_file() && target.metadata().map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    };
    #[cfg(not(unix))]
    let risky_mode = false;
    if risky.contains(&ext.as_str()) || risky_mode {
        return reveal(&s);
    }
    sys_open(&[&s])
}

/// file:// 前缀、URL 编码、斜杠方向 → 本机路径
fn local_path(p: &str) -> String {
    #[cfg(windows)]
    {
        let raw = p.strip_prefix("file:///").or_else(|| p.strip_prefix("file://")).unwrap_or(p);
        percent_decode(raw).replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        let had_scheme = p.starts_with("file://");
        let raw = p.strip_prefix("file://localhost").or_else(|| p.strip_prefix("file://")).unwrap_or(p);
        let mut s = if had_scheme || raw.contains('%') && !std::path::Path::new(raw).exists() { percent_decode(raw) } else { raw.to_string() };
        if let Some(rest) = s.strip_prefix("~/") {
            if let Ok(home) = std::env::var("HOME") {
                s = format!("{home}/{rest}");
            }
        }
        s
    }
}

/// 用系统默认方式打开（网址 / 文件 / 文件夹）
fn sys_open(args: &[&str]) -> Result<(), String> {
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("/usr/bin/open");
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    crate::proc::hide(&mut cmd).args(args).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 在资源管理器 / 访达里定位（文件夹则直接打开）
fn reveal(p: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let arg = if std::path::Path::new(p).is_dir() { format!("\"{p}\"") } else { format!("/select,\"{p}\"") };
        crate::proc::hide(&mut std::process::Command::new("explorer")).raw_arg(arg).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        if std::path::Path::new(p).is_dir() { sys_open(&[p]) } else { sys_open(&["-R", p]) }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let path = std::path::Path::new(p);
        let dir = if path.is_dir() { path } else { path.parent().unwrap_or(path) };
        sys_open(&[&dir.to_string_lossy()])
    }
}

#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    #[cfg(windows)]
    let p = path.replace('/', "\\");
    #[cfg(not(windows))]
    let p = local_path(path.trim());
    reveal(&p)
}
