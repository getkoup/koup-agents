import { useEffect } from "react";
import { api, type AppRow } from "./api.ts";
import { toast } from "./ui.tsx";

/** Whether Hermes connects this app. Its sign-in page does not come back to Koup. */
export const viaHermes = (url = "") => url.startsWith("koup://hermes/");
/** Sign-ins that were started here. A second try at the same app takes over from the first. */
const started = new Map<string, object>();
const signedIn = async (id: string) => (await api<{ status: string }>(`/apps/${id}/check`, "POST", {}).catch(() => null))?.status === "connected";

/** Asks for ten minutes whether a sign-in is finished. Then it closes the sign-in tab, which brings the person back to Koup. */
async function wait(id: string, name: string, page: Window | null) {
  const mine = {}, until = Date.now() + 600_000;
  started.set(id, mine);
  while (Date.now() < until) {
    await new Promise((done) => setTimeout(done, 2500));
    if (started.get(id) !== mine) return;
    if (!await signedIn(id)) continue;
    if (started.get(id) !== mine) return;
    page?.close();
    window.focus();
    toast(`${name} is connected.`);
    window.dispatchEvent(new Event("koup-apps"));
    break;
  }
  if (started.get(id) === mine) started.delete(id);
}

/** Adds an app or signs in at one. "work" asks Koup for it. Returns whether it is connected already. */
export async function signInAt(url: string, name: string, work: () => Promise<{ id?: string; status?: string; url?: string } | undefined>, id?: string) {
  // Browsers only open a new tab right at the click, so it is opened before Koup has the link.
  const page = viaHermes(url) ? window.open("", "_blank") : null;
  // The tab keeps its link to Koup: without it the browser does not let Koup close the tab afterwards.
  if (page) { page.document.title = name; page.document.body.textContent = `Opening ${name}…`; }
  try {
    const result = await work();
    if (result?.status !== "sign_in" || !result.url) { page?.close(); return result?.status === "connected"; }
    const app = result.id ?? id;
    if (app && viaHermes(url)) { void wait(app, name, page); window.dispatchEvent(new Event("koup-apps")); }
    if (page && !page.closed) page.location.href = result.url; else location.assign(result.url);
    return false;
  } catch (error) { page?.close(); throw error; }
}

/** Looks once, when a list of apps opens, whether sign-ins from before are finished. Reloads it when one started here is. */
export function useSignIns(apps: AppRow[], reload: () => void) {
  const open = apps.filter((app) => viaHermes(app.url) && app.status !== "connected"), key = open.map((app) => app.id).join();
  useEffect(() => { window.addEventListener("koup-apps", reload); return () => window.removeEventListener("koup-apps", reload); }, [reload]);
  useEffect(() => {
    let on = true;
    void Promise.all(open.filter((app) => !started.has(app.id)).map(async (app) => await signedIn(app.id) && app)).then((done) => {
      if (!on) return;
      for (const app of done) if (app) toast(`${app.name} is connected.`);
      if (done.some(Boolean)) reload();
    });
    return () => { on = false; };
  }, [key]);
}
