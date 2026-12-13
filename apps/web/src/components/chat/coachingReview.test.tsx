import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatTask, Message } from '@koup-agents/contracts';
import { AnswerCoaching } from './AnswerCoaching';
import { CoachingFields, ReviewFields } from './CoachingFields';
import {
  answerDraft, chooseReviewSource, reviewDraft, revisedAnswers, verifiedLesson, visitCoachingTab, type Lesson, type ReviewDraft,
} from './coachingDraft';
import { proposalFor } from '../settings/feedback';
import { withCorrection } from '../studio/instructions';

const CORRECTION = 'Start with the largest change and finish with one action.';
const PROPOSAL = 'Lead daily analysis with the largest change, then give one action.';
const answer = (id: string, cardId: string | null, runId: string | null, role: Message['role'] = 'assistant'): Message => ({
  id, conversationId:'c1', role, agentId:'mother', authorUserId:null, runId, cardId, content:'Revised answer', createdAt:'2026-12-13T00:00:00Z',
});
const task = (cardId: string, runId: string | null, revised?: true): ChatTask => ({
  cardId, userMessageId:'u-' + cardId, agentId:'mother', status:'done', runId, attempts:1, retryAt:null,
  canRetry:false, canRemove:false, ...(revised && { revised }),
});
const review = (lesson: Lesson, draft: ReviewDraft, extra: { blocked?: string; busy?: boolean; kept?: { personal: boolean; team: boolean } } = {}) =>
  renderToStaticMarkup(<ReviewFields lesson={lesson} draft={draft} client="Mango" busy={!!extra.busy} blocked={extra.blocked}
    kept={extra.kept ?? {personal:false, team:false}} onChoose={() => {}} onEdit={() => {}} onUse={() => {}} />);

test('the revised hint labels only the delivered answer whose card and run both match', () => {
  const messages = [answer('a1','k1','r2'), answer('a0','k1','r1'), answer('a2','k2','r3'), answer('q1','k1','r2','user'), answer('a3',null,null)];
  const ids = revisedAnswers(messages, [task('k1','r2',true), task('k2','r3'), task('k3',null,true)]);
  deepStrictEqual([...ids], ['a1']);
  strictEqual(revisedAnswers(messages, [task('k1','r9',true)]).size, 0);
  strictEqual(revisedAnswers(messages, [{...task('k1','r2'), revised:'yes'} as unknown as ChatTask]).size, 0);
  const label = (revised: boolean) => renderToStaticMarkup(<AnswerCoaching message={messages[0]} preview="x" selectedClient="" revised={revised} />);
  match(label(true), />Review for next time</);
  match(label(false), />Correct answer</);
  doesNotMatch(label(false), /Review for next time/);
});

test('only a verified lesson opens the review; anything else stays ordinary coaching', () => {
  deepStrictEqual(verifiedLesson({clientId:null, lesson:{correction:' ' + CORRECTION + ' ', proposal:PROPOSAL}}), {correction:CORRECTION, proposal:PROPOSAL});
  deepStrictEqual(verifiedLesson({clientId:'m', lesson:{correction:CORRECTION, proposal:' ' + CORRECTION}}), {correction:CORRECTION});
  deepStrictEqual(verifiedLesson({clientId:'m', lesson:{correction:CORRECTION, proposal:7}}), {correction:CORRECTION});
  for (const context of [{clientId:null}, null, {clientId:null, lesson:{correction:'   '}}, {clientId:null, lesson:{proposal:PROPOSAL}},
    {clientId:null, lesson:'text'}, {clientId:null, lesson:{correction:4}}]) strictEqual(verifiedLesson(context), null);
  const ordinary = renderToStaticMarkup(<CoachingFields preview="Answer" question="Daily analysis" client="Mango" tab="chat"
    choose={() => {}} busy={false} correction="" onChange={() => {}} />);
  match(ordinary, /What should change\?/);
  doesNotMatch(ordinary, /Review for next time|Your correction/);
});

