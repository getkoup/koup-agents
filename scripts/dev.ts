// One-command start: db up/migrate/seed, hermes profiles, then the runtime (127.0.0.1:4410) and the web app (:4400).
//   bun run dev              foreground; Ctrl-C stops runtime and web
//   bun run dev --detach     background (survives the terminal); logs in .run/runtime.log and .run/web.log; `bun run stop` stops it
// Never runs `compose down`. Never prints secrets. Never overwrites .env values that are already set.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const envPath = join(root, '.env');
const runDir = join(root, '.run');
const detach = process.argv.includes('--detach');
mkdirSync(runDir, { recursive: true });

function step(name: string, cmd: string, args: string[]): void {
  console.log(`[dev] ${name}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`[dev] ${name} failed (exit ${r.status})`); process.exit(r.status ?? 1); }
}

if (!existsSync(envPath)) { console.error('[dev] .env is missing. Copy .env.example to .env first.'); process.exit(1); }

// Refuse to start twice: a second runtime would share the card queue.
for (const name of ['runtime', 'web']) {
  const f = join(runDir, `${name}.pid`);
  if (!existsSync(f)) continue;
  const pid = Number(readFileSync(f, 'utf8').trim());
  try { process.kill(-pid, 0); console.error(`[dev] ${name} is already running (process group ${pid}). Run \`bun run stop\` first.`); process.exit(1); } catch { /* stale pid file */ }
}

// Fill blank generated secrets only.
let env = readFileSync(envPath, 'utf8');
const gen: Record<string, number> = { KOUP_SESSION_SECRET: 32, KOUP_DB_SUPERUSER_PASSWORD: 24, KOUP_DB_OWNER_PASSWORD: 24, KOUP_API_DB_PASSWORD: 24, KOUP_MCP_DB_PASSWORD: 24 };
let changed = false;
for (const [k, n] of Object.entries(gen)) {
  const re = new RegExp(`^${k}=\\s*$`, 'm');
  if (re.test(env)) { env = env.replace(re, `${k}=${randomBytes(n).toString('base64url')}`); changed = true; }
}
if (changed) { writeFileSync(envPath, env, { mode: 0o600 }); console.log('[dev] filled blank generated secrets in .env'); }
chmodSync(envPath, 0o600);

// Cron key (outside the repo).
const cronKey = join(homedir(), '.config/koup-agents/cron.key');
if (!existsSync(cronKey)) {
  mkdirSync(dirname(cronKey), { recursive: true, mode: 0o700 });
  writeFileSync(cronKey, randomBytes(32).toString('base64url'), { mode: 0o600 });
  console.log('[dev] created cron key file');
}

step('db:up', 'bun', ['run', 'db:up']);
step('db:migrate', 'bun', ['run', 'db:migrate']);
step('db:seed', 'bun', ['run', 'db:seed']);
step('hermes:install', 'bun', ['run', 'hermes:install']);
// The web runs `next dev` in both modes. `next build` would rewrite apps/web/.next, which another `next start`
// (for example a design preview on 4401) may be serving from the same folder. `next dev` keeps its output in .next/dev.

// Each child gets its own process group so `bun run stop` can end it together with grandchildren (next-server).
const children: { name: string; pid: number }[] = [];
function start(name: string, args: string[]): void {
  const out = detach ? openSync(join(runDir, `${name}.log`), 'a') : 'inherit';
  const p = spawn('bun', ['--env-file=.env', ...args], { cwd: root, stdio: ['ignore', out, out], env: process.env, detached: true });
  writeFileSync(join(runDir, `${name}.pid`), String(p.pid));
  children.push({ name, pid: p.pid! });
  if (detach) p.unref();
  else p.on('exit', (code) => { console.log(`[dev] ${name} exited (${code})`); });
}
start('runtime', ['run', 'runtime']);
start('web', ['run', '--filter', '@koup-agents/web', 'dev']);

async function waitFor(url: string, check: (r: Response) => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (await check(r)) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
const runtimeUp = await waitFor('http://127.0.0.1:4410/api/health', async (r) => r.ok && (await r.json() as { ok: boolean }).ok, 60_000);
const webUp = await waitFor('http://127.0.0.1:4400/login', async (r) => r.ok, 180_000);
console.log(`[dev] runtime ${runtimeUp ? 'healthy' : 'NOT healthy (see /api/health)'} on http://127.0.0.1:4410`);
console.log(`[dev] web ${webUp ? 'up' : 'NOT up'} on http://localhost:4400`);

const stopAll = () => {
  for (const c of children) { try { process.kill(-c.pid, 'SIGTERM'); } catch { /* already gone */ } }
  setTimeout(() => process.exit(0), 1500);
};
if (detach) {
  console.log('[dev] running in the background. Logs: .run/runtime.log, .run/web.log. Stop with `bun run stop`.');
  process.exit(runtimeUp && webUp ? 0 : 1);
}
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
