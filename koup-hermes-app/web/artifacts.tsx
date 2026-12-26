import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type ApiError, type ArtifactRef, type ArtifactRow } from "./api.ts";
import { fitPanels, Grip } from "./grip.tsx";
import { Share } from "./share.tsx";
import { attempt, changed, day, draft, go, Head, Icon, isGone, More, pin, PinButton, removeLater, Rename, toast, useClose, useGone, useLoad, openChat } from "./ui.tsx";

export type Shown = { artifact: ArtifactRef } | { file: { url: string; name: string } };
/** What is open beside the page, how to open something else, and what this person pinned. */
export const Viewing = createContext<{ shown: Shown | null; open: (shown: Shown) => void; look: string; pins: ArtifactRow[] }>({ shown: null, open: () => {}, look: "", pins: [] });
export const renameArtifact = (id: string, title: string | null) => title === null ? Promise.resolve(true) : attempt(() => api(`/artifacts/${id}`, "PATCH", { title })).then((worked) => { if (worked) changed(); return worked; });
export const removeArtifact = (item: { id: string; title: string }, undone?: () => void) => removeLater(item.id, item.title, `/artifacts/${item.id}`, undone);
export const pinArtifact = (id: string, on: boolean) => void pin(id, on, ". You find it on top of your artifacts");

export const isImage = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);
export const isVideo = (path: string) => /\.(mp4|m4v|mov|webm)$/i.test(path);
const url = (ref: ArtifactRef) => `/api/artifacts/${ref.id}/${ref.version}`;
export const kindName = (kind: string) => kind[0]!.toUpperCase() + kind.slice(1);
const WIDTH = 860;

/** The person's colours, for pages that use them. */
export function readLook(app: Element | null, dark: boolean) {
  if (!app) return "";
  const style = getComputedStyle(app);
  return new URLSearchParams([...["bg", "side", "fg", "mut", "line", "acc", "accfg"].map((name) => [name, style.getPropertyValue(`--${name}`).trim().replace("#", "")]), ...(dark ? [["dark", "1"]] : [])]).toString();
}

/** How tall each preview turned out, so a list that opens again does not jump. */
const heights = new Map<string, number>();
/** A small picture of an artifact. `tall` is how much of the 860 pixel wide page is shown at most. The page itself is loaded only when it is opened, or in a chat while its first picture is still being made. */
export function Shot({ item, version, tall, fit, className = "" }: { item: ArtifactRow; version: number; tall: number; fit?: boolean; className?: string }) {
  const name = `${item.id} ${version}`, box = useRef<HTMLSpanElement>(null), frame = useRef<HTMLIFrameElement>(null), [width, setWidth] = useState(0), { look } = useContext(Viewing), [height, setTall] = useState(() => fit ? Math.min(tall, heights.get(name) ?? tall) : tall);
  // "shown": the saved picture. "making": Koup is still taking it. "page": there is no picture, so the page itself is drawn.
  const [state, setState] = useState<"shown" | "making" | "page">("shown"), [tries, setTries] = useState(0);
  const setHeight = (next: number) => { const now = Math.max(160, Math.min(tall, next)); heights.set(name, now); setTall(now); };
  const page = item.mime === "text/html", picture = `${url({ id: item.id, version })}/picture?${look}`;
  useLayoutEffect(() => { const watch = new ResizeObserver(() => setWidth(box.current?.clientWidth ?? 0)); watch.observe(box.current!); return () => watch.disconnect(); }, []);
  useEffect(() => { setState("shown"); setTries(0); }, [picture]);
  useEffect(() => {
    if (!fit || state !== "page") return;
    const hear = (event: MessageEvent) => { if (frame.current && event.source === frame.current.contentWindow && Number(event.data?.koupHeight) > 0) setHeight(Number(event.data.koupHeight)); };
    addEventListener("message", hear); return () => removeEventListener("message", hear);
  }, [fit, tall, state]);
  useEffect(() => {
    if (state !== "making") return;
    let on = true; const timer = setInterval(() => void ask(), 2500);
    const ask = async () => { if (document.hidden) return; const { status } = await fetch(picture).catch(() => ({ status: 202 })); if (on && status !== 202) { setTries((now) => now + 1); setState(status === 200 ? "shown" : "page"); } };
    return () => { on = false; clearInterval(timer); };
  }, [state, picture]);
  const missing = async () => { const { status } = await fetch(picture).catch(() => ({ status: 404 })); setState(status === 200 && tries < 3 ? "shown" : status === 202 && !fit ? "making" : "page"); if (status === 200) setTries((now) => now + 1); };
  const scale = width / WIDTH;
  return <span ref={box} className={`shot ${className}`} style={page ? { height: height * scale } : fit ? { maxHeight: 360 } : { height: tall * scale }}>
    {!page ? <img src={url({ id: item.id, version })} alt="" loading="lazy" decoding="async" style={fit ? { maxHeight: 360 } : undefined} />
      : state === "making" ? <span className="shot-wait"><Icon name="art" /></span>
      : state === "shown" ? look && <img key={tries} className="shot-pic" src={picture} alt="" loading="lazy" decoding="async" onError={() => void missing()} onLoad={(event) => { if (fit) setHeight(event.currentTarget.naturalHeight * WIDTH / event.currentTarget.naturalWidth); }} />
      : width > 0 && look && <iframe ref={frame} title={item.title} src={`${url({ id: item.id, version })}?${look}`} sandbox="allow-scripts" scrolling="no" loading="lazy" tabIndex={-1} aria-hidden="true" style={{ height: tall, transform: `scale(${scale})` }} />}</span>;
}

