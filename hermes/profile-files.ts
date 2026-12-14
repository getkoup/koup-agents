// Rendering of the per-agent profile files, separate from install.ts so tests can
// render them into a temporary directory without running the installer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProfileDef } from './agents.ts';
import { instructionsFor } from './instructions.ts';

export function render(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`template variable ${k} missing`);
    return String(vars[k]);
  });
}

export interface ProfileEnv { timezone: string; bunBin: string; repo: string }

/** config.yaml and SOUL.md for one agent profile. max_turns comes from hermes/agents.ts. */
export function profileFiles(agent: ProfileDef, env: ProfileEnv): { 'config.yaml': string; 'SOUL.md': string } {
  const tpl = readFileSync(join(import.meta.dir, 'config.template.yaml'), 'utf8');
  return {
    'config.yaml': render(tpl, { model: agent.model, timezone: env.timezone, maxTurns: agent.maxTurns, reasoning: agent.reasoning, bunBin: env.bunBin, repo: env.repo }),
    'SOUL.md': instructionsFor(agent),
  };
}
