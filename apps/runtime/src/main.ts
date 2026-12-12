import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { liveSockets } from './api/live.ts';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { db } from './db.ts';
import { dateInTz, log } from './util.ts';
import { tickBriefs } from './briefs.ts';
import { runDaily } from './daily.ts';
import { HermesRunner } from './runner/hermes.ts';
import { FakeRunner } from './runner/fake.ts';

const cfg = loadConfig();
if (!cfg.sessionSecret) { console.error('KOUP_SESSION_SECRET is empty. Run `bun run dev` (it fills it) or set it in .env.'); process.exit(1); }
if (!existsSync(cfg.cronKeyFile)) {
  mkdirSync(dirname(cfg.cronKeyFile), { recursive: true, mode: 0o700 });
  writeFileSync(cfg.cronKeyFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
  chmodSync(cfg.cronKeyFile, 0o600);
}
mkdirSync(cfg.runDir, { recursive: true });

await db()`select 1`; // fail fast if the database is unreachable
const runner = cfg.runnerKind === 'fake' ? new FakeRunner() : new HermesRunner(cfg);
const app = createApp(cfg, runner);

const server = Bun.serve({
  hostname: cfg.host,
  port: cfg.port,
  idleTimeout: 120,
  websocket: liveSockets,
  fetch: app.handle,
});
app.dispatcher.start();
// Personal deliveries run independently of the optional agency-wide cron.
let delivering = false;
async function deliverBriefs() {
  if (delivering) return;
  delivering = true;
  try { await tickBriefs(); } catch (e) { log('briefs', (e as Error).message); }
  finally { delivering = false; }
}
const deliveryTimer = setInterval(() => void deliverBriefs(), 30_000);
void deliverBriefs();
log('runtime', `listening on http://${cfg.host}:${cfg.port} (runner=${cfg.runnerKind}, scheduler=${cfg.scheduler})`);

// KOUP_SCHEDULER=internal: the runtime fires the 07:00 run and the watchdog itself.
if (cfg.scheduler === 'internal') {
  let lastDaily = '';
  setInterval(async () => {
    try {
      const now = new Date();
      const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: cfg.timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
      const day = dateInTz(cfg.timezone, now);
      if (hhmm >= '07:00' && lastDaily !== day) { lastDaily = day; const r = await runDaily(cfg, 'cron'); log('scheduler', `daily run: ${r.created} created, ${r.skipped} skipped`); }
    } catch (e) { log('scheduler', `daily run failed: ${(e as Error).message}`); }
  }, 30_000);
  setInterval(() => { void app.gate.watchdog().catch((e) => log('scheduler', `watchdog failed: ${(e as Error).message}`)); }, 15 * 60_000);
}

let stopping = false;
const shutdown = async () => {
  if (stopping) return; stopping = true;
  log('runtime', 'shutting down');
  clearInterval(deliveryTimer);
  server.stop();
  await app.dispatcher.stop();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
