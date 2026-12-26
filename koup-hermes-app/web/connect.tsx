import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, type AppRow, type Level } from "./api.ts";
import { LevelPick, LEVELS } from "./agents.tsx";
import { choices, GROUPS, KNOWN, type Choice, type Listed } from "./app-list.ts";
import type { Bot } from "./bot.tsx";
import { Look, Pop } from "./parts.tsx";
import { AddApp, Card, Line, Oops, Remove, signIn } from "./settings.tsx";
import { signInAt, useSignIns, viaHermes } from "./sign-in.ts";
import { ask, attempt, Empty, Icon, toast, useLoad } from "./ui.tsx";

const host = (url: string) => { try { return new URL(url).host; } catch { return ""; } };
const same = (app: AppRow, one: Choice) => app.name.toLowerCase() === one.name.toLowerCase() || app.url === one.url || (!viaHermes(app.url) && host(app.url) !== "" && host(app.url) === host(one.url));
/** The picture of an app: its logo, or the first letter of its name. */
export function Logo({ name, url = "" }: { name: string; url?: string }) {
  const [broken, setBroken] = useState(false);
  if (viaHermes(url) && !broken) return <span className="logo pic"><img src={`/api/app-logo/${url.split("/").pop()}`} alt="" loading="lazy" onError={() => setBroken(true)} /></span>;
  const known = KNOWN.find((one) => url ? host(url) === host(one.url) : one.name === name);
  return <span className="logo" style={{ "--t": known?.colour ?? "var(--mut)" } as CSSProperties}>{known?.logo ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d={known.logo} /></svg> : name[0]?.toUpperCase()}</span>;
}

type One = AppRow & { level?: Level; levels?: Level[]; own: boolean; /** A personal app that its owner lets the bot use. */ lent?: boolean };
export type AppsOf = { path: string; error: string; ready: boolean; /** What it can use now. */ on: One[]; /** Company apps it could use as well. */ more: One[]; reload: () => void; level?: (app: string, level: Level) => void; remove: (app: One) => void };
/** The apps of one bot. Without a bot they are the ones of the person's own bot. */
export function useApps(bot: Bot | null, reloadBot: () => void): AppsOf {
  const mine = useLoad(async () => bot ? null : await api<{ mine: AppRow[]; company: AppRow[] }>("/apps"), [bot?.id], bot ? "" : "apps"), reload = bot ? reloadBot : () => void mine.reload();
  const all: One[] = bot ? bot.apps : [...mine.data?.mine.map((app) => ({ ...app, own: true })) ?? [], ...mine.data?.company.map((app) => ({ ...app, own: false, level: app.can_change ? "ask" as const : "read" as const })) ?? []];
  const remove = async (app: One) => { if (await ask(`Remove ${app.name}? It is signed out too.`, "Remove")) void attempt(() => api(bot ? `/bots/${bot.id}/apps/${app.id}` : `/apps/${app.id}`, "DELETE")).then(reload); };
  useSignIns(all.filter((app) => app.own), reload);
  return { path: bot ? `/bots/${bot.id}/apps` : "/apps", error: mine.error, ready: Boolean(bot || mine.data), on: all.filter((app) => app.level !== "off"), more: all.filter((app) => app.level === "off"), reload, remove: (app) => void remove(app),
    level: bot ? (app, level) => void attempt(() => api(`/bots/${bot.id}/apps`, "PATCH", { app, level })).then(reload) : undefined };
}

/** The apps it can use now, and what it may do in each. */
export function Connected({ apps, toMeta }: { apps: AppsOf; toMeta?: () => void }) {
  if (!apps.ready) return <Oops error={apps.error} />;
  if (!apps.on.length) return <Empty>No apps yet.</Empty>;
  return <Card>{apps.on.map((app) => <Line key={app.id} tile={<Logo name={app.name} url={app.url} />} name={app.name} note={app.status !== "connected" ? app.own ? "Needs a sign-in" : "Needs a sign-in by an admin" : app.own ? "Connected here" : app.lent ? "Personal app of a person" : app.practice ? "Practice data" : "From the company"}>
    {app.status !== "connected" && app.own && <button className="btn p" onClick={() => signIn(app, apps.reload)}>Sign in</button>}
    {app.meta && toMeta ? <button className="btn" onClick={toMeta}>{app.level === "read" ? "Only read" : "Can change"}</button> : apps.level && app.levels?.length ? <LevelPick name={app.name} levels={app.levels} level={app.level!} onChange={(level) => apps.level!(app.id, level)} /> : app.level && <span className="small">{LEVELS.find(([key]) => key === app.level)![1]}</span>}
    {app.own && <Remove label={`Remove ${app.name}`} onClick={() => apps.remove(app)} />}</Line>)}</Card>;
}

