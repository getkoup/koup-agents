// Versioned prompt revisions (build plan 3.3, 3.6). Owner: W4. Called by the
// prompts API (W4) and by learning approval and undo (W6).
//
// A prompt target is '_shared' or an app.agent id. Each save inserts the next
// version; nothing is ever updated or deleted, so restore is "write a new
// version equal to an old one". The head is app.prompt_head.
import { SHARED_PROMPT_TARGET, type PromptRevision } from '@koup-agents/contracts';
import type { Q } from '../db.ts';
import { HttpError, isoReq, notFound, type Row } from '../util.ts';
import { assertPromptLint } from './lint.ts';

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

/** 409 for a stale base version. The route turns it into a StaleConflict body. */
export class PromptConflict extends HttpError {
  constructor(public currentVersion: number | null) {
    super('conflict', currentVersion === null
      ? 'This prompt has no saved version yet. Reload it before saving.'
      : `This prompt changed since you opened it (now version ${currentVersion}). Reload it before saving.`);
  }
}

// Same shape as the 0019 check, widened by 0020 so custom agent ids fit.
const TARGET_RE = /^[a-z][a-z0-9_]{1,62}$/;
export const isPromptTarget = (t: string) => t === SHARED_PROMPT_TARGET || TARGET_RE.test(t);

export function mapPromptRevision(r: Row): PromptRevision {
  return {
    target: r.target as string, version: Number(r.version), body: r.body as string,
    restoredVersion: r.restored_version == null ? null : Number(r.restored_version),
    sourceProposalId: (r.source_proposal_id ?? null) as string | null, note: (r.note ?? null) as string | null,
    authorId: (r.author_id ?? null) as string | null, createdAt: isoReq(r.created_at),
  };
}

export async function promptHead(q: Q, target: string): Promise<PromptRevision | null> {
  const [r] = await q`select * from app.prompt_head where target = ${target}`;
  return r ? mapPromptRevision(r) : null;
}

export async function promptVersion(q: Q, target: string, version: number): Promise<PromptRevision | null> {
  const [r] = await q`select * from app.prompt_revision where target = ${target} and version = ${version}`;
  return r ? mapPromptRevision(r) : null;
}

export async function promptHistory(q: Q, target: string, limit = 50): Promise<PromptRevision[]> {
  const rows = await q`select * from app.prompt_revision where target = ${target} order by version desc limit ${limit}`;
  return rows.map(mapPromptRevision);
}

/** Lints the body, checks baseVersion against prompt_head, and inserts the next version in the caller's transaction. */
export async function writePromptRevision(tx: Q, input: WritePromptRevision): Promise<PromptRevision> {
  if (!isPromptTarget(input.target)) throw notFound('No such prompt.');
  assertPromptLint(input.body);
  // Serialize writers per target so two saves against the same head cannot both win.
  await tx`select pg_advisory_xact_lock(hashtext(${'koup_agents.prompt.' + input.target}))`;
  const [head] = await tx`select version from app.prompt_head where target = ${input.target}`;
  const current = head ? Number(head.version) : null;
  if (current !== input.baseVersion) throw new PromptConflict(current);
  const [row] = await tx`insert into app.prompt_revision (target, version, body, restored_version, source_proposal_id, note, author_id)
    values (${input.target}, ${(current ?? 0) + 1}, ${input.body}, ${input.restoredVersion ?? null}, ${input.sourceProposalId ?? null},
      ${input.note ?? null}, ${input.authorId}) returning *`;
  return mapPromptRevision(row!);
}
