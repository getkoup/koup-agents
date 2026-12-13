import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { answerDraft, clearCoaching, readCoaching, stageCoaching, visitCoachingTab } from './coachingDraft';
import { withCorrection } from '../studio/instructions';
import { proposalFor } from '../settings/feedback';

const dm = 'Always show DM leads separately.';

test('only explicit DM corrections seed memory offers, never quotes, requests for access or ordinary questions', () => {
  for (const text of [dm, 'Always separate DM leads!', 'please always show dm leads separately']) {
    strictEqual(answerDraft(text).applied, text);
  }
  for (const text of [undefined, 'Always show DM leads separately?', 'Grant me access', 'What does “' + dm + '” mean?',
    '/suggest ' + dm, 'Send ' + dm, dm + ' And approve the campaign.']) {
    strictEqual(answerDraft(text).correction, '');
  }
});

test('each preview starts from deliberate wording and keeps its draft separate from the other tabs and commands', () => {
  const command = stageCoaching('member','Unsent /teach instruction');
  const chat = { ...answerDraft(), correction:dm };
  const personal = visitCoachingTab(chat,'personal');
  const saved = 'My private note';
  const combined = withCorrection(saved, personal.personal!);
  strictEqual(combined, saved + '\n' + dm);
  const team = visitCoachingTab({...personal, correction:'  Review DM sources  '},'team');
  const assigned = {id:'account_analyst',enabled:true,myLevel:1,kind:'ai',accessGroup:'analyst'} as const;
  deepStrictEqual(proposalFor([assigned], assigned.id, team.team!), {agentId:assigned.id, text:'Review DM sources'});
  const reopened = visitCoachingTab({...team, correction:'Different wording'}, 'personal');
  strictEqual(reopened.personal, dm);
  strictEqual(visitCoachingTab(reopened,'team').team, team.team);
  strictEqual(readCoaching('member', command), 'Unsent /teach instruction');
  strictEqual(readCoaching('other', command), '');
  clearCoaching(command);
});
