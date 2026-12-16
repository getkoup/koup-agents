import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, ROLES, type AppRow, type Job, type Me } from "./api.ts";
import { Face } from "./face.tsx";
import { Badge, LevelTag, levelFrom, Look, Pop, Title } from "./parts.tsx";
import { AccessPage, PeoplePage, PersonChat, PersonPage, PersonShort } from "./people.tsx";
import { ask, attempt, Empty, go, Icon, Switch, Tile, toast, useLoad, type IconName } from "./ui.tsx";
import { MetaPage } from "./meta.tsx";
import { ChatGptPage, PowerPage } from "./server.tsx";
import { SkillsPage } from "./skills.tsx";
import { AccountPage, AgentPage, HomePage, LookPage, MemoryPage } from "./you.tsx";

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
    {!finished(job) && <Switch on={job.on} label={job.name} onChange={(on) => change(() => api(`${base}/${job.id}`, "PATCH", { on }))} />}<Remove onClick={async () => { if (await ask(`Delete "${job.name}"?`)) change(() => api(`${base}/${job.id}`, "DELETE")); }}>Delete</Remove></div>)}</Card>;
}
export function AddApp({ path, reload, close, text }: { path: string; reload: () => void; close: () => void; /** In a window of its own, with this line on top. */ text?: string }) {
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (await attempt(async () => { const result = await api(path, "POST", data); if (result.status === "sign_in") location.assign(result.url); else toast(`${data.name} is added.`); })) close();
    setBusy(false); reload();
  };
  return <form className={`frm ${text ? "plain" : ""}`} onSubmit={submit}>{text && <p className="small">{text}</p>}<Field label="Name" name="name" placeholder="For example Notion" autoFocus /><Field label="MCP link" name="url" placeholder="https://" /><Field label="Key" name="key" type="password" autoComplete="off" placeholder="Only if it needs one" required={false} />
    <div><button className="btn p" disabled={busy}>{busy ? "Connecting…" : "Add app"}</button><button type="button" className="btn" onClick={close}>Cancel</button></div></form>;
}

export const signIn = (app: AppRow, reload: () => void) => void attempt(async () => { const result = await api(`/apps/${app.id}`, "POST", {}); if (result.status === "sign_in") location.assign(result.url); else reload(); });


const TOOL_ICONS: Record<string, IconName> = { terminal: "gear", file: "file", web: "search", images: "image", memory: "brain", skills: "spark", schedules: "clock", helpers: "bot" };
function AppsPage({ owner }: { owner: boolean }) {
  const { data, error, reload } = useLoad(() => api<{ mine: AppRow[]; company: AppRow[] }>("/apps"), [], "apps"), tools = useLoad(() => api<{ id: string; label: string; on: boolean }[]>("/tools"), [], "tools"), [adding, setAdding] = useState(false);
  const card = (app: AppRow, own: boolean) => <div className="ac" key={app.id}><Badge name={app.name} big /><b>{app.name}</b><p className="small one" title={app.url}>{app.url}</p><div className="af">{app.status === "connected" ? <span className="ok">Connected</span> : own ? <button className="btn" onClick={() => signIn(app, reload)}>Sign in</button> : <span className="small">Needs a sign-in by an admin</span>}
    {own ? <button className="lk" onClick={async () => { if (await ask(`Remove ${app.name}?`, "Remove")) void attempt(() => api(`/apps/${app.id}`, "DELETE")).then(reload); }}>Remove</button> : <LevelTag level={levelFrom({ can_use: 1, can_change: app.can_change })} />}</div></div>;
  return <><Title text="What your agent can look things up in, or work with. You can also ask for an app in a chat." action={<button className="btn p" onClick={() => setAdding(true)}><Icon name="plus" />Add app</button>}>Apps</Title><Oops error={error || tools.error} />
    {data && <><h2 className="sec">From the company{owner && <button className="lk go-l" onClick={() => go("/settings/access")}>Choose who can use them</button>}</h2>{data.company.length ? <div className="cds">{data.company.map((app) => card(app, false))}</div> : <p className="small">No company app is open to you yet.</p>}
      <h2 className="sec">Your own</h2><div className="cds">{data.mine.map((app) => card(app, true))}<button className="ac new" onClick={() => setAdding(true)}><Icon name="plus" /><b>Add an app</b><span className="small">Only your agent can use it</span></button></div></>}
    {tools.data && <><h2 className="sec">Built in</h2><div className="builtin">{tools.data.map((tool) => <span key={tool.id} className={tool.on ? "" : "is-off"}><Icon name={TOOL_ICONS[tool.id] ?? "plug"} />{tool.label}{tool.on ? "" : " (off)"}</span>)}</div></>}
    {adding && <Pop title="Add your own app" close={() => setAdding(false)}><AddApp path="/apps" reload={reload} close={() => setAdding(false)} text="Only your own agent can use it." /></Pop>}</>;
}

