import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { api, type ArtifactRef, type ArtifactRow } from "./api.ts";
import { attempt, changed, day, go, Head, Icon, isGone, More, pin, PinButton, removeLater, Rename, toast, useClose, useGone, useLoad } from "./ui.tsx";

export type Shown = { artifact: ArtifactRef } | { file: { url: string; name: string } };
/** What is open beside the page, how to open something else, and what this person pinned. */
export const Viewing = createContext<{ shown: Shown | null; open: (shown: Shown) => void; look: string; pins: ArtifactRow[] }>({ shown: null, open: () => {}, look: "", pins: [] });
export const renameArtifact = (id: string, title: string | null) => title === null ? Promise.resolve(true) : attempt(() => api(`/artifacts/${id}`, "PATCH", { title })).then((worked) => { if (worked) changed(); return worked; });
export const removeArtifact = (item: { id: string; title: string }, undone?: () => void) => removeLater(item.id, item.title, `/artifacts/${item.id}`, undone);
export const pinArtifact = (id: string, on: boolean) => void pin(id, on, ". You find it in the menu on the left");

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

/** A small live picture of an artifact. `tall` is how much of the 860 pixel wide page is shown at most. */
export function Shot({ item, version, tall, fit, className = "" }: { item: ArtifactRow; version: number; tall: number; fit?: boolean; className?: string }) {
  const box = useRef<HTMLSpanElement>(null), frame = useRef<HTMLIFrameElement>(null), [width, setWidth] = useState(0), [height, setHeight] = useState(tall), { look } = useContext(Viewing);
  useLayoutEffect(() => { const watch = new ResizeObserver(() => setWidth(box.current?.clientWidth ?? 0)); watch.observe(box.current!); return () => watch.disconnect(); }, []);
  useEffect(() => {
    if (!fit) return;
    const hear = (event: MessageEvent) => { if (frame.current && event.source === frame.current.contentWindow && Number(event.data?.koupHeight) > 0) setHeight(Math.max(160, Math.min(tall, Number(event.data.koupHeight)))); };
    addEventListener("message", hear); return () => removeEventListener("message", hear);
  }, [fit, tall]);
  const scale = width / WIDTH, page = item.mime === "text/html";
  return <span ref={box} className={`shot ${className}`} style={page ? { height: height * scale } : fit ? { maxHeight: 360 } : { height: tall * scale }}>
    {!page ? <img src={url({ id: item.id, version })} alt="" loading="lazy" style={fit ? { maxHeight: 360 } : undefined} />
      : width > 0 && look && <iframe ref={frame} title={item.title} src={`${url({ id: item.id, version })}?${look}`} sandbox="allow-scripts" scrolling="no" loading="lazy" tabIndex={-1} aria-hidden="true" style={{ height: tall, transform: `scale(${scale})` }} />}</span>;
}

