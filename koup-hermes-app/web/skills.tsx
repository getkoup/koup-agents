import { useEffect, useState } from "react";
import { api, type ChatRow, type Me } from "./api.ts";
import { Text } from "./chat.tsx";
import { Badge, Look, Pic, Pop, Title } from "./parts.tsx";
import { Card, Field, Oops, Remove } from "./settings.tsx";
import { GROUPS, NAMES } from "./skill-names.ts";
import { Pick, ask, attempt, draft, go, Icon, Switch, toast, useLoad, type IconName } from "./ui.tsx";

type Row = { name: string; description: string; category: string; by: "you" | "company" | "hermes" | "koup"; on: boolean; everyone: boolean; shared: number; changed: boolean };
type Skill = Pick<Row, "name" | "description" | "by" | "on"> & { body: string; text: string; files: { path: string; size: number }[]; version: number | null; versions: { version: number; note: string; at: number }[]; shared: { version: number; everyone: boolean; people: { id: string; name: string; hidden: boolean }[] } | null; pending: { text: string; now: string; files: string[] } | null };
type Choices = { everyone: boolean; files: number; ownerLinks: boolean; people: { id: string; name: string; agent: boolean; on: boolean; hidden: boolean }[] };
const MADE = { you: "Made by you", company: "Shared by an admin", hermes: "Built in", koup: "Built in" };
const at = (name = "") => `/settings/skills${name && `/${encodeURIComponent(name)}`}`, path = (name: string) => `/skills/${encodeURIComponent(name)}`;
const title = (text: string) => (text[0]?.toUpperCase() ?? "") + text.slice(1).replaceAll("-", " ");
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

/** How a skill is called and where it stands. The ones that come with Hermes get a plain name and group. */
function shown(skill: Pick<Row, "name" | "description" | "by"> & { category?: string }): { name: string; text: string; group: string; icon: IconName } {
  const known = skill.by === "hermes" || skill.by === "koup" ? NAMES.get(skill.name) : undefined;
  return known ?? { name: title(skill.name), text: skill.description, group: skill.by === "you" ? "Made by you" : skill.by === "company" ? "Shared with you" : title(skill.category ?? "") || "Other", icon: skill.by === "hermes" || skill.by === "koup" ? "file" : "spark" };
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
  const { data, error, reload } = useLoad(() => api<Row[]>("/skills"), [], "skills"), [query, setQuery] = useState(""), [tab, setTab] = useState("all"), [making, setMaking] = useState(false);
  const all = (data ?? []).map((skill) => ({ ...skill, look: shown(skill) })), words = query.trim().toLowerCase();
  const order = ["Made by you", "Shared with you", ...GROUPS.map((group) => group.name)], place = (name: string) => order.includes(name) ? order.indexOf(name) : order.length;
  const groups = [...new Set(all.map((skill) => skill.look.group))].sort((a, b) => place(a) - place(b) || a.localeCompare(b));
  const found = all.filter((skill) => `${skill.look.name} ${skill.look.text} ${skill.name} ${skill.description}`.toLowerCase().includes(words) && (tab === "all" || (tab === "off" ? !skill.on : skill.look.group === tab)));
  const chip = (key: string, label: string, number: number) => <button key={key} className={`ch ${tab === key ? "on" : ""}`} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}<em>{number}</em></button>;
  const note = (skill: Row) => skill.by === "you" ? skill.everyone ? "Everyone has it" : skill.shared ? `Shared with ${skill.shared}` : "Only you" : skill.by === "company" ? "Shared with you" : "Built in";
  return <><Title text={`Ways of working your agent can follow.${data ? ` ${all.length} in all, ${all.filter((skill) => skill.on).length} on.` : ""}`} action={<button className="btn p" onClick={() => setMaking(true)}><Icon name="plus" />New skill</button>}>Skills</Title>
    <div className="bar"><Look label="Search skills" value={query} onChange={setQuery} /><div className="chs">{chip("all", "All", all.length)}{groups.map((group) => chip(group, group, all.filter((skill) => skill.look.group === group).length))}{chip("off", "Off", all.filter((skill) => !skill.on).length)}</div></div><Oops error={error} />
    {data && !found.length && <p className="none">{tab === "off" && !words ? "All skills are on." : "Nothing found."}</p>}
    {groups.map((group) => { const rows = found.filter((skill) => skill.look.group === group); return rows.length > 0 && <section key={group}><h2 className="sec">{group}</h2><div className="cds">{rows.map((skill) => <div className={`sc ${skill.on ? "" : "is-off"}`} key={skill.name}><button className="hit" aria-label={`Open ${skill.look.name}`} onClick={() => go(at(skill.name))} /><div className="st"><Badge icon={skill.look.icon} /><Switch on={skill.on} label={skill.look.name} onChange={(on) => void attempt(() => api(path(skill.name), "PATCH", { on })).then(reload)} /></div>
      <b>{skill.look.name}</b><p>{skill.look.text}</p><span className="sf">{note(skill)}{skill.changed && <span className="tag am">Change not pushed</span>}</span></div>)}</div></section>; })}
    {name && <Viewer key={name} me={me} name={name} reload={reload} />}{making && <Pop title="New skill" close={() => setMaking(false)}><NewSkill me={me} done={(made) => { setMaking(false); void reload(); go(at(made)); }} /></Pop>}</>;
}