export function ArtifactCard({ item, version, small }: { item: ArtifactRow; version: number; small?: boolean }) {
  const { shown, open, pins } = useContext(Viewing), [naming, setNaming] = useState(false), [sharing, setSharing] = useState(false), now = shown && "artifact" in shown && shown.artifact.id === item.id && shown.artifact.version === version;
  // Someone who only looks at another person's artifacts cannot pin or change them.
  const pinned = pins.some((one) => one.id === item.id), show = () => open({ artifact: { id: item.id, version } }), keep = () => pinArtifact(item.id, !pinned);
  return <article className={`art ${now ? "now" : ""}`}><button className="q-hit" aria-label={`Open ${item.title}`} onClick={show} /><Shot item={item} version={version} tall={small ? 520 : 470} fit={!small} />
    <div className="foot"><Icon name="art" /><span>{naming ? <Rename value={item.title} max={100} onDone={(title) => { setNaming(false); void renameArtifact(item.id, title); }} /> : <strong>{item.title}</strong>}<em>{kindName(item.kind)}{small ? `${item.bot ? ` · ${item.bot}` : item.from ? ` · from ${item.from}` : ""} · ${when(item.at)}` : item.versions > 1 ? ` · Version ${version}` : ""}</em></span>
      {item.mine !== undefined && <><PinButton name={item.title} on={pinned} onClick={keep} /><More name={item.title} pinned={pinned} onPin={keep} onRename={item.mine ? () => setNaming(true) : undefined} onDelete={item.mine ? () => removeArtifact(item) : undefined}>
        {item.canShare && <button className="row" onClick={() => setSharing(true)}><Icon name="share" /><span>Share</span></button>}<a className="row" href={`${url({ id: item.id, version })}?download=1`} download><Icon name="get" /><span>Download</span></a>{small && item.chatId && <button className="row" onClick={() => go(`/chat/${item.chatId}`)}><Icon name="chat" /><span>Go to chat</span></button>}</More></>}
      {!small && <button className="btn hide-p" onClick={show}>Open</button>}</div>{sharing && <Share id={item.id} title={item.title} close={() => setSharing(false)} />}</article>;
}
const when = (at: number) => new Date(at).toLocaleString([], day(at) === "Today" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" });

/** The artifacts of one answer. */
export function Made({ refs, rows }: { refs?: ArtifactRef[]; rows: ArtifactRow[] }) {
  useGone();
  return <>{refs?.map((ref) => { const item = rows.find((row) => row.id === ref.id && !isGone(row.id)); return item ? <ArtifactCard key={ref.id} item={item} version={ref.version} /> : <p key={ref.id} className="small gone">This artifact was deleted.</p>; })}</>;
}

/** The small card at the top of a chat. */
export function ChatArtifacts({ rows: all }: { rows: ArtifactRow[] }) {
  useGone();
  const rows = all.filter((row) => !isGone(row.id));
  const [menu, setMenu] = useState(false), box = useRef<HTMLDivElement>(null), { open } = useContext(Viewing);
  useClose(menu, box, () => setMenu(false));
  if (!rows.length) return null;
  return <div ref={box}><button className="pill" aria-haspopup="true" aria-expanded={menu} aria-label={`Artifacts in this chat: ${rows.length}`} onClick={() => setMenu(!menu)}><Icon name="art" /><span className="w">Artifacts</span><b>{rows.length}</b></button>
    {menu && <div className="menu" style={{ right: 14, top: 48, width: 320, maxWidth: "calc(100% - 28px)", maxHeight: 430, overflow: "auto" }}><div className="small" style={{ padding: "5px 9px 6px" }}>In this chat</div>
      {rows.map((item) => <button key={item.id} className="row" style={{ minHeight: 54 }} onClick={() => { setMenu(false); open({ artifact: { id: item.id, version: item.versions } }); }}><Shot item={item} version={item.versions} tall={600} className="mini" /><span>{item.title}<small>{kindName(item.kind)} · {when(item.at)}{item.versions > 1 ? ` · ${item.versions} versions` : ""}</small></span></button>)}</div>}</div>;
}

export function Library({ path, person }: { path: string; person?: string }) {
  const { data, error, reload } = useLoad(() => api<ArtifactRow[]>(path), [path], `library ${path}`), [query, setQuery] = useState(""), [kind, setKind] = useState(""), { pins } = useContext(Viewing);
  useGone();
  useEffect(() => {
    const hear = (event: Event) => { if (["artifact", "artifact-gone", "artifact-share"].includes((event as CustomEvent).detail.type)) void reload(); };
    addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
  }, [reload]);
  const all = (data ?? []).filter((item) => !isGone(item.id)), kinds = [...new Set(all.map((item) => item.kind))].sort();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean), found = all.filter((item) => (!kind || item.kind === kind) && words.every((word) => `${item.title} ${item.kind} ${item.chatTitle ?? ""} ${item.bot ?? ""} ${item.from ?? ""}`.toLowerCase().includes(word)));
  const pinned = (item: ArtifactRow) => pins.some((one) => one.id === item.id), group = (item: ArtifactRow) => pinned(item) ? "Pinned" : day(item.at), groups = ["Pinned", "Today", "Yesterday", "Last 7 days", "Older"];
  return <>{!person && <Head title="Artifacts">Charts, reports and pages your bot made, from all your chats, from the bots you use, and what others shared with you.</Head>}
    <div className="tools"><label className="find"><Icon name="search" /><input aria-label="Search artifacts" placeholder="Search artifacts and chats" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {kinds.length > 1 && <div className="chs">{["", ...kinds].map((item) => <button key={item} className={`ch ${kind === item ? "on" : ""}`} aria-pressed={kind === item} onClick={() => setKind(item)}>{item ? kindName(item) : "All"}<em>{item ? all.filter((one) => one.kind === item).length : all.length}</em></button>)}</div>}</div>
    {error && <p className="err">{error}</p>}
    {groups.map((title) => { const rows = found.filter((item) => group(item) === title); return rows.length > 0 && <section key={title}><div className="gh">{title}</div><div className="cards">{rows.map((item) => <ArtifactCard key={item.id} item={item} version={item.versions} small />)}</div></section>; })}
    {data && !found.length && <p className="small" style={{ padding: "22px 0" }}>{query || kind ? "No artifacts found." : person ? "No artifacts yet." : "Nothing here yet. Ask in a chat, for example “show my ad spend as a chart”."}</p>}</>;
}

