import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type AppRow, type ArtifactRow, type ChatRow, type Item, type Job, type Me } from "./api.ts";
import { Library } from "./artifacts.tsx";
import { Items } from "./chat.tsx";
import { attempt, Empty, go, Head, Icon, Switch, Tile, toast, useLoad } from "./ui.tsx";

type Memory = { kind: string; text: string }[];
type Person = { id: string; name: string; email: string; role: string; active: boolean; apps: Record<string, { can_use: number; can_change: number }> };
type PersonFull = Omit<Person, "apps"> & { profile: string; chats: ChatRow[]; memory: Memory; tools: { id: string; label: string; on: boolean }[]; apps: AppRow[]; ownApps: AppRow[] };
export const Back = ({ to, children }: { to: string; children: ReactNode }) => <button className="back" onClick={() => go(to)}>← {children}</button>;
export const Oops = ({ error }: { error: string }) => error ? <p className="err" role="alert">{error}</p> : null;

export const Card = ({ children }: { children: ReactNode }) => <div className="panel" style={{ marginBottom: 14 }}>{children}</div>;
/** One line of a card: a picture, a name with a note under it, and what can be done with it. */
export const Line = ({ tile, name, note, children }: { tile?: ReactNode; name: ReactNode; note?: ReactNode; children?: ReactNode }) => <div className="li">{tile && <Tile>{tile}</Tile>}<div className="g"><b>{name}</b>{note && <div className="small">{note}</div>}</div>{children}</div>;
export const Remove = ({ onClick, children = "Remove", label }: { onClick: () => void; children?: string; label?: string }) => <button className="lk" aria-label={label} onClick={onClick}>{children}</button>;
export const AddButton = ({ show, onClick, children }: { show: boolean; onClick: () => void; children: string }) => show ? <button className="btn p" onClick={onClick}><Icon name="plus" />{children}</button> : null;
export const Field = ({ label, ...input }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) => <label>{label}<input required {...input} /></label>;

