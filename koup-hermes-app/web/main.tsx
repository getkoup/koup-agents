import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type ChatRow, type Job, type Me } from "./api.ts";
import { Chat } from "./chat.tsx";
import { Schedules, Settings } from "./settings.tsx";
import { attempt, go, Head, Icon, useLoad, usePath } from "./ui.tsx";

function Login({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  return <form className="login" onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try { await api("/login", "POST", { email: form.get("email"), password: form.get("password") }); onDone(); } catch (problem) { setError((problem as Error).message); setBusy(false); }
  }}><div className="dot" /><h1>Log in to Koup</h1>
    <label htmlFor="email">Email</label><input className="inp" id="email" name="email" type="email" autoComplete="username" required autoFocus />
    <label htmlFor="password">Password</label><input className="inp" id="password" name="password" type="password" autoComplete="current-password" required />
    <button className="btn p" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button>{error && <p className="err" role="alert" style={{ marginTop: 12 }}>{error}</p>}</form>;
}

const day = (at: number) => { const start = new Date(); start.setHours(0, 0, 0, 0); const days = (start.getTime() - at) / 86_400_000; return days <= 0 ? "Today" : days <= 1 ? "Yesterday" : days <= 7 ? "Last 7 days" : "Older"; };

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined), [rows, setRows] = useState<ChatRow[]>([]), [query, setQuery] = useState(""), [side, setSide] = useState(false), [menu, setMenu] = useState(false), [note, setNote] = useState("");
  const path = usePath(), chatId = path.match(/^\/chat\/([^/]+)$/)?.[1] ?? null;
  const loadMe = useCallback(() => { api<Me>("/me").then(setMe, (problem) => { if (problem.status === 401) setMe(null); else { setNote(problem.message); setTimeout(loadMe, 3000); } }); }, []);
  const loadRows = useCallback(() => { api<ChatRow[]>("/chats").then(setRows, () => {}); }, []);
  useEffect(loadMe, []);
  useEffect(() => {
    let timer: Timer;
    const show = (event: Event) => { setNote((event as CustomEvent).detail); clearTimeout(timer); timer = setTimeout(() => setNote(""), 4000); };
    const out = () => setMe(null);
    addEventListener("koup-toast", show); addEventListener("koup-logged-out", out);
    return () => { removeEventListener("koup-toast", show); removeEventListener("koup-logged-out", out); };
  }, []);
  useEffect(() => {
    if (!me) return;
    loadRows();
    const source = new EventSource("/api/events");
    source.onmessage = (event) => { const data = JSON.parse(event.data); if (data.type === "chats" || data.type === "hello") loadRows(); window.dispatchEvent(new CustomEvent("koup-event", { detail: data })); };
    return () => source.close();
  }, [me?.id]);
  useEffect(() => { setSide(false); setMenu(false); setRows((all) => all.map((row) => row.id === chatId ? { ...row, unread: false } : row)); }, [path]);
  const skin = `app ${me?.dark ? "dark" : ""}`;
  const toastBox = note && <div className="toast" role="status">{note}</div>;
  if (me === undefined) return <div className={skin}>{toastBox}</div>;
  if (me === null) return <div className={skin} data-c="green"><Login onDone={loadMe} /></div>;

  const top = (title: string) => <div className="top"><button className="ic burger" aria-label="Open menu" onClick={() => setSide(true)}><Icon name="menu" /></button><span className="t">{title}</span></div>;
  const shown = rows.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase()));
  const remove = (row: ChatRow) => { if (confirm(`Delete "${row.title}"? This cannot be undone.`)) void attempt(async () => { await api(`/chats/${row.id}`, "DELETE"); if (row.id === chatId) go("/"); loadRows(); }); };
  const look = (patch: Partial<Me>) => { setMe({ ...me, ...patch }); void attempt(() => api("/me", "PATCH", patch)); };
  return <div className={skin} data-c={me.color} onClick={(event) => { if (side && !(event.target as Element).closest(".side,.burger")) setSide(false); if (menu && !(event.target as Element).closest(".me")) setMenu(false); }}>
    <aside className={`side ${side ? "open" : ""}`}><div className="brand"><span className="dot" />Koup</div>
      <div className="nav"><button className="row" onClick={() => go("/")}><i className="plus"><Icon name="plus" /></i><span>New chat</span></button>
        <label className="find"><Icon name="search" /><input aria-label="Search chats" placeholder="Search chats" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <button className={`row ${path === "/schedules" ? "on" : ""}`} onClick={() => go("/schedules")}><Icon name="clock" /><span>Schedules</span></button></div>
      <div className="list">{["Today", "Yesterday", "Last 7 days", "Older"].map((when) => { const group = shown.filter((row) => day(row.at) === when); return group.length > 0 && <div key={when}><h3>{when}</h3>{group.map((row) => <div className="chatrow" key={row.id}>
        <button className={`row ${row.id === chatId ? "on" : ""}`} onClick={() => go(`/chat/${row.id}`)}><span style={{ flex: 1 }}>{row.title}</span>{row.busy ? <i className="spin" /> : row.unread && row.id !== chatId && <i className="un" aria-label="New" />}</button>
        {!row.busy && <button className="ic" aria-label={`Delete ${row.title}`} title="Delete" onClick={() => remove(row)}><Icon name="x" /></button>}</div>)}</div>; })}
        {!shown.length && <p className="small" style={{ padding: 9 }}>{query ? "No chats found." : "Your chats will be here."}</p>}</div>
      <div className="me">{menu && <div className="menu" style={{ left: 8, right: 8, bottom: 52 }}><button className="row" onClick={() => go("/settings")}><Icon name="gear" />Settings</button><button className="row" onClick={() => void attempt(async () => { await api("/logout", "POST", {}); setRows([]); setMe(null); go("/"); })}><Icon name="out" />Log out</button></div>}
        <button className="row" style={{ minHeight: 40 }} aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}><span className="av">{me.name[0]}</span><span style={{ flex: 1, lineHeight: 1.25 }}>{me.name}<br /><small className="small">{me.role === "owner" ? "Owner" : "User"}</small></span></button></div></aside>
    <main className="main">{path.startsWith("/settings") ? <Settings me={me} path={path} top={top} look={look} /> : path === "/schedules" ? <>{top("")}<SchedulePage /></> : <Chat me={me} id={chatId} rows={rows} top={top} />}</main>{toastBox}</div>;
}
function SchedulePage() {
  const { data, error, reload } = useLoad(() => api<Job[]>("/schedules"), []);
  return <div className="page"><div className="col"><Head title="Schedules">Work your Hermes does by itself. Ask for a new one in any chat, and the result comes back to that chat.</Head>{error && <p className="err">{error}</p>}{data && <Schedules jobs={data} base="/schedules" reload={reload} openChat />}</div></div>;
}
createRoot(document.getElementById("root")!).render(<App />);
