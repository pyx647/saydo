import { useCallback, useEffect, useRef, useState } from "react";
import { listenSync } from "../lib/transport";
import {
  AudioLines, Bot, Brain, CheckCircle2, CircleAlert, Download, History, Info, Keyboard, Loader2, MessageSquare, MousePointerClick, ListTodo, Mic, Play, Plus, ShieldCheck, SlidersHorizontal, Trash2, XCircle,
} from "lucide-react";
import Md from "../lib/Md";
import { api, BACKEND_NAMES, type ApiCfg, type CliCfg, type CliInfo, type Config, type Convo, type HistoryEntry, type Todo } from "../lib/api";

type Tab = "general" | "backend" | "voice" | "dictate" | "memory" | "todo" | "safety" | "convo" | "history" | "about";
const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: "general", label: "常规", icon: <SlidersHorizontal size={16} /> },
  { id: "backend", label: "后端", icon: <Bot size={16} /> },
  { id: "voice", label: "语音", icon: <AudioLines size={16} /> },
  { id: "dictate", label: "语音输入", icon: <Mic size={16} /> },
  { id: "memory", label: "记忆", icon: <Brain size={16} /> },
  { id: "todo", label: "待办", icon: <ListTodo size={16} /> },
  { id: "safety", label: "权限与安全", icon: <ShieldCheck size={16} /> },
  { id: "convo", label: "对话", icon: <MessageSquare size={16} /> },
  { id: "history", label: "历史", icon: <History size={16} /> },
  { id: "about", label: "使用说明", icon: <Info size={16} /> },
];

// ───────────────────────── 配置：自动保存 ─────────────────────────

function useConfig() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const loaded = useRef(false);
  const timer = useRef<number>(0);
  useEffect(() => {
    api.getConfig().then((c) => { setCfg(c); loaded.current = true; });
  }, []);
  useEffect(() => {
    if (!cfg || !loaded.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => api.saveConfig(cfg), 400);
  }, [cfg]);
  const patch = useCallback((p: Partial<Config>) => setCfg((c) => (c ? { ...c, ...p } : c)), []);
  return { cfg, patch };
}

// ───────────────────────── 小组件 ─────────────────────────

