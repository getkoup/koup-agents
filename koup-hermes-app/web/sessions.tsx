import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, type CodeItem, type CodeKind, type CodeRow, type CodeSession, type Computer, type Sessions } from "./api.ts";
import { dayName, Text } from "./chat.tsx";
import { Pop } from "./parts.tsx";
import { Card, Line, Oops } from "./settings.tsx";
import { when } from "./side.tsx";
import { ask, attempt, copyText, Empty, go, Head, Icon, keepSame, Switch, toast, useLoad } from "./ui.tsx";

/** Claude Code and Codex on the person's own computer: connecting it, and looking at its sessions. */
export const PROGRAMS: Record<CodeKind, string> = { claude: "Claude Code", codex: "Codex" };
const STATES = { work: "Working", open: "Waiting for you", past: "" } as const;
const Mark = ({ kind, big }: { kind: CodeKind; big?: boolean }) => <span className={`cx ${kind} ${big ? "big" : ""}`} title={PROGRAMS[kind]}>{kind === "claude" ? "C" : "X"}</span>;

/** Loads again when something changed on the computer, or after the connection was lost. */
function useHeard(types: string[], again: () => void) {
  const now = useRef(again); now.current = again;
  useEffect(() => { const hear = (event: Event) => { if (types.includes((event as CustomEvent).detail.type)) now.current(); }; addEventListener("koup-event", hear); return () => removeEventListener("koup-event", hear); }, [types.join()]);
}
const Row = ({ one, on, open }: { one: CodeRow; on?: boolean; open: () => void }) => <button className={`row cx-row ${on ? "on" : ""}`} aria-current={on ? "page" : undefined} onClick={open}><Mark kind={one.kind} /><span className="g"><b className="one">{one.title}</b><small className="one">{STATES[one.state] || one.folder}</small></span>{one.state === "past" ? <em>{when(one.at)}</em> : <i className={`cx-dot ${one.state}`} aria-label={STATES[one.state]} />}</button>;

/** In the left side: what runs now, and the last few. It is only there for someone who connected a computer. */
export function SideSessions({ path, find, to }: { path: string; find: string; to: (path: string) => void }) {
  const { data, reload } = useLoad(() => api<Sessions>(`/sessions?many=5&find=${encodeURIComponent(find)}`), [find], find ? "" : "side sessions");
  useHeard(["sessions", "hello"], () => void reload());
  if (!data || (!data.connected && !data.past.length)) return null;
  const row = (one: CodeRow) => <Row key={one.id} one={one} on={path === `/sessions/${one.id}`} open={() => to(`/sessions/${one.id}`)} />;
  return <>{data.running.length > 0 && <><h3>On my computer</h3>{data.running.map(row)}</>}{(data.past.length > 0 || !find) && <h3>Past sessions</h3>}{data.past.map(row)}{!find && !data.past.length && <p className="small b-none">None yet.</p>}{data.more && !find && <button className={`row cx-all ${path === "/sessions" ? "on" : ""}`} onClick={() => to("/sessions")}><span>All sessions</span></button>}</>;
}

/** Every session, with a search. */
export function SessionsPage() {
  const [find, setFind] = useState(""), [many, setMany] = useState(60), { data, error, reload } = useLoad(() => api<Sessions>(`/sessions?many=${many}&find=${encodeURIComponent(find)}`), [find, many], find || many > 60 ? "" : "sessions");
  useHeard(["sessions", "hello"], () => void reload());
  const row = (one: CodeRow) => <Row key={one.id} one={one} open={() => go(`/sessions/${one.id}`)} />;
  return <div className="page"><div className="col"><Head title="Sessions" action={<label className="find cx-find"><Icon name="search" /><input aria-label="Search sessions" placeholder="Search sessions" value={find} onChange={(event) => setFind(event.target.value)} /></label>}>Claude Code and Codex on your computer. Only you see them.</Head><Oops error={error} />
    {data && <div className="cx-list">{data.running.length > 0 && <><h3>On my computer</h3>{data.running.map(row)}</>}{data.past.length > 0 && <><h3>Past sessions</h3>{data.past.map(row)}</>}{data.more && <button className="btn" onClick={() => setMany(many + 200)}>Show more</button>}
      {!data.running.length && !data.past.length && (find ? <Empty>Nothing found.</Empty> : <div className="panel cx-none"><p className="small">{data.connected ? "No sessions yet." : "Your computer is not connected yet."}</p>{!data.connected && <button className="btn p" onClick={() => go("/agents/me/settings/apps")}>Connect it</button>}</div>)}</div>}</div></div>;
}

