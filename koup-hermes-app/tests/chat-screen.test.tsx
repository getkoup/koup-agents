import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";

// The chat page itself, in a made-up browser: what one chat shows must never stay on another page.
GlobalRegistrator.register({ url: "http://koup.test/" });
const { createRoot } = await import("react-dom/client"), { Chat } = await import("../web/chat.tsx"), { go, usePath } = await import("../web/ui.tsx");
const real = globalThis.fetch;
const chat = (id: string, working: boolean) => ({ id, title: id, mine: true, model: "m", effort: "low", items: id === "strange" ? [{ id: "1", type: "assistant", text: "Look at [the file](/workspace/100%.pdf) and ![x](/workspace/50%.png)", steps: [], artifacts: [], at: 1 }] : [], artifacts: [], liveArtifacts: [], live: working ? { text: "", steps: [] } : null, last: null, bot: null });
globalThis.fetch = (async (path: string) => { const id = String(path).match(/\/chats\/(\w+)$/)?.[1]; return Response.json(id ? chat(id, id === "busy") : []); }) as unknown as typeof fetch;
const me = { id: "me", face: "dome-2", name: "Maya", role: "user", defaultModel: "m", models: [{ id: "m", label: "M", long: false }] } as any;
const Page = () => { const id = usePath().match(/^\/chat\/(\w+)$/)?.[1] ?? null; return <><nav>{["/", "/chat/busy", "/chat/quiet", "/chat/strange"].map((path) => <button key={path} id={path} onClick={() => go(path)} />)}</nav><Chat me={me} id={id} rows={[]} top={(title) => title} /></>; };
const box = document.createElement("div"); document.body.append(box);
const root = createRoot(box); root.render(<Page />); await Bun.sleep(100);
const button = async (path: string) => { document.getElementById(path)!.click(); await Bun.sleep(250); return document.querySelector(".send")?.getAttribute("aria-label"); };
afterAll(async () => { root.unmount(); await Bun.sleep(50); globalThis.fetch = real; await GlobalRegistrator.unregister(); });

test("a new chat can be sent while another chat works", async () => {
  expect(await button("/chat/busy")).toBe("Stop");
  expect(await button("/")).toBe("Send");
  // The second time the page remembers the working chat. That is when its Stop button stayed.
  expect(await button("/chat/busy")).toBe("Stop");
  expect(await button("/")).toBe("Send");
  expect(await button("/chat/busy")).toBe("Stop");
  expect(await button("/chat/quiet")).toBe("Send");
});

test("a link with a strange name does not take the page away", async () => {
  await button("/chat/strange");
  expect([...document.querySelectorAll(".md a")].map((link) => link.getAttribute("href"))).toEqual([`/api/files?path=${encodeURIComponent("/workspace/100%.pdf")}`, `/api/files?path=${encodeURIComponent("/workspace/50%.png")}`]);
});
test("what was not sent stays in its own chat", async () => {
  const area = () => document.querySelector("textarea")!, type = async (text: string) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(area()), "value")!.set!.call(area(), text); area().dispatchEvent(new Event("input", { bubbles: true })); await Bun.sleep(30); };
  await button("/chat/quiet"); await type("half a thought");
  await button("/chat/busy"); expect(area().value).toBe("");
  await type("something else");
  await button("/chat/quiet"); expect(area().value).toBe("half a thought");
  // It comes back when sending fails, and is gone when it worked.
  const good = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ error: "No" }, { status: 400 })) as unknown as typeof fetch;
  (document.querySelector("[aria-label=Send]") as HTMLElement).click(); await Bun.sleep(100);
  expect(area().value).toBe("half a thought");
  globalThis.fetch = good;
  (document.querySelector("[aria-label=Send]") as HTMLElement).click(); await Bun.sleep(100);
  expect(area().value).toBe("");
  await button("/chat/busy"); expect(area().value).toBe("something else");
});