/** A one-time schedule that already ran. */
export const finished = (job: Job) => !job.on && !job.next && Boolean(job.last);
export function Schedules({ jobs, base, reload, openChat }: { jobs: Job[]; base: string; reload: () => void; openChat?: boolean }) {
  const change = (work: () => Promise<unknown>) => void attempt(work).then(reload);
  if (!jobs.length) return <Empty>No schedules yet. Ask in a chat, for example "Check my ads every morning at 9".</Empty>;
  return <Card>{jobs.map((job) => <div className="li" key={job.id}><div className="g"><b>{job.name}</b><div className="small">{job.when} · {finished(job) ? "Finished" : job.on ? job.next ? `Next: ${new Date(job.next).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "On" : "Paused"}</div></div>
    {openChat && job.chatId && <button className="btn" onClick={() => go(`/chat/${job.chatId}`)}>Open chat</button>}
    {!finished(job) && <Switch on={job.on} label={job.name} onChange={(on) => change(() => api(`${base}/${job.id}`, "PATCH", { on }))} />}<Remove onClick={() => { if (confirm(`Delete "${job.name}"?`)) change(() => api(`${base}/${job.id}`, "DELETE")); }}>Delete</Remove></div>)}</Card>;
}
const MemoryList = ({ memory, path, reload }: { memory: Memory; path: string; reload: () => void }) => memory.length
  ? <Card>{memory.map((entry) => <div className="li" key={entry.kind + entry.text}><div className="g">{entry.text}</div><Remove onClick={() => void attempt(() => api(path, "DELETE", entry)).then(reload)}>Delete</Remove></div>)}</Card>
  : <Empty>Nothing saved yet.</Empty>;

export function AddApp({ path, reload, close }: { path: string; reload: () => void; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (await attempt(async () => { const result = await api(path, "POST", data); if (result.status === "sign_in") location.assign(result.url); else toast(`${data.name} is added.`); })) close();
    setBusy(false); reload();
  };
  return <form className="frm" onSubmit={submit}><Field label="Name" name="name" placeholder="For example Notion" autoFocus /><Field label="MCP link" name="url" placeholder="https://" /><Field label="Key" name="key" type="password" autoComplete="off" placeholder="Only if it needs one" required={false} />
    <div><button className="btn p" disabled={busy}>{busy ? "Connecting…" : "Add app"}</button><button type="button" className="btn" onClick={close}>Cancel</button></div></form>;
}

function MemoryPage() { const { data, error, reload } = useLoad(() => api<Memory>("/memory"), []); return <><Head title="Memory">What your Hermes remembers about you in every chat. To add something, just tell it in a chat.</Head><Oops error={error} />{data && <MemoryList memory={data} path="/memory" reload={reload} />}</>; }
function SkillsPage() { const { data, error } = useLoad(() => api<{ name: string; description: string }[]>("/skills"), []); return <><Head title="Skills">Saved ways of working. Your Hermes can add more by itself.</Head><Oops error={error} />{data && (data.length ? <Card>{data.map((skill) => <Line key={skill.name} tile={<Icon name="spark" />} name={skill.name} note={skill.description} />)}</Card> : <Empty>No skills yet.</Empty>)}</>; }
function AppsPage() {
  const { data, error, reload } = useLoad(() => api<{ mine: AppRow[]; company: AppRow[] }>("/apps"), []), [adding, setAdding] = useState(false);
  return <><Head title="My apps" action={<AddButton show={!adding} onClick={() => setAdding(true)}>Add app</AddButton>}>Only your own Hermes can use these. You can also ask for one in a chat.</Head>{adding && <AddApp path="/apps" reload={reload} close={() => setAdding(false)} />}<Oops error={error} />
    {data && !data.mine.length && <Empty>You have not added any yet.</Empty>}
    {data && data.mine.length > 0 && <Card>{data.mine.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={`${app.status === "connected" ? "Connected" : "Needs a sign-in"} · ${app.url}`}>
      {app.status !== "connected" && <button className="btn" onClick={() => signIn(app, reload)}>Sign in</button>}
      <Remove onClick={() => { if (confirm(`Remove ${app.name}?`)) void attempt(() => api(`/apps/${app.id}`, "DELETE")).then(reload); }} /></Line>)}</Card>}
    {data && data.company.length > 0 && <><h2 className="lab">From the company</h2><Card>{data.company.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={app.can_change ? "You can read and make changes" : "You can read"} />)}</Card></>}</>;
}
export const signIn = (app: AppRow, reload: () => void) => void attempt(async () => { const result = await api(`/apps/${app.id}`, "POST", {}); if (result.status === "sign_in") location.assign(result.url); else reload(); });

const SHADES = [["light", "Light", "#fff", "#f7f7f7", "#e6e6e6", "#cfcfcf"], ["grey", "Grey", "#2a2a2a", "#222", "#3d3d3d", "#6a6a6a"], ["charcoal", "Charcoal", "#191919", "#131313", "#2c2c2c", "#555"], ["black", "Black", "#000", "#000", "#2a2a2a", "#4a4a4a"]] as const;
const COLORS = [["green", "Green", "#1c6b49"], ["blue", "Blue", "#2557c7"], ["plum", "Plum", "#7a3b7c"], ["orange", "Orange", "#a9481c"], ["mono", "Black & white", "linear-gradient(135deg,#111 50%,#fff 50%)"]] as const;
function LookPage({ me, look }: { me: Me; look: (patch: Partial<Me>) => void }) {
  const now = me.dark ? me.shade : "light";
  return <><Head title="Appearance">Only you see this.</Head>
    <h2 className="lab">Background</h2><div className="opts">{SHADES.map(([key, name, page, side, line, text]) => <button key={key} className={`opt ${now === key ? "on" : ""}`} aria-pressed={now === key} onClick={() => look(key === "light" ? { dark: false } : { dark: true, shade: key })}>
      <span className="pv" style={{ background: page }}><i style={{ background: side, borderColor: line }} /><u><s style={{ background: text }} /><s ref={(bar) => { if (me.color === "mono") bar?.style.setProperty("background", key === "light" ? "#1a1a1a" : "#f2f2f2", "important"); else bar?.style.removeProperty("background"); }} /></u></span>{name}</button>)}</div>
    <h2 className="lab">Colour</h2><div className="sws">{COLORS.map(([key, name, paint]) => <button key={key} className={me.color === key ? "on" : ""} aria-pressed={me.color === key} onClick={() => look({ color: key })}><i style={{ background: paint, boxShadow: key === "mono" ? "inset 0 0 0 1px #8888" : undefined }} />{name}</button>)}</div></>;
}
function PasswordPage() {
  return <><Head title="Password">You stay logged in here. Other devices are logged out.</Head><form className="frm" onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget; void attempt(() => api("/password", "POST", Object.fromEntries(new FormData(form)))).then((worked) => { if (worked) { form.reset(); toast("Your password is changed."); } }); }}>
    <Field label="Current password" name="current" type="password" autoComplete="current-password" /><Field label="New password" name="next" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" /><div><button className="btn p">Change password</button></div></form></>;
}

function PeoplePage() {
  const { data, error, reload } = useLoad(() => api<Person[]>("/people"), []), apps = useLoad(() => api<AppRow[]>("/company"), []), [busy, setBusy] = useState(false), [adding, setAdding] = useState(false);
  return <><Head title="People" action={<AddButton show={!adding} onClick={() => setAdding(true)}>Add person</AddButton>}>Each person gets their own Hermes. Open one to see their chats, tools and account.</Head>
    {adding && <form className="frm" onSubmit={async (event) => { event.preventDefault(); setBusy(true); const body = Object.fromEntries(new FormData(event.currentTarget)); if (await attempt(() => api("/people", "POST", body))) { toast(`${body.name} is added with a new Hermes profile.`); setAdding(false); } setBusy(false); void reload(); }}>
      <Field label="Name" name="name" autoFocus /><Field label="Email" name="email" type="email" autoComplete="off" /><Field label="First password" name="password" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" />
      <div><button className="btn p" disabled={busy}>{busy ? "Creating, up to a minute…" : "Add person"}</button>{!busy && <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>}</div></form>}<Oops error={error} />
    {data && <Card>{data.map((person) => <button className="li" key={person.id} onClick={() => go(`/settings/people/${person.id}`)}><Tile>{person.name[0]}</Tile><span className="g"><b>{person.name}</b><br /><span className="small">{apps.data?.filter((app) => person.apps[app.id]?.can_use).map((app) => app.name).join(", ") || (apps.data ? "No company apps" : person.email)}</span></span><span className="tag">{!person.active ? "Turned off" : person.role === "owner" ? "Owner" : "User"}</span><Icon name="next" /></button>)}</Card>}</>;
}
function PersonChat({ id, chat }: { id: string; chat: string }) {
  const { data, error } = useLoad(() => api<{ title: string; items: Item[]; artifacts: ArtifactRow[] }>(`/people/${id}/chats/${chat}`), [id, chat]);
  return <><Back to={`/settings/people/${id}`}>All chats</Back><Oops error={error} />{data && <><h1 style={{ marginTop: 8 }}>{data.title}</h1><p className="small">Read only. This visit is logged.</p><Items items={data.items} artifacts={data.artifacts} readOnly person={id} /></>}</>;
}
function PersonPage({ id }: { id: string }) {
  const { data, error, reload } = useLoad(() => api<PersonFull>(`/people/${id}`), [id]), jobs = useLoad(() => api<Job[]>(`/people/${id}/schedules`), [id]), [tab, setTab] = useState("Chats");
  const change = (path: string, method: string, body?: unknown) => void attempt(() => api(`/people/${id}${path}`, method, body)).then(reload);
  if (!data) return <><Back to="/settings/people">People</Back><Oops error={error} /></>;
  return <><Back to="/settings/people">People</Back><div className="sh" style={{ alignItems: "center", justifyContent: "flex-start", margin: 0 }}><Tile>{data.name[0]}</Tile><div><h1>{data.name}</h1><p className="small">{data.role === "owner" ? "Owner" : "User"}{data.active ? "" : " · Turned off"} · {data.email} · Profile {data.profile}</p></div></div>
    <div className="tabs">{["Chats", "Artifacts", "Memory", "Tools", "Schedules", "Account"].map((name) => <button key={name} className={tab === name ? "on" : ""} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div>
    {tab === "Chats" && (data.chats.length ? <Card>{data.chats.map((chat) => <button className="li" key={chat.id} onClick={() => go(`/settings/people/${id}/${chat.id}`)}><div className="g"><b>{chat.title}</b><div className="small">{new Date(chat.at).toLocaleString()}</div></div><Icon name="next" /></button>)}</Card> : <Empty>No chats yet.</Empty>)}
    {tab === "Artifacts" && <Library path={`/people/${id}/artifacts`} person={id} />}
    {tab === "Memory" && <MemoryList memory={data.memory} path={`/people/${id}/memory`} reload={reload} />}
    {tab === "Tools" && <>{data.apps.length > 0 && <Card>{data.apps.map((app) => <div key={app.id} className="pair"><Line tile={<Icon name="plug" />} name={app.name} note="Company app"><Switch on={Boolean(app.can_use)} label={app.name} onChange={(can_use) => change("/access", "PATCH", { app: app.id, can_use })} /></Line>
      <div className="li in"><div className="g">Uploads and changes<div className="small">Asks for a yes each time</div></div><Switch on={Boolean(app.can_use && app.can_change)} disabled={!app.can_use} label={`${app.name} uploads and changes`} onChange={(can_change) => change("/access", "PATCH", { app: app.id, can_change })} /></div></div>)}</Card>}
      <h2 className="lab">Built in</h2><Card>{data.tools.map((tool) => <Line key={tool.id} name={tool.label}><Switch on={tool.on} label={tool.label} onChange={(on) => change("/tools", "PATCH", { tool: tool.id, on })} /></Line>)}</Card>
      {data.ownApps.length > 0 && <><h2 className="lab">Added by {data.name}</h2><Card>{data.ownApps.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={app.url}><Remove onClick={() => { if (confirm(`Remove ${app.name}?`)) change(`/apps/${app.id}`, "DELETE"); }} /></Line>)}</Card></>}</>}
    {tab === "Schedules" && <><Oops error={jobs.error} />{jobs.data && <Schedules jobs={jobs.data} base={`/people/${id}/schedules`} reload={jobs.reload} />}</>}
    {tab === "Account" && <>{data.role !== "owner" && <Card><div className="li"><div className="g"><b>Can log in</b><div className="small">Turning this off stops what they are running and pauses their schedules. Their chats are kept.</div></div><Switch on={data.active} label="Can log in" onChange={(active) => change("", "PATCH", { active })} /></div></Card>}<h2 className="lab">New password</h2>
      <form className="frm" onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget; void attempt(() => api(`/people/${id}`, "PATCH", Object.fromEntries(new FormData(form)))).then((worked) => { if (worked) { form.reset(); toast("The password is changed."); } }); }}><Field label="New password" name="password" type="password" autoComplete="new-password" minLength={8} placeholder="8 letters or more" /><div><button className="btn p">Set password</button></div></form></>}</>;
}
function CompanyPage() {
  const apps = useLoad(() => api<AppRow[]>("/company"), []), people = useLoad(() => api<Person[]>("/people"), []), [adding, setAdding] = useState(false);
  const reload = () => { void apps.reload(); void people.reload(); };
  return <><Head title="Company apps" action={<AddButton show={!adding} onClick={() => setAdding(true)}>Add app</AddButton>}>Add it once, then choose who can use it. Keys stay in Koup.</Head>{adding && <AddApp path="/company" reload={reload} close={() => setAdding(false)} />}<Oops error={apps.error || people.error} />
    {apps.data && people.data && (apps.data.length ? apps.data.map((app) => <Card key={app.id}><Line tile={<Icon name="plug" />} name={app.name} note={`${app.practice ? "Practice data · " : ""}${people.data!.filter((person) => person.apps[app.id]?.can_use).length} of ${people.data!.length} people can use it`}>
      {app.status !== "connected" && <button className="btn" onClick={() => signIn(app, reload)}>Sign in</button>}
      <Remove label={`Remove ${app.name}`} onClick={() => { if (confirm(`Remove ${app.name} for everyone?`)) void attempt(() => api(`/company/${app.id}`, "DELETE")).then(reload); }} /></Line>
      {people.data!.map((person) => <div className="li in" key={person.id}><div className="g">{person.name}</div><Switch on={Boolean(person.apps[app.id]?.can_use)} label={`${app.name} for ${person.name}`} onChange={(can_use) => void attempt(() => api(`/people/${person.id}/access`, "PATCH", { app: app.id, can_use })).then(reload)} /></div>)}</Card>) : <Empty>No company apps yet.</Empty>)}</>;
}
function UploadsPage() {
  const apps = useLoad(() => api<AppRow[]>("/company"), []), people = useLoad(() => api<Person[]>("/people"), []);
  return <><Head title="Uploads">Choose who can upload or make changes. Everyone else can still read. Each upload asks for a yes first.</Head><Oops error={apps.error || people.error} />
    {people.data && apps.data?.map((app) => <section key={app.id}><h2 className="lab">{app.name}</h2><Card>{people.data!.map((person) => { const access = person.apps[app.id]; return <Line key={person.id} tile={person.name[0]} name={person.name} note={!access?.can_use ? "This app is off for this person" : access.can_change ? "Can upload, with a yes each time" : "Can only read"}><Switch on={Boolean(access?.can_use && access.can_change)} disabled={!access?.can_use} label={`${app.name} uploads for ${person.name}`} onChange={(can_change) => void attempt(() => api(`/people/${person.id}/access`, "PATCH", { app: app.id, can_change })).then(people.reload)} /></Line>; })}</Card></section>)}{apps.data && !apps.data.length && <Empty>No company apps yet.</Empty>}</>;
}

const YOURS = [["memory", "Memory", "brain"], ["skills", "Skills", "spark"], ["apps", "My apps", "plug"], ["look", "Appearance", "half"], ["password", "Password", "lock"]] as const, OWNER = [["people", "People", "people"], ["company", "Company apps", "plug"], ["uploads", "Uploads", "up"]] as const;
export function Settings({ me, path, top, look }: { me: Me; path: string; top: (title: string) => ReactNode; look: (patch: Partial<Me>) => void }) {
  const nav = useRef<HTMLElement>(null);
  const [, , section = "memory", id, chat] = path.split("/");
  useEffect(() => {
    const query = new URLSearchParams(location.search), added = query.get("added"), failed = query.get("signin_failed");
    if (added) toast(`${added} is connected.`); if (failed) toast(`Signing in to ${failed} did not work. Try again.`);
    if (added || failed) history.replaceState(null, "", location.pathname);
  }, []);
  // On a phone the menu is one line; keep the open page in sight.
  useEffect(() => { const on = nav.current?.querySelector<HTMLElement>(".on"); if (nav.current && on) nav.current.scrollLeft = on.offsetLeft - nav.current.clientWidth / 2 + on.offsetWidth / 2; }, [section]);
  const link = ([key, label, icon]: (typeof YOURS | typeof OWNER)[number]) => <button key={key} className={`row ${section === key ? "on" : ""}`} onClick={() => go(`/settings/${key}`)}><Icon name={icon} /><span>{label}</span></button>;
  const isOwner = me.role === "owner";
  return <>{top("Settings")}<div className="set"><nav ref={nav} className="snav" aria-label="Settings"><h3>Yours</h3>{YOURS.map(link)}{isOwner && <><h3>Owner</h3>{OWNER.map(link)}</>}</nav><div className="page"><div className="col" style={{ margin: 0 }}>
    {section === "memory" ? <MemoryPage /> : section === "skills" ? <SkillsPage /> : section === "apps" ? <AppsPage /> : section === "look" ? <LookPage me={me} look={look} /> : section === "password" ? <PasswordPage />
      : !isOwner ? <Empty>This page is not open to you.</Empty> : section === "people" ? id ? chat ? <PersonChat id={id} chat={chat} /> : <PersonPage key={id} id={id} /> : <PeoplePage /> : section === "company" ? <CompanyPage /> : section === "uploads" ? <UploadsPage /> : <Empty>Page not found.</Empty>}
  </div></div></div></>;
}
