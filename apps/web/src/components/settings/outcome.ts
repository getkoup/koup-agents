import type { PromptLintIssue } from '@koup-agents/contracts';
import { ApiRequestError, errorMessage, lintIssues, staleConflict } from '@/lib/api';

export interface Conflict { message: string; currentVersion: number | null; diff?: string }

/** The result of one write. A stale version, blocking lint and a refusal each get their own state. */
export type Outcome<T> =
  | { ok: true; value: T }
  | { ok: false; kind: 'stale'; conflict: Conflict; message: string }
  | { ok: false; kind: 'lint'; issues: PromptLintIssue[]; message: string }
  | { ok: false; kind: 'forbidden' | 'error'; message: string };

export type Failure = Exclude<Outcome<unknown>, { ok: true }>;

export async function attempt<T>(write: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await write() };
  } catch (e) {
    return failure(e);
  }
}

export function failure(e: unknown): Failure {
  const conflict = staleConflict(e);
  if (conflict) return { ok: false, kind: 'stale', conflict, message: conflict.message };
  const issues = lintIssues(e);
  if (issues.length) return { ok: false, kind: 'lint', issues, message: errorMessage(e) };
  if (e instanceof ApiRequestError && e.status === 403) return { ok: false, kind: 'forbidden', message: e.message || 'Only the Owner can do that.' };
  return { ok: false, kind: 'error', message: errorMessage(e) };
}
