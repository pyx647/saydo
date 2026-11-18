//! 待办 / 定时提醒：存 %APPDATA%/com.user.saydo/todos.json，后台线程到点在屏幕上弹提醒。
//! 说「下午三点开组会」之类的话时，Agent 调用 MCP 工具 add_todo 写进来（本机定时），
//! 并另外用它自己的日历连接器（Google Calendar）建一条日程，让手机同步提醒。

use chrono::{Datelike, Local, NaiveDateTime, TimeZone, Timelike};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    /// 提醒时间（Unix 秒）；None = 没有具体时间的待办
    pub due: Option<i64>,
    pub notes: String,
    pub done: bool,
    /// 提醒已经弹过
    pub notified: bool,
    pub created: i64,
}

static STORE: OnceLock<Mutex<Vec<Todo>>> = OnceLock::new();
fn store() -> &'static Mutex<Vec<Todo>> {
    STORE.get_or_init(|| Mutex::new(vec![]))
}
/// 同一时刻只弹一张提醒卡，多条同时到点就排队
static FIRE_LOCK: Mutex<()> = Mutex::new(());

pub fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

fn path(app: &AppHandle) -> std::path::PathBuf {
    crate::config::config_dir(app).join("todos.json")
}

pub fn load(app: &AppHandle) {
    if let Ok(s) = std::fs::read_to_string(path(app)) {
        if let Ok(v) = serde_json::from_str::<Vec<Todo>>(s.trim_start_matches('\u{feff}')) {
            *store().lock().unwrap() = v;
        }
    }
}

fn save(app: &AppHandle, v: &[Todo]) {
    let p = path(app);
    let tmp = p.with_extension("json.tmp");
    if let Ok(s) = serde_json::to_string_pretty(v) {
        // 先写临时文件再改名，写到一半断电也不会丢掉原来的待办
        if std::fs::write(&tmp, s).is_ok() {
            let _ = std::fs::rename(&tmp, &p);
        }
    }
    let _ = app.emit("todos-changed", ());
}

const WEEK: [&str; 7] = ["一", "二", "三", "四", "五", "六", "日"];

pub fn fmt_ts(ts: i64) -> String {
    match Local.timestamp_opt(ts, 0).single() {
        Some(d) => format!("{} 周{} {:02}:{:02}", d.format("%Y-%m-%d"), WEEK[d.weekday().num_days_from_monday() as usize], d.hour(), d.minute()),
        None => "?".into(),
    }
}

/// 给 Agent 看的"现在"：它自己不知道几点，「明天下午三点」必须靠这个换算
pub fn now_context() -> String {
    let n = Local::now();
    format!(
        "{} 周{} {:02}:{:02}（本机时区 UTC{}）",
        n.format("%Y-%m-%d"),
        WEEK[n.weekday().num_days_from_monday() as usize],
        n.hour(),
        n.minute(),
        n.format("%:z")
    )
}

/// 把本地时间文本（"2026-11-18 15:00" / "2026-11-18T15:00" / 可带秒）换成 Unix 秒
pub fn parse_local(s: &str) -> Result<i64, String> {
    let t = s.trim().replace('T', " ");
    let fmts = ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"];
    for f in fmts {
        if let Ok(n) = NaiveDateTime::parse_from_str(&t, f) {
            return Local
                .from_local_datetime(&n)
                .earliest()
                .map(|d| d.timestamp())
                .ok_or_else(|| format!("本地时间不存在（夏令时跳变）：{s}"));
        }
    }
    Err(format!("时间格式不对：{s}，请用本地时间 YYYY-MM-DD HH:MM"))
}

pub fn add(app: &AppHandle, title: &str, due: Option<i64>, notes: &str) -> Todo {
    let t = Todo {
        id: format!("t{}", chrono::Utc::now().timestamp_millis()),
        title: title.trim().to_string(),
        due,
        notes: notes.trim().to_string(),
        done: false,
        notified: false,
        created: now_ts(),
    };
    let mut g = store().lock().unwrap();
    g.push(t.clone());
    save(app, &g);
    t
}

pub fn list() -> Vec<Todo> {
    let mut v = store().lock().unwrap().clone();
    // 没做完的在前，按时间；做完的在后
    v.sort_by_key(|t| (t.done, t.due.unwrap_or(i64::MAX), t.created));
    v
}

pub fn set_done(app: &AppHandle, id: &str, done: bool) -> bool {
    let mut g = store().lock().unwrap();
    let Some(t) = g.iter_mut().find(|t| t.id == id) else { return false };
    t.done = done;
    save(app, &g);
    true
}

pub fn remove(app: &AppHandle, id: &str) -> bool {
    let mut g = store().lock().unwrap();
    let n = g.len();
    g.retain(|t| t.id != id);
    let changed = g.len() != n;
    if changed {
        save(app, &g);
    }
    changed
}

