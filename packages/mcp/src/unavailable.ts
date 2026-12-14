// Structured "unavailable because" results (build plan 3.2). Data gaps become
// { status:'unavailable', because:{code,message,fix?,detail?}, error? }. The
// legacy `error` key stays so existing callers and tests keep working.
// INVALID and TOKEN_INVALID stay plain errors: they are programming or input
// errors, not data gaps.
import type { Because, Unavailable, UnavailableBecause } from '@koup-agents/contracts';
import type { ErrorCode, ToolError } from './errors';

export type { Because, Gap, Unavailable } from '@koup-agents/contracts';

/** ToolError code → Because. Codes not listed stay plain errors. */
export const BECAUSE_FOR_ERROR: Partial<Record<ErrorCode, Because>> = {
  ACCESS_DENIED: 'NOT_PERMITTED',
  NOT_FOUND: 'NOT_FOUND',
  LIMIT: 'LIMIT',
  KILL_SWITCH: 'PAUSED',
};
/** Because → legacy ToolError code, for the compatibility `error` key. */
export const ERROR_FOR_BECAUSE: Partial<Record<Because, ErrorCode>> = {
  NOT_PERMITTED: 'ACCESS_DENIED',
  NOT_FOUND: 'NOT_FOUND',
  LIMIT: 'LIMIT',
  PAUSED: 'KILL_SWITCH',
};

/** Build an Unavailable result. Handlers return it (not throw) for data gaps. */
export function unavailable(code: Because, message: string, extra: Omit<UnavailableBecause, 'code' | 'message'> = {}): Unavailable {
  const legacy = ERROR_FOR_BECAUSE[code];
  return { status: 'unavailable', because: { code, message, ...extra }, ...(legacy ? { error: { code: legacy, message } } : {}) };
}

export function isUnavailable(v: unknown): v is Unavailable {
  return typeof v === 'object' && v !== null && (v as { status?: unknown }).status === 'unavailable'
    && typeof (v as { because?: { code?: unknown } }).because?.code === 'string';
}

/** The JSON body of a failed tool call: Unavailable for data-gap codes, else the plain { error } shape. */
export function errorPayload(e: ToolError): Unavailable | { error: { code: string; message: string } } {
  const because = BECAUSE_FOR_ERROR[e.code];
  const error = { code: e.code, message: e.message };
  return because ? { status: 'unavailable', because: { code: because, message: e.message }, error } : { error };
}

/** Adds the legacy `error` key to a returned Unavailable result when its code has one. Other values pass through. */
export function withLegacyError<T>(result: T): T {
  if (!isUnavailable(result) || result.error) return result;
  const legacy = ERROR_FOR_BECAUSE[result.because.code];
  return legacy ? { ...result, error: { code: legacy, message: result.because.message } } : result;
}
