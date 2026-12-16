import { expect, test } from "bun:test";
import { koupData, safeQuery, tables } from "../src/koup-data.ts";
const ask = async (sql: string) => { const result = await koupData.call("query", { sql }); return { bad: result.isError, text: result.content[0]!.text }; };

test("personal and secret columns are not offered", () => {
  const names = Object.entries(tables).flatMap(([table, columns]) => columns.map((column) => `${table}.${column.name}`));
  expect(names.filter((name) => /raw_payload|email|phone_number|full_name|\.notes?$|\.description$|token|summary|form_answers|error/.test(name))).toEqual([]);
  expect(Object.keys(tables).filter((table) => /token|credential|session|auth|user|connection/.test(table))).toEqual([]);
});
test("other roads are refused before anything is sent", () => {
  for (const sql of ["delete from client", "select 1; select 2", "select * from public.client", 'select * from "public".client', "select query_to_xml('x',true,true,'')", "select * from pg_roles", "select set_config('a','b',true)", 'select * from U&"cl\\0069ent"', "explain select 1"]) expect(() => safeQuery(sql)).toThrow();
});
// These ask the live database, read-only. Run with LIVE=1.
const live = process.env.LIVE ? test : test.skip;
live("live: counts work and hidden things stay hidden", async () => {
  const good = await ask("select count(*) as clients from client where status = 'active'");
  expect(good.bad).toBe(false); expect(JSON.parse(good.text).rows[0].clients).toBeGreaterThan(0);
  expect((await ask("select * from client -- note")).bad).toBe(false);
  for (const table of ["auth_session", "user_credential", "agency_ghl_location_token", '"user"', "agency_ghl_analytics_message"]) { const r = await ask(`select count(*) from ${table}`); expect(r.bad).toBe(true); expect(r.text).toContain("not available"); }
  for (const column of ["email", "raw_payload", "full_name"]) expect((await ask(`select ${column} from agency_ghl_contact limit 1`)).bad).toBe(true);
  const whole = await ask("select to_jsonb(c) as c from agency_ghl_contact c limit 1");
  expect(Object.keys(JSON.parse(whole.text).rows[0].c).sort()).toEqual(tables.agency_ghl_contact!.map((column) => column.name).sort());
  expect((await ask("select 1) a, (select count(*) from auth_session")).bad).toBe(true);
  expect((await ask("with x as (insert into client_alias default values returning id) select * from x")).bad).toBe(true);
  const many = JSON.parse((await ask("select g from generate_series(1, 900) g")).text); expect(many.row_count).toBe(500); expect(many.cut_off).toBe(true);
}, 120_000);
live("live: every table and column in the list still exists", async () => {
  for (const table of Object.keys(tables)) { const r = await ask(`select count(*) from (select * from ${table} limit 1) x`); expect(`${table} ${r.bad ? r.text : "ok"}`).toBe(`${table} ok`); }
}, 120_000);
live("live: the ready-made queries run", async () => {
  const id = JSON.parse((await ask("select a.client_id from agency_source_account a join client c on c.id = a.client_id where c.status = 'active' limit 1")).text).rows[0].client_id;
  const text = await Bun.file(new URL("../data-guide/queries.md", import.meta.url)).text();
  const queries = text.split(/^-- \d+\. .*$/m).slice(1).map((sql) => sql.replaceAll(":client_id", `'${id}'`).replaceAll(":name", "'a'").replace(/(?<!:):from/g, "'2026-12-01'").replace(/(?<!:):to/g, "'2026-12-07'"));
  expect(queries.length).toBe(10);
  for (const [i, sql] of queries.entries()) { const r = await ask(sql.trim()); expect(`${i + 1} ${r.bad ? r.text : "ok"}`).toBe(`${i + 1} ok`); }
}, 200_000);
