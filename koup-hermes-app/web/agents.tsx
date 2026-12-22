import { useEffect, useState, type ReactNode } from "react";
import { api, type AppRow, type ArtifactRow, type Item, type Level, type Me } from "./api.ts";
import { Library } from "./artifacts.tsx";
import { useNews } from "./bot.tsx";
import { Items } from "./chat.tsx";
import { colourOf, Face, Hello, LookPick, type Mood } from "./face.tsx";
import { Back, Card, Field, Line, Oops } from "./settings.tsx";
import { attempt, Empty, go, Head, Icon, Pick, Switch, useLoad } from "./ui.tsx";

type Row = { id: string; name: string; job: string; on: boolean; unread: boolean; tasks: number; face: string; state: Mood; waiting: string | null; next?: string | null };
export const LEVELS: [Level, string][] = [["off", "Off"], ["read", "Only read"], ["ask", "Changes, ask first"], ["auto", "Changes by itself"]];
export const LevelPick = ({ name, level, levels, simple, onChange }: { name: string; level: Level; levels?: Level[]; /** Only off and read, for Meta. */ simple?: boolean; onChange: (level: Level) => void }) =>
  <Pick label={`What ${name} may do`} value={level} options={LEVELS.filter(([key]) => key === level || ((!levels || levels.includes(key)) && (!simple || key === "off" || key === "read")))} onChange={(next) => onChange(next as Level)} />;
