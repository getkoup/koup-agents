import { useEffect, useState, type ReactNode } from "react";
import { api, type AppRow, type ArtifactRow, type ChatRow, type Item, type Job, type Level, type Me } from "./api.ts";
import { Library } from "./artifacts.tsx";
import { Chat, Items, NewChat } from "./chat.tsx";
import { colourOf, Face, Hello, LookPick, type Mood } from "./face.tsx";
import { AddApp, AddButton, Back, Card, Field, finished, Line, Oops, Remove, signIn } from "./settings.tsx";
import { Pick, ask, attempt, Empty, go, Head, Icon, Switch, Tile, toast, useLoad } from "./ui.tsx";

type Row = { id: string; name: string; job: string; on: boolean; unread: boolean; tasks: number; face: string; state: Mood; waiting: string | null; next?: string | null };
type AgentChat = { id: string; title: string; task: boolean; unread: boolean; at: number; busy: boolean; canDelete: boolean };
type AgentApp = AppRow & { level: Level; own: boolean; /** What this person may choose. */ levels?: Level[] };
type Agent = Row & { /** Whether this person decides about the agent. */ manage: boolean; chats: AgentChat[]; apps: AgentApp[]; people?: { id: string; name: string; on: boolean }[]; others?: { id: string; title: string; person: string; at: number }[] };

const LEVELS: [Level, string][] = [["off", "Off"], ["read", "Only read"], ["ask", "Changes, ask first"], ["auto", "Changes by itself"]];
const LevelPick = ({ name, level, levels, simple, onChange }: { name: string; level: Level; levels?: Level[]; /** Only off and read, for Meta. */ simple?: boolean; onChange: (level: Level) => void }) =>
  <Pick label={`What ${name} may do`} value={level} options={LEVELS.filter(([key]) => key === level || ((!levels || levels.includes(key)) && (!simple || key === "off" || key === "read")))} onChange={(next) => onChange(next as Level)} />;
