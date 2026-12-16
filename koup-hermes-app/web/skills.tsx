import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type ChatRow, type Me } from "./api.ts";
import { Text } from "./chat.tsx";
import { Card, Field, Oops, Remove } from "./settings.tsx";
import { attempt, draft, Empty, go, Icon, Switch, toast, useLoad } from "./ui.tsx";

type Row = { name: string; description: string; category: string; by: "you" | "owner" | "hermes" | "koup"; on: boolean; everyone: boolean; shared: number; changed: boolean };
type Skill = Pick<Row, "name" | "description" | "by" | "on"> & { body: string; text: string; files: { path: string; size: number }[]; version: number | null; versions: { version: number; note: string; at: number }[]; shared: { version: number; everyone: boolean; people: { id: string; name: string; hidden: boolean }[] } | null; pending: { text: string; now: string; files: string[] } | null };
type Choices = { everyone: boolean; files: number; ownerLinks: boolean; people: { id: string; name: string; agent: boolean; on: boolean; hidden: boolean }[] };
const FILTERS = ["All", "Made by us", "Built in", "Off"] as const, MADE = { you: "Made by you", owner: "Shared by the owner", hermes: "Built in", koup: "Built in" };
const at = (name = "") => `/settings/skills${name && `/${encodeURIComponent(name)}`}`, path = (name: string) => `/skills/${encodeURIComponent(name)}`;
const title = (text: string) => (text[0]?.toUpperCase() ?? "") + text.slice(1).replaceAll("-", " ");
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

/** A window over the page. It closes with Escape too. */
function Dialog({ name, close, children }: { name: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current!.showModal(); }, []);
  return <dialog ref={box} className="dlg" aria-label={name} onClose={close} onClick={(event) => { if (event.target === box.current) close(); }}><div><div className="sh"><h1>{name}</h1><button className="ic" aria-label="Close" onClick={close}><Icon name="x" /></button></div>{children}</div></dialog>;
}

/** The lines that differ between two texts, with one line around them. */
export function changes(before: string, after: string) {
  const a = before.trimEnd().split("\n"), b = after.trimEnd().split("\n"), same = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i]![j] = a[i] === b[j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
  const lines: { kind: "same" | "out" | "in"; text: string }[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { lines.push({ kind: "same", text: a[i]! }); i++; j++; }
    else if (i < a.length && (j >= b.length || same[i + 1]![j]! >= same[i]![j + 1]!)) lines.push({ kind: "out", text: a[i++]! });
    else lines.push({ kind: "in", text: b[j++]! });
  }
  return lines.filter((line, i) => line.kind !== "same" || [lines[i - 1], lines[i + 1]].some((near) => near && near.kind !== "same"));
}
const Change = ({ before, after }: { before: string; after: string }) => { const lines = changes(before, after); return lines.some((line) => line.kind !== "same") ? <div className="diff">{lines.map((line, i) => <div key={i} className={line.kind}>{line.kind === "out" ? "− " : line.kind === "in" ? "+ " : "  "}{line.text}</div>)}</div> : <p className="small">The text is the same.</p>; };

