// Versioned prompt revisions (build plan 3.3, 3.6). Owner: W4. Called by the
// prompts API (W4) and by learning approval and undo (W6).
//
// W1 STUB: throws until W4 implements it.
import type { PromptRevision } from '@koup-agents/contracts';
import type { Q } from '../db.ts';
import { HttpError } from '../util.ts';

export interface WritePromptRevision {
  /** '_shared' or an app.agent id. */
  target: string;
  body: string;
  /** The head version the edit was made against; null when creating v1. A different head → HttpError 'conflict' (409). */
  baseVersion: number | null;
  authorId: string | null;
  note?: string | null;
  sourceProposalId?: string | null;
  restoredVersion?: number | null;
}

/** Lints the body, checks baseVersion against prompt_head, and inserts the next version in the caller's transaction. */
export async function writePromptRevision(_tx: Q, _input: WritePromptRevision): Promise<PromptRevision> {
  throw new HttpError('internal', 'Prompt revisions are not available yet.');
}
