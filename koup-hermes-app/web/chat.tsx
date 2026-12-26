import { signInAt, viaHermes } from "./sign-in.ts";
import { memo, startTransition, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, type ApiError, type ArtifactRow, type ChatData, type ChatRow, type Item, type Live, type Me, type Step } from "./api.ts";
import { ChatArtifacts, isImage, isVideo, Made, Viewing } from "./artifacts.tsx";
import { Face, type Mood } from "./face.tsx";
import { toolName } from "../src/tool-name.ts";
import { filesIn } from "../src/files-in.ts";
import { copyText, attempt, changed, day, draft, type DraftFile, draftOf, go, Icon, type IconName, keepSame, More, openChat, pin, PinButton, recall, remember, removeLater, Rename, Safe, setDraft, toast, useClose, useDraft } from "./ui.tsx";

const fileUrl = (path: string, person?: string) => `/api/files?path=${encodeURIComponent(path)}${person ? `&person=${person}` : ""}`;
const fileName = (path: string) => path.split("/").at(-1)!;

/** How a photo, video or other file looks, both in a chat and before sending. */
function FileLook({ name, url, note }: { name: string; url: string; note?: string }) {
  if (isImage(name)) return <span className="pic"><img src={url} alt={name} /></span>;
  if (isVideo(name)) return <span className="pic"><video src={`${url}#t=0.1`} muted playsInline preload="metadata" /><span className="play"><i><Icon name="play" /></i></span></span>;
  return <span className="doc"><span className="k">{(name.includes(".") ? name.split(".").at(-1)! : "file").slice(0, 4).toUpperCase()}</span><span><b>{name}</b>{note && <span className="small">{note}</span>}</span></span>;
}
/** Uploads get a short random ending, which people do not need to see. */
const niceName = (path: string) => path.startsWith("/workspace/uploads/") ? fileName(path).replace(/-[0-9a-f]{6}(?=\.[^.]*$|$)/, "") : fileName(path);
export function Files({ paths, person }: { paths: string[]; person?: string }) {
  const { open } = useContext(Viewing);
  if (!paths.length) return null;
  return <div className="atts">{paths.map((path) => { const name = niceName(path), url = fileUrl(path, person); return <span className="att" key={path}>
    <button aria-label={`Open ${name}`} onClick={() => { if (isImage(path) || isVideo(path)) open({ file: { url, name } }); else window.open(url, "_blank", "noreferrer"); }}><FileLook name={name} url={url} note="Download" /></button></span>; })}</div>;
}
/** Files the answer points to, so the person can open them. */
export { filesIn };
/** A link is written with codes such as %20. A name with a real "%" in it is not a code, and stays as it is. */
export const plainPath = (link: string) => { try { return decodeURIComponent(link); } catch { return link; } };

/** Turning Markdown into a page is the slowest part of a chat, so it is done again only when the text is another one. */
export const Text = memo(function Text({ text, person }: { text: string; person?: string }) {
  return <Safe reset={text} instead={<div className="md" style={{ whiteSpace: "pre-wrap" }}>{text}</div>}><div className="md"><Markdown remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => <a href={href?.startsWith("/workspace/") ? fileUrl(plainPath(href), person) : href} target="_blank" rel="noreferrer">{children}</a>,
    // Pictures from the web are shown as links, so a chat cannot quietly call other sites.
    img: ({ src, alt }) => <a href={typeof src === "string" && src.startsWith("/workspace/") ? fileUrl(plainPath(src), person) : String(src ?? "")} target="_blank" rel="noreferrer">{alt || "Open image"}</a>,
    table: ({ children }) => <div className="tw"><table>{children}</table></div>,
  }}>{text}</Markdown></div></Safe>;
});
/** The answer while it is being written. When the computer is busy, it skips a few steps instead of slowing down the page. */
const LiveText = ({ text, person }: { text: string; person?: string }) => <Text text={useDeferredValue(text)} person={person} />;

export function Steps({ steps, live }: { steps: Step[]; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const now = live ? steps.findLast((step) => !step.done) ?? steps.at(-1)! : null;
  return <><button className="did" aria-expanded={open} onClick={() => setOpen(!open)}>{live ? <i className="spin" /> : <Icon name="check" />}{now ? now.label : `${steps.length} ${steps.length === 1 ? "step" : "steps"}`} <Icon name="down" /></button>
    {open && <div className="steps">{steps.map((step) => <div key={step.id} className={step.failed ? "bad" : ""}>{step.label}{step.failed ? " (did not work)" : ""}</div>)}</div>}</>;
}

const OUTCOME: Record<string, string> = { working: "Working on it…", done: "Done", declined: "You said no. Nothing was changed.", blocked: "Blocked. This is turned off for you.", failed: "It did not work.", unsure: "The app did not answer. Check it before you try again.", sign_in: "Finish signing in from Settings, Apps." };
const LONG = 400, TEXTS = ["text", "message", "body", "content", "caption"], TO = ["to", "recipient", "chat", "group", "phone", "number", "contact", "channel", "email"];
/** One value of what an app is asked to do. Nothing is hidden: a long one only starts folded. */
function Value({ value }: { value: unknown }) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1) ?? "", [open, setOpen] = useState(false);
  return <>{open || text.length <= LONG ? text : `${text.slice(0, LONG)}…`}{text.length > LONG && <button className="lk" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show everything"}</button>}</>;
}
/** What an app is asked to do. A message looks like a message, everything else is a list. */
function Args({ args }: { args: Record<string, unknown> }) {
  const has = (names: string[]) => names.find((name) => typeof args[name] === "string" && args[name]), text = has(TEXTS), to = text && has(TO), rest = Object.entries(args).filter(([name]) => name !== text && name !== to);
  return <>{to && <div className="q-to"><span className="small">To</span><b>{String(args[to])}</b></div>}{text && <blockquote><Value value={args[text]} /></blockquote>}
    {rest.length > 0 && <dl>{rest.map(([name, value]) => <div key={name}><dt>{name.replaceAll("_", " ")}</dt><dd><Value value={value} /></dd></div>)}</dl>}</>;
}
/** What Koup checked itself, such as the old and the new budget. */
const Say = ({ lines }: { lines?: string[] }) => lines?.length ? <ul className="q-say">{lines.map((line) => <li key={line}>{line}</li>)}</ul> : null;
const firstLine = (text: string) => { const line = text.trim().split(/(?<=[.!?])\s|\n/)[0]!; return line.length > 140 ? `${line.slice(0, 139)}…` : line; };
type NewAgent = { name: string; face?: string; job: string; first?: string; apps: { name: string; level: string }[]; people: { name: string }[] };
const About = ({ data }: { data: NewAgent }) => <><div className="q-who"><Face face={data.face ?? "round-0"} /><div><b>{data.name}</b><span>{firstLine(data.job)}</span></div></div>
  <div className="q-tags">{data.apps.map((app) => <span key={app.name} className={app.level === "auto" ? "warn" : ""}><Icon name="plug" />{app.name}: {app.level === "auto" ? "changes by itself" : app.level === "ask" ? "asks first" : "only reads"}</span>)}{!data.apps.length && <span><Icon name="plug" />No apps</span>}<span><Icon name="people" />{data.people.length ? ["You", ...data.people.map((person) => person.name)].join(", ") : "Only you"}</span></div></>;

