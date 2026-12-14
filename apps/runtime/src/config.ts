import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const num = (k: string, d: number): number => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
const str = (k: string, d: string): string => (process.env[k] && process.env[k] !== '' ? process.env[k]! : d);
const expandHome = (p: string): string => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

export interface Config {
  repoRoot: string;
  host: string;
  port: number;
  hermesBin: string;
  runDir: string;
  scheduler: 'hermes' | 'internal';
  maxParallel: number;
  maxInteractive: number;
  runTimeoutMs: number;
  /** Per-agent minimum run timeouts in ms (build plan 3.5 step 6): mother from KOUP_MOTHER_RUN_TIMEOUT_MS (480 s). */
  agentRunTimeoutMs: Record<string, number>;
  leaseSeconds: number;
  timezone: string;
  metaGraphVersion: string;
  sessionSecret: string;
  cronKeyFile: string;
  corsOrigins: string[];
  dailyClientLimit: number;
  dailyClientIds: string[] | null;
  hermesHome: string;
  /** Inject the fake runner in tests instead of spawning hermes. */
  runnerKind: 'hermes' | 'fake';
}

export function loadConfig(): Config {
  const runDirRaw = str('KOUP_RUN_DIR', '.run');
  const ids = str('KOUP_DAILY_CLIENT_IDS', '').split(',').map((s) => s.trim()).filter(Boolean);
  const webPort = num('KOUP_WEB_PORT', 4400);
  return {
    repoRoot: REPO_ROOT,
    host: str('KOUP_RUNTIME_HOST', '127.0.0.1'),
    port: num('KOUP_RUNTIME_PORT', 4410),
    hermesBin: str('HERMES_BIN', join(homedir(), '.local/bin/hermes')),
    runDir: runDirRaw.startsWith('/') ? runDirRaw : join(REPO_ROOT, runDirRaw, 'runs'),
    scheduler: str('KOUP_SCHEDULER', 'hermes') === 'internal' ? 'internal' : 'hermes',
    maxParallel: num('KOUP_MAX_PARALLEL_RUNS', 3),
    maxInteractive: num('KOUP_MAX_INTERACTIVE_RUNS', 2),
    runTimeoutMs: num('KOUP_RUN_TIMEOUT_MS', 300_000),
    agentRunTimeoutMs: { mother: num('KOUP_MOTHER_RUN_TIMEOUT_MS', 480_000) },
    leaseSeconds: num('KOUP_LEASE_SECONDS', 90),
    timezone: str('KOUP_TIMEZONE', 'Asia/Kolkata'),
    metaGraphVersion: str('KOUP_META_GRAPH_VERSION', 'v21.0'),
    sessionSecret: str('KOUP_SESSION_SECRET', ''),
    cronKeyFile: expandHome(str('KOUP_CRON_KEY_FILE', '~/.config/koup-agents/cron.key')),
    corsOrigins: [`http://127.0.0.1:${webPort}`, `http://localhost:${webPort}`],
    dailyClientLimit: num('KOUP_DAILY_CLIENT_LIMIT', 3),
    dailyClientIds: ids.length ? ids : null,
    hermesHome: process.env.HERMES_HOME || join(homedir(), '.hermes'),
    runnerKind: process.env.KOUP_RUNNER === 'fake' ? 'fake' : 'hermes',
  };
}
