import { useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { Pick, go, Head, Icon, useLoad, type IconName } from "./ui.tsx";

type Change = { id: string; at: number; done_at: number | null; agent: string; asked: string; approved: string | null; app: string; meta: boolean; tool: string; client: string | null; what: string; args: unknown; status: string; result: string | null; chat_id: string | null; open: boolean; day: string };
type Who = { id: string; name: string; agent: boolean; test: boolean; used: number; cached: number; output: number; calls: number };
export type Tokens = { days: string[]; who: Who[]; chats: { id: string; who: string; title: string; kind: string; used: number; cached: number; last: string }[]; daily: { day: string; id: string; used: number; cached: number; kinds: Record<string, number>; models: Record<string, number> }[] };
type Limits = { windows: { seconds: number; used: number; resets: number | null }[]; plan: string | null; problem: string | null; at?: number };

const TABS = [["uploads", "Upload tracker"], ["tokens", "Token use"], ["trends", "Trends"], ["limits", "ChatGPT limits"]] as const;
const STATUS: Record<string, [string, IconName]> = { done: ["Done", "check"], waiting: ["Waiting for a yes", "clock"], working: ["Working", "clock"], declined: ["Said no", "x"], blocked: ["Blocked", "lock"], failed: ["Did not work", "x"], unsure: ["Please check", "search"] };
export const short = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}K` : String(Math.round(value));
const dayName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" });
export const sum = <T,>(rows: T[], value: (row: T) => number) => rows.reduce((all, row) => all + value(row), 0);
/** Adds up the rows for each name, the largest first. */
function by<T>(rows: T[], name: (row: T) => string | null, value: (row: T) => number = () => 1) {
  const found = new Map<string, number>();
  for (const row of rows) { const key = name(row); if (key) found.set(key, (found.get(key) ?? 0) + value(row)); }
  return [...found].map(([label, total]) => ({ label, total })).sort((a, b) => b.total - a.total);
}

export const Tile = ({ name, value, note }: { name: string; value: string; note?: string }) => <div className="an-t"><span className="small">{name}</span><b>{value}</b>{note && <span className="small">{note}</span>}</div>;
const Panel = ({ title, text, children }: { title: string; text?: string; children: ReactNode }) => <section className="an-p"><h2>{title}</h2>{text && <p className="small">{text}</p>}{children}</section>;
const None = ({ children }: { children: ReactNode }) => <p className="small an-none">{children}</p>;

/** One bar for each day. The exact number shows on hover and with the keyboard. */
export function Days({ points, unit }: { points: { day: string; value: number }[]; unit: string }) {
  const [over, setOver] = useState<number | null>(null), top = Math.max(1, ...points.map((point) => point.value)), now = over === null ? null : points[over];
  if (!points.some((point) => point.value)) return <None>Nothing in this time.</None>;
  const step = Math.max(1, Math.ceil(points.length / 5));
  return <div className="an-d"><div className="an-tip" aria-live="polite">{now ? <><b>{now.value.toLocaleString()}</b> {unit} · {dayName(now.day)}</> : <>Most on one day: <b>{top.toLocaleString()}</b> {unit}</>}</div>
    <div className="an-bars" onMouseLeave={() => setOver(null)} style={{ gap: points.length > 60 ? 1 : 2 }}>{points.map((point, i) => <button key={point.day} className={over === i ? "on" : ""} aria-label={`${dayName(point.day)}: ${point.value.toLocaleString()} ${unit}`} onMouseEnter={() => setOver(i)} onFocus={() => setOver(i)} onBlur={() => setOver(null)}>{point.value > 0 && <i style={{ height: `${Math.max(1.5, point.value / top * 100)}%` }} />}</button>)}</div>
    <div className="an-x">{points.filter((_, i) => i % step === 0).map((point) => <span key={point.day} style={{ left: `${(points.indexOf(point) + .5) / points.length * 100}%` }}>{dayName(point.day)}</span>)}</div></div>;
}
/** A list of bars with their names and numbers. */
export function Rank({ rows, unit = "", onPick, picked }: { rows: { label: string; total: number; id?: string; note?: string }[]; unit?: string; onPick?: (id: string) => void; picked?: string }) {
  const [all, setAll] = useState(false), top = Math.max(1, ...rows.map((row) => row.total));
  if (!rows.length) return <None>Nothing in this time.</None>;
  return <div className="an-r">{rows.slice(0, all ? undefined : 8).map((row) => { const inside = <><span className="one">{row.label}{row.note && <em>{row.note}</em>}</span><b title={`${row.total.toLocaleString()} ${unit}`}>{short(row.total)}</b><i><u style={{ width: `${row.total / top * 100}%` }} /></i></>;
    return onPick && row.id ? <button key={row.id} className={picked === row.id ? "on" : ""} aria-pressed={picked === row.id} onClick={() => onPick(row.id!)}>{inside}</button> : <div key={row.id ?? row.label}>{inside}</div>; })}
    {rows.length > 8 && <button className="lk" onClick={() => setAll(!all)}>{all ? "Show less" : `Show all ${rows.length}`}</button>}</div>;
}

/** The choices of time, the same on every page that counts something. */
export const TIMES = [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["365", "Last year"]] as const;
/** `who` is chosen already when someone comes from that person's page. */
export function Analytics({ part, who, owner }: { part?: string; who?: string; /** Admins only see how many tokens people use. */ owner: boolean }) {
  const tabs = TABS.filter(([key]) => owner || key === "tokens" || key === "trends"), tab = tabs.some(([key]) => key === part) ? part! : tabs[0]![0], [days, setDays] = useState(30);
  return <div className="an"><div className="stay"><Head title="Analytics" action={tab !== "limits" && <Pick label="Time" value={String(days)} options={[...TIMES]} onChange={(next) => setDays(Number(next))} />}>{owner ? "What was uploaded, and how much AI everyone uses." : "How much AI people and agents use."}</Head>
    <div className="tabs">{tabs.map(([key, name]) => <button key={key} className={tab === key ? "on" : ""} aria-pressed={tab === key} onClick={() => go(`/analytics/${key}`)}>{name}</button>)}</div></div>
    {tab === "uploads" ? <Uploads days={days} /> : tab === "limits" ? <LimitsTab /> : <TokensTab key={who} owner={owner} who={who} days={days} trend={tab === "trends"} />}</div>;
}

function Uploads({ days }: { days: number }) {
  const { data, error } = useLoad(() => api<{ days: string[]; rows: Change[] }>(`/analytics/uploads?days=${days}`), [days], `uploads ${days}`), [app, setApp] = useState<string | null>(null), [state, setState] = useState(""), [open, setOpen] = useState(""), [more, setMore] = useState(50);
  if (!data) return error ? <p className="err">{error}</p> : null;
  // Meta is what this page is for. Other apps are one click away.
  const apps = by(data.rows, (row) => row.app), first = data.rows.find((row) => row.meta)?.app ?? "", chosen = app ?? first, rows = data.rows.filter((row) => (!chosen || row.app === chosen) && (!state || row.status === state)), done = rows.filter((row) => row.status === "done");
  return <><div className="an-f">{apps.length > 1 && <Pick label="App" value={chosen} options={[["", "All apps"], ...apps.map((item) => [item.label, item.label] as const)]} onChange={setApp} />}
      <Pick label="Result" value={state} options={[["", "Every result"], ...Object.entries(STATUS).map(([key, [name]]) => [key, name] as const)]} onChange={setState} /></div>
    <div className="an-ts"><Tile name="Uploads and changes" value={String(done.length)} note="Done" /><Tile name="Blocked" value={String(rows.filter((row) => row.status === "blocked").length)} note="By your rules" /><Tile name="Waiting" value={String(rows.filter((row) => row.status === "waiting").length)} note="For a yes" /><Tile name="Did not work" value={String(rows.filter((row) => ["failed", "unsure"].includes(row.status)).length)} note="Or not sure" /></div>
    {!data.rows.length ? <None>No uploads or changes yet. Everything people and agents change in an app will be listed here.</None> : <>
      <Panel title="Done each day"><Days unit="changes" points={data.days.map((day) => ({ day, value: done.filter((row) => row.day === day).length }))} /></Panel>
      <div className="an-2"><Panel title="By person" text="Who asked"><Rank rows={by(done, (row) => row.asked)} /></Panel><Panel title="By agent" text="Which agent did it"><Rank rows={by(done, (row) => row.agent)} /></Panel><Panel title="By client" text="Ad account"><Rank rows={by(done, (row) => row.client)} /></Panel></div>
      <Panel title="Everything"><div className="an-l">{rows.slice(0, more).map((row) => { const [name, icon] = STATUS[row.status] ?? [row.status, "search" as IconName]; return <div key={row.id}><button aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? "" : row.id)}><span className={`an-s ${row.status}`}><Icon name={icon} />{name}</span><span className="an-w"><b>{row.what}</b><span className="small">{row.client ? `${row.client} · ` : ""}Asked by {row.asked}, {row.agent}{row.approved && row.status !== "blocked" ? row.approved === "By itself" ? ", by itself" : `, ${row.status === "declined" ? "declined" : "approved"} by ${row.approved}` : ""}</span></span><span className="small an-a">{new Date(row.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></button>
        {open === row.id && <div className="an-o">{row.result && <p>{row.result}</p>}<pre>{JSON.stringify(row.args, null, 1)}</pre><p className="small">{row.app} · {row.tool}{row.done_at ? ` · finished ${new Date(row.done_at).toLocaleString()}` : ""}{row.chat_id && !row.open ? " · The chat was deleted" : ""}</p></div>}</div>; })}</div>{!rows.length && <None>Nothing fits this choice.</None>}{rows.length > more && <button className="btn" onClick={() => setMore(more + 100)}>Show more</button>}</Panel></>}</>;
}

const KINDS: Record<string, string> = { chat: "Chats", schedule: "Schedules", helper: "Helper agents", other: "Other" };
function TokensTab({ days, trend, owner, who: first = "" }: { days: number; trend: boolean; owner: boolean; who?: string }) {
  const { data, error } = useLoad(() => api<Tokens>(`/analytics/tokens?days=${days}`), [days], `tokens ${days}`), [picked, setPicked] = useState(first), [tests, setTests] = useState(false), [weekly, setWeekly] = useState(false);
  if (!data) return error ? <p className="err">{error}</p> : null;
  const people = data.who.filter((one) => tests || !one.test || one.id === first), has = new Set(people.map((one) => one.id)), who = picked && has.has(picked) ? picked : "", mine = people.filter((one) => !who || one.id === who), daily = data.daily.filter((row) => has.has(row.id) && (!who || row.id === who)), name = people.find((one) => one.id === who)?.name;
  const note = data.who.some((one) => one.test) && <label className="an-c"><input type="checkbox" checked={tests} onChange={(event) => setTests(event.target.checked)} />Include test accounts</label>;
  const filter = <div className="an-f"><Pick label="Person or agent" value={who} options={[["", "Everyone"], ...people.map((one) => [one.id, `${one.name}${one.agent ? " (agent)" : ""}`] as const)]} onChange={setPicked} />{trend && <div className="seg fit">{["By day", "By week"].map((label, i) => <button key={label} className={weekly === Boolean(i) ? "on" : ""} aria-pressed={weekly === Boolean(i)} onClick={() => setWeekly(Boolean(i))}>{label}</button>)}</div>}{note}</div>;
  if (trend) {
    const perDay = new Map(by(daily, (row) => row.day, (row) => row.used).map((row) => [row.label, row.total])), points = data.days.map((day) => ({ day, value: perDay.get(day) ?? 0 }));
    const weeks = points.reduce<{ day: string; value: number }[]>((all, point, i) => { if ((points.length - 1 - i) % 7 === 6 || !all.length) all.push({ ...point }); else all.at(-1)!.value += point.value; return all; }, []);
    const half = Math.floor(data.days.length / 2), middle = data.days[data.days.length - half]!, start = data.days[data.days.length - 2 * half]!;
    const change = people.filter((one) => !who || one.id === who).map((one) => { const rows = data.daily.filter((row) => row.id === one.id); return { ...one, now: sum(rows.filter((row) => row.day >= middle), (row) => row.used), old: sum(rows.filter((row) => row.day >= start && row.day < middle), (row) => row.used) }; }).filter((one) => one.now || one.old).sort((a, b) => b.now - a.now);
    const busy = [...points].filter((point) => point.value).sort((a, b) => b.value - a.value).slice(0, 5);
    return <>{filter}<Panel title={`Tokens ${weekly ? "each week" : "each day"}${name ? `, ${name}` : ""}`} text={weekly ? "Each bar is 7 days, named after its first day." : undefined}><Days unit="tokens" points={weekly ? weeks : points} /></Panel>
      <div className="an-2"><Panel title="Going up or down" text={`The last ${half} days next to the ${half} days before`}><table className="an-tb"><thead><tr><th>Name</th><th>Before</th><th>Now</th><th>Change</th></tr></thead><tbody>{change.map((one) => <tr key={one.id}><td>{one.name}</td><td>{short(one.old)}</td><td>{short(one.now)}</td><td>{one.old ? `${one.now >= one.old ? "↑ " : "↓ "}${Math.abs(Math.round((one.now - one.old) / one.old * 100))}%` : "New"}</td></tr>)}</tbody></table>{!change.length && <None>Nothing in this time.</None>}</Panel>
        <Panel title="Busiest days"><Rank rows={busy.map((point) => ({ label: dayName(point.day), total: point.value }))} /></Panel></div></>;
  }
  const kinds = new Map<string, number>(), models = new Map<string, number>();
  for (const row of daily) { for (const [key, value] of Object.entries(row.kinds)) kinds.set(key, (kinds.get(key) ?? 0) + value); for (const [key, value] of Object.entries(row.models)) models.set(key, (models.get(key) ?? 0) + value); }
  const list = (found: Map<string, number>, names: Record<string, string> = {}) => [...found].map(([key, total]) => ({ label: names[key] ?? key, total })).sort((a, b) => b.total - a.total);
  const chats = data.chats.filter((chat) => has.has(chat.who) && (!who || chat.who === who)).slice(0, 60), nameOf = new Map(people.map((one) => [one.id, one.name]));
  return <>{filter}<div className="an-ts"><Tile name="Tokens used" value={short(sum(mine, (one) => one.used))} note="New text read and written" /><Tile name="Written by the AI" value={short(sum(mine, (one) => one.output))} /><Tile name="Read again" value={short(sum(mine, (one) => one.cached))} note="From memory, not counted above" /><Tile name="Requests to the AI" value={short(sum(mine, (one) => one.calls))} /></div>
    <div className="an-2"><Panel title="People and agents" text={owner ? "Click one to see only its chats" : "Click one to see only its numbers"}><Rank unit="tokens" picked={who} onPick={(id) => setPicked(who === id ? "" : id)} rows={people.map((one) => ({ id: one.id, label: one.name, note: one.agent ? "Agent" : undefined, total: one.used }))} /></Panel>
      {owner && <Panel title={name ? `Chats of ${name}` : "Chats"} text="The ones that used the most"><Rank unit="tokens" rows={chats.map((chat) => ({ id: `${chat.who} ${chat.id}`, label: chat.title, note: who ? KINDS[chat.kind] : nameOf.get(chat.who), total: chat.used }))} /></Panel>}
      <Panel title="Kind of work"><Rank unit="tokens" rows={list(kinds, KINDS)} /></Panel><Panel title="Models"><Rank unit="tokens" rows={list(models)} /></Panel></div></>;
}

function LimitsTab() {
  const { data, error } = useLoad(() => api<Limits>("/analytics/limits"), [], "limits");
  if (!data) return error ? <p className="err">{error}</p> : <p className="small">Asking ChatGPT…</p>;
  const name = (seconds: number) => seconds >= 86_400 ? `${Math.round(seconds / 86_400)} days` : `${Math.round(seconds / 3600)} hours`;
  return <>{data.problem && <p className="err">{data.problem}</p>}<div className="an-2">{data.windows.map((item) => <Panel key={item.seconds} title={`Limit for ${name(item.seconds)}`}><div className="an-big"><b>{Math.max(0, Math.round(100 - item.used))}%</b> left</div><div className="meter" role="img" aria-label={`${Math.round(item.used)}% used`}><i style={{ width: `${Math.min(100, item.used)}%` }} /></div><p className="small">{Math.round(item.used)}% used{item.resets ? ` · starts again ${new Date(item.resets).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}</p></Panel>)}</div>
    <p className="small">{data.plan ? `Plan: ${data.plan}. ` : ""}Everyone shares this one ChatGPT login. ChatGPT only says how much is used in all, so Koup can show who used the most tokens, but not each person's share of the limit.</p></>;
}
