import { useEffect, useState, type ReactNode } from "react";
import { api, type Care, type Me } from "./api.ts";
import type { Bot } from "./bot.tsx";
import { useNews } from "./bot.tsx";
import { ConnectApps, Connected, useApps } from "./connect.tsx";
import { MyComputer } from "./sessions.tsx";
import { Face, LookPick } from "./face.tsx";
import { Look, SetWindow, type SetItem } from "./parts.tsx";
import { Card, Line, Oops, sayAdded } from "./settings.tsx";
import { shown, SkillsPage } from "./skills.tsx";
import { ask, attempt, Empty, go, Icon, Pick, Switch, toast, useLoad } from "./ui.tsx";
import { MemoryBoxes } from "./you.tsx";

const TOPICS = { general: ["General", "face"], instructions: ["Instructions", "pen"], apps: ["Apps", "plug"], skills: ["Skills", "spark"], memory: ["Memory", "brain"], people: ["People", "people"] } as const satisfies Record<string, SetItem>;
type Topic = keyof typeof TOPICS;
/** Topics as they were called before. Routines are beside the chat. */
const OLD: Record<string, Topic> = { look: "general", more: "general", work: "general", routines: "general", access: "people" };
/** Set while something is typed and not saved, so leaving the page asks first. */
let unsaved = false;
const leave = async (then: () => void) => { if (unsaved && !await ask("Leave without saving? Your changes on this page are lost.", "Leave")) return; unsaved = false; then(); };
const Part = ({ text, children, action }: { text: string; children: ReactNode; action?: ReactNode }) => <><header className="s-sub"><p className="small">{text}</p>{action}</header>{children}</>;
type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/** The settings of one bot, the person's own one ("me") or a shared one, in a window over its chat. Everything about Koup itself is in settings.tsx. */
export function BotSettings({ me, id, part, name, look, close, over }: { me: Me; id: string; part?: string; /** An opened skill. */ name?: string; look: (patch: Partial<Me>) => void; close: () => void; over?: ReactNode }) {
  const own = id === "me", { data: bot, error, reload } = useLoad(async () => own ? null : await api<Bot>(`/bots/${id}`), [id], own ? "" : `agent ${id}`), base = `/agents/${id}/settings`;
  useNews(reload); useEffect(() => () => { unsaved = false; }, [part]); useEffect(sayAdded, []);
  const known = OLD[part ?? ""] ?? part, topic: Topic = known && known in TOPICS && !(own && known === "people") ? known as Topic : "general", may = own || Boolean(bot?.manage), keys = (Object.keys(TOPICS) as Topic[]).filter((key) => may && (!own || key !== "people"));
  const change: Change = (path, method, body) => attempt(() => api(`/bots/${id}${path}`, method, body)).then((worked) => { void reload(); return worked; });
  const page = () => topic === "general" ? <General me={me} bot={bot} change={change} look={look} close={close} /> : topic === "instructions" ? <Instructions bot={bot} change={change} /> : topic === "apps" ? <Apps bot={bot} reload={reload} />
    : topic === "skills" ? bot ? <Skills bot={bot} /> : <SkillsPage me={me} name={name} />
    : topic === "memory" ? <Part text={own ? "What it knows in every chat. It adds things by itself." : "What it knows in every chat. Everyone who uses this bot shares one memory."}><MemoryBoxes path={own ? undefined : `/bots/${id}/memory`} name={own ? undefined : `memory ${id}`} names={own ? ["About you", "Notes for work"] : ["About the people", "Notes for work"]} /></Part> : <People bot={bot!} change={change} owner={me.role === "owner"} />;
  return <SetWindow label="Bot settings" head={<><Face face={bot?.face ?? me.face} /><b className="one">{bot?.name ?? (own ? "My bot" : "")}</b></>} groups={[["", keys.map((key) => [key, TOPICS[key]] as const)]]} on={topic} menu={!part && may} title={TOPICS[topic][0]} pick={(key) => void leave(() => go(`${base}/${key}`))} back={() => void leave(() => go(base))} close={() => void leave(close)} over={over}>
    <div className="s-part" key={topic}>{may ? page() : <><Oops error={error} />{bot && <Empty>Only an admin who manages this bot can change it.</Empty>}</>}</div></SetWindow>;
}

/** Says that something is not saved yet, and saves it. */
function SaveBar({ on, save, undo }: { on: boolean; save: () => Promise<unknown>; undo: () => void }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { unsaved = on; }, [on]);
  return on ? <div className="s-save" role="status"><span>Not saved yet</span><button className="btn" onClick={undo}>Undo</button><button className="btn p" disabled={busy} onClick={() => { setBusy(true); void save().finally(() => setBusy(false)); }}>{busy ? "Saving…" : "Save"}</button></div> : null;
}