export function SkillsPage({ me, name }: { me: Me; name?: string }) {
  const { data, error, reload } = useLoad(() => api<Row[]>("/skills"), []), [query, setQuery] = useState(""), [filter, setFilter] = useState<typeof FILTERS[number]>("All"), [making, setMaking] = useState(false);
  const fits = (skill: Row) => `${skill.name} ${skill.description}`.toLowerCase().includes(query.trim().toLowerCase()) && (filter === "All" || (filter === "Off" ? !skill.on : filter === "Built in" ? skill.by === "hermes" || skill.by === "koup" : skill.by === "you" || skill.by === "owner"));
  const found = data?.filter(fits) ?? [], group = (skill: Row) => skill.by === "you" ? "Made by you" : skill.by === "owner" ? "From the owner" : title(skill.category) || "Other";
  const order = ["Made by you", "From the owner"], groups = [...new Set(found.map(group))].sort((a, b) => (order.indexOf(a) + 3) % 3 - (order.indexOf(b) + 3) % 3 || a.localeCompare(b));
  return <div className={`sk ${name ? "open" : ""}`}><div className="skl"><div className="sh"><div><h1>Skills</h1><p className="small">Ways of working your agent can follow.{data && ` ${data.length} in all, ${data.filter((skill) => skill.on).length} on.`}</p></div><button className="btn p" onClick={() => setMaking(true)}><Icon name="plus" />New skill</button></div>
    <label className="find"><Icon name="search" /><input placeholder="Search skills" aria-label="Search skills" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="seg fit">{FILTERS.map((item) => <button key={item} className={filter === item ? "on" : ""} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div><Oops error={error} />
    {groups.map((name_) => <section key={name_}><h2 className="lab">{name_}</h2><Card>{found.filter((skill) => group(skill) === name_).map((skill) => <div className={`li tap ${skill.name === name ? "on" : ""}`} key={skill.name}><button className="g" onClick={() => go(at(skill.name))}><b>{skill.name}</b>{skill.changed && <span className="tag am">Change not pushed</span>}<div className="small one">{skill.description}</div></button>
      {skill.shared > 0 && <span className="small who-s">{skill.everyone ? "Everyone has it" : `Shared with ${skill.shared}`}</span>}<Switch on={skill.on} label={skill.name} onChange={(on) => void attempt(() => api(path(skill.name), "PATCH", { on })).then(reload)} /></div>)}</Card></section>)}
    {data && !found.length && <Empty>No skill fits that search.</Empty>}</div>
    {name && <Viewer key={name} me={me} name={name} reload={reload} />}{making && <Dialog name="New skill" close={() => setMaking(false)}><NewSkill me={me} done={(made) => { setMaking(false); void reload(); go(at(made)); }} /></Dialog>}</div>;
}

const SAVE = 'Save it with your skill tool in the category "my-skills". Then tell me in a few words what it does and when you will use it.';
function NewSkill({ me, done }: { me: Me; done: (name: string) => void }) {
  const [how, setHow] = useState<"say" | "chat" | "write">("say"), [busy, setBusy] = useState(false), chats = useLoad(() => api<ChatRow[]>("/chats"), []);
  const send = (where: string, text: string) => attempt(async () => { const { id } = await api<{ id: string }>(where, "POST", { text, files: [], model: me.defaultModel, effort: "medium" }); go(`/chat/${id}`); });
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    if (how === "say") await send("/chats", `Make a new skill from this. ${SAVE}\n\n${data.text}`);
    else if (how === "chat") await send(`/chats/${data.chat}/messages`, `Make a skill from how we worked in this chat, so it goes the same way next time. ${SAVE}`);
    else { let made = ""; if (await attempt(async () => { made = (await api<{ name: string }>("/skills", "POST", data)).name; })) done(made); }
    setBusy(false);
  };
  return <><div className="seg">{([["say", "Describe it"], ["chat", "From a chat"], ["write", "Write it myself"]] as const).map(([key, label]) => <button key={key} className={how === key ? "on" : ""} aria-pressed={how === key} onClick={() => setHow(key)}>{label}</button>)}</div>
    <form className="frm wide-f plain" key={how} onSubmit={submit}>{how === "say" ? <><label>What should your agent learn?<textarea name="text" required rows={5} placeholder="For example: when I ask for a client report, start with leads, then cost, and end with one next step" /></label><p className="small">Your agent writes the skill in a new chat. You can read and change it here afterwards.</p></>
      : how === "chat" ? chats.data?.length ? <><label>Which chat went well?<select name="chat" className="inp">{chats.data.slice(0, 30).map((chat) => <option key={chat.id} value={chat.id}>{chat.title}</option>)}</select></label><p className="small">Your agent writes the skill in that chat.</p></> : <p className="small">{chats.data ? "You have no chats yet." : "Loading…"}</p>
      : <><Field label="Name" name="name" maxLength={60} placeholder="For example client report" /><Field label="When should it be used?" name="description" maxLength={1024} placeholder="For example when someone asks for a client report" /><label>The steps<textarea name="body" required rows={9} placeholder={"1. Check which client and which days are meant.\n2. Get the numbers.\n3. …"} /></label></>}
      <div><button className="btn p" disabled={busy || (how === "chat" && !chats.data?.length)}>{busy ? "One moment…" : how === "write" ? "Save skill" : "Make it"}</button></div></form></>;
}

function Viewer({ me, name, reload: reloadList }: { me: Me; name: string; reload: () => Promise<void> | void }) {
  const { data: skill, error, reload } = useLoad(() => api<Skill>(path(name)), [name]), [tab, setTab] = useState("read"), [editing, setEditing] = useState(false), [seeing, setSeeing] = useState(false), [sharing, setSharing] = useState(false);
  const [open, setOpen] = useState<{ key: string; text: string | null } | null>(null);
  const change = async (work: () => Promise<unknown>, said?: string) => { const worked = await attempt(work); if (worked && said) toast(said); await reload(); void reloadList(); return worked; };
  const close = <button className="ic" aria-label="Close" onClick={() => go(at())}><Icon name="x" /></button>;
  if (!skill) return <aside className="skv"><div className="skh"><div className="sh"><Oops error={error} />{close}</div></div></aside>;
  const own = skill.by === "you", share = own && me.role === "owner", others = skill.shared?.people.length ?? 0;
  const copy = () => void attempt(async () => { const made = await api<{ name: string }>(`${path(name)}/copy`, "POST"); void reloadList(); toast("This copy is yours. Change it as you like."); go(at(made.name)); });
  const push = () => change(() => api(`${path(name)}/push`, "POST"), `Pushed to ${others}. They use it from their next message.`);
  const peek = async (key: string, query: string) => { if (open?.key === key) return setOpen(null); await attempt(async () => setOpen({ key, text: (await api<{ text: string | null }>(`${path(name)}/file?${query}`)).text })); };
  const save = async (form: HTMLFormElement, alsoPush: boolean) => {
    if (await change(() => api(path(name), "PUT", Object.fromEntries(new FormData(form))), alsoPush ? undefined : others ? "Saved for you. The others keep their version until you push." : "Saved. It counts from your next message.")) { setEditing(false); if (alsoPush) await push(); }
  };
  const tabs = [["read", "Read"], ...(skill.files.length ? [["files", `Files ${skill.files.length}`]] : []), ...(own ? [["versions", "Versions"]] : []), ...(share ? [["who", "Shared with"]] : [])];
  return <aside className="skv" aria-label={name}><div className="skh"><div className="sh"><div><h1>{name}</h1><p className="small">{skill.description}</p><p className="small">{MADE[skill.by]}{skill.version && ` · Version ${skill.version}`}{!skill.on && " · Off"}</p></div>{close}</div>
    <div className="acts">{share && <button className="btn p" onClick={() => setSharing(true)}><Icon name="share" />Share</button>}{own ? <button className="btn" onClick={() => { setTab("read"); setEditing(true); }}>Edit</button> : skill.by !== "koup" && <button className="btn" onClick={copy}>Make my own copy</button>}{skill.on && <button className="btn" onClick={() => { draft.text = `/${name} `; go("/"); }}>Use in a chat</button>}
      {own && <Remove onClick={() => { if (confirm(`Delete "${name}"?${others ? ` The ${others} others lose it too.` : ""}`)) void attempt(() => api(path(name), "DELETE")).then((worked) => { if (worked) { void reloadList(); go(at()); } }); }}>Delete</Remove>}</div>
    {tabs.length > 1 && <div className="tabs">{tabs.map(([key, label]) => <button key={key} className={tab === key ? "on" : ""} aria-pressed={tab === key} onClick={() => { setTab(key!); setEditing(false); setOpen(null); }}>{label}</button>)}</div>}</div>
    <div className="skb">{tab === "read" && editing ? <form className="frm wide-f plain" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "push"); }}>
      <label>When should it be used?<textarea name="description" required rows={3} maxLength={1024} defaultValue={skill.description} /></label><label>The steps<textarea name="body" className="ta" required rows={18} defaultValue={skill.body} /></label>
      {others > 0 && <p className="small">{count(others, "other")} {others === 1 ? "uses" : "use"} this skill. They keep version {skill.shared!.version} until you push.</p>}
      <div>{others > 0 && <button className="btn p" value="push">Save and push to {others}</button>}<button className={others ? "btn" : "btn p"} value="save">{others ? "Save for me only" : "Save"}</button><button type="button" className="btn" onClick={() => setEditing(false)}>Cancel</button></div></form>
      : tab === "read" ? <>{skill.pending && <div className="hintbox"><b>You changed this skill.</b> The others still have version {skill.shared!.version}. <div className="acts"><button className="btn" aria-expanded={seeing} onClick={() => setSeeing(!seeing)}>{seeing ? "Hide the change" : "See the change"}</button><button className="btn p" onClick={() => void push()}>Push to {others}</button></div></div>}
        {skill.pending && seeing && <><Change before={skill.pending.text} after={skill.pending.now} />{skill.pending.files.length > 0 && <p className="small">Files that changed: {skill.pending.files.join(", ")}</p>}</>}
        {skill.by === "owner" && <div className="hintbox">The owner keeps this skill up to date. New versions arrive by themselves.</div>}<Text text={skill.body} /></>
      : tab === "files" ? <Card>{skill.files.map((file) => <div key={file.path}><button className="li tap" aria-expanded={open?.key === file.path} onClick={() => void peek(file.path, `path=${encodeURIComponent(file.path)}`)}><span className="g"><b>{file.path}</b></span><span className="small">{file.size < 1000 ? `${file.size} B` : `${Math.round(file.size / 1000)} KB`}</span></button>{open?.key === file.path && <pre className="peek">{open.text ?? "This file is not text."}</pre>}</div>)}</Card>
      : tab === "versions" ? <Card>{skill.versions.map((item, i) => <div key={item.version}><div className="li"><div className="g"><b>Version {item.version}</b><div className="small">{item.note} · {new Date(item.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div></div>{i === 0 ? <span className="tag">Now</span> : <><button className="lk" aria-expanded={open?.key === `v${item.version}`} onClick={() => void peek(`v${item.version}`, `path=SKILL.md&version=${item.version}`)}>Compare</button><button className="btn" onClick={() => void change(() => api(`${path(name)}/back`, "POST", { version: item.version }), others ? "Done for you. Push it to give it to the others." : `Version ${item.version} is back.`)}>Go back</button></>}</div>
        {open?.key === `v${item.version}` && <div className="peek"><p className="small">From version {item.version} to now:</p><Change before={open.text ?? ""} after={skill.text} /></div>}</div>)}</Card>
      : <>{skill.shared?.everyone && <p className="small">Everyone has this skill, also people and agents you add later.</p>}{others ? <Card>{skill.shared!.people.map((person) => <div className="li" key={person.id}><div className="g"><b>{person.name}</b><div className="small">{person.hidden ? "Has an own skill with this name, so that one is used" : `Has version ${skill.shared!.version}`}</div></div></div>)}</Card> : <p className="small">Only you have this skill.</p>}<button className="btn" onClick={() => setSharing(true)}>{others ? "Change who has it" : "Share"}</button></>}</div>
    {sharing && <Dialog name={`Share "${name}"`} close={() => setSharing(false)}><Share name={name} done={() => { setSharing(false); setTab("who"); void reload(); void reloadList(); }} /></Dialog>}</aside>;
}

