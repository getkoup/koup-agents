// Layered system prompt assembly (build plan 3.3). Owner: W4.
//
// W1 STUB: returns an empty system prompt (so the runner sets no
// HERMES_EPHEMERAL_SYSTEM_PROMPT) and puts the old buildPrompt() text on stdin,
// exactly as before. W4 replaces the body: L0 (KOUP_CORE) … L6
// (KOUP_CORE_REMINDER) in `text`, the user text or brief only in `stdin`, and
// drops `legacy`.
import type { PromptInput, SystemPrompt } from '@koup-agents/contracts';
import type { Q } from '../db.ts';
import { buildPrompt, type PromptCtx } from '../prompt.ts';
import type { Row } from '../util.ts';

export type { PromptInput, SystemPrompt };

export interface AssembleInput extends PromptInput {
  /** W1 only: what the old buildPrompt needs. W4 removes it with prompt.ts. */
  legacy?: { card: Row; ctx: PromptCtx };
}

export interface AssembledPrompt extends SystemPrompt {
  /** What the runner writes to Hermes's stdin. */
  stdin: string;
}

export async function buildSystemPrompt(_q: Q, input: AssembleInput): Promise<AssembledPrompt> {
  const stdin = input.legacy ? buildPrompt(input.legacy.card, input.legacy.ctx) : '';
  return { text: '', layers: [], stdin };
}