/** A line with a field that saves by itself when it is left. */
const Typed = ({ label, value, hint, max, must, save }: { label: string; value: string; hint?: string; max: number; must?: boolean; save: (value: string) => void }) => <label className="li"><b className="g">{label}</b><input className="s-in" key={value} defaultValue={value} placeholder={hint} maxLength={max} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={(event) => { const next = event.currentTarget.value.trim(); if (must && !next) event.currentTarget.value = value; else if (next !== value) save(next); }} /></label>;
function General({ me, bot, change, look, close }: { me: Me; bot: Bot | null; change: Change; look: (patch: Partial<Me>) => void; close: () => void }) {
  const [picking, setPicking] = useState(false), [tries, setTries] = useState(0), face = bot?.face ?? me.face, save = (body: object) => void change("", "PATCH", body).then((worked) => { if (!worked) setTries((count) => count + 1); });
  const fresh = async () => { if (await ask("Start over? The bot forgets this conversation, but not its memory. The old chat stays under Other chats.", "Start over") && await attempt(() => api(`/main${bot ? `?bot=${bot.id}` : ""}`, "DELETE"))) { close(); window.dispatchEvent(new CustomEvent("koup-event", { detail: { type: "chats" } })); } };
  return <><Card><div className="li"><Face face={face} /><div className="g"><b>Picture</b></div><button className="btn" aria-expanded={picking} onClick={() => setPicking(!picking)}>{picking ? "Done" : "Change"}</button></div>{picking && <div className="s-pick"><LookPick face={face} onChange={(face) => bot ? save({ face }) : look({ face })} /></div>}
      {bot && <div key={tries}><Typed label="Name" value={bot.name} max={60} must save={(name) => save({ name })} /><Typed label="What it is" value={bot.label} max={40} hint="For example Sales manager" save={(label) => save({ label })} /></div>}</Card>
    <Card>{bot && <Line name="Working" note="Off stops it and its routines. Nothing is deleted."><Switch on={bot.on} label="Working" onChange={(on) => void change("", "PATCH", { on })} /></Line>}<CheckIns bot={bot} /><Line name="Start the chat over" note="Your old chat stays under Other chats."><button className="btn" onClick={() => void fresh()}>Start over</button></Line></Card></>;
}

const TIMES: [string, string][] = [["0", "Off"], ["30", "Every 30 minutes"], ["60", "Every hour"], ["120", "Every 2 hours"], ["240", "Every 4 hours"], ["1440", "Every morning at 9"]];
/** Without a message it looks from time to time whether there is something to do. */
function CheckIns({ bot }: { bot: Bot | null }) {
  const path = `/care${bot ? `?bot=${bot.id}` : ""}`, { data, error, reload } = useLoad(() => api<Care>(path), [path], `care ${bot?.id ?? "me"}`);
  const set = (every: string) => void attempt(() => api(path, "PUT", { every: Number(every) })).then(reload);
  return <><Oops error={error} />{data && <Line name="Checks in by itself" note="It looks after its job without a message, and writes only when there is news."><Pick label="Checks in by itself" value={String(data.every)} options={TIMES} onChange={set} /></Line>}</>;
}

