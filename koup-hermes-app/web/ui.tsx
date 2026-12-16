import { useCallback, useEffect, useState, type ReactNode } from "react";

const PATHS = {bot:"M5 8h14v11H5zM12 8V4M9 4h6M9 12.5v1.5M15 12.5v1.5M2.5 12v4M21.5 12v4", brain:"M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V6a3 3 0 0 0-3-2zM12 6a3 3 0 0 1 6 1 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1", spark:"M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z", plug:"M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4", half:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h7M12 13h8", lock:"M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3", people:"M9 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 5", next:"M9 6l6 6-6 6", plus:"M12 5v14M5 12h14", search:"M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4", clock:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2", gear:"M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", up:"M12 19V5M6 11l6-6 6 6", down:"M6 9l6 6 6-6", check:"M5 12l5 5 9-10", menu:"M4 7h16M4 12h16M4 17h16", x:"M6 6l12 12M18 6L6 18", art:"M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z", image:"M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9h.01", video:"M3 6h12v12H3zM15 10l6-3v10l-6-3", file:"M6 3h8l4 4v14H6zM14 3v4h4", play:"M8 5l11 7-11 7z", get:"M12 4v11M7 11l5 5 5-5M5 20h14", back:"M15 6l-6 6 6 6", me:"M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0", face:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 10v1M15 10v1M8 15c2 2 6 2 8 0", share:"M12 15V4M8 8l4-4 4 4M5 13v7h14v-7", full:"M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", chat:"M4 5h16v11H10l-5 4v-4H4z", trash:"M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", out: "M14 4h5v16h-5M4 12h11M11 8l4 4-4 4", stop: "M7 7h10v10H7z" };
export const Icon = ({ name }: { name: keyof typeof PATHS }) => <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
export const Switch = ({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) =>
  <button type="button" className={`sw ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}><i /></button>;
export const Head = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => <div className="sh"><div><h1>{title}</h1><p className="small">{children}</p></div>{action}</div>;
export const Tile = ({ children }: { children: ReactNode }) => <span className="tile">{children}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="panel"><p className="small" style={{ padding: "18px 16px" }}>{children}</p></div>;

export function go(path: string) { history.pushState(null, "", path); window.dispatchEvent(new PopStateEvent("popstate")); }
/** Old links used /bots. */
const here = () => location.pathname.replace(/^\/bots(?=\/|$)/, "/agents");
/** The chat that is open now, a person's own or one with an agent. */
export const openChat = () => location.pathname.match(/^(?:\/agents\/[^/]+\/c|\/chat)\/([^/]+)$/)?.[1];
export function usePath() {
  const [path, setPath] = useState(here());
  useEffect(() => { const update = () => setPath(here()); addEventListener("popstate", update); return () => removeEventListener("popstate", update); }, []);
  return path;
}
/** Loads data for a page and lets the page reload it after a change. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState("");
  const reload = useCallback(async () => { try { setData(await load()); setError(""); } catch (problem) { setError((problem as Error).message); } }, deps);
  useEffect(() => { let current = true; setData(null); load().then((value) => current && (setData(value), setError("")), (problem) => current && setError(problem.message)); return () => { current = false; }; }, deps);
  return { data, error, reload };
}
/** Text for the message box of the next new chat. */
export const draft = { text: "" };
export const toast = (text: string) => window.dispatchEvent(new CustomEvent("koup-toast", { detail: text }));
/** Runs a change, shows the problem if there is one, and says whether it worked. */
export async function attempt(work: () => Promise<unknown>) { try { await work(); return true; } catch (problem) { toast((problem as Error).message); return false; } }
/** Closes a menu on Escape or a click somewhere else. */
export function useClose(open: boolean, box: { current: HTMLElement | null }, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) close(); };
    addEventListener("mousedown", away); addEventListener("keydown", away);
    return () => { removeEventListener("mousedown", away); removeEventListener("keydown", away); };
  }, [open]);
}
export const day = (at: number) => { const start = new Date(); start.setHours(0, 0, 0, 0); const days = (start.getTime() - at) / 86_400_000; return days <= 0 ? "Today" : days <= 1 ? "Yesterday" : days <= 7 ? "Last 7 days" : "Older"; };
