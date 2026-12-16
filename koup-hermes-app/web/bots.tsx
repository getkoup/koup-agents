import { useEffect, useState, type ReactNode } from "react";
import { api, type AppRow, type ArtifactRow, type Item, type Job, type Level, type Me } from "./api.ts";
import { Library } from "./artifacts.tsx";
import { Items, NewChat } from "./chat.tsx";
import { AddApp, AddButton, Back, Card, Field, finished, Line, Oops, Remove, signIn } from "./settings.tsx";
import { attempt, Empty, go, Head, Icon, Switch, Tile, toast, useLoad } from "./ui.tsx";

type BotRow = { id: string; name: string; job: string; on: boolean; unread: boolean; tasks: number };
type BotChat = { id: string; title: string; task: boolean; unread: boolean; at: number; busy: boolean; canDelete: boolean };
type BotApp = AppRow & { level: Level; own: boolean };
type Bot = BotRow & { chats: BotChat[]; apps: BotApp[]; people?: { id: string; name: string; on: boolean }[]; others?: { id: string; title: string; person: string; at: number }[] };

const LEVELS: [Level, string][] = [["off", "Off"], ["read", "Only read"], ["ask", "Changes, ask first"], ["auto", "Changes by itself"]];
const LevelPick = ({ name, level, onChange }: { name: string; level: Level; onChange: (level: Level) => void }) =>
  <select className="pick" aria-label={`What ${name} may do`} value={level} onChange={(event) => onChange(event.target.value as Level)}>{LEVELS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>;
const LevelHelp = () => <p className="small" style={{ margin: "0 2px 14px" }}>“Ask first” shows a card in the chat, so it does not work in a task that runs by itself. Choose “by itself” when a task has to send or change something alone.</p>;
const time = (at: string | number) => new Date(at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** Reloads when something happened in a chat. */
const useNews = (reload: () => void) => useEffect(() => {
  const hear = (event: Event) => { if (["chats", "hello", "done"].includes((event as CustomEvent).detail.type)) reload(); };
  addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
}, [reload]);

export function Bots({ me, path, top }: { me: Me; path: string; top: (title: string) => ReactNode }) {
  const [, , id, chat] = path.split("/");
  useEffect(() => {
    const query = new URLSearchParams(location.search), added = query.get("added"), failed = query.get("signin_failed");
    if (added) toast(`${added} is connected.`); if (failed) toast(`Signing in to ${failed} did not work. Try again.`);
    if (added || failed) history.replaceState(null, "", location.pathname);
  }, []);
  return <>{top("")}<div className="page"><div className="col">{!id ? <BotList me={me} /> : chat ? <OtherChat id={id} chat={chat} /> : id === "new" && me.role === "owner" ? <NewBot /> : <BotPage key={id} me={me} id={id} />}</div></div></>;
}

function BotList({ me }: { me: Me }) {
  const { data, error, reload } = useLoad(() => api<BotRow[]>("/bots"), []);
  useNews(reload);
  return <><Head title="Bots" action={me.role === "owner" && <button className="btn p" onClick={() => go("/bots/new")}><Icon name="plus" />New bot</button>}>Agents with their own job, tools and tasks. {me.role === "owner" ? "You choose who can use each one." : "You see the ones the owner shared with you."}</Head><Oops error={error} />
    {data && (data.length ? <Card>{data.map((bot) => <button className="li" key={bot.id} onClick={() => go(`/bots/${bot.id}`)}><Tile>{bot.name[0]}</Tile><span className="g"><b>{bot.name}</b><span className="small one">{bot.job}</span></span>{bot.unread && <i className="un" aria-label="New" />}<span className="tag">{!bot.on ? "Turned off" : `${bot.tasks} ${bot.tasks === 1 ? "task" : "tasks"}`}</span><Icon name="next" /></button>)}</Card>
      : <Empty>{me.role === "owner" ? "No bots yet. Press New bot, or just tell your own Hermes in a chat what the bot should do." : "The owner has not shared a bot with you yet."}</Empty>)}</>;
}

function NewBot() {
  const { data, error } = useLoad(() => api<{ apps: AppRow[]; people: { id: string; name: string }[] }>("/bot-choices"), []), [busy, setBusy] = useState(false);
  const [levels, setLevels] = useState<Record<string, Level>>({}), [people, setPeople] = useState<string[]>([]);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const form = new FormData(event.currentTarget);
    await attempt(async () => {
      const { id, started } = await api<{ id: string; started: boolean }>("/bots", "POST", { name: form.get("name"), job: form.get("job"), first: form.get("first") || undefined, people, apps: Object.entries(levels).filter(([, level]) => level !== "off").map(([app, level]) => ({ id: app, level })) });
      if (!started) toast("The bot is made, but its first message could not be sent. Send it again in a chat.");
      go(`/bots/${id}`);
    });
    setBusy(false);
  };
  return <><Back to="/bots">Bots</Back><Head title="New bot">Say what it does in your own words. Everything can be changed later.</Head><Oops error={error} />
    {data && <form className="frm wide-f" onSubmit={submit}><Field label="Name" name="name" placeholder="For example WhatsApp manager" maxLength={60} autoFocus />
      <label>What does it do?<textarea name="job" required rows={5} placeholder="For example: Read the client groups on WhatsApp and answer their questions politely. Never promise prices. Tell me when someone is unhappy." /></label>
      <label>First tasks <span className="small">(you can also ask later in a chat)</span><textarea name="first" rows={2} placeholder="For example: Check WhatsApp every hour. Make a report every morning at 9." /></label>
      <h2 className="lab">Tools</h2>{data.apps.length ? <><Card>{data.apps.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={app.status !== "connected" ? "Needs a sign-in" : app.practice ? "Practice data" : undefined}><LevelPick name={app.name} level={levels[app.id] ?? "off"} onChange={(level) => setLevels({ ...levels, [app.id]: level })} /></Line>)}</Card><LevelHelp /></> : <Empty>No apps are connected yet. You can add one later.</Empty>}
      <h2 className="lab">Who can use it?</h2>{data.people.length ? <Card>{data.people.map((person) => <Line key={person.id} tile={person.name[0]} name={person.name}><Switch on={people.includes(person.id)} label={person.name} onChange={(on) => setPeople(on ? [...people, person.id] : people.filter((id) => id !== person.id))} /></Line>)}</Card> : <Empty>Only you for now.</Empty>}
      <div><button className="btn p" disabled={busy}>{busy ? "Creating, up to a minute…" : "Create bot"}</button>{!busy && <button type="button" className="btn" onClick={() => go("/bots")}>Cancel</button>}</div></form>}</>;
}

