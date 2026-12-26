import { useState } from "react";
import { api, ROLES, type AppRow, type ArtifactRow, type ChatRow, type Item, type Job, type Level, type Me, type Role, type Who } from "./api.ts";
import { Days, Rank, short, sum, Tile, TIMES, type Tokens } from "./analytics.tsx";
import { Library } from "./artifacts.tsx";
import { Items } from "./chat.tsx";
import { ConnectApps, Logo, type AppsOf } from "./connect.tsx";
import { useSignIns, viaHermes } from "./sign-in.ts";
import { Badge, Box, LEVELS, levelFrom, LevelPick, Pic, Pop, Title } from "./parts.tsx";
import { Back, Card, Field, Oops, Schedules, signIn } from "./settings.tsx";
import { Pick, ask, attempt, Empty, go, Icon, Switch, toast, useLoad } from "./ui.tsx";

type Memory = { kind: string; text: string }[];
type Person = { id: string; name: string; email: string; role: Role; active: boolean; /** Only for the owner. */ apps?: Record<string, { can_use: number; can_change: number }> };
type PersonFull = Omit<Person, "apps"> & { profile: string; chats: ChatRow[]; memory: Memory; tools: { id: string; label: string; on: boolean }[]; apps: AppRow[]; ownApps: AppRow[] };
const giveApp = (person: string, app: string, level: Level) => api(`/people/${person}/access`, "PATCH", { app, can_use: level !== "off", can_change: level === "ask" || level === "auto", auto: level === "auto" });

export function PeoplePage({ me }: { me: Me }) {
  const owner = me.role === "owner", { data, error, reload } = useLoad(() => api<Person[]>("/people"), [], "people"), apps = useLoad(async () => owner ? await api<AppRow[]>("/company") : [], [], "company"), [busy, setBusy] = useState(false), [adding, setAdding] = useState(false);
  const add = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const form = new FormData(event.currentTarget), body = { ...Object.fromEntries(form), apps: form.getAll("apps") } as Record<string, unknown>;
    let made = "";
    if (await attempt(async () => { made = (await api<{ id: string }>("/people", "POST", body)).id; })) { toast(`${body.name} is added.`); go(`/settings/people/${made}`); } else void reload();
    setBusy(false);
  };
  return <><Title text="Each person has their own bot, chats and memory." action={<button className="btn p" onClick={() => setAdding(true)}><Icon name="plus" />Add person</button>}>People</Title><Oops error={error || apps.error} />
    {data && <Card>{data.map((person) => <button className={`li ${person.active ? "" : "is-off"}`} key={person.id} onClick={() => go(`/settings/people/${person.id}`)}><Pic name={person.name} /><span className="g"><b>{person.name}</b><small>{person.email}</small></span><span className="small">{!person.active ? "Turned off" : ROLES[person.role]}</span><Icon name="next" /></button>)}</Card>}
    {adding && <Pop title="Add a person" close={() => setAdding(false)}><form className="frm plain" onSubmit={add}><Field label="Name" name="name" autoFocus /><Field label="Email" name="email" type="email" autoComplete="off" /><Field label="First password" name="password" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" />
      {owner && Boolean(apps.data?.length) && <fieldset className="ticks"><legend>Apps they can use</legend>{apps.data!.map((app) => <label key={app.id}><input type="checkbox" name="apps" value={app.id} /><span><b>{app.name}</b><span className="small">{app.meta ? "Reads your ad accounts" : app.url}</span></span></label>)}<p className="small">They can only read. You can change this later on their page.</p></fieldset>}
      <div><button className="btn p" disabled={busy}>{busy ? "Creating, up to a minute…" : "Add person"}</button></div></form></Pop>}</>;
}