const SAVE = 'Save it with your skill tool in the category "my-skills". Then tell me in a few words what it does and when you will use it.';
function NewSkill({ me, done }: { me: Me; done: (name: string) => void }) {
  const [how, setHow] = useState<"say" | "chat" | "write" | "">(""), [busy, setBusy] = useState(false), chats = useLoad(() => api<ChatRow[]>("/chats"), []);
  const send = (where: string, text: string) => attempt(async () => { const { id } = await api<{ id: string }>(where, "POST", { text, files: [], model: me.defaultModel, effort: "medium" }); go(`/chat/${id}`); });
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    if (how === "say") await send("/chats", `Make a new skill from this. ${SAVE}\n\n${data.text}`);
    else if (how === "chat") await send(`/chats/${data.chat}/messages`, `Make a skill from how we worked in this chat, so it goes the same way next time. ${SAVE}`);
    else { let made = ""; if (await attempt(async () => { made = (await api<{ name: string }>("/skills", "POST", data)).name; })) done(made); }
    setBusy(false);
  };
  if (!how) return <div className="ways">{([["say", "chat", "Describe it", "Say what it should do and your agent writes it"], ["chat", "spark", "From a chat", "Turn work you already did into a skill"], ["write", "file", "Write it yourself", "Start with an empty page"]] as const).map(([key, icon, label, text]) => <button key={key} onClick={() => setHow(key)}><Badge icon={icon} /><span><b>{label}</b><span className="small">{text}</span></span><Icon name="next" /></button>)}</div>;
  return <><button className="back" onClick={() => setHow("")}>← Other ways</button>
    <form className="frm wide-f plain" key={how} onSubmit={submit}>{how === "say" ? <><label>What should your agent learn?<textarea name="text" required rows={5} placeholder="For example: when I ask for a client report, start with leads, then cost, and end with one next step" /></label><p className="small">Your agent writes the skill in a new chat. You can read and change it here afterwards.</p></>
      : how === "chat" ? chats.data?.length ? <><label>Which chat went well?<PickChat rows={chats.data.slice(0, 30)} /></label><p className="small">Your agent writes the skill in that chat.</p></> : <p className="small">{chats.data ? "You have no chats yet." : "Loading…"}</p>
      : <><Field label="Name" name="name" maxLength={60} placeholder="For example client report" /><Field label="When should it be used?" name="description" maxLength={1024} placeholder="For example when someone asks for a client report" /><label>The steps<textarea name="body" required rows={9} placeholder={"1. Check which client and which days are meant.\n2. Get the numbers.\n3. …"} /></label></>}
      <div><button className="btn p" disabled={busy || (how === "chat" && !chats.data?.length)}>{busy ? "One moment…" : how === "write" ? "Save skill" : "Make it"}</button></div></form></>;
}