export function Card({ item, readOnly }: { item: Extract<Item, { type: "note" }>; readOnly: boolean }) {
  const { data, kind } = item, [busy, setBusy] = useState(false), [key, setKey] = useState(""), [open, setOpen] = useState(false);
  const answer = async (yes: boolean) => {
    setBusy(true);
    await attempt(async () => { await signInAt(yes && app ? data.url : "", data.name, () => api(`/notes/${item.id}`, "POST", { yes, ...(key.trim() ? { key } : {}) })); });
    setBusy(false);
    window.dispatchEvent(new Event("koup-reload-chat"));
  };
  const agent = kind === "new_bot", app = kind === "add_app", what = agent || app ? "" : data.title ?? toolName(data.tool, data.app).replace(/^./, (letter: string) => letter.toUpperCase());
  const full = agent ? <div className="q-full"><b>Its job</b>{"\n"}{data.job}{data.first && <>{"\n\n"}<b>Starts with</b>{"\n"}{data.first}</>}</div> : null;
  if (data.status !== "waiting") {
    const said = agent ? ({ done: `${data.name} is ready`, declined: "The bot was not made", working: `Making ${data.name}, up to a minute…` } as Record<string, string>)[data.status] : app ? ({ done: `${data.name} is added`, declined: `${data.name} was not added` } as Record<string, string>)[data.status] : data.status === "done" ? `${what} in ${data.app}: done` : data.status === "declined" ? `${what}: you said no` : undefined;
    return <div className={`q-done ${data.status === "working" || data.status === "done" ? "" : "no"}`} role="status"><div>{data.status === "working" ? <i className="spin" /> : <span className="q-mark"><Icon name={data.status === "done" ? "check" : "x"} /></span>}<b>{data.by && `${data.by} · `}{said ?? `${what || data.name}: ${OUTCOME[data.status] ?? data.status}`}</b>
      <button className="lk" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide" : "Details"}</button>{agent && data.status === "done" && <button className="btn" onClick={() => go(`/agents/${data.botId}`)}>Open</button>}</div>
      {open && <div className="q-in">{agent ? <><About data={data} />{full}</> : app ? <p className="small">{!viaHermes(data.url) && <>{data.url}<br /></>}{data.bot ? `For ${data.bot}` : "Only for your own bot"}</p> : <><p className="small">{data.why ?? OUTCOME[data.status]}</p><Say lines={data.say} /><Args args={data.args} /></>}</div>}</div>;
  }
  return <div className="q-ask"><p className="small">{data.by && <b>{data.by} asks you: </b>}{agent ? "Make this bot?" : app ? "Add this app?" : `${what} in ${data.app}?`}</p>
    {agent ? <About data={data} /> : app ? <div className="q-who"><span className="tile"><Icon name="plug" /></span><div><b>{data.name}</b><span>{!viaHermes(data.url) && <>{data.url}<br /></>}{data.bot ? `${data.bot} will be able to use it. Only an admin who manages it can add this.` : "Only you will be able to use it."}</span></div></div> : <><Say lines={data.say} /><Args args={data.args} /></>}
    {app && !viaHermes(data.url) && !readOnly && <input className="inp" type="password" autoComplete="off" aria-label="Key" placeholder="Key, only if the app gave you one" value={key} onChange={(event) => setKey(event.target.value)} />}
    {open && full}<div className="q-btns">{readOnly ? <span className="small">Waiting for an answer.</span> : <><button className="btn p" disabled={busy} onClick={() => answer(true)}>{busy ? "Please wait…" : agent ? "Make bot" : app ? "Add" : "Yes, do it"}</button><button className="btn" disabled={busy} onClick={() => answer(false)}>No</button></>}
      <span className="q-gap" />{full && <button className="lk" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide details" : "Details"}</button>}</div></div>;
}

/** An answer, with the face of the agent beside it. */
export const Answer = ({ face, mood = "idle", children, ...rest }: { face?: string; mood?: Mood; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) => face
  ? <div className="a faced" {...rest}><Face face={face} mood={mood} /><div>{children}</div></div> : <div className="a" {...rest}>{children}</div>;

/** What a schedule posted. */
const Result = ({ face, children }: { face?: string; children: React.ReactNode }) => face ? <Answer face={face}>{children}</Answer> : <div className="note">{children}</div>;

/** A small line about what bots and people wrote to each other. A click shows the words. */
function Line({ icon, title, open: start = false, busy, children }: { icon: IconName; title: string; open?: boolean; busy?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(start);
  return <div className="q-talk"><button aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={icon} /><span>{title}</span>{busy && <em>{busy}</em>}<Icon name="down" /></button>{open && <div>{children}</div>}</div>;
}
const Said = ({ who, text, files = [], person }: { who: string; text: string; files?: string[]; person?: string }) => <><b>{who}</b><Text text={text} person={person} /><Files paths={files} person={person} /></>;
type Talked = { from: string; fromFace?: string; to: string; toFace?: string; toId?: string; /** The chat the other bot works in. */ chat?: string; bot: boolean; /** Shown in the chat of the bot that was asked. */ heard?: boolean; text: string; files?: string[]; wants: boolean; status: string; reply?: string; replyFiles?: string[] };
const stateOf = (data: Talked) => !data.wants ? undefined : data.status === "sent" ? "No answer yet" : data.status === "failed" ? "Did not work" : "Answered";
function Talks({ data, person }: { person?: string; data: Talked }) {
  return <Line icon="chat" title={`${data.from} ${data.wants && data.bot ? "asked" : "wrote to"} ${data.to}`} busy={stateOf(data)}>
    <Said who={data.from} text={data.text} files={data.files} person={person} />{data.reply && <Said who={data.to} text={data.reply} files={data.replyFiles} person={person} />}</Line>;
}
const Whole = ({ data }: { data: Talked }) => data.chat && data.toId ? <button className="lk" onClick={() => go(`/agents/${data.toId}/c/${data.chat}`)}>Open everything they wrote</button> : null;
/** The bots that were asked for one answer, in one small line. A click shows what each was asked and what it said. */
function Messaged({ all, person }: { all: Talked[]; person?: string }) {
  const [open, setOpen] = useState(false), bots = all.filter((one, i) => all.findIndex((other) => other.to === one.to) === i), waits = all.filter((one) => one.wants && one.status === "sent").length, failed = all.some((one) => one.status === "failed");
  return <div className="q-talk q-bots"><button aria-expanded={open} onClick={() => setOpen(!open)}><span>Messaged</span><i className="q-faces">{bots.slice(0, 5).map((one) => one.toFace && <Face key={one.to} face={one.toFace} mood={one.status === "sent" && one.wants ? "work" : "idle"} />)}</i><span>{bots.length === 1 ? bots[0]!.to : `${bots.length} bots`}</span>{(waits > 0 || failed) && <em>{waits ? "No answer yet" : "Did not work"}</em>}<Icon name="down" /></button>
    {open && <div>{all.map((one, i) => <div className="q-one" key={i}><Said who={`${one.from} asked ${one.to}`} text={one.text} files={one.files} person={person} />{one.reply ? <Said who={`${one.to} replied`} text={one.reply} files={one.replyFiles} person={person} /> : one.wants && <p className="small">No answer yet.</p>}<Whole data={one} /></div>)}</div>}</div>;
}
const asks = (one?: Item) => one?.type === "note" && one.kind === "talk" && Boolean(one.data.bot) && !one.data.heard;
const flat = (text: string) => text.replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim();
/** In the chat with the bot that was asked: who asked what, and what it replied. */
function Heard({ data, person }: { data: Talked; person?: string }) {
  const [open, setOpen] = useState(false);
  return <div className="q-talk q-heard"><button aria-expanded={open} onClick={() => setOpen(!open)}>{data.fromFace && <Face face={data.fromFace} />}<span className="g"><span className="one"><b>{data.from} asked:</b> {flat(data.text)}</span><span className="one">{data.reply ? <><b>{data.to} replied:</b> {flat(data.reply)}</> : data.wants ? data.status === "failed" ? "It did not work." : `${data.to} is working on it…` : ""}</span></span><Icon name="down" /></button>
    {open && <div><Said who={`${data.from} asked`} text={data.text} person={person} />{data.reply && <Said who={`${data.to} replied`} text={data.reply} person={person} />}{data.reply && <Files paths={filesIn(data.reply)} person={person} />}<Whole data={data} /></div>}</div>;
}

/** Small buttons under a message. */
export function Tools({ item, again, edit }: { item: { text: string; at: number }; again?: () => void; edit?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!await copyText(item.text)) return toast("Your browser did not allow copying.");
    setCopied(true); setTimeout(() => setCopied(false), 1400);
  };
  return <div className="q-tools"><span>{new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>{item.text && <button onClick={() => void copy()}><Icon name={copied ? "check" : "copy"} />{copied ? "Copied" : "Copy"}</button>}
    {edit && <button onClick={edit}><Icon name="pen" />Edit and resend</button>}{again && <button onClick={again}><Icon name="again" />Ask again</button>}</div>;
}
export const dayName = (at: number) => { const name = day(at); return name === "Today" || name === "Yesterday" ? name : new Date(at).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }); };

/** How many of the newest messages are on the screen at once. The older ones follow right behind, without blocking the page. */
const FIRST = 10;
export const Items = memo(function Items({ items, artifacts, readOnly = false, me, person, face, onEdit, onAgain, onForget }: { items: Item[]; onForget?: (id: string) => void; artifacts: ArtifactRow[]; readOnly?: boolean; /** The person who looks, when they may only remove what they wrote themselves. */ me?: string; person?: string; face?: string; onEdit?: (text: string, files: string[]) => void; onAgain?: (text: string, files: string[]) => void }) {
  const [from, setFrom] = useState(() => Math.max(0, items.length - FIRST));
  useEffect(() => { if (from) startTransition(() => setFrom(Math.max(0, from - 2 * FIRST))); }, [from]);
  let shown = "";
  return <>{items.map((item, i) => {
    const name = dayName(item.at), line = name !== shown && !(item.type === "user" && item.waiting) && <div className="q-day" key={`day-${item.id}`}><span>{name}</span></div>; shown = name;
    if (i < from) return null;
    // The card itself already shows the answer.
    if (item.type === "user" && item.talk?.kind === "go") return line;
    if (item.type === "user" && (item.talk?.kind === "wake" || item.talk?.kind === "fix")) return [line, <Line key={item.id} icon={item.talk.kind === "wake" ? "clock" : "again"} title={item.talk.kind === "wake" ? "Checked in by itself" : "Repairs something by itself"} busy={item.waiting ? "Waits until the bot is done" : undefined}><Text text={item.text} /></Line>];
    if (item.type === "user" && item.talk) return [line, <Line key={item.id} icon="chat" open={item.talk.kind === "ask"} title={item.talk.kind === "answer" ? `${item.talk.name} answered` : `${item.talk.name} asks${item.talk.asked ? `, for ${item.talk.asked}` : ""}`} busy={item.waiting ? "Waits until the bot is done" : undefined}><Text text={item.text} person={person} /><Files paths={item.files} person={person} /></Line>];
    if (item.type === "user") return [line, <div className="u" key={item.id}>{item.from && <span className="small">{item.from}</span>}<Files paths={item.files} person={person} />{item.text && <div className="say">{item.text}</div>}{item.waiting ? <span className="small q-next">Waits until the bot is done.{onForget && (me === undefined || item.by === me) && <button className="lk" onClick={() => onForget(item.id)}>Remove</button>}</span> : <Tools item={item} edit={onEdit && (item.text || item.files.length) ? () => onEdit(item.text, item.files) : undefined} />}</div>];
    if (item.type === "assistant") {
      // Only the last answer to a question can be asked again.
      const before = onAgain && items[i + 1]?.type !== "assistant" ? items.slice(0, i).findLast((one) => one.type === "user") as Extract<Item, { type: "user" }> | undefined : undefined;
      return [line, <Answer face={face} key={item.id}><Steps steps={item.steps} /><Text text={item.text} person={person} /><Made refs={item.artifacts} rows={artifacts} /><Files paths={filesIn(item.text)} person={person} /><Tools item={item} again={before && !before.talk ? () => onAgain!(before.text, before.files) : undefined} /></Answer>];
    }
    if (item.kind === "talk" && item.data.heard) return [line, <Heard key={item.id} data={item.data} person={person} />];
    if (asks(item)) {
      // Bots that were asked one after the other share one line.
      if (i > from && asks(items[i - 1])) return line || null;
      const end = items.findIndex((one, at) => at > i && !asks(one));
      return [line, <Messaged key={item.id} all={items.slice(i, end < 0 ? undefined : end).flatMap((one) => one.type === "note" ? [one.data as Talked] : [])} person={person} />];
    }
    if (item.kind === "talk") return [line, <Talks key={item.id} data={item.data} person={person} />];
    if (item.kind === "care") return [line, <Result face={face} key={item.id}><div className="small q-sch"><Icon name="again" />From Koup</div><Text text={item.data.text} /></Result>];
    if (item.kind === "message") return [line, <Result face={face} key={item.id}><div className="small q-sch"><Icon name="chat" />Message from {item.data.from}{item.data.asked ? `, for ${item.data.asked}` : ""}</div><Text text={item.data.text} person={person} /><Files paths={item.data.files ?? []} person={person} />
      {item.data.wants && <p className="small q-reply">{item.data.status === "answered" ? "Your answer was passed on." : readOnly ? "No answer yet." : "Answer here, and it will be passed on."}</p>}</Result>];
    return [line, item.kind === "schedule"
      ? <Result face={face} key={item.id}><div className="small q-sch"><Icon name="clock" />{item.data.name} · {new Date(item.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</div>
        {item.data.failed ? <p className="err">This schedule did not finish. {item.data.text}</p> : <><Text text={item.data.text} person={person} /><Made refs={item.data.artifacts} rows={artifacts} /><Files paths={filesIn(item.data.text)} person={person} /></>}</Result>
      : <Card key={item.id} item={item} readOnly={readOnly} />];
  })}</>;
});

const sizeOf = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const ADD = [["image", "Photos", "JPG, PNG, WebP", "image/*"], ["video", "Videos", "MP4, MOV", "video/*"], ["file", "Files", "CSV, PDF, Word, Excel", ""]] as const;

type Skill = { name: string; description: string };
/** Skills whose name starts with the typed word come first, then other matches. */
export function findSkills(skills: Skill[], typed: string) {
  const word = typed.toLowerCase(), rank = ({ name, description }: Skill) => name.toLowerCase().startsWith(word) ? 0 : name.toLowerCase().includes(word) ? 1 : (description ?? "").toLowerCase().includes(word) ? 2 : 3;
  return skills.filter((skill) => rank(skill) < 3).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** With `group` the message goes to a group: "@" offers its members, and there is no model and no skill to choose. */
export function Composer({ me, chat, busy, onSend, onStop, bot, fresh, group, place: where }: { /** Where one writes. What is not sent yet is kept for each place. */ place: string; group?: { name: string; members: { id: string; name: string; bot: boolean }[] }; me: Me; /** The first page, where a chat with the own agent starts. */ fresh?: boolean; bot?: { id: string; name: string } | null; chat: { model: string; effort: string } | null; busy: boolean; onSend: (text: string, files: string[], model: string, effort: string, about?: string) => Promise<boolean>; onStop: () => void }) {
  const { text, files } = useDraft(where), setText = (text: string) => setDraft(where, () => ({ text })), setFiles = (change: (all: DraftFile[]) => DraftFile[]) => setDraft(where, (old) => ({ files: change(old.files) }));
  const [menu, setMenu] = useState<"" | "add" | "model" | "skills">(""), [sending, setSending] = useState(false), [dragging, setDragging] = useState(false);
  const [model, setModel] = useState(chat?.model ?? me.defaultModel), [effort, setEffort] = useState(chat?.effort ?? "medium");
  const picker = useRef<HTMLInputElement>(null), bar = useRef<HTMLDivElement>(null), { open } = useContext(Viewing), loading = files.some((file) => !file.path);
  useEffect(() => { if (chat) { setModel(chat.model); setEffort(chat.effort); } }, [chat?.model, chat?.effort]);
  // "/" at the start of a message opens the skills. The + button opens them too, also when something is already written.
  const [skills, setSkills] = useState<Skill[] | null>(null), [spot, setSpot] = useState(0), [hidden, setHidden] = useState(false), [more, setMore] = useState(false), area = useRef<HTMLTextAreaElement>(null);
  /** Puts something in the message box. What was there can be taken back. */
  const write = (next: { text: string; files?: DraftFile[] }, said = "") => {
    const old = draftOf(where); setDraft(where, () => ({ files: [], ...next })); setHidden(true); area.current?.focus();
    if ((old.text.trim() || old.files.length) && old.text !== next.text) toast(said || "Your unsent text was replaced.", () => setDraft(where, () => old)); else if (said) toast(said);
  };
  useEffect(() => { if (!draft.text) return; const { text } = draft; draft.text = ""; write({ text }); }, []);
  // A new chat can start from an artifact someone opened.
  const [about, setAbout] = useState(fresh ? draft.about : null);
  useEffect(() => { if (!fresh) return; draft.about = null; const hear = () => { setAbout(draft.about); draft.about = null; area.current?.focus(); }; addEventListener("koup-about", hear); return () => removeEventListener("koup-about", hear); }, []);
  useEffect(() => { const hear = (event: Event) => {
    const { detail } = event as CustomEvent<string | { text: string; files: string[]; person?: string }>;
    if (typeof detail === "string") return write({ text: detail });
    write({ text: detail.text, files: detail.files.map((path) => ({ key: path, name: niceName(path), url: fileUrl(path, detail.person), size: "", path })) }, "Change it below and send it again.");
  }; addEventListener("koup-write", hear); return () => removeEventListener("koup-write", hear); }, []);
  const typed = (group ? text.match(/(?:^|\s)@([^@\n]*)$/) : text.match(/^\/(\S*)$/))?.[1], names = group && typed !== undefined && !hidden ? group.members.filter((one) => one.name.toLowerCase().startsWith(typed.toLowerCase())) : [];
  const choosing = group ? names.length > 0 : menu === "skills" || (typed !== undefined && !hidden), found = group ? names.map((one) => ({ name: one.name, description: one.name === "all" ? "Every bot here" : one.bot ? "Bot" : "Person" })) : choosing ? findSkills(skills ?? [], typed ?? "") : [];
  useEffect(() => { if (choosing && !group) api<Skill[]>(`/commands${bot ? `?bot=${bot.id}` : ""}`).then(setSkills, () => setSkills((all) => all ?? [])); }, [choosing, bot?.id]);
  useEffect(() => setSpot(0), [typed, choosing]);
  // The chosen model is in view when the menu opens.
  const shown = useCallback((row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" }), []);
  const choose = (skill: Skill) => { setText(group ? `${text.slice(0, text.length - typed!.length)}${skill.name} ` : `/${skill.name} ${typed === undefined ? text : ""}`); setMenu(""); area.current?.focus(); };
  useClose(Boolean(menu) || choosing, bar, () => { setMenu(""); setHidden(true); });
  const upload = async (list: File[]) => {
    const added = list.map((file) => ({ file, draft: { key: crypto.randomUUID?.() ?? String(Math.random()), name: file.name || "file", url: URL.createObjectURL(file), size: sizeOf(file.size), path: null } as DraftFile }));
    if (files.length + added.length > 10) return void attempt(async () => { throw new Error("You can send up to 10 files at once."); });
    setFiles((all) => [...all, ...added.map((item) => item.draft)]);
    await Promise.all(added.map(async ({ file, draft }) => {
      const worked = await attempt(async () => {
        if (file.size > 25 * 1_048_576) throw new Error(`${draft.name} is over 25 MB.`);
        const form = new FormData(); form.set("file", file);
        const { path } = await api<{ path: string }>(`/files${bot ? `?bot=${bot.id}` : ""}`, "POST", form);
        setFiles((all) => all.map((item) => item.key === draft.key ? { ...item, path } : item));
      });
      if (!worked) setFiles((all) => all.filter((item) => item.key !== draft.key));
    }));
  };
  // Files can be dropped anywhere on the chat.
  const add = useRef(upload); add.current = upload;
  useEffect(() => {
    let timer: Timer;
    const over = (event: DragEvent) => { if (!event.dataTransfer?.types.includes("Files")) return; event.preventDefault(); setDragging(true); clearTimeout(timer); timer = setTimeout(() => setDragging(false), 250); };
    const drop = (event: DragEvent) => { if (!event.dataTransfer?.files.length) return; event.preventDefault(); setDragging(false); void add.current([...event.dataTransfer.files]); };
    addEventListener("dragover", over); addEventListener("drop", drop);
    return () => { clearTimeout(timer); removeEventListener("dragover", over); removeEventListener("drop", drop); };
  }, []);
  const submit = async () => {
    if (sending || loading || (!text.trim() && !files.length)) return;
    setSending(true);
    // The box is empty at once, so the next message can be written already. When it was not sent, the text comes back.
    setDraft(where, () => ({ text: "", files: [] })); setAbout(null);
    if (!await onSend(text, files.map((file) => file.path!), model, effort, about?.id)) { setDraft(where, (now) => ({ text: [text, now.text].filter(Boolean).join("\n\n"), files: [...files, ...now.files] })); setAbout(about); }
    setSending(false);
  };
  const current = me.models.find((item) => item.id === model), big = (word: string) => word[0]!.toUpperCase() + word.slice(1);
  // Both menus open upwards, so they may only be as tall as the free space above.
  const place = bar.current?.parentElement?.getBoundingClientRect();
  const modelRow = (item: Me["models"][number]) => <button key={item.id} className="row" aria-pressed={model === item.id} ref={model === item.id ? shown : undefined} onClick={() => setModel(item.id)}><span>{item.label}{item.long ? " (long)" : ""}</span>{model === item.id && <Icon name="check" />}</button>;
  return <div className="comp"><div className="col"><div className="box">
    {about && <div className="about"><Icon name="art" /><span>About “{about.title}”</span><button className="ic" aria-label="Not about this artifact" onClick={() => setAbout(null)}><Icon name="x" /></button></div>}
    {files.length > 0 && <div className="atts">{files.map((file) => <span className={`att ${file.path ? "" : "wait"}`} key={file.key}>
      <button aria-label={`Open ${file.name}`} onClick={() => { if (isImage(file.name) || isVideo(file.name)) open({ file: { url: file.url, name: file.name } }); }}><FileLook name={file.name} url={file.url} note={file.path ? file.size : "Adding…"} />{!file.path && <i className="spin" style={{ position: "absolute", inset: 0, margin: "auto", width: 20, height: 20 }} />}</button>
      <button className="del" aria-label={`Remove ${file.name}`} onClick={() => setFiles((all) => all.filter((item) => item.key !== file.key))}><Icon name="x" /></button></span>)}</div>}
    <textarea ref={area} autoFocus aria-label="Message" placeholder={group ? `Message ${group.name}, @ for a name` : bot ? `Message ${bot.name}` : "Ask anything, or type / for skills"} value={text} onChange={(event) => { setText(event.target.value); setHidden(false); }} onPaste={(event) => { if (event.clipboardData.files.length) { event.preventDefault(); void upload([...event.clipboardData.files]); } }}
      onKeyDown={(event) => {
        if (choosing && found.length && !event.nativeEvent.isComposing) {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step) { event.preventDefault(); return setSpot((spot + step + found.length) % found.length); }
          if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") { event.preventDefault(); return choose(found[spot] ?? found[0]!); }
        }
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
    <div className="bar" ref={bar}><input ref={picker} className="hide" type="file" multiple onChange={(event) => { void upload([...event.target.files ?? []]); event.target.value = ""; }} />
      <button className="ic" aria-label="Add photos, videos or files" title="Add photos, videos or files" aria-haspopup="true" aria-expanded={menu === "add"} onClick={() => setMenu(menu === "add" ? "" : "add")}><Icon name="plus" /></button>
      {menu === "add" && <div className="menu" style={{ left: 0, bottom: "calc(100% + 8px)", width: 230 }}>{ADD.map(([icon, name, hint, accept]) => <button key={name} className="row" onClick={() => { setMenu(""); picker.current!.accept = accept; picker.current!.click(); }}><Icon name={icon} /><span>{name}<small>{hint}</small></span></button>)}{!group && <button className="row" onClick={() => setMenu("skills")}><Icon name="spark" /><span>Skills<small>Or type / in an empty message</small></span></button>}</div>}
      {choosing && <div className="menu cmds" style={{ maxHeight: Math.min(340, (place?.top ?? 340) - 68) }} role="listbox" aria-label={group ? "Names" : "Skills"}>{found.map((skill, i) => <button key={skill.name} className={`row ${i === spot ? "on" : ""}`} role="option" aria-selected={i === spot} ref={i === spot ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined} onClick={() => choose(skill)}><span>{group ? "@" : "/"}{skill.name}<small>{skill.description}</small></span></button>)}
        {!found.length && <p className="small">{skills ? "No skills to use here." : "Loading skills…"}</p>}</div>}
      {group ? <span className="b-gap" /> : <button className="model" aria-haspopup="true" aria-expanded={menu === "model"} onClick={() => { setMenu(menu === "model" ? "" : "model"); setMore(Boolean(current?.long)); }}><span>{current?.label ?? model}{current?.long ? " (long)" : ""} · {big(effort)}<i className="w"> thinking</i></span> <Icon name="down" /></button>}
      {menu === "model" && <div className="menu models" style={{ maxHeight: Math.min(560, (place?.bottom ?? 560) - 112) }}><div className="list"><div className="small" style={{ padding: "4px 9px" }}>Model</div>{me.models.filter((item) => !item.long).map(modelRow)}
        {me.models.some((item) => item.long) && <button className="row" aria-expanded={more} onClick={() => setMore(!more)}><span style={{ color: "var(--mut)" }}>Versions for very long chats</span><Icon name="down" /></button>}{more && me.models.filter((item) => item.long).map(modelRow)}</div><hr />
        <div className="small" style={{ padding: "2px 9px 6px" }}>Thinking</div><div className="seg">{["low", "medium", "high"].map((item) => <button key={item} className={effort === item ? "on" : ""} aria-pressed={effort === item} onClick={() => setEffort(item)}>{big(item)}</button>)}</div>
        <div className="small" style={{ padding: "7px 9px 3px" }}>Low is quicker. High is slower, but better for hard questions.</div></div>}
      {busy && <button className={text.trim() || files.length ? "ic" : "send"} aria-label="Stop" title="Stop" onClick={onStop}><Icon name="stop" /></button>}{(!busy || text.trim() || files.length > 0) && <button className="send" aria-label="Send" disabled={sending || loading || (!text.trim() && !files.length)} title={busy ? "Send. It starts when the bot is done." : undefined} onClick={submit}><Icon name="up" /></button>}</div>
  </div></div>{dragging && <div className="drop" style={{ display: "grid" }}>Drop photos, videos or files here</div>}</div>;
}

/** What the person reads before the first words or steps of an answer. */
function working(live: Live | null, bot?: string) {
  if (live?.state === "queued") return `Waiting. ${bot ? `3 chats with ${bot}` : "3 of your chats"} are working now. This one starts by itself.`;
  if (live?.state === "waiting") return "Waiting for a free place. Your message is saved.";
  if (live?.state === "stopping") return "Stopping…";
  return live?.state === "starting" ? "Starting. Your message is saved." : "Working…";
}

/** `main` is the one chat with an agent. Before its first message it has no id yet. */
export type Main = { bot: { id: string; name: string; face: string; job: string; on: boolean } | null; onMade: (id: string) => void };
export function Chat({ me, id, rows, top, inside, main }: { me: Me; id: string | null; rows: ChatRow[]; inside?: boolean; main?: Main; top: (title: React.ReactNode, extra?: React.ReactNode) => React.ReactNode }) {
  const before = () => id ? recall<ChatData>(`chat ${id}`) : null;
  const [found, setChat] = useState<ChatData | null>(before), [now, setNow] = useState<{ id: string | null; live: Live | null }>(() => ({ id, live: before()?.live ?? null })), [at, setAt] = useState(id), [pending, setPending] = useState<{ text: string; files: string[] } | null>(null), [error, setError] = useState("");
  const [naming, setNaming] = useState(false), [low, setLow] = useState(true), { open, shown } = useContext(Viewing);
  const list = useRef<HTMLDivElement>(null), stick = useRef(true), sentTo = useRef<string | null>(null), turn = useRef(0);
  // Both belong to one chat and count only on its own page. Without this, a late redraw could leave the Stop button of a working chat on a new one.
  const chat = found?.id === id ? found : null, live = now.id === id ? now.live : null, setLive = (live: Live | null) => setNow({ id, live });
  // Another chat: what it showed last time is there at once, and the newest comes a moment later.
  if (at !== id) { const old = before(); setAt(id); setChat(old); setLive(old?.live ?? null); setError(""); setNaming(false); setLow(true); if (id !== sentTo.current) setPending(null); }
  const load = useCallback(async () => {
    if (!id) return;
    // Only the newest load counts, and only while its chat is still open.
    const mine = ++turn.current;
    try { const data = await api<ChatData>(`/chats/${id}`); if (mine !== turn.current || data.id !== openChat()) return;
      if (data.group) { history.replaceState(null, "", `/groups/${data.group}`); return void window.dispatchEvent(new PopStateEvent("popstate")); }
      // A chat with an agent belongs on that agent's page.
      if (data.bot && !inside) { history.replaceState(null, "", `/agents/${data.bot.id}/c/${data.id}`); return void window.dispatchEvent(new PopStateEvent("popstate")); }
      const now = keepSame(recall(`chat ${id}`), data); remember(`chat ${id}`, now);
      setChat(now); setLive(now.live); setPending(null); setError(""); if (data.bot) window.dispatchEvent(new Event("koup-rows")); }
    catch (problem) {
      setError((problem as Error).message);
      if ((problem as ApiError).status === 404) { remember(`chat ${id}`, null); setChat(null); setLive(null); }
      // Hermes or Koup is restarting, so look again soon.
      if ([0, 502, 503].includes((problem as ApiError).status) && id === openChat()) setTimeout(() => void load(), 3000);
    }
  }, [id]);
  useLayoutEffect(() => { stick.current = true; void load(); }, [id]);
  useEffect(() => {
    const onEvent = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data.type === "hello") return void load();
      if (data.chatId !== id) return;
      if (data.type === "live") setLive({ text: data.text, steps: data.steps, state: data.state });
      if (data.type === "done" || data.type === "chat" || data.type === "artifact") void load();
    };
    addEventListener("koup-event", onEvent); addEventListener("koup-reload-chat", load);
    return () => { removeEventListener("koup-event", onEvent); removeEventListener("koup-reload-chat", load); };
  }, [id, load]);
  // The answer normally comes by itself. This look now and then also finds it when that news was missed.
  const busy = Boolean(live);
  useEffect(() => { if (!busy) return; const timer = setInterval(() => { if (!document.hidden) void load(); }, 10_000); return () => clearInterval(timer); }, [busy, load]);
  useEffect(() => {
    const inner = list.current?.firstElementChild;
    if (!inner) return;
    const watch = new ResizeObserver(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; });
    watch.observe(inner); return () => watch.disconnect();
  }, [id, Boolean(pending)]);
  useLayoutEffect(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [chat, live, pending]);

  const acts = useRef<(text: string, files: string[]) => void>(() => {}), onAgain = useCallback((text: string, files: string[]) => acts.current(text, files), []);
  const edits = useRef<(text: string, files: string[]) => void>(() => {}), onEdit = useCallback((text: string, files: string[]) => edits.current(text, files), []);
  const onSend = async (text: string, files: string[], model: string, effort: string, about?: string) => {
    setPending({ text, files }); stick.current = true;
    const worked = await attempt(async () => {
      const result = await api<{ id: string }>(id ? `/chats/${id}/messages` : "/chats", "POST", { text, files, model, effort, ...(about ? { about } : {}), ...(!id && main ? { main: true, ...(main.bot ? { bot: main.bot.id } : {}) } : {}) });
      if (!id && main) { sentTo.current = result.id; main.onMade(result.id); } else if (!id) { if (location.pathname !== "/") return; sentTo.current = result.id; go(`/chat/${result.id}`); if (about && shown && innerWidth > 900) setTimeout(() => open(shown), 60); } else await load();
    });
    if (!worked) setPending(null);
    return worked;
  };
  const bot = chat?.bot ?? main?.bot ?? null, task = chat?.bot?.task, person = bot?.id;
  const composer = bot && !bot.on ? <div className="comp"><p className="small col">{bot.name} is turned off.</p></div> : <Composer key={main ? "main" : id ?? "new"} place={main ? `main ${main.bot?.id ?? "me"}` : `chat ${id ?? "new"}`} fresh={!id || Boolean(main)} me={me} bot={bot} chat={chat} busy={Boolean(live)} onSend={onSend} onStop={() => void attempt(() => api(`/chats/${id}/stop`, "POST", {}))} />;
  if (!id && !pending) return <>{top("")}<div className="q-start"><div className="q-hi"><Face face={bot?.face ?? me.face} mood={bot && !bot.on ? "off" : "idle"} /><h1>{bot ? bot.name : `Hi ${me.name.split(" ")[0]}, what do you need?`}</h1>{bot && <p className="small">{main?.bot?.job}</p>}</div>{composer}</div></>;
  const row = main ? undefined : rows.find((one) => one.id === id), title = row?.title ?? chat?.title ?? "", waits = chat?.items.filter((item) => item.type === "user" && item.waiting) ?? [], said = waits.length ? chat!.items.filter((item) => !waits.includes(item)) : chat?.items ?? [], last = chat?.last, idle = !live && !pending && (!bot || bot.on);
  const rename = (next: string | null) => { setNaming(false); if (next && chat) { setChat({ ...chat, title: next }); void attempt(() => api(`/chats/${id}`, "PATCH", { title: next })).then(changed); } };
  const name = !chat?.mine ? title : naming ? <Rename value={title} onDone={rename} /> : <button className="q-title" title="Click to rename" onClick={() => setNaming(true)}>{title}</button>;
  const resend = (text: string, files: string[]) => { if (idle && chat) void onSend(text, files, chat.model, chat.effort); };
  // The list of messages gets the same two functions every time, so it is not drawn again while an answer is being written.
  acts.current = resend; edits.current = (text, files) => window.dispatchEvent(new CustomEvent("koup-write", { detail: { text, files, person } }));
  const again = () => {
    if (last?.unsent) return void attempt(async () => { await api(`/chats/${id}/retry`, "POST", {}); await load(); });
    const asked = chat?.items.findLast((item) => item.type === "user") as Extract<Item, { type: "user" }> | undefined;
    // What another bot wrote is not sent again in the name of the person.
    if (asked) resend(asked.talk ? "Please try again." : asked.text, asked.files);
  };
  const forget = (message: string) => void attempt(() => api(`/chats/${id}/waiting/${message}`, "DELETE")).then(load);
  const keep = () => void pin(id!, !row?.pinned), down = () => list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }), face = bot?.face ?? me.face;
  return <>{top(name, chat && <><ChatArtifacts rows={chat.artifacts} />{row && <><PinButton name={title} on={row.pinned} onClick={keep} /><More name={title} pinned={row.pinned} onPin={keep} onRename={() => setNaming(true)} onDelete={live ? undefined : () => { go("/"); removeLater(id!, title, `/chats/${id}`); }} /></>}</>)}
  <div className="q-wrap"><div className="msgs" ref={list} onScroll={(event) => { const box = event.currentTarget, left = box.scrollHeight - box.scrollTop - box.clientHeight; stick.current = left < 80; setLow(left < 240); }}><div className={`col ${bot ? "" : "own"} ${task ? "" : "solo"}`}>
    {error && <p className="err">{error}</p>}
    {chat && <Items key={chat.id} items={said} artifacts={chat.artifacts} person={person} face={face} onEdit={!bot || bot.on ? onEdit : undefined} onAgain={idle ? onAgain : undefined} />}
    {task && bot && !chat!.items.length && !live && !pending && <p className="small">The results of this routine come here. Everyone who can use {bot.name} sees this chat and can write in it.</p>}
    {pending && !chat?.items.some((item) => item.type === "user" && item.text === pending.text && item.at > Date.now() - 5000) && <div className="u"><Files paths={pending.files} person={person} />{pending.text && <div className="say">{pending.text}</div>}</div>}
    {(live || pending) && <Answer face={face} mood={live?.text ? "talk" : live?.steps.length ? "work" : "think"} aria-live="polite" aria-busy="true"><Steps steps={live?.steps ?? []} live />{live?.text ? <LiveText text={live.text} person={person} /> : !live?.steps.length && <span className="small" style={{ display: "flex", gap: 7, alignItems: "center" }}><i className="spin" />{working(live, bot?.name)}</span>}{live && chat && <Made refs={chat.liveArtifacts} rows={chat.artifacts} />}</Answer>}
    {!live && !pending && last && last.status !== "completed" && last.status !== "running" && last.status !== "starting" && <><p className={last.status === "failed" ? "err" : "small"}>{last.unsent ? `Your message is saved, but the bot did not get it. ${last.error ?? ""}` : last.status === "failed" ? `The answer stopped because of a problem. ${last.error ?? ""}` : "The answer was stopped."}</p>
      {last.status === "failed" && idle && <button className="btn" onClick={again}><Icon name="again" />Try again</button>}</>}
    {waits.length > 0 && <Items items={waits} artifacts={[]} person={person} me={chat!.mine ? undefined : me.id} onForget={forget} />}
  </div></div>{!low && <button className="q-down" onClick={down}><Icon name="down" />Newest</button>}</div>{composer}</>;
}
