import { config } from "./config.ts";

/** How an artifact is photographed. `max` is the most page height that is shown. */
const SIZES = { computer: { width: 860, height: 640, scale: 1, max: 2600, mobile: false }, phone: { width: 390, height: 780, scale: 1.5, max: 2600, mobile: true }, card: { width: 860, height: 640, scale: 1, max: 600, mobile: false } } as const;
export type Size = keyof typeof SIZES;
export type Photo = { size: Size; picture: Buffer; cut: boolean };

const PAGE = "http://artifact.invalid/";
const last: Record<string, Promise<unknown>> = {};
/** Opens a page in a hidden browser inside Docker and takes pictures of it, one page at a time. Cards have their own line, so the agent never waits for them. */
export function photograph(html: string, sizes: Size[]) {
  const line = sizes.includes("card") ? "cards" : "agent", mine = (last[line] ?? Promise.resolve()).then(() => take(html, sizes));
  last[line] = mine.catch(() => {});
  return mine;
}

async function take(html: string, sizes: Size[]): Promise<{ photos: Photo[]; problems: string[] }> {
  const name = `koup-photo-${crypto.randomUUID()}`;
  // No folder and no key is shared with the container. The page arrives over its input.
  const child = Bun.spawn(["docker", "run", "--rm", "-i", "--init", "--name", name, "--read-only", "--tmpfs", "/tmp:size=512m,mode=1777", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "1g", "--cpus", "2", "--pids-limit", "300", config.browserImage],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const waiting = new Map<number, (message: any) => void>(), problems = new Set<string>();
  let count = 0, session: string | undefined, loaded = () => {}, ended = false;
  const call = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
    if (ended) return reject(new Error("the browser closed"));
    const id = ++count;
    waiting.set(id, (message) => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
    child.stdin.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
    void child.stdin.flush();
  });
  const hear = (message: any) => {
    if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); return; }
    const { method, params } = message;
    if (method === "Page.loadEventFired") loaded();
    if (method === "Runtime.exceptionThrown") problems.add(String(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text).split("\n")[0]!.slice(0, 200));
    if (method === "Log.entryAdded" && params.entry.level === "error") problems.add(`${params.entry.text} ${params.entry.url ?? ""}`.trim().slice(0, 200));
    if (method === "Fetch.requestPaused") void call("Fetch.fulfillRequest", params.request.url === PAGE
      ? { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }, { name: "Content-Security-Policy", value: "sandbox allow-scripts allow-forms" }], body: Buffer.from(html).toString("base64") }
      : { requestId: params.requestId, responseCode: 204 }).catch(() => {});
  };
  const errors = new Response(child.stderr).text();
  const reading = (async () => {
    let rest: Uint8Array[] = [];
    for await (const chunk of child.stdout) {
      let from = 0, end: number;
      while ((end = chunk.indexOf(0, from)) >= 0) { rest.push(chunk.slice(from, end)); hear(JSON.parse(Buffer.concat(rest).toString("utf8"))); rest = []; from = end + 1; }
      rest.push(chunk.slice(from));
    }
  })().catch(() => {}).finally(() => { ended = true; for (const done of waiting.values()) done({ error: { message: "the browser closed" } }); });
  const timer = setTimeout(() => void Bun.spawn(["docker", "kill", name], { stdout: "ignore", stderr: "ignore" }), 60_000);
  try {
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    session = (await call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    for (const part of ["Page", "Runtime", "Log"]) await call(`${part}.enable`);
    await call("Fetch.enable", { patterns: [{ urlPattern: `${PAGE}*` }] });
    const photos: Photo[] = [];
    for (const size of sizes) {
      const { width, height, scale, max, mobile } = SIZES[size];
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
      const ready = new Promise<boolean>((resolve) => { loaded = () => resolve(true); setTimeout(() => resolve(false), 15_000); });
      await call("Page.navigate", { url: PAGE });
      if (!await ready) problems.add("The page was still loading after 15 seconds.");
      // Gives charts and small movements time to finish.
      await Bun.sleep(900);
      const found = await call("Runtime.evaluate", { returnByValue: true, expression: size === "card" ? "[0, Math.ceil(Math.max(document.body?.getBoundingClientRect().bottom || 0, document.body?.scrollHeight || 0))]" : "[document.documentElement.scrollWidth, Math.max(document.body?.scrollHeight || 0, document.documentElement.scrollHeight)]" });
      const [wide, high] = found.result.value as [number, number];
      if (size === "phone" && wide > width + 2) problems.add(`On a phone the page is ${wide} pixels wide, but the screen has ${width}.`);
      const shown = Math.min(Math.max(high, 100), max);
      const { data } = await call("Page.captureScreenshot", { ...(size === "card" ? { format: "webp", quality: 82 } : { format: "png" }), captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: shown, scale: 1 } });
      photos.push({ size, picture: Buffer.from(data, "base64"), cut: high > max });
    }
    return { photos, problems: [...problems].slice(0, 8) };
  } catch (error) {
    const why = ended ? (await errors).trim().split("\n").filter((line) => /docker|image|daemon/i.test(line)).at(-1) : "";
    throw new Error(`The picture could not be taken: ${(why || (error as Error).message).slice(0, 200)}. Go on without it.`);
  } finally {
    clearTimeout(timer);
    try { child.stdin.end(); } catch { /* already closed */ }
    if (!await Promise.race([child.exited.then(() => true), Bun.sleep(3000).then(() => false)])) Bun.spawn(["docker", "kill", name], { stdout: "ignore", stderr: "ignore" });
    await reading;
  }
}