type Style = { tone: string | null; length: string | null; rules: string[]; asks: string[]; text: string | null; full: string };
function Lines({ title, text, hint, lines, onChange }: { title: string; text: string; hint: string; lines: string[]; onChange: (lines: string[]) => void }) {
  return <section className="s-g"><header><div><h3>{title}</h3><p className="small">{text}</p></div><button className="b-round" aria-label={`Add to ${title}`} title="Add" onClick={() => onChange([...lines, ""])}><Icon name="plus" /></button></header>{lines.map((line, i) => <div className="s-line" key={i}><input className="inp" aria-label={`${title} ${i + 1}`} placeholder={hint} value={line} maxLength={1000} autoFocus={line === ""} onChange={(event) => onChange(lines.map((old, at) => at === i ? event.target.value : old))} /><button className="ic" aria-label={`Delete ${line || "this line"}`} title="Delete" onClick={() => onChange(lines.filter((_, at) => at !== i))}><Icon name="x" /></button></div>)}</section>;
}
function Instructions({ bot, change }: { bot: Bot | null; change: Change }) {
  const path = bot ? `/bots/${bot.id}/style` : "/style", { data, error, reload } = useLoad(() => api<Style>(path), [path], bot ? `style ${bot.id}` : "style"), [now, setNow] = useState<(Omit<Style, "full"> & { job: string }) | null>(null), [full, setFull] = useState(false);
  const was = data && { job: bot?.job ?? "", tone: data.tone, length: data.length, rules: data.rules, asks: data.asks, text: data.text }, value = now ?? was, dirty = Boolean(now && JSON.stringify(now) !== JSON.stringify(was));
  if (!value) return <Oops error={error} />;
  const set = (patch: Partial<typeof value>) => setNow({ ...value, ...patch }), clean = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean);
  const save = async () => {
    const { job, ...style } = value;
    if (bot && !job.trim()) return toast("Write its job first.");
    if (style.text !== null && !style.text.trim()) return toast("The full text is empty.");
    if (bot && job !== bot.job && !await change("", "PATCH", { job })) return;
    if (!await attempt(() => api(path, "PUT", { ...style, rules: clean(style.rules), asks: clean(style.asks) }))) return;
    await reload(); setNow(null); toast("Saved. It counts from the next message.");
  };
  const choose = (key: "tone" | "length", label: string, options: [string, string][]) => <Line name={label}><Pick label={label} value={value[key] ?? ""} options={options} onChange={(next) => set({ [key]: next || null })} /></Line>;
  return <><Oops error={error} />
    {value.text !== null ? <section className="s-g"><h3>Your own text</h3><p className="small">You wrote everything yourself.</p><textarea className="ta s-full" aria-label="Full text" rows={16} value={value.text} maxLength={20_000} onChange={(event) => set({ text: event.target.value })} /><button className="lk" onClick={() => set({ text: null })}>Back to the simple settings</button></section> : <>
      {bot && <section className="s-g"><h3>Job</h3><textarea className="ta" aria-label="Job" placeholder="What is it responsible for?" rows={4} value={value.job} maxLength={20_000} onChange={(event) => set({ job: event.target.value })} /></section>}
      <Card>{choose("tone", "Tone", [["", "Standard"], ["Friendly", "Friendly"], ["Formal", "Formal"], ["Direct", "Direct"], ["Playful", "Playful"]])}{choose("length", "Answers", [["Short", "Short"], ["", "Normal"], ["Detailed", "Detailed"]])}</Card>
      <Lines title="Rules" text="What it should always do." hint="For example: Say the most important thing first" lines={value.rules} onChange={(rules) => set({ rules })} />
      <Lines title="Ask first" text="What it should ask you before doing." hint="For example: Promising a price" lines={value.asks} onChange={(asks) => set({ asks })} />
      <button className="lk s-adv" aria-expanded={full} onClick={() => setFull(!full)}>{full ? "Hide the full text" : "Show the full text"}</button>{full && <><pre className="s-full">{data!.full}</pre>{!bot && <button className="btn" onClick={() => set({ text: data!.full })}>Edit it myself</button>}</>}</>}
    <SaveBar on={dirty} undo={() => setNow(null)} save={save} /></>;
}

function Apps({ bot, reload }: { bot: Bot | null; reload: () => void }) {
  const apps = useApps(bot, reload), [adding, setAdding] = useState(false), meta = () => void leave(() => go("/settings/meta"));
  return <Part text="What it can look things up in, or work with." action={<button className="btn p" onClick={() => setAdding(true)}><Icon name="plus" />Connect apps</button>}><Connected apps={apps} toMeta={bot ? meta : undefined} />{!bot && <MyComputer />}
    {bot && apps.on.length > 0 && <p className="small">“Ask first” needs a person in the chat. Choose “by itself” for routines that change something.</p>}{adding && <ConnectApps apps={apps} whose={bot?.name ?? "your bot"} close={() => setAdding(false)} computer={!bot && <MyComputer />} />}</Part>;
}

function Skills({ bot }: { bot: Bot }) {
  const { data, error, reload } = useLoad(() => api<{ name: string; description: string; on: boolean; by: "you" | "company" | "hermes" | "koup" }[]>(`/bots/${bot.id}/skills`), [bot.id], `skills ${bot.id}`), [query, setQuery] = useState(""), word = query.trim().toLowerCase(), found = (data ?? []).map((skill) => ({ ...skill, look: shown(skill) })).filter((skill) => `${skill.look.name} ${skill.look.text}`.toLowerCase().includes(word));
  return <Part text="Ways of working it can use." action={<Look label="Search skills" value={query} onChange={setQuery} />}><Oops error={error} />{data && (found.length ? <Card>{found.map((skill) => <Line key={skill.name} tile={<Icon name={skill.look.icon} />} name={skill.look.name} note={skill.look.text}>{skill.by !== "koup" && <Switch on={skill.on} label={skill.look.name} onChange={(on) => void attempt(() => api(`/bots/${bot.id}/skills/${encodeURIComponent(skill.name)}`, "PATCH", { on })).then(reload)} />}</Line>)}</Card> : <Empty>{word ? "Nothing found." : "It has no skills yet."}</Empty>)}</Part>;
}

function People({ bot, change, owner }: { bot: Bot; change: Change; owner: boolean }) {
  return <Part text="Who can use this bot. Each person has a private chat with it.">{bot.people?.length ? <Card>{bot.people.map((person) => <Line key={person.id} tile={person.name[0]} name={person.name}><Switch on={person.on} label={person.name} onChange={(on) => void change("/people", "PATCH", { person: person.id, on })} /></Line>)}</Card> : <Empty>There are no other people in Koup yet.</Empty>}
    <p className="small">The bot has one memory for everyone, so it can mention what it learned from someone else.{owner ? " You can open every chat with it, and that is logged." : ""}</p></Part>;
}
