/** A made-up Meta with the tool names of the real one, for testing the rules. It never talks to Meta. */
import type { AppTool } from "./outbound.ts";

export const TEST_META_URL = "practice://meta-ads";
const accounts = [{ id: "act_101", name: "Tint Lab", currency: "USD" }, { id: "act_202", name: "Glow Dental", currency: "USD" }];
const rows: Record<string, any>[] = [
  { id: "9001", level: "campaign", account_id: "act_101", name: "Spring offer", status: "ACTIVE", daily_budget: "5000" },
  { id: "9002", level: "campaign", account_id: "act_202", name: "Always on", status: "PAUSED", daily_budget: "3000" },
];
const text = { type: "string" }, object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const create = { ad_account_id: text, name: text, campaign_id: text, ad_set_id: text, daily_budget: { type: "integer", description: "In cents" }, creative: { type: "object" } };
const tool = (name: string, description: string, inputSchema: unknown, changes = true): AppTool => ({ name, description: `Test data. ${description}`, inputSchema, changes });
const reply = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], isError });

export const testMeta = {
  tools: [
    tool("ads_get_ad_accounts", "List ad accounts.", object({}), false),
    tool("ads_get_ad_entities", "Read campaigns, ad sets and ads.", object({ ad_account_id: text, entity_ids: { type: "array", items: text }, fields: { type: "array", items: text } }), false),
    tool("ads_create_campaign", "Create a paused campaign.", object(create, ["ad_account_id", "name"])),
    tool("ads_create_ad", "Create a paused ad.", object(create, ["ad_account_id", "name"])),
    tool("ads_create_upload_url", "Create a link to send one file to.", object({ ad_account_id: text, file_name: text, mime_type: text, file_size: { type: "integer" } }, ["file_name"])),
    tool("ads_finalize_upload", "Save a sent file in the library.", object({ ad_account_id: text, completion_token: text }, ["ad_account_id", "completion_token"])),
    tool("ads_update_entity", "Change a campaign, ad set or ad.", object({ entity_id: text, name: text, status: text, daily_budget: { type: "integer", description: "In cents" } }, ["entity_id"])),
    tool("ads_activate_entity", "Turn on a campaign, ad set or ad.", object({ entity_id: text }, ["entity_id"])),
    tool("ads_create_custom_audience", "Create an audience.", object({ name: text })),
  ],
  async call(name: string, args: Record<string, any>) {
    if (name === "ads_get_ad_accounts") return reply({ data: accounts });
    if (name === "ads_get_ad_entities") return reply({ data: rows.filter((row) => (!args.entity_ids || args.entity_ids.includes(row.id)) && (!args.ad_account_id || row.account_id.endsWith(args.ad_account_id.replace("act_", "")))) });
    if (name === "ads_create_campaign" || name === "ads_create_ad") { const row = { id: String(9001 + rows.length), level: name.slice(11), account_id: args.ad_account_id, name: args.name, status: "PAUSED", ...(args.daily_budget ? { daily_budget: String(args.daily_budget) } : {}) }; rows.push(row); return reply(row); }
    if (name === "ads_create_upload_url") return reply({ upload_url: "https://upload.example/1", upload_headers: { Authorization: "test" } });
    if (name === "ads_finalize_upload") return args.completion_token === "good" ? reply({ hash: "h1", width: 1080, height: 1080 }) : reply({ error: "Unknown token" }, true);
    const row = rows.find((item) => item.id === args.entity_id);
    if (!row) return reply({ error: "Unknown id" }, true);
    if (name === "ads_activate_entity") row.status = "ACTIVE";
    if (name === "ads_update_entity") for (const key of ["name", "status", "daily_budget"]) if (args[key] !== undefined) row[key] = String(args[key]);
    return reply(row);
  },
};
