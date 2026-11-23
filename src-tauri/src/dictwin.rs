//! 语音输入自己的小提示条窗口（label = "dictate"）。
//!
//! 为什么要单独一个窗口：以前听写借用「说即办」的面板显示状态；说即办在干活时面板被占着，听写只能静默——
//! 没有任何"正在听"的提示，用户按一下就松开，等于用不了。现在听写有自己的窗口：不抢焦点、鼠标穿透、
//! 停在屏幕底部（说即办面板的上方），两个功能完全互不干扰，可以同时进行。
//!
//! 窗口第一次需要时才创建（也会在启动后台预热一次），之后只显示 / 隐藏。

use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// 窗口大小（逻辑像素）
const W: f64 = 460.0;
const H: f64 = 84.0;
/// 窗口底边离工作区底边（任务栏上沿）的距离（逻辑像素）：页面里还有 14 的内边距，提示条实际离任务栏约 14。
/// 说即办面板正显示在同一位置时，提示条自动抬到面板上方（见 place）
const LIFT: f64 = 0.0;

/// 最近一次推送的状态：页面是第一次听写时才加载的，加载完主动来取一次，不会错过开头
static LAST: Mutex<Option<Value>> = Mutex::new(None);

fn ensure(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(w) = app.get_webview_window("dictate") {
        return Some(w);
    }
    let built = WebviewWindowBuilder::new(app, "dictate", WebviewUrl::App("index.html?w=dictate".into()))
        .inner_size(W, H)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .visible(false)
        .build();
    match built {
        Ok(w) => {
            crate::ui::set_noactivate(&w, true);
            let _ = w.set_ignore_cursor_events(true); // 鼠标穿透：它只是个提示，绝不挡住下面的操作
            Some(w)
        }
        Err(e) => {
            crate::log::log(&format!("dictwin: create failed: {e}"));
            None
        }
    }
}

/// 启动后在后台先把窗口建好（用户设了语音输入键才建），第一次按键就不用等页面加载
pub fn warm(app: &AppHandle) {
    if crate::config::get().input_hotkey.trim().is_empty() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let _ = ensure(&app);
    });
}

#[cfg(not(target_os = "macos"))]
fn place(w: &WebviewWindow, cursor: (i32, i32)) {
    use tauri::{PhysicalPosition, PhysicalSize};
    let Some(m) = crate::ui::monitor_at(w, cursor) else { return };
    let scale = m.scale_factor();
    let wa = m.work_area();
    let (pw, ph) = ((W * scale).round() as i32, (H * scale).round() as i32);
    let x = wa.position.x + (wa.size.width as i32 - pw) / 2;
    let mut y = wa.position.y + wa.size.height as i32 - (LIFT * scale).round() as i32 - ph;
    // 说即办面板正显示且压到这个位置：抬到面板上方，不盖住它
    if let Some(p) = w.get_webview_window("panel") {
        if p.is_visible().unwrap_or(false) {
            if let (Ok(pp), Ok(ps)) = (p.outer_position(), p.outer_size()) {
                let overlap_x = pp.x < x + pw && pp.x + ps.width as i32 > x;
                if overlap_x && pp.y < y + ph && pp.y + ps.height as i32 > y {
                    y = pp.y - ph;
                }
            }
        }
    }
    let _ = w.set_size(PhysicalSize::new(pw.max(1) as u32, ph.max(1) as u32));
    let _ = w.set_position(PhysicalPosition::new(x, y));
}

/// macOS：窗口坐标是逻辑像素（点），全程用逻辑单位算（和 ui::dock 一样）
#[cfg(target_os = "macos")]
fn place(w: &WebviewWindow, cursor: (i32, i32)) {
    let Some(m) = crate::ui::monitor_at(w, cursor) else { return };
    let k = m.scale_factor();
    let wa = m.work_area();
    let (l, t) = (wa.position.x as f64 / k, wa.position.y as f64 / k);
    let (ww, wh) = (wa.size.width as f64 / k, wa.size.height as f64 / k);
    let x = l + (ww - W) / 2.0;
    let mut y = t + wh - LIFT - H;
    if let Some(p) = w.get_webview_window("panel") {
        if p.is_visible().unwrap_or(false) {
            if let (Ok(pp), Ok(ps)) = (p.outer_position(), p.outer_size()) {
                let (px, py, pw, ph) = (pp.x as f64 / k, pp.y as f64 / k, ps.width as f64 / k, ps.height as f64 / k);
                if px < x + W && px + pw > x && py < y + H && py + ph > y {
                    y = py - H;
                }
            }
        }
    }
    let _ = w.set_size(tauri::LogicalSize::new(W, H));
    let _ = w.set_position(tauri::LogicalPosition::new(x, y));
}

/// 显示提示条（停在光标所在屏幕的底部、说即办面板上方）
pub fn show(app: &AppHandle, cursor: (i32, i32)) {
    let Some(w) = ensure(app) else { return };
    place(&w, cursor);
    let _ = w.show();
    let _ = w.set_always_on_top(true);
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

pub fn hide(app: &AppHandle) {
    *LAST.lock().unwrap() = Some(json!({ "phase": "idle" }));
    if let Some(w) = app.get_webview_window("dictate") {
        let _ = w.emit("dict-state", json!({ "phase": "idle" }));
        let _ = w.hide();
    }
}

/// 更新提示条里的内容：{phase: listening|caption|transcribing|fixing|error|idle, text?, message?}
pub fn emit(app: &AppHandle, v: Value) {
    *LAST.lock().unwrap() = Some(v.clone());
    let _ = app.emit_to("dictate", "dict-state", v);
}

/// 页面加载完来取当前状态
#[tauri::command]
pub fn dict_state() -> Option<Value> {
    LAST.lock().unwrap().clone()
}
