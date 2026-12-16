import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type ArtifactRow, ROLES, type ChatRow, type Job, type Me } from "./api.ts";
import { Library, pinArtifact, readLook, removeArtifact, renameArtifact, Viewer, Viewing, type Shown } from "./artifacts.tsx";
import { Agents } from "./agents.tsx";
import { Analytics } from "./analytics.tsx";
import { Chat } from "./chat.tsx";
import { fitPanels, Grip } from "./grip.tsx";
import { Logo, tabIcon, Updating } from "./logo.tsx";
import { Asking } from "./parts.tsx";
import { Schedules, Settings } from "./settings.tsx";
import { attempt, changed, day, finishRemoving, forgetAll, go, sawLook, Head, keepSame, Icon, More, pin, removeLater, Rename, UNDO_TIME, useGone, useLoad, usePath, type IconName } from "./ui.tsx";

function Login({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [seen, setSeen] = useState(false);
  return <form className="login" onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try { await api("/login", "POST", { email: form.get("email"), password: form.get("password") }); onDone(); } catch (problem) { setError((problem as Error).message); setBusy(false); }
  }}><Logo /><h1>Welcome to Koup</h1><p className="small">Log in to chat with your agents.</p>
    <label htmlFor="email">Email</label><input className="inp" id="email" name="email" type="email" autoComplete="username" placeholder="you@company.com" required autoFocus />
    <label htmlFor="password">Password</label><span className="pw"><input className="inp" id="password" name="password" type={seen ? "text" : "password"} autoComplete="current-password" required /><button type="button" className="lk" aria-pressed={seen} aria-label={seen ? "Hide password" : "Show password"} onClick={() => setSeen(!seen)}>{seen ? "Hide" : "Show"}</button></span>
    {error && <p className="err" role="alert">{error}</p>}<button className="btn p" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button><p className="small last">Forgot your password? Ask an admin.</p></form>;
}


type Look = Pick<Me, "color" | "dark" | "shade">;
/** Remembered on this device, so the login page and the first moment already have the person's colours. */
const savedLook = (): Look => { try { return { color: "blue", dark: false, shade: "charcoal", ...JSON.parse(localStorage.getItem("koup-look") ?? "{}") }; } catch { return { color: "blue", dark: false, shade: "charcoal" }; } };

/** One pinned or recent thing in the menu on the left, with its own small menu. */
function SideRow({ name, icon, on, note, pinned, max, onOpen, onPin, onRename, onDelete }: { name: string; icon?: IconName; on: boolean; note?: React.ReactNode; pinned: boolean; max?: number; onOpen: () => void; onPin: () => void; onRename?: (name: string) => void; onDelete?: () => void }) {
  const [naming, setNaming] = useState(false);
  return <div className="q-row">{naming ? <Rename value={name} max={max} onDone={(next) => { setNaming(false); if (next) onRename!(next); }} /> : <><button className={`row ${on ? "on" : ""}`} title={name} onClick={onOpen}>{icon && <Icon name={icon} />}<span>{name}</span>{note}</button><More name={name} pinned={pinned} onPin={onPin} onRename={onRename && (() => setNaming(true))} onDelete={onDelete} /></>}</div>;
}