type Did = { item: CodeItem; out?: CodeItem };
type Block = { key: number; item: CodeItem; steps?: undefined } | { key: number; steps: Did[] };
/** What it did stands together, with the results beside each step. */
export function blocksOf(items: CodeItem[]) {
  const blocks: Block[] = [], open = new Map<string, Did>();
  for (const item of items) {
    if (item.k === "out") { const did = item.id && open.get(item.id); if (did) did.out = item; continue; }
    if (item.k !== "did") { blocks.push({ key: item.n, item }); continue; }
    const did: Did = { item }, last = blocks.at(-1); if (item.id) open.set(item.id, did);
    if (last?.steps) last.steps.push(did); else blocks.push({ key: item.n, steps: [did] });
  }
  return blocks;
}
function Step({ did: { item, out }, busy }: { did: Did; busy: boolean }) {
  const [open, setOpen] = useState(false), more = Boolean(item.more || out?.text);
  return <div className={`cx-step ${out?.bad ? "bad" : ""}`}><button disabled={!more} aria-expanded={more ? open : undefined} onClick={() => setOpen(!open)}>{busy && <i className="spin" />}<span className="one">{item.text}{out?.bad ? " (did not work)" : ""}</span>{more && <Icon name="down" />}</button>{open && <>{item.more && <pre>{item.more}</pre>}{out?.text && <pre className="cx-out">{out.text}</pre>}</>}</div>;
}
const FEW = 4;
/** Many steps are folded. While it works the last ones are always there. */
function Did({ steps, live }: { steps: Did[]; live: boolean }) {
  const [all, setAll] = useState(false), hidden = all || steps.length <= FEW ? 0 : live ? steps.length - 3 : steps.length;
  return <div className="cx-did">{steps.length > FEW && <button className="did" aria-expanded={all} onClick={() => setAll(!all)}><Icon name="check" />{live && !all ? `${hidden} steps before` : `${steps.length} steps`} <Icon name="down" /></button>}{steps.slice(hidden).map((did, i, some) => <Step key={did.item.n} did={did} busy={live && i === some.length - 1 && !did.out} />)}</div>;
}
const LONG = 1200;
function Said({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <div className="u"><div className="say">{open || text.length <= LONG ? text : `${text.slice(0, LONG)}…`}{text.length > LONG && <button className="lk" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show everything"}</button>}</div></div>;
}
const Blocks = memo(function Blocks({ items, live }: { items: CodeItem[]; live: boolean }) {
  let shown = ""; const blocks = blocksOf(items);
  return <>{blocks.map((block, i) => {
    const at = block.steps ? block.steps[0]!.item.at : block.item.at, name = dayName(at), line = name !== shown && <div className="q-day" key={`day ${block.key}`}><span>{name}</span></div>; shown = name;
    if (block.steps) return [line, <Did key={block.key} steps={block.steps} live={live && i === blocks.length - 1} />];
    if (block.item.k === "you") return [line, <Said key={block.key} text={block.item.text} />];
    return [line, block.item.k === "note" ? <p className="small g-info" key={block.key}>{block.item.text}</p> : <div className="a" key={block.key}><Text text={block.item.text} /></div>];
  })}</>;
});

/** One session, live. Older lines come when someone asks for them. */
export function SessionView({ id, menu }: { id: string; menu: ReactNode }) {
  const [data, setData] = useState<CodeSession | null>(null), [error, setError] = useState(""), [earlier, setEarlier] = useState(false), box = useRef<HTMLDivElement>(null), low = useRef(true), from = useRef<number | null>(null);
  const now = useRef<CodeSession | null>(null), busy = useRef<"no" | "yes" | "again">("no"), here = useRef(true);
  const take = (next: CodeSession) => { now.current = next; setData((old) => keepSame(old, next)); setError(""); };
  const load = useCallback(async () => {
    if (busy.current !== "no") { busy.current = "again"; return; }
    busy.current = "yes";
    try {
      const old = now.current, last = old?.items.at(-1)?.n ?? 0;
      let got = await api<CodeSession>(`/sessions/${id}${last ? `?after=${last}` : ""}`);
      // Less than before means it was deleted or started over, so it is read from the start.
      if (old && last && got.total < last) got = await api<CodeSession>(`/sessions/${id}`); else if (old && last) got = { ...got, items: got.items.length ? [...old.items, ...got.items] : old.items };
      if (here.current) take(got);
    } catch (problem) { if (here.current) setError((problem as Error).message); }
    const more = (busy.current as string) === "again"; busy.current = "no"; if (more && here.current) void load();
  }, [id]);
  useEffect(() => {
    here.current = true; void load();
    // Looking also tells the computer that someone still looks.
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 20_000);
    const hear = (event: Event) => { const news = (event as CustomEvent).detail; if (news.type === "session" && news.id === id) { if (news.reset) now.current = null; void load(); } else if (["sessions", "hello"].includes(news.type)) void load(); };
    addEventListener("koup-event", hear); return () => { here.current = false; clearInterval(timer); removeEventListener("koup-event", hear); };
  }, [id, load]);
  useLayoutEffect(() => {
    const list = box.current; if (!list) return;
    if (from.current !== null) { list.scrollTop = list.scrollHeight - from.current; from.current = null; } else if (low.current) list.scrollTop = list.scrollHeight;
  }, [data]);
  const before = async () => { setEarlier(true); await attempt(async () => { const got = await api<CodeSession>(`/sessions/${id}?before=${now.current!.items[0]!.n}`); from.current = box.current!.scrollHeight - box.current!.scrollTop; take({ ...now.current!, items: [...got.items, ...now.current!.items] }); }); setEarlier(false); };
  const remove = async () => { if (await ask("Delete this session from Koup? It stays on your computer, but it does not come back here.") && await attempt(() => api(`/sessions/${id}`, "DELETE"))) { toast("The session is deleted."); go("/sessions"); } };
  if (!data) return <><div className="top">{menu}</div><div className="page"><div className="col"><Oops error={error} /></div></div></>;
  const live = data.state === "work";
  return <><div className="top">{menu}<Mark kind={data.kind} /><span className="t cx-t">{data.title}<small className="one">{PROGRAMS[data.kind]} in {data.folder} · {data.computer}</small></span>{data.state !== "past" && <span className="small cx-now"><i className={`cx-dot ${data.state}`} />{STATES[data.state]}</span>}<button className="ic" aria-label="Delete this session" title="Delete" onClick={() => void remove()}><Icon name="trash" /></button></div>
    <div className="msgs" ref={box} onScroll={(event) => { const list = event.currentTarget; low.current = list.scrollHeight - list.scrollTop - list.clientHeight < 60; }}><div className="col">
      {(data.items[0]?.n ?? 1) > 1 && <p className="cx-before"><button className="btn" disabled={earlier} onClick={() => void before()}>{earlier ? "Loading…" : "Show earlier"}</button></p>}
      {data.items.length ? <Blocks items={data.items} live={live} /> : <p className="none">{data.online ? <><i className="spin" /> Getting it from your computer…</> : `This session is not saved here, and ${data.computer} is not reachable now.`}</p>}<Oops error={error} /></div></div>
    <p className="small cx-foot">{data.state === "past" ? "" : "Live from your computer. "}{data.saving ? "" : "Not saved in Koup. "}For now you can only look.</p></>;
}

// ---------- connecting ----------
const helper = "~/.koup/koup-helper.mjs";
const command = (at: string, code: string) => ({ get: `mkdir -p ~/.koup && curl -fsSL ${at}/connect/koup-helper.mjs -o ${helper}`, run: `node ${helper} connect ${at} ${code}` });
export const promptFor = (kind: CodeKind, at: string, code: string) => { const { get, run } = command(at, code); return `Please connect this computer to my Koup (${at}), so I can see my ${PROGRAMS[kind]} sessions there.

1. Download the helper:
   ${get}
2. Read that file. Tell me in a few short sentences what it reads, where it sends it, and what it changes on this computer. Then ask me for a yes.
3. After my yes, run:
   ${run}
   If Node.js is missing, use bun instead of node. If both are missing, tell me and stop.
4. Tell me if it says "Connected".

The code works once, for 10 minutes.`; };

function ConnectPop({ kind, computers, close }: { kind: CodeKind; computers: Computer[]; close: () => void }) {
  const [old, setOld] = useState(false), [how, setHow] = useState<"prompt" | "command">("prompt"), [code, setCode] = useState<{ code: string; ends: number } | null>(null), [late, setLate] = useState(false), [error, setError] = useState(""), [copied, setCopied] = useState(false);
  const first = useRef(computers.filter((one) => one.kinds.includes(kind)).map((one) => one.id)), made = computers.find((one) => one.kinds.includes(kind) && !first.current.includes(one.id)), name = PROGRAMS[kind];
  const fresh = useCallback(() => { setLate(false); setCode(null); setError(""); api<{ code: string; ends: number }>("/computers", "POST", { kind, old }).then(setCode, (problem) => setError(problem.message)); }, [kind, old]);
  useEffect(fresh, [fresh]);
  useEffect(() => { if (!code) return; const timer = setTimeout(() => setLate(true), code.ends - Date.now()); return () => clearTimeout(timer); }, [code]);
  if (made) return <Pop title={`${name} is connected`} close={close}><p className="small">{made.name} is connected. Your sessions are on the left side now.</p><div className="ask-b"><button className="btn" onClick={close}>Close</button><button className="btn p" onClick={() => go("/sessions")}>See my sessions</button></div></Pop>;
  const at = location.origin, lines = code && command(at, code.code), text = !lines ? "" : how === "prompt" ? promptFor(kind, at, code!.code) : `${lines.get} && ${lines.run}`;
  return <Pop title={`Connect ${name}`} close={close} wide><p className="small">{how === "prompt" ? `Paste this into ${name} on your computer. It sets everything up by itself and first says what it changes.` : "Run this in the terminal of your computer. It needs Node.js."}</p>
    <div className="cx-code"><pre>{error || text || "One moment…"}</pre></div>
    <div className="cx-act">{late ? <button className="btn p" onClick={fresh}>Make a new code</button> : <button className="btn p" disabled={!text} onClick={async () => { if (!await copyText(text)) return toast("Your browser did not allow copying."); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : how === "prompt" ? "Copy prompt" : "Copy command"}</button>}<button className="lk" onClick={() => setHow(how === "prompt" ? "command" : "prompt")}>{how === "prompt" ? "Use a terminal command" : `Use a prompt for ${name}`}</button></div>
    <Card><Line name="Save my old sessions too" note="Off: old ones are in the list, and come when you open them."><Switch on={old} label="Save my old sessions too" onChange={setOld} /></Line></Card>
    <p className="small">Koup saves what you see in your sessions, only for you. Keys and passwords are hidden, but that does not catch every one. Your {kind === "claude" ? "Claude" : "ChatGPT"} login stays on your computer.</p>
    {text && <p className="small cx-wait">{late ? "The code is too old now." : <><i className="spin" /> Waiting for your computer…</>}</p>}</Pop>;
}

/** In the settings of the person's own bot, under Apps. */
export function MyComputer() {
  const { data, error, reload } = useLoad(() => api<Computer[]>("/computers"), [], "computers"), [adding, setAdding] = useState<CodeKind | null>(null);
  useHeard(["sessions", "hello"], () => void reload());
  const change = (work: () => Promise<unknown>) => void attempt(work).then(reload), left = (data ?? []).filter((one) => one.kinds.length > 0 || one.saved > 0);
  if (!data) return <Oops error={error} />;
  return <><h3 className="sec">On your computer</h3><Card>{(Object.keys(PROGRAMS) as CodeKind[]).flatMap((kind) => { const on = data.filter((one) => one.kinds.includes(kind)); return on.length
      ? on.map((one) => <div className="li" key={`${kind} ${one.id}`}><Mark kind={kind} big /><div className="g"><b>{PROGRAMS[kind]}</b><div className="small">{one.online ? `Connected: ${one.name}` : `${one.name} is off or not reachable, last seen ${when(one.seen)}`}</div></div><button className="lk" aria-label={`Disconnect ${PROGRAMS[kind]} on ${one.name}`} onClick={async () => { if (await ask(`Disconnect ${PROGRAMS[kind]} on ${one.name}? Saved sessions stay in Koup until you delete them.`, "Disconnect")) change(() => api(`/computers/${one.id}/${kind}`, "DELETE")); }}>Disconnect</button></div>)
      : [<div className="li" key={kind}><Mark kind={kind} big /><div className="g"><b>{PROGRAMS[kind]}</b><div className="small">See your sessions here, live and past</div></div><button className="btn" onClick={() => setAdding(kind)}>Connect</button></div>]; })}</Card>
    {left.map((one) => <Card key={one.id}>{one.kinds.length > 0 && <><Line name="Save sessions in Koup" note={one.save ? "Only you can see them." : "Off: you can still open them while your computer is on."}><Switch on={one.save} label={`Save sessions of ${one.name}`} onChange={(save) => change(() => api(`/computers/${one.id}`, "PATCH", { save }))} /></Line>
      {one.save && !one.old && <Line name="Old sessions" note="They come when you open them."><button className="btn" onClick={() => change(() => api(`/computers/${one.id}`, "PATCH", { old: true }))}>Save all of them</button></Line>}</>}
      <Line name={`${one.saved} saved ${one.saved === 1 ? "session" : "sessions"}`} note={`From ${one.name}`}>{one.saved > 0 && <button className="lk" onClick={async () => { if (await ask(`Delete the ${one.saved} saved sessions of ${one.name} from Koup? They stay on your computer. One that you continue is saved again.`)) change(() => api(`/computers/${one.id}/saved`, "DELETE")); }}>Delete</button>}</Line></Card>)}
    {data.some((one) => one.kinds.length > 0) && <p className="small">Another computer: {(Object.keys(PROGRAMS) as CodeKind[]).map((kind, i) => <span key={kind}>{i > 0 && " or "}<button className="lk" onClick={() => setAdding(kind)}>connect {PROGRAMS[kind]}</button></span>)}</p>}
    {adding && <ConnectPop kind={adding} computers={data} close={() => setAdding(null)} />}</>;
}
