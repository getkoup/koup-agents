// "Test this prompt" (build plan 3.6): an Owner tries an unsaved prompt draft on one run before saving it.
//
// The test is an ordinary card that the dispatcher runs like any other, so the run gets the same prompt assembly,
// tools, run token and limits. What makes it a test:
//   * its input carries `prompt_test: { target, body }`, and the dispatcher puts that body in place of the saved
//     shared or agent layer for this run only (buildSystemPrompt `draft`). No prompt revision is written;
//   * it has no conversation and no parent, so it never enters a chat transcript, the context pack,
//     conversation_history, coaching or a later turn's evidence, and propose_learning and ask_specialist refuse it
//     (both are chat only);
//   * app_private.prompt_test_card hides it from every board and card read (card_visible), and require_tool lets
//     its run call read tools only, so a test cannot post, hand off, propose a change or record a finding.
// The dispatcher honours the draft only on a card an active Owner created through this route; anything else that
// carries the key fails without running.
import { SHARED_PROMPT_TARGET, type PromptTestResult } from '@koup-agents/contracts';
import { userClientIds } from '../access.ts';
import { createCard } from '../cards.ts';
import type { Q } from '../db.ts';
import type { Row } from '../util.ts';
import type { PromptDraft } from './assemble.ts';
import { lintPrompt } from './lint.ts';

export const PROMPT_TEST_KEY = 'prompt_test';
export const PROMPT_TEST_TITLE = 'Prompt test';

export async function startPromptTest(q: Q, t: {
  ownerId: string; target: string; agentId: string; body: string; question: string; clientId: string | null;
}): Promise<string> {
  // The same scope a chat turn gets: the chosen client, or every client the Owner can open.
  const scope = t.clientId ? [t.clientId] : await userClientIds(q, t.ownerId);
  return createCard(q, {
    kind: 'question', agentId: t.agentId, clientId: t.clientId, clientScope: scope.length ? scope : null,
    title: PROMPT_TEST_TITLE, origin: 'user', actingUserId: t.ownerId, createdByUserId: t.ownerId, interactive: true,
    input: { text: t.question, [PROMPT_TEST_KEY]: { target: t.target, body: t.body } },
    actor: { kind: 'user', id: t.ownerId },
  });
}

export class PromptTestRefused extends Error {}

/**
 * The draft for this card's run, or undefined for an ordinary card. A card that carries the key but was not started
 * by an active Owner through the route, or whose draft no longer passes lint, is refused: it must never run with the
 * saved prompt in its place, nor with a draft someone else wrote.
 */
export async function promptTestDraft(q: Q, card: Row): Promise<PromptDraft | undefined> {
  const raw = card.input?.[PROMPT_TEST_KEY];
  if (raw === undefined) return;
  const target = raw?.target, body = raw?.body;
  if (typeof target !== 'string' || typeof body !== 'string' || lintPrompt(body).length ||
      (target !== SHARED_PROMPT_TARGET && target !== card.agent_id)) throw new PromptTestRefused();
  const [ok] = await q`select 1 from app.card c join app.app_user u on u.id=c.acting_user_id
    where c.id=${card.id} and app_private.prompt_test_card(c) and c.root_card_id is null
      and c.kind='question' and c.origin='user' and c.interactive and c.created_by_user_id=c.acting_user_id
      and u.active and u.can_kill_switch
      and exists(select from app.card_event e where e.card_id=c.id and e.type='created'
        and e.actor_kind='user' and e.actor_id=c.acting_user_id::text)`;
  if (!ok) throw new PromptTestRefused();
  return { target, body };
}

/** The Owner's own test only. The draft text is dropped from the card once the run has ended. */
export async function promptTestResult(q: Q, ownerId: string, id: string): Promise<PromptTestResult | null> {
  const [c] = await q`select c.id, c.agent_id, c.status, c.output, c.last_error from app.card c
    where c.id=${id} and c.acting_user_id=${ownerId} and app_private.prompt_test_card(c)`;
  if (!c) return null;
  const status = c.status === 'done' ? 'done' : ['failed', 'cancelled'].includes(c.status) ? 'failed' : 'running';
  if (status !== 'running') {
    await q`update app.card set input=input #- '{prompt_test,body}' where id=${id} and input->'prompt_test' ? 'body'`;
  }
  return {
    testId: c.id, agentId: c.agent_id, status,
    answer: status === 'done' ? String(c.output?.text ?? '') || '(no answer)' : null,
    error: status === 'failed' ? String(c.last_error ?? 'The test run did not finish.') : null,
  };
}
