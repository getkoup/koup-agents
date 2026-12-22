import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import type { Level } from "./api.ts";
import { Face } from "./face.tsx";
import { Pick, Icon, type IconName } from "./ui.tsx";

/** The small parts every settings page is made of. */
export const Title = ({ children, text, action }: { children: ReactNode; text: ReactNode; action?: ReactNode }) => <header className="pt"><div><h1>{children}</h1><p>{text}</p></div>{action}</header>;
export const Box = ({ title, text, children, action, className = "" }: { title?: string; text?: string; children?: ReactNode; action?: ReactNode; className?: string }) => <section className={`box ${className}`}>{title && <div className="bh"><div><h2>{title}</h2>{text && <p className="small">{text}</p>}</div>{action}</div>}{children}</section>;
export const Look = ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) => <label className="look"><Icon name="search" /><input aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} /></label>;
const TINTS = ["#3b74d8", "#8a4fb0", "#1f8a5c", "#c94f6d", "#e0732b", "#a8851a", "#2b8fa3"];
/** The same name always gets the same colour. */
const tint = (name: string) => ({ "--t": TINTS[[...name].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) >>> 0, 7) % TINTS.length] }) as CSSProperties;
export const Badge = ({ icon = "plug", name, big }: { icon?: IconName; name?: string; big?: boolean }) => <span className={`badge ${big ? "big" : ""}`} style={name ? tint(name) : undefined}><Icon name={icon} /></span>;
/** A person is a letter, an agent is its face. */
export const Pic = ({ name, face, big }: { name: string; face?: string; big?: boolean }) => <span className={`pic-w ${big ? "big" : ""}`} style={tint(name)}>{face ? <Face face={face} /> : name[0]}</span>;
export const Seg = ({ value, options, onChange, label }: { value: string | null; options: string[]; onChange: (value: string) => void; label: string }) => <div className="seg fit" role="group" aria-label={label}>{options.map((option) => <button key={option} className={value === option ? "on" : ""} aria-pressed={value === option} onClick={() => onChange(option)}>{option}</button>)}</div>;
/** A window over the page. It closes with Escape too. */
export function Pop({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current!.showModal(); box.current!.querySelector<HTMLElement>("[data-first]")?.focus(); }, []);
  return <dialog ref={box} className={`dlg ${wide ? "dlg-w" : ""}`} aria-label={title} onClose={(event) => { if (event.target === box.current) close(); }} onMouseDown={(event) => { if (event.target === box.current) close(); }}><div><div className="sh"><h1>{title}</h1><button className="ic" aria-label="Close" onClick={close}><Icon name="x" /></button></div>{children}</div></dialog>;
}
/** The window behind `ask`. There is one for the whole app. */
export function Asking() {
  const [now, setNow] = useState<{ text: string; yes: string; answer: (yes: boolean) => void } | null>(null);
  useEffect(() => { const hear = (event: Event) => setNow((old) => { old?.answer(false); return (event as CustomEvent).detail; }); addEventListener("koup-ask", hear); return () => removeEventListener("koup-ask", hear); }, []);
  if (!now) return null;
  const end = (yes: boolean) => { now.answer(yes); setNow(null); }, [title, ...more] = now.text.split(/(?<=\?) /);
  return <Pop title={title!} close={() => end(false)}>{more.length > 0 && <p className="small">{more.join(" ")}</p>}<div className="ask-b"><button className="btn" onClick={() => end(false)}>Cancel</button><button className="btn p" data-first onClick={() => end(true)}>{now.yes}</button></div></Pop>;
}
/** One line to type in, with its button. */
export function AddLine({ label, hint, button, value = "", onAdd, onCancel }: { label: string; hint?: string; button: string; value?: string; onAdd: (text: string) => Promise<boolean>; onCancel?: () => void }) {
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const form = event.currentTarget, text = String(new FormData(form).get("text")).trim(); if (text && await onAdd(text)) form.reset(); };
  return <form className="addl" onSubmit={submit}><input className="inp" name="text" aria-label={label} placeholder={hint} defaultValue={value} autoComplete="off" autoFocus={Boolean(onCancel)} /><button className="btn">{button}</button>{onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}</form>;
}

export const LEVELS: Record<Level, [string, string]> = { off: ["Off", "Cannot use this app"], read: ["Read only", "Looks things up, changes nothing"], ask: ["Asks first", "Every change needs a yes"], auto: ["By itself", "Makes changes without asking. Bots only"] };
export const levelFrom = (access?: { can_use?: number; can_change?: number }): Level => !access?.can_use ? "off" : (access.can_change ?? 0) >= 2 ? "auto" : access.can_change ? "ask" : "read";
export const LevelPick = ({ level, agent, label, onChange }: { level: Level; agent?: boolean; label: string; onChange: (level: Level) => void }) => <Pick className={`lvl ${level}`} label={label} value={level} options={(Object.keys(LEVELS) as Level[]).filter((one) => one !== "auto" || agent || level === "auto").map((one) => [one, LEVELS[one][0]] as const)} onChange={(next) => onChange(next as Level)} />;

/** One topic of settings: its name and its picture. */
export type SetItem = readonly [string, IconName];
/** The window of settings. A bot and Koup itself use the same one, over the page that is open. On a phone its menu is a page of its own. */
export function SetWindow({ label, head, groups, on, menu, title, pick, back, close, children, over }: { label: string; /** Above the menu. */ head: ReactNode; groups: (readonly [string, (readonly [string, SetItem])[]])[]; on: string; /** No topic is chosen yet. */ menu: boolean; title: string; pick: (key: string) => void; /** To the menu, on a phone. */ back: () => void; close: () => void; children: ReactNode; /** Lies over the window, like an opened artifact. */ over?: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null), body = useRef<HTMLDivElement>(null), inner = useRef(false);
  useEffect(() => {
    box.current!.showModal(); box.current!.focus();
    // Escape first closes what is open inside the window, and only then the window.
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") inner.current = Boolean(box.current!.querySelector(".drawer,.view,.menu")); };
    addEventListener("keydown", key, true); return () => removeEventListener("keydown", key, true);
  }, []);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [on]);
  // A field saves when it is left, so it is left first.
  const leave = () => { (document.activeElement as HTMLElement | null)?.blur(); close(); };
  return <dialog ref={box} tabIndex={-1} className={`win ${menu ? "on-menu" : ""}`} aria-label={label} onCancel={(event) => { if (event.target !== box.current) return; event.preventDefault(); if (!inner.current) leave(); inner.current = false; }} onClose={(event) => { if (event.target === box.current) close(); }} onMouseDown={(event) => { if (event.target === box.current) leave(); }}>
    <div className="win-in frame"><nav className="s-menu" aria-label={label}><div className="s-mh">{head}<button className="b-round win-x" aria-label="Close" onClick={leave}><Icon name="x" /></button></div>{groups.map(([name, items]) => <div key={name}>{name && <h3>{name}</h3>}{items.map(([key, [text, icon]]) => <button key={key} className={`row ${on === key ? "on" : ""}`} aria-current={on === key ? "page" : undefined} onClick={() => pick(key)}><Icon name={icon} /><span>{text}</span><Icon name="next" /></button>)}</div>)}</nav>
      <section className="win-b"><header><button className="b-round win-up" aria-label="All settings" onClick={back}><Icon name="back" /></button><h2>{title}</h2><button className="b-round" aria-label="Close settings" title="Close" onClick={leave}><Icon name="x" /></button></header><div className="body" ref={body}>{children}</div></section>{over}</div></dialog>;
}