function Tasks({ bot, owner, jobs, reload }: { bot: Bot; owner: boolean; jobs: Job[]; reload: () => void }) {
  const base = `/bots/${bot.id}/schedules`, change = (work: () => Promise<unknown>) => void attempt(work).then(reload);
  if (!jobs.length) return <Empty>No tasks yet. {owner ? "Ask in a chat, for example “Check the bookings every morning at 9”." : "The owner can give it some."}</Empty>;
  return <Card>{jobs.map((job) => <div className="li wrap" key={job.id}><div className="g"><b>{job.name}</b><div className="small">{job.when}</div>
    <div className="small">{job.last ? `Last: ${time(job.last)}${job.lastStatus && job.lastStatus !== "ok" ? " (did not work)" : ""}` : "Not run yet"} · {finished(job) ? "Finished" : !job.on ? "Paused" : job.next ? `Next: ${time(job.next)}` : "On"}</div></div>
    {job.chatId && <button className="btn" onClick={() => go(`/chat/${job.chatId}`)}>Open chat</button>}
    {owner && !finished(job) && <Switch on={job.on} label={job.name} onChange={(on) => change(() => api(`${base}/${job.id}`, "PATCH", { on }))} />}
    {owner && <Remove label={`Delete ${job.name}`} onClick={() => { if (confirm(`Delete "${job.name}"? Its chat stays.`)) change(() => api(`${base}/${job.id}`, "DELETE")); }}>Delete</Remove>}</div>)}</Card>;
}

