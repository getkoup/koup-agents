import { MetaSpendError } from '@koup-agents/db';

export type ErrorCode = 'ACCESS_DENIED' | 'NOT_FOUND' | 'INVALID' | 'LIMIT' | 'KILL_SWITCH' | 'TOKEN_INVALID';
const CODES: ReadonlySet<string> = new Set(['ACCESS_DENIED', 'NOT_FOUND', 'INVALID', 'LIMIT', 'KILL_SWITCH', 'TOKEN_INVALID']);

export class ToolError extends Error {
  constructor(readonly code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ToolError';
  }
}

/** Maps a thrown value (including Postgres errors raised as P0001 'CODE: text') to a ToolError. */
export function toToolError(err: unknown): ToolError {
  if (err instanceof ToolError) return err;
  if (err instanceof MetaSpendError) return new ToolError('INVALID', err.message, {cause:err});
  const e = err as { code?: string; message?: string } | null;
  const m = /^([A-Z_]+): ([\s\S]*)$/.exec(e?.message ?? '');
  if (e?.code === 'P0001' && m && CODES.has(m[1]!)) return new ToolError(m[1] as ErrorCode, m[2]!, { cause: err });
  if (e?.code === '57014') return new ToolError('LIMIT', 'The query took too long. Narrow the filters or the date range.', { cause: err });
  if (e?.code === '22P02' || e?.code === '22007' || e?.code === '22008' || e?.code === '22003') return new ToolError('INVALID', 'A value has the wrong format.', { cause: err });
  return new ToolError('INVALID', 'The request could not be completed.', { cause: err });
}
