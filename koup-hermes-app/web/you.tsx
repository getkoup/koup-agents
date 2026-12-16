import { useState } from "react";
import { api, ROLES, type AppRow, type Me } from "./api.ts";
import { Face, Hello, LookPick } from "./face.tsx";
import { AddLine, Badge, Box, Look, Pic, Seg, Title } from "./parts.tsx";
import { Field, Oops, PAGES, type Page } from "./settings.tsx";
import { ask, attempt, go, Icon, toast, useLoad } from "./ui.tsx";

type Entry = { kind: "memory" | "user"; text: string };
type Memory = { entries: Entry[]; limits: Record<Entry["kind"], number> };
type Style = { tone: string | null; length: string | null; rules: string[]; text: string | null; full: string };
const count = (number: number | undefined, one: string, many = `${one}s`) => number === undefined ? "…" : `${number} ${number === 1 ? one : many}`;

export function HomePage({ me }: { me: Me }) {
  const owner = me.role === "owner", staff = me.role !== "user", apps = useLoad(() => api<{ mine: AppRow[]; company: AppRow[] }>("/apps"), [], "apps"), skills = useLoad(() => api<{ on: boolean; by: string }[]>("/skills"), [], "skills"), memory = useLoad(() => api<Memory>("/memory"), [], "memory"), style = useLoad(() => api<Style>("/style"), [], "style");
  const people = useLoad(async () => staff ? await api<{ name: string }[]>("/people") : [], []), company = useLoad(async () => owner ? await api<AppRow[]>("/company") : [], []);
  const card = (page: Page, value: string, text: string) => <button className="go" onClick={() => go(`/settings/${page}`)}><span className="gt"><Badge icon={PAGES[page][1]} /><b>{PAGES[page][0]}</b><Icon name="next" /></span><strong>{value}</strong><span className="small">{text || " "}</span></button>;
  const mine = apps.data && [...apps.data.company, ...apps.data.mine], made = skills.data?.filter((skill) => skill.by === "you").length ?? 0, shared = skills.data?.filter((skill) => skill.by === "company").length ?? 0;
  const way = style.data && (style.data.text !== null ? "It follows the text you wrote yourself." : !style.data.tone && !style.data.length ? "It talks in its standard way. You can change that." : <>It {style.data.tone && <>talks <b>{style.data.tone.toLowerCase()}</b></>}{style.data.tone && style.data.length && " and "}{style.data.length && <>keeps answers <b>{style.data.length.toLowerCase()}</b></>}.</>);
  const ends = me.loginEnds, over = ends ? ends < Date.now() : false;
  return <><div className="greet"><Hello face={me.face} name="your agent" /><div><h1>Hi {me.name.split(" ")[0]}</h1><p>This is your agent. {way}</p><button className="btn" onClick={() => go("/settings/agent")}>Change it</button></div></div>
    {owner && ends && ends < Date.now() + 14 * 86_400_000 && <div className="todo"><Icon name="clock" /><div><b>The ChatGPT login {over ? "ended" : "ends"} on {new Date(ends).toLocaleDateString([], { day: "numeric", month: "long" })}</b><span className="small">{over ? "No agent can answer until it has a new sign-in." : "After that no agent can answer until it has a new sign-in."}</span></div><button className="btn" onClick={() => go("/settings/chatgpt")}>Connect again</button></div>}
    <Oops error={apps.error || skills.error || memory.error || style.error || people.error || company.error} />
    <h2 className="sec">Your agent</h2><div className="gos">{card("skills", skills.data ? `${skills.data.filter((skill) => skill.on).length} on` : "…", [made && `${made} made by you`, shared && `${shared} shared with you`].filter(Boolean).join(", "))}{card("memory", count(memory.data?.entries.length, "thing"), "it knows in every chat")}{card("apps", mine ? `${mine.filter((app) => app.status === "connected").length} connected` : "…", mine?.map((app) => app.name).join(", ") ?? "")}</div>
    {staff && <><h2 className="sec">Company</h2><div className="gos">{card("people", count(people.data?.length, "person", "people"), people.data?.map((one) => one.name).join(", ") ?? "")}{owner && card("access", count(company.data?.length, "app"), "Choose who can read or change")}</div></>}
    <h2 className="sec">You</h2><div className="gos">{card("account", me.name, me.email)}{card("look", "Your colours", "Only you see this")}</div></>;
}