function BotPage({ me, id }: { me: Me; id: string }) {
  const { data: bot, error, reload } = useLoad(() => api<Bot>(`/bots/${id}`), [id]), jobs = useLoad(() => api<Job[]>(`/bots/${id}/schedules`), [id]), [tab, setTab] = useState("Chats"), [adding, setAdding] = useState(false), owner = me.role === "owner";
  useNews(reload); useNews(jobs.reload);
  const change = (path: string, method: string, body?: unknown) => attempt(() => api(`/bots/${id}${path}`, method, body)).then((worked) => { void reload(); return worked; });
  if (!bot) return <><Back to="/bots">Bots</Back><Oops error={error} /></>;
  const chats = (list: BotChat[]) => <Card>{list.map((chat) => <div className="li tap" key={chat.id}><button className="g" onClick={() => go(`/chat/${chat.id}`)}><b>{chat.title}</b><div className="small">{time(chat.at)}</div></button>{chat.busy ? <i className="spin" /> : chat.unread && <i className="un" aria-label="New" />}
    {chat.canDelete && !chat.busy && <button className="ic" aria-label={`Delete ${chat.title}`} title="Delete" onClick={() => { if (confirm(`Delete "${chat.title}"? ${chat.task ? "It is deleted for everyone. The task itself goes on." : "This cannot be undone."}`)) void attempt(() => api(`/chats/${chat.id}`, "DELETE")).then(reload); }}><Icon name="x" /></button>}</div>)}</Card>;
  const tasks = bot.chats.filter((chat) => chat.task), mine = bot.chats.filter((chat) => !chat.task);
  return <><Back to="/bots">Bots</Back><div className="sh" style={{ alignItems: "center", margin: 0 }}><Tile>{bot.name[0]}</Tile><div><h1>{bot.name}</h1><p className="small">{bot.on ? "On" : "Turned off"}</p></div></div>
    <div className="tabs">{["Chats", "Tasks", "Artifacts", "Tools", ...(owner ? ["People"] : []), "About"].map((name) => <button key={name} className={tab === name ? "on" : ""} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div>
    {tab === "Chats" && <>{bot.on && <NewChat me={me} bot={bot} />}
      {tasks.length > 0 && <><h2 className="lab">Tasks, shared with everyone who can use this bot</h2>{chats(tasks)}</>}
      {mine.length > 0 && <><h2 className="lab">Your chats</h2>{chats(mine)}</>}
      {owner && bot.others!.length > 0 && <><h2 className="lab">Other people's chats</h2><Card>{bot.others!.map((chat) => <button className="li" key={chat.id} onClick={() => go(`/bots/${id}/${chat.id}`)}><span className="g"><b>{chat.title}</b><br /><span className="small">{chat.person} · {time(chat.at)}</span></span><Icon name="next" /></button>)}</Card></>}</>}
    {tab === "Tasks" && <><Oops error={jobs.error} />{jobs.data && <Tasks bot={bot} owner={owner} jobs={jobs.data} reload={jobs.reload} />}</>}
    {tab === "Artifacts" && <Library path={`/bots/${id}/artifacts`} person={id} />}
    {tab === "Tools" && <>{owner && <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}><AddButton show={!adding} onClick={() => setAdding(true)}>Add app</AddButton></div>}{adding && <AddApp path={`/bots/${id}/apps`} reload={reload} close={() => setAdding(false)} />}
      {bot.apps.length ? <Card>{bot.apps.map((app) => <div className="li wrap" key={app.id}><Tile><Icon name="plug" /></Tile><div className="g"><b>{app.name}</b><div className="small">{app.status !== "connected" ? "Needs a sign-in" : app.own ? "Only for this bot" : app.practice ? "Practice data" : "Connected"}</div></div>
        {owner && app.status !== "connected" && <button className="btn" onClick={() => signIn(app, reload)}>Sign in</button>}
        {owner ? <LevelPick name={app.name} level={app.level} onChange={(level) => void change("/apps", "PATCH", { app: app.id, level })} /> : <span className="tag">{LEVELS.find(([key]) => key === app.level)![1]}</span>}
        {owner && app.own && <Remove label={`Remove ${app.name}`} onClick={() => { if (confirm(`Remove ${app.name}?`)) void change(`/apps/${app.id}`, "DELETE"); }} />}</div>)}</Card> : <Empty>This bot has no apps.</Empty>}{owner && <LevelHelp />}</>}
    {tab === "People" && bot.people && (bot.people.length ? <><Card>{bot.people.map((person) => <Line key={person.id} tile={person.name[0]} name={person.name}><Switch on={person.on} label={person.name} onChange={(on) => void change("/people", "PATCH", { person: person.id, on })} /></Line>)}</Card><p className="small">They see its tasks and artifacts, and have their own private chats with it. The bot has one memory and one set of files for everyone, so it can mention what it learned from someone else.</p></> : <Empty>There are no other people in Koup yet.</Empty>)}
    {tab === "About" && (owner ? <><form className="frm wide-f" onSubmit={(event) => { event.preventDefault(); void change("", "PATCH", Object.fromEntries(new FormData(event.currentTarget))).then((worked) => worked && toast("Saved. It counts from the next message.")); }}>
      <Field label="Name" name="name" defaultValue={bot.name} maxLength={60} /><label>What does it do?<textarea name="job" required rows={9} defaultValue={bot.job} /></label><div><button className="btn p">Save</button></div></form>
      <Card><div className="li"><div className="g"><b>Turned on</b><div className="small">Turning it off stops it and pauses its tasks. Nothing is deleted. After turning it on again, switch its tasks on under Tasks.</div></div><Switch on={bot.on} label="Turned on" onChange={(on) => void change("", "PATCH", { on }).then(() => jobs.reload())} /></div></Card></>
      : <Card><div className="li"><div className="g" style={{ whiteSpace: "pre-wrap" }}>{bot.job}</div></div></Card>)}</>;
}

function OtherChat({ id, chat }: { id: string; chat: string }) {
  const { data, error } = useLoad(() => api<{ title: string; items: Item[]; artifacts: ArtifactRow[] }>(`/bots/${id}/chats/${chat}`), [id, chat]);
  return <><Back to={`/bots/${id}`}>Back to the bot</Back><Oops error={error} />{data && <><h1 style={{ marginTop: 8 }}>{data.title}</h1><p className="small">Read only. This visit is logged.</p><Items items={data.items} artifacts={data.artifacts} readOnly person={id} /></>}</>;
}
