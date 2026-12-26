import { all, audit, one, run, type Mcp, type User } from "./db.ts";
import { callTool, listTools, type AppTool } from "./outbound.ts";
import { TEST_META_URL } from "./test-meta.ts";

/** What can be given to a person or an agent. Changes show a card first, unless `auto` is on: then everything they were given works without one. */
export const ACTIONS = [
  { id: "read", label: "Read", note: "Accounts, ads and results" },
  { id: "upload", label: "Upload", note: "New ads, ad sets and campaigns. They start paused" },
  { id: "edit", label: "Edit", note: "Change or pause what is there" },
  { id: "on", label: "Turn on", note: "Start an ad. This spends money" },
  { id: "raise", label: "Raise budget", note: "Up to their maximum" },
  { id: "lower", label: "Lower budget", note: "" },
] as const;
export type Action = (typeof ACTIONS)[number]["id"];
export const LATER = ["Audiences", "Boosting posts", "A/B tests", "Product catalogs"];
/** A picture or video goes to Meta in two steps: a link to send the file to, and then saving it in the library of an ad account. The link alone changes nothing in the account, so only saving has a card. */
const SEND = "ads_create_upload_url", SAVE = "ads_finalize_upload";
const UPLOADS = ["ads_create_campaign", "ads_create_ad_set", "ads_create_ad", "ads_create_creative", SEND, SAVE], UPDATE = "ads_update_entity", TURN_ON = "ads_activate_entity", FIND = "ads_get_ad_entities", ACCOUNTS = "ads_get_ad_accounts";
/** These count as changes even if Meta's server says they only read. */
const WRITES = [...UPLOADS, UPDATE, TURN_ON], LATER_TOOLS: [RegExp, string][] = [[/audience/, "Audiences"], [/boost/, "Boosting posts"], [/experiment|abtest|lift/, "A/B tests"], [/catalog/, "Product catalogs"]];

export function isMetaUrl(url: string) {
  if (url === TEST_META_URL) return true;
  try { return /(^|\.)(facebook|meta)\.com$/.test(new URL(url).hostname.replace(/\.$/, "")); } catch { return false; }
}
export const isMeta = (mcp: Pick<Mcp, "url" | "owner_id">) => mcp.owner_id === null && isMetaUrl(mcp.url);

/** The files each person or agent got a link for in the last hour. Meta's answer after the upload does not say which file it is, so the card names them. */
const sent = new Map<string, { name: string; at: number }[]>();
const sentKey = (user: User, mcp: Mcp, account: string) => `${user.id} ${mcp.id} ${account}`, recent = (key: string) => (sent.get(key) ?? []).filter((file) => Date.now() - file.at < 3_600_000);
export function noteSent(user: User, mcp: Mcp, input: Record<string, unknown>) {
  const key = sentKey(user, mcp, bare(input.ad_account_id));
  sent.set(key, [...recent(key), { name: String(input.file_name ?? "").replace(/\s+/g, " ").slice(0, 120) || "a file without a name", at: Date.now() }]);
}

export type Rule = { actions: Action[]; max: number | null; /** Without a list: all accounts. */ accounts: string[] | null; /** Without a card. */ auto: boolean };
export function ruleFor(userId: string, mcpId: string): Rule {
  const row = one<{ actions: string; max_budget: number | null; accounts: string | null; auto: number }>("SELECT * FROM meta_rules WHERE mcp_id = ? AND user_id = ?", mcpId, userId);
  return row ? { actions: JSON.parse(row.actions), max: row.max_budget, accounts: row.accounts ? JSON.parse(row.accounts) : null, auto: Boolean(row.auto) } : { actions: [], max: null, accounts: null, auto: false };
}
export const setRule = (userId: string, mcpId: string, { actions, max, accounts, auto }: Rule) =>
  run("INSERT INTO meta_rules (mcp_id, user_id, actions, max_budget, accounts, auto) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET actions = excluded.actions, max_budget = excluded.max_budget, accounts = excluded.accounts, auto = excluded.auto", mcpId, userId, JSON.stringify(actions), max, accounts && JSON.stringify(accounts), Number(auto));
