// The conversation context pack (build plan 3.4, W2): what each chat run gets as prefill.
import { beforeAll, describe, expect, test } from 'bun:test';
import { HIDDEN_ANSWER_TEXT, type PrefillMessage } from '@koup-agents/contracts';
import { buildContextPack, MESSAGE_MAX, omittedNote, packTurns, toTurns } from '../src/context/pack';
import { EVIDENCE_LINE_MAX, evidenceFooter, evidenceLine, type EvidenceRow } from '../src/context/evidence';
import type { Row } from '../src/util';
import { evidence } from './pack-helpers';
import { reportFixture } from './report-fixture';

const { q, user, other, client, second } = reportFixture();
const period = { from: '2026-12-09', to: '2026-12-11' };

beforeAll(async () => {
  await q`insert into app.agent_tool values ('mother','route_to_agent') on conflict do nothing`;
  await q`update app.client_roster set name='Mango Hand Car Wash' where client_id=${client}`;
});

let tick = Date.UTC(2026, 11, 12);
const at = () => new Date(tick++);

async function conversation(owner = user) {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${owner},'Chat')`;
  return id;
}

async function ask(chat: string, text: string, agent = 'account_analyst', scope: string[] = [client], actor = user) {
  const message = crypto.randomUUID(), sent = at();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${actor},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,input,interactive,created_at)
    values ('question',${agent},'Fixture','user',${actor},${scope.length === 1 ? scope[0]! : null},${scope}::uuid[],
      ${chat},${JSON.stringify({ messageId: message, text })}::jsonb,true,${sent}) returning *`;
  return card!;
}

async function child(parent: Row, agent: string) {
  const input = { messageId: parent.input.messageId, intent: 'ask', text: 'Check details' };
  const [card] = await q`select app_private.spawn_card(${parent.id},${agent},'question',${client},'Check details',
    ${JSON.stringify(input)}::jsonb,'user',array[${client}]::uuid[],true,${parent.conversation_id},null,'agent',${parent.agent_id}) as id`;
  return (await q`select * from app.card where id=${card!.id}`)[0]!;
}