const SAY: Record<string, Record<string, string>> = {
  Direct: { Short: "Leads are up 12%. The gym needs more budget.", Detailed: "Leads are up 12% compared with last week. The gym causes most of it, but its budget is used up by noon. Raise it or move ads to the evening." },
  Friendly: { Short: "Good news: leads are up 12%! The gym could use a bit more budget.", Detailed: "Good news: leads are up 12% compared with last week! Most of that is the gym. Its budget runs out by noon, so a little more would bring in the evening leads too. Shall I prepare it?" },
  Formal: { Short: "Leads have increased by 12%. A budget increase for the gym is recommended.", Detailed: "Leads have increased by 12% compared with the previous week, mainly from the gym. Its budget is used up by noon. A budget increase, or a move to evening hours, is recommended." },
};
export function AgentPage({ me, look }: { me: Me; look: (patch: Partial<Me>) => void }) {
  const { data, error, reload } = useLoad(() => api<Style>("/style"), [], "style"), [full, setFull] = useState(false);
  const save = async (patch: Partial<Style>) => {
    if (!data) return false;
    if (data.text !== null && !("text" in patch) && !await ask("You wrote the full text yourself. This replaces it with the choices on this page. Go on?", "Replace")) return false;
    const { full: _, ...now } = data, worked = await attempt(() => api("/style", "PUT", { ...now, text: null, ...patch }));
    await reload(); if (worked) toast("Saved. It counts from your next message."); return worked;
  };
  const pick = (label: string, key: "tone" | "length", options: string[]) => { const value = data!.text === null ? data![key] : null; return <div className="line"><span>{label}</span><Seg label={label} value={value} options={options} onChange={(option) => void save({ [key]: value === option ? null : option })} /></div>; };
  return <><Title text="How your own agent looks, talks and works. Changes count from your next message.">Look and behaviour</Title><Oops error={error} /><div className="split"><aside className="show"><Hello face={me.face} name="your agent" mood="talk" />{data && (data.text !== null ? <p className="small">It follows the text you wrote yourself.</p> : <><p className="small">For example, it would answer</p><p className="bubble">{SAY[data.tone ?? "Direct"]![data.length ?? "Short"]}</p></>)}</aside>
    <div className="stack"><Box title="Look"><LookPick face={me.face} onChange={(face) => look({ face })} /></Box>
      {data && <>{data.text !== null && <p className="hintbox">You wrote the full text yourself, so it is used as it is. <button className="lk" onClick={() => void save({ text: null })}>Go back to the choices</button></p>}
        <Box title="Way of talking">{pick("Tone", "tone", ["Direct", "Friendly", "Formal"])}{pick("Answers", "length", ["Short", "Detailed"])}</Box>
        <Box title="Rules it always follows" text="In every chat, whatever you ask.">{data.rules.map((rule, i) => <div className="item" key={i + rule}><span>{rule}</span><button className="ic" aria-label={`Delete ${rule}`} title="Delete" onClick={() => void save({ rules: data.rules.filter((_, at) => at !== i) })}><Icon name="trash" /></button></div>)}<AddLine label="New rule" hint="For example: ask before you spend money" button="Add rule" onAdd={(rule) => save({ rules: [...data.rules, rule] })} /></Box>
        <Box title="Full text" text="For experts: exactly what your agent reads about itself." action={<button className="btn" aria-expanded={full} onClick={() => setFull(!full)}>{full ? "Hide" : "Show"}</button>}>{full && <form key={data.full} onSubmit={(event) => { event.preventDefault(); void save({ text: String(new FormData(event.currentTarget).get("text")) }); }}><textarea className="ta" name="text" rows={14} aria-label="Full text" defaultValue={data.full} /><p style={{ marginTop: 10 }}><button className="btn p">Save text</button></p></form>}</Box></>}</div></div></>;
}