/** In the words every other app uses: 0 no changes, 1 with a card, 2 by itself. */
export function metaAccess(userId: string, mcp: Mcp) {
  const { actions, auto } = ruleFor(userId, mcp.id);
  return mcp.off || !actions.length ? { can_use: 0, can_change: 0 } : { can_use: 1, can_change: actions.some((action) => action !== "read") ? auto ? 2 : 1 : 0 };
}

const isWrite = (tool: AppTool) => tool.changes || WRITES.includes(tool.name);
/** The tools this person or agent could use at all. */
export function metaTools(userId: string, mcp: Mcp, tools: AppTool[]) {
  const has = (...wanted: Action[]) => wanted.some((action) => ruleFor(userId, mcp.id).actions.includes(action));
  return tools.filter((tool) => !isWrite(tool) ? has("read") : UPLOADS.includes(tool.name) ? has("upload") : tool.name === UPDATE ? has("edit", "on", "raise", "lower") : tool.name === TURN_ON && has("on")).map((tool) => ({ ...tool, changes: isWrite(tool) }));
}

const parse = (value: unknown) => { if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value; try { return JSON.parse(value) as unknown; } catch { return value; } };
/** Every name and value inside the input, also from JSON written as text and from lists of { field, value }. */
function pairs(input: unknown): [string, unknown][] {
  const value = parse(input);
  if (Array.isArray(value)) return value.flatMap(pairs);
  if (!value || typeof value !== "object") return [];
  const named = Object.entries(value).find(([key, item]) => /^(field|name|key)$/i.test(key) && typeof item === "string")?.[1] as string | undefined, entry = "value" in value && named ? [[named.toLowerCase(), parse(value.value)] as [string, unknown]] : [];
  return [...entry, ...Object.entries(value).flatMap(([key, item]) => [[key.toLowerCase(), parse(item)] as [string, unknown], ...pairs(item)])];
}
const objects = (input: unknown): Record<string, any>[] => { const value = parse(input); return Array.isArray(value) ? value.flatMap(objects) : value && typeof value === "object" ? [value as Record<string, any>, ...Object.values(value).flatMap(objects)] : []; };
const list = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((item) => ["string", "number"].includes(typeof item)).flatMap((item) => String(item).split(",")).map((item) => item.trim()).filter(Boolean);
const bare = (id: unknown) => String(id).replace(/^act_/, "");
const ACCOUNT = /account(_?ids?)?$/, ENTITY = /^(id|ids|(.*_)?(entity|campaign|ad_?set|ad|object)_?ids?)$/;

type Account = { id: string; name: string; currency: string };
const kept = new Map<string, { at: number; accounts: Account[] }>();
export const forgetAccounts = (mcpId: string) => kept.delete(mcpId);
const found = (result: unknown) => ((result as { content?: { text?: string }[] }).content ?? []).flatMap((part) => objects(part.text));
export async function metaAccounts(mcp: Mcp): Promise<Account[]> {
  const known = kept.get(mcp.id);
  if (known && Date.now() - known.at < 300_000) return known.accounts;
  const result = await callTool(mcp, ACCOUNTS, {}) as { isError?: boolean; content?: { text?: string }[] };
  if (result.isError) throw new Error(result.content?.map((part) => part.text ?? "").join(" ").slice(0, 300) || "Meta gave no accounts.");
  const rows = found(result).filter((item) => (item.account_id ?? item.ad_account_id ?? item.id) && (item.name || item.account_name || item.ad_account_name));
  const accounts = [...new Map(rows.map((item) => { const id = bare(item.account_id ?? item.ad_account_id ?? item.id); return [id, { id, name: String(item.name ?? item.account_name ?? item.ad_account_name), currency: String(item.currency ?? "") }]; })).values()];
  kept.set(mcp.id, { at: Date.now(), accounts });
  return accounts;
}