function Card({ title, desc, children }: { title?: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="s-card" style={{ padding: 18, marginBottom: 14 }}>
      {title && <div style={{ fontWeight: 650, fontSize: 14.5 }}>{title}</div>}
      {desc && <div style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 3, lineHeight: 1.55 }}>{desc}</div>}
      <div style={{ marginTop: title || desc ? 14 : 0, display: "flex", flexDirection: "column", gap: 14 }}>{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13.5 }}>{label}</div>
        {hint && <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 2, lineHeight: 1.5 }}>{hint}</div>}
      </div>
      <div style={{ flex: "none" }}>{children}</div>
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return <button className="toggle" role="switch" aria-checked={on} onClick={() => onChange(!on)} />;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <span style={{ fontSize: 12, color: "var(--muted)" }}>{label}</span>
      {children}
    </label>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div style={{ display: "inline-flex", padding: 3, gap: 2, borderRadius: 11, background: "var(--surface-2)", border: "1px solid var(--line)" }}>
      {options.map((o) => (
        <button
          key={o.v}
          onClick={() => onChange(o.v)}
          style={{
            height: 28, padding: "0 12px", borderRadius: 8, border: "none", fontSize: 12.5,
            background: value === o.v ? "var(--accent)" : "transparent", color: value === o.v ? "#fff" : "var(--text)", fontWeight: value === o.v ? 600 : 400,
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────── 常规 ─────────────────────────

/** 当前是不是 macOS（修饰键名称、路径写法不一样） */
const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
const MAC_KEYS: Record<string, string> = { Ctrl: "⌃ Control", Alt: "⌥ Option", Shift: "⇧ Shift", Cmd: "⌘ Command", Win: "⌘ Command" };

const KEY_NAMES: Record<string, string> = {
  LCtrl: "左 Ctrl", RCtrl: "右 Ctrl", LAlt: "左 Alt", RAlt: "右 Alt", LShift: "左 Shift", RShift: "右 Shift", LWin: "左 Win", RWin: "右 Win",
  Hangul: "한/영 键（韩文键盘的右 Alt）", Hanja: "한자 键（韩文键盘的右 Ctrl）", CapsLock: "Caps Lock", ScrollLock: "Scroll Lock",
};

function hotkeyParts(spec: string): string[] {
  if (KEY_NAMES[spec]) return [KEY_NAMES[spec]];
  if (/^VK\d+$/.test(spec)) return [`按键 ${spec}`];
  if (spec === "Mouse:XButton1") return ["鼠标侧键 1（后退键）"];
  if (spec === "Mouse:XButton2") return ["鼠标侧键 2（前进键）"];
  const parts = spec.split("+");
  return IS_MAC ? parts.map((p) => MAC_KEYS[p] ?? p) : parts;
}

/** 两个快捷键（说即办 / 语音输入）的设置：每个都能录键盘组合键或鼠标侧键；设成和另一个一样时自动对调，不会冲突 */
function useHotkeys(cfg: Config, patch: (p: Partial<Config>) => void) {
  const [note, setNote] = useState("");
  const setAgent = (spec: string) => {
    if (!spec) return;
    if (spec === cfg.inputHotkey) {
      patch({ hotkey: spec, inputHotkey: cfg.hotkey });
      setNote(`「${hotkeyParts(spec).join(" + ")}」原来是语音输入在用，已自动把两个键对调：语音输入改用「${hotkeyParts(cfg.hotkey).join(" + ")}」。`);
    } else { patch({ hotkey: spec }); setNote(""); }
  };
  const setInput = (spec: string) => {
    if (spec && spec === cfg.hotkey) {
      patch({ inputHotkey: spec, hotkey: cfg.inputHotkey || cfg.hotkey });
      setNote(cfg.inputHotkey
        ? `「${hotkeyParts(spec).join(" + ")}」原来是说即办在用，已自动把两个键对调：说即办改用「${hotkeyParts(cfg.inputHotkey).join(" + ")}」。`
        : "这个键正被说即办使用，请先给说即办换一个键，或选别的键。");
      if (!cfg.inputHotkey) patch({ inputHotkey: "" });
    } else { patch({ inputHotkey: spec }); setNote(""); }
  };
  return { setAgent, setInput, note };
}

function HotkeyRow({ title, hint, value, onSet, allowOff }: { title: string; hint: string; value: string; onSet: (spec: string) => void; allowOff?: boolean }) {
  const [rec, setRec] = useState(false);
  const [err, setErr] = useState("");
  const record = async () => {
    setRec(true); setErr("");
    try { onSet(await api.recordHotkey()); } catch (e) { setErr(String(e)); }
    setRec(false);
  };
  return (
    <div style={{ padding: "10px 0", borderTop: "1px solid var(--line)" }}>
      <div style={{ fontWeight: 600, fontSize: 13.5 }}>{title}</div>
      <div style={{ fontSize: 12, color: "var(--muted)", margin: "2px 0 8px" }}>{hint}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {rec ? (
          <span className="keycap" style={{ borderColor: "var(--accent)", color: "var(--accent)" }}><Loader2 size={14} className="spin" style={{ marginRight: 6 }} />请按下新的键（单个键、组合键或鼠标侧键都行）…</span>
        ) : value ? (
          hotkeyParts(value).map((k, i) => (
            <span key={i} style={{ display: "contents" }}>
              {i > 0 && <span style={{ color: "var(--muted)" }}>+</span>}
              <span className="keycap">{k}</span>
            </span>
          ))
        ) : (
          <span style={{ color: "var(--muted)", fontSize: 13 }}>未启用</span>
        )}
        <button className="s-btn" onClick={record} disabled={rec} style={{ marginLeft: "auto" }}><Keyboard size={14} /> 重新录制（键盘键 / 鼠标侧键）</button>
        <button className="s-btn" onClick={() => onSet("Mouse:XButton1")}><MousePointerClick size={14} /> 侧键 1</button>
        <button className="s-btn" onClick={() => onSet("Mouse:XButton2")}><MousePointerClick size={14} /> 侧键 2</button>
        {!IS_MAC && <button className="s-btn" onClick={() => onSet("RAlt")}><Keyboard size={14} /> 右 Alt</button>}
        {allowOff && <button className="s-btn" onClick={() => onSet("")}>关闭</button>}
      </div>
      {err && <div style={{ color: "var(--danger)", fontSize: 12.5, marginTop: 6 }}>{err}</div>}
    </div>
  );
}

function HotkeyCard({ cfg, patch, only }: { cfg: Config; patch: (p: Partial<Config>) => void; only?: "input" }) {
  const { setAgent, setInput, note } = useHotkeys(cfg, patch);
  return (
    <Card title={only ? "语音输入快捷键" : "快捷键"} desc={only ? "按住说话，松开后，识别出的文字会直接打到光标所在的输入框里（任何程序都行）。可以用单个键（右 Alt、F9 …）、组合键，也可以用鼠标侧键。" : "两个键都可以改成单个键（右 Alt、F9 …）、键盘组合键或鼠标侧键（后退 / 前进键）。侧键最顺手，不会和任何程序的快捷键冲突。轻点一下（不到 0.3 秒）= 弹出文字输入框。"}>
      {!only && (
        <HotkeyRow title="说即办（Agent）" hint="选中文件或文字 → 按住说要做什么 → 松开执行。" value={cfg.hotkey} onSet={setAgent} />
      )}
      <HotkeyRow title="语音输入（听写）" hint="按住说话 → 松开，文字直接打到光标处。" value={cfg.inputHotkey} onSet={setInput} allowOff />
      {note && <div style={{ color: "var(--accent)", fontSize: 12.5, marginTop: 6 }}>{note}</div>}
    </Card>
  );
}

function Dictate({ cfg, patch }: { cfg: Config; patch: (p: Partial<Config>) => void }) {
  const api2 = cfg.dictFixApi;
  return (
    <>
      <HotkeyCard cfg={cfg} patch={patch} only="input" />
      <Card title="识别后要不要校正" desc="语音识别本身已经比较准。「校正」是识别完再让一个便宜的小模型改一遍同音字、专有名词、标点和口头禅；代价是多等约 1～2 秒，并且你说的话会发到你填的模型接口。语音输入（听写）和说即办（工作模式）各有一个开关，共用下面的接口和模型。">
        <Seg
          value={cfg.dictFix ? "fix" : "raw"}
          options={[{ v: "raw", label: "不校正（最快，推荐）" }, { v: "fix", label: "小模型校正" }]}
          onChange={(v) => patch({ dictFix: v === "fix" })}
        />
        <div style={{ marginTop: 12 }}>
          <Row label="工作模式（说即办）的语音也校正" hint="按住说即办键说的话，识别后先校正再交给助手，少一些同音字 / 专有名词的误会；会多等约 1～2 秒。失败或超时就直接用识别原文。需要填好下面的 API Key。默认开。">
            <Toggle on={cfg.workFix} onChange={(v) => patch({ workFix: v })} />
          </Row>
        </div>
        {(cfg.dictFix || cfg.workFix) && (
          <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
            <Field label="API Key（留空 = 借用「后端 → OpenAI」或云端语音里已经填的）">
              <input className="s-input" type="password" autoComplete="off" value={api2.apiKey} onChange={(e) => patch({ dictFixApi: { ...api2, apiKey: e.target.value } })} placeholder="sk-…" />
            </Field>
            <Field label="模型（校正时自动关掉「推理」，越快越好；接口报「模型不存在」就改成你账号里有的小模型）">
              <input className="s-input" value={api2.model} onChange={(e) => patch({ dictFixApi: { ...api2, model: e.target.value } })} />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                {[
                  { m: "gpt-6-luna", note: "默认，最快最便宜" },
                  { m: "gpt-5.6-terra", note: "Terra，更稳" },
                  { m: "gpt-6.1-terra", note: "Terra 新版" },
                ].map(({ m, note }) => (
                  <button key={m} className="s-btn" onClick={() => patch({ dictFixApi: { ...api2, model: m } })}
                    style={api2.model === m ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}>
                    {m} · {note}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Base URL（OpenAI 兼容接口）">
              <input className="s-input" value={api2.baseUrl} onChange={(e) => patch({ dictFixApi: { ...api2, baseUrl: e.target.value } })} />
            </Field>
            <Field label={`基础等待时间：${(cfg.dictFixTimeoutMs / 1000).toFixed(1)} 秒（句子越长自动多等一点；超时或出错就直接用识别原文，不会卡住输入）`}>
              <input type="range" min={1000} max={8000} step={500} value={cfg.dictFixTimeoutMs} onChange={(e) => patch({ dictFixTimeoutMs: Number(e.target.value) })} />
            </Field>
            <Row label="跳过 HTTPS 证书验证（不安全）" hint="只在日志 / 提示里反复出现「证书不被信任 UnknownIssuer」、而你的网络又确实用代理重签证书时才打开。打开后，同一网络上的人有可能读到你的 API Key 和你说的话。只影响这一个校正请求。">
              <Toggle on={cfg.dictFixInsecure} onChange={(v) => patch({ dictFixInsecure: v })} />
            </Row>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>没有填 API Key 时，即使开了校正也会直接用识别原文。Key 只保存在本机的 SayDo 配置里。</div>
          </div>
        )}
      </Card>
    </>
  );
}

function General({ cfg, patch }: { cfg: Config; patch: (p: Partial<Config>) => void }) {
  const [auto, setAuto] = useState(false);
  useEffect(() => { api.autostartGet().then(setAuto).catch(() => {}); }, []);
  return (
    <>
      <HotkeyCard cfg={cfg} patch={patch} />
      <Card title="行为">
        <Row label="开机自动启动" hint={IS_MAC ? "常驻菜单栏，随时可用" : "常驻托盘，随时可用"}>
          <Toggle on={auto} onChange={async (v) => { try { await api.autostartSet(v); setAuto(v); } catch { /* ignore */ } }} />
        </Row>
        <Row label="轻点热键时打开输入框" hint="没法说话（开会、深夜）时，用打字代替语音">
          <Toggle on={cfg.tapOpensInput} onChange={(v) => patch({ tapOpensInput: v })} />
        </Row>
        <Row label="结果弹窗自动关闭" hint="鼠标停在弹窗上时暂停计时">
          <select className="s-input" style={{ width: 120 }} value={cfg.autoCloseSec} onChange={(e) => patch({ autoCloseSec: Number(e.target.value) })}>
            <option value={0}>不自动关闭</option>
            <option value={10}>10 秒</option>
            <option value={20}>20 秒</option>
            <option value={45}>45 秒</option>
          </select>
        </Row>
      </Card>
    </>
  );
}

// ───────────────────────── 后端 ─────────────────────────

function CliCard({ id, info, c, selected, onSelect, onChange }: {
  id: "claude" | "codex" | "agy"; info?: CliInfo; c: CliCfg; selected: boolean; onSelect: () => void; onChange: (c: CliCfg) => void;
}) {
  const [test, setTest] = useState<{ state: "idle" | "run" | "ok" | "err"; msg: string }>({ state: "idle", msg: "" });
  const run = async () => {
    setTest({ state: "run", msg: "" });
    try { setTest({ state: "ok", msg: await api.testBackend(id) }); } catch (e) { setTest({ state: "err", msg: String(e) }); }
  };
  const desc: Record<string, string> = {
    claude: "最完整：继承你配好的 Gmail / Drive / 日历等连接器、所有 MCP 和 Skills；发邮件这类对外动作可逐项弹窗审批。",
    codex: "继承 ~/.codex 里的 MCP 和 Skills；非交互模式下不能逐项审批，权限由\"权限与安全\"里的整机权限开关决定。",
    agy: "Google 的 Antigravity CLI，带 Google Cloud 系 MCP。当前不支持挂载 SayDo 的弹窗工具（选文件夹由 SayDo 在启动前先问）。",
  };
  return (
    <section className="s-card" style={{ padding: 16, marginBottom: 12, borderColor: selected ? "var(--accent)" : undefined, boxShadow: selected ? "0 0 0 3px var(--accent-soft)" : undefined }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <input type="radio" checked={selected} onChange={onSelect} style={{ accentColor: "var(--accent)" }} />
        <div style={{ fontWeight: 650, fontSize: 14.5 }}>{BACKEND_NAMES[id]}</div>
        {id === "claude" && <span className="chip" style={{ background: "var(--accent-soft)", color: "var(--accent)", border: "none", fontSize: 11 }}>推荐</span>}
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: info?.found ? "var(--ok)" : "var(--danger)" }}>
          {info ? (info.found ? <CheckCircle2 size={14} /> : <XCircle size={14} />) : <Loader2 size={14} className="spin" />}
          {info ? (info.found ? info.version || "已安装" : "未找到") : "检测中"}
        </span>
      </div>
      <div style={{ color: "var(--muted)", fontSize: 12.5, margin: "8px 0 12px 26px", lineHeight: 1.55 }}>{desc[id]}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginLeft: 26 }}>
        <Field label="模型（留空 = SayDo 默认）"><input className="s-input" value={c.model} onChange={(e) => onChange({ ...c, model: e.target.value })} placeholder={id === "claude" ? "默认 claude-sonnet-5-5" : id === "codex" ? "默认 gpt-6.1-sol" : "如 gemini-3.8-flash-high"} /></Field>
        {(id === "claude" || id === "codex") && (
          <Field label="思考强度（越低越快）">
            <select className="s-input" value={c.effort ?? ""} onChange={(e) => onChange({ ...c, effort: e.target.value })}>
              <option value="">默认（medium）</option>
              <option value="low">low · 最快</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="xhigh">xhigh · 最强最慢</option>
            </select>
          </Field>
        )}
        <Field label="额外命令行参数"><input className="s-input" value={c.extraArgs} onChange={(e) => onChange({ ...c, extraArgs: e.target.value })} placeholder="可选" /></Field>
        <div style={{ gridColumn: "1 / -1" }}>
          <Field label={`可执行文件路径（留空 = 自动查找${info?.found ? "：" + info.path : ""}）`}><input className="s-input" value={c.path} onChange={(e) => onChange({ ...c, path: e.target.value })} placeholder="C:\\...\\claude.exe" /></Field>
        </div>
      </div>
      <div style={{ marginLeft: 26, marginTop: 12, display: "flex", alignItems: "center", gap: 10 }}>
        <button className="s-btn" onClick={run} disabled={test.state === "run"}>{test.state === "run" ? <Loader2 size={14} className="spin" /> : <Play size={14} />} 测试连通</button>
        {test.state === "ok" && <span style={{ color: "var(--ok)", fontSize: 12.5 }}>✓ {test.msg}</span>}
        {test.state === "err" && <span style={{ color: "var(--danger)", fontSize: 12.5, userSelect: "text" }}>{test.msg}</span>}
      </div>
    </section>
  );
}

function ApiBlock({ c, onChange }: { c: ApiCfg; onChange: (c: ApiCfg) => void }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
      <Field label="Base URL"><input className="s-input" value={c.baseUrl} onChange={(e) => onChange({ ...c, baseUrl: e.target.value })} /></Field>
      <Field label="模型"><input className="s-input" value={c.model} onChange={(e) => onChange({ ...c, model: e.target.value })} /></Field>
      <div style={{ gridColumn: "1 / -1" }}>
        <Field label={`API Key（只保存在本机 ${IS_MAC ? "~/Library/Application Support/com.user.saydo/config.json" : "%APPDATA%\\com.user.saydo\\config.json"}）`}><input className="s-input" type="password" value={c.apiKey} onChange={(e) => onChange({ ...c, apiKey: e.target.value })} placeholder="sk-..." /></Field>
      </div>
    </div>
  );
}

function Backend({ cfg, patch }: { cfg: Config; patch: (p: Partial<Config>) => void }) {
  const [clis, setClis] = useState<CliInfo[] | null>(null);
  const [test, setTest] = useState<{ state: "idle" | "run" | "ok" | "err"; msg: string }>({ state: "idle", msg: "" });
  useEffect(() => { api.detectClis().then(setClis); }, []);
  const runTest = async () => {
    setTest({ state: "run", msg: "" });
    try { setTest({ state: "ok", msg: await api.testBackend("openai") }); } catch (e) { setTest({ state: "err", msg: String(e) }); }
  };
  return (
    <>
      <div style={{ color: "var(--muted)", fontSize: 13, lineHeight: 1.6, marginBottom: 14 }}>
        <b style={{ color: "var(--text)" }}>为什么主力是 Code CLI？</b> 它们在你电脑上已经配好了 Google 全家桶连接器、各种 MCP 服务器和几百个 Skills，SayDo 只是把"选中的东西 + 你说的话"交给它们，原样继承这一切。
      </div>
      {(["claude", "codex", "agy"] as const).map((id) => (
        <CliCard key={id} id={id} info={clis?.find((x) => x.id === id)} c={cfg[id]} selected={cfg.backend === id} onSelect={() => patch({ backend: id })} onChange={(c) => patch({ [id]: c } as Partial<Config>)} />
      ))}
      <section className="s-card" style={{ padding: 16, borderColor: cfg.backend === "openai" ? "var(--accent)" : undefined, boxShadow: cfg.backend === "openai" ? "0 0 0 3px var(--accent-soft)" : undefined }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <input type="radio" checked={cfg.backend === "openai"} onChange={() => patch({ backend: "openai" })} style={{ accentColor: "var(--accent)" }} />
          <div style={{ fontWeight: 650, fontSize: 14.5 }}>OpenAI API · 快速模式</div>
        </div>
        <div style={{ color: "var(--muted)", fontSize: 12.5, margin: "8px 0 12px 26px", lineHeight: 1.55 }}>
          直连 OpenAI 兼容接口，响应最快，但<b>没有 MCP、没有 Skills、不能操作文件</b>，只适合翻译 / 总结 / 解释 / 看屏幕。
        </div>
        <div style={{ marginLeft: 26 }}>
          <ApiBlock c={cfg.openai} onChange={(openai) => patch({ openai })} />
          <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 10 }}>
            <button className="s-btn" onClick={runTest} disabled={test.state === "run"}>{test.state === "run" ? <Loader2 size={14} className="spin" /> : <Play size={14} />} 测试连通</button>
            {test.state === "ok" && <span style={{ color: "var(--ok)", fontSize: 12.5 }}>✓ {test.msg}</span>}
            {test.state === "err" && <span style={{ color: "var(--danger)", fontSize: 12.5, userSelect: "text" }}>{test.msg}</span>}
          </div>
        </div>
      </section>
    </>
  );
}

// ───────────────────────── 语音 ─────────────────────────

function Voice({ cfg, patch }: { cfg: Config; patch: (p: Partial<Config>) => void }) {
  const [st, setSt] = useState<{ ready: boolean; dir: string } | null>(null);
  const [dl, setDl] = useState<{ file: string; done: number; total: number } | null>(null);
  const [err, setErr] = useState("");
  const refresh = () => api.sttStatus().then(setSt);
  useEffect(() => {
    refresh();
    const un = [
      listenSync<{ file: string; done: number; total: number }>("stt-download-progress", (e) => setDl(e.payload)),
      listenSync("stt-download-done", () => { setDl(null); refresh(); }),
    ];
    return () => un.forEach((f) => f());
  }, []);
  const download = async () => {
    setErr(""); setDl({ file: "", done: 0, total: 0 });
    try { await api.sttDownload(); } catch (e) { setErr(String(e)); setDl(null); }
  };
  const pct = dl && dl.total ? Math.round((dl.done / dl.total) * 100) : 0;
  return (
    <>
      <Card title="语音识别引擎">
        <Seg value={cfg.sttEngine} onChange={(v) => patch({ sttEngine: v })} options={[{ v: "local", label: "本地离线（SenseVoice）" }, { v: "cloud", label: "云端（OpenAI 兼容）" }]} />
        <Row label="识别语言" hint="自动 = 中 / 英 / 日 / 韩 / 粤语混说也能识别">
          <select className="s-input" style={{ width: 130 }} value={cfg.lang} onChange={(e) => patch({ lang: e.target.value })}>
            <option value="auto">自动</option><option value="zh">中文</option><option value="en">English</option><option value="ko">한국어</option><option value="ja">日本語</option><option value="yue">粤语</option>
          </select>
        </Row>
      </Card>
      {cfg.sttEngine === "local" ? (
        <Card title="本地模型" desc="SenseVoice-Small（int8，约 230 MB）。完全离线、不花钱、不上传你的声音。首次使用需要下载一次。">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {st?.ready ? (
              <span style={{ color: "var(--ok)", display: "inline-flex", alignItems: "center", gap: 6 }}><CheckCircle2 size={16} /> 模型已就绪</span>
            ) : (
              <span style={{ color: "var(--danger)", display: "inline-flex", alignItems: "center", gap: 6 }}><CircleAlert size={16} /> 还没有模型</span>
            )}
            {!st?.ready && <button className="s-btn s-btn-primary" onClick={download} disabled={!!dl}>{dl ? <Loader2 size={14} className="spin" /> : <Download size={14} />} 下载模型</button>}
          </div>
          {dl && (
            <div>
              <div style={{ height: 6, borderRadius: 6, background: "var(--surface-2)", overflow: "hidden" }}><div style={{ width: `${pct}%`, height: "100%", background: "var(--accent)", transition: "width .2s" }} /></div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }}>{dl.file} {pct}%</div>
            </div>
          )}
          {err && <div style={{ color: "var(--danger)", fontSize: 12.5 }}>{err}</div>}
          {st && <div style={{ fontSize: 11.5, color: "var(--muted)", userSelect: "text" }}>模型目录：{st.dir}</div>}
        </Card>
      ) : (
        <Card title="云端转写" desc="调用 POST {Base URL}/audio/transcriptions，OpenAI / Groq / SiliconFlow / 本地 faster-whisper-server 都可以。">
          <ApiBlock c={cfg.cloudStt} onChange={(cloudStt) => patch({ cloudStt })} />
        </Card>
      )}
    </>
  );
}

// ───────────────────────── 权限与安全 ─────────────────────────

function Safety({ cfg, patch }: { cfg: Config; patch: (p: Partial<Config>) => void }) {
  const levels: { v: Config["approval"]; title: string; desc: string }[] = [
    { v: "careful", title: "谨慎", desc: "除了读取文件和搜索，其它动作（改文件、跑命令、调用 Gmail/Drive 等）都弹窗问你。" },
    { v: "balanced", title: "平衡（推荐）", desc: "读取、改文件、普通命令自动放行；删除/递归删除、git push、联网下载执行、发邮件、写入 Drive 这类有副作用或对外的动作弹窗问你。" },
    { v: "auto", title: "全自动", desc: "什么都不问，Agent 想做什么就做什么。只在你完全信任指令来源时用。" },
  ];
  return (
    <>
      <Card title="动作审批" desc="仅对 Claude Code 后端逐项生效（它支持把每次授权请求转给 SayDo 弹窗）。Codex / agy 是非交互模式，只能用下面的整机权限开关。">
        {levels.map((l) => (
          <label key={l.v} style={{ display: "flex", gap: 12, padding: "10px 12px", borderRadius: 12, cursor: "pointer", border: `1px solid ${cfg.approval === l.v ? "var(--accent)" : "var(--line)"}`, background: cfg.approval === l.v ? "var(--accent-soft)" : "transparent" }}>
            <input type="radio" checked={cfg.approval === l.v} onChange={() => patch({ approval: l.v })} style={{ accentColor: "var(--accent)", marginTop: 3 }} />
            <div><div style={{ fontWeight: 600 }}>{l.title}</div><div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2, lineHeight: 1.55 }}>{l.desc}</div></div>
          </label>
        ))}
      </Card>
      <Card title="CLI 权限范围">
        <Row label="允许 Codex 操作整台电脑" hint="关闭后 Codex 只能写 SayDo 的工作目录，无法把文件移到别的文件夹。">
          <Toggle on={cfg.fullAccess} onChange={(v) => patch({ fullAccess: v })} />
        </Row>
        <Row label="常驻预热（强烈建议）" hint="选中的后端（Claude Code 或 Codex）会在 SayDo 启动时就常驻起来：Claude Code 冷启动 7~10 秒 → 之后约 3 秒；Codex 约 12 秒 → 之后约 2.5~4.5 秒。只常驻当前选中的那一个，切换后端会自动换。代价是常驻进程约 600 MB 内存（它要连你的全部 MCP 和 Skills），并且每 10 个任务自动换新对话以免上下文累积。">
          <Toggle on={cfg.warmClaude} onChange={(v) => patch({ warmClaude: v })} />
        </Row>
        <Row label="保留我在 ~/.claude 里配置的 hooks" hint="默认关闭：这类 hooks（会话启动/结束脚本）会让每次调用多花 10 秒以上。MCP 和 Skills 不受影响。">
          <Toggle on={cfg.keepHooks} onChange={(v) => patch({ keepHooks: v })} />
        </Row>
      </Card>
      <Card title="常驻偏好" desc="会追加到每次发给 Agent 的提示词末尾。例如：翻译默认译成中文；转 PDF 的文件放进 Documents\\PDF；回答尽量简短。">
        <textarea className="s-input" rows={4} value={cfg.extraPrompt} onChange={(e) => patch({ extraPrompt: e.target.value })} placeholder="可选" />
      </Card>
    </>
  );
}

