import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type ChatRow, type Job, type Me } from "./api.ts";
import { Library, readLook, Viewer, Viewing, type Shown } from "./artifacts.tsx";
import { Agents } from "./agents.tsx";
import { Chat } from "./chat.tsx";
import { Schedules, Settings } from "./settings.tsx";
import { attempt, day, go, Head, Icon, useLoad, usePath } from "./ui.tsx";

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


type Look = Pick<Me, "color" | "dark" | "shade">;
/** Remembered on this device, so the login page and the first moment already have the person's colours. */
const savedLook = (): Look => { try { return { color: "green", dark: false, shade: "charcoal", ...JSON.parse(localStorage.getItem("koup-look") ?? "{}") }; } catch { return { color: "green", dark: false, shade: "charcoal" }; } };

function App() {
  const app = useRef<HTMLDivElement>(null), [shown, setShown] = useState<Shown | null>(null), [vars, setVars] = useState("");
  const [me, setMe] = useState<Me | null | undefined>(undefined), [rows, setRows] = useState<ChatRow[]>([]), [bots, setBots] = useState<{ unread: boolean }[]>([]), [query, setQuery] = useState(""), [side, setSide] = useState(false), [menu, setMenu] = useState(false), [note, setNote] = useState("");
  const path = usePath(), chatId = path.match(/^\/chat\/([^/]+)$/)?.[1] ?? null;
  const loadMe = useCallback(() => { api<Me>("/me").then(setMe, (problem) => { if (problem.status === 401) setMe(null); else { setNote(problem.message); setTimeout(loadMe, 3000); } }); }, []);
  const loadRows = useCallback(() => { api<ChatRow[]>("/chats").then(setRows, () => {}); api<{ unread: boolean }[]>("/bots").then(setBots, () => {}); }, []);
  useEffect(loadMe, []);
  useEffect(() => { addEventListener("koup-bot-seen", loadRows); return () => removeEventListener("koup-bot-seen", loadRows); }, []);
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
    let source: EventSource | null = null, heard = 0, hiding: Timer;
    const close = () => { source?.close(); source = null; };
    const open = () => { close(); heard = Date.now(); source = new EventSource("/api/events"); source.onmessage = (event) => { heard = Date.now(); const data = JSON.parse(event.data); if (data.type === "ping") return; if (data.type === "chats" || data.type === "hello") loadRows(); window.dispatchEvent(new CustomEvent("koup-event", { detail: data })); }; };
    // A browser allows only six open connections for all tabs together, so only a tab that is being looked at keeps one. It catches up when it is shown again.
    const look = () => { clearTimeout(hiding); if (document.hidden) hiding = setTimeout(close, 2000); else if (!source) open(); };
    const again = () => { if (!document.hidden) open(); };
    const back = (event: PageTransitionEvent) => { if (event.persisted) again(); };
    // Koup says something every 20 seconds. Silence means the connection is dead, even when the browser has not noticed.
    const watch = setInterval(() => { if (source && Date.now() - heard > 45_000) open(); }, 5000);
    look(); addEventListener("pagehide", close); addEventListener("pageshow", back); addEventListener("online", again); document.addEventListener("visibilitychange", look);
    return () => { close(); clearTimeout(hiding); clearInterval(watch); removeEventListener("pagehide", close); removeEventListener("pageshow", back); removeEventListener("online", again); document.removeEventListener("visibilitychange", look); };
  }, [me?.id]);
  const theme: Look = me ?? savedLook();
  useLayoutEffect(() => {
    setVars(readLook(app.current, theme.dark));
    const accent = app.current && getComputedStyle(app.current).getPropertyValue("--acc").trim();
    if (accent) document.getElementById("icon")?.setAttribute("href", `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M4 0h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H0V4a4 4 0 0 1 4-4z' fill='${accent}'/></svg>`)}`);
    document.body.style.background = app.current ? getComputedStyle(app.current).backgroundColor : "";
    if (me) try { localStorage.setItem("koup-look", JSON.stringify({ color: me.color, dark: me.dark, shade: me.shade })); } catch { /* private window */ }
  }, [theme.color, theme.dark, theme.shade, me === undefined, me === null]);
  // A new version of the open artifact shows at once.
  useEffect(() => {
    const hear = (event: Event) => { const data = (event as CustomEvent).detail; if (data.type === "artifact") setShown((now) => now && "artifact" in now && now.artifact.id === data.id ? { artifact: { id: data.id, version: data.version } } : now); };
    addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
  }, []);
  const closeViewer = useCallback(() => setShown(null), []);
  useEffect(() => { setShown(null); setSide(false); setMenu(false); setRows((all) => all.map((row) => row.id === chatId ? { ...row, unread: false } : row)); }, [path]);
  const skin = `app ${theme.dark ? "dark" : ""} ${shown ? "viewing" : ""}`, skinData = { "data-c": theme.color, "data-s": theme.shade, ref: app };
  const toastBox = note && <div className="toast" role="status">{note}</div>;
  if (me === undefined) return <div className={skin} {...skinData}>{toastBox}</div>;
  if (me === null) return <div className={skin} {...skinData}><Login onDone={loadMe} /></div>;

  const burger = <button className="ic burger" aria-label="Open menu" onClick={() => setSide(true)}><Icon name="menu" /></button>;
  const top = (title: string, extra?: React.ReactNode) => <div className="top">{burger}<span className="t">{title}</span>{extra}</div>;
  const found = rows.filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase()));
  const remove = (row: ChatRow) => { if (confirm(`Delete "${row.title}"? This cannot be undone. Its artifacts stay in Artifacts.`)) void attempt(async () => { await api(`/chats/${row.id}`, "DELETE"); if (row.id === chatId) go("/"); loadRows(); }); };
  const look = (patch: Partial<Me>) => { setMe({ ...me, ...patch }); void attempt(() => api("/me", "PATCH", patch)); };
  return <Viewing.Provider value={{ shown, open: setShown, look: vars }}><div className={skin} {...skinData} onClick={(event) => { if (side && !(event.target as Element).closest(".side,.burger")) setSide(false); if (menu && !(event.target as Element).closest(".me")) setMenu(false); }}>
    <aside className={`side ${side ? "open" : ""}`}><div className="brand"><span className="dot" />Koup</div>
      <div className="nav"><button className="row" onClick={() => go("/")}><i className="plus"><Icon name="plus" /></i><span>New chat</span></button>
        <label className="find"><Icon name="search" /><input aria-label="Search chats" placeholder="Search chats" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <button className={`row ${path === "/artifacts" ? "on" : ""}`} onClick={() => go("/artifacts")}><Icon name="art" /><span>Artifacts</span></button>
        {(me.role === "owner" || bots.length > 0) && <button className={`row ${path.startsWith("/agents") ? "on" : ""}`} onClick={() => go("/agents")}><Icon name="bot" /><span>Agents</span>{bots.some((bot) => bot.unread) && <i className="un" aria-label="New" />}</button>}
        <button className={`row ${path === "/schedules" ? "on" : ""}`} onClick={() => go("/schedules")}><Icon name="clock" /><span>Schedules</span></button></div>
      <div className="list">{["Today", "Yesterday", "Last 7 days", "Older"].map((when) => { const group = found.filter((row) => day(row.at) === when); return group.length > 0 && <div key={when}><h3>{when}</h3>{group.map((row) => <div className="chatrow" key={row.id}>
        <button className={`row ${row.id === chatId ? "on" : ""}`} onClick={() => go(`/chat/${row.id}`)}><span style={{ flex: 1 }}>{row.title}</span>{row.busy ? <i className="spin" /> : row.unread && row.id !== chatId && <i className="un" aria-label="New" />}</button>
        {!row.busy && <button className="ic" aria-label={`Delete ${row.title}`} title="Delete" onClick={() => remove(row)}><Icon name="x" /></button>}</div>)}</div>; })}
        {!found.length && <p className="small" style={{ padding: 9 }}>{query ? "No chats found." : "Your chats will be here."}</p>}</div>
      <div className="me">{menu && <div className="menu" style={{ left: 8, right: 8, bottom: 60 }}><button className="row" onClick={() => go("/settings")}><Icon name="gear" /><span>Settings</span></button><button className="row" onClick={() => void attempt(async () => { await api("/logout", "POST", {}); setRows([]); setBots([]); setMe(null); go("/"); })}><Icon name="out" /><span>Log out</span></button></div>}
        <button className="row" style={{ minHeight: 40 }} aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}><span className="av">{me.name[0]}</span><span style={{ flex: 1, lineHeight: 1.25 }}>{me.name}<br /><small className="small">{me.role === "owner" ? "Owner" : "User"}</small></span></button></div></aside>
    <main className="main">{path.startsWith("/settings") ? <Settings me={me} path={path} top={top} look={look} /> : path.startsWith("/agents") ? <Agents me={me} path={path} top={top} menu={burger} /> : path === "/artifacts" ? <>{top("")}<div className="page"><div className="wide"><Library path="/artifacts" /></div></div></> : path === "/schedules" ? <>{top("")}<SchedulePage /></> : <Chat me={me} id={chatId} rows={rows} top={top} />}</main>{shown && <Viewer shown={shown} look={vars} close={closeViewer} path={path} />}{toastBox}</div></Viewing.Provider>;
}
function SchedulePage() {
  const { data, error, reload } = useLoad(() => api<Job[]>("/schedules"), []);
  return <div className="page"><div className="col"><Head title="Schedules">Work your Hermes does by itself. Ask for a new one in any chat, and the result comes back to that chat.</Head>{error && <p className="err">{error}</p>}{data && <Schedules jobs={data} base="/schedules" reload={reload} openChat />}</div></div>;
}
createRoot(document.getElementById("root")!).render(<App />);
