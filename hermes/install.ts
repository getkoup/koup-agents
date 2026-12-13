#!/usr/bin/env bun
// Idempotent installer for the koup-* Hermes profiles (SPEC section 8.1).
//
//   bun hermes/install.ts --check-instructions   list changed Koup profile instructions only
//   bun hermes/install.ts --instructions-only    back up and update only existing Koup instructions
//   bun hermes/install.ts                 create or update the 10 agent profiles + koup-scheduler
//   bun hermes/install.ts --with-cron     also create the two Hermes cron jobs (needs the owner's OK)
//   bun hermes/install.ts --no-park       do not write gateway.parked
//   bun hermes/install.ts --uninstall     delete every koup-* profile
//
// It only touches ~/.hermes/profiles/koup-*. It never edits ~/.hermes/config.yaml and never restarts the gateway.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { instructionsFor, syncInstructions } from './instructions.ts';
import { AGENT_PROFILES, SCHEDULER_PROFILE } from './agents.ts';

const REPO = resolve(dirname(new URL(import.meta.url).pathname), '..');
const HERE = join(REPO, 'hermes');
const args = new Set(process.argv.slice(2));

function loadEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim().startsWith('#')) continue;
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
  return out;
}
const fileEnv = loadEnvFile(join(REPO, '.env'));
const env = (k: string, d: string): string => process.env[k] || fileEnv[k] || d;

const HERMES_BIN = env('HERMES_BIN', join(homedir(), '.local/bin/hermes'));
const BUN_BIN = env('KOUP_BUN_BIN', join(homedir(), '.bun/bin/bun'));
const TIMEZONE = env('KOUP_TIMEZONE', 'Asia/Kolkata');
const SCHEDULER = env('KOUP_SCHEDULER', 'hermes');
const PROFILES_DIR = join(process.env.HERMES_HOME || join(homedir(), '.hermes'), 'profiles');

function hermes(a: string[], timeoutMs = 120_000): { code: number; out: string } {
  const r = Bun.spawnSync([HERMES_BIN, ...a], { stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs });
  return { code: r.exitCode ?? 1, out: `${r.stdout.toString()}${r.stderr.toString()}` };
}

/** Write a file only if the content changed. Returns true if anything changed. */
function writeIfChanged(path: string, content: string, mode?: number): boolean {
  const prev = existsSync(path) ? readFileSync(path, 'utf8') : null;
  let changed = false;
  if (prev !== content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); changed = true; }
  if (mode !== undefined && (statSync(path).mode & 0o777) !== mode) { chmodSync(path, mode); changed = true; }
  return changed;
}

function render(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`template variable ${k} missing`);
    return String(vars[k]);
  });
}

const profileExists = (p: string): boolean => existsSync(join(PROFILES_DIR, p));

function koupProfilesOnDisk(): string[] {
  if (!existsSync(PROFILES_DIR)) return [];
  return readdirSync(PROFILES_DIR).filter((n) => n.startsWith('koup-')).sort();
}

function uninstall(): void {
  for (const p of koupProfilesOnDisk()) {
    const r = hermes(['profile', 'delete', p, '--yes']);
    console.log(`${r.code === 0 ? 'removed' : 'FAILED '} ${p}`);
    if (r.code !== 0) console.log(r.out.trim().split('\n').slice(-3).join('\n'));
  }
}

function ensureProfile(p: string): boolean {
  if (profileExists(p)) return false;
  const r = hermes(['profile', 'create', p, '--no-alias', '--no-skills']);
  if (r.code !== 0 || !profileExists(p)) throw new Error(`profile create ${p} failed: ${r.out.trim().split('\n').slice(-3).join(' | ')}`);
  return true;
}

function stripRunTokenFromEnvFile(p: string): boolean {
  const f = join(PROFILES_DIR, p, '.env');
  if (!existsSync(f)) return false;
  const lines = readFileSync(f, 'utf8').split('\n');
  const kept = lines.filter((l) => !/^\s*(export\s+)?KOUP_RUN_TOKEN\s*=/.test(l));
  if (kept.length === lines.length) return false;
  writeFileSync(f, kept.join('\n'));
  return true;
}

