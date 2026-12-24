import { useEffect, useRef, useState } from "react";
import type { Me, Side as SideData, State } from "./api.ts";
import { Face } from "./face.tsx";
import { GroupFace } from "./group.tsx";
import { Grip } from "./grip.tsx";
import { SideSessions } from "./sessions.tsx";
import { go, Icon, useClose, type IconName } from "./ui.tsx";

const DOING: Record<State, string> = { need: "Needs your yes", work: "Working now", off: "Turned off", idle: "" };
/** The time today, otherwise the day. */
export const when = (at: number) => { const date = new Date(at), days = (Date.now() - at) / 86_400_000; return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString([], days < 6 ? { weekday: "short" } : { day: "numeric", month: "short" }); };

/** The left side: the person's own bot on top, then the shared ones. Everything else is in the menu at the bottom. */
export function Side({ me, side, path, shut, to, logout }: { me: Me; side: SideData | null; path: string; shut: boolean; to: (path: string) => void; logout: () => void }) {
  const [query, setQuery] = useState(""), [finding, setFinding] = useState(false), [menu, setMenu] = useState(false), [making, setMaking] = useState(false), add = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  useClose(menu, box, () => setMenu(false));
  useClose(making, add, () => setMaking(false));
  useEffect(() => { setMenu(false); setMaking(false); }, [path]);
  // Bots and groups are one list, the newest on top.
  const word = query.trim().toLowerCase(), inside = path.match(/^\/groups\/([^/]+)/)?.[1], groups = side?.groups.filter((group) => group.name.toLowerCase().includes(word)) ?? [];
  const mine = path === "/" || path.startsWith("/chat/") || path.startsWith("/agents/me/"), open = path.match(/^\/agents\/([^/]+)/)?.[1], bots = side?.bots.filter((bot) => `${bot.name} ${bot.label}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const page = (icon: IconName, name: string, where: string) => <button className="row" onClick={() => { setMenu(false); to(where); }}><Icon name={icon} /><span>{name}</span></button>;
  const botRow = (bot: SideData["bots"][number]) => { const doing = DOING[bot.state], fresh = (bot.unread || bot.others > 0) && open !== bot.id; return <button key={bot.id} className={`b-row ${open === bot.id ? "on" : ""} ${fresh ? "b-new" : ""}`} aria-current={open === bot.id ? "page" : undefined} onClick={() => to(`/agents/${bot.id}`)}><Face face={bot.face} mood={bot.state} />
        <span className="b-tx"><span className="b-nm"><b className="one">{bot.name}</b>{bot.at > 0 && <em>{when(bot.at)}</em>}</span><span className={`b-sub ${bot.state}`}><span className="one">{doing || bot.preview || bot.label || "Say hello"}</span>{fresh && <i className="un" aria-label="New" />}</span></span></button>; };
  return <aside className={`side ${shut ? "" : "open"}`}><Grip panel="side" />
    <div className="b-top">{finding ? <label className="find"><Icon name="search" /><input autoFocus aria-label="Search" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setFinding(false); } }} /></label> : <span className="b-gap" />}
      <button className="b-round" aria-label={finding ? "Close search" : "Search"} title={finding ? "Close search" : "Search"} onClick={() => { setFinding(!finding); setQuery(""); }}><Icon name={finding ? "x" : "search"} /></button>
      {side && (side.canMake || side.bots.length > 0) && <div className="b-new-w" ref={add}><button className="b-round" aria-label="New" title="New" aria-haspopup="true" aria-expanded={making} onClick={() => setMaking(!making)}><Icon name="plus" /></button>{making && <div className="menu">{side.canMake && page("spark", "New bot", "/agents/new")}{page("people", "New group", "/groups/new")}</div>}</div>}</div>
    <div className="list b-list">
      {!query && <button className={`b-own ${mine ? "on" : ""}`} aria-current={mine ? "page" : undefined} onClick={() => to("/")}><span className="b-face"><Face face={me.face} mood={side?.my.state ?? "idle"} />{side && (side.my.unread || side.my.others > 0) && !mine && <i className="un" aria-label="New" />}</span><span className="one">My bot · {me.name.split(" ")[0]}</span></button>}
      {[...groups.map((group) => ({ at: group.at, row: <button key={group.id} className={`b-row ${inside === group.id ? "on" : ""} ${group.unread && inside !== group.id ? "b-new" : ""}`} aria-current={inside === group.id ? "page" : undefined} onClick={() => to(`/groups/${group.id}`)}><GroupFace faces={group.faces} />
        <span className="b-tx"><span className="b-nm"><b className="one">{group.name}</b><em>{when(group.at)}</em></span><span className={`b-sub ${group.state}`}><span className="one">{DOING[group.state] || group.preview || "Say hello"}</span>{group.unread && inside !== group.id && <i className="un" aria-label="New" />}</span></span></button> })), ...bots.map((bot) => ({ at: bot.at, row: botRow(bot) }))].sort((a, b) => b.at - a.at).map((one) => one.row)}
      {side && !bots.length && !groups.length && <p className="small b-none">{query ? "Nothing found." : side.canMake ? "Make your first bot with the + on top." : "Bots that are shared with you will be here."}</p>}<SideSessions path={path} find={query.trim()} to={to} /></div>
    <div className="b-me" ref={box}>{menu && <div className="menu b-menu">{page("art", "Artifacts", "/artifacts")}{me.role !== "user" && page("bars", "Analytics", "/analytics")}<hr />{page("gear", "Koup settings", "/settings")}<button className="row" onClick={logout}><Icon name="out" /><span>Log out</span></button></div>}
      <button className="b-who" onClick={() => go("/settings")}><span className="av">{me.name[0]}</span><span className="one">{me.name}</span></button>
      <button className="b-round" aria-label="Menu" title="Menu" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="grid" /></button></div></aside>;
}