// ───────────────────────── 记忆 ─────────────────────────

function Memory({ cfg, patch }: { cfg: Config; patch: (p: Partial<Config>) => void }) {
  const [draft, setDraft] = useState("");
  // 语音"记住……"在后端写入后会广播 memories-changed：只刷新「记住的事」列表。
  // 绝不碰「关于我」，也不监听 config-changed——保存本身会触发 config-changed，
  // 之前正是"保存 → 重新读取 → 覆盖输入框 → 再保存"这个回路会把正在输入的内容冲掉。
  useEffect(() => listenSync("memories-changed", () => api.getConfig().then((c) => patch({ memories: c.memories }))), [patch]);
  const [dir, setDir] = useState("");
  useEffect(() => { api.appInfo().then((i) => setDir(i.configDir)).catch(() => {}); }, []);
  const add = () => {
    const t = draft.trim();
    if (!t || cfg.memories.includes(t)) return;
    patch({ memories: [...cfg.memories, t] });
    setDraft("");
  };
  return (
    <>
      <Card title="关于我" desc="告诉 SayDo 你是谁、在哪、做什么，写一次就行，之后每条指令它都知道，不用再解释。">
        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
          每次修改前都会自动备份旧内容（保留最近 30 份）。
          {dir && <> <button className="s-btn" onClick={() => api.openPath(dir + (IS_MAC ? "/backups" : "\\backups")).catch(() => {})}>打开备份文件夹</button></>}
        </div>
        <textarea
          className="s-input" rows={6} value={cfg.profile} onChange={(e) => patch({ profile: e.target.value })}
          placeholder={"例如：我叫小明，在某大学做生物信息研究。常用语言：中文、英文。\n文件主要放在 D:\\Work。回答尽量简短，翻译默认译成中文。"}
        />
      </Card>
      <Card title="记住的事" desc="按住热键说「记住：……」就能随口添加，说「忘掉……」删除；也可以在这里手动管理。">
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input
            className="s-input" style={{ flex: 1 }} value={draft} placeholder="例如：我下周三在首尔出差"
            onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()}
          />
          <button className="btn" onClick={add}>添加</button>
        </div>
        {cfg.memories.length === 0 && <div style={{ color: "var(--muted)", fontSize: 13 }}>还没有记住任何事。</div>}
        {cfg.memories.map((m, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", borderTop: i ? "1px solid var(--line)" : "none" }}>
            <span style={{ flex: 1, fontSize: 13.5, lineHeight: 1.5 }}>{m}</span>
            <button className="btn" title="忘掉这条" aria-label="忘掉这条" onClick={() => patch({ memories: cfg.memories.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
          </div>
        ))}
      </Card>
    </>
  );
}

// ───────────────────────── 历史 ─────────────────────────

function fmtTime(ts: number) {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ───────────────────────── 对话：切换 / 结束 / 重新打开 ─────────────────────────

function fmtDue(ts: number | null): string {
  if (!ts) return "没有具体时间";
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 周${"日一二三四五六"[d.getDay()]} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** <input type="datetime-local"> 的值 → 后端要的本地时间 "YYYY-MM-DD HH:MM" */
const localToDue = (v: string) => v.replace("T", " ");

function TodoTab() {
  const [items, setItems] = useState<Todo[] | null>(null);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(() => { api.todoList().then(setItems).catch(() => setItems([])); }, []);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    const off = listenSync("todos-changed", load);
    return () => { window.removeEventListener("focus", load); off(); };
  }, [load]);
  if (!items) return null;
  const add = async () => {
    const t = title.trim();
    if (!t) return;
    setMsg("");
    try { await api.todoAdd(t, due ? localToDue(due) : "", ""); setTitle(""); setDue(""); } catch (e) { setMsg(String(e)); }
    load();
  };
  const now = Date.now() / 1000;
  const open = items.filter((t) => !t.done);
  const done = items.filter((t) => t.done);
  const row = (t: Todo) => (
    <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderTop: "1px solid var(--line)" }}>
      <input type="checkbox" checked={t.done} aria-label="完成" onChange={() => api.todoDone(t.id, !t.done).then(load)} />
      <div style={{ flex: 1, minWidth: 0, opacity: t.done ? 0.55 : 1 }}>
        <div style={{ fontSize: 13.5, textDecoration: t.done ? "line-through" : "none" }}>{t.title}</div>
        <div style={{ fontSize: 12, color: !t.done && t.due && t.due < now ? "var(--danger)" : "var(--muted)", marginTop: 2 }}>
          {fmtDue(t.due)}{t.notes ? ` · ${t.notes}` : ""}{!t.done && t.due && t.due < now ? " · 已过期" : ""}
        </div>
      </div>
      <button className="btn" aria-label="删除" onClick={() => api.todoDelete(t.id).then(load)}><Trash2 size={14} /></button>
    </div>
  );
  return (
    <>
      <Card title="待办与提醒" desc="按住热键说「下午三点开组会」「明天早上提醒我交报告」就会自动记在这里：时间一到，电脑上弹窗提醒你（SayDo 要在运行；错过的 24 小时内会补弹）。同时 Agent 会在你的谷歌日历里建一条同样的日程，手机上也会提醒。">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input className="s-input" style={{ flex: 1, minWidth: 160 }} value={title} placeholder="例如：组会" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <input className="s-input" style={{ width: 210 }} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="提醒时间" />
          <button className="btn" onClick={add}><Plus size={14} /> 添加</button>
        </div>
        <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 8 }}>在这里手动添加的只记在本机，不会同步到谷歌日历；用语音说的才会两边都建。</div>
        {msg && <div style={{ color: "var(--danger)", fontSize: 12.5, marginTop: 8 }}>{msg}</div>}
      </Card>
      <Card title={`未完成（${open.length}）`}>
        {open.length === 0 && <div style={{ color: "var(--muted)", fontSize: 13 }}>没有待办。</div>}
        {open.map(row)}
      </Card>
      {done.length > 0 && <Card title={`已完成（${done.length}）`}>{done.map(row)}</Card>}
    </>
  );
}

