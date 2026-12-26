import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, type AppRow, type Job, type Me } from "./api.ts";
import { SetWindow, type SetItem } from "./parts.tsx";
import { AccessPage, PeoplePage, PersonChat, PersonPage, PersonShort } from "./people.tsx";
import { ask, attempt, Empty, go, Icon, Switch, Tile, toast } from "./ui.tsx";
import { MetaPage } from "./meta.tsx";
import { ChatGptPage, PowerPage } from "./server.tsx";
import { YouPage } from "./you.tsx";
import { signInAt } from "./sign-in.ts";

export const Back = ({ to, children }: { to: string; children: ReactNode }) => <button className="back" onClick={() => go(to)}>← {children}</button>;
export const Oops = ({ error }: { error: string }) => error ? <p className="err" role="alert">{error}</p> : null;

export const Card = ({ children }: { children: ReactNode }) => <div className="panel" style={{ marginBottom: 14 }}>{children}</div>;
/** One line of a card: a picture, a name with a note under it, and what can be done with it. */
export const Line = ({ tile, name, note, children }: { tile?: ReactNode; name: ReactNode; note?: ReactNode; children?: ReactNode }) => <div className="li">{tile && <Tile>{tile}</Tile>}<div className="g"><b>{name}</b>{note && <div className="small">{note}</div>}</div>{children}</div>;
export const Remove = ({ onClick, children = "Remove", label }: { onClick: () => void; children?: string; label?: string }) => <button className="lk" aria-label={label} onClick={onClick}>{children}</button>;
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
    if (await attempt(async () => { if (await signInAt("", "", () => api(path, "POST", data))) toast(`${data.name} is added.`); })) close();
    setBusy(false); reload();
  };
  return <form className={`frm ${text ? "plain" : ""}`} onSubmit={submit}>{text && <p className="small">{text}</p>}<Field label="Name" name="name" placeholder="For example Notion" autoFocus /><Field label="MCP link" name="url" placeholder="https://" /><Field label="Key" name="key" type="password" autoComplete="off" placeholder="Only if it needs one" required={false} />
    <div><button className="btn p" disabled={busy}>{busy ? "Connecting…" : "Add app"}</button><button type="button" className="btn" onClick={close}>Cancel</button></div></form>;
}

/** Says how a sign-in at an app went, when someone comes back from it. */
export function sayAdded() {
  const query = new URLSearchParams(location.search), added = query.get("added"), failed = query.get("signin_failed");
  if (added) toast(`${added} is connected.`); if (failed) toast(`Signing in to ${failed} did not work. Try again.`);
  if (added || failed) history.replaceState(null, "", location.pathname);
}
export const signIn = (app: AppRow, reload: () => void) => void attempt(async () => { if (await signInAt(app.url, app.name, () => api(`/apps/${app.id}`, "POST", {}), app.id)) reload(); });


export const PAGES = { general: ["General", "me"], people: ["People", "people"], apps: ["Company apps", "plug"], meta: ["Meta ads", "share"], system: ["System", "bars"] } as const satisfies Record<string, SetItem>;
export type Page = keyof typeof PAGES;
const GROUPS: [string, Page[]][] = [["", ["general"]], ["Company", ["people", "apps", "meta", "system"]]];
/** Links to the pages as they were called before. What belongs to a bot moved to the settings of that bot. */
const OLD: Record<string, Page> = { home: "general", profile: "general", password: "general", account: "general", look: "general", company: "apps", access: "apps", uploads: "apps", chatgpt: "system", power: "system" };
const MOVED: Record<string, string> = { agent: "general", behave: "instructions", memory: "memory", skills: "skills" };

/** Pages only the owner has. */
const OWNERS = ["apps", "meta", "system"];
/** The settings of Koup itself: the person and the company. What is about a bot is in bot-settings.tsx. */
export function Settings({ me, path, look, close, logout, over }: { me: Me; path: string; look: (patch: Partial<Me>) => void; close: () => void; logout: () => void; over?: ReactNode }) {
  const [, , name, id, part] = path.split("/"), owner = me.role === "owner", closed = (key: string) => me.role === "user" ? ["people", ...OWNERS].includes(key) : !owner && OWNERS.includes(key), moved = MOVED[name ?? ""];
  const known = OLD[name ?? ""] ?? (name || "general"), page = known in PAGES && !closed(known) ? known as Page : null;
  useEffect(() => { if (moved) { history.replaceState(null, "", `/agents/me/settings/${moved}${id ? `/${id}` : ""}${location.search}`); window.dispatchEvent(new PopStateEvent("popstate")); } }, [moved]);
  useEffect(() => { if (!moved) sayAdded(); }, []);
  if (moved) return null;
  const ends = me.loginEnds, past = ends ? ends < Date.now() : false;
  return <SetWindow label="Koup settings" head={<b>Koup settings</b>} on={page ?? ""} menu={!name} title={page ? PAGES[page][0] : "Settings"} pick={(key) => go(`/settings/${key}`)} back={() => go("/settings")} close={close} over={over} groups={GROUPS.map(([title, pages]) => [title, pages.filter((key) => !closed(key)).map((key) => [key, PAGES[key]] as const)] as const).filter(([, pages]) => pages.length)}>
    {owner && page !== "system" && ends && ends < Date.now() + 14 * 86_400_000 && <div className="todo"><Icon name="clock" /><div><b>The ChatGPT login {past ? "ended" : "ends"} on {new Date(ends).toLocaleDateString([], { day: "numeric", month: "long" })}</b><span className="small">{past ? "No bot can answer until you connect it again." : "After that no bot can answer."}</span></div><button className="btn" onClick={() => go("/settings/system")}>Connect again</button></div>}
    <div className="s-part" key={`${page}${page === "people" ? `${id}${part}` : ""}`}>
      {page === "general" ? <YouPage me={me} look={look} logout={logout} /> : page === "apps" ? <AccessPage /> : page === "meta" ? <MetaPage /> : page === "system" ? <div className="sys"><h3 className="sec">ChatGPT</h3><ChatGptPage /><h3 className="sec">Server power</h3><PowerPage /></div>
        : page === "people" ? !id ? <PeoplePage me={me} /> : !owner ? <PersonShort me={me} id={id} /> : part && !["artifacts", "schedules", "memory"].includes(part) ? <PersonChat id={id} chat={part} /> : <PersonPage id={id} part={part} /> : <p className="none">{known in PAGES ? "This page is not open to you." : "Page not found."}</p>}
    </div></SetWindow>;
}