const cronScript = (path: string): string => `#!/usr/bin/env bash
set -euo pipefail
KEY="$(cat "$HOME/.config/koup-agents/cron.key")"
curl -fsS -m 30 -o /dev/null -X POST -H "Authorization: Bearer $KEY" \\
  http://127.0.0.1:4410/api/internal/cron/${path} || echo "koup ${path} call failed"
`;

function install(): void {
  if (!existsSync(HERMES_BIN)) throw new Error(`hermes binary not found at ${HERMES_BIN}`);
  const park = !args.has('--no-park');
  const summary: string[] = [];

  for (const a of AGENT_PROFILES) {
    const created = ensureProfile(a.profile);
    const dir = join(PROFILES_DIR, a.profile);
    const cfg = render(readFileSync(join(HERE, 'config.template.yaml'), 'utf8'), {
      model: a.model, timezone: TIMEZONE, maxTurns: a.maxTurns, reasoning: a.reasoning, bunBin: BUN_BIN, repo: REPO,
    });
    const soul = instructionsFor(a);
    const changed = [
      writeIfChanged(join(dir, 'config.yaml'), cfg),
      writeIfChanged(join(dir, 'SOUL.md'), soul),
      stripRunTokenFromEnvFile(a.profile),
      park ? writeIfChanged(join(dir, 'gateway.parked'), 'koup agent profile: not served by the gateway\n') : false,
    ].some(Boolean);
    summary.push(`${created ? 'created' : changed ? 'updated' : 'ok     '} ${a.profile}`);
  }

  // Scheduler profile: no model use, no tools; it only holds cron jobs (and the two scripts).
  const sCreated = ensureProfile(SCHEDULER_PROFILE);
  const sDir = join(PROFILES_DIR, SCHEDULER_PROFILE);
  const sChanged = [
    writeIfChanged(join(sDir, 'config.yaml'), render(readFileSync(join(HERE, 'config.scheduler.template.yaml'), 'utf8'), { timezone: TIMEZONE })),
    writeIfChanged(join(sDir, 'scripts/koup-daily.sh'), cronScript('daily-run'), 0o700),
    writeIfChanged(join(sDir, 'scripts/koup-watchdog.sh'), cronScript('watchdog'), 0o700),
    stripRunTokenFromEnvFile(SCHEDULER_PROFILE),
  ].some(Boolean);
  summary.push(`${sCreated ? 'created' : sChanged ? 'updated' : 'ok     '} ${SCHEDULER_PROFILE} (scripts only)`);
  console.log(summary.join('\n'));

  if (args.has('--with-cron')) {
    if (SCHEDULER === 'internal') { console.log('KOUP_SCHEDULER=internal: the runtime fires the jobs itself; no Hermes cron jobs created.'); return; }
    const list = hermes(['-p', SCHEDULER_PROFILE, 'cron', 'list']).out;
    const jobs: [string, string, string][] = [
      ['koup-daily-run', '0 7 * * *', 'koup-daily.sh'],
      ['koup-watchdog', '*/15 * * * *', 'koup-watchdog.sh'],
    ];
    for (const [name, cron, script] of jobs) {
      if (list.includes(name)) { console.log(`cron ${name}: exists`); continue; }
      const r = hermes(['-p', SCHEDULER_PROFILE, 'cron', 'create', cron, '--no-agent', '--script', script, '--deliver', 'local', '--name', name]);
      console.log(`cron ${name}: ${r.code === 0 ? 'created' : 'FAILED ' + r.out.trim().split('\n').slice(-2).join(' | ')}`);
    }
  } else {
    console.log('Cron jobs not created (pass --with-cron once the owner agrees to scheduled jobs on the gateway).');
  }
}

if (args.has('--check-instructions') || args.has('--instructions-only')) {
  if (args.size !== 1) throw new Error('Choose a single instruction mode.');
  console.log(syncInstructions(PROFILES_DIR, args.has('--instructions-only')));
} else if (args.has('--uninstall')) uninstall();
else install();