export function ArtifactCard({ item, version, small }: { item: ArtifactRow; version: number; small?: boolean }) {
  const { shown, open, pins } = useContext(Viewing), [naming, setNaming] = useState(false), now = shown && "artifact" in shown && shown.artifact.id === item.id && shown.artifact.version === version;
  // Someone who only looks at another person's artifacts cannot pin or change them.
  const pinned = pins.some((one) => one.id === item.id), show = () => open({ artifact: { id: item.id, version } }), keep = () => pinArtifact(item.id, !pinned);
  return <article className={`art ${now ? "now" : ""}`}><button className="q-hit" aria-label={`Open ${item.title}`} onClick={show} /><Shot item={item} version={version} tall={small ? 520 : 470} fit={!small} />
    <div className="foot"><Icon name="art" /><span>{naming ? <Rename value={item.title} max={100} onDone={(title) => { setNaming(false); void renameArtifact(item.id, title); }} /> : <strong>{item.title}</strong>}<em>{kindName(item.kind)}{small ? `${item.bot ? ` · ${item.bot}` : ""} · ${when(item.at)}` : item.versions > 1 ? ` · Version ${version}` : ""}</em></span>
      {item.mine !== undefined && <><PinButton name={item.title} on={pinned} onClick={keep} /><More name={item.title} pinned={pinned} onPin={keep} onRename={item.mine ? () => setNaming(true) : undefined} onDelete={item.mine ? () => removeArtifact(item) : undefined}>
        <a className="row" href={`${url({ id: item.id, version })}?download=1`} download><Icon name="get" /><span>Download</span></a>{small && item.chatId && <button className="row" onClick={() => go(`/chat/${item.chatId}`)}><Icon name="chat" /><span>Go to chat</span></button>}</More></>}
      {!small && <button className="btn hide-p" onClick={show}>Open</button>}</div></article>;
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
  const { data, error, reload } = useLoad(() => api<ArtifactRow[]>(path), [path]), [query, setQuery] = useState(""), [kind, setKind] = useState(""), { pins } = useContext(Viewing);
  useGone();
  useEffect(() => {
    const hear = (event: Event) => { if (["artifact", "artifact-gone"].includes((event as CustomEvent).detail.type)) void reload(); };
    addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
  }, [reload]);
  const all = (data ?? []).filter((item) => !isGone(item.id)), kinds = [...new Set(all.map((item) => item.kind))].sort();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean), found = all.filter((item) => (!kind || item.kind === kind) && words.every((word) => `${item.title} ${item.kind} ${item.chatTitle ?? ""} ${item.bot ?? ""}`.toLowerCase().includes(word)));
  const pinned = (item: ArtifactRow) => pins.some((one) => one.id === item.id), group = (item: ArtifactRow) => pinned(item) ? "Pinned" : day(item.at), groups = ["Pinned", "Today", "Yesterday", "Last 7 days", "Older"];
  return <>{!person && <Head title="Artifacts">Charts, reports and pages your agent made, from all your chats and from the agents you use.</Head>}
    <div className="tools"><label className="find"><Icon name="search" /><input aria-label="Search artifacts" placeholder="Search artifacts and chats" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {kinds.length > 1 && <div className="chs">{["", ...kinds].map((item) => <button key={item} className={`ch ${kind === item ? "on" : ""}`} aria-pressed={kind === item} onClick={() => setKind(item)}>{item ? kindName(item) : "All"}<em>{item ? all.filter((one) => one.kind === item).length : all.length}</em></button>)}</div>}</div>
    {error && <p className="err">{error}</p>}
    {groups.map((title) => { const rows = found.filter((item) => group(item) === title); return rows.length > 0 && <section key={title}><div className="gh">{title}</div><div className="cards">{rows.map((item) => <ArtifactCard key={item.id} item={item} version={item.versions} small />)}</div></section>; })}
    {data && !found.length && <p className="small" style={{ padding: "22px 0" }}>{query || kind ? "No artifacts found." : person ? "No artifacts yet." : "Nothing here yet. Ask in a chat, for example “show my ad spend as a chart”."}</p>}</>;
}

/** The line between the chat and the viewer. Drag it, or use the arrow keys. A double click puts it back. */
function Grip({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const real = (grip: Element) => Math.round(grip.parentElement!.getBoundingClientRect().width);
  const keep = (next: number) => { onChange(next); try { localStorage.setItem("koup-view", String(next)); } catch { /* private window */ } };
  return <div className="grip" role="separator" aria-orientation="vertical" aria-label="Change the width" aria-valuenow={width || undefined} title="Drag to change the width" tabIndex={0}
    onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onChange(Math.max(320, Math.round(event.currentTarget.parentElement!.getBoundingClientRect().right - event.clientX))); }}
    onLostPointerCapture={(event) => keep(real(event.currentTarget))} onDoubleClick={() => keep(0)}
    onKeyDown={(event) => { const step = event.key === "ArrowLeft" ? 40 : event.key === "ArrowRight" ? -40 : 0; if (step) { event.preventDefault(); keep(Math.max(320, real(event.currentTarget) + step)); } }} />;
}

