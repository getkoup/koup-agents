import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";

// The chat page itself, in a made-up browser: what one chat shows must never stay on another page.
GlobalRegistrator.register({ url: "http://koup.test/" });
const { createRoot } = await import("react-dom/client"), { Chat } = await import("../web/chat.tsx"), { go, usePath } = await import("../web/ui.tsx");
const real = globalThis.fetch;
const chat = (id: string, working: boolean) => ({ id, title: id, mine: true, model: "m", effort: "low", items: [], artifacts: [], liveArtifacts: [], live: working ? { text: "", steps: [] } : null, last: null, bot: null });
globalThis.fetch = (async (path: string) => { const id = String(path).match(/\/chats\/(\w+)$/)?.[1]; return Response.json(id ? chat(id, id === "busy") : []); }) as unknown as typeof fetch;
const me = { id: "me", face: "dome-2", name: "Maya", role: "user", defaultModel: "m", models: [{ id: "m", label: "M", long: false }] } as any;
const Page = () => { const id = usePath().match(/^\/chat\/(\w+)$/)?.[1] ?? null; return <><nav>{["/", "/chat/busy", "/chat/quiet"].map((path) => <button key={path} id={path} onClick={() => go(path)} />)}</nav><Chat me={me} id={id} rows={[]} top={(title) => title} /></>; };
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
