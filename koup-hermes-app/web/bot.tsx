import { useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { api, type AppRow, type ArtifactRow, type Care, type ChatRow, type Job, type Level, type Me, type Side } from "./api.ts";
import { kindName, pinArtifact, Viewing } from "./artifacts.tsx";
import { Chat } from "./chat.tsx";
import { Face, Hello, type Mood } from "./face.tsx";
import { ConnectApps, Connected, Logo, useApps } from "./connect.tsx";
import { MyComputer } from "./sessions.tsx";
import { Card, finished, Oops } from "./settings.tsx";
import { when } from "./side.tsx";
import { ask, attempt, Empty, go, Icon, mainOpen, PinButton, removeLater, Switch, toast, useGone, useLoad } from "./ui.tsx";

export type Bot = { id: string; name: string; label: string; job: string; on: boolean; face: string; state: Mood; manage: boolean; apps: (AppRow & { level: Level; own: boolean; levels?: Level[] })[]; people?: { id: string; name: string; on: boolean }[]; others?: { id: string; title: string; person: string; at: number }[] };
type Other = { id: string; title: string; at: number; routine: boolean; unread: boolean; busy: boolean; canDelete: boolean };
type Work = { care: Care; now: { chatId: string; main: boolean; title: string; step: string; text: string }[]; done: { id: string; kind: "routine" | "change" | "artifact"; text: string; failed: boolean; at: number; chatId?: string; version?: number }[] };

/** Reloads when something happened in a chat. */
export const useNews = (reload: () => void) => useEffect(() => {
  const hear = (event: Event) => { if (["chats", "hello", "done", "artifact", "artifact-gone"].includes((event as CustomEvent).detail.type)) reload(); };
  addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear);
}, [reload]);
const wide = () => innerWidth > 1100;
const kept = () => { try { return localStorage.getItem("koup-panel") !== "closed"; } catch { return true; } };

/** One bot: the chat with it, and beside it what it does, what it made and what it is. Without an id it is the person's own bot. */
export function BotSpace({ me, id, chat, rows, side, menu }: { me: Me; id?: string; chat?: string; rows: ChatRow[]; side: Side | null; menu: ReactNode }) {
  const query = id ? `?bot=${id}` : "", home = id ? `/agents/${id}` : "/", name = `main ${id ?? "me"}`;
  const { data: bot, error, reload } = useLoad(async () => id ? await api<Bot>(`/bots/${id}`) : null, [id], id ? `agent ${id}` : ""), main = useLoad(() => api<{ id: string | null; others: Other[] }>(`/main${query}`), [id], name);
  const [panel, setPanel] = useState(() => wide() && kept()), { shown } = useContext(Viewing);
  useNews(reload); useNews(main.reload);
  const mainId = main.data?.id ?? null;
  useLayoutEffect(() => { mainOpen.id = chat ? null : mainId; return () => { mainOpen.id = null; }; }, [chat, mainId]);
  // A link to the one chat opens it in its own place.
  useEffect(() => { if (chat && chat === mainId) { history.replaceState(null, "", home); window.dispatchEvent(new PopStateEvent("popstate")); } }, [chat, mainId]);
  const show = (on: boolean) => { setPanel(on); if (wide()) try { localStorage.setItem("koup-panel", on ? "open" : "closed"); } catch { /* private window */ } };
  if (error || main.error) return <><div className="top">{menu}</div><div className="page"><div className="col"><Oops error={error || main.error} /></div></div></>;
  if ((id && !bot) || !main.data) return <div className="top">{menu}</div>;
  const face = bot?.face ?? me.face, state: Mood = bot?.state ?? side?.my.state ?? "idle", title = bot?.name ?? "My bot";
  const toggle = <button className="b-round" aria-label={panel ? "Hide details" : "Show details"} title={panel ? "Hide details" : "Show details"} aria-expanded={panel} onClick={() => show(!panel)}><Icon name="side" /></button>;
  const top = (name: ReactNode, extra?: ReactNode) => chat
    ? <div className="top">{menu}<button className="btn" onClick={() => go(home)}><Icon name="back" />{title}</button><span className="t">{name}</span>{extra}{toggle}</div>
    : <div className="top b-head">{menu}<button className="b-pill" onClick={() => show(!panel)}><Face face={face} mood={state} /><span className="one">{title}</span></button>{toggle}</div>;
  return <div className="b-space"><section className="b-chat" aria-label={title}>
    {chat ? <Chat key={chat} me={me} id={chat} rows={rows} inside={Boolean(id)} top={top} /> : <Chat key={name} me={me} id={mainId} rows={rows} inside top={top} main={{ bot: bot ?? null, onMade: () => void main.reload() }} />}</section>
    {panel && !(shown && wide()) && <Panel me={me} id={id} bot={bot ?? null} face={face} state={state} title={title} others={main.data.others} chat={chat ?? mainId} reload={() => { void reload(); void main.reload(); }} close={() => show(false)} />}</div>;
}

