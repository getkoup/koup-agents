import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_PROFILES } from './agents';
import { instructionsFor, syncInstructions } from './instructions';

test('preview is read-only, previous instructions survive, and unchanged installs do nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'koup-instructions-'));
  const first = AGENT_PROFILES[0]!;
  const read = (file: string) => readFileSync(join(root, first.profile, file),'utf8');
  for (const agent of AGENT_PROFILES) {
    const dir = join(root, agent.profile);
    mkdirSync(dir);
    writeFileSync(join(dir,'SOUL.md'), agent===first ? 'Previous' : instructionsFor(agent));
  }
  writeFileSync(join(root,first.profile,'config.yaml'),'Previous settings');
  expect(syncInstructions(root)).toEqual({ changed:[first.profile], backup:null });
  expect(read('SOUL.md')).toBe('Previous');
  const saved = syncInstructions(root,true);
  expect(read(saved.backup!)).toBe('Previous');
  expect(read('config.yaml')).toBe('Previous settings');
  expect(read('SOUL.md')).toContain('booking_counts');
  expect(read('SOUL.md')).not.toContain('{{name}}');
  expect(syncInstructions(root,true)).toEqual({ changed:[], backup:null });
});

test('a missing sibling blocks the entire update', () => {
  const root = mkdtempSync(join(tmpdir(), 'koup-instructions-'));
  const first = join(root, AGENT_PROFILES[0]!.profile);
  mkdirSync(first);
  writeFileSync(join(first,'SOUL.md'),'Original');
  expect(() => syncInstructions(root,true)).toThrow();
  expect(readFileSync(join(first,'SOUL.md'),'utf8')).toBe('Original');
});
