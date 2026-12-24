import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type ArtifactRow, type ChatRow, type Job, type Me, type Side as SideData } from "./api.ts";
import { Library, readLook, Viewer, Viewing, type Shown } from "./artifacts.tsx";
import { Agents } from "./agents.tsx";
import { Analytics } from "./analytics.tsx";
import { BotSpace, OtherChats } from "./bot.tsx";
import { BotSettings } from "./bot-settings.tsx";
import { GroupEdit, GroupSpace } from "./group.tsx";
import { SessionsPage, SessionView } from "./sessions.tsx";
import { Side } from "./side.tsx";
import { fitPanels } from "./grip.tsx";
import { Logo, tabIcon, Updating } from "./logo.tsx";
import { Asking } from "./parts.tsx";
import { Schedules, Settings } from "./settings.tsx";
import { attempt, Broken, finishRemoving, forgetAll, go, sawLook, Head, keepSame, Icon, Safe, UNDO_TIME, useGone, useLoad, usePath } from "./ui.tsx";

function Login({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [seen, setSeen] = useState(false);
  return <form className="login" onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try { await api("/login", "POST", { email: form.get("email"), password: form.get("password") }); onDone(); } catch (problem) { setError((problem as Error).message); setBusy(false); }
  }}><Logo /><h1>Welcome to Koup</h1><p className="small">Log in to chat with your bots.</p>
    <label htmlFor="email">Email</label><input className="inp" id="email" name="email" type="email" autoComplete="username" placeholder="you@company.com" required autoFocus />
    <label htmlFor="password">Password</label><span className="pw"><input className="inp" id="password" name="password" type={seen ? "text" : "password"} autoComplete="current-password" required /><button type="button" className="lk" aria-pressed={seen} aria-label={seen ? "Hide password" : "Show password"} onClick={() => setSeen(!seen)}>{seen ? "Hide" : "Show"}</button></span>
    {error && <p className="err" role="alert">{error}</p>}<button className="btn p" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button><p className="small last">Forgot your password? Ask an admin.</p></form>;
}


type Look = Pick<Me, "color" | "dark" | "shade">;
/** Remembered on this device, so the login page and the first moment already have the person's colours. */
const savedLook = (): Look => { try { return { color: "blue", dark: false, shade: "charcoal", ...JSON.parse(localStorage.getItem("koup-look") ?? "{}") }; } catch { return { color: "blue", dark: false, shade: "charcoal" }; } };

