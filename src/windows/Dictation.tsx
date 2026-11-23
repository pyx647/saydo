import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, Mic } from "lucide-react";
import { invoke, IS_TAURI, listenSync } from "../lib/transport";

/** 语音输入的小提示条：独立窗口，和「说即办」的面板互不相干——说即办在干活时也能同时听写 */
type DictState = { phase: "idle" | "listening" | "caption" | "transcribing" | "fixing" | "error"; text?: string; message?: string };

const demo = new URLSearchParams(window.location.search).get("demo");

export default function Dictation() {
  const [s, setS] = useState<DictState>(
    !IS_TAURI && demo ? { phase: demo as DictState["phase"], text: "那个模式菌株的基因组测序结果出来了", message: "校正没成功，已直接用识别原文" } : { phase: "idle" },
  );
  useEffect(() => {
    const un = listenSync<DictState>("dict-state", (e) => setS(e.payload));
    // 窗口是第一次听写时才建的：页面加载完之前推送的状态会丢，所以加载后主动问一次当前状态
    if (IS_TAURI) void invoke<DictState | null>("dict_state").then((v) => v && setS(v)).catch(() => {});
    return un;
  }, []);
  if (s.phase === "idle") return null;

  const listening = s.phase === "listening" || s.phase === "caption";
  const err = s.phase === "error";
  const label =
    s.phase === "listening" ? "正在听…（松开键就输入）"
    : s.phase === "caption" ? s.text || "正在听…"
    : s.phase === "transcribing" ? "正在识别…"
    : s.phase === "fixing" ? "正在校正…"
    : s.message || "出错了";

  return (
    <div style={{ height: "100vh", display: "flex", alignItems: "flex-end", justifyContent: "center", padding: 14, boxSizing: "border-box" }}>
      <div
        style={{
          display: "flex", alignItems: "center", gap: 10, maxWidth: "100%", padding: "10px 16px", borderRadius: 18,
          background: "rgba(22,21,31,0.94)", border: `1px solid ${err ? "rgba(248,113,113,0.55)" : "rgba(169,139,255,0.35)"}`,
          // 阴影必须完全落在窗口内（外圈 padding 14 ≥ 偏移 2 + 模糊 10），否则被窗口边缘截成方的
          boxShadow: "0 2px 10px rgba(0,0,0,0.30)", color: err ? "#fca5a5" : "#ecebf5", fontSize: 14, lineHeight: 1.4,
        }}
      >
        {err ? <AlertTriangle size={16} style={{ flex: "none" }} />
          : listening ? <Mic size={16} className="dict-pulse" style={{ flex: "none", color: "#a98bff" }} />
          : <Loader2 size={16} className="spin" style={{ flex: "none", color: "#a98bff" }} />}
        <span style={{ overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", wordBreak: "break-all" }}>{label}</span>
      </div>
    </div>
  );
}