export const PAGES = { home: ["Overview", "art"], agent: ["Look and behaviour", "face"], memory: ["Memory", "brain"], skills: ["Skills", "spark"], apps: ["Apps", "plug"], account: ["Account", "me"], look: ["Appearance", "half"], people: ["People", "people"], access: ["Company apps", "lock"], meta: ["Meta", "share"], chatgpt: ["ChatGPT", "spark"], power: ["Agent power", "bars"] } as const satisfies Record<string, readonly [string, IconName]>;
export type Page = keyof typeof PAGES;
const FIND: Record<Page, string> = { home: "start summary profile", agent: "face colour shape tone talking rules short detailed behaviour style profile", memory: "knows facts notes remember", skills: "share push version ways of working", apps: "connect mcp tools", account: "password email name log out login", look: "dark light theme colour background", people: "users add person login password turn off chats", access: "permissions changes who can use rights", meta: "facebook ads token upload budget maximum accounts permissions", chatgpt: "openai login sign in connect limit model codex", power: "cpu ram memory server limit disk terminal speed" };
const GROUPS: [string, Page[]][] = [["", ["home"]], ["Your agent", ["agent", "memory", "skills", "apps"]], ["You", ["account", "look"]], ["Company", ["people", "access", "meta", "chatgpt", "power"]]];
/** Links to the pages as they were called before. */
const OLD: Record<string, Page> = { profile: "home", behave: "agent", password: "account", company: "access", uploads: "access" };

/** Pages only the owner has. */
const OWNERS = ["access", "meta", "chatgpt", "power"];
/** Settings take the whole window. On a phone the menu is a page of its own. */
export function Settings({ me, path, look, back, logout }: { me: Me; path: string; look: (patch: Partial<Me>) => void; back: () => void; logout: () => void }) {
  const [, , name, id, part] = path.split("/"), [query, setQuery] = useState(""), owner = me.role === "owner", closed = (key: string) => me.role === "user" ? ["people", ...OWNERS].includes(key) : !owner && OWNERS.includes(key);
  const known = OLD[name ?? ""] ?? (name || "home"), page = known in PAGES && !closed(known) ? known as Page : null;
  useEffect(() => {
    const query = new URLSearchParams(location.search), added = query.get("added"), failed = query.get("signin_failed");
    if (added) toast(`${added} is connected.`); if (failed) toast(`Signing in to ${failed} did not work. Try again.`);
    if (added || failed) history.replaceState(null, "", location.pathname);
  }, []);
  const words = query.trim().toLowerCase(), groups = GROUPS.map(([title, pages]) => [title, pages.filter((key) => !closed(key) && `${PAGES[key][0]} ${FIND[key]}`.toLowerCase().includes(words))] as const).filter(([, pages]) => pages.length);
  return <div className={`frame ${name ? "" : "on-menu"}`}><nav className="smenu" aria-label="Settings"><button className="row bk" onClick={back}><Icon name="back" /><span>Back to chats</span></button><Look label="Search settings" value={query} onChange={setQuery} />
    <div className="ml">{groups.map(([title, pages]) => <div key={title}>{title && <h3>{title}</h3>}{pages.map((key) => <button key={key} className={`row ${page === key ? "on" : ""}`} aria-current={page === key ? "page" : undefined} onClick={() => { go(`/settings/${key}`); setQuery(""); }}><Icon name={PAGES[key][1]} /><span>{PAGES[key][0]}</span></button>)}</div>)}{!groups.length && <p className="none">Nothing found.</p>}</div>
    <div className="who-b"><span className="fc"><Face face={me.face} /></span><div><b>{me.name}</b><span className="small">{ROLES[me.role]}</span></div></div></nav>
    <main className="body" key={`${page}${page === "people" ? `${id}${part}` : ""}`}><button className="back mb" onClick={() => go("/settings")}>← Settings</button><div className="in-b">
      {page === "home" ? <HomePage me={me} /> : page === "agent" ? <AgentPage me={me} look={look} /> : page === "memory" ? <MemoryPage /> : page === "skills" ? <SkillsPage me={me} name={id && decodeURIComponent(id)} /> : page === "apps" ? <AppsPage owner={owner} /> : page === "account" ? <AccountPage me={me} logout={logout} /> : page === "look" ? <LookPage me={me} look={look} />
        : page === "access" ? <AccessPage /> : page === "meta" ? <MetaPage /> : page === "chatgpt" ? <ChatGptPage /> : page === "power" ? <PowerPage /> : page === "people" ? !id ? <PeoplePage me={me} /> : !owner ? <PersonShort me={me} id={id} /> : part && !["artifacts", "schedules", "memory"].includes(part) ? <PersonChat id={id} chat={part} /> : <PersonPage id={id} part={part} /> : <p className="none">{known in PAGES ? "This page is not open to you." : "Page not found."}</p>}
    </div></main></div>;
}