function Viewer({ me, name, reload: reloadList }: { me: Me; name: string; reload: () => Promise<void> | void }) {
  const { data: skill, error, reload } = useLoad(() => api<Skill>(path(name)), [name], `skill ${name}`), [tab, setTab] = useState("read"), [editing, setEditing] = useState(false), [seeing, setSeeing] = useState(false), [sharing, setSharing] = useState(false);
  const [open, setOpen] = useState<{ key: string; text: string | null } | null>(null);
  const change = async (work: () => Promise<unknown>, said?: string) => { const worked = await attempt(work); if (worked && said) toast(said); await reload(); void reloadList(); return worked; };
  const leave = () => go(at()), [full, setFull] = useState(false);
  // While someone is writing, a click beside it must not throw the text away.
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !editing && !document.querySelector("dialog[open]")) leave(); }; addEventListener("keydown", key); return () => removeEventListener("keydown", key); }, [editing]);
  const wrap = (label: string, small: string, inside: React.ReactNode) => <><div className="shade" onClick={() => { if (!editing) leave(); }} /><aside className={`drawer ${full ? "full" : ""}`} aria-label={label}><div className="dt"><span className="small">{small}</span><button className="ic big-b" aria-label={full ? "Smaller" : "Full screen"} title={full ? "Smaller" : "Full screen"} onClick={() => setFull(!full)}><Icon name="full" /></button><button className="ic" aria-label="Close" onClick={leave}><Icon name="x" /></button></div><div className="din">{inside}</div></aside></>;
  if (!skill) return wrap(name, "", <Oops error={error} />);
  const own = skill.by === "you", share = own && me.role === "owner", others = skill.shared?.people.length ?? 0, look = shown(skill);
  const copy = () => void attempt(async () => { const made = await api<{ name: string }>(`${path(name)}/copy`, "POST"); void reloadList(); toast("This copy is yours. Change it as you like."); go(at(made.name)); });
  const push = () => change(() => api(`${path(name)}/push`, "POST"), `Pushed to ${others}. They use it from their next message.`);
  const peek = async (key: string, query: string) => { if (open?.key === key) return setOpen(null); await attempt(async () => setOpen({ key, text: (await api<{ text: string | null }>(`${path(name)}/file?${query}`)).text })); };
  const save = async (form: HTMLFormElement, alsoPush: boolean) => {
    if (await change(() => api(path(name), "PUT", Object.fromEntries(new FormData(form))), alsoPush ? undefined : others ? "Saved for you. The others keep their version until you push." : "Saved. It counts from your next message.")) { setEditing(false); if (alsoPush) await push(); }
  };
  const tabs = [["read", "Read"], ...(skill.files.length ? [["files", `Files ${skill.files.length}`]] : []), ...(own ? [["versions", "Versions"]] : []), ...(share ? [["who", "Shared with"]] : [])];
  return <>{wrap(look.name, `${MADE[skill.by]}${skill.version ? ` · Version ${skill.version}` : ""} · /${name}`, <><div className="dh"><Badge big icon={look.icon} /><div><h1>{look.name}</h1><p className="small">{look.text}</p></div><Switch on={skill.on} label={look.name} onChange={(on) => void change(() => api(path(name), "PATCH", { on }))} /></div>
    <div className="acts">{skill.on && <button className="btn p" onClick={() => { draft.text = `/${name} `; go("/"); }}><Icon name="chat" />Use in a chat</button>}{share && <button className="btn" onClick={() => setSharing(true)}><Icon name="share" />Share</button>}{own ? <button className="btn" onClick={() => { setTab("read"); setEditing(true); }}>Edit</button> : skill.by !== "koup" && <button className="btn" onClick={copy}>Make my own copy</button>}
      {own && <Remove onClick={async () => { if (await ask(`Delete "${look.name}"?${others ? ` The ${others} others lose it too.` : ""}`)) void attempt(() => api(path(name), "DELETE")).then((worked) => { if (worked) { void reloadList(); leave(); } }); }}>Delete</Remove>}</div>
    {tabs.length > 1 && <div className="tabs">{tabs.map(([key, label]) => <button key={key} className={tab === key ? "on" : ""} aria-pressed={tab === key} onClick={() => { setTab(key!); setEditing(false); setOpen(null); }}>{label}</button>)}</div>}
    <div className="doc-t">{tab === "read" && editing ? <form className="frm wide-f plain" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "push"); }}>
      <label>When should it be used?<textarea name="description" required rows={3} maxLength={1024} defaultValue={skill.description} /></label><label>The steps<textarea name="body" className="ta" required rows={18} defaultValue={skill.body} /></label>
      {others > 0 && <p className="small">{count(others, "other")} {others === 1 ? "uses" : "use"} this skill. They keep version {skill.shared!.version} until you push.</p>}
      <div>{others > 0 && <button className="btn p" value="push">Save and push to {others}</button>}<button className={others ? "btn" : "btn p"} value="save">{others ? "Save for me only" : "Save"}</button><button type="button" className="btn" onClick={() => setEditing(false)}>Cancel</button></div></form>
      : tab === "read" ? <>{skill.pending && <div className="hintbox"><b>You changed this skill.</b> The others still have version {skill.shared!.version}. <div className="acts"><button className="btn" aria-expanded={seeing} onClick={() => setSeeing(!seeing)}>{seeing ? "Hide the change" : "See the change"}</button><button className="btn p" onClick={() => void push()}>Push to {others}</button></div></div>}
        {skill.pending && seeing && <><Change before={skill.pending.text} after={skill.pending.now} />{skill.pending.files.length > 0 && <p className="small">Files that changed: {skill.pending.files.join(", ")}</p>}</>}
        {skill.by === "company" && <div className="hintbox">An admin keeps this skill up to date. New versions arrive by themselves.</div>}<Text text={skill.body} /></>
      : tab === "files" ? <Card>{skill.files.map((file) => <div key={file.path}><button className="li tap" aria-expanded={open?.key === file.path} onClick={() => void peek(file.path, `path=${encodeURIComponent(file.path)}`)}><span className="g"><b>{file.path}</b></span><span className="small">{file.size < 1000 ? `${file.size} B` : `${Math.round(file.size / 1000)} KB`}</span></button>{open?.key === file.path && <pre className="peek">{open.text ?? "This file is not text."}</pre>}</div>)}</Card>
      : tab === "versions" ? <Card>{skill.versions.map((item, i) => <div key={item.version}><div className="li"><div className="g"><b>Version {item.version}</b><div className="small">{item.note} · {new Date(item.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div></div>{i === 0 ? <span className="tag">Now</span> : <><button className="lk" aria-expanded={open?.key === `v${item.version}`} onClick={() => void peek(`v${item.version}`, `path=SKILL.md&version=${item.version}`)}>Compare</button><button className="btn" onClick={() => void change(() => api(`${path(name)}/back`, "POST", { version: item.version }), others ? "Done for you. Push it to give it to the others." : `Version ${item.version} is back.`)}>Go back</button></>}</div>
        {open?.key === `v${item.version}` && <div className="peek"><p className="small">From version {item.version} to now:</p><Change before={open.text ?? ""} after={skill.text} /></div>}</div>)}</Card>
      : <>{skill.shared?.everyone && <p className="small">Everyone has this skill, also people and agents you add later.</p>}{others ? <Card>{skill.shared!.people.map((person) => <div className="li" key={person.id}><Pic name={person.name} /><div className="g"><b>{person.name}</b><div className="small">{person.hidden ? "Has an own skill with this name, so that one is used" : `Has version ${skill.shared!.version}`}</div></div></div>)}</Card> : <p className="small">Only you have this skill.</p>}<button className="btn" onClick={() => setSharing(true)}>{others ? "Change who has it" : "Share"}</button></>}</div></>)}
    {sharing && <Pop title={`Share "${look.name}"`} close={() => setSharing(false)}><Share name={name} done={() => { setSharing(false); setTab("who"); void reload(); void reloadList(); }} /></Pop>}</>;
}