function App() {
  const [away, setAway] = useState<{ boot?: string } | null>(null), boot = useRef<string>(undefined), app = useRef<HTMLDivElement>(null), [shown, setShown] = useState<Shown | null>(null), [vars, setVars] = useState("");
  const [me, setMe] = useState<Me | null | undefined>(undefined), [rows, setRows] = useState<ChatRow[]>([]), [bots, setBots] = useState<SideData | null>(null), [side, setSide] = useState(false), [note, setNote] = useState<{ text: string; undo?: () => void } | null>(null);
  const [pins, setPins] = useState<ArtifactRow[]>([]), gone = useGone(), before = useRef("/");
  const path = usePath(), ofBot = path.match(/^\/agents\/([^/]+)\/settings(?=\/|$)/)?.[1], setting = Boolean(ofBot) || /^\/settings(?=\/|$)/.test(path), [inner, setInner] = useState<Shown | null>(null);
  // Settings are a window over a page. The page under it stays as it was.
  const kept = before.current, home = ofBot === "me" ? "/" : `/agents/${ofBot}`, under = !setting ? path : !ofBot ? kept : (ofBot === "me" ? kept === "/" || /^\/(chat|agents\/me)\//.test(kept) : kept === home || kept.startsWith(`${home}/`)) ? kept : home;
  if (!setting) before.current = path;
  const chatId = under.match(/^\/chat\/([^/]+)$/)?.[1] ?? null;
  const loadMe = useCallback(() => { api<Me>("/me").then(setMe, (problem) => { if (problem.status === 401) { forgetAll(); setMe(null); } else if (problem.status >= 502) setAway((now) => now ?? {}); else { setNote({ text: problem.message }); setTimeout(loadMe, 3000); } }); }, []);
  const loadRows = useCallback(() => { const same = <T,>(set: (change: (old: T) => T) => void) => (value: T) => set((old) => keepSame(old, value)); api<ChatRow[]>("/chats").then(same(setRows), () => {}); api<SideData>("/side").then(same(setBots), () => {}); api<ArtifactRow[]>("/pins").then(same(setPins), () => {}); }, []);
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
    const open = () => { close(); heard = Date.now(); source = new EventSource("/api/events"); source.onerror = () => { if (source?.readyState === EventSource.CLOSED) loadMe(); }; source.onmessage = (event) => { heard = Date.now(); const data = JSON.parse(event.data); if (data.type === "ping") return; if (data.type === "updating") { close(); window.dispatchEvent(new Event("koup-away")); return; } if (data.type === "hello") { sawLook(data.look); boot.current = data.boot; } if (["chats", "hello", "artifact-share", "group"].includes(data.type)) loadRows(); window.dispatchEvent(new CustomEvent("koup-event", { detail: data })); }; };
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
  useEffect(() => { const hear = () => { for (const set of [setShown, setInner]) set((now) => now && "artifact" in now && gone(now.artifact.id) ? null : now); }; addEventListener("koup-gone", hear); return () => removeEventListener("koup-gone", hear); }, []);
  const closeViewer = useCallback(() => setShown(null), []);
  useEffect(() => { setInner(null); setSide(false); }, [path]);
  useEffect(() => { setShown(null); setRows((all) => all.some((row) => row.id === chatId && row.unread) ? all.map((row) => row.id === chatId ? { ...row, unread: false } : row) : all); }, [under]);
  const viewing = useMemo(() => ({ shown, open: setShown, look: vars, pins }), [shown, vars, pins]), inWindow = useMemo(() => ({ shown: inner, open: setInner, look: vars, pins }), [inner, vars, pins]);
  const skin = `app ${theme.dark ? "dark" : ""} ${shown ? "viewing" : ""}`, skinData = { "data-c": theme.color, "data-s": theme.shade, ref: app };
  const toastBox = <>{away && <Updating boot={away.boot} onBack={() => { setAway(null); loadMe(); window.dispatchEvent(new Event("koup-back")); }} />}<Asking />{note && <div className="toast" role="status" popover="manual" ref={raise}><span>{note.text}</span>{note.undo && <button onClick={() => { note.undo!(); setNote(null); }}>Undo</button>}</div>}</>;
  if (me === undefined) return <div className={skin} {...skinData}>{toastBox}</div>;
  if (me === null) return <div className={skin} {...skinData}><Login onDone={loadMe} />{toastBox}</div>;

  const burger = <button className="ic burger" aria-label="Open menu" onClick={() => setSide(true)}><Icon name="menu" /></button>;
  const top = (title: React.ReactNode, extra?: React.ReactNode) => <div className="top">{burger}<span className="t">{title}</span>{extra}</div>;
  // Going to a page closes the artifact, also when that page is open already.
  const to = (next: string) => { setShown(null); setSide(false); if (next !== path) go(next); };
  const logout = () => void attempt(async () => { await finishRemoving(); await api("/logout", "POST", {}); forgetAll(); setRows([]); setBots(null); setPins([]); setMe(null); go("/"); });
  const look = (patch: Partial<Me>) => { setMe({ ...me, ...patch }); void attempt(() => api("/me", "PATCH", patch)); };
  const [, kind, id, part, more] = under.split("/"), isBot = kind === "agents" && id && id !== "new" && part !== "other";
  return <Viewing.Provider value={viewing}><div className={skin} {...skinData} onClick={(event) => { if (side && !(event.target as Element).closest(".side,.burger")) setSide(false); }}>
    <Side me={me} side={bots} path={under} shut={!side} to={to} logout={logout} />
    <main className="main"><Safe reset={under} instead={<>{top("")}<Broken /></>}>{isBot && part === "chats" ? <OtherChats key={id} me={me} id={id === "me" ? undefined : id} menu={burger} /> : isBot && id !== "me" ? <BotSpace key={id} me={me} id={id} chat={part === "c" ? more : undefined} rows={rows} side={bots} menu={burger} />
      : kind === "groups" ? id === "new" || !id ? <>{top("")}<div className="page"><div className="col"><GroupEdit me={me} /></div></div></> : <GroupSpace key={id} me={me} id={id} edit={part === "edit"} menu={burger} />
      : kind === "agents" && id !== "me" ? <Agents me={me} path={under} top={top} /> : kind === "analytics" ? <>{top("")}<div className="page"><div className="wide">{me.role !== "user" ? <Analytics owner={me.role === "owner"} part={id} who={part} /> : <p className="small">This page is not open to you.</p>}</div></div></> : under === "/artifacts" ? <>{top("")}<div className="page"><div className="wide"><Library path="/artifacts" /></div></div></> : kind === "sessions" ? id ? <SessionView key={id} id={id} menu={burger} /> : <>{top("")}<SessionsPage /></> : under === "/schedules" ? <>{top("")}<SchedulePage /></>
      : <BotSpace key="my" me={me} chat={chatId ?? undefined} rows={rows} side={bots} menu={burger} />}</Safe></main>{shown && <Viewer shown={shown} look={vars} close={closeViewer} path={under} />}
    {setting && <Viewing.Provider value={inWindow}>{ofBot ? <BotSettings key={ofBot} me={me} id={ofBot} part={path.split("/")[4]} name={path.split("/")[5] && decodeURIComponent(path.split("/")[5]!)} look={look} close={() => go(under)} /> : <Settings me={me} path={path} look={look} close={() => go(under)} logout={logout} over={inner && <Viewer shown={inner} look={vars} close={() => setInner(null)} path={path} />} />}</Viewing.Provider>}{toastBox}</div></Viewing.Provider>;
}
function SchedulePage() {
  const { data, error, reload } = useLoad(() => api<Job[]>("/schedules"), [], "schedules");
  return <div className="page"><div className="col"><Head title="Schedules">Work your own bot does by itself. Ask for a new one in the chat, and the result comes back there.</Head>{error && <p className="err">{error}</p>}{data && <Schedules jobs={data} base="/schedules" reload={reload} openChat />}</div></div>;
}
createRoot(document.getElementById("root")!).render(<Safe reset="" instead={<Broken />}><App /></Safe>);
