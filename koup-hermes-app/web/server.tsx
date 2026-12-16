import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Box, Pic, Pop, Title } from "./parts.tsx";
import { Oops } from "./settings.tsx";
import { ask, attempt, Icon, Pick, toast, useLoad } from "./ui.tsx";

/** The pages about the server itself. Only the owner has them. */
type Limit = { cpu: number; ram: number };
type Row = { id: string; name: string; face: string; agent: boolean; cpu: number | null; ram: number | null };
type Now = { cpu: number; ram: { used: number; all: number }; disk: { used: number; all: number }; use: Record<string, Limit> };
const gb = (bytes: number) => `${(bytes / 2 ** 30).toFixed(bytes < 10 * 2 ** 30 ? 1 : 0)} GB`, small = (bytes: number) => bytes < 2 ** 30 ? `${Math.max(1, Math.round(bytes / 2 ** 20))} MB` : gb(bytes);
const CPU = [0.5, 1, 2, 3, 4, 6, 8], RAM = [0.5, 1, 2, 3, 4, 6, 8, 12, 16];
const picks = (all: number[], now: number, top: number, word: string) => [...new Set([...all.filter((one) => one <= top), now])].sort((a, b) => a - b).map((one) => [String(one), `${one} ${word}`] as const);

export function PowerPage() {
  const { data, error, reload } = useLoad(() => api<{ base: Limit; cores: number; memory: number; rows: Row[] }>("/power"), [], "power"), [now, setNow] = useState<Now | null>(null), [open, setOpen] = useState("");
  useEffect(() => {
    let over = false, timer: Timer;
    const look = () => { if (document.hidden) { timer = setTimeout(look, 5000); return; } api<Now>("/power/now").then((value) => { if (!over) setNow(value); }, () => {}).finally(() => { if (!over) timer = setTimeout(look, 5000); }); };
    look(); return () => { over = true; clearTimeout(timer); };
  }, []);
  const save = (path: string, body: object) => void attempt(() => api(path, "PUT", body)).then((worked) => { if (worked) toast("Saved. It counts at once."); return reload(); });
  const pair = (name: string, limit: Limit, change: (limit: Limit) => void) => data && <span className="two-p"><Pick label={`CPU for ${name}`} value={String(limit.cpu)} options={picks(CPU, limit.cpu, data.cores, "CPU")} onChange={(value) => change({ ...limit, cpu: Number(value) })} /><Pick label={`RAM for ${name}`} value={String(limit.ram)} options={picks(RAM, limit.ram, data.memory, "GB RAM")} onChange={(value) => change({ ...limit, ram: Number(value) })} /></span>;
  const bar = (name: string, part: number, text: string) => <div className={`gauge ${part >= 85 ? "high" : ""}`}><span><b>{name}</b><em>{text}</em></span><i><u style={{ width: `${Math.min(100, part)}%` }} /></i></div>;
  const one = data?.rows.find((row) => row.id === open);
  return <><Title text="How much of the server each agent may use when it runs commands or code.">Agent power</Title><Oops error={error} />
    {data && <div className="stack-m"><Box title="The server now" text="When CPU or RAM stays near the end, it is time for a bigger server.">{now ? <div className="meters">{bar("CPU", now.cpu, `${now.cpu}% of ${data.cores}`)}{bar("RAM", now.ram.used / now.ram.all * 100, `${gb(now.ram.used)} of ${gb(now.ram.all)}`)}{bar("Disk", now.disk.used / now.disk.all * 100, `${gb(now.disk.used)} of ${gb(now.disk.all)}`)}</div> : <p className="none">Looking…</p>}</Box>
      <Box title="The most each one may use" text="This is only a maximum. An agent that does nothing uses almost nothing."><div className="line"><span>Everyone</span>{pair("everyone", data.base, (limit) => save("/power", limit))}</div></Box>
      {([["People", false], ["Agents", true]] as const).map(([title, agent]) => data.rows.some((row) => row.agent === agent) && <Box key={title} title={title}>{data.rows.filter((row) => row.agent === agent).map((row) => { const own = row.cpu !== null || row.ram !== null, use = now?.use[row.id]; return <div className="item" key={row.id}><Pic name={row.name} face={agent ? row.face : undefined} /><span><b>{row.name}</b><br /><span className="small">{own ? `${row.cpu ?? data.base.cpu} CPU and ${row.ram ?? data.base.ram} GB RAM` : "Same as everyone"}{use && ` · uses ${small(use.ram)} now`}</span></span><button className="btn" onClick={() => setOpen(row.id)}>Change</button></div>; })}</Box>)}</div>}
    {one && data && <Pop title={one.name} close={() => setOpen("")}><p className="small">The most {one.name} may use. Everyone else keeps {data.base.cpu} CPU and {data.base.ram} GB RAM.</p><div className="own-p">{pair(one.name, { cpu: one.cpu ?? data.base.cpu, ram: one.ram ?? data.base.ram }, (limit) => save(`/power/${one.id}`, limit))}</div><div className="ask-b">{(one.cpu !== null || one.ram !== null) && <button className="btn" onClick={() => { save(`/power/${one.id}`, { cpu: null, ram: null }); setOpen(""); }}>Same as everyone</button>}<button className="btn p" onClick={() => setOpen("")}>Done</button></div></Pop>}</>;
}

