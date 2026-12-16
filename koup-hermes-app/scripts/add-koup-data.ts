// Adds the read-only Koup Data app, for the owner only. Safe to run again.
import { audit, newId, one, run, seal, type User } from "../src/db.ts";
import { DATA_URL } from "../src/koup-data.ts";

const owner = one<User>("SELECT * FROM users WHERE role = 'owner'")!;
if (!one("SELECT 1 AS found FROM mcps WHERE url = ?", DATA_URL)) {
  const id = newId();
  run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, NULL, 'Koup Data', ?, 0, ?, 'connected', ?)", id, DATA_URL, seal({}), Date.now());
  run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, 0)", id, owner.id);
  audit(owner.id, "company_app_added", { name: "Koup Data" });
  console.log("Added Koup Data for the owner");
}