/** The button and the window to delete someone. The name must be typed, because nothing comes back. */
function DeletePerson({ person }: { person: Omit<Person, "apps"> }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [typed, setTyped] = useState(""), same = typed.trim().toLowerCase() === person.name.trim().toLowerCase();
  const remove = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    if (await attempt(() => api(`/people/${person.id}`, "DELETE", { name: typed }))) { toast(`${person.name} is deleted.`); go("/settings/people"); } else setBusy(false);
  };
  return <><div className="item"><span>Delete this person<br /><span className="small">Their chats, memory, files and schedules are gone for good.</span></span><button className="btn r" onClick={() => setOpen(true)}>Delete</button></div>
    {open && <Pop title={`Delete ${person.name}?`} close={() => !busy && setOpen(false)}><form className="frm plain" onSubmit={remove}><p className="small">Their chats, memory, files and schedules are deleted for good. Artifacts and bots that other people use are kept. The lists of uploads and tokens keep their name.</p>
      <Field label={`Type "${person.name}" to go on`} name="name" autoComplete="off" data-first value={typed} onChange={(event) => setTyped(event.target.value)} /><div><button className="btn r" disabled={!same || busy}>{busy ? "Deleting, up to a minute…" : "Delete for good"}</button>{!busy && <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>}</div></form></Pop>}</>;
}
const Top = ({ person, more }: { person: Omit<Person, "apps">; more?: string }) => <><Back to="/settings/people">People</Back><div className="phead"><Pic name={person.name} big /><div><h1>{person.name}</h1><p className="small">{person.email} · {ROLES[person.role]}{person.active ? "" : " · Turned off"}{more}</p></div></div></>;
/** What an admin sees of a person: the token use, and the button to delete them. */
export function PersonShort({ me, id }: { me: Me; id: string }) {
  const { data, error } = useLoad(() => api<Person>(`/people/${id}`), [id], `person ${id}`);
  if (!data) return <><Back to="/settings/people">People</Back><Oops error={error} /></>;
  return <><Top person={data} /><div className="stack"><TokenBox id={id} />{data.id !== me.id && <Box title="Account">{data.role === "user" && <NewPassword person={data} />}<DeletePerson person={data} /></Box>}</div></>;
}