export const LevelHelp = () => <p className="small" style={{ margin: "0 2px 14px" }}>“Ask first” shows a card in the chat, so it does not work in a task that runs by itself. Choose “by itself” when a task has to send or change something alone.</p>;
/** A short "when": the time today, otherwise the day too. */
const soon = (at: string | number) => new Date(at).toLocaleString([], { ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { weekday: "short", day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit" });
const doing = ({ state, next, tasks }: Row) => state === "need" ? "Needs your yes" : state === "work" ? "Working now" : state === "off" ? "Turned off" : next ? `Next: ${soon(next)}` : tasks ? "Ready" : "No routines yet";
const Doing = ({ agent }: { agent: Row }) => <span className={`doing ${agent.state}`}><i /><span className="one">{doing(agent)}</span></span>;
const paint = (face: string) => ({ "--c": colourOf(face) }) as React.CSSProperties;

/** All bots, making a new one, and reading someone else's chat with one. One bot itself is in bot.tsx. */
export function Agents({ me, path, top }: { me: Me; path: string; top: (title: string) => ReactNode }) {
  const [, , id, part, chat] = path.split("/"), staff = me.role !== "user";
  return <>{top("")}<div className="page"><div className={id ? "col" : "wide"}>{!id ? <Team me={me} /> : part === "other" && chat ? <OtherChat id={id} chat={chat} /> : staff ? <NewAgent /> : <Empty>Only an admin can make a bot.</Empty>}</div></div></>;
}

function Team({ me }: { me: Me }) {
  const { data, error, reload } = useLoad(() => api<Row[]>("/bots?next=1"), [], "agents"), staff = me.role !== "user";
  useNews(reload);
  const count = (state: Mood) => data?.filter((agent) => agent.state === state).length ?? 0;
  const sum = [[count("need"), count("need") === 1 ? "needs your yes" : "need your yes"], [count("work"), "working now"], [count("idle"), "ready"]].filter(([number]) => number).map((part) => part.join(" ")).join(", ");
  return <><Head title="Bots" action={staff && <button className="btn p" onClick={() => go("/agents/new")}><Icon name="plus" />New bot</button>}>{data?.length ? `${sum ? `${sum}. ` : ""}${me.role === "owner" ? "You choose who can use each one." : staff ? "You choose who can use the ones you made." : "These are shared with you."}` : "Each bot has its own job, tools and tasks."}</Head><Oops error={error} />
    {data && (!data.length && !staff ? <Empty>No bot is shared with you yet.</Empty> : <div className="team">{data.map((agent) => <button className="tc" key={agent.id} style={paint(agent.face)} onClick={() => go(`/agents/${agent.id}`)}>
      <span className="st"><Face face={agent.face} mood={agent.state} /></span><span className="tx"><b className="one">{agent.name}{agent.unread && <i className="un" aria-label="New" />}</b><Doing agent={agent} /></span></button>)}
      {staff && <button className="tc new" onClick={() => go("/agents/new")}><svg viewBox="30 10 140 112" aria-hidden="true"><rect x="46" y="26" width="108" height="90" rx="30" /><rect x="60" y="46" width="80" height="50" rx="20" /></svg><b>Build a new bot</b></button>}</div>)}</>;
}

function NewAgent() {
  const { data, error } = useLoad(() => api<{ face: string; apps: (AppRow & { levels: Level[] })[]; people: { id: string; name: string }[] }>("/bot-choices"), []), [busy, setBusy] = useState(false);
  const [levels, setLevels] = useState<Record<string, Level>>({}), [people, setPeople] = useState<string[]>([]), [face, setFace] = useState("");
  useEffect(() => { if (data) setFace(data.face); }, [data]);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const form = new FormData(event.currentTarget);
    await attempt(async () => {
      const { id } = await api<{ id: string }>("/bots", "POST", { face, name: form.get("name"), label: form.get("label") || undefined, job: form.get("job"), first: form.get("first") || undefined, people, apps: Object.entries(levels).filter(([, level]) => level !== "off").map(([app, level]) => ({ id: app, level })) });
      go(`/agents/${id}`);
    });
    setBusy(false);
  };
  return <><Back to="/agents">Bots</Back><Head title="Build a new bot">Say what it does in your own words. Everything can be changed later.</Head><Oops error={error} />
    {data && face && <form className="frm wide-f" onSubmit={submit}><div className="dress"><Hello face={face} name="the new bot" /><div><LookPick face={face} onChange={setFace} /></div></div><Field label="Name" name="name" placeholder="For example Sara" maxLength={60} autoFocus /><Field label="What it is" name="label" placeholder="For example Sales manager" maxLength={40} required={false} />
      <label>What does it do?<textarea name="job" required rows={5} placeholder="For example: Read the client groups on WhatsApp and answer their questions politely. Never promise prices. Tell me when someone is unhappy." /></label>
      <label>First work <span className="small">(you can also ask later in a chat)</span><textarea name="first" rows={2} placeholder="For example: Check WhatsApp every hour. Make a report every morning at 9." /></label>
      <h2 className="lab">Apps</h2>{data.apps.length ? <><Card>{data.apps.map((app) => <Line key={app.id} tile={<Icon name="plug" />} name={app.name} note={app.status !== "connected" ? "Needs a sign-in" : app.practice ? "Practice data" : undefined}><LevelPick name={app.name} simple={app.meta} levels={app.levels} level={levels[app.id] ?? "off"} onChange={(level) => setLevels({ ...levels, [app.id]: level })} /></Line>)}</Card><LevelHelp /></> : <Empty>No apps are connected yet. You can add one later.</Empty>}
      <h2 className="lab">Who can use it?</h2>{data.people.length ? <Card>{data.people.map((person) => <Line key={person.id} tile={person.name[0]} name={person.name}><Switch on={people.includes(person.id)} label={person.name} onChange={(on) => setPeople(on ? [...people, person.id] : people.filter((id) => id !== person.id))} /></Line>)}</Card> : <Empty>Only you for now.</Empty>}
      <div><button className="btn p" disabled={busy}>{busy ? "Creating, up to a minute…" : "Create bot"}</button>{!busy && <button type="button" className="btn" onClick={() => go("/agents")}>Cancel</button>}</div></form>}</>;
}

function OtherChat({ id, chat }: { id: string; chat: string }) {
  const { data, error } = useLoad(() => api<{ title: string; items: Item[]; artifacts: ArtifactRow[] }>(`/bots/${id}/chats/${chat}`), [id, chat], `agent chat ${id} ${chat}`);
  return <><Back to={`/agents/${id}`}>Back to the bot</Back><Oops error={error} />{data && <><h1 style={{ marginTop: 8 }}>{data.title}</h1><p className="small">Read only. This visit is logged.</p><Items items={data.items} artifacts={data.artifacts} readOnly person={id} /></>}</>;
}