test('a suggestion is shown separately as inert text and needs a deliberate choice', () => {
  const lesson = {correction:CORRECTION, proposal:'<img src=x onerror=alert(1)> **Bold** [link](javascript:x)'};
  const draft = reviewDraft(lesson);
  deepStrictEqual([draft.source, draft.text], [null, '']);
  const html = review(lesson, draft);
  match(html, />Your correction</);
  match(html, />Suggested wording</);
  match(html, /Generated, not checked/);
  match(html, /&lt;img src=x onerror=alert\(1\)&gt; \*\*Bold\*\* \[link\]\(javascript:x\)/);
  doesNotMatch(html, /<img|<strong|<a |checked=""|<textarea/);
  const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
  strictEqual(buttons.length, 2);
  for (const button of buttons) match(button, /disabled=""/);
  const picked = chooseReviewSource(lesson, draft, 'proposal');
  strictEqual(picked.text, lesson.proposal);
  match(review(lesson, picked), /<textarea[^>]*>&lt;img/);
});

test('without a suggestion the review falls back to the actual correction, editable before use', () => {
  const lesson = {correction:CORRECTION};
  const draft = reviewDraft(lesson);
  deepStrictEqual([draft.source, draft.text], ['correction', CORRECTION]);
  const html = review(lesson, draft);
  doesNotMatch(html, /Suggested wording/);
  match(html, /checked=""/);
  match(html, new RegExp('<textarea[^>]*>' + CORRECTION + '</textarea>'));
  match(html, /Private applies to your own chats for Mango or all clients\. Team review sends a proposal with your name to the Owner/);
  doesNotMatch(html.match(/<button[^>]*>Review private preference/)![0], /disabled=""/);
  match(review(lesson, {...draft, text:'  '}), /<button[^>]*disabled=""[^>]*>Review private preference/);
  match(review(lesson, draft, {busy:true}), /<button[^>]*disabled=""[^>]*>Prepare team proposal/);
});

test('a changed scope blocks the review without showing editors or actions', () => {
  const html = review({correction:CORRECTION}, reviewDraft({correction:CORRECTION}), {blocked:'Return to the original client scope to review this correction.'});
  match(html, /Return to the original client scope/);
  doesNotMatch(html, /<textarea|Review private preference|Prepare team proposal/);
  match(html, /<input type="radio"[^>]*disabled=""/);
});

test('review wording, manual correction and editor drafts stay separate', () => {
  const lesson = {correction:CORRECTION, proposal:PROPOSAL};
  const edited = {...chooseReviewSource(lesson, reviewDraft(lesson), 'correction'), text:'My own wording'};
  strictEqual(chooseReviewSource(lesson, edited, 'proposal').text, 'My own wording');
  strictEqual(reviewDraft(lesson, edited), edited);
  deepStrictEqual(reviewDraft({correction:'Different correction'}, edited).text, 'Different correction');
  // The manual correction for this answer is not the lesson, and a tab visit never pulls the suggestion.
  const manual = {...answerDraft('Daily analysis'), correction:'Use last week as the baseline'};
  strictEqual(manual.correction.includes(CORRECTION), false);
  const team = visitCoachingTab(manual, 'team');
  strictEqual(team.team, 'Use last week as the baseline');
  strictEqual(visitCoachingTab(team, 'team', PROPOSAL).team, 'Use last week as the baseline');
  const personal = visitCoachingTab(team, 'personal', edited.text);
  deepStrictEqual([personal.tab, personal.personal, personal.correction], ['personal', 'My own wording', manual.correction]);
  match(review(lesson, edited, {kept:{personal:true, team:false}}), /Your earlier private draft is kept as written/);
});

test('chosen wording reaches the private and team editors only through explicit use', () => {
  const lesson = {correction:CORRECTION};
  const chosen = reviewDraft(lesson).text;
  const personal = visitCoachingTab(answerDraft(), 'personal', chosen);
  strictEqual(withCorrection('Use INR.', personal.personal!), 'Use INR.\n' + CORRECTION);
  const team = visitCoachingTab(personal, 'team', '  ' + chosen + '  ');
  const analyst = {id:'account_analyst', enabled:true, myLevel:1, kind:'ai', accessGroup:'analyst'} as const;
  deepStrictEqual(proposalFor([analyst], analyst.id, team.team!), {agentId:analyst.id, text:CORRECTION});
  strictEqual(proposalFor([analyst], '', team.team!), null);
});