const KINDS = [["user", "About you", "Who you are and what you like.", "For example: I am away on Fridays"], ["memory", "Notes for work", "Facts it should not forget.", "For example: the gym pays in euros"]] as const;
export function MemoryPage() {
  const { data, error, reload } = useLoad(() => api<Memory>("/memory"), [], "memory"), [editing, setEditing] = useState(""), [query, setQuery] = useState("");
  const save = async (kind: Entry["kind"], text: string, old?: string) => { const worked = await attempt(() => api("/memory", "PUT", { kind, text, old })); if (worked) { setEditing(""); toast("Your agent knows this from the next message."); } await reload(); return worked; };
  const forget = (entry: Entry) => void attempt(() => api("/memory", "DELETE", entry)).then((worked) => { if (worked) toast("Forgotten.", () => void save(entry.kind, entry.text)); return reload(); });
  return <><Title text="What your agent knows in every chat. It adds things by itself, and you can change them here." action={<Look label="Search memory" value={query} onChange={setQuery} />}>Memory</Title><Oops error={error} />
    {data && <div className="halves">{KINDS.map(([kind, title, text, hint]) => { const entries = data.entries.filter((entry) => entry.kind === kind), used = entries.reduce((sum, entry) => sum + entry.text.length + 3, 0), limit = data.limits[kind], part = Math.min(100, Math.round(used / limit * 100)), found = entries.filter((entry) => entry.text.toLowerCase().includes(query.trim().toLowerCase()));
      return <Box key={kind} title={title} text={text} action={<span className="used" title={`${used.toLocaleString("en")} of ${limit.toLocaleString("en")} letters used`}><i style={{ width: `${part}%` }} /><em>{part}% full</em></span>}>
        {found.map((entry) => editing === kind + entry.text ? <AddLine key={entry.text} label="Edit" button="Save" value={entry.text} onAdd={(next) => save(kind, next, entry.text)} onCancel={() => setEditing("")} />
          : <div className="item" key={entry.text}><span>{entry.text}</span><button className="lk" aria-label={`Edit ${entry.text}`} onClick={() => setEditing(kind + entry.text)}>Edit</button><button className="ic" aria-label={`Delete ${entry.text}`} title="Delete" onClick={() => forget(entry)}><Icon name="trash" /></button></div>)}
        {!found.length && <p className="none">{query && entries.length ? "Nothing found." : "Nothing saved yet."}</p>}<AddLine label={`Add to ${title}`} hint={hint} button="Add" onAdd={(next) => save(kind, next)} /></Box>; })}</div>}</>;
}

export function AccountPage({ me, logout }: { me: Me; logout: () => void }) {
  return <><Title text="Your login for Koup.">Account</Title><div className="halves"><Box title="You"><div className="item"><Pic name={me.name} big /><span><b>{me.name}</b><br /><span className="small">{me.email} · {ROLES[me.role]}</span></span></div><div className="acts"><button className="btn" onClick={logout}><Icon name="out" />Log out</button></div></Box>
    <Box title="Password" text="You stay logged in here. Other devices are logged out."><form className="frm plain" onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget; void attempt(() => api("/password", "POST", Object.fromEntries(new FormData(form)))).then((worked) => { if (worked) { form.reset(); toast("Your password is changed."); } }); }}>
      <Field label="Current password" name="current" type="password" autoComplete="current-password" /><Field label="New password" name="next" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" /><div><button className="btn p">Change password</button></div></form></Box></div></>;
}

const SHADES = [["light", "Light", "#fff", "#f7f7f7", "#e6e6e6", "#cfcfcf"], ["grey", "Grey", "#2a2a2a", "#222", "#3d3d3d", "#6a6a6a"], ["charcoal", "Charcoal", "#191919", "#131313", "#2c2c2c", "#555"], ["black", "Black", "#000", "#000", "#2a2a2a", "#4a4a4a"]] as const;
const COLORS = [["blue", "Blue", "#2557c7"], ["green", "Green", "#1c6b49"], ["plum", "Plum", "#7a3b7c"], ["orange", "Orange", "#a9481c"], ["mono", "Black & white", "linear-gradient(135deg,#111 50%,#fff 50%)"]] as const;
export function LookPage({ me, look }: { me: Me; look: (patch: Partial<Me>) => void }) {
  const now = me.dark ? me.shade : "light";
  return <><Title text="Only you see this. Try one, it changes at once.">Appearance</Title><div className="halves"><Box title="Background"><div className="opts">{SHADES.map(([key, name, page, side, line, text]) => <button key={key} className={`opt ${now === key ? "on" : ""}`} aria-pressed={now === key} onClick={() => look(key === "light" ? { dark: false } : { dark: true, shade: key })}>
      <span className="pv" style={{ background: page }}><i style={{ background: side, borderColor: line }} /><u><s style={{ background: text }} /><s ref={(bar) => { if (me.color === "mono") bar?.style.setProperty("background", key === "light" ? "#1a1a1a" : "#f2f2f2", "important"); else bar?.style.removeProperty("background"); }} /></u></span>{name}</button>)}</div></Box>
    <Box title="Colour"><div className="sws">{COLORS.map(([key, name, paint]) => <button key={key} className={me.color === key ? "on" : ""} aria-pressed={me.color === key} onClick={() => look({ color: key })}><i style={{ background: paint, boxShadow: key === "mono" ? "inset 0 0 0 1px #8888" : undefined }} />{name}</button>)}</div></Box>
    <Box title="How a chat looks" className="wide-b"><div className="mock"><p className="mine">How did the ads do last week?</p><div><Face face={me.face} mood="talk" /><p>{SAY.Direct!.Short}</p></div></div></Box></div></>;
}