function ConvoTab() {
  const [items, setItems] = useState<Convo[] | null>(null);
  const [cur, setCur] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const load = useCallback(() => {
    api.convoList().then((d) => { setItems(d?.items ?? []); setCur(d?.current ?? 0); }).catch(() => setItems([]));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  if (!items) return null;
  const act = async (f: () => Promise<void>) => {
    setMsg("");
    try { await f(); } catch (e) { setMsg(String(e)); }
    load();
  };
  const live = items.filter((c) => !c.closed);
  const ended = items.filter((c) => c.closed);
  const row = (c: Convo) => (
    <div key={c.id} className="s-card" style={{ padding: "12px 14px", marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", cursor: "pointer" }} onClick={() => setOpen(open === c.id ? null : c.id)}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {c.title}{c.id === cur && <span style={{ marginLeft: 8, fontSize: 11.5, color: "var(--ok)", fontWeight: 500 }}>正在聊</span>}
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>{c.app || "任务"} · {c.turns} 轮 · {fmtTime(c.ts)}</div>
        </div>
        <button className="s-btn" onClick={(e) => { e.stopPropagation(); act(() => api.convoResume(c.id)); }}><Play size={14} /> {c.closed ? "继续对话" : "切到这段"}</button>
        {!c.closed && <button className="s-btn" onClick={(e) => { e.stopPropagation(); act(() => api.convoClose(c.id)); }}>结束</button>}
        <button className="s-btn" title="删除这段对话" onClick={(e) => { e.stopPropagation(); act(() => api.convoDelete(c.id)); }}><Trash2 size={14} /></button>
      </div>
      {open === c.id && (
        <div style={{ marginTop: 10, fontSize: 13, lineHeight: 1.6, userSelect: "text" }}>
          <div style={{ color: "var(--muted)", marginBottom: 6 }}>最近一轮你说：{c.said}</div>
          <div className="md"><Md>{c.text}</Md></div>
        </div>
      )}
    </div>
  );
  return (
    <>
      <div style={{ color: "var(--muted)", fontSize: 13, marginBottom: 12, lineHeight: 1.7 }}>
        每次按热键开一个新任务 = 一段新对话。结果卡还开着时再按热键，就是接着当前这段聊。结果卡底部可以随时切到下面这些还开着的对话，
        也可以点“结束对话”把它彻底收掉；收掉的对话会出现在下面“已结束”里，点“继续对话”就能请回来。
      </div>
      {msg && <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 10 }}>{msg}</div>}
      <div style={{ fontWeight: 600, margin: "4px 0 8px" }}>进行中（{live.length}）</div>
      {live.length === 0 && <div className="s-card" style={{ padding: 22, textAlign: "center", color: "var(--muted)", marginBottom: 8 }}>还没有对话。按住热键说一句试试。</div>}
      {live.map(row)}
      <div style={{ fontWeight: 600, margin: "16px 0 8px" }}>已结束（{ended.length}）</div>
      {ended.length === 0 && <div className="s-card" style={{ padding: 22, textAlign: "center", color: "var(--muted)" }}>没有已结束的对话。</div>}
      {ended.map(row)}
    </>
  );
}

function HistoryTab() {
  const [items, setItems] = useState<HistoryEntry[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { api.historyList().then(setItems); }, []);
  if (!items) return null;
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
        <div style={{ color: "var(--muted)", fontSize: 13 }}>最近 {items.length} 次（最多保留 100 条，仅存本机）</div>
        <button className="s-btn" style={{ marginLeft: "auto" }} onClick={async () => { await api.historyClear(); setItems([]); }}><Trash2 size={14} /> 清空</button>
      </div>
      {items.length === 0 && <div className="s-card" style={{ padding: 30, textAlign: "center", color: "var(--muted)" }}>还没有记录。选中点什么，按住热键说一句试试。</div>}
      {items.map((h, i) => (
        <div key={h.ts + "-" + i} className="s-card" style={{ padding: "12px 14px", marginBottom: 8, cursor: "pointer" }} onClick={() => setOpen(open === i ? null : i)}>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            {h.ok ? <CheckCircle2 size={15} style={{ color: "var(--ok)", flex: "none" }} /> : <XCircle size={15} style={{ color: "var(--danger)", flex: "none" }} />}
            <div style={{ flex: 1, minWidth: 0, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.instruction}</div>
            <span style={{ fontSize: 11.5, color: "var(--muted)", flex: "none" }}>{BACKEND_NAMES[h.backend] ?? h.backend} · {fmtTime(h.ts)}</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, marginLeft: 25 }}>{h.context}{h.files.length > 0 && ` · ${h.files.length} 个结果文件`}</div>
          {open === i && (
            <div style={{ marginTop: 10, marginLeft: 25, fontSize: 13, lineHeight: 1.6, userSelect: "text" }}>
              <div className="md"><Md>{h.result}</Md></div>
              {h.files.map((f) => (
                <div key={f} style={{ marginTop: 6 }}><button className="s-btn" onClick={(e) => { e.stopPropagation(); api.revealPath(f); }}>{f}</button></div>
              ))}
            </div>
          )}
        </div>
      ))}
    </>
  );
}

