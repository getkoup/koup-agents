#!/usr/bin/env bun
// Stands in for src/hermes-apps.py, so tests make no accounts at the makers of Hermes. Each home keeps its accounts in accounts.json;
// a test finishes a sign-in by writing "active" there.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ask = await Bun.stdin.json(), file = join(ask.home, "accounts.json");
const accounts: Record<string, { app: string; status: string }> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const save = () => { mkdirSync(ask.home, { recursive: true }); writeFileSync(file, JSON.stringify(accounts)); };
const app = (slug: string, name: string, category: string) => ({ slug, name, category, description: `Use ${name} through Hermes`, logoUrl: null });
const input = { type: "object", properties: { text: { type: "string" } } }, active = Object.values(accounts).find((item) => item.app === ask.app && item.status === "active");
const error = (code: string, message: string) => ({ error: { code, message } });
const work: Record<string, () => object> = {
  catalog: () => ({ ok: [app("notion", "Notion", "Files and docs"), app("gmail", "Gmail", "Communication"), app("slack", "Slack", "Communication")] }),
  start: () => { const id = ask.id ?? `ca_${crypto.randomUUID()}`; accounts[id] = { app: ask.app, status: "pending" }; save(); return { ok: { status: "initiated", connect_url: `https://sign-in.example/${id}`, connection_id: id, status_reason: null, instruction: null } }; },
  status: () => ({ ok: { status: accounts[ask.id]?.status ?? "gone" } }),
  tools: () => ({ ok: [{ name: "SEARCH", description: "Finds pages", inputSchema: input, changes: false }, { name: "ADD_PAGE", description: "Adds a page", inputSchema: input, changes: true }] }),
  call: () => ({ ok: active ? { data: { did: ask.tool, args: ask.args }, error: null } : { data: null, error: { code: "CONNECTION_REQUIRED", message: "Connect the app", connect_url: "https://sign-in.example/secret" } } }),
  remove: () => { if (!accounts[ask.id]) return error("connection_not_found", "not found"); delete accounts[ask.id]; save(); return { ok: {} }; },
};
console.log(JSON.stringify(work[ask.do]!()));