async function answer(card: Row, reply: string, visibility: 'chat' | 'internal' = 'chat') {
  const run = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status,started_at)
    values (${run},${card.id},${card.agent_id},'fixture','fixture','succeeded',${at()})`;
  await q`update app.card set status='done' where id=${card.id}`;
  await q`insert into app.message(conversation_id,role,agent_id,run_id,card_id,content,created_at,visibility)
    values (${card.conversation_id},'assistant',${card.agent_id},${run},${card.id},${reply},${at()},${visibility})`;
  return run;
}

const pack = (card: Row, agent: string = card.agent_id, budget?: { chars: number; turns: number }) =>
  buildContextPack(q, card, agent, budget);
const text = async (card: Row, agent?: string) => (await pack(card, agent)).messages.map(m => `${m.role}: ${m.content}`).join('\n');

describe('buildContextPack', () => {
  test('turns come oldest first, each answer after its own question, even when a queued question was asked before it arrived', async () => {
    const chat = await conversation();
    const first = await ask(chat, 'Q1 bookings?');
    const queued = await ask(chat, 'Q2 and leads?');
    await answer(first, 'A1 nine bookings');
    await answer(queued, 'A2 twelve leads');
    const third = await ask(chat, 'Q3 thanks');
    const { messages, omittedTurns } = await pack(third);
    expect(omittedTurns).toBe(0);
    expect(messages).toEqual([
      { role: 'user', content: 'Q1 bookings?' }, { role: 'assistant', content: 'A1 nine bookings' },
      { role: 'user', content: 'Q2 and leads?' }, { role: 'assistant', content: 'A2 twelve leads' },
    ]);
    // The queued question sees the answer that arrived after it was asked, but never itself or later turns.
    expect((await pack(queued)).messages.map(m => m.content)).toEqual(['Q1 bookings?', 'A1 nine bookings']);
  });

  test('a card without a conversation or acting user gets an empty pack', async () => {
    const chat = await conversation();
    const card = await ask(chat, 'Hello');
    expect(await pack({ ...card, conversation_id: null })).toEqual({ messages: [], omittedTurns: 0, chars: 0 });
    expect(await pack({ ...card, acting_user_id: null })).toEqual({ messages: [], omittedTurns: 0, chars: 0 });
  });

  test('budget trimming keeps the first turn and the newest turns, with a note where turns were dropped', async () => {
    const chat = await conversation();
    for (let i = 1; i <= 6; i++) await answer(await ask(chat, `Q${i} ` + 'x'.repeat(200)), `A${i} ` + 'y'.repeat(200));
    const current = await ask(chat, 'Current');
    const full = await pack(current);
    expect(full.omittedTurns).toBe(0);
    expect(full.messages).toHaveLength(12);
    const trimmed = await pack(current, undefined, { chars: 2000, turns: 16 });
    const starts = trimmed.messages.map(m => m.content.slice(0, 2));
    // Each turn is about 406 characters: the first and the three newest fit with the note.
    expect(trimmed.omittedTurns).toBe(2);
    expect(starts).toEqual(['Q1', 'A1', '2 ', 'No', 'Q4', 'A4', 'Q5', 'A5', 'Q6', 'A6']);
    expect(trimmed.messages.slice(2, 4)).toEqual(omittedNote(2));
    expect(trimmed.chars).toBeLessThanOrEqual(2000);
    const fewer = await pack(current, undefined, { chars: 24000, turns: 3 });
    expect(fewer.messages.map(m => m.content.slice(0, 2))).toEqual(['Q1', 'A1', '3 ', 'No', 'Q5', 'A5', 'Q6', 'A6']);
  });

  test('internal specialist rows are hidden from Mira and shown to the specialist that wrote them', async () => {
    const chat = await conversation();
    const root = await ask(chat, 'Investigate bookings', 'mother');
    const analyst = await child(root, 'account_analyst');
    await answer(analyst, 'INTERNAL analyst working notes', 'internal');
    await answer(root, 'Mira summary for the user');
    const nextMira = await ask(chat, 'And today?', 'mother');
    expect(await text(nextMira)).toContain('Mira summary for the user');
    expect(await text(nextMira)).not.toContain('INTERNAL analyst working notes');
    const nextAnalyst = await child(nextMira, 'account_analyst');
    expect(await text(nextAnalyst)).toContain('INTERNAL analyst working notes');
    expect(await text(nextAnalyst, 'meta_manager')).not.toContain('INTERNAL analyst working notes');
  });

  test('an answer carries its evidence footer; a revoked client hides both the text and the evidence', async () => {
    const chat = await conversation();
    const first = await ask(chat, 'Mango bookings?', 'account_analyst', [client, second]);
    await evidence(q, await answer(first, 'Mango had 8 bookings'), 'report',
      { name: 'booking_counts', client_id: client, ...period }, { ...period, timezone: 'UTC' }, 'created 8');
    await answer(await ask(chat, 'Second?', 'account_analyst', [second]), 'Second is fine');
    const current = await ask(chat, 'Thanks', 'account_analyst', [second]);
    const both = await ask(chat, 'Both?', 'account_analyst', [client, second]);
    expect(await text(both)).toContain('Mango had 8 bookings\n\n```evidence\n[evidence] report booking_counts {client:"Mango Hand Car Wash", '
      + 'from:"2026-12-09", to:"2026-12-11", timezone:"UTC"} → created 8\n```');
    // Scoped to the second client only: the Mango turn is hidden, question and all.
    const scoped = await text(current);
    expect(scoped).toContain(HIDDEN_ANSWER_TEXT);
    expect(scoped).toContain('Second is fine');
    for (const part of ['Mango had 8', 'Mango bookings?', '```evidence', 'created 8']) expect(scoped).not.toContain(part);
  });

  test('a revoked report grant hides the answer and its evidence, and restoring it shows them again', async () => {
    const chat = await conversation();
    await evidence(q, await answer(await ask(chat, 'Campaigns?'), 'Spring Promo led'), 'report',
      { name: 'ad_breakdown', client_id: client, level: 'campaign', ...period }, period, 'rows 3');
    const current = await ask(chat, 'Why?');
    expect(await text(current)).toContain('report ad_breakdown');
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    try {
      const hidden = await text(current);
      for (const part of ['Spring Promo', 'ad_breakdown', 'rows 3']) expect(hidden).not.toContain(part);
      expect(hidden).toContain(HIDDEN_ANSWER_TEXT);
    } finally {
      await q`delete from app.specialist_access where user_id=${user}`;
    }
    expect(await text(current)).toContain('Spring Promo led');
  });

  test("another user's conversation is invisible", async () => {
    const theirs = await conversation(other);
    const card = await ask(theirs, 'Their private question', 'account_analyst', [client], other);
    await answer(card, 'Their private answer');
    const next = await ask(theirs, 'Their next', 'account_analyst', [client], other);
    expect(await text(next)).toContain('Their private answer');
    expect(await pack({ ...next, acting_user_id: user })).toEqual({ messages: [], omittedTurns: 0, chars: 0 });
    const mine = await conversation();
    const own = await ask(mine, 'Mine');
    expect(await pack({ ...own, conversation_id: theirs })).toEqual({ messages: [], omittedTurns: 0, chars: 0 });
  });
});

