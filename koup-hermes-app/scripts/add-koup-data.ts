// Adds the read-only apps that are part of Koup, for the owner only: Koup Database, Windsor and GHL. Safe to run again.
import { audit, newId, one, run, seal, type User } from "../src/db.ts";
import { DATA_URL } from "../src/koup-data.ts";
import { GHL_URL, WINDSOR_URL } from "../src/windsor-ghl.ts";

const owner = one<User>("SELECT * FROM users WHERE role = 'owner'")!;
for (const [name, url] of [["Koup Database", DATA_URL], ["Windsor", WINDSOR_URL], ["GHL", GHL_URL]] as const) if (!one("SELECT 1 AS found FROM mcps WHERE url = ?", url)) {
  const id = newId();
  run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, NULL, ?, ?, 0, ?, 'connected', ?)", id, name, url, seal({}), Date.now());
  run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, 0)", id, owner.id);
  audit(owner.id, "company_app_added", { name });
  console.log(`Added ${name} for the owner`);
}
