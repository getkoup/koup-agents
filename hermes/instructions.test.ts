import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_PROFILES } from './agents';
import { instructionsFor, SOUL_STUB, syncInstructions } from './instructions';
import { profileFiles } from './profile-files';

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
  // W4: SOUL.md is the fixed identity stub; the instructions arrive per run in the system prompt.
  expect(read('SOUL.md')).toBe(SOUL_STUB.replace('{{name}}', first.name) + '\n');
  expect(read('SOUL.md')).not.toContain('booking_counts');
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

test('rendered profile files carry the stub SOUL, the web-chat hint, the MCP timeout and each agent\'s max_turns', () => {
  const root = mkdtempSync(join(tmpdir(), 'koup-profile-'));
  for (const agent of AGENT_PROFILES) {
    const dir = join(root, agent.profile);
    mkdirSync(dir);
    for (const [name, text] of Object.entries(profileFiles(agent, { timezone: 'UTC', bunBin: '/bin/bun', repo: '/repo' }))) writeFileSync(join(dir, name), text);
    const soul = readFileSync(join(dir, 'SOUL.md'), 'utf8');
    expect(soul).toBe(`You are ${agent.name}, an agent inside Koup, a marketing agency workspace. Your full instructions arrive in the system prompt for each run.\n`);
    const config = readFileSync(join(dir, 'config.yaml'), 'utf8');
    expect(config).not.toMatch(/\{\{\w+\}\}/);
    expect(config).toContain(`agent: { max_turns: ${agent.maxTurns}, reasoning_effort: "${agent.reasoning}" }`);
    expect(config).toContain('platform_hints:\n  cli:\n    replace: "Your reply is shown in a web chat that renders GitHub-flavoured Markdown, including pipe tables. Do not mention files or paths."\n');
    expect(config).toMatch(/\n  koup:\n(    .*\n)*    timeout: 300\n/);
  }
  // Build plan turn limits: Mira and the Analyst get 24 turns (they were 6 and 14).
  expect(Object.fromEntries(AGENT_PROFILES.filter(a => ['mother', 'account_analyst'].includes(a.agentId)).map(a => [a.agentId, a.maxTurns])))
    .toEqual({ mother: 24, account_analyst: 24 });
  expect(readFileSync(join(root, 'koup-mother', 'config.yaml'), 'utf8')).toContain('agent: { max_turns: 24,');
  // The refresh sees these as current.
  expect(syncInstructions(root)).toEqual({ changed: [], backup: null });
});