function Share({ name, done }: { name: string; done: () => void }) {
  const { data, error } = useLoad(() => api<Choices>(`${path(name)}/share`), [name]), [picked, setPicked] = useState<{ everyone: boolean; ids: string[] } | null>(null);
  if (!data) return <Oops error={error} />;
  const now = picked ?? { everyone: data.everyone, ids: data.people.filter((person) => person.on).map((person) => person.id) }, has = (id: string) => now.everyone || now.ids.includes(id), number = data.people.filter((person) => has(person.id)).length;
  const list = (agent: boolean) => data.people.some((person) => person.agent === agent) && <><h2 className="lab">{agent ? "Agents" : "People"}</h2><Card>{data.people.filter((person) => person.agent === agent).map((person) => <div className="li" key={person.id}><Pic name={person.name} /><div className="g"><b>{person.name}</b>{person.hidden && <div className="small">Has an own skill with this name, so the shared one is not used</div>}</div><Switch on={has(person.id)} label={person.name} disabled={now.everyone} onChange={(on) => setPicked({ everyone: false, ids: on ? [...now.ids, person.id] : now.ids.filter((id) => id !== person.id) })} /></div>)}</Card></>;
  return <><p className="small">They can use it from their next message and read all of it{data.files ? `, also the ${count(data.files, "file")} in it` : ""}. Only you can change it.</p>
    {data.ownerLinks && <p className="hintbox warn">This skill uses direct links that only your own agent has. Those steps will not work for others. Read it before you share it.</p>}
    <Card><div className="li"><div className="g"><b>Everyone</b><div className="small">All people and agents, also new ones</div></div><Switch on={now.everyone} label="Everyone" onChange={(everyone) => setPicked({ ...now, everyone })} /></div></Card>{list(false)}{list(true)}
    <button className="btn p" onClick={() => void attempt(() => api(`${path(name)}/share`, "PUT", { everyone: now.everyone, people: now.ids })).then((worked) => { if (worked) { toast(number || now.everyone ? `Shared with ${now.everyone ? "everyone" : number}.` : "Only you have this skill now."); done(); } })}>{now.everyone ? "Share with everyone" : number ? `Share with ${number}` : "Keep it only for me"}</button></>;
}
function PickChat({ rows }: { rows: { id: string; title: string }[] }) { const [chat, setChat] = useState(rows[0]!.id); return <Pick label="Which chat went well?" name="chat" className="wide-k" value={chat} options={rows.map((row) => [row.id, row.title] as const)} onChange={setChat} />; }