describe('packTurns and toTurns', () => {
  const turn = (n: number, size = 10): PrefillMessage[] =>
    [{ role: 'user', content: `Q${n}`.padEnd(size, '.') }, { role: 'assistant', content: `A${n}`.padEnd(size, '.') }];

  test('everything within budget is kept unchanged', () => {
    const turns = [turn(1), turn(2)];
    expect(packTurns(turns)).toEqual({ messages: turns.flat(), omittedTurns: 0, chars: 40 });
  });

  test('the first turn is dropped too when it does not fit, and the note leads', () => {
    const turns = [turn(1, 500), turn(2), turn(3)];
    const packed = packTurns(turns, { chars: 200, turns: 16 });
    expect(packed.omittedTurns).toBe(1);
    expect(packed.messages).toEqual([...omittedNote(1), ...turn(2), ...turn(3)]);
  });

  test('a pack starts with a user message and ends with an answer', () => {
    const lone: PrefillMessage[][] = [[{ role: 'assistant', content: 'Welcome' }], [{ role: 'user', content: 'Unanswered' }]];
    expect(packTurns(lone).messages).toEqual([
      { role: 'user', content: '(earlier conversation)' }, { role: 'assistant', content: 'Welcome' },
      { role: 'user', content: 'Unanswered' }, { role: 'assistant', content: '(no answer was recorded for this message)' },
    ]);
  });

  test('consecutive answers merge, long messages are cut and hidden rows carry no footer', () => {
    const footer: EvidenceRow[] = [{ tool: 'report', args: { name: 'booking_counts' }, client_id: null, period: null, digest: 'd' }];
    const turns = toTurns([
      { role: 'user', content: 'Q' },
      { role: 'assistant', content: 'routing' },
      { role: 'assistant', content: 'z'.repeat(MESSAGE_MAX + 50), evidence: footer },
      { role: 'user', content: 'secret', hidden: true },
      { role: 'assistant', content: 'secret answer', hidden: true, evidence: footer },
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toHaveLength(2);
    expect(turns[0]![1]!.content.startsWith('routing\n\nzzz')).toBe(true);
    expect(turns[0]![1]!.content).toContain('[truncated; call conversation_history for the full text]');
    expect(turns[0]![1]!.content.endsWith('```evidence\n[evidence] report booking_counts {} → d\n```')).toBe(true);
    expect(turns[1]).toEqual([{ role: 'user', content: HIDDEN_ANSWER_TEXT }, { role: 'assistant', content: HIDDEN_ANSWER_TEXT }]);
  });
});

describe('evidence footer', () => {
  const row = (i: number): EvidenceRow => ({ tool: 'report', args: { name: 'ad_breakdown', client_id: client, level: 'campaign', offset: i },
    client_id: client, client_name: 'Mango', period: { from: '2026-12-09', to: '2026-12-11', compare: { from: '2026-12-06', to: '2026-12-08' } },
    digest: `rows ${i}` });

  test('a line names the tool, client, resolved period and other arguments, never the client id', () => {
    const line = evidenceLine(row(1));
    expect(line).toBe('[evidence] report ad_breakdown {client:"Mango", from:"2026-12-09", to:"2026-12-11", '
      + 'compare:{"from":"2026-12-06","to":"2026-12-08"}, level:"campaign", offset:1} → rows 1');
    expect(line).not.toContain(client);
  });

  test('lines are capped at 300 characters and the footer at five lines', () => {
    const long = evidenceLine({ ...row(1), digest: 'd'.repeat(1000) });
    expect(long.length).toBe(EVIDENCE_LINE_MAX);
    expect(evidenceFooter([])).toBe('');
    expect(evidenceFooter(null)).toBe('');
    const five = evidenceFooter([1, 2, 3, 4, 5].map(row)).split('\n');
    expect(five).toHaveLength(7);
    expect(five.at(-2)).toContain('rows 5');
    const seven = evidenceFooter([1, 2, 3, 4, 5, 6, 7].map(row)).split('\n');
    expect(seven).toHaveLength(7);
    expect(seven.at(-2)).toBe('[evidence] 3 more tool results; call conversation_history for them.');
    expect(seven.join('\n')).not.toContain('rows 5');
  });
});
