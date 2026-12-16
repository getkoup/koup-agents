import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, type AppRow, type ChatRow, type Item, type Job, type Me } from "./api.ts";
import { Items } from "./chat.tsx";
import { attempt, Empty, go, Head, Switch, toast, useLoad } from "./ui.tsx";

type Memory = { kind: string; text: string }[];
type Person = { id: string; name: string; email: string; role: string; active: boolean; apps: Record<string, { can_use: number; can_change: number }> };
type PersonFull = Omit<Person, "apps"> & { profile: string; chats: ChatRow[]; memory: Memory; tools: { id: string; label: string; on: boolean }[]; apps: AppRow[]; ownApps: AppRow[] };
const Back = ({ to, children }: { to: string; children: ReactNode }) => <button className="back" onClick={() => go(to)}>← {children}</button>;
const Oops = ({ error }: { error: string }) => error ? <p className="err" role="alert">{error}</p> : null;

/** A one-time schedule that already ran. */
const finished = (job: Job) => !job.on && !job.next && Boolean(job.last);
export function Schedules({ jobs, base, reload, openChat }: { jobs: Job[]; base: string; reload: () => void; openChat?: boolean }) {
  const change = (work: () => Promise<unknown>) => void attempt(work).then(reload);
  if (!jobs.length) return <Empty>No schedules yet. Ask in a chat, for example "Check my ads every morning at 9".</Empty>;
  return <>{jobs.map((job) => <div className="li" key={job.id}><div className="g"><b>{job.name}</b><div className="small">{job.when} · {finished(job) ? "Finished" : job.on ? job.next ? `Next: ${new Date(job.next).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "On" : "Paused"}</div></div>
    {openChat && job.chatId && <button className="btn" onClick={() => go(`/chat/${job.chatId}`)}>Open chat</button>}
    {!finished(job) && <Switch on={job.on} label={job.name} onChange={(on) => change(() => api(`${base}/${job.id}`, "PATCH", { on }))} />}<button className="btn r" onClick={() => { if (confirm(`Delete "${job.name}"?`)) change(() => api(`${base}/${job.id}`, "DELETE")); }}>Delete</button></div>)}</>;
}
const MemoryList = ({ memory, path, reload }: { memory: Memory; path: string; reload: () => void }) => memory.length
  ? <>{memory.map((entry) => <div className="li" key={entry.kind + entry.text}><div className="g">{entry.text}</div><button className="btn r" onClick={() => void attempt(() => api(path, "DELETE", entry)).then(reload)}>Delete</button></div>)}</>
  : <Empty>Nothing saved yet.</Empty>;

function AddApp({ path, reload }: { path: string; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const form = event.currentTarget, data = Object.fromEntries(new FormData(form));
    if (await attempt(async () => { const result = await api(path, "POST", data); if (result.status === "sign_in") location.assign(result.url); else toast(`${data.name} is added.`); })) form.reset();
    setBusy(false); reload();
  };
  return <form className="form" onSubmit={submit}><input className="inp" name="name" aria-label="Name" placeholder="Name" required /><input className="inp" name="url" aria-label="MCP link" placeholder="MCP link" required /><input className="inp" name="key" type="password" autoComplete="off" aria-label="Key" placeholder="Key (if it needs one)" /><button className="btn p" disabled={busy}>{busy ? "Connecting…" : "Add"}</button></form>;
}

function MemoryPage() { const { data, error, reload } = useLoad(() => api<Memory>("/memory"), []); return <><Head title="Memory">What your Hermes remembers about you in every chat.</Head><Oops error={error} />{data && <MemoryList memory={data} path="/memory" reload={reload} />}</>; }
function SkillsPage() { const { data, error } = useLoad(() => api<{ name: string; description: string }[]>("/skills"), []); return <><Head title="Skills">Saved ways of working. Your Hermes can add more by itself.</Head><Oops error={error} />{data?.map((skill) => <div className="li" key={skill.name}><div className="g"><b>{skill.name}</b><div className="small">{skill.description}</div></div></div>)}</>; }
function AppsPage() {
  const { data, error, reload } = useLoad(() => api<{ mine: AppRow[]; company: AppRow[] }>("/apps"), []);
  return <><Head title="My apps">Only your own Hermes can use these. You can also ask for one in a chat.</Head><AddApp path="/apps" reload={reload} /><Oops error={error} />
    {data && !data.mine.length && <Empty>You have not added any yet.</Empty>}
    {data?.mine.map((app) => <div className="li" key={app.id}><div className="g"><b>{app.name}</b><div className="small">{app.status === "connected" ? "Connected" : "Needs a sign-in"} · {app.url}</div></div>
      {app.status !== "connected" && <button className="btn" onClick={() => void attempt(async () => { const result = await api(`/apps/${app.id}`, "POST", {}); if (result.status === "sign_in") location.assign(result.url); else reload(); })}>Sign in</button>}
      <button className="btn r" onClick={() => { if (confirm(`Remove ${app.name}?`)) void attempt(() => api(`/apps/${app.id}`, "DELETE")).then(reload); }}>Remove</button></div>)}
    {data && data.company.length > 0 && <><h2 style={{ marginTop: 22 }}>From the company</h2>{data.company.map((app) => <div className="li" key={app.id}><div className="g"><b>{app.name}</b><div className="small">{app.can_change ? "You can read and make changes" : "You can read"}</div></div></div>)}</>}</>;
}
function LookPage({ me, look }: { me: Me; look: (patch: Partial<Me>) => void }) {
  return <><Head title="Appearance">Only you see this.</Head><div className="li"><div className="g"><b>Dark mode</b></div><Switch on={me.dark} label="Dark mode" onChange={(dark) => look({ dark })} /></div>
    <div className="li"><div className="g"><b>Colour</b></div><div className="sws">{["green", "blue", "plum", "orange"].map((color) => <button key={color} data-c={color} className={me.color === color ? "on" : ""} aria-label={color} aria-pressed={me.color === color} onClick={() => look({ color })} />)}</div></div></>;
}
function PasswordPage() {
  return <><Head title="Password">You stay logged in here. Other devices are logged out.</Head><form className="form" onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget; void attempt(() => api("/password", "POST", Object.fromEntries(new FormData(form)))).then((worked) => { if (worked) { form.reset(); toast("Your password is changed."); } }); }}>
    <input className="inp" name="current" type="password" autoComplete="current-password" aria-label="Current password" placeholder="Current password" required /><input className="inp" name="next" type="password" autoComplete="new-password" minLength={8} aria-label="New password" placeholder="New password" required /><button className="btn p">Change</button></form></>;
}

function PeoplePage() {
  const { data, error, reload } = useLoad(() => api<Person[]>("/people"), []), [busy, setBusy] = useState(false);
  return <><Head title="People">Adding a person also creates their own Hermes profile.</Head>
    <form className="form" onSubmit={async (event) => { event.preventDefault(); setBusy(true); const form = event.currentTarget, body = Object.fromEntries(new FormData(form)); if (await attempt(() => api("/people", "POST", body))) { toast(`${body.name} is added with a new Hermes profile.`); form.reset(); } setBusy(false); void reload(); }}>
      <input className="inp" name="name" aria-label="Name" placeholder="Name" required /><input className="inp" name="email" type="email" autoComplete="off" aria-label="Email" placeholder="Email" required /><input className="inp" name="password" type="password" autoComplete="new-password" minLength={8} aria-label="First password" placeholder="First password" required /><button className="btn p" disabled={busy}>{busy ? "Creating, up to a minute…" : "Add person"}</button></form><Oops error={error} />
    {data?.map((person) => <button className="li" key={person.id} onClick={() => go(`/settings/people/${person.id}`)}><span className="av">{person.name[0]}</span><div className="g"><b>{person.name}</b><div className="small">{person.role === "owner" ? "Owner" : "User"} · {person.email}{person.active ? "" : " · Turned off"}</div></div></button>)}</>;
}
function PersonChat({ id, chat }: { id: string; chat: string }) {
  const { data, error } = useLoad(() => api<{ title: string; items: Item[] }>(`/people/${id}/chats/${chat}`), [id, chat]);
  return <><Back to={`/settings/people/${id}`}>All chats</Back><Oops error={error} />{data && <><h1 style={{ marginTop: 8 }}>{data.title}</h1><p className="small">Read only. This visit is logged.</p><Items items={data.items} readOnly person={id} /></>}</>;
}
function PersonPage({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => api<PersonFull>(`/people/${id}`), [id]), jobs = useLoad(() => api<Job[]>(`/people/${id}/schedules`), [id]), [tab, setTab] = useState("Chats");
  const change = (path: string, method: string, body?: unknown) => void attempt(() => api(`/people/${id}${path}`, method, body)).then(reload);
  if (!data) return <><Back to="/settings/people">People</Back><Oops error={error} /></>;
  return <><Back to="/settings/people">People</Back><h1 style={{ marginTop: 8 }}>{data.name}</h1><p className="small">{data.role === "owner" ? "Owner" : "User"} · {data.email} · Profile {data.profile}</p>
    <div className="tabs">{["Chats", "Memory", "Tools", "Schedules", "Account"].map((name) => <button key={name} className={tab === name ? "on" : ""} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div>
    {tab === "Chats" && (data.chats.length ? data.chats.map((chat) => <button className="li" key={chat.id} onClick={() => go(`/settings/people/${id}/${chat.id}`)}><div className="g"><b>{chat.title}</b><div className="small">{new Date(chat.at).toLocaleString()}</div></div></button>) : <Empty>No chats yet.</Empty>)}
    {tab === "Memory" && <MemoryList memory={data.memory} path={`/people/${id}/memory`} reload={reload} />}
    {tab === "Tools" && <>{data.apps.map((app) => <div key={app.id}><div className="li"><div className="g"><b>{app.name}</b><div className="small">Company app</div></div><Switch on={Boolean(app.can_use)} label={app.name} onChange={(can_use) => change("/access", "PATCH", { app: app.id, can_use })} /></div>
      <div className="li" style={{ paddingLeft: 18 }}><div className="g">Uploads and changes<div className="small">Asks for a yes each time</div></div><Switch on={Boolean(app.can_use && app.can_change)} disabled={!app.can_use} label={`${app.name} uploads and changes`} onChange={(can_change) => change("/access", "PATCH", { app: app.id, can_change })} /></div></div>)}
      {data.tools.map((tool) => <div className="li" key={tool.id}><div className="g"><b>{tool.label}</b></div><Switch on={tool.on} label={tool.label} onChange={(on) => change("/tools", "PATCH", { tool: tool.id, on })} /></div>)}
      {data.ownApps.map((app) => <div className="li" key={app.id}><div className="g"><b>{app.name}</b><div className="small">Added by {data.name} · {app.url}</div></div><button className="btn r" onClick={() => { if (confirm(`Remove ${app.name}?`)) change(`/apps/${app.id}`, "DELETE"); }}>Remove</button></div>)}</>}
    {tab === "Schedules" && <><Oops error={jobs.error} />{jobs.data && <Schedules jobs={jobs.data} base={`/people/${id}/schedules`} reload={jobs.reload} />}</>}
    {tab === "Account" && <>{data.role !== "owner" && <div className="li"><div className="g"><b>Can log in</b><div className="small">Turning this off stops what they are running and pauses their schedules. Their chats are kept.</div></div><Switch on={data.active} label="Can log in" onChange={(active) => change("", "PATCH", { active })} /></div>}
      <form className="form" onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget; void attempt(() => api(`/people/${id}`, "PATCH", Object.fromEntries(new FormData(form)))).then((worked) => { if (worked) { form.reset(); toast("The password is changed."); } }); }}><input className="inp" name="password" type="password" autoComplete="new-password" minLength={8} aria-label="New password" placeholder="New password" required /><button className="btn">Set password</button></form></>}</>;
}
function CompanyPage() {
  const apps = useLoad(() => api<AppRow[]>("/company"), []), people = useLoad(() => api<Person[]>("/people"), []);
  const reload = () => { void apps.reload(); void people.reload(); };
  return <><Head title="Company apps">Add it once, then choose who can use it. Keys stay in Koup.</Head><AddApp path="/company" reload={reload} /><Oops error={apps.error || people.error} />
    {apps.data && people.data && (apps.data.length ? <div className="grid"><table><thead><tr><th>App</th>{people.data.map((person) => <th key={person.id}>{person.name}</th>)}<th /></tr></thead><tbody>{apps.data.map((app) => <tr key={app.id}><td>{app.name}{app.practice && <div className="small">Practice data</div>}{app.status !== "connected" && <div><button className="back" onClick={() => void attempt(async () => { const result = await api(`/apps/${app.id}`, "POST", {}); if (result.status === "sign_in") location.assign(result.url); else reload(); })}>Sign in</button></div>}</td>
      {people.data!.map((person) => <td key={person.id}><Switch on={Boolean(person.apps[app.id]?.can_use)} label={`${app.name} for ${person.name}`} onChange={(can_use) => void attempt(() => api(`/people/${person.id}/access`, "PATCH", { app: app.id, can_use })).then(reload)} /></td>)}
      <td><button className="ic" aria-label={`Remove ${app.name}`} title="Remove" onClick={() => { if (confirm(`Remove ${app.name} for everyone?`)) void attempt(() => api(`/company/${app.id}`, "DELETE")).then(reload); }}>×</button></td></tr>)}</tbody></table></div> : <Empty>No company apps yet.</Empty>)}</>;
}
function UploadsPage() {
  const apps = useLoad(() => api<AppRow[]>("/company"), []), people = useLoad(() => api<Person[]>("/people"), []);
  return <><Head title="Uploads">Choose who can upload or make changes. Everyone else can still read. Each upload asks for a yes first.</Head><Oops error={apps.error || people.error} />
    {apps.data?.map((app) => <div key={app.id}><h2 style={{ marginTop: 20 }}>{app.name}</h2>{people.data?.map((person) => { const access = person.apps[app.id]; return <div className="li" key={person.id}><span className="av">{person.name[0]}</span><div className="g"><b>{person.name}</b><div className="small">{!access?.can_use ? `${app.name} is off for this person` : access.can_change ? "Can upload, with a yes each time" : "Can only read"}</div></div><Switch on={Boolean(access?.can_use && access.can_change)} disabled={!access?.can_use} label={`${app.name} uploads for ${person.name}`} onChange={(can_change) => void attempt(() => api(`/people/${person.id}/access`, "PATCH", { app: app.id, can_change })).then(people.reload)} /></div>; })}</div>)}</>;
}

const YOURS = [["memory", "Memory"], ["skills", "Skills"], ["apps", "My apps"], ["look", "Appearance"], ["password", "Password"]], OWNER = [["people", "People"], ["company", "Company apps"], ["uploads", "Uploads"]];
export function Settings({ me, path, top, look }: { me: Me; path: string; top: (title: string) => ReactNode; look: (patch: Partial<Me>) => void }) {
  const [, , section = "memory", id, chat] = path.split("/");
  useEffect(() => {
    const query = new URLSearchParams(location.search), added = query.get("added"), failed = query.get("signin_failed");
    if (added) toast(`${added} is connected.`); if (failed) toast(`Signing in to ${failed} did not work. Try again.`);
    if (added || failed) history.replaceState(null, "", location.pathname);
  }, []);
  const link = ([key, label]: string[]) => <button key={key} className={`row ${section === key ? "on" : ""}`} onClick={() => go(`/settings/${key}`)}><span>{label}</span></button>;
  const isOwner = me.role === "owner";
  return <>{top("Settings")}<div className="set"><nav className="snav" aria-label="Settings"><h3>Yours</h3>{YOURS.map(link)}{isOwner && <><h3>Owner</h3>{OWNER.map(link)}</>}</nav><div className="page"><div className="col">
    {section === "memory" ? <MemoryPage /> : section === "skills" ? <SkillsPage /> : section === "apps" ? <AppsPage /> : section === "look" ? <LookPage me={me} look={look} /> : section === "password" ? <PasswordPage />
      : !isOwner ? <Empty>This page is not open to you.</Empty> : section === "people" ? id ? chat ? <PersonChat id={id} chat={chat} /> : <PersonPage key={id} id={id} /> : <PeoplePage /> : section === "company" ? <CompanyPage /> : section === "uploads" ? <UploadsPage /> : <Empty>Page not found.</Empty>}
  </div></div></div></>;
}