function App() {
  const [away, setAway] = useState<{ boot?: string } | null>(null), boot = useRef<string>(undefined), app = useRef<HTMLDivElement>(null), [shown, setShown] = useState<Shown | null>(null), [vars, setVars] = useState("");
  const [me, setMe] = useState<Me | null | undefined>(undefined), [rows, setRows] = useState<ChatRow[]>([]), [bots, setBots] = useState<{ unread: boolean }[]>([]), [query, setQuery] = useState(""), [side, setSide] = useState(false), [menu, setMenu] = useState(false), [note, setNote] = useState<{ text: string; undo?: () => void } | null>(null);
  const [pins, setPins] = useState<ArtifactRow[]>([]), gone = useGone(), before = useRef("/");
  const path = usePath(), chatId = path.match(/^\/chat\/([^/]+)$/)?.[1] ?? null;
  const loadMe = useCallback(() => { api<Me>("/me").then(setMe, (problem) => { if (problem.status === 401) setMe(null); else if (problem.status >= 502) setAway((now) => now ?? {}); else { setNote({ text: problem.message }); setTimeout(loadMe, 3000); } }); }, []);
  const loadRows = useCallback(() => { const same = <T,>(set: (change: (old: T) => T) => void) => (value: T) => set((old) => keepSame(old, value)); api<ChatRow[]>("/chats").then(same(setRows), () => {}); api<{ unread: boolean }[]>("/bots").then(same(setBots), () => {}); api<ArtifactRow[]>("/pins").then(same(setPins), () => {}); }, []);
  useEffect(loadMe, []);
  useEffect(() => { addEventListener("koup-rows", loadRows); return () => removeEventListener("koup-rows", loadRows); }, []);
  useEffect(() => {
    let timer: Timer;
    const show = (event: Event) => { const { detail } = event as CustomEvent; setNote(detail); clearTimeout(timer); timer = setTimeout(() => setNote(null), detail.undo ? UNDO_TIME : 4000); };
    const out = () => { forgetAll(); setMe(null); }, leave = () => setAway((now) => now ?? { boot: boot.current });
    addEventListener("koup-toast", show); addEventListener("koup-logged-out", out); addEventListener("koup-away", leave);
    return () => { removeEventListener("koup-toast", show); removeEventListener("koup-logged-out", out); removeEventListener("koup-away", leave); };
  }, []);
  useEffect(() => {
    if (!me) return;
    loadRows();
    let source: EventSource | null = null, heard = 0, hiding: Timer;
    const close = () => { source?.close(); source = null; };
    const open = () => { close(); heard = Date.now(); source = new EventSource("/api/events"); source.onmessage = (event) => { heard = Date.now(); const data = JSON.parse(event.data); if (data.type === "ping") return; if (data.type === "updating") { close(); window.dispatchEvent(new Event("koup-away")); return; } if (data.type === "hello") { sawLook(data.look); boot.current = data.boot; } if (["chats", "hello", "artifact-share"].includes(data.type)) loadRows(); window.dispatchEvent(new CustomEvent("koup-event", { detail: data })); }; };
    // A browser allows only six open connections for all tabs together, so only a tab that is being looked at keeps one. It catches up when it is shown again.
    const look = () => { clearTimeout(hiding); if (document.hidden) hiding = setTimeout(close, 2000); else if (!source) open(); };
    const again = () => { if (!document.hidden) open(); };
    const back = (event: PageTransitionEvent) => { if (event.persisted) again(); };
    // Koup says something every 20 seconds. Silence means the connection is dead, even when the browser has not noticed.
    const watch = setInterval(() => { if (source && Date.now() - heard > 45_000) open(); }, 5000);
    look(); addEventListener("pagehide", close); addEventListener("koup-back", again); addEventListener("pageshow", back); addEventListener("online", again); document.addEventListener("visibilitychange", look);
    return () => { close(); clearTimeout(hiding); clearInterval(watch); removeEventListener("pagehide", close); removeEventListener("koup-back", again); removeEventListener("pageshow", back); removeEventListener("online", again); document.removeEventListener("visibilitychange", look); };
  }, [me?.id]);
  // A message lies over everything, also over an open window.
  const raise = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const box = raise.current; if (!note || !box?.showPopover) return; if (box.matches(":popover-open")) box.hidePopover(); box.showPopover(); }, [note]);
  const theme: Look = me ?? savedLook();
  useEffect(() => { addEventListener("resize", fitPanels); return () => removeEventListener("resize", fitPanels); }, [me?.id]);
  useLayoutEffect(() => {
    setVars(readLook(app.current, theme.dark));
    const style = app.current && getComputedStyle(app.current), paint = (name: string) => style!.getPropertyValue(name).trim();
    if (style) document.getElementById("icon")?.setAttribute("href", tabIcon(paint("--acc"), paint("--acc2"), paint("--accfg")));
    document.body.style.background = app.current ? getComputedStyle(app.current).backgroundColor : "";
    if (me) try { localStorage.setItem("koup-look", JSON.stringify({ color: me.color, dark: me.dark, shade: me.shade })); } catch { /* private window */ }
  }, [theme.color, theme.dark, theme.shade, me === undefined, me === null]);
  // What was deleted closes: the artifact beside the page, and the chat that is open.
  useEffect(() => { const hear = () => { setShown((now) => now && "artifact" in now && gone(now.artifact.id) ? null : now); }; addEventListener("koup-gone", hear); return () => removeEventListener("koup-gone", hear); }, []);
  const closeViewer = useCallback(() => setShown(null), []);
  useEffect(() => { if (!path.startsWith("/settings")) before.current = path; setShown(null); setSide(false); setMenu(false); setRows((all) => all.some((row) => row.id === chatId && row.unread) ? all.map((row) => row.id === chatId ? { ...row, unread: false } : row) : all); }, [path]);
  const viewing = useMemo(() => ({ shown, open: setShown, look: vars, pins }), [shown, vars, pins]);
  const skin = `app ${theme.dark ? "dark" : ""} ${shown ? "viewing" : ""}`, skinData = { "data-c": theme.color, "data-s": theme.shade, ref: app };
  const toastBox = <>{away && <Updating boot={away.boot} onBack={() => { setAway(null); loadMe(); window.dispatchEvent(new Event("koup-back")); }} />}<Asking />{note && <div className="toast" role="status" popover="manual" ref={raise}><span>{note.text}</span>{note.undo && <button onClick={() => { note.undo!(); setNote(null); }}>Undo</button>}</div>}</>;
  if (me === undefined) return <div className={skin} {...skinData}>{toastBox}</div>;
  if (me === null) return <div className={skin} {...skinData}><Login onDone={loadMe} />{toastBox}</div>;

  const burger = <button className="ic burger" aria-label="Open menu" onClick={() => setSide(true)}><Icon name="menu" /></button>;
  const top = (title: React.ReactNode, extra?: React.ReactNode) => <div className="top">{burger}<span className="t">{title}</span>{extra}</div>;
  const hit = (title: string) => title.toLowerCase().includes(query.trim().toLowerCase()), found = rows.filter((row) => !gone(row.id) && hit(row.title)), kept = pins.filter((item) => !gone(item.id) && hit(item.title));
  // Only one row is marked: the pinned artifact while it is open, else the page behind it. Going to a page closes the artifact, also when that page is open already.
  const beside = shown && "artifact" in shown && kept.some((item) => item.id === shown.artifact.id) ? shown.artifact.id : "", at = (here: boolean) => here && !beside ? "on" : "", to = (next: string) => { setShown(null); setSide(false); if (next !== path) go(next); };
  const chatRow = (row: ChatRow) => <SideRow key={row.id} name={row.title} icon={row.pinned ? "chat" : undefined} on={row.id === chatId && !beside} pinned={row.pinned} note={row.busy ? <i className="spin" /> : row.unread && row.id !== chatId && <i className="un" aria-label="New" />} onOpen={() => to(`/chat/${row.id}`)} onPin={() => void pin(row.id, !row.pinned)}
    onRename={(title) => { setRows((all) => all.map((one) => one.id === row.id ? { ...one, title } : one)); void attempt(() => api(`/chats/${row.id}`, "PATCH", { title })).then(changed); }} onDelete={row.busy ? undefined : () => { if (row.id === chatId) go("/"); removeLater(row.id, row.title, `/chats/${row.id}`); }} />;
  const artRow = (item: ArtifactRow) => <SideRow key={item.id} name={item.title} icon="art" max={100} on={beside === item.id} pinned onOpen={() => { setShown({ artifact: { id: item.id, version: item.versions } }); setSide(false); }} onPin={() => pinArtifact(item.id, false)} onRename={item.mine ? (title) => void renameArtifact(item.id, title) : undefined} onDelete={item.mine ? () => removeArtifact(item) : undefined} />;
  const logout = () => void attempt(async () => { await finishRemoving(); await api("/logout", "POST", {}); forgetAll(); setRows([]); setBots([]); setPins([]); setMe(null); go("/"); });
  const look = (patch: Partial<Me>) => { setMe({ ...me, ...patch }); void attempt(() => api("/me", "PATCH", patch)); };
  return <Viewing.Provider value={viewing}><div className={skin} {...skinData} onClick={(event) => { if (side && !(event.target as Element).closest(".side,.burger")) setSide(false); if (menu && !(event.target as Element).closest(".me")) setMenu(false); }}>
    {path.startsWith("/settings") ? <Settings me={me} path={path} look={look} back={() => go(before.current)} logout={logout} /> : <><aside className={`side ${side ? "open" : ""}`}><Grip panel="side" /><div className="brand"><Logo />Koup</div>
      <div className="nav"><button className="row" onClick={() => to("/")}><i className="plus"><Icon name="plus" /></i><span>New chat</span></button>
        <label className="find"><Icon name="search" /><input aria-label="Search" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <button className={`row ${at(path === "/artifacts")}`} onClick={() => to("/artifacts")}><Icon name="art" /><span>Artifacts</span></button>
        {(me.role !== "user" || bots.length > 0) && <button className={`row ${at(path.startsWith("/agents"))}`} onClick={() => to("/agents")}><Icon name="bot" /><span>Agents</span>{bots.some((bot) => bot.unread) && <i className="un" aria-label="New" />}</button>}
        <button className={`row ${at(path === "/schedules")}`} onClick={() => to("/schedules")}><Icon name="clock" /><span>Schedules</span></button>
        {me.role !== "user" && <button className={`row ${at(path.startsWith("/analytics"))}`} onClick={() => to("/analytics")}><Icon name="bars" /><span>Analytics</span></button>}</div>
      {(kept.length > 0 || found.some((row) => row.pinned)) && <div className="pins"><h3>Pinned</h3><div>{found.filter((row) => row.pinned).map(chatRow)}{kept.map(artRow)}</div></div>}
      <div className="list">{["Today", "Yesterday", "Last 7 days", "Older"].map((when) => { const group = found.filter((row) => !row.pinned && day(row.at) === when); return group.length > 0 && <div key={when}><h3>{when}</h3>{group.map(chatRow)}</div>; })}
        {!found.length && !kept.length && <p className="small" style={{ padding: 9 }}>{query ? "Nothing found." : "Your chats will be here."}</p>}</div>
      <div className="me">{menu && <div className="menu" style={{ left: 8, right: 8, bottom: 60 }}><button className="row" onClick={() => go("/settings")}><Icon name="gear" /><span>Settings</span></button><button className="row" onClick={logout}><Icon name="out" /><span>Log out</span></button></div>}
        <button className="row" style={{ minHeight: 40 }} aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}><span className="av">{me.name[0]}</span><span style={{ flex: 1, lineHeight: 1.25 }}>{me.name}<br /><small className="small">{ROLES[me.role]}</small></span></button></div></aside>
    <main className="main">{path.startsWith("/agents") ? <Agents me={me} path={path} top={top} menu={burger} /> : path.startsWith("/analytics") ? <>{top("")}<div className="page"><div className="wide">{me.role !== "user" ? <Analytics owner={me.role === "owner"} part={path.split("/")[2]} who={path.split("/")[3]} /> : <p className="small">This page is not open to you.</p>}</div></div></> : path === "/artifacts" ? <>{top("")}<div className="page"><div className="wide"><Library path="/artifacts" /></div></div></> : path === "/schedules" ? <>{top("")}<SchedulePage /></> : <Chat me={me} id={chatId} rows={rows} top={top} />}</main></>}{shown && <Viewer shown={shown} look={vars} close={closeViewer} path={path} />}{toastBox}</div></Viewing.Provider>;
}
function SchedulePage() {
  const { data, error, reload } = useLoad(() => api<Job[]>("/schedules"), [], "schedules");
  return <div className="page"><div className="col"><Head title="Schedules">Work your Hermes does by itself. Ask for a new one in any chat, and the result comes back to that chat.</Head>{error && <p className="err">{error}</p>}{data && <Schedules jobs={data} base="/schedules" reload={reload} openChat />}</div></div>;
}
createRoot(document.getElementById("root")!).render(<App />);