type State = { connected: boolean; ends: number | null; renews: boolean; signIn: { code: string | null; url: string | null; state: "starting" | "waiting" | "done" | "failed"; error: string | null } | null };
type Limits = { plan: string | null; problem: string | null; windows: { seconds: number; used: number; resets: number | null }[] };
const date = (at: number) => new Date(at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export function ChatGptPage() {
  const { data, error, reload } = useLoad(() => api<State>("/chatgpt"), [], "chatgpt"), [busy, setBusy] = useState(false), limits = useLoad(() => api<Limits>("/analytics/limits"), [data?.connected, data?.ends]);
  const step = data?.signIn?.state, waiting = step === "waiting";
  useEffect(() => { if (!waiting) return; const timer = setInterval(reload, 2500); return () => clearInterval(timer); }, [waiting]);
  const start = async () => {
    if (data?.connected && !await ask("Connect ChatGPT again? The old sign-in stops when the new one works. Agents go on until then.", "Connect again")) return;
    setBusy(true); await attempt(() => api("/chatgpt", "POST", {})); await reload(); setBusy(false);
  };
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast("Copied."); } catch { toast("Select the code and copy it."); } };
  return <><Title text="All agents think with one ChatGPT login. You connect it once, and nobody else sees it.">ChatGPT</Title><Oops error={error} />
    {data && <div className="stack-m"><Box><div className="item"><span className={`state ${data.connected ? "good" : ""}`}><Icon name={data.connected ? "check" : "x"} /></span><span><b>{data.connected ? "Connected" : "Not connected"}</b><br /><span className="small">{!data.connected ? "No agent can answer until you connect it." : data.renews ? "It renews itself. You do not need to do anything." : `It ends on ${date(data.ends!)} and cannot renew itself. Connect it again before then.`}</span></span>{!waiting && <button className={`btn ${data.connected && data.renews ? "" : "p"}`} disabled={busy} onClick={start}>{busy ? "One moment…" : data.connected ? "Connect again" : "Connect ChatGPT"}</button>}</div>
      {step === "failed" && <p className="err" role="alert">It did not work: {data.signIn!.error} Try again.</p>}
      {waiting && <ol className="sign"><li><b>Copy this code</b><span className="code"><code>{data.signIn!.code}</code><button className="btn" onClick={() => void copy(data.signIn!.code!)}><Icon name="copy" />Copy</button></span></li><li><b>Open ChatGPT, log in and enter the code</b><a className="btn p" href={data.signIn!.url!} target="_blank" rel="noreferrer">Open ChatGPT</a></li><li><b>Come back here</b><span className="small"><i className="spin" />Waiting for you. The code works for 15 minutes.</span><button className="lk" onClick={() => void attempt(() => api("/chatgpt", "DELETE")).then(reload)}>Cancel</button></li></ol>}</Box>
      {data.connected && <Box title="How much is used" text="Everyone shares this. When it is full, agents wait until it starts again.">{limits.data?.windows.length ? <div className="meters">{limits.data.windows.map((one) => <div key={one.seconds} className={`gauge ${one.used >= 85 ? "high" : ""}`}><span><b>{one.seconds < 86_400 ? `${Math.round(one.seconds / 3600)} hours` : `${Math.round(one.seconds / 86_400)} days`}</b><em>{Math.round(one.used)}% used{one.resets ? ` · starts again ${date(one.resets)}` : ""}</em></span><i><u style={{ width: `${Math.min(100, one.used)}%` }} /></i></div>)}</div> : <p className="none">{limits.data?.problem ?? "Asking ChatGPT…"}</p>}</Box>}</div>}</>;
}
