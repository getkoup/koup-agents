import { describe, expect, test } from 'bun:test';
import { buildSystemPrompt } from '../src/prompt/assemble.ts';
import { promptInput } from './prompt-input.ts';
import { reportFixture } from './report-fixture.ts';

// W4: the answer format is the seeded shared prompt (0020, plan 7.2), which the
// Owner can edit, instead of fixed wording in prompt.ts. These checks assert the
// layer and the seed, not the old chatAnswerFormat/coordinatorChat sentences.
const { q } = reportFixture();
const mother = { agent: { id: 'mother', name: 'Mother' }, role: 'coordinator' as const };
const analyst = { agent: { id: 'account_analyst', name: 'Account Analyst' }, role: 'specialist' as const };
const sample = { activeClientId: '00000000-0000-4000-8000-0000000000c3', clients: [{ id: '00000000-0000-4000-8000-0000000000c3', name: 'Sample', timezone: 'America/Denver' }] };

describe('chat answer format', () => {
  test('every chat agent gets tables by default from the shared prompt, inside <owner_prompt>', async () => {
    for (const agent of [mother, analyst, { agent: { id: 'meta_manager', name: 'Meta Manager' }, role: 'specialist' as const }]) {
      const { text } = await buildSystemPrompt(q, { ...promptInput(agent), input: { text: 'Spend by campaign?' } });
      const shared = text.slice(text.indexOf('<owner_prompt>\n'), text.indexOf('\n</owner_prompt>'));
      expect(shared).toContain('show it as a Markdown pipe table');
      expect(shared).toContain('Put a one-line takeaway above the table');
      expect(shared).toContain('A single figure is one sentence.');
      expect(shared).toContain('Keep the reply under about 250 words plus tables unless the user asks for detail.');
      // The old 150-word cap and DATA_GAP label are gone (plan row 46).
      expect(text).not.toContain('150 words');
      expect(text).not.toContain('label it DATA_GAP');
    }
  });

  test('the coordinator owns the reply and investigates or delegates; the Analyst prefers named reports', async () => {
    const mira = (await buildSystemPrompt(q, { ...promptInput({ ...mother, scope: sample }), input: { text: 'How many bookings?' } })).text;
    expect(mira).toContain('You are Mira, the coordinator. Users talk to you; you own every reply they see.');
    expect(mira).toContain('use ask_specialist with one clear question');
    expect(mira).toContain('- Active client: Sample (id 00000000-0000-4000-8000-0000000000c3, timezone America/Denver).');
    const specialist = (await buildSystemPrompt(q, { ...promptInput(analyst), input: { text: 'How many bookings?' } })).text;
    expect(specialist).toContain('Prefer the named reports (see describe_data).');
    expect(specialist).toContain('Correlation is not cause');
    expect(specialist).not.toContain('you own every reply they see');
  });

  test('personal style and instructions reach the turn as user preferences, never for system work', async () => {
    const user = { persona: { name: 'Mira', style: 'Concise', instructions: 'Use CSV when I ask for data.' } };
    const { text } = await buildSystemPrompt(q, { ...promptInput({ ...mother, user }), input: { text: 'Leads?' } });
    expect(text).toContain('<user_preferences>\nStyle: Concise\nPersonal instructions: Use CSV when I ask for data.\n</user_preferences>');
    const sys = await buildSystemPrompt(q, { ...promptInput({ ...mother, user: { ...user, role: 'system', name: 'Koup' } }), input: { text: 'Leads?' } });
    expect(sys.text).not.toContain('Use CSV');
  });

  test('an explicit artifact request is a turn fact; ordinary chat has none', async () => {
    const plain = await buildSystemPrompt(q, { ...promptInput(analyst), input: { text: 'Bookings?' }, turn: { cardId: 'a', origin: 'user' } });
    expect(plain.text).not.toContain('saved as an artifact');
    const saved = await buildSystemPrompt(q, { ...promptInput(analyst), input: { text: 'Bookings?' }, turn: { cardId: 'a', origin: 'user', artifact: true } });
    expect(saved.text).toContain('- The user asked for this answer to be saved as an artifact.');
    expect(saved.stdin).toBe('Bookings?');
  });
});