type Detail = { id: string; title: string; kind: string; mime: string; chatId: string | null; mine: boolean; shared: boolean; changed: boolean; versions: { version: number; at: number }[] };
export function Viewer({ shown, look, close, path }: { shown: Shown; look: string; close: () => void; path: string }) {
  const [width, setWidth] = useState(() => { try { return Number(localStorage.getItem("koup-view")) || 0; } catch { return 0; } }), [full, setFull] = useState(false), [broken, setBroken] = useState(""), [menu, setMenu] = useState(false), box = useRef<HTMLDivElement>(null), { open, pins } = useContext(Viewing), [naming, setNaming] = useState(false);
  const ref = "artifact" in shown ? shown.artifact : null, { data, error, reload } = useLoad(async () => ref ? api<Detail>(`/artifacts/${ref.id}`) : null, [ref?.id, ref?.version]);
  const [kept, setKept] = useState<Detail | null>(null);
  useEffect(() => { if (data) { setKept(data); setChanged(data.changed); } }, [data]);
  useEffect(() => { setNaming(false); addEventListener("koup-rows", reload); return () => removeEventListener("koup-rows", reload); }, [reload]);
  const frame = useRef<HTMLIFrameElement>(null), [changed, setChanged] = useState(false), [fresh, setFresh] = useState(0);
  // What the page sends: the person's entries, and buttons that talk to the agent.
  const waiting = useRef<{ id: string; timer: Timer; body: object } | null>(null);
  const keep = async () => { const now = waiting.current; waiting.current = null; if (now) { clearTimeout(now.timer); await attempt(() => api(`/artifacts/${now.id}/saved`, "PUT", now.body)); } };
  useEffect(() => {
    if (!ref || !kept?.mine || kept.id !== ref.id) return;
    const hear = (event: MessageEvent) => {
      const said = event.data;
      if (!frame.current || event.source !== frame.current.contentWindow || !said?.koup) return;
      if (said.koup === "save") {
        clearTimeout(waiting.current?.timer);
        waiting.current = { id: ref.id, timer: setTimeout(() => void keep(), 400), body: { saved: said.saved, was: said.was } };
        setChanged(Object.keys(said.saved ?? {}).length > 0);
      }
      // A page cannot start the agent by itself: there must have been a real click a moment ago, inside the page and not on the card that opened it.
      if ((said.koup === "ask" || said.koup === "tell") && navigator.userActivation?.isActive !== false && document.activeElement === frame.current) {
        void attempt(async () => {
          await keep();
          const { chatId } = await api(`/artifacts/${ref.id}/say`, "POST", { kind: said.koup, text: said.text, data: said.data });
          toast(said.koup === "tell" ? "Noted. The agent sees it with your next message." : path === `/chat/${chatId}` ? "Sent to the agent." : "Sent to the agent. The answer comes in this artifact's chat.");
          setKept((now) => now && now.id === ref.id ? { ...now, chatId } : now);
        });
      }
    };
    addEventListener("message", hear); addEventListener("pagehide", keep);
    return () => { removeEventListener("message", hear); removeEventListener("pagehide", keep); void keep(); };
  }, [ref?.id, kept?.id, kept?.mine, path]);
  // A tab that was hidden may have missed a new version.
  useEffect(() => {
    const hear = (event: Event) => { if ((event as CustomEvent).detail.type !== "hello" || !ref || kept?.id !== ref.id || kept.versions[0]?.version !== ref.version) return;
      api<Detail>(`/artifacts/${ref.id}`).then((now) => { if (now.versions[0]!.version > ref.version) open({ artifact: { id: ref.id, version: now.versions[0]!.version } }); }, () => {}); };
    addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
  }, [ref?.id, ref?.version, kept, open]);
  useClose(menu, box, () => setMenu(false));
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector(".menu")) close(); }; addEventListener("keydown", key); return () => removeEventListener("keydown", key); }, [close]);
  const bar = (title: React.ReactNode, note: string, buttons?: React.ReactNode) => <div className="vh"><div className="n">{typeof title === "string" ? <b>{title}</b> : title}<span className="small">{note}</span></div>{buttons}
    <button className="ic full-b" aria-label={full ? "Smaller" : "Full screen"} title={full ? "Smaller" : "Full screen"} onClick={() => setFull(!full)}><Icon name="full" /></button><button className="ic" aria-label="Close" title="Close" onClick={close}><Icon name="x" /></button></div>;
  const wrap = (label: string, inside: React.ReactNode) => <section className={`view ${full ? "full" : ""}`} style={width ? { "--w": `${width}px` } as CSSProperties : undefined} aria-label={label}><Grip width={width} onChange={setWidth} />{inside}</section>;
  if (!ref) {
    const { file } = shown as Extract<Shown, { file: unknown }>;
    return wrap("File", <>{bar(file.name, isVideo(file.name) ? "Video" : "Photo", <a className="ic" href={file.url} download={file.name} aria-label="Download" title="Download"><Icon name="get" /></a>)}<div className="vb">{broken === file.url ? <p className="small" style={{ padding: 24, textAlign: "center" }}>This browser cannot play this video. You can download it instead.</p> : isVideo(file.name) ? <video src={file.url} controls playsInline onError={() => setBroken(file.url)} /> : <img src={file.url} alt={file.name} />}</div></>);
  }
  const item = kept?.id === ref.id ? kept : null;
  if (error) return wrap("Artifact", <>{bar("Artifact", "")}<p className="err" style={{ padding: 18 }}>{error}</p></>);
  const pinned = pins.some((one) => one.id === ref.id), keepIt = () => pinArtifact(ref.id, !pinned), seen = item && (item.mine || item.shared);
  const remove = () => { close(); removeArtifact(item!, () => open({ artifact: ref })); };
  const reset = () => { if (!confirm("Put back the original numbers? What you typed in this artifact is removed.")) return; clearTimeout(waiting.current?.timer); waiting.current = null; void attempt(() => api(`/artifacts/${ref.id}/saved`, "DELETE")).then((worked) => { if (worked) { setChanged(false); setFresh((now) => now + 1); } }); };
  const name = !item ? "" : naming ? <Rename value={item.title} max={100} onDone={(title) => { setNaming(false); void renameArtifact(item.id, title); }} /> : item.mine ? <button className="q-title" title="Click to rename" onClick={() => setNaming(true)}>{item.title}</button> : item.title;
  return wrap("Artifact", <>{bar(name, item ? kindName(item.kind) : "", item && <>
    {item.versions.length > 1 && <div ref={box}><button className="ver" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}>Version {ref.version}<Icon name="down" /></button>
      {menu && <div className="menu" style={{ right: 60, top: 46, width: 220, maxHeight: 360, overflow: "auto" }}>{item.versions.map(({ version, at }, i) => <button key={version} className="row" onClick={() => { setMenu(false); open({ artifact: { id: ref.id, version } }); }}><span>Version {version}<small>{i ? "" : "Newest · "}{new Date(at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small></span>{version === ref.version && <Icon name="check" />}</button>)}</div>}</div>}
    {item.mine && changed && <button className="ver" title="Put back the original numbers" onClick={reset}>Reset</button>}
    {item.chatId && path !== `/chat/${item.chatId}` && <button className="ic" aria-label="Go to chat" title="Go to chat" onClick={() => go(`/chat/${item.chatId}`)}><Icon name="chat" /></button>}
    {seen && <PinButton name={item.title} on={pinned} onClick={keepIt} />}
    <More name={item.title} pinned={pinned} onPin={seen ? keepIt : undefined} onRename={item.mine ? () => setNaming(true) : undefined} onDelete={item.mine ? remove : undefined}><a className="row" href={`${url(ref)}?download=1`} download><Icon name="get" /><span>Download</span></a></More></>)}
    <div className="vb">{item && (item.mime === "text/html" ? <iframe ref={frame} key={`${ref.id}${ref.version}${look}${fresh}`} title={item.title} src={`${url(ref)}?${look}`} sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads" /> : <img src={url(ref)} alt={item.title} />)}</div></>);
}
