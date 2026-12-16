import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, type ApiError, type ArtifactRow, type ChatData, type ChatRow, type Item, type Live, type Me, type Step } from "./api.ts";
import { ChatArtifacts, isImage, isVideo, Made, Viewing } from "./artifacts.tsx";
import { Face, type Mood } from "./face.tsx";
import { attempt, go, Icon, openChat, useClose, draft } from "./ui.tsx";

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
function Files({ paths, person }: { paths: string[]; person?: string }) {
  const { open } = useContext(Viewing);
  if (!paths.length) return null;
  return <div className="atts">{paths.map((path) => { const name = niceName(path), url = fileUrl(path, person); return <span className="att" key={path}>
    <button aria-label={`Open ${name}`} onClick={() => { if (isImage(path) || isVideo(path)) open({ file: { url, name } }); else window.open(url, "_blank", "noreferrer"); }}><FileLook name={name} url={url} note="Download" /></button></span>; })}</div>;
}
/** Files the answer points to, so the person can open them. */
export const filesIn = (text: string) => [...new Set(text.match(/\/workspace\/[^\s`"'<>()[\]*|]+\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9/])/g) ?? [])];

export function Text({ text, person }: { text: string; person?: string }) {
  return <div className="md"><Markdown remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => <a href={href?.startsWith("/workspace/") ? fileUrl(decodeURI(href), person) : href} target="_blank" rel="noreferrer">{children}</a>,
    // Pictures from the web are shown as links, so a chat cannot quietly call other sites.
    img: ({ src, alt }) => <a href={typeof src === "string" && src.startsWith("/workspace/") ? fileUrl(src, person) : String(src ?? "")} target="_blank" rel="noreferrer">{alt || "Open image"}</a>,
    table: ({ children }) => <div className="tw"><table>{children}</table></div>,
  }}>{text}</Markdown></div>;
}

function Steps({ steps, live }: { steps: Step[]; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const now = live ? steps.findLast((step) => !step.done) ?? steps.at(-1)! : null;
  return <><button className="did" aria-expanded={open} onClick={() => setOpen(!open)}>{live ? <i className="spin" /> : <Icon name="check" />}{now ? now.label : `${steps.length} ${steps.length === 1 ? "step" : "steps"}`} <Icon name="down" /></button>
    {open && <div className="steps">{steps.map((step) => <div key={step.id} className={step.failed ? "bad" : ""}>{step.label}{step.failed ? " (did not work)" : ""}</div>)}</div>}</>;
}

const OUTCOME: Record<string, string> = { working: "Working on it…", done: "Done.", declined: "You said no. Nothing was changed.", blocked: "Blocked. The owner turned this off for you.", failed: "It did not work.", unsure: "The app did not answer. Check it before you try again.", sign_in: "Finish signing in from Settings, My apps." };
function Card({ item, readOnly }: { item: Extract<Item, { type: "note" }>; readOnly: boolean }) {
  const { data, kind } = item, [busy, setBusy] = useState(false), [key, setKey] = useState("");
  const answer = async (yes: boolean) => {
    setBusy(true);
    await attempt(async () => { const result = await api(`/notes/${item.id}`, "POST", { yes, ...(key.trim() ? { key } : {}) }); if (result?.status === "sign_in") location.assign(result.url); });
    setBusy(false);
    window.dispatchEvent(new Event("koup-reload-chat"));
  };
  const buttons = (yes: string, no: string) => readOnly ? <p className="small" style={{ marginTop: 9 }}>Waiting for an answer.</p>
    : <div className="b"><button className="btn p" disabled={busy} onClick={() => answer(true)}>{busy ? "Please wait…" : yes}</button><button className="btn" disabled={busy} onClick={() => answer(false)}>{no}</button></div>;
  if (kind === "new_bot") return <div className="card"><h2>Make the agent “{data.name}”?</h2><dl><dt>Job</dt><dd>{data.job}</dd>
    <dt>Tools</dt><dd>{data.apps.map((app: { name: string; level: string }) => `${app.name} (${app.level === "auto" ? "changes by itself" : app.level === "ask" ? "changes, asks first" : "only reads"})`).join("\n") || "None"}</dd>
    <dt>People</dt><dd>{["You", ...data.people.map((person: { name: string }) => person.name)].join(", ")}</dd>{data.first && <><dt>Starts with</dt><dd>{data.first}</dd></>}</dl>
    {data.status === "waiting" ? buttons("Create", "Cancel") : data.status === "done" ? <div className="b"><button className="btn" onClick={() => go(`/agents/${data.botId}`)}>Open {data.name}</button></div> : <p className="small" style={{ marginTop: 9 }}>{data.status === "declined" ? "Cancelled. No agent was made." : "Making the agent, up to a minute…"}</p>}</div>;
  if (kind === "add_app") return <div className="card"><h2>Add {data.name}?</h2><p className="small">{data.url}<br />{data.bot ? `${data.bot} will be able to use it. Only the owner can add it.` : "Only you will be able to use it."}</p>
    {data.status !== "waiting" ? <p className="small" style={{ marginTop: 9 }}>{data.status === "done" ? `${data.name} is added. ${data.bot ?? "You"} can use it now.` : data.status === "declined" ? "Cancelled. Nothing was added." : OUTCOME[data.status]}</p>
      : <>{!readOnly && <input className="inp" type="password" autoComplete="off" aria-label="Key" placeholder="Key, only if the app gave you one" value={key} onChange={(event) => setKey(event.target.value)} />}{buttons("Add", "Cancel")}</>}</div>;
  return <div className="card"><h2>{data.tool.replaceAll("_", " ").replace(/^./, (letter: string) => letter.toUpperCase())} in {data.app}?</h2>
    <dl>{Object.entries(data.args).map(([name, value]) => <div key={name} style={{ display: "contents" }}><dt>{name.replaceAll("_", " ")}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value, null, 1)}</dd></div>)}</dl>
    {data.status === "waiting" ? buttons("Yes, do it", "No") : <p className="small" style={{ marginTop: 9 }}>{OUTCOME[data.status]}</p>}</div>;
}

/** An answer. In a chat with an agent its face is beside it. */
const Answer = ({ face, mood = "idle", children, ...rest }: { face?: string; mood?: Mood; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) => face
  ? <div className="a faced" {...rest}><Face face={face} mood={mood} /><div>{children}</div></div> : <div className="a" {...rest}>{children}</div>;

/** What a schedule posted. */
const Result = ({ face, children }: { face?: string; children: React.ReactNode }) => face ? <Answer face={face}>{children}</Answer> : <div className="note">{children}</div>;

export function Items({ items, artifacts, readOnly = false, person, face }: { items: Item[]; artifacts: ArtifactRow[]; readOnly?: boolean; person?: string; face?: string }) {
  return <>{items.map((item) => item.type === "user"
    ? <div className="u" key={item.id}>{item.from && <span className="small">{item.from}</span>}<Files paths={item.files} person={person} /><div className="say">{item.text}</div></div>
    : item.type === "assistant"
      ? <Answer face={face} key={item.id}><Steps steps={item.steps} /><Text text={item.text} person={person} /><Made refs={item.artifacts} rows={artifacts} /><Files paths={filesIn(item.text)} person={person} /></Answer>
      : item.kind === "schedule"
        ? <Result face={face} key={item.id}><div className="small"><Icon name="clock" />{item.data.name} · {new Date(item.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</div>
          {item.data.failed ? <p className="err">This schedule did not finish. {item.data.text}</p> : <><Text text={item.data.text} person={person} /><Made refs={item.data.artifacts} rows={artifacts} /><Files paths={filesIn(item.data.text)} person={person} /></>}</Result>
        : <Card key={item.id} item={item} readOnly={readOnly} />)}</>;
}

type Draft = { key: string; name: string; url: string; size: string; path: string | null };
const sizeOf = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const ADD = [["image", "Photos", "JPG, PNG, WebP", "image/*"], ["video", "Videos", "MP4, MOV", "video/*"], ["file", "Files", "CSV, PDF, Word, Excel", ""]] as const;

type Skill = { name: string; description: string };
/** Skills whose name starts with the typed word come first, then other matches. */
export function findSkills(skills: Skill[], typed: string) {
  const word = typed.toLowerCase(), rank = ({ name, description }: Skill) => name.toLowerCase().startsWith(word) ? 0 : name.toLowerCase().includes(word) ? 1 : (description ?? "").toLowerCase().includes(word) ? 2 : 3;
  return skills.filter((skill) => rank(skill) < 3).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function Composer({ me, chat, busy, onSend, onStop, bot }: { me: Me; bot?: { id: string; name: string } | null; chat: { model: string; effort: string } | null; busy: boolean; onSend: (text: string, files: string[], model: string, effort: string) => Promise<boolean>; onStop: () => void }) {
  const [text, setText] = useState(draft.text), [files, setFiles] = useState<Draft[]>([]), [menu, setMenu] = useState<"" | "add" | "model" | "skills">(""), [sending, setSending] = useState(false), [dragging, setDragging] = useState(false);
  const [model, setModel] = useState(chat?.model ?? me.defaultModel), [effort, setEffort] = useState(chat?.effort ?? "medium");
  const picker = useRef<HTMLInputElement>(null), bar = useRef<HTMLDivElement>(null), { open } = useContext(Viewing), loading = files.some((file) => !file.path);
  useEffect(() => { if (chat) { setModel(chat.model); setEffort(chat.effort); } }, [chat?.model, chat?.effort]);
  // "/" at the start of a message opens the skills. The + button opens them too, also when something is already written.
  const [skills, setSkills] = useState<Skill[] | null>(null), [spot, setSpot] = useState(0), [hidden, setHidden] = useState(false), [more, setMore] = useState(false), area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { draft.text = ""; }, []);
  const typed = text.match(/^\/(\S*)$/)?.[1], choosing = menu === "skills" || (typed !== undefined && !hidden), found = choosing ? findSkills(skills ?? [], typed ?? "") : [];
  useEffect(() => { if (choosing) api<Skill[]>(`/commands${bot ? `?bot=${bot.id}` : ""}`).then(setSkills, () => setSkills((all) => all ?? [])); }, [choosing, bot?.id]);
  useEffect(() => setSpot(0), [typed, choosing]);
  // The chosen model is in view when the menu opens.
  const shown = useCallback((row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" }), []);
  const choose = (skill: Skill) => { setText(`/${skill.name} ${typed === undefined ? text : ""}`); setMenu(""); area.current?.focus(); };
  useClose(Boolean(menu) || choosing, bar, () => { setMenu(""); setHidden(true); });
  const upload = async (list: File[]) => {
    const added = list.map((file) => ({ file, draft: { key: crypto.randomUUID?.() ?? String(Math.random()), name: file.name || "file", url: URL.createObjectURL(file), size: sizeOf(file.size), path: null } as Draft }));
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
    if (busy || sending || loading || (!text.trim() && !files.length)) return;
    setSending(true);
    if (await onSend(text, files.map((file) => file.path!), model, effort)) { setText(""); setFiles([]); }
    setSending(false);
  };
  const current = me.models.find((item) => item.id === model), big = (word: string) => word[0]!.toUpperCase() + word.slice(1);
  // Both menus open upwards, so they may only be as tall as the free space above.
  const place = bar.current?.parentElement?.getBoundingClientRect();
  const modelRow = (item: Me["models"][number]) => <button key={item.id} className="row" aria-pressed={model === item.id} ref={model === item.id ? shown : undefined} onClick={() => setModel(item.id)}><span>{item.label}{item.long ? " (long)" : ""}</span>{model === item.id && <Icon name="check" />}</button>;
  return <div className="comp"><div className="col"><div className="box">
    {files.length > 0 && <div className="atts">{files.map((file) => <span className={`att ${file.path ? "" : "wait"}`} key={file.key}>
      <button aria-label={`Open ${file.name}`} onClick={() => { if (isImage(file.name) || isVideo(file.name)) open({ file: { url: file.url, name: file.name } }); }}><FileLook name={file.name} url={file.url} note={file.path ? file.size : "Adding…"} />{!file.path && <i className="spin" style={{ position: "absolute", inset: 0, margin: "auto", width: 20, height: 20 }} />}</button>
      <button className="del" aria-label={`Remove ${file.name}`} onClick={() => setFiles((all) => all.filter((item) => item.key !== file.key))}><Icon name="x" /></button></span>)}</div>}
    <textarea ref={area} autoFocus aria-label="Message" placeholder={bot ? `Message ${bot.name}` : "Ask anything, or type / for skills"} value={text} onChange={(event) => { setText(event.target.value); setHidden(false); }} onPaste={(event) => { if (event.clipboardData.files.length) { event.preventDefault(); void upload([...event.clipboardData.files]); } }}
      onKeyDown={(event) => {
        if (choosing && found.length && !event.nativeEvent.isComposing) {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step) { event.preventDefault(); return setSpot((spot + step + found.length) % found.length); }
          if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") { event.preventDefault(); return choose(found[spot] ?? found[0]!); }
        }
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
    <div className="bar" ref={bar}><input ref={picker} className="hide" type="file" multiple onChange={(event) => { void upload([...event.target.files ?? []]); event.target.value = ""; }} />
      <button className="ic" aria-label="Add photos, videos or files" title="Add photos, videos or files" aria-haspopup="true" aria-expanded={menu === "add"} onClick={() => setMenu(menu === "add" ? "" : "add")}><Icon name="plus" /></button>
      {menu === "add" && <div className="menu" style={{ left: 0, bottom: "calc(100% + 8px)", width: 230 }}>{ADD.map(([icon, name, hint, accept]) => <button key={name} className="row" onClick={() => { setMenu(""); picker.current!.accept = accept; picker.current!.click(); }}><Icon name={icon} /><span>{name}<small>{hint}</small></span></button>)}<button className="row" onClick={() => setMenu("skills")}><Icon name="spark" /><span>Skills<small>Or type / in an empty message</small></span></button></div>}
      {choosing && <div className="menu cmds" style={{ maxHeight: Math.min(340, (place?.top ?? 340) - 16) }} role="listbox" aria-label="Skills">{found.map((skill, i) => <button key={skill.name} className={`row ${i === spot ? "on" : ""}`} role="option" aria-selected={i === spot} ref={i === spot ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined} onClick={() => choose(skill)}><span>/{skill.name}<small>{skill.description}</small></span></button>)}
        {!found.length && <p className="small">{skills ? "No skills to use here." : "Loading skills…"}</p>}</div>}
      <button className="model" aria-haspopup="true" aria-expanded={menu === "model"} onClick={() => { setMenu(menu === "model" ? "" : "model"); setMore(Boolean(current?.long)); }}><span>{current?.label ?? model}{current?.long ? " (long)" : ""} · {big(effort)}<i className="w"> thinking</i></span> <Icon name="down" /></button>
      {menu === "model" && <div className="menu models" style={{ maxHeight: Math.min(560, (place?.bottom ?? 560) - 60) }}><div className="list"><div className="small" style={{ padding: "4px 9px" }}>Model</div>{me.models.filter((item) => !item.long).map(modelRow)}
        {me.models.some((item) => item.long) && <button className="row" aria-expanded={more} onClick={() => setMore(!more)}><span style={{ color: "var(--mut)" }}>Versions for very long chats</span><Icon name="down" /></button>}{more && me.models.filter((item) => item.long).map(modelRow)}</div><hr />
        <div className="small" style={{ padding: "2px 9px 6px" }}>Thinking</div><div className="seg">{["low", "medium", "high"].map((item) => <button key={item} className={effort === item ? "on" : ""} aria-pressed={effort === item} onClick={() => setEffort(item)}>{big(item)}</button>)}</div>
        <div className="small" style={{ padding: "7px 9px 3px" }}>Low is quicker. High is slower, but better for hard questions.</div></div>}
      {busy ? <button className="send" aria-label="Stop" onClick={onStop}><Icon name="stop" /></button> : <button className="send" aria-label="Send" disabled={sending || loading || (!text.trim() && !files.length)} onClick={submit}><Icon name="up" /></button>}</div>
  </div></div>{dragging && <div className="drop" style={{ display: "grid" }}>Drop photos, videos or files here</div>}</div>;
}

/** The message box for a new chat with an agent. It starts a new private chat with it. */
export function NewChat({ me, bot }: { me: Me; bot: { id: string; name: string } }) {
  const at = location.pathname;
  return <Composer me={me} bot={bot} chat={null} busy={false} onStop={() => {}} onSend={(text, files, model, effort) => attempt(async () => {
    const { id } = await api<{ id: string }>("/chats", "POST", { text, files, model, effort, bot: bot.id });
    if (location.pathname === at) go(`/agents/${bot.id}/c/${id}`);
  })} />;
}

export function Chat({ me, id, rows, top, inside }: { me: Me; id: string | null; rows: ChatRow[]; inside?: boolean; top: (title: string, extra?: React.ReactNode) => React.ReactNode }) {
  const [chat, setChat] = useState<ChatData | null>(null), [live, setLive] = useState<Live | null>(null), [pending, setPending] = useState<{ text: string; files: string[] } | null>(null), [error, setError] = useState("");
  const list = useRef<HTMLDivElement>(null), stick = useRef(true), sentTo = useRef<string | null>(null), turn = useRef(0);
  const load = useCallback(async () => {
    if (!id) return;
    // Only the newest load counts, and only while its chat is still open.
    const mine = ++turn.current;
    try { const data = await api<ChatData>(`/chats/${id}`); if (mine !== turn.current || data.id !== openChat()) return;
      // A chat with an agent belongs on that agent's page.
      if (data.bot && !inside) { history.replaceState(null, "", `/agents/${data.bot.id}/c/${data.id}`); return void window.dispatchEvent(new PopStateEvent("popstate")); }
      setChat(data); setLive(data.live); setPending(null); setError(""); if (data.bot) window.dispatchEvent(new Event("koup-bot-seen")); }
    catch (problem) {
      setError((problem as Error).message);
      // Hermes or Koup is restarting, so look again soon.
      if ([0, 502, 503].includes((problem as ApiError).status) && id === openChat()) setTimeout(() => void load(), 3000);
    }
  }, [id]);
  useEffect(() => { setChat(null); setLive(null); setError(""); stick.current = true; void load(); if (id !== sentTo.current) setPending(null); }, [id]);
  useEffect(() => {
    const onEvent = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data.type === "hello") return void load();
      if (data.chatId !== id) return;
      if (data.type === "live") setLive({ text: data.text, steps: data.steps });
      if (data.type === "done" || data.type === "chat" || data.type === "artifact") void load();
    };
    addEventListener("koup-event", onEvent); addEventListener("koup-reload-chat", load);
    return () => { removeEventListener("koup-event", onEvent); removeEventListener("koup-reload-chat", load); };
  }, [id, load]);
  useEffect(() => {
    const inner = list.current?.firstElementChild;
    if (!inner) return;
    const watch = new ResizeObserver(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; });
    watch.observe(inner); return () => watch.disconnect();
  }, [id, Boolean(pending)]);
  useLayoutEffect(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [chat, live, pending]);

  const onSend = async (text: string, files: string[], model: string, effort: string) => {
    setPending({ text, files }); stick.current = true;
    const worked = await attempt(async () => {
      const result = await api<{ id: string }>(id ? `/chats/${id}/messages` : "/chats", "POST", { text, files, model, effort });
      if (!id) { if (location.pathname !== "/") return; sentTo.current = result.id; go(`/chat/${result.id}`); } else await load();
    });
    if (!worked) setPending(null);
    return worked;
  };
  const bot = chat?.bot ?? null, person = bot?.id;
  const composer = bot && !bot.on ? <div className="comp"><p className="small col">{bot.name} is turned off.</p></div> : <Composer key={id ?? "new"} me={me} bot={bot} chat={chat} busy={Boolean(live)} onSend={onSend} onStop={() => void attempt(() => api(`/chats/${id}/stop`, "POST", {}))} />;
  if (!id && !pending) return <>{top("")}<div className="hello"><h1>Hi {me.name.split(" ")[0]}, what do you need?</h1>{composer}</div></>;
  const title = rows.find((row) => row.id === id)?.title ?? chat?.title ?? "";
  const last = chat?.last;
  return <>{top(title, chat && <><ChatArtifacts rows={chat.artifacts} /></>)}<div className="msgs" ref={list} onScroll={(event) => { const box = event.currentTarget; stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; }}><div className="col">
    {error && <p className="err">{error}</p>}
    {chat && <Items items={chat.items} artifacts={chat.artifacts} person={person} face={bot?.face} />}
    {bot?.task && !chat!.items.length && !live && !pending && <p className="small">The results of this task come here. Everyone who can use {bot.name} sees this chat and can write in it.</p>}
    {pending && !chat?.items.some((item) => item.type === "user" && item.text === pending.text && item.at > Date.now() - 5000) && <div className="u"><Files paths={pending.files} person={person} />{pending.text && <div className="say">{pending.text}</div>}</div>}
    {(live || pending) && <Answer face={bot?.face} mood={live?.text ? "talk" : live?.steps.length ? "work" : "think"} aria-live="polite" aria-busy="true"><Steps steps={live?.steps ?? []} live />{live?.text ? <Text text={live.text} person={person} /> : !live?.steps.length && <span className="small" style={{ display: "flex", gap: 7, alignItems: "center" }}><i className="spin" />Thinking…</span>}{live && chat && <Made refs={chat.liveArtifacts} rows={chat.artifacts} />}</Answer>}
    {!live && !pending && last && last.status !== "completed" && last.status !== "running" && <p className={last.status === "failed" ? "err" : "small"}>{last.status === "failed" ? `The answer stopped because of a problem. ${last.error ?? ""}` : "The answer was stopped."}</p>}
  </div></div>{composer}</>;
}

