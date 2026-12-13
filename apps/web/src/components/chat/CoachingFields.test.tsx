import { doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CoachingDismiss, CoachingFields } from './CoachingFields';
import { answerDraft } from './coachingDraft';

const fields = (preview: string, question?: string, correction = '') => renderToStaticMarkup(
  <CoachingFields preview={preview} question={question} correction={correction} client="Mango" tab="chat"
    choose={() => {}} busy={false} onChange={() => { throw Error('A hint cannot change a draft'); }} />,
);

test('the booking correction quotes readable prose and keeps report rows out of the dialog', () => {
  const table = '| Day | Bookings |\n| --- | ---: |\n' + '| Wednesday | 14 |\n'.repeat(30);
  const html = fields('**Bookings increased.**\n\n' + table + '\nCounts are provisional.', 'How many bookings?');
  match(html, /<strong>Bookings increased\.<\/strong>/);
  match(html, /Counts are provisional\./);
  match(html, /placeholder="Show new bookings and cancellations separately\."/);
  match(html, />Separate cancellations<\/button>/);
  doesNotMatch(html, /DM leads|\*\*|Wednesday|---|<table|\| Day/);
  match(fields(table), /breakdown of bookings by day/);
  doesNotMatch(fields('Bookings exclude leads.', 'How many bookings?'), /DM leads/);
});

test('DM lead coaching stays opt-in and unrelated answers get a neutral prompt', () => {
  for (const html of [fields('Eight.', 'Show leads by source'), fields('| Source | Leads |\n| --- | --- |\n| Web | 9 |')]) {
    match(html, />Separate DM leads<\/button>/);
    match(html, /placeholder="Always show DM leads separately\."/);
    match(html, /<textarea[^>]*><\/textarea>/);
  }
  const general = fields('A shorter headline.', 'How could I improve this?');
  match(general, /placeholder="Start with the main result/);
  doesNotMatch(general, /DM leads|Separate cancellations/);
  const edited = fields('Leads increased.', undefined, 'Keep this wording');
  match(edited, />Keep this wording<\/textarea>/);
  doesNotMatch(edited, />Separate DM leads<\/button>/);
});

test('narrow layouts wrap scope labels and offer a non-submitting Cancel until success', () => {
  const html = fields('**Bookings** for ' + 'M'.repeat(300));
  match(html, /<blockquote[^>]*overflow-wrap:anywhere/);
  match(html, /role="radiogroup"[^>]*flex-wrap[^>]*whitespace-normal/);
  const dismiss = (submitted: boolean, busy = false) => renderToStaticMarkup(
    <CoachingDismiss submitted={submitted} busy={busy} onDismiss={() => {}} />);
  match(dismiss(false), /<button type="button"[^>]*w-full sm:w-auto[^>]*>Cancel<\/button>/);
  match(dismiss(false, true), /disabled=""/);
  match(dismiss(true), />Done<\/button>/);
  const reopened = answerDraft('How many bookings?', 'My unsent wording');
  strictEqual(reopened.correction, 'My unsent wording');
  strictEqual(reopened.applied, '');
  strictEqual(answerDraft('Always show DM leads separately.', '').correction, '');
});
