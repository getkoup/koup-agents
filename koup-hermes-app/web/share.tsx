import { useState } from "react";
import { api } from "./api.ts";
import { Pop } from "./parts.tsx";
import { attempt, changed, useLoad } from "./ui.tsx";

type Row = { id: string; name: string; level: "off" | "view" | "edit"; agent: boolean };
const LEVELS = { off: "No access", view: "Can view", edit: "Can edit" } as const;
/** Choose who gets an artifact. Every choice counts at once. */
export function Share({ id, title, close }: { id: string; title: string; close: () => void }) {
  const { data, error, reload } = useLoad(() => api<Row[]>(`/artifacts/${id}/share`), [id]), [find, setFind] = useState("");
  const set = (row: Row, level: Row["level"]) => void attempt(() => api(`/artifacts/${id}/share`, "PUT", { person: row.id, level })).then(() => { changed(); return reload(); });
  const rows = data?.filter((row) => row.name.toLowerCase().includes(find.trim().toLowerCase()));
  return <Pop title="Share" close={close}><p className="small" style={{ marginTop: 0 }}>“{title}”. They see everything in it, always in the newest version, and can talk about it with their own agent.</p>{error && <p className="err">{error}</p>}
    {data && data.length > 7 && <input className="inp" aria-label="Find a person" placeholder="Find a person" value={find} onChange={(event) => setFind(event.target.value)} style={{ marginBottom: 8 }} />}
    <div className="sh-l">{rows?.map((row) => <div className="sh-r" key={row.id}><span className="av">{row.name[0]}</span><span><b>{row.name}</b>{row.agent && <span className="small">Can use the agent that made it</span>}</span>
      <select className="pick" aria-label={`What ${row.name} may do`} value={row.level} onChange={(event) => set(row, event.target.value as Row["level"])}>{Object.entries(LEVELS).map(([key, label]) => <option key={key} value={key}>{key === "off" && row.agent ? "Through the agent" : label}</option>)}</select></div>)}</div>
    {data && !data.length && <p className="small">There is nobody else in Koup yet.</p>}
    <p className="small"><b>Can view</b>: open it and chat about it. <b>Can edit</b>: their agent can also change it for everyone. Sharing never gives access to Meta or other apps.</p></Pop>;
}
