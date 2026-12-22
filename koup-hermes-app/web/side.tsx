import { useEffect, useRef, useState } from "react";
import type { Me, Side as SideData, State } from "./api.ts";
import { Face } from "./face.tsx";
import { Grip } from "./grip.tsx";
import { go, Icon, useClose, type IconName } from "./ui.tsx";

const DOING: Record<State, string> = { need: "Needs your yes", work: "Working now", off: "Turned off", idle: "" };
/** The time today, otherwise the day. */
export const when = (at: number) => { const date = new Date(at), days = (Date.now() - at) / 86_400_000; return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString([], days < 6 ? { weekday: "short" } : { day: "numeric", month: "short" }); };

/** The left side: the person's own bot on top, then the shared ones. Everything else is in the menu at the bottom. */
export function Side({ me, side, path, shut, to, logout }: { me: Me; side: SideData | null; path: string; shut: boolean; to: (path: string) => void; logout: () => void }) {
  const [query, setQuery] = useState(""), [finding, setFinding] = useState(false), [menu, setMenu] = useState(false), box = useRef<HTMLDivElement>(null);
  useClose(menu, box, () => setMenu(false));
  useEffect(() => setMenu(false), [path]);
  const mine = path === "/" || path.startsWith("/chat/") || path.startsWith("/agents/me/"), open = path.match(/^\/agents\/([^/]+)/)?.[1], bots = side?.bots.filter((bot) => `${bot.name} ${bot.label}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const page = (icon: IconName, name: string, where: string) => <button className="row" onClick={() => { setMenu(false); to(where); }}><Icon name={icon} /><span>{name}</span></button>;
  return <aside className={`side ${shut ? "" : "open"}`}><Grip panel="side" />
    <div className="b-top">{finding ? <label className="find"><Icon name="search" /><input autoFocus aria-label="Search bots" placeholder="Search bots" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setFinding(false); } }} /></label> : <span className="b-gap" />}
      <button className="b-round" aria-label={finding ? "Close search" : "Search"} title={finding ? "Close search" : "Search"} onClick={() => { setFinding(!finding); setQuery(""); }}><Icon name={finding ? "x" : "search"} /></button>
      {side?.canMake && <button className="b-round" aria-label="New bot" title="New bot" onClick={() => to("/agents/new")}><Icon name="plus" /></button>}</div>
    <div className="list b-list">
      {!query && <button className={`b-own ${mine ? "on" : ""}`} aria-current={mine ? "page" : undefined} onClick={() => to("/")}><span className="b-face"><Face face={me.face} mood={side?.my.state ?? "idle"} />{side && (side.my.unread || side.my.others > 0) && !mine && <i className="un" aria-label="New" />}</span><span className="one">My bot · {me.name.split(" ")[0]}</span></button>}
      {bots.map((bot) => { const doing = DOING[bot.state], fresh = (bot.unread || bot.others > 0) && open !== bot.id; return <button key={bot.id} className={`b-row ${open === bot.id ? "on" : ""} ${fresh ? "b-new" : ""}`} aria-current={open === bot.id ? "page" : undefined} onClick={() => to(`/agents/${bot.id}`)}><Face face={bot.face} mood={bot.state} />
        <span className="b-tx"><span className="b-nm"><b className="one">{bot.name}</b>{bot.at > 0 && <em>{when(bot.at)}</em>}</span><span className={`b-sub ${bot.state}`}><span className="one">{doing || bot.preview || bot.label || "Say hello"}</span>{fresh && <i className="un" aria-label="New" />}</span></span></button>; })}
      {side && !bots.length && <p className="small b-none">{query ? "Nothing found." : side.canMake ? "Make your first bot with the + on top." : "Bots that are shared with you will be here."}</p>}</div>
    <div className="b-me" ref={box}>{menu && <div className="menu b-menu">{page("art", "Artifacts", "/artifacts")}{me.role !== "user" && page("bars", "Analytics", "/analytics")}<hr />{page("gear", "Koup settings", "/settings")}<button className="row" onClick={logout}><Icon name="out" /><span>Log out</span></button></div>}
      <button className="b-who" onClick={() => go("/settings")}><span className="av">{me.name[0]}</span><span className="one">{me.name}</span></button>
      <button className="b-round" aria-label="Menu" title="Menu" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="grid" /></button></div></aside>;
}
