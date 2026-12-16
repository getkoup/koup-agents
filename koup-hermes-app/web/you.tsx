import { useState, type FormEvent } from "react";
import { api, type AppRow, type Me } from "./api.ts";
import { Face, Hello, LookPick } from "./face.tsx";
import { Card, Line, Oops, Remove } from "./settings.tsx";
import { attempt, go, Head, Icon, toast, useLoad } from "./ui.tsx";

type Entry = { kind: "memory" | "user"; text: string };
type Memory = { entries: Entry[]; limits: Record<Entry["kind"], number> };
type Style = { tone: string | null; length: string | null; rules: string[]; text: string | null; full: string };

/** One line to type in, with its button. */
function AddLine({ label, hint, button, value = "", onAdd, onCancel }: { label: string; hint?: string; button: string; value?: string; onAdd: (text: string) => Promise<boolean>; onCancel?: () => void }) {
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const form = event.currentTarget, text = String(new FormData(form).get("text")).trim(); if (text && await onAdd(text)) form.reset(); };
  return <form className="addl" onSubmit={submit}><input className="inp" name="text" aria-label={label} placeholder={hint} defaultValue={value} autoComplete="off" autoFocus={Boolean(onCancel)} /><button className="btn">{button}</button>{onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}</form>;
}

export function ProfilePage({ me, look }: { me: Me; look: (patch: Partial<Me>) => void }) {
  const apps = useLoad(() => api<{ mine: AppRow[]; company: AppRow[] }>("/apps"), []), skills = useLoad(() => api<{ on: boolean }[]>("/skills"), []), memory = useLoad(() => api<Memory>("/memory"), []), style = useLoad(() => api<Style>("/style"), []), tools = useLoad(() => api<{ id: string; label: string; on: boolean }[]>("/tools"), []), [dressing, setDressing] = useState(false);
  const all = apps.data && [...apps.data.company, ...apps.data.mine];
  const fact = (to: string, number: string | number | undefined, text: string) => <button onClick={() => go(`/settings/${to}`)}><b>{number ?? "–"}</b><span className="small">{text}</span></button>;
  return <><div className="hero"><Hello face={me.face} name="your agent" /><div><h1>Your agent</h1><p className="small">This one is only yours. It knows you and works in all your normal chats.</p><button className="btn" aria-expanded={dressing} onClick={() => setDressing(!dressing)}>{dressing ? "Done" : "Change its look"}</button></div></div>
    {dressing && <div className="frm wide-f"><div><div><LookPick face={me.face} onChange={(face) => look({ face })} /></div></div></div>}<Oops error={apps.error || skills.error || memory.error || style.error || tools.error} />
    <div className="facts">{fact("skills", skills.data?.filter((skill) => skill.on).length, "skills on")}{fact("apps", all?.filter((app) => app.status === "connected").length, "connected apps")}{fact("memory", memory.data?.entries.length, "in its memory")}{fact("behave", style.data ? style.data.text !== null ? "Your own" : style.data.tone ?? "Standard" : undefined, "way of talking")}</div>
    {all && all.length > 0 && <><h2 className="lab">Apps it can use</h2><Card>{all.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={app.can_change === 0 ? "Can read" : "Can read. Asks before it changes something"}><span className="tag">{app.status === "connected" ? "Connected" : "Needs a sign-in"}</span></Line>)}</Card></>}
    {tools.data && <><h2 className="lab">Built-in tools</h2><Card>{tools.data.map((tool) => <Line key={tool.id} name={tool.label}><span className="tag">{tool.on ? "On" : "Off"}</span></Line>)}</Card></>}</>;
}

