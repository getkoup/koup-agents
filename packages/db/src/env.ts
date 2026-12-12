import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo root = two levels above packages/db/src. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let loaded = false;

/** Load <repo>/.env into process.env without overriding variables that are already set. */
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const file = resolve(repoRoot, '.env');
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined || process.env[key] === '') process.env[key] = value;
  }
}

export function env(name: string, fallback?: string): string {
  loadEnv();
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing environment variable ${name} (see .env.example)`);
}