// ───────────────────────── 使用说明 ─────────────────────────

function About({ cfg }: { cfg: Config }) {
  const [info, setInfo] = useState<{ exe: string; configDir: string; version: string; paused: boolean } | null>(null);
  useEffect(() => { api.appInfo().then(setInfo); }, []);
  const examples: [string, string][] = [
    ["选中一个文件", "“把它转成 PDF” · “压缩一下” · “总结这个文件讲了什么” · “移到某个文件夹”（会弹出文件夹选择器）"],
    ["选中一段文字", "“翻译成中文” · “润色一下” · “解释这是什么意思” · “纠错”（结果可一键替换原文）"],
    ["什么都不选", "“帮我看一下当前页面怎么回事”（自动截屏，不管选中的内容）· “总结当前页面”"],
    ["连着你的 Google / MCP", "“把这段发给 Sam”（Gmail，发送前弹窗确认）· “把这个文件传到 Drive”· “明天下午有什么日程”"],
  ];
  return (
    <>
      <Card title="怎么用">
        <div style={{ fontSize: 13.5, lineHeight: 1.8 }}>
          <b>① 选中</b>文件 / 文字（或什么都不选）→ <b>② 按住</b> <span className="keycap" style={{ height: 24, minWidth: 0 }}>{hotkeyParts(cfg.hotkey).join(" + ")}</span> 不放，说出你要做什么 → <b>③ 松开</b>，弹窗里出结果。
        </div>
        {examples.map(([t, d]) => (
          <div key={t} style={{ display: "flex", gap: 14 }}>
            <div style={{ width: 120, flex: "none", fontWeight: 600, fontSize: 13 }}>{t}</div>
            <div style={{ color: "var(--muted)", fontSize: 13, lineHeight: 1.65 }}>{d}</div>
          </div>
        ))}
      </Card>
      <Card title="内置 MCP 服务器" desc="SayDo 会把自己注册成名为 saydo 的 MCP 服务器挂给 Claude Code / Codex，提供 pick_folder（弹出文件夹选择器）、confirm（弹窗确认）、ask_user、screenshot、get_context 和审批通道。你不需要手动配置。">
        {info && (
          <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.9, userSelect: "text" }}>
            版本：{info.version}<br />程序：{info.exe}<br />配置目录：{info.configDir}
          </div>
        )}
      </Card>
    </>
  );
}

