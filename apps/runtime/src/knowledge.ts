// Knowledge store (build plan 3.1, 3.6). Owner: W5. W4 reads pinned titles
// for prompt layer L4; W6 writes approved proposals through
// writeKnowledgeRevision.
//
// W1 STUBS: no knowledge yet. W5 replaces the bodies.
import type { KnowledgeEntry, KnowledgeKind } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { HttpError } from './util.ts';

export interface WriteKnowledgeRevision {
  /** Omit to create a new entry. */
  entryId?: string;
  /** Required for an update or retire; a different head → HttpError 'conflict' (409). */
  baseVersion?: number | null;
  clientId: string | null;
  title: string;
  body: string;
  kind: KnowledgeKind;
  tags: string[];
  status?: 'active' | 'retired';
  /** 'owner', 'seed', 'code:<path>' or 'learning:<proposal id>'. */
  origin: string;
  authorId: string | null;
  restoredVersion?: number | null;
}

/** Validates, refuses locked entries, checks baseVersion and inserts the next version in the caller's transaction. */
export async function writeKnowledgeRevision(_tx: Q, _input: WriteKnowledgeRevision): Promise<KnowledgeEntry> {
  throw new HttpError('internal', 'Knowledge revisions are not available yet.');
}

/** Prompt layer L4: up to `limit` titles of active entries tagged 'pinned' (agency-wide, plus the client's if given). */
export async function pinnedKnowledgeForPrompt(_q: Q, _clientId: string | null, _limit = 10): Promise<Array<{ id: string; title: string }>> {
  return [];
}
