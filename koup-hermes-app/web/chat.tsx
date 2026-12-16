import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, type ApiError, type ChatData, type ChatRow, type Item, type Live, type Me, type Step } from "./api.ts";
import { attempt, go, Icon } from "./ui.tsx";

const fileUrl = (path: string, person?: string) => `/api/files?path=${encodeURIComponent(path)}${person ? `&person=${person}` : ""}`;
const isImage = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);
const fileName = (path: string) => path.split("/").at(-1)!;

function Files({ paths, person }: { paths: string[]; person?: string }) {
  if (!paths.length) return null;
  return <div className="chips">{paths.map((path) => <a key={path} className={isImage(path) ? "pic" : ""} href={fileUrl(path, person)} target="_blank" rel="noreferrer">
    {isImage(path) ? <img src={fileUrl(path, person)} alt={fileName(path)} /> : <><Icon name="file" />{fileName(path)}</>}</a>)}</div>;
}
/** Files the answer points to, so the person can open them. */
export const filesIn = (text: string) => [...new Set(text.match(/\/workspace\/[^\s`"'<>()[\]*|]+\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9/])/g) ?? [])];

function Text({ text, person }: { text: string; person?: string }) {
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
  if (kind === "add_app") return <div className="card"><h2>Add {data.name}?</h2><p className="small">{data.url}<br />Only you will be able to use it.</p>
    {data.status !== "waiting" ? <p className="small" style={{ marginTop: 9 }}>{data.status === "done" ? `${data.name} is added. You can use it now.` : data.status === "declined" ? "Cancelled. Nothing was added." : OUTCOME[data.status]}</p>
      : <>{!readOnly && <input className="inp" type="password" autoComplete="off" aria-label="Key" placeholder="Key, only if the app gave you one" value={key} onChange={(event) => setKey(event.target.value)} />}{buttons("Add", "Cancel")}</>}</div>;
  return <div className="card"><h2>{data.tool.replaceAll("_", " ").replace(/^./, (letter: string) => letter.toUpperCase())} in {data.app}?</h2>
    <dl>{Object.entries(data.args).map(([name, value]) => <div key={name} style={{ display: "contents" }}><dt>{name.replaceAll("_", " ")}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value, null, 1)}</dd></div>)}</dl>
    {data.status === "waiting" ? buttons("Yes, do it", "No") : <p className="small" style={{ marginTop: 9 }}>{OUTCOME[data.status]}</p>}</div>;
}

export function Items({ items, readOnly = false, person }: { items: Item[]; readOnly?: boolean; person?: string }) {
  return <>{items.map((item) => item.type === "user"
    ? <div className="u" key={item.id}><div>{item.text}<Files paths={item.files} person={person} /></div></div>
    : item.type === "assistant"
      ? <div className="a" key={item.id}><Steps steps={item.steps} /><Text text={item.text} person={person} /><Files paths={filesIn(item.text)} person={person} /></div>
      : item.kind === "schedule"
        ? <div className="note" key={item.id}><div className="small"><Icon name="clock" />{item.data.name} · {new Date(item.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</div>
          {item.data.failed ? <p className="err">This schedule did not finish. {item.data.text}</p> : <><Text text={item.data.text} person={person} /><Files paths={filesIn(item.data.text)} person={person} /></>}</div>
        : <Card key={item.id} item={item} readOnly={readOnly} />)}</>;
}

function Composer({ me, chat, busy, onSend, onStop }: { me: Me; chat: { model: string; effort: string } | null; busy: boolean; onSend: (text: string, files: string[], model: string, effort: string) => Promise<boolean>; onStop: () => void }) {
  const [text, setText] = useState(""), [files, setFiles] = useState<string[]>([]), [loading, setLoading] = useState(0), [menu, setMenu] = useState(false), [sending, setSending] = useState(false);
  const [model, setModel] = useState(chat?.model ?? me.models[0].id), [effort, setEffort] = useState(chat?.effort ?? "medium");
  const picker = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (chat) { setModel(chat.model); setEffort(chat.effort); } }, [chat?.model, chat?.effort]);
  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setMenu(false); };
    addEventListener("mousedown", close); addEventListener("keydown", close);
    return () => { removeEventListener("mousedown", close); removeEventListener("keydown", close); };
  }, [menu]);
  const upload = async (list: Iterable<File>) => {
    for (const file of list) {
      setLoading((count) => count + 1);
      await attempt(async () => { const form = new FormData(); form.set("file", file); const { path } = await api<{ path: string }>("/files", "POST", form); setFiles((all) => [...all, path]); });
      setLoading((count) => count - 1);
    }
  };
  const submit = async () => {
    if (busy || sending || loading || (!text.trim() && !files.length)) return;
    setSending(true);
    if (await onSend(text, files, model, effort)) { setText(""); setFiles([]); }
    setSending(false);
  };
  const label = me.models.find((item) => item.id === model)?.label ?? model;
  return <div className="comp" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void upload(event.dataTransfer.files); }}><div className="col"><div className="box">
    {(files.length > 0 || loading > 0) && <div className="files">{files.map((path) => <span className="file" key={path}>{fileName(path)} <button aria-label={`Remove ${fileName(path)}`} onClick={() => setFiles(files.filter((item) => item !== path))}>×</button></span>)}{loading > 0 && <span className="file"><i className="spin" />Adding file…</span>}</div>}
    <textarea autoFocus aria-label="Message" placeholder="Ask anything" value={text} onChange={(event) => setText(event.target.value)} onPaste={(event) => { if (event.clipboardData.files.length) { event.preventDefault(); void upload(event.clipboardData.files); } }}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
    <div className="bar"><input ref={picker} className="hide" type="file" multiple onChange={(event) => { void upload([...event.target.files ?? []]); event.target.value = ""; }} />
      <button className="ic" aria-label="Attach a file" title="Attach a file" onClick={() => picker.current?.click()}><Icon name="clip" /></button>
      <div ref={box} style={{ marginLeft: "auto" }}><button className="model" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}>{label} · {effort[0].toUpperCase() + effort.slice(1)} <Icon name="down" /></button>
        {menu && <div className="menu" style={{ right: 40, bottom: 46, width: 230 }}>{me.models.map((item) => <button key={item.id} className="row" onClick={() => setModel(item.id)}><div style={{ flex: 1 }}>{item.label}<small>{item.hint}</small></div>{model === item.id && <Icon name="check" />}</button>)}<hr />
          <div className="small" style={{ padding: "2px 9px" }}>Thinking</div><div className="seg">{["low", "medium", "high"].map((item) => <button key={item} className={effort === item ? "on" : ""} aria-pressed={effort === item} onClick={() => setEffort(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</div></div>}</div>
      {busy ? <button className="send" aria-label="Stop" onClick={onStop}><Icon name="stop" /></button> : <button className="send" aria-label="Send" disabled={sending || loading > 0 || (!text.trim() && !files.length)} onClick={submit}><Icon name="up" /></button>}</div>
  </div></div></div>;
}

export function Chat({ me, id, rows, top }: { me: Me; id: string | null; rows: ChatRow[]; top: (title: string) => React.ReactNode }) {
  const [chat, setChat] = useState<ChatData | null>(null), [live, setLive] = useState<Live | null>(null), [pending, setPending] = useState<{ text: string; files: string[] } | null>(null), [error, setError] = useState("");
  const list = useRef<HTMLDivElement>(null), stick = useRef(true);
  const load = useCallback(async () => {
    if (!id) return;
    try { const data = await api<ChatData>(`/chats/${id}`); if (data.id !== location.pathname.split("/")[2]) return; setChat(data); setLive(data.live); setPending(null); setError(""); }
    catch (problem) {
      setError((problem as Error).message);
      // Hermes or Koup is restarting, so look again soon.
      if ([0, 502, 503].includes((problem as ApiError).status) && id === location.pathname.split("/")[2]) setTimeout(() => void load(), 3000);
    }
  }, [id]);
  useEffect(() => { setChat(null); setLive(null); setError(""); stick.current = true; void load(); if (!id) setPending(null); }, [id]);
  useEffect(() => {
    const onEvent = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data.type === "hello") return void load();
      if (data.chatId !== id) return;
      if (data.type === "live") setLive({ text: data.text, steps: data.steps });
      if (data.type === "done" || data.type === "chat") void load();
    };
    addEventListener("koup-event", onEvent); addEventListener("koup-reload-chat", load);
    return () => { removeEventListener("koup-event", onEvent); removeEventListener("koup-reload-chat", load); };
  }, [id, load]);
  useLayoutEffect(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [chat, live, pending]);

  const onSend = async (text: string, files: string[], model: string, effort: string) => {
    setPending({ text, files }); stick.current = true;
    const worked = await attempt(async () => {
      const result = await api<{ id: string }>(id ? `/chats/${id}/messages` : "/chats", "POST", { text, files, model, effort });
      if (!id) go(`/chat/${result.id}`); else await load();
    });
    if (!worked) setPending(null);
    return worked;
  };
  const composer = <Composer key={id ?? "new"} me={me} chat={chat} busy={Boolean(live)} onSend={onSend} onStop={() => void attempt(() => api(`/chats/${id}/stop`, "POST", {}))} />;
  if (!id && !pending) return <>{top("")}<div className="hello"><h1>Hi {me.name.split(" ")[0]}, what do you need?</h1>{composer}</div></>;
  const title = rows.find((row) => row.id === id)?.title ?? chat?.title ?? "";
  const last = chat?.last;
  return <>{top(title)}<div className="msgs" ref={list} onScroll={(event) => { const box = event.currentTarget; stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; }}><div className="col">
    {error && <p className="err">{error}</p>}
    {chat && <Items items={chat.items} />}
    {pending && !chat?.items.some((item) => item.type === "user" && item.text === pending.text && item.at > Date.now() - 5000) && <div className="u"><div>{pending.text}<Files paths={pending.files} /></div></div>}
    {(live || pending) && <div className="a" aria-live="polite" aria-busy="true"><Steps steps={live?.steps ?? []} live />{live?.text ? <Text text={live.text} /> : !live?.steps.length && <span className="small" style={{ display: "flex", gap: 7, alignItems: "center" }}><i className="spin" />Thinking…</span>}</div>}
    {!live && !pending && last && last.status !== "completed" && last.status !== "running" && <p className={last.status === "failed" ? "err" : "small"}>{last.status === "failed" ? `The answer stopped because of a problem. ${last.error ?? ""}` : "The answer was stopped."}</p>}
  </div></div>{composer}</>;
}