/** Beside the chat: only what is about the bot that is open. Everything that can be changed is in its settings. */
function Panel({ me, id, bot, face, state, title, others, chat, reload, close }: { me: Me; id?: string; bot: Bot | null; face: string; state: Mood; title: string; others: Other[]; chat: string | null; reload: () => void; close: () => void }) {
  const gone = useGone(), key = id ?? "me", base = `/agents/${key}`, may = !bot || bot.manage;
  const work = useLoad(() => api<Work>(`/work${id ? `?bot=${id}` : ""}`), [id], `work ${key}`), arts = useLoad(async () => { const all = await api<ArtifactRow[]>(id ? `/bots/${id}/artifacts` : "/artifacts"); return id ? all : all.filter((item) => !item.bot && !item.from); }, [id], `panel art ${key}`), busy = Boolean(work.data?.now.length);
  useNews(work.reload); useNews(arts.reload);
  useEffect(() => { if (!busy) return; const timer = setInterval(() => { if (!document.hidden) void work.reload(); }, 3000); return () => clearInterval(timer); }, [busy, work.reload]);
  const turn = async (on: boolean) => {
    if (!on && !await ask(`Pause ${title}? It stops what it is doing now, and its routines are paused too.`, "Pause")) return;
    await attempt(() => api(`/bots/${id}`, "PATCH", { on })).then((worked) => worked && on && toast("It can work again. Switch its routines on when you want them.")); reload();
  };
  const now = work.data?.now[0], fresh = others.filter((item) => !gone(item.id) && item.unread).length, more = others.filter((item) => !gone(item.id)).length + (bot?.others?.length ?? 0);
  return <aside className="b-panel" aria-label={`Details of ${title}`}><div className="b-ph"><span className="b-gap" /><button className="b-round" aria-label="Close details" title="Close details" onClick={close}><Icon name="x" /></button></div>
    <div className="b-id"><Hello face={face} mood={state} name={title} /><b className="one">{title}</b><span className="small">{bot ? bot.label || "Shared bot" : `Only for ${me.name.split(" ")[0]}`}</span>
      <span className={`b-st ${busy ? "work" : state}`}><i />{bot && !bot.on ? "Paused" : state === "need" ? "Needs your yes" : busy ? now!.step || "Working" : "Ready"}</span>
      {may && <div className="b-acts">{bot && <button className="btn" onClick={() => void turn(!bot.on)}><Icon name={bot.on ? "pause" : "play"} />{bot.on ? "Pause" : "Continue"}</button>}<button className="btn" onClick={() => go(`${base}/settings`)}><Icon name="gear" />Settings</button></div>}</div>
    {work.data?.care.problems.map((item) => <div className="b-bad" role="status" key={item.text}><Icon name="again" /><span>{item.text}</span></div>)}
    <Apps key={key} bot={bot} may={may} name={title} reload={reload} /><Routines id={id} may={may} chat={chat} care={work.data?.care} /><Oops error={work.error || arts.error} /><Arts made={arts.data?.filter((item) => !gone(item.id)) ?? []} />
    {more > 0 && <button className="b-li b-more" onClick={() => go(`${base}/chats`)}><Icon name="chat" /><span>Other chats</span>{fresh > 0 ? <i className="un" aria-label="New" /> : <em>{more}</em>}<Icon name="next" /></button>}</aside>;
}

