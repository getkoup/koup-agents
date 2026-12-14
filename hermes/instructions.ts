import { lstatSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AGENT_PROFILES, type ProfileDef } from './agents.ts';

/**
 * SOUL.md is a fixed identity stub (build plan 3.3). Each agent's real instructions are versioned prompts in
 * app.prompt_revision, assembled per run by apps/runtime/src/prompt and passed in HERMES_EPHEMERAL_SYSTEM_PROMPT,
 * so an Owner edit applies on the next run without touching the profile.
 */
export const SOUL_STUB = 'You are {{name}}, an agent inside Koup, a marketing agency workspace. Your full instructions arrive in the system prompt for each run.';

export function instructionsFor(agent: ProfileDef) {
  return SOUL_STUB.replaceAll('{{name}}', agent.name) + '\n';
}

// Restrict a profile refresh to existing instruction files. No CLI, environment,
// credentials, gateway, scheduler, or config changes. Validate all before writing.
export function syncInstructions(profiles: string, apply = false) {
  if (!lstatSync(profiles).isDirectory()) throw new Error('Expected a local Hermes profile directory.');
  const changes = AGENT_PROFILES.flatMap(agent => {
    const dir = join(profiles, agent.profile);
    const file = join(dir, 'SOUL.md');
    if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) throw new Error('Unsafe profile path for ' + agent.profile);
    const before = readFileSync(file);
    const after = instructionsFor(agent);
    return before.equals(Buffer.from(after)) ? [] : [{ profile: agent.profile, file, before, after }];
  });
  const suffix = randomUUID();
  if (apply) {
    for (const {file,before} of changes) writeFileSync(file + '.backup-' + suffix, before, {flag:'wx', mode:0o600});
    for (const {file,before,after,profile} of changes) {
      if (!readFileSync(file).equals(before)) throw new Error('Instructions changed during refresh for ' + profile);
      const temp = file + '.new-' + suffix;
      writeFileSync(temp, after, {flag:'wx', mode:0o600});
      renameSync(temp, file);
    }
  }
  return { changed: changes.map(c=>c.profile), backup: apply && changes.length ? 'SOUL.md.backup-' + suffix : null };
}
