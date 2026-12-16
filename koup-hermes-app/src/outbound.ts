import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { config } from "./config.ts";
import { one, run, seal, unseal, type Mcp } from "./db.ts";
import { koupData, DATA_URL } from "./koup-data.ts";
import { GHL_URL, ghl, WINDSOR_URL, windsor } from "./windsor-ghl.ts";
import { practiceMeta, PRACTICE_URL } from "./practice-meta.ts";
import { TEST_META_URL, testMeta } from "./test-meta.ts";

export type AppTool = { name: string; description?: string; inputSchema: unknown; changes: boolean };
/** Apps that live inside Koup instead of behind a link. */
const builtIn: Record<string, { tools: AppTool[]; call(tool: string, args: Record<string, unknown>): Promise<unknown> }> = { [PRACTICE_URL]: practiceMeta, [DATA_URL]: koupData, [WINDSOR_URL]: windsor, [GHL_URL]: ghl, [TEST_META_URL]: testMeta };
type Secret = { header?: string; client?: any; tokens?: any; verifier?: string; state?: string; discovery?: any };

const blocked = new BlockList();
for (const [address, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) blocked.addSubnet(address, bits, "ipv4");

/** Only plain public addresses. An IPv6 address outside 2000::/3, or one that wraps an IPv4 address, counts as private. */
export function isPrivateAddress(address: string) {
  if (isIP(address) === 4) return blocked.check(address, "ipv4");
  const first = parseInt(address.split(":")[0] || "0", 16);
  return (first & 0xe000) !== 0x2000 || first === 0x2002 || address.toLowerCase().startsWith("2001:0:") || address.toLowerCase().startsWith("2001::");
}

/** Stops a person's own app link from reaching this computer or the office network. */
async function assertPublic(url: URL) {
  if (url.protocol !== "https:") throw new Error("The link must start with https://");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) throw new Error("This link points to a private address.");
}

function guardedFetch(restricted: boolean) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (!restricted) return fetch(input, init);
    let url = new URL(input instanceof Request ? input.url : input);
    let next = init;
    for (let hop = 0; hop < 4; hop++) {
      await assertPublic(url);
      const response = await fetch(url, { ...next, redirect: "manual" });
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location) return response;
      const target = new URL(location, url);
      if (target.origin !== url.origin) {
        const headers = new Headers(next?.headers);
        headers.delete("authorization");
        next = { ...next, headers };
      }
      url = target;
    }
    throw new Error("The link redirects too many times.");
  };
}

export function readSecret(mcp: Mcp): Secret { return unseal<Secret>(one<Mcp>("SELECT * FROM mcps WHERE id = ?", mcp.id)?.secret ?? null) ?? {}; }
function patchSecret(mcp: Mcp, patch: Partial<Secret>) {
  run("UPDATE mcps SET secret = ? WHERE id = ?", seal({ ...readSecret(mcp), ...patch }), mcp.id);
}

export const oauthCallback = () => `${config.publicUrl}/oauth/callback`;
function provider(mcp: Mcp, onRedirect: (url: URL) => void): OAuthClientProvider {
  return {
    get redirectUrl() { return oauthCallback(); },
    get clientMetadata() {
      return { client_name: "Koup", redirect_uris: [oauthCallback()], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    },
    state() { const state = `${mcp.id}.${crypto.randomUUID()}`; patchSecret(mcp, { state }); return state; },
    clientInformation: () => readSecret(mcp).client,
    saveClientInformation: (client) => patchSecret(mcp, { client }),
    tokens: () => readSecret(mcp).tokens,
    saveTokens: (tokens) => patchSecret(mcp, { tokens }),
    redirectToAuthorization: onRedirect,
    saveCodeVerifier: (verifier) => patchSecret(mcp, { verifier }),
    codeVerifier: () => readSecret(mcp).verifier ?? "",
    saveDiscoveryState: (discovery) => patchSecret(mcp, { discovery }),
    discoveryState: () => readSecret(mcp).discovery,
  };
}

function makeTransport(mcp: Mcp, onRedirect: (url: URL) => void = () => {}) {
  const { header } = readSecret(mcp);
  return new StreamableHTTPClientTransport(new URL(mcp.url), {
    fetch: guardedFetch(mcp.owner_id !== null) as typeof fetch,
    ...(header ? { requestInit: { headers: { Authorization: header } } } : { authProvider: provider(mcp, onRedirect) }),
  });
}

async function withClient<T>(mcp: Mcp, work: (client: Client) => Promise<T>, onRedirect?: (url: URL) => void) {
  const client = new Client({ name: "koup", version: "1.0.0" });
  try {
    await client.connect(makeTransport(mcp, onRedirect), { timeout: 20_000 });
    return await work(client);
  } finally { await client.close().catch(() => {}); }
}

const toolCache = new Map<string, { at: number; tools: AppTool[] }>();
export const forgetTools = (mcpId: string) => toolCache.delete(mcpId);

export async function listTools(mcp: Mcp): Promise<AppTool[]> {
  const inside = builtIn[mcp.url];
  if (inside) return inside.tools;
  const cached = toolCache.get(mcp.id);
  if (cached && Date.now() - cached.at < 300_000) return cached.tools;
  const tools = await withClient(mcp, async (client) => {
    const found: AppTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor }, { timeout: 20_000 });
      // A tool that does not say it is read-only is treated as one that changes things.
      found.push(...page.tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, changes: tool.annotations?.readOnlyHint !== true })));
      cursor = page.nextCursor;
    } while (cursor && found.length < 1000);
    return found;
  });
  toolCache.set(mcp.id, { at: Date.now(), tools });
  return tools;
}

export async function callTool(mcp: Mcp, tool: string, args: Record<string, unknown>) {
  const inside = builtIn[mcp.url];
  if (inside) return inside.call(tool, args);
  return withClient(mcp, (client) => client.callTool({ name: tool, arguments: args }, undefined, { timeout: 150_000 }));
}

/** Connects an app. Returns a sign-in link when the app needs one. */
export async function connect(mcp: Mcp): Promise<{ status: "connected"; tools: number } | { status: "sign_in"; url: string }> {
  let signIn: URL | null = null;
  forgetTools(mcp.id);
  try {
    if (!builtIn[mcp.url]) await withClient(mcp, async () => {}, (url) => { signIn = url; });
    const tools = await listTools(mcp);
    run("UPDATE mcps SET status = 'connected' WHERE id = ?", mcp.id);
    return { status: "connected", tools: tools.length };
  } catch (error) {
    const link = signIn as URL | null;
    if (error instanceof UnauthorizedError && link && ["https:", "http:"].includes(link.protocol)) {
      run("UPDATE mcps SET status = 'sign_in' WHERE id = ?", mcp.id);
      return { status: "sign_in", url: link.href };
    }
    throw error;
  }
}

export async function finishSignIn(mcp: Mcp, state: string, code: string) {
  if (!readSecret(mcp).state || readSecret(mcp).state !== state) throw new Error("This sign-in link is no longer valid.");
  patchSecret(mcp, { state: undefined });
  const transport = makeTransport(mcp);
  await transport.finishAuth(code);
  return connect(mcp);
}