/** The apps of the bot that is open. A click opens the window with all of them. */
function Apps({ bot, may, name, reload }: { bot: Bot | null; may: boolean; name: string; reload: () => void }) {
  const apps = useApps(bot, reload), [open, setOpen] = useState<"all" | "on" | null>(null);
  if (!may) return null;
  return <><h3>Apps<button className="ic" aria-label="Connect apps" title="Connect apps" onClick={() => setOpen("all")}><Icon name="plus" /></button></h3>{apps.on.length > 0 ? <button className="b-apps" aria-label="Connected apps" onClick={() => setOpen("on")}>{apps.on.slice(0, 7).map((app) => <span key={app.id} title={app.name}><Logo name={app.name} url={app.url} /></span>)}{apps.on.length > 7 && <em>+{apps.on.length - 7}</em>}</button> : apps.ready && <p className="small">None yet.</p>}
    {open && <ConnectApps apps={apps} first={open} whose={bot ? name : "your bot"} close={() => setOpen(null)} connected={<Connected apps={apps} />} computer={!bot && <MyComputer />} />}</>;
}

const soon = (at: string) => new Date(at).toLocaleString([], { ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { weekday: "short" }), hour: "2-digit", minute: "2-digit" });
/** What a bot does by itself. */
function Routines({ id, may, chat, care }: { id?: string; may: boolean; chat: string | null; care?: Care }) {
  const base = id ? `/bots/${id}/schedules` : "/schedules", { data, error, reload } = useLoad(() => api<Job[]>(base), [id], `jobs ${id ?? "me"}`); useNews(reload);
  const list = data?.filter((job) => job.on || job.next || !job.last) ?? [], change = (work: () => Promise<unknown>) => void attempt(work).then(reload), add = () => window.dispatchEvent(new CustomEvent("koup-write", { detail: "Every morning at 9, " }));
  if (!list.length && !may) return null;
  return <><h3>Routines{may && <button className="ic" aria-label="Add a routine" title="Add a routine" onClick={add}><Icon name="plus" /></button>}</h3><Oops error={error} />{Boolean(care?.every) && <div className="b-li"><Icon name="again" /><span className="g"><b className="b-link">Checks in by itself</b><small>{care!.next ? `Next ${soon(new Date(care!.next).toISOString())}` : ""}{care!.last ? ` · ${{ quiet: "Nothing new", news: "Had news", failed: "Did not work" }[care!.result ?? "quiet"]} at ${soon(new Date(care!.last).toISOString())}` : ""}</small></span></div>}{list.map((job) => <div className="b-li b-job-l" key={job.id}><Icon name="clock" /><span className="g">{job.chatId && job.chatId !== chat ? <button className="b-link" title="See the results" onClick={() => go(id ? `/agents/${id}/c/${job.chatId}` : `/chat/${job.chatId}`)}>{job.name}</button> : <b className="b-link">{job.name}</b>}<small>{finished(job) ? "Finished" : !job.on ? "Paused" : job.next ? `Next ${soon(job.next)}` : job.when}{job.lastStatus && job.lastStatus !== "ok" ? " · The last time did not work" : ""}</small></span>
    {may && <button className="ic b-del" aria-label={`Delete ${job.name}`} title="Delete" onClick={async () => { if (await ask(`Delete "${job.name}"? Its results stay.`)) change(() => api(`${base}/${job.id}`, "DELETE")); }}><Icon name="trash" /></button>}{may && !finished(job) && <Switch on={job.on} label={job.name} onChange={(on) => change(() => api(`${base}/${job.id}`, "PATCH", { on }))} />}</div>)}{data && !list.length && !care?.every && <p className="small">None yet.</p>}</>;
}

