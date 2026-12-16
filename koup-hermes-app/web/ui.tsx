import { useCallback, useEffect, useState, type ReactNode } from "react";

const PATHS = { plus: "M12 5v14M5 12h14", search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4", clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", up: "M12 19V5M6 11l6-6 6 6", clip: "M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.5 17a1.6 1.6 0 0 1-2.3-2.3L15 7", down: "M6 9l6 6 6-6", check: "M5 12l5 5 9-10", menu: "M4 7h16M4 12h16M4 17h16", out: "M14 4h5v16h-5M4 12h11M11 8l4 4-4 4", file: "M6 3h8l4 4v14H6z", stop: "M7 7h10v10H7z", x: "M6 6l12 12M18 6L6 18" };
export const Icon = ({ name }: { name: keyof typeof PATHS }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
export const Switch = ({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) =>
  <button type="button" className={`sw ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}><i /></button>;
export const Head = ({ title, children }: { title: string; children: ReactNode }) => <><h1>{title}</h1><p className="small">{children}</p></>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="small" style={{ padding: "14px 0" }}>{children}</p>;

export function go(path: string) { history.pushState(null, "", path); window.dispatchEvent(new PopStateEvent("popstate")); }
export function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => { const update = () => setPath(location.pathname); addEventListener("popstate", update); return () => removeEventListener("popstate", update); }, []);
  return path;
}
/** Loads data for a page and lets the page reload it after a change. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState("");
  const reload = useCallback(async () => { try { setData(await load()); setError(""); } catch (problem) { setError((problem as Error).message); } }, deps);
  useEffect(() => { let current = true; setData(null); load().then((value) => current && (setData(value), setError("")), (problem) => current && setError(problem.message)); return () => { current = false; }; }, deps);
  return { data, error, reload };
}
export const toast = (text: string) => window.dispatchEvent(new CustomEvent("koup-toast", { detail: text }));
/** Runs a change, shows the problem if there is one, and says whether it worked. */
export async function attempt(work: () => Promise<unknown>) { try { await work(); return true; } catch (problem) { toast((problem as Error).message); return false; } }
