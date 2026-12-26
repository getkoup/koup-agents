import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type Group, type GroupItem, type Me } from "./api.ts";
import { ChatArtifacts, Made } from "./artifacts.tsx";
import { Answer, Card, Composer, dayName, Files, Steps, Text, Tools } from "./chat.tsx";
import { Face } from "./face.tsx";
import { Pop } from "./parts.tsx";
import { Card as Panel, Line, Oops } from "./settings.tsx";
import { ask, attempt, changed, Empty, go, Head, Icon, Switch, useLoad } from "./ui.tsx";

type Choices = { people: { id: string; name: string }[]; bots: { id: string; name: string; label: string; face: string; people: string[] }[] };
/** One or two faces of its bots stand for a group. */
export const GroupFace = ({ faces }: { faces: string[] }) => <span className={`g-face ${faces.length > 1 ? "two" : ""}`}>{faces.length ? faces.map((face, i) => <Face key={i} face={face} />) : <Icon name="people" />}</span>;

/** Several people and bots in one chat. */
export function GroupSpace({ me, id, edit, menu }: { me: Me; id: string; edit: boolean; menu: ReactNode }) {
  const { data, error, reload } = useLoad(() => api<Group>(`/groups/${id}`), [id], `group ${id}`), [live, setLive] = useState<Group["live"]>([]), [hint, setHint] = useState(""), [going, setGoing] = useState(false), [low, setLow] = useState(true);
  const list = useRef<HTMLDivElement>(null), stick = useRef(true), chats = useRef<string[]>([]);
  useEffect(() => { if (data) { setLive(data.live); window.dispatchEvent(new Event("koup-rows")); } }, [data]);
  chats.current = data?.live.map((one) => one.chatId) ?? [];
  useEffect(() => {
    const hear = (event: Event) => {
      const news = (event as CustomEvent).detail;
      if (news.type === "live" && chats.current.includes(news.chatId)) return setLive((all) => all.map((one) => one.chatId === news.chatId ? { ...one, text: news.text, steps: news.steps, state: news.state } : one));
      // A chat that is not known yet belongs perhaps to a bot that just started here.
      if (["hello", "chat", "chats", "done", "artifact", "artifact-gone"].includes(news.type) || (news.type === "group" && news.groupId === id)) void reload();
    };
    const again = () => void reload();
    addEventListener("koup-event", hear); addEventListener("koup-reload-chat", again); return () => { removeEventListener("koup-event", hear); removeEventListener("koup-reload-chat", again); };
  }, [id, reload]);
  const down = () => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; };
  useLayoutEffect(down, [data, live]);
  useEffect(() => { const inner = list.current?.firstElementChild; if (!inner) return; const watch = new ResizeObserver(down); watch.observe(inner); return () => watch.disconnect(); }, [Boolean(data)]);
  if (!data) return <><div className="top">{menu}</div>{error && <div className="page"><div className="col"><Oops error={error} /></div></div>}</>;
  const who = new Map(data.members.map((one) => [one.id, one])), bots = data.members.filter((one) => one.bot), others = data.members.filter((one) => one.id !== me.id);
  const onSend = async (text: string, files: string[], model: string, effort: string) => {
    stick.current = true; setHint("");
    return attempt(async () => {
      const got = await api<{ asked: number; bots: number; toPerson: boolean }>(`/groups/${id}/messages`, "POST", { text, files, model, effort });
      if (!got.asked && got.bots && !got.toPerson) setHint("No bot was asked. Write @ and pick one, or @all.");
      await reload();
    });
  };
  const goOn = async () => { setGoing(true); stick.current = true; await attempt(() => api(`/groups/${id}/go-on`, "POST", {})); await reload(); setGoing(false); };
  const by = (from: string, name: string) => { const one = who.get(from); return <div className="g-by">{one?.face ? <Face face={one.face} mood={live.some((now) => now.bot === from) ? "work" : "idle"} /> : <span className="av">{(one?.name ?? name)[0]}</span>}<span>{one?.name ?? name}</span></div>; };
  let day = "", last = "";
  const show = (item: GroupItem) => {
    const name = dayName(item.at), line = name !== day && <div className="q-day" key={`day-${item.id}`}><span>{name}</span></div>, first = Boolean(line) || last !== item.from; day = name; last = item.kind === "info" ? "" : item.from;
    // Everyone has their own files, so the link says whose it is and in which group it was posted.
    const files = `${item.from}&group=${id}`;
    if (item.kind === "info") return [line, <p className="small g-info" key={item.id}>{item.text}</p>];
    if (item.kind === "text" && item.from === me.id) return [line, <div className="u" key={item.id}><Files paths={item.files!} person={files} />{item.text && <div className="say">{item.text}</div>}<Tools item={{ text: item.text!, at: item.at }} /></div>];
    return [line, <div className="g-m" key={item.id}>{first && by(item.from, item.name)}{item.kind === "problem" ? <p className="err">{item.text}</p>
      : item.kind === "text" ? <Answer face="round-0"><Text text={item.text!} person={files} /><Made refs={item.artifacts} rows={data.artifacts} /><Files paths={item.files!} person={files} /><Tools item={{ text: item.text!, at: item.at }} /></Answer>
      : <Card item={{ id: item.id, type: "note", kind: item.kind, data: item.data, at: item.at }} readOnly={false} />}</div>];
  };
  return <div className="b-space"><section className="b-chat" aria-label={data.name}>
    <div className="top b-head">{menu}<button className="b-pill" onClick={() => go(`/groups/${id}/edit`)}><GroupFace faces={bots.slice(0, 2).map((one) => one.face!)} /><span className="one">{data.name}</span></button><span className="g-tools"><ChatArtifacts rows={data.artifacts} /><button className="b-round" aria-label="Who is in this group" title="Who is in this group" onClick={() => go(`/groups/${id}/edit`)}><Icon name="people" /></button></span></div>
    <div className="q-wrap"><div className="msgs" ref={list} onScroll={(event) => { const box = event.currentTarget, left = box.scrollHeight - box.scrollTop - box.clientHeight; stick.current = left < 80; setLow(left < 240); }}><div className="col">
      <Oops error={error} />{!data.items.length && !live.length && <p className="small g-info">Write to everyone here. Name a bot to ask it something.</p>}
      {data.items.map(show)}
      {live.map((one) => <div className="g-m" key={one.chatId}>{by(one.bot, "")}<Answer face="round-0" aria-live="polite" aria-busy="true"><Steps steps={one.steps} live />{one.text && !one.text.trim().startsWith("[") ? <Text text={one.text} person={`${one.bot}&group=${id}`} /> : !one.steps.length && <span className="small g-wait"><i className="spin" />{one.state === "queued" || one.state === "waiting" ? "Waiting for a free place…" : one.state === "stopping" ? "Stopping…" : "Working…"}</span>}</Answer></div>)}
      {data.held && !live.length && <div className="g-held" role="status"><span>The bots wrote a lot to each other and stopped to ask you.</span><button className="btn" disabled={going} onClick={() => void goOn()}><Icon name="play" />Go on</button></div>}
      {hint && <p className="small g-info" role="status">{hint}</p>}
    </div></div>{!low && <button className="q-down" onClick={() => list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" })}><Icon name="down" />Newest</button>}</div>
    <Composer key={id} place={`group ${id}`} me={me} chat={null} group={{ name: data.name, members: [...bots, ...others.filter((one) => !one.bot), ...(bots.length > 1 ? [{ id: "all", name: "all", bot: true }] : [])] }} busy={live.length > 0} onSend={onSend} onStop={() => void attempt(() => api(`/groups/${id}/stop`, "POST", {}))} /></section>
    {edit && <Pop title={data.name} close={() => go(`/groups/${id}`)}><GroupEdit me={me} group={data} /></Pop>}</div>;
}

/** A new group, or who is in one. */
export function GroupEdit({ me, group }: { me: Me; group?: Group }) {
  const { data, error } = useLoad(() => api<Choices>("/group-choices"), []), [name, setName] = useState(group?.name ?? ""), [busy, setBusy] = useState(false);
  const [people, setPeople] = useState<string[]>(() => group ? group.members.filter((one) => !one.bot).map((one) => one.id) : [me.id]), [bots, setBots] = useState<string[]>(() => group?.members.filter((one) => one.bot).map((one) => one.id) ?? []);
  const home = `/groups/${group?.id}`, can = !group || group.mine, flip = (all: string[], id: string, on: boolean) => on ? [...all, id] : all.filter((one) => one !== id);
  const leave = async () => { if (await ask(`Leave "${group!.name}"?`, "Leave") && await attempt(() => api(`${home}/leave`, "POST", {}))) { changed(); go("/"); } };
  const remove = async () => { if (await ask(`Delete "${group!.name}"? All its messages are deleted for everyone.`) && await attempt(() => api(home, "DELETE"))) { changed(); go("/"); } };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true);
    await attempt(async () => { const { id } = group ? (await api(home, "PATCH", { name, people, bots }), group) : await api<{ id: string }>("/groups", "POST", { name, people, bots }); changed(); go(`/groups/${id}`); });
    setBusy(false);
  };
  if (!can) return <><Panel>{group!.members.map((one) => <Line key={one.id} tile={one.face ? <Face face={one.face} /> : one.name[0]} name={one.name} note={one.bot ? "Bot" : one.id === me.id ? "You" : undefined}>{null}</Line>)}</Panel><div className="g-end"><button className="btn" onClick={() => void leave()}>Leave</button></div></>;
  // A bot fits only with people it is shared with.
  const bar = (bot: Choices["bots"][number]) => people.filter((id) => !bot.people.includes(id)).map((id) => data!.people.find((one) => one.id === id)?.name).filter(Boolean).join(", ");
  return <>{!group && <Head title="New group">People and bots in one chat. A bot answers when someone names it.</Head>}<Oops error={error} />{data && <form className="frm wide-f" onSubmit={submit}>
    <label>Name<input className="inp" name="name" required maxLength={60} placeholder="For example Campaign team" value={name} autoFocus={!group} onChange={(event) => setName(event.target.value)} /></label>
    <h2 className="lab">Bots</h2>{data.bots.length ? <Panel>{data.bots.map((bot) => { const on = bots.includes(bot.id), out = bar(bot); return <Line key={bot.id} tile={<Face face={bot.face} />} name={bot.name} note={out ? `Not shared with ${out}` : bot.label || undefined}><Switch on={on} label={bot.name} onChange={(next) => setBots(flip(bots, bot.id, next))} /></Line>; })}</Panel> : <Empty>No bot is shared with you yet.</Empty>}
    <h2 className="lab">People</h2><Panel>{data.people.map((one) => <Line key={one.id} tile={one.name[0]} name={one.name} note={one.id === me.id ? "You" : undefined}>{one.id === me.id ? null : <Switch on={people.includes(one.id)} label={one.name} onChange={(next) => setPeople(flip(people, one.id, next))} />}</Line>)}</Panel>
    <div><button className="btn p" disabled={busy}>{busy ? "Please wait…" : group ? "Save" : "Create group"}</button>{group && <><button type="button" className="btn" onClick={() => void leave()}>Leave</button><button type="button" className="btn" onClick={() => void remove()}>Delete</button></>}</div></form>}</>;
}