/** For someone who forgot their password. */
function NewPassword({ person }: { person: { id: string; name: string } }) {
  const [open, setOpen] = useState(false), close = () => setOpen(false);
  const save = (event: React.FormEvent<HTMLFormElement>) => { event.preventDefault(); void attempt(() => api(`/people/${person.id}`, "PATCH", Object.fromEntries(new FormData(event.currentTarget)))).then((worked) => { if (worked) { close(); toast("The password is changed."); } }); };
  return <div className="item"><span>Password<br /><span className="small">Set a new one when they forgot it.</span></span><button className="btn" onClick={() => setOpen(true)}>Set new password</button>
    {open && <Pop title={`New password for ${person.name}`} close={close}><form className="frm plain" onSubmit={save}><Field label="New password" name="password" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" autoFocus /><div><button className="btn p">Set password</button></div></form></Pop>}</div>;
}

/** One person, for the owner. The fourth part of the address opens one of their chats, or a list. */
export function PersonPage({ id, part }: { id: string; part?: string }) {
  const { data, error, reload } = useLoad(() => api<PersonFull>(`/people/${id}`), [id], `person ${id}`), jobs = useLoad(() => api<Job[]>(`/people/${id}/schedules`), [id], `person jobs ${id}`), [all, setAll] = useState(false);
  if (!data) return <><Back to="/settings/people">People</Back><Oops error={error} /></>;
  const base = `/settings/people/${id}`, change = (path: string, method: string, body?: unknown) => void attempt(() => api(`/people/${id}${path}`, method, body)).then(reload);
  const head = (title: string, text: string) => <><Back to={base}>{data.name}</Back><Title text={text}>{title}</Title></>;
  if (part === "artifacts") return <>{head("Artifacts", `What the bot of ${data.name} made.`)}<Library path={`/people/${id}/artifacts`} person={id} /></>;
  if (part === "schedules") return <>{head("Schedules", `Work the bot of ${data.name} does by itself.`)}<Oops error={jobs.error} />{jobs.data && <Schedules jobs={jobs.data} base={`/people/${id}/schedules`} reload={jobs.reload} />}</>;
  if (part === "memory") return <>{head("Memory", `What the bot of ${data.name} knows.`)}<Box>{data.memory.map((entry) => <div className="item" key={entry.kind + entry.text}><span>{entry.text}</span><button className="ic" aria-label={`Delete ${entry.text}`} title="Delete" onClick={async () => { if (await ask("Delete this from the memory?")) change("/memory", "DELETE", entry); }}><Icon name="trash" /></button></div>)}{!data.memory.length && <p className="none">Nothing saved yet.</p>}</Box></>;
  const row = (to: string, title: string, text: string) => <button className="item" onClick={() => go(`${base}/${to}`)}><span>{title}<br /><span className="small">{text}</span></span><Icon name="next" /></button>;
  return <><Top person={data} more={` · Profile ${data.profile}`} /><div className="halves cols"><div>
    <Box title="Company apps" text="What their bot may do.">{data.apps.map((app) => <div className="item" key={app.id}><Badge name={app.name} /><span>{app.name}</span>{app.meta ? <button className="lk" onClick={() => go("/settings/meta")}>{LEVELS[levelFrom(app)][0]} · Choose</button> : <LevelPick label={`${app.name} for ${data.name}`} level={levelFrom(app)} onChange={(level) => void attempt(() => giveApp(id, app.id, level)).then(reload)} />}</div>)}{!data.apps.length && <p className="none">No company apps yet.</p>}
      {data.ownApps.map((app) => <div className="item" key={app.id}><Badge name={app.name} /><span>{app.name}<br /><span className="small">Added by {data.name}{viaHermes(app.url) ? "" : ` · ${app.url}`}</span></span><button className="lk" onClick={async () => { if (await ask(`Remove ${app.name}?`, "Remove")) change(`/apps/${app.id}`, "DELETE"); }}>Remove</button></div>)}</Box>
    <TokenBox id={id} />
    <Box title="Chats" text="Read only. Every visit is logged.">{data.chats.slice(0, all ? undefined : 5).map((chat) => <button className="item" key={chat.id} onClick={() => go(`${base}/${chat.id}`)}><span>{chat.title}<br /><span className="small">{new Date(chat.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></span><Icon name="next" /></button>)}
      {data.chats.length > 5 && !all && <button className="lk" onClick={() => setAll(true)}>Show all {data.chats.length}</button>}{!data.chats.length && <p className="none">No chats yet.</p>}</Box></div><div>
    <Box title="Built-in tools">{data.tools.map((tool) => <div className="item slim" key={tool.id}><span>{tool.label}</span><Switch on={tool.on} label={tool.label} onChange={(on) => change("/tools", "PATCH", { tool: tool.id, on })} /></div>)}</Box>
    <Box title="Work and memory">{row("artifacts", "Artifacts", "Charts, reports and pages")}{row("schedules", "Schedules", jobs.data ? jobs.data.length ? `${jobs.data.filter((job) => job.on).length} on, ${jobs.data.length} in all` : "None" : jobs.error || "…")}{row("memory", "Memory", data.memory.length === 1 ? "1 thing it knows" : `${data.memory.length} things it knows`)}</Box>
    <Box title="Account">{data.role !== "owner" && <div className="item"><span>Role<br /><span className="small">An admin can add and delete people, make bots and see the token use.</span></span><Pick label="Role" value={data.role} options={[["user", "User"], ["admin", "Admin"]]} onChange={(role) => change("", "PATCH", { admin: role === "admin" })} /></div>}{data.role !== "owner" && <div className="item"><span>Can log in<br /><span className="small">Off stops their work and pauses their schedules. Chats are kept.</span></span><Switch on={data.active} label="Can log in" onChange={(active) => change("", "PATCH", { active })} /></div>}
      <NewPassword person={data} />{data.role !== "owner" && <DeletePerson person={data} />}</Box></div></div></>;
}
/** What one person's agent used. The details are in Analytics. */
function TokenBox({ id }: { id: string }) {
  const [days, setDays] = useState("30"), { data, error } = useLoad(() => api<Tokens>(`/people/${id}/tokens?days=${days}`), [id, days], `person tokens ${id} ${days}`), one = data?.who[0];
  return <Box title="Token use" text="How much AI their bot used." action={<Pick label="Time" value={days} options={[...TIMES]} onChange={setDays} />}><Oops error={error} />{data && (!one ? <p className="none">Nothing used in this time.</p> : <><div className="an-ts"><Tile name="Tokens used" value={short(one.used)} /><Tile name="Written by the AI" value={short(one.output)} /><Tile name="Read again" value={short(one.cached)} /></div>
    <Days unit="tokens" points={data.days.map((day) => ({ day, value: sum(data.daily.filter((row) => row.day === day), (row) => row.used) }))} />{data.chats.length > 0 && <><h3 className="tk-h">Chats that used the most</h3><Rank unit="tokens" rows={data.chats.slice(0, 5).map((chat) => ({ id: chat.id, label: chat.title, total: chat.used }))} /></>}<button className="lk tk-a" onClick={() => go(`/analytics/tokens/${id}`)}>Open in Analytics</button></>)}</Box>;
}
export function PersonChat({ id, chat }: { id: string; chat: string }) {
  const { data, error } = useLoad(() => api<{ title: string; items: Item[]; artifacts: ArtifactRow[] }>(`/people/${id}/chats/${chat}`), [id, chat]);
  return <><Back to={`/settings/people/${id}`}>Back to the person</Back><Oops error={error} />{data && <><Title text="Read only. This visit is logged.">{data.title}</Title><div className="col" style={{ margin: 0 }}><Items items={data.items} artifacts={data.artifacts} readOnly person={id} /></div></>}</>;
}

/** Each company app, and when it is open, who may use it. */
export function AccessPage() {
  const { data, error, reload } = useLoad(() => api<{ apps: AppRow[]; people: Who[]; agents: Who[] }>("/access"), [], "access"), [adding, setAdding] = useState(false), [open, setOpen] = useState("");
  const set = (one: Who, agent: boolean, app: AppRow, level: Level) => void attempt(() => agent ? api(`/bots/${one.id}/apps`, "PATCH", { app: app.id, level }) : giveApp(one.id, app.id, level)).then(reload);
  const remove = async (app: AppRow) => { if (await ask(`Remove ${app.name} for everyone?`, "Remove")) void attempt(() => api(`/company/${app.id}`, "DELETE")).then(reload); };
  const users = (app: AppRow) => [...data!.people, ...data!.agents].filter((one) => (one.levels[app.id] ?? "off") !== "off").length;
  const rows = (title: string, list: Who[], agent: boolean, app: AppRow) => list.length > 0 && <><h4>{title}</h4>{list.map((one) => <div className="item slim" key={one.id}><Pic name={one.name} face={agent ? one.face : undefined} /><span>{one.name}{!one.active && <span className="small"> · Turned off</span>}</span><LevelPick label={`${app.name} for ${one.name}`} level={one.levels[app.id] ?? "off"} onChange={(level) => set(one, agent, app, level)} /></div>)}</>;
  const apps: AppsOf = { path: "/company", error, ready: Boolean(data), on: (data?.apps ?? []).map((app) => ({ ...app, own: true })), more: [], reload: () => void reload(), remove: (app) => void remove(app) };
  useSignIns(apps.on, apps.reload);
  return <><Title text="Connect an app once, then choose who may use it." action={<button className="btn p" onClick={() => setAdding(true)}><Icon name="plus" />Connect apps</button>}>Company apps</Title><Oops error={error} />
    {data && (data.apps.length ? <Card>{data.apps.map((app) => <div className="acc" key={app.id}><button className="li" aria-expanded={!app.meta && open === app.id} onClick={() => app.meta ? go("/settings/meta") : setOpen(open === app.id ? "" : app.id)}><Logo name={app.name} url={app.url} /><span className="g"><b>{app.name}</b><small>{app.status === "connected" ? `${users(app) || "Nobody"} ${users(app) === 1 ? "uses" : "use"} it`.replace("Nobody use", "Nobody uses") : "Needs a sign-in"}</small></span><Icon name={app.meta ? "next" : "down"} /></button>
      {!app.meta && open === app.id && <div className="acc-in">{app.status !== "connected" && <button className="btn p" onClick={() => signIn(app, reload)}>Sign in</button>}{rows("People", data.people, false, app)}{rows("Bots", data.agents, true, app)}<button className="lk q-red" onClick={() => void remove(app)}>Remove {app.name}</button></div>}</div>)}</Card> : <Empty>No company apps yet.</Empty>)}
    {adding && <ConnectApps apps={apps} whose="you until you choose who else" close={() => setAdding(false)} />}</>;
}
