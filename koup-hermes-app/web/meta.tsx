import { useState, type FormEvent } from "react";
import { api, type AppRow, type Who } from "./api.ts";
import { Box, Pic, Pop, Title } from "./parts.tsx";
import { Field, Oops, signIn } from "./settings.tsx";
import { ask, attempt, Icon, Switch, toast, useLoad } from "./ui.tsx";

type Action = { id: string; label: string; note: string };
type Row = Who & { actions: string[]; max: number | null; accounts: string[] | null; auto: boolean };
type Data = { actions: Action[]; later: string[]; app: (AppRow & { on: boolean }) | null; people: Row[]; agents: Row[] };

export function MetaPage() {
  const { data, error, reload } = useLoad(() => api<Data>("/meta"), [], "meta"), [adding, setAdding] = useState(false), [busy, setBusy] = useState(false), [open, setOpen] = useState("");
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true);
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (await attempt(async () => { const result = await api("/company", "POST", body); if (result.status === "sign_in") location.assign(result.url); })) { setAdding(false); toast("Meta is connected and switched off. Choose who may use it, then switch it on."); }
    setBusy(false); void reload();
  };
  const app = data?.app, one = [...data?.people ?? [], ...data?.agents ?? []].find((row) => row.id === open);
  const rows = (title: string, list: Row[], agent = false) => list.length > 0 && <Box title={title}>{list.map((row) => <button className="item" key={row.id} onClick={() => setOpen(row.id)}><Pic name={row.name} face={agent ? row.face : undefined} /><span><b>{row.name}</b>{!row.active && <> <span className="tag">Turned off</span></>}<br /><span className="small">{row.actions.length ? data!.actions.filter((action) => row.actions.includes(action.id)).map((action) => action.label).join(", ") : "No access"}{row.auto && row.actions.some((id) => id !== "read") && " · By itself"}{row.actions.length > 0 && <> · {row.accounts ? `${row.accounts.length} ad ${row.accounts.length === 1 ? "account" : "accounts"}` : "All ad accounts"}{row.max !== null && ` · at most ${row.max.toLocaleString()} a day`}</>}</span></span><Icon name="next" /></button>)}</Box>;
  return <><Title text="Connect Meta once. Everyone works through Koup with the same token, and nobody sees it." action={data && !app && <button className="btn p" onClick={() => setAdding(true)}><Icon name="plus" />Connect Meta</button>}>Meta</Title><Oops error={error} />
    {data && !app && <p className="none">Meta is not connected yet. You need its MCP link and your token.</p>}
    {app && <div className="stack-m"><Box><div className="item"><span><b>{app.on ? "Meta is on" : "Meta is off"}</b><br /><span className="small">{app.on ? "The people and bots below can use it." : "Nobody can use it, also not you."} {app.status === "connected" ? "Connected" : "Needs a sign-in"} · {app.url}</span></span>{app.status !== "connected" && <button className="btn" onClick={() => signIn(app, reload)}>Sign in</button>}<Switch on={app.on} label="Meta" onChange={(on) => void attempt(() => api("/meta", "PATCH", { on })).then(reload)} /></div>
      <div className="item"><span className="small">Changes show a card first, unless you switch on “By itself” for a person or bot. Then it also works in a schedule.</span><button className="lk" onClick={async () => { if (await ask("Remove Meta? The token and everyone's access are deleted.", "Remove")) void attempt(() => api(`/company/${app.id}`, "DELETE")).then(reload); }}>Remove</button></div></Box>
      {rows("People", data!.people)}{rows("Bots", data!.agents, true)}
      <Box title="Not switched on yet" text="Blocked for everyone for now.">{data!.later.map((name) => <div className="item slim is-off" key={name}><span>{name}</span><Icon name="lock" /></div>)}</Box></div>}
    {adding && <Pop title="Connect Meta" close={() => setAdding(false)}><form className="frm plain" onSubmit={add}><p className="small">It starts switched off, and nobody has access until you choose them.</p><Field label="Name" name="name" defaultValue="Meta Ads" /><Field label="MCP link" name="url" defaultValue="https://mcp.facebook.com/ads" /><Field label="Token" name="key" type="password" autoComplete="off" autoFocus /><div><button className="btn p" disabled={busy}>{busy ? "Connecting…" : "Connect"}</button></div></form></Pop>}
    {one && <Rules key={one.id} row={one} actions={data!.actions} close={() => { setOpen(""); void reload(); }} />}</>;
}