function Share({ name, done }: { name: string; done: () => void }) {
  const { data, error } = useLoad(() => api<Choices>(`${path(name)}/share`), [name]), [picked, setPicked] = useState<{ everyone: boolean; ids: string[] } | null>(null);
  if (!data) return <Oops error={error} />;
  const now = picked ?? { everyone: data.everyone, ids: data.people.filter((person) => person.on).map((person) => person.id) }, has = (id: string) => now.everyone || now.ids.includes(id), number = data.people.filter((person) => has(person.id)).length;
  const list = (agent: boolean) => data.people.some((person) => person.agent === agent) && <><h2 className="lab">{agent ? "Agents" : "People"}</h2><Card>{data.people.filter((person) => person.agent === agent).map((person) => <div className="li" key={person.id}><div className="g"><b>{person.name}</b>{person.hidden && <div className="small">Has an own skill with this name, so the shared one is not used</div>}</div><Switch on={has(person.id)} label={person.name} disabled={now.everyone} onChange={(on) => setPicked({ everyone: false, ids: on ? [...now.ids, person.id] : now.ids.filter((id) => id !== person.id) })} /></div>)}</Card></>;
  return <><p className="small">They can use it from their next message and read all of it{data.files ? `, also the ${count(data.files, "file")} in it` : ""}. Only you can change it.</p>
    {data.ownerLinks && <p className="hintbox warn">This skill uses direct links that only your own agent has. Those steps will not work for others. Read it before you share it.</p>}
    <Card><div className="li"><div className="g"><b>Everyone</b><div className="small">All people and agents, also new ones</div></div><Switch on={now.everyone} label="Everyone" onChange={(everyone) => setPicked({ ...now, everyone })} /></div></Card>{list(false)}{list(true)}
    <button className="btn p" onClick={() => void attempt(() => api(`${path(name)}/share`, "PUT", { everyone: now.everyone, people: now.ids })).then((worked) => { if (worked) { toast(number || now.everyone ? `Shared with ${now.everyone ? "everyone" : number}.` : "Only you have this skill now."); done(); } })}>{now.everyone ? "Share with everyone" : number ? `Share with ${number}` : "Keep it only for me"}</button></>;
}