type Entity = { id: string; name: string | null; account: string | null; daily: number | null };
/** Asks Meta how one campaign, ad set or ad is right now. Meta does not publish the input of this tool, so it is filled in from what the tool says about itself. */
async function readEntity(mcp: Mcp, id: string, account: string | null): Promise<Entity | null> {
  const tool = (await listTools(mcp)).find((item) => item.name === FIND), shape = (tool?.inputSchema as any)?.properties as Record<string, any> | undefined;
  if (!tool || !shape) return null;
  const args: Record<string, unknown> = {}, isList = (value: any) => value?.type === "array" || value?.anyOf?.some((item: any) => item.type === "array");
  for (const [key, value] of Object.entries(shape)) {
    const low = key.toLowerCase();
    if (ACCOUNT.test(low)) { if (account) args[key] = isList(value) ? [account] : account; }
    else if (/^(entity_?|object_?)?ids?$/.test(low)) args[key] = isList(value) ? [id] : id;
    else if (low === "fields" && isList(value)) args[key] = ["id", "name", "account_id", "daily_budget", "status"];
  }
  if (!Object.values(args).some((value) => list(value).includes(id))) return null;
  const result = await callTool(mcp, FIND, args) as { isError?: boolean };
  const row = result.isError ? null : found(result).find((item) => String(item.id ?? item.entity_id ?? "") === id);
  return row ? { id, name: row.name ? String(row.name) : null, account: row.account_id || row.ad_account_id ? bare(row.account_id ?? row.ad_account_id) : null, daily: Number(row.daily_budget) > 0 ? Number(row.daily_budget) : null } : null;
}

const WHOLE = ["JPY", "KRW", "VND", "CLP", "COP", "CRC", "HUF", "ISK", "IDR", "PYG", "TWD"];
/** Meta normally counts money in cents. If the tool itself says something else, that is used. */
function centsIn(tool: AppTool, currency: string) {
  const about = JSON.stringify(tool.inputSchema ?? {}).match(/daily_budget[^}]*/i)?.[0] ?? "";
  if (/cent|minor|smallest/i.test(about)) return WHOLE.includes(currency) ? 1 : 100;
  return WHOLE.includes(currency) || /whole|major|dollars/i.test(about) ? 1 : 100;
}