// ───────────────────────── 主体 ─────────────────────────

export default function Settings() {
  const { cfg, patch } = useConfig();
  const [tab, setTab] = useState<Tab>("general");
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    api.appInfo().then((i) => setPaused(i.paused));
    return listenSync<boolean>("paused-changed", (e) => setPaused(e.payload));
  }, []);
  if (!cfg) return <div className="s-root" style={{ height: "100%" }} />;
  return (
    <div className="s-root" style={{ display: "flex", height: "100%" }}>
      <aside style={{ width: 200, padding: 14, borderRight: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 4, background: "var(--surface)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 8px 16px" }}>
          <div style={{ width: 32, height: 32, borderRadius: 10, display: "grid", placeItems: "center", background: "linear-gradient(135deg,#7c8cff,#4fd1c5)", color: "#fff", fontWeight: 800 }}>S</div>
          <div><div style={{ fontWeight: 750, fontSize: 15 }}>SayDo</div><div style={{ fontSize: 11, color: "var(--muted)" }}>说即办</div></div>
        </div>
        {TABS.map((t) => (
          <button key={t.id} className="navbtn" aria-current={tab === t.id} onClick={() => setTab(t.id)}>{t.icon}{t.label}</button>
        ))}
        <div style={{ marginTop: "auto", padding: 8 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>热键 {paused ? "已暂停" : "运行中"}</div>
          <Toggle on={!paused} onChange={(on) => api.setPaused(!on)} />
        </div>
      </aside>
      <main style={{ flex: 1, overflowY: "auto", padding: "22px 26px" }}>
        <h1 style={{ margin: "0 0 16px", fontSize: 20, fontWeight: 700 }}>{TABS.find((t) => t.id === tab)?.label}</h1>
        {tab === "general" && <General cfg={cfg} patch={patch} />}
        {tab === "backend" && <Backend cfg={cfg} patch={patch} />}
        {tab === "voice" && <Voice cfg={cfg} patch={patch} />}
        {tab === "dictate" && <Dictate cfg={cfg} patch={patch} />}
        {tab === "memory" && <Memory cfg={cfg} patch={patch} />}
        {tab === "todo" && <TodoTab />}
        {tab === "safety" && <Safety cfg={cfg} patch={patch} />}
        {tab === "convo" && <ConvoTab />}
        {tab === "history" && <HistoryTab />}
        {tab === "about" && <About cfg={cfg} />}
      </main>
    </div>
  );
}
