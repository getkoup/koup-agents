import { strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { CONVERSATION_ACCESS_REMOVED } from '@koup-agents/contracts';
import { ApiRequestError } from '@/lib/api';
import { chatLoadError } from './chatLoadError';

const message = (e: unknown) => (e as Error).message;

test('lost client access in your own chat says so; any other refusal never confirms someone else\'s chat', () => {
  const removed = new ApiRequestError(403, 'forbidden', CONVERSATION_ACCESS_REMOVED);
  strictEqual(chatLoadError(removed), removed);
  for (const e of [new ApiRequestError(404, 'not_found', 'No such conversation.'), new ApiRequestError(403, 'forbidden', 'Not allowed.')]) {
    const shown = chatLoadError(e);
    strictEqual((shown as ApiRequestError).status, 403);
    strictEqual(message(shown), 'This chat does not exist, or it belongs to someone else.');
  }
  const failed = new ApiRequestError(500, 'internal', 'Boom');
  strictEqual(chatLoadError(failed), failed);
});
