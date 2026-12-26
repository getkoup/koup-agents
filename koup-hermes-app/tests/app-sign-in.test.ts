import { afterAll, expect, test } from "bun:test";
import { config } from "../src/config.ts";
import { one, run, seal, type Mcp } from "../src/db.ts";
import { callTool, clientPage, connect, finishSignIn, listTools } from "../src/outbound.ts";

const before = config.publicUrl, stops: (() => void)[] = [];
afterAll(() => { config.publicUrl = before; for (const stop of stops) stop(); });

/** A made-up app with a sign-in. It either registers Koup on the spot or only knows Koup by its public page. */
function app(registers: boolean) {
  const seen = { registered: 0, clients: [] as string[] }; let challenge = "";
  const fake = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const url = new URL(req.url), at = url.origin;
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `${at}/mcp`, authorization_servers: [at] });
    if (url.pathname.startsWith("/.well-known/")) return Response.json({ issuer: at, authorization_endpoint: `${at}/authorize`, token_endpoint: `${at}/token`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], ...(registers ? { registration_endpoint: `${at}/register` } : { client_id_metadata_document_supported: true }) });
    if (url.pathname === "/register") { seen.registered++; return Response.json({ ...await req.json() as object, client_id: "c1" }, { status: 201 }); }
    if (url.pathname === "/authorize") { seen.clients.push(url.searchParams.get("client_id")!); challenge = url.searchParams.get("code_challenge")!; return Response.redirect(`${url.searchParams.get("redirect_uri")}?code=k1&state=${url.searchParams.get("state")}`); }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(await req.text()); seen.clients.push(form.get("client_id")!);
      if (form.get("grant_type") === "refresh_token") return Response.json({ access_token: "second", token_type: "Bearer" });
      return new Bun.CryptoHasher("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === challenge ? Response.json({ access_token: "first", refresh_token: "again", token_type: "Bearer" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (!["Bearer first", "Bearer second"].includes(req.headers.get("authorization") ?? "") || (ended && req.headers.get("authorization") === "Bearer first")) return new Response("", { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${at}/.well-known/oauth-protected-resource"` } });
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const m = await req.json() as any; if (m.id === undefined) return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: "2.0", id: m.id, result: m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } : m.method === "tools/list" ? { tools: [{ name: "speak", inputSchema: { type: "object", properties: {} } }] } : { content: [{ type: "text", text: "said" }] } });
  } });
  let ended = false; stops.push(() => fake.stop(true));
  const id = crypto.randomUUID(); run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, NULL, ?, ?, 0, ?, 'error', ?)", id, id, `http://127.0.0.1:${fake.port}/mcp`, seal({}), Date.now());
  return { seen, mcp: () => one<Mcp>("SELECT * FROM mcps WHERE id = ?", id)!, end: () => { ended = true; } };
}
async function signIn(mcp: Mcp) {
  const begun = await connect(mcp); if (begun.status !== "sign_in") throw new Error("no sign-in link");
  const back = new URL((await fetch(begun.url, { redirect: "manual" })).headers.get("location")!);
  expect(back.origin + back.pathname).toBe(clientPage().redirect_uris[0]!);
  await finishSignIn(mcp, back.searchParams.get("state")!, back.searchParams.get("code")!);
}

test("an app that registers nobody knows Koup by its public page, also when the sign-in is renewed", async () => {
  config.publicUrl = "https://koup.test"; const { seen, mcp, end } = app(false), page = "https://koup.test/oauth/client.json";
  expect(clientPage()).toMatchObject({ client_id: page, client_name: "Koup", redirect_uris: ["https://koup.test/oauth/callback"], token_endpoint_auth_method: "none" });
  await signIn(mcp());
  expect([mcp().status, (await listTools(mcp())).map((tool) => tool.name), seen.registered]).toEqual(["connected", ["speak"], 0]);
  end(); expect(await callTool(mcp(), "speak", {})).toMatchObject({ content: [{ text: "said" }] });
  expect(seen.clients).toEqual([page, page, page]);
});
test("an app that registers Koup on the spot works as before", async () => {
  config.publicUrl = "https://koup.test"; const { seen, mcp } = app(true);
  await signIn(mcp()); expect([mcp().status, seen.registered, seen.clients]).toEqual(["connected", 1, ["c1", "c1"]]);
});
test("without an https address the page is not offered", async () => {
  config.publicUrl = "http://localhost:4500"; await expect(connect(app(false).mcp())).rejects.toThrow("dynamic client registration");
});