/** This line changes with every other budget, also when nothing about this change is different. */
const TOGETHER = "All their daily budgets together", FILE = "File: ";
/** Whether a card still says what Meta would do now. The maximum itself is checked again anyway. */
export const sameCard = (now: string[], shown: unknown) => { const main = (lines: unknown) => JSON.stringify(Array.isArray(lines) ? lines.filter((line) => ![TOGETHER, FILE].some((start) => String(line).startsWith(start))) : lines); return main(now) === main(shown); };
export type Check = {
  /** Why it may not happen. Without this it may. */ no?: string; read?: boolean; /** Allowed without a card, because it changes nothing yet. */ quiet?: boolean; action: string; client: string | null; target: string | null; /** What the card says, in plain words. */ say: string[];
  budget?: { entity: string | null; daily: number; raises: boolean };
};
/** Decides about one request to Meta. Nothing that is not understood gets through. */
export async function checkMeta(user: User, mcp: Mcp, tool: AppTool, input: Record<string, unknown>): Promise<Check> {
  const rule = ruleFor(user.id, mcp.id), all = pairs(input), check: Check = { action: "read", client: null, target: null, say: [], read: !isWrite(tool) };
  const no = (why: string): Check => ({ ...check, no: why }), may = (action: Action) => rule.actions.includes(action), label = (action: Action) => ACTIONS.find((item) => item.id === action)!.label.toLowerCase();
  if (mcp.off) return no("Meta is switched off.");
  if (!rule.actions.length) return no("This person or agent has no access to Meta.");
  const given = [...new Set(all.filter(([key]) => ACCOUNT.test(key)).flatMap(([, value]) => list(value)).map(bare))];
  const foreign = (id: string) => rule.accounts && !rule.accounts.includes(id);
  if (check.read) {
    if (!may("read")) return no("This person or agent is not allowed to read in Meta.");
    if (given.some(foreign)) return no("This person or agent may not use this ad account.");
    if (rule.accounts && !given.length && tool.name !== ACCOUNTS) return no(`Name the ad account. This person or agent may only use: ${rule.accounts.join(", ")}.`);
    return check;
  }
  if (!WRITES.includes(tool.name)) return { ...no(`${LATER_TOOLS.find(([name]) => name.test(tool.name))?.[1] ?? "This"} is not switched on in Koup yet.`), action: "other" };

  const needs = new Set<Action>(), upload = UPLOADS.includes(tool.name);
  check.action = upload ? "upload" : tool.name === TURN_ON ? "on" : "edit";
  if (upload) needs.add("upload");
  if (tool.name === TURN_ON || all.some(([key, value]) => /status$/.test(key) && /^\s*active\s*$/i.test(String(value)))) needs.add("on");
  const money = all.filter(([key, value]) => /budget|spend_cap/.test(key) && value !== null && value !== "" && typeof value !== "boolean"), daily = [...new Set(money.filter(([key]) => key === "daily_budget").map(([, value]) => Number(value)))];
  if (money.some(([key]) => key !== "daily_budget")) return no("Koup can only check one normal daily budget (daily_budget). Other kinds of budget are blocked.");
  if (daily.length > 1 || daily.some((value) => !Number.isFinite(value) || value <= 0)) return no("Give one daily_budget, as a number above zero.");

  const ids = [...new Set(all.filter(([key]) => ENTITY.test(key) && !ACCOUNT.test(key)).flatMap(([, value]) => list(value)).map(String))];
  if (!upload && !ids.length) return no("Say which campaign, ad set or ad this is about, with its id.");
  if (!upload && ids.length > 1) return no("Change one campaign, ad set or ad at a time, so the person can check each one.");
  if (upload && (rule.accounts || tool.name === SEND || tool.name === SAVE) && !given.length) return no("Name the ad account.");
  if ((tool.name === SEND || tool.name === SAVE) && given.length > 1) return no("Name one ad account.");
  // A new ad only needs its parents read when this person may not use every account.
  let account = given[0] ?? null, current: Entity | null = null;
  if (!upload || rule.accounts) for (const id of ids.slice(0, 6)) {
    const entity = await readEntity(mcp, id, account).catch((error) => { console.warn(`meta read of ${id}: ${(error as Error).message}`); return null; });
    if (!upload) current = entity;
    if (rule.accounts && (!entity?.account || foreign(entity.account))) return no(entity?.account ? "This person or agent may not use this ad account." : "Koup could not read from Meta which ad account this belongs to, so it was blocked.");
    if (entity?.account) account = entity.account;
  }
  if (given.some(foreign)) return no("This person or agent may not use this ad account.");
  const about = account ? (await metaAccounts(mcp).catch(() => [])).find((item) => item.id === account) : undefined, per = centsIn(tool, about?.currency ?? "");
  const show = (value: number) => `${(value / per).toLocaleString("en-US", { minimumFractionDigits: per === 1 ? 0 : 2, maximumFractionDigits: 2 })}${about?.currency ? ` ${about.currency}` : ""}`;
  check.client = about?.name ?? account;
  check.target = current?.name ?? (upload ? String(input.name ?? "") || null : ids[0] ?? null);
  if (check.client) check.say.push(`Ad account: ${check.client}`);
  if (current?.name) check.say.push(`For: ${current.name}`);

  if (tool.name === SEND) check.quiet = true;
  if (tool.name === SAVE) {
    const names = [...new Set(recent(sentKey(user, mcp, given[0]!)).map((file) => file.name))];
    check.target = names.length === 1 ? names[0]! : null;
    check.say.push(`${FILE}${!names.length ? "Koup does not know its name" : names.length === 1 ? names[0] : `one of ${names.join(", ")}`}`, "It is saved in the library of the ad account. This makes or starts no ad.");
  }

  if (daily.length) {
    const next = daily[0]!, old = upload ? null : current?.daily ?? null;
    if (!upload && !current) return no("Koup could not read the current budget from Meta, so it did not change it.");
    const raises = !upload && (old === null || next > old), lowers = !upload && old !== null && next < old;
    if (raises) { needs.add("raise"); check.action = "raise"; } else if (lowers) { needs.add("lower"); check.action = "lower"; }
    check.budget = { entity: upload ? null : ids[0]!, daily: next, raises: raises || upload };
    if (raises || upload) {
      const used = one<{ sum: number | null }>("SELECT SUM(daily) AS sum FROM meta_budgets WHERE mcp_id = ? AND user_id = ? AND entity_id <> ?", mcp.id, user.id, check.budget.entity ?? "")?.sum ?? 0;
      if (rule.max !== null && (used + next) / per > rule.max) return no(`This is over the maximum. Their daily budgets would be ${show(used + next)} together, and ${rule.max.toLocaleString("en-US")} a day is allowed.`);
      check.say.push(`${TOGETHER}: ${show(used + next)}${rule.max === null ? "" : ` of ${rule.max.toLocaleString("en-US")}`}`);
    }
    check.say.push(old === null ? `Daily budget: ${show(next)}` : `Daily budget: ${show(old)} → ${show(next)}`);
  }
  if (needs.has("on")) { if (check.action === "edit") check.action = "on"; check.say.push("This turns it on, so it starts spending money.");
    if (!daily.length) check.say.push(current?.daily ? `Its daily budget now: ${show(current.daily)}` : "Koup cannot see its daily budget here. It may be set on the campaign or the ad set."); }
  // Changing only the budget or only turning it on does not need "edit" too.
  const other = Object.keys(input).filter((key) => !/status$|^daily_budget$/.test(key.toLowerCase()) && !ENTITY.test(key.toLowerCase()) && !ACCOUNT.test(key.toLowerCase()) && !/^(entity_|object_)?(type|level)$/.test(key.toLowerCase())).flatMap((key) => { const inside = pairs(input[key]); return inside.length ? inside.map(([name]) => name) : [key.toLowerCase()]; }).filter((key) => !/^(field|name|key|value|daily_budget|.*status)$/.test(key) || key === "name" && "name" in input);
  const hidden = all.some(([key, value]) => key === "name" && typeof value === "string" && !/^(daily_budget|.*status)$/i.test(value)), paused = all.some(([key, value]) => /status$/.test(key) && !/^\s*active\s*$/i.test(String(value)));
  if (tool.name === UPDATE && (other.length || hidden || paused || !needs.size)) needs.add("edit");
  const missing = [...needs].filter((action) => !may(action));
  if (missing.length) return no(`This person or agent is not allowed this in Meta: ${missing.map(label).join(", ")}.`);
  return check;
}

