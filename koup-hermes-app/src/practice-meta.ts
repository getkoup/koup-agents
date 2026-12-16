/** A made-up Meta account for testing uploads. It never talks to Meta. */
import type { AppTool } from "./outbound.ts";

export const PRACTICE_URL = "practice://meta";
const campaigns = [
  { id: "p1", client: "Client A", name: "Spring offer", status: "ACTIVE", spend_last_week: 820, spend_this_week: 1140 },
  { id: "p2", client: "Client B", name: "Always on", status: "ACTIVE", spend_last_week: 610, spend_this_week: 605 },
  { id: "p3", client: "Client C", name: "Retargeting", status: "PAUSED", spend_last_week: 240, spend_this_week: 0 },
];
const ads: Record<string, unknown>[] = [];
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });

const tools: AppTool[] = [
  { name: "list_campaigns", description: "Practice data: campaigns with weekly spend in USD.", inputSchema: object({}), changes: false },
  { name: "list_ads", description: "Practice data: ads uploaded during this test.", inputSchema: object({}), changes: false },
  {
    name: "upload_ad", description: "Upload a paused ad to the practice account.", changes: true,
    inputSchema: object({ campaign_id: { type: "string" }, name: { type: "string" }, headline: { type: "string" }, text: { type: "string" } }, ["campaign_id", "name", "headline", "text"]),
  },
];
const reply = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], isError });

export const practiceMeta = {
  tools,
  async call(name: string, args: Record<string, unknown>) {
    if (name === "list_campaigns") return reply({ note: "Practice data, not a real account", currency: "USD", campaigns });
    if (name === "list_ads") return reply({ note: "Practice data, not a real account", ads });
    if (name === "upload_ad") {
      if (!campaigns.some((campaign) => campaign.id === args.campaign_id)) return reply({ error: "Unknown campaign" }, true);
      const ad = { id: `ad${ads.length + 1}`, campaign_id: args.campaign_id, name: args.name, headline: args.headline, text: args.text, status: "PAUSED" };
      ads.push(ad);
      return reply({ uploaded: ad });
    }
    return reply({ error: "Unknown tool" }, true);
  },
};
