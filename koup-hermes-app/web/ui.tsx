import { Component, useId, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "./api.ts";

const PATHS = {side:"M4 5h16v14H4zM14.500 5v14", grid:"M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6M14 17h6", ring:"M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", pause:"M9 6v12M15 6v12", tune:"M4 7h9M17 7h3M4 17h3M11 17h9M13 5v4M7 15v4", bars:"M5 20V11M12 20V4M19 20v-6", pen:"M5 19l1-4L16 5l3 3L9 18zM14 7l3 3", again:"M19 12a7 7 0 1 1-2-5M17 3v4h-4", copy:"M9 9h11v11H9zM5 15H4V4h11v1", bot:"M5 8h14v11H5zM12 8V4M9 4h6M9 12.5v1.5M15 12.5v1.5M2.5 12v4M21.5 12v4", brain:"M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V6a3 3 0 0 0-3-2zM12 6a3 3 0 0 1 6 1 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1", spark:"M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z", plug:"M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4", half:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h7M12 13h8", lock:"M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3", people:"M9 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 5", next:"M9 6l6 6-6 6", plus:"M12 5v14M5 12h14", search:"M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4", clock:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2", gear:"M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", up:"M12 19V5M6 11l6-6 6 6", down:"M6 9l6 6 6-6", check:"M5 12l5 5 9-10", menu:"M4 7h16M4 12h16M4 17h16", x:"M6 6l12 12M18 6L6 18", art:"M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z", image:"M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9h.01", video:"M3 6h12v12H3zM15 10l6-3v10l-6-3", file:"M6 3h8l4 4v14H6zM14 3v4h4", play:"M8 5l11 7-11 7z", get:"M12 4v11M7 11l5 5 5-5M5 20h14", back:"M15 6l-6 6 6 6", me:"M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0", face:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 10v1M15 10v1M8 15c2 2 6 2 8 0", share:"M12 15V4M8 8l4-4 4 4M5 13v7h14v-7", full:"M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", chat:"M4 5h16v11H10l-5 4v-4H4z", trash:"M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", out: "M14 4h5v16h-5M4 12h11M11 8l4 4-4 4", stop: "M7 7h10v10H7z" };
export type IconName = keyof typeof PATHS;
export const Icon = ({ name }: { name: IconName }) => <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
export const Switch = ({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) =>
  <button type="button" className={`sw ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}><i /></button>;
/** What is missing in a form is said in Koup's own words, not in a bubble of the browser. */
if (typeof window !== "undefined") window.addEventListener("invalid", (event) => {
  event.preventDefault();
  const field = event.target as HTMLInputElement, form = field.form;
  if (form?.querySelector(":invalid") !== field) return;
  const name = (field.getAttribute("aria-label") ?? field.labels?.[0]?.firstChild?.textContent ?? "").trim(), { validity } = field;
  field.focus(); field.classList.add("miss"); field.addEventListener("input", () => field.classList.remove("miss"), { once: true });
  toast(validity.valueMissing ? `Please fill in${name ? `: ${name}` : " this field"}` : validity.tooShort ? `${name || "This"} needs at least ${field.minLength} characters.` : validity.typeMismatch && field.type === "email" ? "Please write a full email address." : `Please check${name ? `: ${name}` : " this field"}`);
}, true);
/** Asks for a yes in a window of Koup's own. */
export const ask = (text: string, yes = "Delete") => new Promise<boolean>((answer) => window.dispatchEvent(new CustomEvent("koup-ask", { detail: { text, yes, answer } })));

/** Koup's own selector. It works with the mouse, a finger and the keyboard, like the one of the browser. With `name` it belongs to a form. */
export function Pick({ label, value, options, onChange, name, className = "" }: { label: string; value: string; options: (readonly [string, string])[]; onChange: (value: string) => void; name?: string; className?: string }) {
  const [spot, setSpot] = useState<{ left: number; width: number; top?: number; bottom?: number; max: number } | null>(null), [at, setAt] = useState(0), box = useRef<HTMLSpanElement>(null), list = useRef<HTMLSpanElement>(null), id = useId(), typed = useRef({ text: "", when: 0 });
  const now = Math.max(0, options.findIndex(([key]) => key === value)), open = Boolean(spot), shut = () => setSpot(null);
  const show = () => {
    const place = box.current!.getBoundingClientRect(), below = innerHeight - place.bottom - 14, above = place.top - 14, up = below < Math.min(300, options.length * 36 + 14) && above > below, width = Math.max(place.width, 150);
    setAt(now); setSpot({ left: Math.max(8, Math.min(place.left, innerWidth - width - 8)), width, max: Math.min(320, up ? above : below), ...(up ? { bottom: innerHeight - place.top + 5 } : { top: place.bottom + 5 }) });
  };
  const choose = (key: string) => { shut(); if (key !== value) onChange(key); };
  useClose(open, box, shut);
  useEffect(() => {
    if (!open) return;
    const moved = (event: Event) => { if (event.type === "resize" || !list.current?.contains(event.target as Node)) shut(); };
    addEventListener("scroll", moved, true); addEventListener("resize", moved); return () => { removeEventListener("scroll", moved, true); removeEventListener("resize", moved); };
  }, [open]);
  useEffect(() => { if (open) list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [open, at]);
  const key = (event: React.KeyboardEvent) => {
    const step = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: options.length - 1 }[event.key];
    if (event.key === "Tab") return shut();
    if (event.key === "Escape") { if (open) { event.preventDefault(); event.stopPropagation(); shut(); } return; }
    if (step !== undefined) { event.preventDefault(); return open ? setAt(Math.max(0, Math.min(options.length - 1, step))) : show(); }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); return open ? choose(options[at]![0]) : show(); }
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    // Typing the first letters goes to the fitting line.
    typed.current = { text: (Date.now() - typed.current.when < 700 ? typed.current.text : "") + event.key.toLowerCase(), when: Date.now() };
    const found = options.findIndex(([, text]) => text.toLowerCase().startsWith(typed.current.text));
    if (found >= 0) { if (!open) show(); setAt(found); }
  };
  return <span ref={box} className={`pk ${className}`}>{name && <input type="hidden" name={name} value={value} />}
    <button type="button" className="pick" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open ? `${id}-${at}` : undefined} onClick={() => open ? shut() : show()} onKeyDown={key}><span>{options[now]?.[1] ?? ""}</span><Icon name="down" /></button>
    {spot && <span ref={list} id={id} role="listbox" aria-label={label} className="menu pk-m" style={{ left: spot.left, top: spot.top, bottom: spot.bottom, minWidth: spot.width, maxHeight: spot.max }}>{options.map(([key, text], i) => <span key={key} id={`${id}-${i}`} role="option" aria-selected={key === value} className={`row ${i === at ? "at" : ""}`} onMouseEnter={() => setAt(i)} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.preventDefault(); event.stopPropagation(); choose(key); }}><span>{text}</span>{key === value && <Icon name="check" />}</span>)}</span>}</span>;
}
export const Head = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => <div className="sh"><div><h1>{title}</h1><p className="small">{children}</p></div>{action}</div>;
export const Tile = ({ children }: { children: ReactNode }) => <span className="tile">{children}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="panel"><p className="small" style={{ padding: "18px 16px" }}>{children}</p></div>;

/** Set when Koup has newer screens than this tab. The next page is then loaded fresh, so nothing that is being written gets lost. */
let old = false, look = "";
export const sawLook = (now: string) => { if (look && now !== look) old = true; look = now; };
export function go(path: string) { if (old) return location.assign(path); history.pushState(null, "", path); window.dispatchEvent(new PopStateEvent("popstate")); }
/** Old links used /bots. */
const here = () => location.pathname.replace(/^\/bots(?=\/|$)/, "/agents");
/** The chat that is open now, a person's own or one with an agent. */
/** The one chat with an agent has no address of its own, so the page that shows it says here which one it is. */
export const mainOpen: { id: string | null } = { id: null };
export const openChat = () => mainOpen.id ?? location.pathname.match(/^(?:\/agents\/[^/]+\/c|\/chat)\/([^/]+)$/)?.[1];
export function usePath() {
  const [path, setPath] = useState(here());
  useEffect(() => { const update = () => setPath(here()); addEventListener("popstate", update); return () => removeEventListener("popstate", update); }, []);
  return path;
}
/** What screens showed last. An opened screen shows this at once and loads the newest behind it. It is only in this tab and is emptied at logout. */
const seen = new Map<string, unknown>();
export const recall = <T,>(name: string) => (seen.get(name) ?? null) as T | null;
export function remember(name: string, value: unknown) { seen.delete(name); seen.set(name, value); if (seen.size > 60) seen.delete(seen.keys().next().value!); }
export const forgetAll = () => { seen.clear(); drafts.clear(); draft.text = ""; draft.about = null; tellDrafts(); try { sessionStorage.removeItem(DRAFTS); } catch { /* private window */ } };

/** What is written but not sent yet, one for each place where one can write. It is only in this tab. The text also survives a new load of the page. */
export type DraftFile = { key: string; name: string; url: string; size: string; path: string | null };
export type Draft = { text: string; files: DraftFile[] };
const DRAFTS = "koup-drafts", NOTHING: Draft = { text: "", files: [] }, drafts = new Map<string, Draft>(), hearing = new Set<() => void>(), tellDrafts = () => hearing.forEach((hear) => hear());
export const draftOf = (place: string) => drafts.get(place) ?? NOTHING;
export function setDraft(place: string, change: (old: Draft) => Partial<Draft>) {
  const next = { ...draftOf(place), ...change(draftOf(place)) };
  if (next.text || next.files.length) drafts.set(place, next); else drafts.delete(place);
  tellDrafts();
}
const hearDrafts = (hear: () => void) => { hearing.add(hear); return () => void hearing.delete(hear); };
export const useDraft = (place: string) => useSyncExternalStore(hearDrafts, () => draftOf(place));
if (typeof window !== "undefined") {
  try { for (const [place, text] of JSON.parse(sessionStorage.getItem(DRAFTS) ?? "[]") as [string, string][]) drafts.set(place, { text, files: [] }); } catch { /* private window */ }
  window.addEventListener("pagehide", () => { try { sessionStorage.setItem(DRAFTS, JSON.stringify([...drafts].flatMap(([place, { text }]) => text ? [[place, text]] : []))); } catch { /* private window */ } });
}

/** One broken part must not take the whole screen away. `reset` is what the part shows; something else there is tried again. */
export class Safe extends Component<{ reset: string; instead: ReactNode; children: ReactNode }, { broken: string | null }> {
  override state = { broken: null as string | null };
  static getDerivedStateFromProps(props: { reset: string }, state: { broken: string | null }) { return state.broken !== null && state.broken !== "" && state.broken !== `at ${props.reset}` ? { broken: null } : null; }
  static getDerivedStateFromError() { return { broken: "" }; }
  override componentDidCatch(error: unknown) { console.error(error); this.setState({ broken: `at ${this.props.reset}` }); }
  override render() { return this.state.broken === null ? this.props.children : this.props.instead; }
}
export const Broken = () => <div className="page"><div className="col"><p className="err" role="alert">Something went wrong on this page.</p><button className="btn" onClick={() => location.reload()}><Icon name="again" />Load again</button></div></div>;
/** Keeps every part that did not change as the same object, so React does not draw it again. */
export function keepSame<T>(old: unknown, now: T): T {
  if (old === now || !old || !now || typeof old !== "object" || typeof now !== "object" || Array.isArray(old) !== Array.isArray(now)) return now;
  const before = old as Record<string, unknown>, next = now as Record<string, unknown>, keys = Object.keys(next);
  // Things in a list are found by their id, because something before them may be new.
  const ids = Array.isArray(old) ? new Map(old.map((item) => [item?.id, item])) : null;
  let equal = keys.length === Object.keys(before).length;
  for (const key of keys) { const value = next[key] as any; next[key] = keepSame(ids && value?.id !== undefined ? ids.get(value.id) : before[key], value); if (next[key] !== before[key]) equal = false; }
  return equal ? old as T : now;
}
/** Loads data for a page and lets the page reload it after a change. With a name, the page shows at once what it showed last time. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], name = "") {
  const [data, setData] = useState<T | null>(() => name ? recall<T>(name) : null), [error, setError] = useState(""), first = useRef(true);
  const take = (value: T) => { if (name) remember(name, value); setData((old) => keepSame(old, value)); setError(""); };
  const reload = useCallback(async () => { try { take(await load()); } catch (problem) { setError((problem as Error).message); } }, deps);
  useLayoutEffect(() => { let current = true; if (!first.current) setData(name ? recall<T>(name) : null); first.current = false; load().then((value) => { if (current) take(value); }, (problem) => current && setError(problem.message)); return () => { current = false; }; }, deps);
  return { data, error, reload };
}
/** Text for the message box of the next new chat. */
export const draft: { text: string; about: { id: string; title: string } | null } = { text: "", about: null };
export const toast = (text: string, undo?: () => void) => window.dispatchEvent(new CustomEvent("koup-toast", { detail: { text, undo } }));
/** Loads the menu on the left, the open chat and the artifacts again after a change. */
export function changed() {
  window.dispatchEvent(new Event("koup-rows")); window.dispatchEvent(new Event("koup-reload-chat"));
  window.dispatchEvent(new CustomEvent("koup-event", { detail: { type: "artifact-gone" } }));
}
/** Other computers in the Wi-Fi open Koup without https, and there the browser has no clipboard for pages. */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
  // In an open window only what is inside that window can be selected.
  const box = document.createElement("textarea"), place = document.querySelector("dialog:modal") ?? document.body; box.value = text; box.style.cssText = "position:fixed;opacity:0"; place.append(box); box.select(); const worked = document.execCommand("copy"); box.remove(); return worked;
}
export const pin = (id: string, on: boolean, where = "") => attempt(() => api("/pins", "PUT", { id, on })).then((worked) => { if (worked) { toast(on ? `Pinned${where}.` : "Unpinned."); changed(); } });

/** What was just deleted. It disappears at once, but is only really deleted when the time to undo it is over. */
export const UNDO_TIME = 6000;
const gone = new Set<string>(), waiting = new Map<string, () => Promise<void>>(), tellGone = () => window.dispatchEvent(new Event("koup-gone"));
export const isGone = (id: string) => gone.has(id);
/** Draws a screen again when something disappears or comes back. */
export function useGone() { const [, again] = useState(0); useEffect(() => { const hear = () => again((count) => count + 1); addEventListener("koup-gone", hear); return () => removeEventListener("koup-gone", hear); }, []); return isGone; }
export function removeLater(id: string, name: string, path: string, undone?: () => void) {
  if (gone.has(id)) return;
  const finish = async () => { clearTimeout(timer); if (!waiting.delete(id)) return; if (!await attempt(() => api(path, "DELETE"))) { gone.delete(id); tellGone(); } changed(); };
  const timer = setTimeout(() => void finish(), UNDO_TIME);
  gone.add(id); waiting.set(id, finish); tellGone();
  toast(`"${name}" is deleted.`, () => { if (!waiting.delete(id)) return; clearTimeout(timer); gone.delete(id); tellGone(); undone?.(); });
}
/** Finishes what still waits, before someone logs out or closes the page. */
export const finishRemoving = () => Promise.all([...waiting.values()].map((finish) => finish()));
if (typeof window !== "undefined") window.addEventListener("pagehide", () => void finishRemoving());
/** Runs a change, shows the problem if there is one, and says whether it worked. */
export async function attempt(work: () => Promise<unknown>) { try { await work(); return true; } catch (problem) { toast((problem as Error).message); return false; } }
/** Closes a menu on Escape or a click somewhere else. */
export function useClose(open: boolean, box: { current: HTMLElement | null }, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) close(); };
    addEventListener("mousedown", away); addEventListener("keydown", away);
    return () => { removeEventListener("mousedown", away); removeEventListener("keydown", away); };
  }, [open]);
}
export const day = (at: number) => { const start = new Date(); start.setHours(0, 0, 0, 0); const days = (start.getTime() - at) / 86_400_000; return days <= 0 ? "Today" : days <= 1 ? "Yesterday" : days <= 7 ? "Last 7 days" : "Older"; };

export const PinIcon = ({ on }: { on?: boolean }) => <svg className={`i q-pin ${on ? "on" : ""}`} viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-.7 6 3.2 3.5H6.5L9.7 10zM12 13.5V20" /></svg>;
export const PinButton = ({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) => <button className={`ic q-pb ${on ? "on" : ""}`} aria-label={`${on ? "Unpin" : "Pin"} ${name}`} title={on ? "Unpin" : "Pin"} aria-pressed={on} onClick={onClick}><PinIcon on={on} /></button>;
/** The "more" menu of a chat or an artifact. It is placed on the screen itself, so a scrolling list cannot cut it off. */
export function More({ name, pinned, onPin, onRename, onDelete, children }: { name: string; pinned?: boolean; onPin?: () => void; onRename?: () => void; onDelete?: () => void; children?: ReactNode }) {
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null), box = useRef<HTMLSpanElement>(null);
  useClose(Boolean(spot), box, () => setSpot(null));
  useEffect(() => { if (!spot) return; const close = () => setSpot(null); addEventListener("scroll", close, true); addEventListener("resize", close); return () => { removeEventListener("scroll", close, true); removeEventListener("resize", close); }; }, [spot]);
  const row = (icon: ReactNode, label: string, work?: () => void, red = "") => work && <button className={`row ${red}`} onClick={work}>{icon}<span>{label}</span></button>;
  return <span ref={box} className={`q-more ${spot ? "open" : ""}`}><button className="ic" aria-label={`More for ${name}`} title="More" aria-haspopup="true" aria-expanded={Boolean(spot)} onClick={(event) => { const place = event.currentTarget.getBoundingClientRect(); setSpot(spot ? null : { left: Math.max(8, Math.min(place.left, innerWidth - 198)), top: Math.max(8, Math.min(place.bottom + 4, innerHeight - 220)) }); }}><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12h.01M12 12h.01M18.5 12h.01" strokeWidth="3" /></svg></button>
    {spot && <div className="menu q-menu" style={spot} onClick={() => setSpot(null)}>{row(<PinIcon />, pinned ? "Unpin" : "Pin", onPin)}{row(<Icon name="pen" />, "Rename", onRename)}{children}{onDelete && <hr />}{row(<Icon name="trash" />, "Delete", onDelete, "q-red")}</div>}</span>;
}
/** A name that becomes a field. Enter or a click elsewhere saves it, Escape does not. */
export function Rename({ value, max = 60, onDone }: { value: string; max?: number; onDone: (value: string | null) => void }) {
  const stop = useRef(false);
  return <input className="q-ren" aria-label="New name" autoFocus defaultValue={value} maxLength={max} onFocus={(event) => event.target.select()}
    onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "Escape") { event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); stop.current = true; event.currentTarget.blur(); } if (event.key === "Enter") event.currentTarget.blur(); }}
    onBlur={(event) => { const text = event.target.value.trim(); onDone(stop.current || !text || text === value ? null : text); }} />;
}
