/**
 * Windsor and GHL as company apps. Both only read. The keys stay here: no agent and no person ever gets one.
 */
import { createDecipheriv } from "node:crypto";
import { companyKey, connection, object, reply } from "./koup-data.ts";
import type { AppTool } from "./outbound.ts";

export const WINDSOR_URL = "koup://windsor", GHL_URL = "koup://ghl";
const MAX_TEXT = 60_000;
/** A problem that an agent may read. Everything else could hold a key or the name of a server. */
class Say extends Error {}
const guarded = async (work: () => Promise<string>, name: string) => {
  try { return reply(await work()); }
  catch (error) {
    if (error instanceof Say) return reply(error.message, true);
    console.error(`${name}: ${(error as Error).name}`);
    return reply((error as Error).name === "TimeoutError" ? `${name} took too long. Ask for fewer days or fewer fields.` : `${name} could not be reached right now.`, true);
  }
};
const cut = (text: string) => text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[Cut off here. Ask for less at once and do not total this.]` : text;
const find = <T extends { client: string }>(rows: T[], wanted: string) => {
  const name = wanted.trim().toLowerCase(), exact = rows.filter((row) => row.client.toLowerCase() === name);
  return exact.length ? exact : rows.filter((row) => row.client.toLowerCase().includes(name));
};
const names = (rows: { client: string }[]) => [...new Set(rows.map((row) => row.client))];
/** Says which clients fit when it is not exactly one. */
function single(rows: { client: string }[], wanted: string) {
  const fit = names(rows);
  if (fit.length !== 1) throw new Say(fit.length ? `More than one client fits "${wanted}": ${fit.join(", ")}. Use the full name.` : `There is no client "${wanted}" here. Call clients to see the names.`);
}

// --- Windsor: spend and results straight from the ad platforms ---
type Account = { client: string; platform: string; connector: string; account: string; id: string };
const accounts = async () => await connection()`SELECT c.name AS client, a.platform, a.connector, a.external_account_name AS account, a.connector_account_id AS id
  FROM agency_source_account a JOIN client c ON c.id = a.client_id WHERE a.connector_account_id IS NOT NULL ORDER BY c.name, a.platform` as Account[];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const windsorTools: AppTool[] = [
  { name: "clients", description: "The clients and their ad accounts in Windsor. Pass client to search.", inputSchema: object({ client: { type: "string" } }), changes: false },
  { name: "read", description: "Live numbers of one client from the ad platforms through Windsor, to check spend and results. It can take up to a minute. Common fields: date, campaign, adset, ad_name, spend, clicks, impressions, conversions. Give dates as YYYY-MM-DD, at most 92 days.", inputSchema: object({ client: { type: "string" }, connector: { type: "string", description: "For example facebook or google_ads, as clients shows it" }, fields: { type: "string", description: "Names with commas between them" }, date_from: { type: "string" }, date_to: { type: "string" } }, ["client", "connector", "fields", "date_from", "date_to"]), changes: false },
];
export const windsor = {
  tools: windsorTools,
  call: (tool: string, args: Record<string, unknown>) => guarded(async () => {
    const rows = await accounts();
    if (tool === "clients") return JSON.stringify((args.client ? find(rows, String(args.client)) : rows).map(({ id: _, ...row }) => row));
    if (tool !== "read") throw new Say("Unknown tool");
    const key = companyKey("WINDSOR_API_KEY");
    if (!key) throw new Say("Windsor has no key here.");
    const client = String(args.client ?? ""), connector = String(args.connector ?? ""), fields = String(args.fields ?? "").replace(/\s/g, ""), from = String(args.date_from ?? ""), to = String(args.date_to ?? "");
    if (!/^[a-z0-9_]+(,[a-z0-9_]+){0,39}$/i.test(fields)) throw new Say("Give 1 to 40 field names with commas between them.");
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!DAY.test(from) || !DAY.test(to) || !(days >= 0 && days <= 92)) throw new Say("Give date_from and date_to as YYYY-MM-DD, at most 92 days apart.");
    const mine = find(rows, client);
    single(mine, client);
    const chosen = mine.filter((row) => row.connector === connector);
    if (!chosen.length) throw new Say(`${mine[0]!.client} has no ${connector} account here. It has: ${[...new Set(mine.map((row) => row.connector))].join(", ")}.`);
    const url = new URL("/all", companyKey("WINDSOR_DATA_BASE_URL") ?? "https://connectors.windsor.ai");
    url.search = new URLSearchParams({ api_key: key, connector, select_accounts: chosen.map((row) => row.id).join(","), fields, date_from: from, date_to: to }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000), redirect: "error" });
    const body = (await response.text()).replaceAll(key, "[key]");
    if (!response.ok) throw new Say(`Windsor refused this (${response.status}): ${body.slice(0, 300)}`);
    const said = JSON.parse(body), found: unknown[] = Array.isArray(said) ? said : said.data ?? [];
    return cut(`{"client":${JSON.stringify(mine[0]!.client)},"accounts":${JSON.stringify(chosen.map((row) => row.account))},"row_count":${found.length},"rows":[${found.map((row) => JSON.stringify(row)).join(",\n")}]}`);
  }, "Windsor"),
};

// --- GHL: leads, talks and bookings straight from each client's account ---
type Token = { client: string; location: string; mapping: string; connection: string; data: string; iv: string; tag: string; valid: boolean };
const tokens = async () => await connection()`SELECT c.name AS client, m.external_location_id AS location, t.mapping_id::text AS mapping, t.connection_id::text AS connection, t.encrypted_access_token AS data,
  t.access_token_iv AS iv, t.access_token_auth_tag AS tag, t.access_token_expires_at > now() AS valid
  FROM agency_ghl_location_token t JOIN agency_integration_mapping m ON m.id = t.mapping_id JOIN client c ON c.id = m.client_id WHERE t.status = 'active' ORDER BY c.name` as Token[];
/** Only the current access. A renewal would break Koup Platform's own sync, so the key for that is never even read. */
function open(row: Token) {
  const key = companyKey("GHL_CREDENTIALS_ENCRYPTION_KEY");
  if (!key) throw new Say("GHL has no key here.");
  const lock = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), Buffer.from(row.iv, "base64"));
  lock.setAAD(Buffer.from(`koup:onboarding:ghl:agency-location:${row.mapping}:${row.connection}:${row.location}:access`)); lock.setAuthTag(Buffer.from(row.tag, "base64"));
  return Buffer.concat([lock.update(Buffer.from(row.data, "base64")), lock.final()]).toString("utf8");
}
const READABLE = /^\/(contacts|conversations|opportunities|calendars|locations|forms|surveys|funnels|payments|invoices|campaigns|workflows)(\/[A-Za-z0-9_-]+)*\/?$/;
const ghlTools: AppTool[] = [
  { name: "clients", description: "The clients whose GHL account can be read now. Pass client to search.", inputSchema: object({ client: { type: "string" } }), changes: false },
  { name: "read", description: "Reads from one client's GHL account (API v2). Only for looking things up. Koup adds the location itself. Paths, for example: /opportunities/pipelines, /opportunities/search?status=open&limit=100, /contacts/{id}, /conversations/search?limit=50, /conversations/{id}/messages, /calendars/, /calendars/events?calendarId=…&startTime=…&endTime=… (milliseconds). To search contacts use path /contacts/search with body, for example {\"pageLimit\":100,\"page\":1,\"query\":\"…\"}.", inputSchema: object({ client: { type: "string" }, path: { type: "string" }, body: { type: "object", description: "Only for /contacts/search" } }, ["client", "path"]), changes: false },
];
export const ghl = {
  tools: ghlTools,
  call: (tool: string, args: Record<string, unknown>) => guarded(async () => {
    const rows = await tokens();
    if (tool === "clients") return JSON.stringify((args.client ? find(rows, String(args.client)) : rows).map((row) => ({ client: row.client, readable: row.valid ? "yes" : "not now, Koup Platform renews it soon" })));
    if (tool !== "read") throw new Say("Unknown tool");
    const client = String(args.client ?? ""), mine = find(rows, client);
    single(mine, client);
    const row = mine.find((one) => one.valid);
    if (!row) throw new Say("The access to this client has run out. Koup Platform renews it by itself, so try again later.");
    const base = companyKey("GHL_API_BASE_URL") ?? "https://services.leadconnectorhq.com", raw = String(args.path ?? ""), url = new URL(raw.startsWith("/") ? `.${raw}` : raw, `${base}/`), search = url.pathname.replace(/\/$/, "") === "/contacts/search";
    if (!raw.startsWith("/") || url.origin !== new URL(base).origin || !READABLE.test(url.pathname)) throw new Say("This path cannot be read here. Use one like those in the description of this tool.");
    // Another client's location in the question is replaced, so an answer never comes from the wrong account.
    const other = url.pathname.match(/^\/locations\/([^/]+)/)?.[1];
    if (url.pathname.startsWith("/locations") && other !== row.location) throw new Say(`Use /locations/${row.location} for this client.`);
    url.searchParams.delete("location_id"); url.searchParams.delete("locationId");
    if (!search && !other) url.searchParams.set(url.pathname.startsWith("/opportunities/search") ? "location_id" : "locationId", row.location);
    const token = open(row), one = /^\/(contacts|opportunities|conversations)\/[A-Za-z0-9]{15,}/.test(url.pathname) || /^\/conversations\/[^/]+\/messages/.test(url.pathname);
    // Asking for one thing by its number does not take a location.
    if (one) url.searchParams.delete("locationId");
    const response = await fetch(url, { method: search ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(45_000), headers: { Authorization: `Bearer ${token}`, Version: "2021-07-28", Accept: "application/json", ...(search ? { "Content-Type": "application/json" } : {}) }, ...(search ? { body: JSON.stringify({ pageLimit: 50, ...(args.body && typeof args.body === "object" ? args.body : {}), locationId: row.location }) } : {}) });
    const body = (await response.text()).replaceAll(token, "[key]");
    if (!response.ok) throw new Say(`GHL refused this (${response.status}): ${body.slice(0, 300)}`);
    return cut(body);
  }, "GHL"),
};