/// 按 id 或标题里的关键词找（Agent 常常只记得"那个组会"）
pub fn find(key: &str) -> Vec<Todo> {
    let k = key.trim().to_lowercase();
    store().lock().unwrap().iter().filter(|t| t.id == key.trim() || (!k.is_empty() && t.title.to_lowercase().contains(&k))).cloned().collect()
}

fn snooze(app: &AppHandle, id: &str, minutes: i64) {
    let mut g = store().lock().unwrap();
    if let Some(t) = g.iter_mut().find(|t| t.id == id) {
        t.due = Some(now_ts() + minutes * 60);
        t.notified = false;
        save(app, &g);
    }
}

#[cfg(windows)]
fn beep() {
    // user32 的 MessageBeep：windows crate 的这个版本没把它放在已启用的模块里，直接声明
    #[link(name = "user32")]
    extern "system" {
        fn MessageBeep(utype: u32) -> i32;
    }
    unsafe {
        MessageBeep(0x40); // MB_ICONASTERISK：系统「信息」提示音
    }
}
#[cfg(not(windows))]
fn beep() {}

fn fire(app: &AppHandle, t: Todo, late_min: i64) {
    let _one_at_a_time = FIRE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    beep();
    let when = t.due.map(fmt_ts).unwrap_or_default();
    let mut detail = when;
    if late_min >= 2 {
        detail.push_str(&format!("（已过 {late_min} 分钟，SayDo 当时没在运行）"));
    }
    if !t.notes.is_empty() {
        detail.push_str(&format!("\n{}", t.notes));
    }
    // 提醒弹出前面板是不是本来就开着（比如正有任务在跑）：本来开着就不要替人家收起来
    let was_visible = crate::ui::panel_visible(app);
    let r = crate::ui::ask(
        app,
        json!({
            "kind": "choice",
            "title": format!("⏰ {}", t.title),
            "detail": detail,
            "options": ["知道了", "完成", "10 分钟后再提醒", "1 小时后再提醒"],
        }),
    );
    match r.as_ref().ok().and_then(|v| v["value"].as_str()) {
        Some("完成") => {
            set_done(app, &t.id, true);
        }
        Some("10 分钟后再提醒") => snooze(app, &t.id, 10),
        Some("1 小时后再提醒") => snooze(app, &t.id, 60),
        _ => {}
    }
    if !was_visible && !crate::ui::ask_pending() {
        crate::ui::emit(app, json!({ "phase": "idle" }));
        crate::ui::hide_panel(app);
    }
}

/// 后台定时：每 10 秒看一眼有没有到点的。不耗额度（纯本地，不调用任何 Agent）。
pub fn start(app: &AppHandle) {
    load(app);
    let app = app.clone();
    std::thread::spawn(move || loop {
        let now = now_ts();
        let due: Vec<Todo> = {
            let mut g = store().lock().unwrap();
            let mut out = vec![];
            for t in g.iter_mut() {
                if t.done || t.notified {
                    continue;
                }
                if let Some(d) = t.due {
                    if d <= now {
                        t.notified = true;
                        // 错过超过 24 小时的不再弹（只标记成已提醒），免得开机弹出一堆陈年旧事
                        if now - d <= 24 * 3600 {
                            out.push(t.clone());
                        }
                    }
                }
            }
            if !out.is_empty() || g.iter().any(|t| t.notified && !t.done && t.due.map(|d| now - d > 24 * 3600).unwrap_or(false)) {
                save(&app, &g);
            }
            out
        };
        for t in due {
            let late = (now - t.due.unwrap_or(now)) / 60;
            let app2 = app.clone();
            std::thread::spawn(move || fire(&app2, t, late));
        }
        std::thread::sleep(std::time::Duration::from_secs(10));
    });
}

// ───────────────────────── 前端命令（设置 → 待办） ─────────────────────────

#[tauri::command]
pub fn todo_list() -> Vec<Todo> {
    list()
}

/// due 用本地时间 "YYYY-MM-DD HH:MM"，留空 = 没有具体时间
#[tauri::command]
pub fn todo_add(app: AppHandle, title: String, due: String, notes: String) -> Result<Todo, String> {
    if title.trim().is_empty() {
        return Err("标题不能为空".into());
    }
    let d = if due.trim().is_empty() { None } else { Some(parse_local(&due)?) };
    Ok(add(&app, &title, d, &notes))
}

#[tauri::command]
pub fn todo_done(app: AppHandle, id: String, done: bool) -> bool {
    set_done(&app, &id, done)
}

#[tauri::command]
pub fn todo_delete(app: AppHandle, id: String) -> bool {
    remove(&app, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_local_time() {
        assert!(parse_local("2026-11-18 15:00").is_ok());
        assert!(parse_local("2026-11-18T15:00:30").is_ok());
        assert!(parse_local("明天三点").is_err());
    }
    #[test]
    fn roundtrip_format() {
        let ts = parse_local("2026-11-18 15:00").unwrap();
        assert!(fmt_ts(ts).starts_with("2026-11-18 周三 15:00"));
    }
}