function Arts({ made }: { made: ArtifactRow[] }) {
  const { open, shown, pins } = useContext(Viewing), [all, setAll] = useState(false), now = shown && "artifact" in shown ? shown.artifact.id : "", isPinned = (item: ArtifactRow) => pins.some((pin) => pin.id === item.id);
  if (!made.length) return null;
  const list = [...made.filter(isPinned), ...made.filter((item) => !isPinned(item))];
  return <><h3>Artifacts</h3>{(all ? list : list.slice(0, 5)).map((item) => <div className={`b-art ${now === item.id ? "on" : ""}`} key={item.id}><button onClick={() => open({ artifact: { id: item.id, version: item.versions } })}><span className="b-k"><Icon name={item.mime.startsWith("image/") ? "image" : "art"} /></span><span><b className="one">{item.title}</b><small>{kindName(item.kind)} · {when(item.at)}</small></span></button><PinButton name={item.title} on={isPinned(item)} onClick={() => pinArtifact(item.id, !isPinned(item))} /></div>)}{list.length > 5 && <button className="lk" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${list.length}`}</button>}</>;
}

/** Chats from before, results of routines and, for the owner, the chats of other people with this bot. */
export function OtherChats({ me, id, menu }: { me: Me; id?: string; menu: ReactNode }) {
  const bot = useLoad(async () => id ? await api<Bot>(`/bots/${id}`) : null, [id], id ? `agent ${id}` : ""), main = useLoad(() => api<{ others: Other[] }>(`/main${id ? `?bot=${id}` : ""}`), [id]), gone = useGone(), title = bot.data?.name ?? "My bot"; useNews(main.reload);
  const list = main.data?.others.filter((item) => !gone(item.id)) ?? [], group = (name: string, items: Other[]) => items.length > 0 && <><h2 className="lab">{name}</h2><Card>{items.map((item) => <div className="li tap" key={item.id}><span className="tile"><Icon name={item.routine ? "clock" : "chat"} /></span><button className="g" onClick={() => go(id ? `/agents/${id}/c/${item.id}` : `/chat/${item.id}`)}><b>{item.title}</b><span className="small">{when(item.at)}</span></button>{item.busy ? <i className="spin" /> : item.unread && <i className="un" aria-label="New" />}
    {item.canDelete && !item.busy && <button className="ic" aria-label={`Delete ${item.title}`} title="Delete" onClick={() => removeLater(item.id, item.title, `/chats/${item.id}`)}><Icon name="trash" /></button>}</div>)}</Card></>;
  return <><div className="top">{menu}<button className="btn" onClick={() => go(id ? `/agents/${id}` : "/")}><Icon name="back" />{title}</button><span className="t">Other chats</span></div><div className="page"><div className="col"><Oops error={bot.error || main.error} />
    {group("Results of routines", list.filter((item) => item.routine))}{group("Your earlier chats", list.filter((item) => !item.routine))}{main.data && !list.length && !bot.data?.others?.length && <Empty>There are none.</Empty>}
    {me.role === "owner" && bot.data?.others && bot.data.others.length > 0 && <><h2 className="lab">Chats of other people</h2><Card>{bot.data.others.map((item) => <div className="li tap" key={item.id}><span className="tile">{item.person[0]}</span><button className="g" onClick={() => go(`/agents/${id}/other/${item.id}`)}><b>{item.person}</b><span className="small">{item.title} · {when(item.at)}</span></button></div>)}</Card><p className="small">Opening one is logged.</p></>}</div></div></>;
}