/** The window to find an app and connect it. */
export function ConnectApps({ apps, whose, close, first = "all", connected, computer }: { apps: AppsOf; /** For whom, as part of a sentence. */ whose: string; close: () => void; first?: "all" | "on"; /** What is shown under Connected. */ connected?: ReactNode; /** Claude Code and Codex, only for someone's own bot. */ computer?: ReactNode }) {
  const [tab, setTab] = useState(first), [query, setQuery] = useState(""), [busy, setBusy] = useState(""), [link, setLink] = useState(false), working = useRef(false), word = query.trim().toLowerCase(), fits = (one: { name: string; text?: string; group?: string }) => `${one.name} ${one.text ?? ""} ${one.group ?? ""}`.toLowerCase().includes(word);
  const listed = useLoad(() => api<Listed[]>("/app-list"), [], "app-list"), every = listed.data ? choices(listed.data) : [];
  const add = async (known: Choice) => {
    if (working.current) return;
    working.current = true; setBusy(known.name);
    await attempt(async () => { if (await signInAt(known.url, known.name, () => api(apps.path, "POST", { name: known.name, url: known.url }))) toast(`${known.name} is connected.`); });
    working.current = false; setBusy(""); apps.reload();
  };
  const card = (key: string, logo: ReactNode, name: string, text: string, end: ReactNode) => <div className="ca" key={key}>{logo}<span><b className="one">{name}</b><small className="one">{text}</small></span>{end}</div>;
  const plus = (name: string, onClick: () => void) => <button className="b-round" aria-label={`Connect ${name}`} title="Connect" disabled={Boolean(busy)} onClick={onClick}>{busy === name ? <i className="spin" /> : <Icon name="plus" />}</button>;
  const known = (one: Choice) => { const has = apps.on.find((app) => same(app, one)); return card(one.url, <Logo name={one.name} url={one.url} />, one.name, one.text, !has ? plus(one.name, () => void add(one)) : has.status === "connected" ? <span className="ca-ok" title="Connected"><Icon name="check" /></span> : has.own ? <button className="btn" onClick={() => signIn(has, apps.reload)}>Sign in</button> : <span className="small">Needs a sign-in</span>); };
  const company = apps.level ? apps.more.filter(fits) : [], list = every.filter((one) => fits(one) && !company.some((app) => same(app, one)));
  if (link) return <Pop title="Add by link" close={close} wide><button className="back" onClick={() => setLink(false)}>← All apps</button><AddApp path={apps.path} reload={apps.reload} close={() => { setLink(false); setTab("on"); }} text="For an app that is not in the list. It needs an MCP link." /></Pop>;
  return <Pop title="Connect apps" close={close} wide><div className="ca-top"><div className="seg fit" role="group" aria-label="Which apps">{([["all", "All apps"], ["on", `Connected ${apps.on.filter((app) => app.status === "connected").length}`]] as const).map(([key, name]) => <button key={key} className={tab === key ? "on" : ""} aria-pressed={tab === key} onClick={() => setTab(key)}>{name}</button>)}</div>{tab === "all" && <Look label="Search apps" value={query} onChange={setQuery} />}</div>
    <div className="ca-in">{tab === "on" ? <>{connected ?? <Connected apps={apps} />}{!word && computer}</> : <>{(!word || "claude code codex on your computer".includes(word)) && computer}{company.length > 0 && <><h3>Ready to add</h3><div className="cas">{company.map((app) => card(app.id, <Logo name={app.name} url={app.url} />, app.name, app.lent ? "One of your own apps" : app.practice ? "Practice data" : "From the company", plus(app.name, () => { apps.level!(app.id, "read"); toast(`${app.name} is added. It can only read.`); })))}</div></>}
      {GROUPS.map((group) => { const some = list.filter((one) => one.group === group); return some.length > 0 && <section key={group}><h3>{group}</h3><div className="cas">{some.map(known)}</div></section>; })}{!listed.data ? <p className="none">{listed.error || "Loading…"}</p> : !list.length && !company.length && <p className="none">Nothing found.</p>}</>}</div>
    <div className="ca-end"><span className="small">You sign in on the page of the app, through the makers of Hermes. It is only for {whose}.</span><button className="lk" onClick={() => setLink(true)}>Add by link</button></div></Pop>;
}
