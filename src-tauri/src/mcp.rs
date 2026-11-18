//! 内置 MCP 服务器（stdio）。由 Claude Code / Codex 以 `saydo.exe --mcp` 拉起。
//! 它自己不干活，只把 tools/call 通过本地桥转给正在运行的 SayDo 主进程（那边才有弹窗）。
//! 协议：newline-delimited JSON-RPC 2.0。

use serde_json::{json, Value};
use std::io::{BufRead, Write};

fn tool_defs() -> Value {
    json!([
      {
        "name": "pick_folder",
        "description": "在用户屏幕上弹出文件夹选择器，让用户挑一个文件夹，返回路径。需要用户决定把文件移动/复制/保存到哪里、而上下文里没有明确目标时调用，不要自己猜目录。",
        "inputSchema": { "type": "object", "properties": { "prompt": { "type": "string", "description": "弹窗标题，如 \"把 report.docx 移到哪里？\"" } } }
      },
      {
        "name": "confirm",
        "description": "弹窗让用户确认一个动作（允许/拒绝）。发送邮件、对外分享、覆盖文件、批量或不可逆操作之前调用。",
        "inputSchema": { "type": "object", "properties": { "title": { "type": "string" }, "detail": { "type": "string", "description": "要执行动作的具体内容（收件人、文件列表等）" } }, "required": ["title"] }
      },
      {
        "name": "ask_user",
        "description": "弹窗向用户提一个问题：给 options 就是单选，不给就是文本输入。",
        "inputSchema": { "type": "object", "properties": { "question": { "type": "string" }, "options": { "type": "array", "items": { "type": "string" } } }, "required": ["question"] }
      },
      {
        "name": "screenshot",
        "description": "截取用户当前正在看的窗口（失败则截整个屏幕），返回图片。需要看用户屏幕/页面上有什么时调用。",
        "inputSchema": { "type": "object", "properties": {} }
      },
      {
        "name": "get_context",
        "description": "获取用户按下热键那一刻的上下文：前台程序、窗口标题、选中的文字或文件路径。",
        "inputSchema": { "type": "object", "properties": {} }
      },
      {
        "name": "add_todo",
        "description": "把一条待办/提醒记到用户本机（SayDo 会在时间到时在电脑屏幕上弹窗提醒，不需要任何额度）。用户说了带时间的安排（\"下午三点开组会\"、\"明天早上提醒我交报告\"）或\"加个待办\"时调用。due 必须是**本机本地时间** YYYY-MM-DD HH:MM，由你根据提示词里的\"当前时间\"换算；没有具体时间就不填。调用成功后，如果你有谷歌日历（Google Calendar）工具，再用它建一条同样时间的日程。",
        "inputSchema": { "type": "object", "properties": {
          "title": { "type": "string", "description": "简短标题，如 \"组会\"" },
          "due": { "type": "string", "description": "本地时间 YYYY-MM-DD HH:MM；没有具体时间就省略" },
          "notes": { "type": "string", "description": "补充说明（地点、要带的东西等），可省略" }
        }, "required": ["title"] }
      },
      {
        "name": "list_todos",
        "description": "列出用户本机的待办（含 id、时间、是否完成）。用户问\"我有什么待办/今天有什么安排\"，或你需要先找到某条待办的 id 时调用。",
        "inputSchema": { "type": "object", "properties": { "include_done": { "type": "boolean", "description": "是否包含已完成的，默认 false" } } }
      },
      {
        "name": "complete_todo",
        "description": "把一条待办标记为完成（id 或标题关键词，匹配到多条时会返回列表让你选）。",
        "inputSchema": { "type": "object", "properties": { "id": { "type": "string", "description": "待办 id，或标题里的关键词" } }, "required": ["id"] }
      },
      {
        "name": "delete_todo",
        "description": "删除一条待办（id 或标题关键词）。用户说取消某个提醒/日程时调用；之后如果它也建在谷歌日历里，同样需要处理日历那一条。",
        "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
      },
      {
        "name": "remember",
        "description": "把关于用户的一条长期有效的事实记进 SayDo 的记忆（以后每次任务都会告诉你）。只记稳定的个人信息和偏好（身份、所在地、常用文件夹、写作/翻译习惯、长期项目）；一次性的指令、临时的事、不确定的事不要记。用户明确说\"记住…\"时也用它。",
        "inputSchema": { "type": "object", "properties": { "fact": { "type": "string", "description": "一句话，写成陈述句，如 \"用户的项目文件放在 D:\\Projects\"" } }, "required": ["fact"] }
      },
      {
        "name": "approve",
        "description": "Claude Code 的 --permission-prompt-tool：决定一个需要授权的工具调用是否放行。",
        "inputSchema": {
          "type": "object",
          "properties": { "tool_name": { "type": "string" }, "input": { "type": "object" }, "tool_use_id": { "type": "string" } },
          "required": ["tool_name", "input"]
        }
      }
    ])
}

fn call_bridge(tool: &str, args: &Value) -> Result<Value, String> {
    let info_path = crate::config::config_dir_static().join("server.json");
    let info: Value = serde_json::from_str(&std::fs::read_to_string(&info_path).map_err(|_| "SayDo 主程序没有在运行".to_string())?)
        .map_err(|e| e.to_string())?;
    let port = info["port"].as_u64().ok_or("server.json 无效")?;
    let token = info["token"].as_str().ok_or("server.json 无效")?;
    let resp = ureq::post(&format!("http://127.0.0.1:{port}/call"))
        .set("X-Token", token)
        .timeout(std::time::Duration::from_secs(900))
        .send_json(json!({ "tool": tool, "args": args }))
        .map_err(|e| format!("连接 SayDo 主程序失败：{e}"))?;
    let v: Value = resp.into_json().map_err(|e| e.to_string())?;
    if v["ok"].as_bool().unwrap_or(false) {
        Ok(v["content"].clone())
    } else {
        Err(v["error"].as_str().unwrap_or("未知错误").to_string())
    }
}

pub fn run_stdio() {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(line) else { continue };
        let id = req.get("id").cloned();
        let method = req["method"].as_str().unwrap_or("");
        let reply = match method {
            "initialize" => Some(json!({
                "protocolVersion": req["params"]["protocolVersion"].as_str().unwrap_or("2024-11-05"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "saydo", "version": env!("CARGO_PKG_VERSION") }
            })),
            "ping" => Some(json!({})),
            "tools/list" => Some(json!({ "tools": tool_defs() })),
            "tools/call" => {
                let name = req["params"]["name"].as_str().unwrap_or("");
                let args = &req["params"]["arguments"];
                Some(match call_bridge(name, args) {
                    Ok(content) => json!({ "content": content }),
                    Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
                })
            }
            _ => None, // notifications/* 等：不回复
        };
        if let (Some(id), Some(result)) = (id, reply) {
            let msg = json!({ "jsonrpc": "2.0", "id": id, "result": result });
            let _ = writeln!(out, "{msg}");
            let _ = out.flush();
        } else if method.starts_with("tools/") || method == "initialize" {
            if let Some(id) = req.get("id") {
                let msg = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "method not found" } });
                let _ = writeln!(out, "{msg}");
                let _ = out.flush();
            }
        }
    }
}