const SAY: Record<string, Record<string, string>> = {
  Direct: { Short: "Leads are up 12%. The gym needs more budget.", Detailed: "Leads are up 12% compared with last week. The gym causes most of it, but its budget is used up by noon. Raise it or move ads to the evening." },
  Friendly: { Short: "Good news: leads are up 12%! The gym could use a bit more budget.", Detailed: "Good news: leads are up 12% compared with last week! Most of that is the gym. Its budget runs out by noon, so a little more would bring in the evening leads too. Shall I prepare it?" },
  Formal: { Short: "Leads have increased by 12%. A budget increase for the gym is recommended.", Detailed: "Leads have increased by 12% compared with the previous week, mainly from the gym. Its budget is used up by noon. A budget increase, or a move to evening hours, is recommended." },
};
export function BehavePage({ me }: { me: Me }) {
  const { data, error, reload } = useLoad(() => api<Style>("/style"), []), [full, setFull] = useState(false);
  if (!data) return <><Head title="How it behaves">How your own agent talks and what it always does.</Head><Oops error={error} /></>;
  const save = async (patch: Partial<Style>) => {
    if (data.text !== null && !("text" in patch) && !confirm("You wrote the full text yourself. This replaces it with the choices on this page. Go on?")) return false;
    const { full: _, ...now } = data, worked = await attempt(() => api("/style", "PUT", { ...now, text: null, ...patch }));
    await reload(); if (worked) toast("Saved. It counts from your next message."); return worked;
  };
  const pick = (key: "tone" | "length", options: string[]) => <div className="seg fit">{options.map((option) => <button key={option} className={data.text === null && data[key] === option ? "on" : ""} aria-pressed={data.text === null && data[key] === option} onClick={() => void save({ [key]: data.text === null && data[key] === option ? null : option })}>{option}</button>)}</div>;
  return <><Head title="How it behaves">How your own agent talks and what it always does. Changes count from your next message.</Head>
    {data.text !== null && <p className="hintbox">You wrote the full text yourself, so it is used as it is. <button className="lk" onClick={() => void save({ text: null })}>Go back to the choices</button></p>}
    <div className="two"><div><h2 className="lab">Way of talking</h2>{pick("tone", ["Direct", "Friendly", "Formal"])}<h2 className="lab">Answers</h2>{pick("length", ["Short", "Detailed"])}</div>
      <aside className="sample"><Face face={me.face} mood="talk" /><div><p className="small">For example</p><p>{SAY[data.tone ?? "Direct"]![data.length ?? "Short"]}</p></div></aside></div>
    <h2 className="lab">Rules it always follows</h2>{data.rules.length > 0 && <Card>{data.rules.map((rule, i) => <div className="li" key={i + rule}><div className="g">{rule}</div><Remove label={`Delete ${rule}`} onClick={() => void save({ rules: data.rules.filter((_, at) => at !== i) })}>Delete</Remove></div>)}</Card>}
    <AddLine label="New rule" hint="For example: always say which days the numbers cover" button="Add rule" onAdd={(rule) => save({ rules: [...data.rules, rule] })} />
    <p style={{ margin: "22px 0 8px" }}><button className="btn" aria-expanded={full} onClick={() => setFull(!full)}>{full ? "Hide the full text" : "Edit the full text"}</button></p>
    {full && <form key={data.full} onSubmit={(event) => { event.preventDefault(); void save({ text: String(new FormData(event.currentTarget).get("text")) }); }}><textarea className="ta" name="text" rows={14} aria-label="Full text" defaultValue={data.full} /><p className="small" style={{ margin: "6px 0 10px" }}>This is exactly what your agent reads about itself.</p><button className="btn p">Save text</button></form>}</>;
}

const KINDS = [["user", "About you", "Who you are and what you like.", "For example: I am away on Fridays"], ["memory", "Notes for work", "Facts it should not forget.", "For example: the gym pays in euros"]] as const;
export function MemoryPage() {
  const { data, error, reload } = useLoad(() => api<Memory>("/memory"), []), [editing, setEditing] = useState("");
  const save = async (kind: Entry["kind"], text: string, old?: string) => { const worked = await attempt(() => api("/memory", "PUT", { kind, text, old })); if (worked) { setEditing(""); toast("Your agent knows this from the next message."); } await reload(); return worked; };
  return <><Head title="Memory">What your agent knows in every chat. It adds things by itself, and you can add, change or delete them here.</Head><Oops error={error} />
    {data && KINDS.map(([kind, title, text, hint]) => { const entries = data.entries.filter((entry) => entry.kind === kind), used = entries.reduce((sum, entry) => sum + entry.text.length + 3, 0), limit = data.limits[kind]; return <section key={kind} style={{ marginBottom: 30 }}><h2 className="lab">{title}</h2><p className="small" style={{ marginBottom: 8 }}>{text}</p>
      {entries.length > 0 && <Card>{entries.map((entry) => editing === kind + entry.text ? <div className="li" key={entry.text}><AddLine label="Edit" button="Save" value={entry.text} onAdd={(text) => save(kind, text, entry.text)} onCancel={() => setEditing("")} /></div>
        : <div className="li" key={entry.text}><div className="g">{entry.text}</div><button className="lk" onClick={() => setEditing(kind + entry.text)}>Edit</button><Remove onClick={() => { if (confirm("Delete this from its memory?")) void attempt(() => api("/memory", "DELETE", entry)).then(reload); }}>Delete</Remove></div>)}</Card>}
      <AddLine label={`Add to ${title}`} hint={hint} button="Add" onAdd={(text) => save(kind, text)} /><div className="meter"><i style={{ width: `${Math.min(100, used / limit * 100)}%` }} /></div><p className="small">{used.toLocaleString("en")} of {limit.toLocaleString("en")} letters used</p></section>; })}</>;
}