/** What one person or agent may do. */
function Rules({ row, actions, close }: { row: Row; actions: Action[]; close: () => void }) {
  const [on, setOn] = useState(row.actions), [max, setMax] = useState(row.max === null ? "" : String(row.max)), [some, setSome] = useState(row.accounts !== null), [chosen, setChosen] = useState(row.accounts ?? []), [find, setFind] = useState(""), [auto, setAuto] = useState(row.auto);
  const accounts = useLoad(() => some ? api<{ id: string; name: string; currency: string }[]>("/meta/accounts") : Promise.resolve(null), [some]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (await attempt(() => api(`/meta/rules/${row.id}`, "PUT", { actions: on, max: max.trim() === "" ? null : Number(max), accounts: some ? chosen : null, auto }))) { toast(`Saved for ${row.name}.`); close(); }
  };
  // Nothing can be done in Meta without reading it.
  const flip = (id: string, next: boolean) => setOn(next ? [...new Set([...on, "read", id])] : id === "read" ? [] : on.filter((one) => one !== id));
  const list = [...accounts.data ?? [], ...chosen.filter((id) => accounts.data && !accounts.data.some((item) => item.id === id)).map((id) => ({ id, name: id, currency: "" }))].filter((item) => `${item.name} ${item.id}`.toLowerCase().includes(find.trim().toLowerCase()));
  return <Pop title={row.name} close={close}><form className="frm plain rules" onSubmit={save}><div className="rl">{actions.map((action) => <div className="rl-i" key={action.id}><span><b>{action.label}</b>{action.note && <span className="small">{action.note}</span>}</span><Switch on={on.includes(action.id)} label={action.label} onChange={(next) => flip(action.id, next)} /></div>)}
      <div className="rl-i"><span><b>By itself</b><span className="small">Does everything switched on above without a card</span></span><Switch on={auto} label="By itself" onChange={setAuto} /></div></div>
    <label>Maximum budget a day<input className="inp" type="number" min="0" step="any" inputMode="decimal" value={max} onChange={(event) => setMax(event.target.value)} placeholder="No maximum" /><span className="small">All daily budgets they set through Koup, added together, in the money of the ad account. Empty means no maximum.</span></label>
    <div className="who-a"><div className="seg"><button type="button" className={some ? "" : "on"} aria-pressed={!some} onClick={() => setSome(false)}>All ad accounts</button><button type="button" className={some ? "on" : ""} aria-pressed={some} onClick={() => setSome(true)}>Only some</button></div>
      {some && <>{accounts.error && <p className="err">{accounts.error}</p>}{!accounts.data && !accounts.error && <p className="small">Asking Meta…</p>}{(accounts.data?.length ?? 0) > 8 && <input className="inp" aria-label="Find an ad account" placeholder="Find an ad account" value={find} onChange={(event) => setFind(event.target.value)} style={{ marginTop: 10 }} />}
        <div className="rl scroll">{list.map((item) => <label className="rl-i" key={item.id}><span><b>{item.name}</b><span className="small">{item.id}{item.currency && ` · ${item.currency}`}</span></span><input type="checkbox" checked={chosen.includes(item.id)} onChange={(event) => setChosen(event.target.checked ? [...chosen, item.id] : chosen.filter((id) => id !== item.id))} /></label>)}</div></>}</div>
    <div><button className="btn p">Save</button><button type="button" className="btn" onClick={close}>Cancel</button></div></form></Pop>;
}
