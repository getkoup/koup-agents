// Stops the runtime and web app started by `bun run dev` (foreground or --detach). Each was started in its own
// process group, so the whole group (bun, next-server, running hermes runs) gets SIGTERM, then SIGKILL after 10 s.
// Never touches Docker (no compose down). Stop the database with `docker compose stop koup-agents-db`.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const runDir = join(resolve(import.meta.dir, '..'), '.run');
const alive = (pgid: number) => { try { process.kill(-pgid, 0); return true; } catch { return false; } };

for (const name of ['runtime', 'web']) {
  const f = join(runDir, `${name}.pid`);
  if (!existsSync(f)) { console.log(`[stop] ${name}: no pid file`); continue; }
  const pid = Number(readFileSync(f, 'utf8').trim());
  if (!alive(pid)) { console.log(`[stop] ${name} (group ${pid}) was not running`); rmSync(f, { force: true }); continue; }
  process.kill(-pid, 'SIGTERM');
  const end = Date.now() + 10_000;
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  if (alive(pid)) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } console.log(`[stop] ${name} (group ${pid}) killed`); }
  else console.log(`[stop] ${name} (group ${pid}) stopped`);
  rmSync(f, { force: true });
}
console.log('[stop] database container left running on purpose (docker compose stop koup-agents-db to stop it).');
