import { useState } from "react";
import { api, ROLES, type Me } from "./api.ts";
import { AddLine, Box, Pic, Pop } from "./parts.tsx";
import { Card, Field, Line, Oops } from "./settings.tsx";
import { attempt, Icon, toast, useLoad } from "./ui.tsx";

type Entry = { kind: "memory" | "user"; text: string };
type Memory = { entries: Entry[]; limits: Record<Entry["kind"], number> };

const KINDS = [["user", "About you", "Who you are and what you like.", "For example: I am away on Fridays"], ["memory", "Notes for work", "Facts it should not forget.", "For example: the gym pays in euros"]] as const;
/** What an agent knows, with everything to change it. */
export function MemoryBoxes({ path = "/memory", name = "memory", names, query = "" }: { path?: string; name?: string; names?: [string, string]; query?: string }) {
  const { data, error, reload } = useLoad(() => api<Memory>(path), [path], name), [editing, setEditing] = useState("");
  const save = async (kind: Entry["kind"], text: string, old?: string) => { const worked = await attempt(() => api(path, "PUT", { kind, text, old })); if (worked) { setEditing(""); toast("Your bot knows this from the next message."); } await reload(); return worked; };
  const forget = (entry: Entry) => void attempt(() => api(path, "DELETE", entry)).then((worked) => { if (worked) toast("Forgotten.", () => void save(entry.kind, entry.text)); return reload(); });
  return <><Oops error={error} />
    {data && <div className="halves">{KINDS.map(([kind, standard, text, hint], i) => { const title = names?.[i] ?? standard, entries = data.entries.filter((entry) => entry.kind === kind), used = entries.reduce((sum, entry) => sum + entry.text.length + 3, 0), limit = data.limits[kind], part = Math.min(100, Math.round(used / limit * 100)), found = entries.filter((entry) => entry.text.toLowerCase().includes(query.trim().toLowerCase()));
      return <Box key={kind} title={title} text={names ? undefined : text} action={part >= 60 && <span className="used" title={`${used.toLocaleString("en")} of ${limit.toLocaleString("en")} letters used`}><i style={{ width: `${part}%` }} /><em>{part}% full</em></span>}>
        {found.map((entry) => editing === kind + entry.text ? <AddLine key={entry.text} label="Edit" button="Save" value={entry.text} onAdd={(next) => save(kind, next, entry.text)} onCancel={() => setEditing("")} />
          : <div className="item" key={entry.text}><span>{entry.text}</span><button className="lk" aria-label={`Edit ${entry.text}`} onClick={() => setEditing(kind + entry.text)}>Edit</button><button className="ic" aria-label={`Delete ${entry.text}`} title="Delete" onClick={() => forget(entry)}><Icon name="trash" /></button></div>)}
        {!found.length && <p className="none">{query && entries.length ? "Nothing found." : "Nothing saved yet."}</p>}<AddLine label={`Add to ${title}`} hint={hint} button="Add" onAdd={(next) => save(kind, next)} /></Box>; })}</div>}</>;
}

const SHADES = [["light", "Light", "#fff", "#f7f7f7", "#e6e6e6", "#cfcfcf"], ["grey", "Grey", "#2a2a2a", "#222", "#3d3d3d", "#6a6a6a"], ["charcoal", "Charcoal", "#191919", "#131313", "#2c2c2c", "#555"], ["black", "Black", "#000", "#000", "#2a2a2a", "#4a4a4a"]] as const;
const COLORS = [["blue", "Blue", "#2557c7"], ["green", "Green", "#1c6b49"], ["plum", "Plum", "#7a3b7c"], ["orange", "Orange", "#a9481c"], ["mono", "Black & white", "linear-gradient(135deg,#111 50%,#fff 50%)"]] as const;
/** The person: their login and how Koup looks for them. */
export function YouPage({ me, look, logout }: { me: Me; look: (patch: Partial<Me>) => void; logout: () => void }) {
  const [locking, setLocking] = useState(false), now = me.dark ? me.shade : "light";
  return <><h3 className="sec">Account</h3><Card><div className="li"><Pic name={me.name} big /><div className="g"><b>{me.name}</b><div className="small">{me.email} · {ROLES[me.role]}</div></div><button className="btn" onClick={logout}>Log out</button></div>
    <Line name="Password"><button className="btn" onClick={() => setLocking(true)}>Change</button></Line></Card>
    <h3 className="sec">Appearance</h3><Card><div className="li"><div className="g"><b>Background</b></div><div className="th">{SHADES.map(([key, name, page, side, line, text]) => <button key={key} className={now === key ? "on" : ""} aria-pressed={now === key} onClick={() => look(key === "light" ? { dark: false } : { dark: true, shade: key })}><i style={{ background: page, borderColor: line }}><u style={{ background: side }} /><s style={{ background: text }} /></i>{name}</button>)}</div></div>
      <div className="li"><div className="g"><b>Colour</b></div><div className="dots">{COLORS.map(([key, name, paint]) => <button key={key} className={me.color === key ? "on" : ""} aria-label={name} title={name} aria-pressed={me.color === key} onClick={() => look({ color: key })}><i style={{ background: paint }} /></button>)}</div></div></Card>
    {locking && <Pop title="Change password" close={() => setLocking(false)}><form className="frm plain" onSubmit={(event) => { event.preventDefault(); void attempt(() => api("/password", "POST", Object.fromEntries(new FormData(event.currentTarget)))).then((worked) => { if (worked) { setLocking(false); toast("Your password is changed."); } }); }}>
      <p className="small">You stay logged in here. Other devices are logged out.</p><Field label="Current password" name="current" type="password" autoComplete="current-password" /><Field label="New password" name="next" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" /><div><button className="btn p">Change password</button></div></form></Pop>}</>;
}
