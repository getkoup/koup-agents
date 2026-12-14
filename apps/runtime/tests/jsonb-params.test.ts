// postgres.js prepares each query, learns that a `${x}::jsonb` parameter is jsonb and serializes the value with
// JSON.stringify. A value that is already a JSON string is therefore encoded twice and stored as a jsonb *string*
// (jsonb_typeof = 'string'). On the eval stack (real PostgreSQL 18) this made POST /rules fail for every named
// calculation (calculation_rule_valid saw a string) and stored learning_proposal.applied as a string, so undo could
// not read it. PGlite, which the other runtime tests use, binds parameters untyped and hides the bug, so this test
// guards the source instead: a stringified value must be cast through text (`::text::jsonb`) or passed with sql.json.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../..');
const DIRS = ['apps/runtime/src', 'packages/mcp/src', 'packages/db/src'];
const DIRECT_CAST = /JSON\.stringify\([^`]*?\)\s*\}::jsonb/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('jsonb parameters', () => {
  test('no JSON string is cast straight to jsonb', () => {
    const hits = DIRS.flatMap(d => files(join(ROOT, d))).flatMap(f =>
      [...readFileSync(f, 'utf8').matchAll(DIRECT_CAST)].map(m => `${relative(ROOT, f)}: ${m[0]}`));
    expect(hits).toEqual([]);
  });
  test('the pattern catches the forms that broke rules and learning', () => {
    const bad = 'values (${JSON.stringify(params)}::jsonb, ${x})\napplied=${JSON.stringify(c.applied)}::jsonb, payload=';
    expect([...bad.matchAll(DIRECT_CAST)].length).toBe(2);
    expect([...'${JSON.stringify(params)}::text::jsonb'.matchAll(DIRECT_CAST)].length).toBe(0);
    expect([...'${params === null ? null : JSON.stringify(params)}::jsonb'.matchAll(DIRECT_CAST)].length).toBe(1);
  });
});
