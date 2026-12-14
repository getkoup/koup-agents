import { CONVERSATION_ACCESS_REMOVED } from '@koup-agents/contracts';
import { ApiRequestError } from '@/lib/api';
/**
 * What a failed chat load shows. Lost access to a client in your own chat says
 * so (the server sends no content); anything else refused reads as "does not
 * exist, or someone else's", so it never confirms another person's chat.
 */
export function chatLoadError(error: unknown): unknown {
  if (!(error instanceof ApiRequestError)) return error;
  if (error.status === 403 && error.message === CONVERSATION_ACCESS_REMOVED) return error;
  if (error.status === 403 || error.status === 404) return new ApiRequestError(403, 'forbidden', 'This chat does not exist, or it belongs to someone else.');
  return error;
}