const LevelHelp = () => <p className="small" style={{ margin: "0 2px 14px" }}>“Ask first” shows a card in the chat, so it does not work in a task that runs by itself. Choose “by itself” when a task has to send or change something alone.</p>;
const time = (at: string | number) => new Date(at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const EMPTY: ChatRow[] = [];
/** Reloads when something happened in a chat. */
const useNews = (reload: () => void) => useEffect(() => {
  const hear = (event: Event) => { if (["chats", "hello", "done"].includes((event as CustomEvent).detail.type)) reload(); };
  addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
}, [reload]);

/** A short "when": the time today, otherwise the day too. */
const soon = (at: string | number) => new Date(at).toLocaleString([], { ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { weekday: "short", day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit" });
const doing = ({ state, next, tasks }: Row) => state === "need" ? "Needs your yes" : state === "work" ? "Working now" : state === "off" ? "Turned off" : next ? `Next: ${soon(next)}` : tasks ? "Ready" : "No tasks yet";
const Doing = ({ agent }: { agent: Row }) => <span className={`doing ${agent.state}`}><i /><span className="one">{doing(agent)}</span></span>;
const paint = (face: string) => ({ "--c": colourOf(face) }) as React.CSSProperties;

export function Agents({ me, path, top, menu }: { me: Me; path: string; top: (title: string) => ReactNode; menu: ReactNode }) {
  const [, , id, part, chat] = path.split("/"), staff = me.role !== "user";
  useEffect(() => {
    const query = new URLSearchParams(location.search), added = query.get("added"), failed = query.get("signin_failed");
    if (added) toast(`${added} is connected.`); if (failed) toast(`Signing in to ${failed} did not work. Try again.`);
    if (added || failed) history.replaceState(null, "", location.pathname);
  }, []);
  if (id && id !== "new" && part !== "other") return <AgentSpace key={id} me={me} id={id} part={part} chat={chat} menu={menu} />;
  return <>{top("")}<div className="page"><div className={id ? "col" : "wide"}>{!id ? <Team me={me} /> : part === "other" && chat ? <OtherChat id={id} chat={chat} /> : staff ? <NewAgent /> : <Empty>Only an admin can build an agent.</Empty>}</div></div></>;
}

function Team({ me }: { me: Me }) {
  const { data, error, reload } = useLoad(() => api<Row[]>("/bots?next=1"), [], "agents"), staff = me.role !== "user";
  useNews(reload);
  const count = (state: Mood) => data?.filter((agent) => agent.state === state).length ?? 0;
  const sum = [[count("need"), count("need") === 1 ? "needs your yes" : "need your yes"], [count("work"), "working now"], [count("idle"), "ready"]].filter(([number]) => number).map((part) => part.join(" ")).join(", ");
  return <><Head title="Agents" action={staff && <button className="btn p" onClick={() => go("/agents/new")}><Icon name="plus" />New agent</button>}>{data?.length ? `${sum ? `${sum}. ` : ""}${me.role === "owner" ? "You choose who can use each one." : staff ? "You choose who can use the ones you made." : "These are shared with you."}` : "Each agent has its own job, tools and tasks."}</Head><Oops error={error} />
    {data && (!data.length && !staff ? <Empty>No agent is shared with you yet.</Empty> : <div className="team">{data.map((agent) => <button className="tc" key={agent.id} style={paint(agent.face)} onClick={() => go(`/agents/${agent.id}`)}>
      <span className="st"><Face face={agent.face} mood={agent.state} /></span><span className="tx"><b className="one">{agent.name}{agent.unread && <i className="un" aria-label="New" />}</b><Doing agent={agent} /></span></button>)}
      {staff && <button className="tc new" onClick={() => go("/agents/new")}><svg viewBox="30 10 140 112" aria-hidden="true"><rect x="46" y="26" width="108" height="90" rx="30" /><rect x="60" y="46" width="80" height="50" rx="20" /></svg><b>Build a new agent</b></button>}</div>)}</>;
}

function NewAgent() {
  const { data, error } = useLoad(() => api<{ face: string; apps: (AppRow & { levels: Level[] })[]; people: { id: string; name: string }[] }>("/bot-choices"), []), [busy, setBusy] = useState(false);
  const [levels, setLevels] = useState<Record<string, Level>>({}), [people, setPeople] = useState<string[]>([]), [face, setFace] = useState("");
  useEffect(() => { if (data) setFace(data.face); }, [data]);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const form = new FormData(event.currentTarget);
    await attempt(async () => {
      const { id } = await api<{ id: string }>("/bots", "POST", { face, name: form.get("name"), job: form.get("job"), first: form.get("first") || undefined, people, apps: Object.entries(levels).filter(([, level]) => level !== "off").map(([app, level]) => ({ id: app, level })) });
      go(`/agents/${id}`);
    });
    setBusy(false);
  };
  return <><Back to="/agents">Agents</Back><Head title="Build a new agent">Say what it does in your own words. Everything can be changed later.</Head><Oops error={error} />
    {data && face && <form className="frm wide-f" onSubmit={submit}><div className="dress"><Hello face={face} name="the new agent" /><div><LookPick face={face} onChange={setFace} /></div></div><Field label="Name" name="name" placeholder="For example WhatsApp manager" maxLength={60} autoFocus />
      <label>What does it do?<textarea name="job" required rows={5} placeholder="For example: Read the client groups on WhatsApp and answer their questions politely. Never promise prices. Tell me when someone is unhappy." /></label>
      <label>First tasks <span className="small">(you can also ask later in a chat)</span><textarea name="first" rows={2} placeholder="For example: Check WhatsApp every hour. Make a report every morning at 9." /></label>
      <h2 className="lab">Tools</h2>{data.apps.length ? <><Card>{data.apps.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={app.status !== "connected" ? "Needs a sign-in" : app.practice ? "Practice data" : undefined}><LevelPick name={app.name} simple={app.meta} levels={app.levels} level={levels[app.id] ?? "off"} onChange={(level) => setLevels({ ...levels, [app.id]: level })} /></Line>)}</Card><LevelHelp /></> : <Empty>No apps are connected yet. You can add one later.</Empty>}
      <h2 className="lab">Who can use it?</h2>{data.people.length ? <Card>{data.people.map((person) => <Line key={person.id} tile={person.name[0]} name={person.name}><Switch on={people.includes(person.id)} label={person.name} onChange={(on) => setPeople(on ? [...people, person.id] : people.filter((id) => id !== person.id))} /></Line>)}</Card> : <Empty>Only you for now.</Empty>}
      <div><button className="btn p" disabled={busy}>{busy ? "Creating, up to a minute…" : "Create agent"}</button>{!busy && <button type="button" className="btn" onClick={() => go("/agents")}>Cancel</button>}</div></form>}</>;
}

/** One line for each task, with today from left to right. */
function Plan({ agent, manage, jobs, reload }: { agent: Agent; manage: boolean; jobs: Job[]; reload: () => void }) {
  const base = `/bots/${agent.id}/schedules`, change = (work: () => Promise<unknown>) => void attempt(work).then(reload);
  const part = (at: number) => { const date = new Date(at); return (date.getHours() + date.getMinutes() / 60) / 24 * 100; }, now = Date.now();
  if (!jobs.length) return <Empty>No tasks yet. {manage ? "Ask in a chat, for example “Check the bookings every morning at 9”." : "An admin can give it some."}</Empty>;
  return <><p className="small">Full dots ran today. Empty dots are still to come.</p>{jobs.map((job) => { const last = job.last ? Date.parse(job.last) : 0; return <div className="task" key={job.id}><div className="h"><div className="g"><b>{job.name}</b><div className="small">{job.when} · {finished(job) ? "Finished" : !job.on ? "Paused" : job.next ? `Next: ${soon(job.next)}` : "On"}</div>
    <div className="small">{job.last ? `Last: ${soon(job.last)}${job.lastStatus && job.lastStatus !== "ok" ? " (did not work)" : ""}` : "Not run yet"}</div></div>
    {job.chatId && <button className="btn" onClick={() => go(`/agents/${agent.id}/c/${job.chatId}`)}>Open chat</button>}
    {manage && !finished(job) && <Switch on={job.on} label={job.name} onChange={(on) => change(() => api(`${base}/${job.id}`, "PATCH", { on }))} />}
    {manage && <Remove label={`Delete ${job.name}`} onClick={async () => { if (await ask(`Delete "${job.name}"? Its chat stays.`)) change(() => api(`${base}/${job.id}`, "DELETE")); }}>Delete</Remove>}</div>
    <div className="tl" style={paint(agent.face)} role="img" aria-label={job.today.length ? `Today at ${job.today.length > 12 ? `${job.today.length} times` : job.today.map((at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })).join(", ")}` : "Not today"}>{job.today.map((at) => (job.on || at <= last) && <i key={at} className={at <= last + 60_000 ? "d" : at < now ? "missed" : ""} style={{ left: `${part(at)}%` }} />)}<u style={{ left: `${part(now)}%` }} /></div><div className="hrs"><span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div></div>; })}</>;
}

const TABS = [["c", "Chat"], ["all", "All chats"], ["plan", "Schedule"], ["artifacts", "Artifacts"], ["tools", "Tools"]] as const;
function AgentSpace({ me, id, part, chat, menu }: { me: Me; id: string; part?: string; chat?: string; menu: ReactNode }) {
  const { data: agent, error, reload } = useLoad(() => api<Agent>(`/bots/${id}`), [id], `agent ${id}`), jobs = useLoad(() => api<Job[]>(`/bots/${id}/schedules`), [id], `agent jobs ${id}`), [adding, setAdding] = useState(false), manage = Boolean(agent?.manage), base = `/agents/${id}`;
  useNews(reload); useNews(jobs.reload);
  const tab = !part || part === "new" ? "c" : part, mine = agent?.chats.filter((item) => !item.task) ?? [], tasks = agent?.chats.filter((item) => item.task) ?? [];
  // Without a chosen chat the most useful one opens: first the one that waits for a yes.
  const first = agent && (agent.waiting ?? agent.chats[0]?.id ?? null);
  useEffect(() => { if (agent && !part) { history.replaceState(null, "", first ? `${base}/c/${first}` : `${base}/new`); window.dispatchEvent(new PopStateEvent("popstate")); } }, [Boolean(agent), part]);
  const change = (path: string, method: string, body?: unknown) => attempt(() => api(`/bots/${id}${path}`, method, body)).then((worked) => { void reload(); return worked; });
  const toggle = (on: boolean) => void change("", "PATCH", { on }).then(() => jobs.reload());
  const remove = async (item: AgentChat) => { if (await ask(`Delete "${item.title}"? ${item.task ? "It is deleted for everyone. The task itself goes on." : "This cannot be undone."}`)) void attempt(() => api(`/chats/${item.id}`, "DELETE")).then((worked) => { if (worked && item.id === chat) go(base); void reload(); }); };
  if (!agent) return <><div className="top">{menu}<button className="back" onClick={() => go("/agents")}>← Agents</button></div><div className="page"><div className="col"><Oops error={error} /></div></div></>;
  const row: Row = { ...agent, next: jobs.data?.flatMap((job) => job.on && job.next ? [job.next] : []).sort((a, b) => Date.parse(a) - Date.parse(b))[0] };
  const link = (item: AgentChat) => <button key={item.id} className={`row ${chat === item.id ? "on" : ""}`} onClick={() => go(`${base}/c/${item.id}`)}><span>{item.title}</span>{item.busy ? <i className="spin" /> : item.unread && item.id !== chat && <i className="un" aria-label="New" />}</button>;
  const chats = (list: AgentChat[]) => <Card>{list.map((item) => <div className="li tap" key={item.id}><button className="g" onClick={() => go(`${base}/c/${item.id}`)}><b>{item.title}</b><div className="small">{time(item.at)}</div></button>{item.busy ? <i className="spin" /> : item.unread && <i className="un" aria-label="New" />}
    {item.canDelete && !item.busy && <button className="ic" aria-label={`Delete ${item.title}`} title="Delete" onClick={() => remove(item)}><Icon name="x" /></button>}</div>)}</Card>;
  const unread = agent.chats.filter((item) => item.unread && item.id !== chat).length, fresh = <button className="btn p" onClick={() => go(`${base}/new`)}><Icon name="plus" />New chat</button>;
  return <div className="space"><aside className="pers"><div className="st" style={paint(agent.face)}><button className="ic" aria-label="All agents" title="All agents" onClick={() => go("/agents")}><Icon name="back" /></button><Hello face={agent.face} mood={agent.state} name={agent.name} /></div>
    <div className="in"><b>{agent.name}</b><Doing agent={row} />{agent.on && <button className={`row ${part === "new" ? "on" : ""}`} style={{ marginTop: 12 }} onClick={() => go(`${base}/new`)}><Icon name="plus" /><span>New chat</span></button>}</div><div className="in roll">{tasks.length > 0 && <><h3>Tasks</h3>{tasks.map(link)}</>}{mine.length > 0 && <><h3>Your chats</h3>{mine.map(link)}</>}</div></aside>
    <section className="ws" aria-label={agent.name}><div className="wt">{menu}<button className="ic mbk" aria-label="All agents" onClick={() => go("/agents")}><Icon name="back" /></button><button className="who" onClick={() => go(`${base}/all`)}><Face face={agent.face} mood={agent.state} /><span className="one">{agent.name}</span></button>
      <div className="tabs">{[...TABS, ...(manage ? [["people", "People"]] : []), ["about", "About"]].map(([key, name]) => <button key={key} className={tab === key ? "on" : ""} aria-pressed={tab === key} onClick={() => go(key === "c" ? base : `${base}/${key}`)}>{name}{key === "all" && unread > 0 && <em>{unread}</em>}</button>)}</div></div>
      {part === "c" && chat ? <Chat key={chat} me={me} id={chat} rows={EMPTY} inside top={(title, extra) => <div className="ct"><b className="one">{title}</b>{tasks.some((item) => item.id === chat) && <span className="tag">Shared task chat</span>}{extra}</div>} />
      : part === "new" ? <div className="hello"><Hello face={agent.face} mood={agent.state} name={agent.name} /><h1>What can {agent.name} do for you?</h1><p className="small job">{agent.job}</p>{agent.on ? <NewChat me={me} bot={agent} /> : <p className="small">{agent.name} is turned off.</p>}</div>
      : tab === "c" ? null : <div className="page"><div className="col">
        {tab === "all" && <>{agent.on && <div style={{ margin: "14px 0" }}>{fresh}</div>}
          {tasks.length > 0 && <><h2 className="lab">Task chats, shared with everyone who has this agent</h2>{chats(tasks)}</>}
          {mine.length > 0 && <><h2 className="lab">Your own chats</h2>{chats(mine)}</>}{!agent.chats.length && <Empty>No chats yet.</Empty>}
          {agent.others && agent.others.length > 0 && <><h2 className="lab">Other people's chats</h2><Card>{agent.others.map((item) => <button className="li" key={item.id} onClick={() => go(`${base}/other/${item.id}`)}><span className="g"><b>{item.title}</b><br /><span className="small">{item.person} · {time(item.at)}</span></span><Icon name="next" /></button>)}</Card></>}</>}
        {tab === "plan" && <><Oops error={jobs.error} />{jobs.data && <Plan agent={agent} manage={manage} jobs={jobs.data} reload={jobs.reload} />}</>}
        {tab === "artifacts" && <Library path={`/bots/${id}/artifacts`} person={id} />}
    {tab === "tools" && <>{manage && <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}><AddButton show={!adding} onClick={() => setAdding(true)}>Add app</AddButton></div>}{adding && <AddApp path={`/bots/${id}/apps`} reload={reload} close={() => setAdding(false)} />}
      {agent.apps.length ? <Card>{agent.apps.map((app) => <div className="li wrap" key={app.id}><Tile><Icon name="plug" /></Tile><div className="g"><b>{app.name}</b><div className="small">{app.status !== "connected" ? "Needs a sign-in" : app.own ? "Only for this agent" : app.practice ? "Practice data" : "Connected"}</div></div>
        {manage && app.status !== "connected" && <button className="btn" onClick={() => signIn(app, reload)}>Sign in</button>}
        {manage && app.meta ? <button className="btn" onClick={() => go("/settings/meta")}>{app.level === "off" ? "Off" : app.level === "read" ? "Only read" : "Can change"} · Choose</button> : manage && app.levels?.length ? <LevelPick name={app.name} levels={app.levels} level={app.level} onChange={(level) => void change("/apps", "PATCH", { app: app.id, level })} /> : <span className="tag">{LEVELS.find(([key]) => key === app.level)![1]}</span>}
        {manage && app.own && <Remove label={`Remove ${app.name}`} onClick={async () => { if (await ask(`Remove ${app.name}?`, "Remove")) void change(`/apps/${app.id}`, "DELETE"); }} />}</div>)}</Card> : <Empty>This agent has no apps.</Empty>}{manage && <LevelHelp />}</>}
    {tab === "people" && agent.people && (agent.people.length ? <><Card>{agent.people.map((person) => <Line key={person.id} tile={person.name[0]} name={person.name}><Switch on={person.on} label={person.name} onChange={(on) => void change("/people", "PATCH", { person: person.id, on })} /></Line>)}</Card><p className="small">They see its tasks and artifacts, and have their own private chats with it. The agent has one memory and one set of files for everyone, so it can mention what it learned from someone else.</p></> : <Empty>There are no other people in Koup yet.</Empty>)}
    {tab === "about" && (manage ? <><div className="frm wide-f"><div className="dress"><Hello face={agent.face} mood={agent.state} name={agent.name} /><div><LookPick face={agent.face} onChange={(face) => void change("", "PATCH", { face })} /></div></div></div><form className="frm wide-f" onSubmit={(event) => { event.preventDefault(); void change("", "PATCH", Object.fromEntries(new FormData(event.currentTarget))).then((worked) => worked && toast("Saved. It counts from the next message.")); }}>
      <Field label="Name" name="name" defaultValue={agent.name} maxLength={60} /><label>What does it do?<textarea name="job" required rows={9} defaultValue={agent.job} /></label><div><button className="btn p">Save</button></div></form>
      <Card><div className="li"><div className="g"><b>Turned on</b><div className="small">Turning it off stops it and pauses its tasks. Nothing is deleted. After turning it on again, switch its tasks on under Schedule.</div></div><Switch on={agent.on} label="Turned on" onChange={toggle} /></div></Card></>
      : <Card><div className="li"><div className="g" style={{ whiteSpace: "pre-wrap" }}>{agent.job}</div></div></Card>)}</div></div>}</section></div>;
}

function OtherChat({ id, chat }: { id: string; chat: string }) {
  const { data, error } = useLoad(() => api<{ title: string; items: Item[]; artifacts: ArtifactRow[] }>(`/bots/${id}/chats/${chat}`), [id, chat], `agent chat ${id} ${chat}`);
  return <><Back to={`/agents/${id}/all`}>Back to the agent</Back><Oops error={error} />{data && <><h1 style={{ marginTop: 8 }}>{data.title}</h1><p className="small">Read only. This visit is logged.</p><Items items={data.items} artifacts={data.artifacts} readOnly person={id} /></>}</>;
}