/** Remembers a budget after Meta took it, so the maximum counts it. */
export function keepBudget(user: User, mcp: Mcp, check: Check, result: unknown) {
  if (!check.budget) return;
  const entity = check.budget.entity ?? found(result).map((item) => item.id ?? item.campaign_id ?? item.ad_set_id ?? item.adset_id ?? item.entity_id).find(Boolean) ?? `unknown-${crypto.randomUUID()}`;
  if (check.budget.raises) run("INSERT INTO meta_budgets (mcp_id, entity_id, user_id, daily) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET user_id = excluded.user_id, daily = excluded.daily", mcp.id, String(entity), user.id, check.budget.daily);
  else run("UPDATE meta_budgets SET daily = ? WHERE mcp_id = ? AND entity_id = ?", check.budget.daily, mcp.id, String(entity));
}
/** Someone who may use only some accounts does not see the names of the others. */
export function hideAccounts<T>(user: User, mcp: Mcp, tool: string, result: T): T {
  const { accounts } = ruleFor(user.id, mcp.id), content = (result as any)?.content;
  if (!accounts || tool !== ACCOUNTS || !Array.isArray(content)) return result;
  const keep = (value: any): any => Array.isArray(value) ? value.filter((item) => { const id = item?.account_id ?? item?.ad_account_id ?? item?.id; return id === undefined || accounts.includes(bare(id)); }).map(keep) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, keep(item)])) : value;
  return { isError: (result as any).isError, content: content.map((part: any) => { const value = parse(part.text); return typeof value === "string" ? { type: "text", text: `You may use these ad accounts: ${accounts.join(", ")}.` } : { type: "text", text: JSON.stringify(keep(value)) }; }) } as T;
}

/** One change at a time for each Meta login, so two quick clicks cannot both fit under the same maximum. */
const turns = new Map<string, Promise<unknown>>();
export function inTurn<T>(mcpId: string, work: () => Promise<T>): Promise<T> {
  const next = (turns.get(mcpId) ?? Promise.resolve()).then(work, work);
  turns.set(mcpId, next.catch(() => {}));
  return next;
}

export const metaApp = () => all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY created_at").find(isMeta) ?? null;
export function switchMeta(owner: User, mcp: Mcp, on: boolean) { run("UPDATE mcps SET off = ? WHERE id = ?", Number(!on), mcp.id); audit(owner.id, "meta_switched", { on }); }
