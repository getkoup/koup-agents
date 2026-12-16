/**
 * Read-only questions to the live Koup Platform database.
 * The login itself cannot write. It can see secrets and personal data though, so people never get the login:
 * every allowed table is replaced by a list of its safe columns, and a query that reaches any other table is refused.
 */
import { SQL } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";
import type { AppTool } from "./outbound.ts";

export const DATA_URL = "koup://data";
const MAX_ROWS = 500, MAX_TEXT = 60_000;
const guideDir = join(import.meta.dir, "../data-guide");
const guide = (name: string) => readFileSync(join(guideDir, name), "utf8");

type Column = { name: string; type: string };
const HIDDEN = /^(raw_payload|provider_metrics|checkpoint|form_answers|(last_)?attribution_source|full_name|display_name|(normalized_)?(email|phone|phone_number)|title|description|notes?|evidence|lease_token|publication_lease_token|credential_source|created_by|updated_by)$|error|_cursor$|_quote$|^ai_(summary|reason)$/;
const hidden = (table: string, column: string) => HIDDEN.test(column) || (table === "agency_ghl_opportunity" && column === "name");
export const tables: Record<string, Column[]> = Object.fromEntries(Object.entries((JSON.parse(guide("columns.json")) as { tables: Record<string, Column[]> }).tables)
  .map(([table, columns]) => [table, columns.filter((column) => !hidden(table, column.name)).map(({ name, type }) => ({ name, type }))]));
const safeTables = Object.entries(tables).map(([table, columns]) => `"${table}" AS NOT MATERIALIZED (SELECT ${columns.map((column) => `"${column.name}"`).join(", ")} FROM public."${table}")`).join(",\n");

/** Ways to reach a table by another road: a schema name, system tables, and functions that run SQL given as text. */
const FORBIDDEN = /\bpublic\b|pg_|information_schema|_to_xml|ts_stat|ts_rewrite|dblink|\blo_|loread|lowrite|_config|current_setting|current_query|setval|nextval|u&\s*["']/i;

/** Returns the query with the safe tables in front, or throws with a reason the agent can act on. */
export function safeQuery(input: string) {
  const sql = input.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(sql)) throw new Error("Send one query that starts with SELECT or WITH, without a comment in front.");
  if (sql.length > 20_000) throw new Error("The query is too long.");
  if (sql.includes(";")) throw new Error("Send one query only, without a semicolon inside it.");
  const bad = sql.match(FORBIDDEN);
  if (bad) throw new Error(`"${bad[0]}" is not allowed here. Use plain table names from the tables tool, without a schema.`);
  return `WITH ${safeTables}\nSELECT row_to_json(koup_row)::text AS line FROM (SELECT * FROM (\n${sql}\n) koup_query LIMIT ${MAX_ROWS + 1}) koup_row`;
}

/** Every table a query plan reads, however deep. */
export function tablesInPlan(plan: unknown, found = new Set<string>()) {
  if (Array.isArray(plan)) plan.forEach((part) => tablesInPlan(part, found));
  else if (plan && typeof plan === "object") for (const [key, value] of Object.entries(plan)) {
    if (key === "Relation Name") found.add(String(value)); else tablesInPlan(value, found);
  }
  return found;
}

/** One value from the file with the company's keys. It must never reach an agent, a log or an error message. */
export function companyKey(name: string) {
  try {
    const line = readFileSync(config.liveEnvFile, "utf8").split(/\r?\n/).find((item) => item.startsWith(`${name}=`));
    return line?.slice(line.indexOf("=") + 1).trim().replace(/^(["'])(.*)\1$/, "$2") || null;
  } catch { return null; }
}
let db: SQL | null = null;
export function connection() {
  if (db) return db;
  const url = companyKey("KOUP_LIVE_READONLY_DATABASE_URL");
  if (!url) throw new Error("no login");
  // The login is shared with other tools, and it allows 10 connections. Koup opens up to 7 when it needs them and lets go of them when idle.
  return db = new SQL(url, { max: 7, idleTimeout: 20, connectionTimeout: 15 });
}

async function query(input: string) {
  const sql = safeQuery(input);
  const lines = await connection().begin("read only", async (tx) => {
    await tx.unsafe("SET LOCAL statement_timeout = '30s'; SET LOCAL lock_timeout = '2s'; SET LOCAL timezone = 'UTC'; SET LOCAL search_path = public");
    const plan = (await tx.unsafe(`EXPLAIN (VERBOSE, FORMAT JSON) ${sql}`))[0]["QUERY PLAN"];
    const other = [...tablesInPlan(typeof plan === "string" ? JSON.parse(plan) : plan)].filter((table) => !Object.hasOwn(tables, table));
    if (other.length) throw new Error(`These tables are not available: ${other.join(", ")}.`);
    return (await tx.unsafe(sql)).map((row: { line: string }) => row.line) as string[];
  });
  const rows: string[] = [];
  let size = 0;
  for (const line of lines.slice(0, MAX_ROWS)) { size += line.length; if (size > MAX_TEXT) break; rows.push(line); }
  const cut = rows.length < lines.length;
  return `{"rows":[${rows.join(",\n")}],"row_count":${rows.length}${cut ? ',"cut_off":true,"note":"There are more rows. Do not total these; let the query do the counting."' : ""}}`;
}

const topics = { rules: "rules.md", definitions: "definitions.md", traps: "traps.md", queries: "queries.md", freshness: "freshness.md" } as const;
export const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
export const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });

const tools: AppTool[] = [
  { name: "guide", description: "Read this first. How clients, spend, leads, bookings and revenue are stored and counted so numbers match Koup Platform. Topics: rules (start here), definitions, traps, queries (ready-made SQL), freshness.", inputSchema: object({ topic: { type: "string", enum: Object.keys(topics) } }), changes: false },
  { name: "tables", description: "Tables and their columns. Pass table for one table.", inputSchema: object({ table: { type: "string" } }), changes: false },
  { name: "query", description: `Run one read-only PostgreSQL SELECT on the live Koup data. At most ${MAX_ROWS} rows and 30 seconds. Read the guide first.`, inputSchema: object({ sql: { type: "string" } }, ["sql"]), changes: false },
];

export const koupData = {
  tools,
  async call(name: string, args: Record<string, unknown>) {
    if (name === "guide") {
      const topic = String(args.topic ?? "rules");
      return Object.hasOwn(topics, topic) ? reply(guide(topics[topic as keyof typeof topics])) : reply(`Topics: ${Object.keys(topics).join(", ")}`, true);
    }
    if (name === "tables") {
      const table = args.table ? String(args.table) : null;
      if (table && !Object.hasOwn(tables, table)) return reply(`There is no table "${table}" here.`, true);
      return reply(Object.entries(tables).filter(([item]) => !table || item === table).map(([item, columns]) => `${item}: ${columns.map((column) => table ? `${column.name} (${column.type})` : column.name).join(", ")}`).join("\n"));
    }
    if (name !== "query") return reply("Unknown tool", true);
    try { return reply(await query(String(args.sql ?? ""))); }
    catch (error) {
      const { errno, code, message } = error as { errno?: string; code?: string; message: string };
      // Connection errors can name the server, so only the database's own answers and our own are passed on.
      const known = code === undefined || /^[0-9A-Z]{5}$/.test(String(errno ?? code));
      return reply(known && !/no login|ENOENT/.test(message) ? message.slice(0, 500) : "The Koup database could not be reached right now.", true);
    }
  },
};