/** What was typed and is not saved yet: new entries, what the page itself had there, and entries that are gone. */
type Typed = { set: Record<string, unknown>; was: Record<string, unknown>; drop: string[] };
function join(old: Typed, next: Typed): Typed {
  const set = { ...old.set }, was = { ...old.was };
  for (const key of [...next.drop, ...Object.keys(next.set)]) { delete set[key]; delete was[key]; }
  return { set: { ...set, ...next.set }, was: { ...was, ...next.was }, drop: [...new Set([...old.drop.filter((key) => !(key in next.set)), ...next.drop])] };
}
type Detail = { id: string; title: string; kind: string; mime: string; chatId: string | null; mine: boolean; shared: boolean; changed: boolean; versions: { version: number; at: number; by: string | null }[]; chats: { id: string; bot: string | null }[]; level: "view" | "edit" | null; canShare: boolean; maker: string; sharedWith: number; items: object[]; history: { at: number; version: number | null; item: string | null; status: string; person: string; what: string }[] };
const ENDED: Record<string, string> = { done: "Done", declined: "Said no", failed: "Did not work", blocked: "Blocked", unsure: "Please check", edit: "" };
export function Viewer({ shown, look, close, path }: { shown: Shown; look: string; close: () => void; path: string }) {
  const [full, setFull] = useState(false), [broken, setBroken] = useState(""), [menu, setMenu] = useState(false), box = useRef<HTMLDivElement>(null), { open, pins } = useContext(Viewing), [naming, setNaming] = useState(false), [sharing, setSharing] = useState(false);
  const ref = "artifact" in shown ? shown.artifact : null, { data, error, reload } = useLoad(async () => ref ? api<Detail>(`/artifacts/${ref.id}`) : null, [ref?.id, ref?.version], ref ? `artifact ${ref.id}` : "");
  const [kept, setKept] = useState<Detail | null>(null);
  useEffect(() => { if (data) setKept(data); }, [data]);
  useEffect(() => { setNaming(false); addEventListener("koup-rows", reload); return () => removeEventListener("koup-rows", reload); }, [reload]);
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => { fitPanels(); return () => { requestAnimationFrame(fitPanels); }; }, [full]);
  // The version the frame was loaded with, and the one it shows now. They differ after new numbers were put into the open page.
  const skin = look, [page, setPage] = useState({ id: "", from: 0, now: 0, skin: "", n: 0 }), spot = useRef({ x: 0, y: 0 }), shows = useRef<(() => void) | null>(null);
  if (ref && (page.id !== ref.id || page.skin !== skin)) setPage({ id: ref.id, from: ref.version, now: ref.version, skin, n: 0 });
  useEffect(() => { spot.current = { x: 0, y: 0 }; }, [ref?.id]);
  useEffect(() => {
    if (!ref || page.id !== ref.id || page.now === ref.version) return;
    let on = true; const { id, version } = ref, load = () => { if (on) setPage((old) => ({ ...old, from: version, now: version })); };
    void (async () => {
      const next = await api<{ same: boolean; data?: unknown }>(`/artifacts/${id}/${version}/data?from=${page.now}`).catch(() => ({ same: false, data: undefined }));
      if (!on) return;
      // What the person typed a moment ago is saved first, so it is not lost when the page loads again.
      await keep();
      const worked = next.same && await new Promise<boolean>((done) => { shows.current = () => done(true); setTimeout(() => done(false), 700); frame.current?.contentWindow?.postMessage({ koup: "data", data: next.data }, "*"); });
      if (!on) return;
      if (worked) setPage((old) => ({ ...old, now: version })); else load();
    })();
    return () => { on = false; };
  }, [ref?.id, ref?.version, page]);
  // What the page sends: the person's entries, and buttons that talk to the agent.
  const waiting = useRef<{ id: string; timer: Timer; body: Typed } | null>(null), sending = useRef(0), missed = useRef(false), showing = useRef(""), stale = useRef(false);
  showing.current = ref?.id ?? "";
  const keep = async () => {
    const now = waiting.current; waiting.current = null;
    if (!now) return;
    clearTimeout(now.timer); sending.current++;
    try { await api(`/artifacts/${now.id}/saved`, "PUT", now.body); }
    catch (error) {
      toast((error as Error).message);
      // Without a connection it is tried again, together with what was typed meanwhile.
      const next = waiting.current as typeof now | null, { status } = error as ApiError;
      if (showing.current === now.id && (!status || status >= 500)) { clearTimeout(next?.timer); waiting.current = { id: now.id, timer: setTimeout(() => void keep(), 5000), body: next ? join(now.body, next.body) : now.body }; }
    }
    finally { sending.current--; }
    if (missed.current) void pull();
  };
  const again = () => { stale.current = false; setPage((old) => ({ ...old, from: old.now, n: old.n + 1 })); };
  useEffect(() => { const back = () => { if (stale.current) again(); }; addEventListener("focus", back); return () => removeEventListener("focus", back); }, []);
  /** Gets what others typed into the page that is open. Own changes that are still on their way go first. */
  const pull = async () => {
    const id = showing.current;
    missed.current = true;
    if (!id || waiting.current || sending.current) return;
    missed.current = false;
    const now = await api<{ saved: object; was: object }>(`/artifacts/${id}/saved`).catch(() => null);
    if (waiting.current || sending.current) { missed.current = true; return; }
    if (now && showing.current === id) frame.current?.contentWindow?.postMessage({ koup: "saved", ...now }, "*");
  };
  useEffect(() => {
    const hear = ({ source, data: said }: MessageEvent) => { if (!frame.current || source !== frame.current.contentWindow || !said?.koup) return; if (said.koup === "shown") shows.current?.(); if (said.koup === "again") void pull();
      // Loading again would disturb someone who is working inside the page.
      if (said.koup === "stale") { if (document.activeElement === frame.current) stale.current = true; else again(); } if (said.koup === "place") spot.current = { x: Number(said.x) || 0, y: Number(said.y) || 0 }; };
    addEventListener("message", hear); return () => removeEventListener("message", hear);
  }, []);
  useEffect(() => {
    if (!ref || !kept?.level || kept.id !== ref.id) return;
    const hear = (event: MessageEvent) => {
      const said = event.data;
      if (!frame.current || event.source !== frame.current.contentWindow || !said?.koup) return;
      if (said.koup === "save" && kept.level === "edit") {
        clearTimeout(waiting.current?.timer);
        const next: Typed = { set: said.set, was: said.was, drop: said.drop }, before = waiting.current;
        waiting.current = { id: ref.id, timer: setTimeout(() => void keep(), 400), body: before?.id === ref.id ? join(before.body, next) : next };
      }
      // A page cannot start the agent by itself: there must have been a real click a moment ago, inside the page and not on the card that opened it.
      if ((said.koup === "ask" || said.koup === "tell") && navigator.userActivation?.isActive !== false && document.activeElement === frame.current) {
        void attempt(async () => {
          await keep();
          // The chat beside the artifact gets the message, not the one the artifact was first made in.
          const beside = openChat();
          const { chatId, bot, group } = await api(`/artifacts/${ref.id}/say`, "POST", { kind: said.koup, text: said.text, data: said.data, ...(beside ? { chat: beside } : {}) });
          toast(said.koup === "tell" ? "Noted. The bot sees it with your next message." : "Sent to the bot.");
          if (said.koup === "ask" && chatId !== beside) beyond(group ? `/groups/${group}` : bot ? `/agents/${bot}/c/${chatId}` : `/chat/${chatId}`);
        });
      }
    };
    addEventListener("message", hear); addEventListener("pagehide", keep);
    return () => { removeEventListener("message", hear); removeEventListener("pagehide", keep); void keep(); };
  }, [ref?.id, kept?.id, kept?.level, path]);
  /** Goes to another page and keeps the artifact open beside it. On a phone the artifact would cover the chat. */
  const beyond = (to: string) => { go(to); if (innerWidth > 900 && ref) setTimeout(() => open({ artifact: ref }), 60); };
  // The chat this artifact already belongs to. The one that is open stays, when it is one of them.
  const toChat = async () => {
    const { chats } = await api<Detail>(`/artifacts/${ref!.id}`).catch(() => kept!), here = openChat();
    const best = chats.find((chat) => chat.id === here) ?? chats[0];
    if (!best) return chatAbout();
    if (best.id !== here) beyond(best.bot ? `/agents/${best.bot}/c/${best.id}` : `/chat/${best.id}`);
    if (innerWidth <= 900) close();
    setTimeout(() => document.querySelector<HTMLElement>(".comp textarea")?.focus(), 400);
  };
  const chatAbout = () => { draft.about = { id: ref!.id, title: kept!.title }; beyond("/"); window.dispatchEvent(new Event("koup-about")); };
  // Someone did something with a suggestion. The open page shows it without loading again.
  useEffect(() => {
    const hear = (event: Event) => { const news = (event as CustomEvent).detail; if (ref && ((news.type === "artifact-saved" && news.id === ref.id) || news.type === "hello")) void pull(); if (news.type === "artifact-changes" && ref && news.id === ref.id) api<Detail>(`/artifacts/${ref.id}`).then((now) => { setKept(now); frame.current?.contentWindow?.postMessage({ koup: "items", items: now.items }, "*"); }, () => {}); };
    addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
  }, [ref?.id]);
  // A new version does not change the page someone is looking at. It shows the refresh button, also after a tab was hidden for a while.
  useEffect(() => {
    const hear = (event: Event) => { const news = (event as CustomEvent).detail; if (ref && (news.type === "hello" || (news.type === "artifact" && news.id === ref.id))) void reload(); };
    addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
  }, [ref?.id, reload]);
  useClose(menu, box, () => setMenu(false));
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector(".menu,dialog[open]:not(.win),.win:not(:has(.view))")) close(); }; addEventListener("keydown", key); return () => removeEventListener("keydown", key); }, [close]);
  const bar = (title: React.ReactNode, note: string, buttons?: React.ReactNode) => <div className="vh"><div className="n">{typeof title === "string" ? <b>{title}</b> : title}<span className="small">{note}</span></div>{buttons}
    <button className="ic full-b" aria-label={full ? "Smaller" : "Full screen"} title={full ? "Smaller" : "Full screen"} onClick={() => setFull(!full)}><Icon name="full" /></button><button className="ic" aria-label="Close" title="Close" onClick={close}><Icon name="x" /></button></div>;
  const wrap = (label: string, inside: React.ReactNode) => <section className={`view ${full ? "full" : ""}`} aria-label={label}><Grip panel="view" />{inside}</section>;
  if (!ref) {
    const { file } = shown as Extract<Shown, { file: unknown }>;
    return wrap("File", <>{bar(file.name, isVideo(file.name) ? "Video" : "Photo", <a className="ic" href={file.url} download={file.name} aria-label="Download" title="Download"><Icon name="get" /></a>)}<div className="vb">{broken === file.url ? <p className="small" style={{ padding: 24, textAlign: "center" }}>This browser cannot play this video. You can download it instead.</p> : isVideo(file.name) ? <video src={file.url} controls playsInline onError={() => setBroken(file.url)} /> : <img src={file.url} alt={file.name} />}</div></>);
  }
  const item = kept?.id === ref.id ? kept : null;
  if (error) return wrap("Artifact", <>{bar("Artifact", "")}<p className="err" style={{ padding: 18 }}>{error}</p></>);
  const newest = item?.versions[0]?.version ?? 0, pinned = pins.some((one) => one.id === ref.id), keepIt = () => pinArtifact(ref.id, !pinned), seen = item && (item.mine || item.shared);
  const remove = () => { close(); removeArtifact(item!, () => open({ artifact: ref })); };
  const name = !item ? "" : naming ? <Rename value={item.title} max={100} onDone={(title) => { setNaming(false); void renameArtifact(item.id, title); }} /> : item.mine ? <button className="q-title" title="Click to rename" onClick={() => setNaming(true)}>{item.title}</button> : item.title;
  return wrap("Artifact", <>{bar(name, item ? `${kindName(item.kind)}${item.mine ? "" : ` · ${item.maker}${item.level === "view" ? " · You can view" : ""}`} · Version ${ref.version}${newest > ref.version ? " (older)" : ""}` : "", item && <>
    {newest > ref.version && <button className="ic fresh" aria-label={`Show the newest version, ${newest}`} title={`Show the newest version, ${newest}`} onClick={() => open({ artifact: { id: ref.id, version: newest } })}><Icon name="again" /></button>}
    {item.history.length > 1 && <div ref={box}><button className="ver" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}>Changes<Icon name="down" /></button>
      {menu && <div className="menu past" style={{ right: 60, top: 46 }}>{item.history.map((one, i) => { const inside = <><span>{one.what}<small>{one.version ? `Version ${one.version} · ` : ""}{one.person}{ENDED[one.status] !== "" && ` · ${ENDED[one.status] ?? one.status}`} · {new Date(one.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small></span>{one.version === ref.version && <Icon name="check" />}</>;
        return one.version ? <button key={i} className="row" title={`Show version ${one.version}`} onClick={() => { setMenu(false); open({ artifact: { id: ref.id, version: one.version! } }); }}>{inside}</button> : <div key={i} className="row">{inside}</div>; })}</div>}</div>}
    {item.level && <button className="ver" title={item.chats.length ? "Go to the chat with this artifact" : "Start a chat about this"} onClick={() => void toChat()}><Icon name="chat" /><span className="hide-p">Chat</span></button>}
    {item.canShare && <button className="ic" aria-label="Share" title={item.sharedWith ? `Shared with ${item.sharedWith}` : "Share"} onClick={() => setSharing(true)}><Icon name="share" /></button>}
    {seen && <PinButton name={item.title} on={pinned} onClick={keepIt} />}
    <More name={item.title} pinned={pinned} onPin={seen ? keepIt : undefined} onRename={item.mine ? () => setNaming(true) : undefined} onDelete={item.mine ? remove : undefined}>{item.level && <button className="row" onClick={chatAbout}><Icon name="plus" /><span>New chat about this</span></button>}<a className="row" href={`${url(ref)}?download=1`} download><Icon name="get" /><span>Download</span></a></More></>)}{sharing && item && <Share id={item.id} title={item.title} close={() => { setSharing(false); void reload(); }} />}
    <div className="vb">{item && (item.mime === "text/html" ? <iframe ref={frame} key={`${page.id} ${page.from} ${page.skin} ${page.n}`} title={item.title} src={`${url({ id: page.id, version: page.from })}?${look}`} onLoad={() => { if (spot.current.y || spot.current.x) frame.current?.contentWindow?.postMessage({ koup: "place", ...spot.current }, "*"); }} sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads" /> : <img src={url(ref)} alt={item.title} />)}</div></>);
}
