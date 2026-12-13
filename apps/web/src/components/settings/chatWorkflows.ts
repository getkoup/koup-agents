import {
  WORKFLOW_HISTORY_LIMIT, WORKFLOW_INSTRUCTIONS_MAX, WORKFLOW_PHRASE_MAX, WORKFLOW_SCOPE_LIMIT, validWorkflowInstructions, workflowMatches, workflowPhrase,
  type EffectiveWorkflow, type SessionInfo, type WorkflowDraft, type WorkflowHead, type WorkflowHistory, type WorkflowList,
  type WorkflowPreview, type WorkflowRevision, type WorkflowSelection, type WorkflowTarget,
} from '@koup-agents/contracts';
import { canManageReportingRules } from './reportingRules';

/** Same gate as reporting defaults: the active Owner with the kill switch, never during View as. */
export const canManageWorkflows = (session: Pick<SessionInfo, 'user' | 'viewingAs'>) => canManageReportingRules(session);

/** null explicitly selects the agency. undefined means the Owner has not chosen yet. */
export type WorkflowScope = string | null;
export const scopeParam = (scope: WorkflowScope) => scope ?? 'agency';

/** Local editing bounds. The composed text must also fit the shared instruction limit. */
export const STEP_LIMIT = 8;
export const STEP_MAX = 300;
const NOTE_MAX = 1600;
export const LIMITS = { phrase: WORKFLOW_PHRASE_MAX, instructions: WORKFLOW_INSTRUCTIONS_MAX, scope: WORKFLOW_SCOPE_LIMIT, history: WORKFLOW_HISTORY_LIMIT, steps: STEP_LIMIT, step: STEP_MAX };

export const SOURCE_LABEL: Record<EffectiveWorkflow['source'], string> = { agency: 'Agency workflow', client: 'Client workflow' };

/* ------------------------------------------------------------------ Steps */

const tidy = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
const capital = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

export type Composed = { ok: true; instructions: string } | { ok: false; reason: string };

/** Numbered plain-text steps. Never truncated: anything over a limit must be edited. */
export function composeInstructions(steps: string[]): Composed {
  const lines = steps.map(tidy).filter(Boolean);
  if (!lines.length) return { ok: false, reason: 'Add at least one step.' };
  if (lines.length > STEP_LIMIT) return { ok: false, reason: `Use at most ${STEP_LIMIT} steps.` };
  const long = lines.findIndex(l => l.length > STEP_MAX);
  if (long >= 0) return { ok: false, reason: `Step ${long + 1} is longer than ${STEP_MAX} characters. Shorten it.` };
  const instructions = lines.map((l, i) => `${i + 1}. ${l}`).join('\n');
  if (instructions.length > WORKFLOW_INSTRUCTIONS_MAX) return { ok: false, reason: `Steps must fit in ${WORKFLOW_INSTRUCTIONS_MAX} characters together.` };
  if (!validWorkflowInstructions(instructions)) return { ok: false, reason: 'Remove hidden or unsupported characters from the steps.' };
  return { ok: true, instructions };
}

/** Editable steps from stored instructions. Always at least one field. */
export function stepsFrom(instructions: string | null | undefined): string[] {
  const steps = (instructions ?? '').split(/\n+/).map(l => tidy(l.replace(/^\s*(?:\d+[.)]|[-*•])\s+/u, ''))).filter(Boolean);
  return steps.length ? steps : [''];
}

/* ------------------------------------------------------------------ Local note parser
 * Recognizes only “When I say ‘<phrase>’, <steps>” with straight or curly
 * single or double quotes, in any casing. Anything ambiguous needs manual
 * editing. The note never leaves this function; no scope is inferred. */
export type NoteSuggestion =
  | { status: 'suggested'; phrase: string; key: string; steps: string[] }
  | { status: 'review'; reason: string };

const CLOSERS: Record<string, string[]> = { "'": ["'", '’'], '‘': ['’', "'"], '’': ['’'], '"': ['"', '”'], '“': ['”', '"'], '”': ['”'] };
const LEAD = /^when\s+i\s+say\s*[:,]?\s*/iu;
const SPLIT = /\s*(?:\n+|;|[.!?](?:\s+|$)|,\s*(?:and\s+then|then|and)\s+|,(?!\d)|\s+and\s+then\s+|\s+then\s+)\s*/iu;

export function splitSteps(body: string): string[] {
  return body.split(SPLIT)
    .map(p => tidy(p.replace(/^(?:\d+[.)]|[-*•])\s+/u, '').replace(/^(?:and\s+then|and|then)\s+/iu, '').replace(/[\s.!?,;:]+$/u, '')))
    .filter(Boolean).map(capital);
}

export function parseWorkflowNote(text: string): NoteSuggestion {
  const note = text.normalize('NFC').trim();
  if (!note) return { status: 'review', reason: 'Type “When I say ‘phrase’, …” followed by the steps, or fill in the fields below.' };
  if (note.length > NOTE_MAX) return { status: 'review', reason: 'This note is too long to split safely. Fill in the phrase and steps below.' };
  const lead = LEAD.exec(note);
  if (!lead) return { status: 'review', reason: 'Start with “When I say ‘phrase’,” to suggest a workflow, or fill in the fields below.' };
  const open = lead[0].length;
  const closers = CLOSERS[note[open]];
  if (!closers) return { status: 'review', reason: 'Put the phrase in quotes, like “When I say ‘do daily analysis’, …”.' };
  const found: { phrase: string; key: string; body: string }[] = [];
  for (let j = open + 1; j < note.length; j++) {
    if (!closers.includes(note[j])) continue;
    const rest = note.slice(j + 1);
    if (!/^(?:\s*[,:;—–-]|\s)/u.test(rest)) continue; // an apostrophe inside a word, such as today’s
    const phrase = tidy(note.slice(open + 1, j).replace(/[\s,;:]+$/u, ''));
    const key = workflowPhrase(phrase);
    const body = rest.replace(/^[\s,:;—–-]+/u, '').trim();
    if (key && body) found.push({ phrase, key, body });
  }
  if (!found.length) {
    return { status: 'review', reason: 'The quoted phrase is missing, unclosed, too long or not a question you could ask. Edit the phrase below.' };
  }
  if (found.length > 1) return { status: 'review', reason: 'The quotes could end in more than one place. Type the phrase and steps below.' };
  const { phrase, key, body } = found[0];
  if (LEAD.test(body) || /\bwhen\s+i\s+say\b/iu.test(body)) return { status: 'review', reason: 'This note has more than one phrase. Create each workflow separately.' };
  const steps = splitSteps(body);
  const composed = composeInstructions(steps);
  if (!composed.ok) return { status: 'review', reason: composed.reason + ' Edit the steps below.' };
  return { status: 'suggested', phrase, key, steps };
}

/* ------------------------------------------------------------------ Local examples
 * Uses the same whole normalized phrase as dispatch. No model, no sample answer. */
export interface ExampleResult { example: string; matches: boolean; guidance: string | null }
export function testExamples(phrase: string, guidance: string | null, examples: string[]): ExampleResult[] {
  return examples.map(tidy).filter(Boolean).map(example => {
    const matches = workflowMatches(phrase, example);
    return { example, matches, guidance: matches ? guidance : null };
  });
}

/* ------------------------------------------------------------------ Selection and drafts */

export const headOf = (h: WorkflowHistory): WorkflowHead => h.revisions[0] ?? { version: 0, instructions: null };
export const targetOf = (h: WorkflowHistory): WorkflowTarget => {
  const t = h.target;
  return { expectedUserId: t.expectedUserId, clientId: t.clientId, phrase: t.phrase, agencyVersion: t.agencyVersion, clientVersion: t.clientVersion };
};
export const selection = (userId: string, scope: WorkflowScope, phrase: string): WorkflowSelection => ({ expectedUserId: userId, clientId: scope, phrase });

export const publishDraft = (h: WorkflowHistory, instructions: string): WorkflowDraft => ({ target: targetOf(h), change: { kind: 'publish', instructions } });
export const restoreDraft = (h: WorkflowHistory, version: number): WorkflowDraft => ({ target: targetOf(h), change: { kind: 'restore', version } });
export const removeDraft = (h: WorkflowHistory): WorkflowDraft => ({ target: targetOf(h), change: { kind: 'remove' } });

/** Stable identity including the user, scope, canonical phrase and both server versions. */
export function draftKey(d: WorkflowDraft): string {
  const t = d.target;
  const c = d.change.kind === 'publish' ? ['publish', d.change.instructions] : d.change.kind === 'restore' ? ['restore', d.change.version] : ['remove'];
  return JSON.stringify([t.expectedUserId, t.clientId, t.phrase, t.agencyVersion, t.clientVersion, ...c]);
}

export const previewMatches = (p: WorkflowPreview | null, d: WorkflowDraft | null) =>
  !!p && !!d && typeof p.confirmation === 'string' && !!p.confirmation && draftKey(p.draft) === draftKey(d);

/** A history belongs to the editor only for the selected user, scope and canonical phrase. */
export const historyMatches = (h: WorkflowHistory | null, userId: string, scope: WorkflowScope | undefined, phrase: string | null) =>
  !!h && scope !== undefined && phrase !== null && h.target.expectedUserId === userId && h.target.clientId === scope && h.target.phrase === phrase;

/** Active phrases in this scope's own list, used for the per-scope limit. */
export const ownItems = (list: WorkflowList, scope: WorkflowScope) => list.items.filter(i => i.source === (scope ? 'client' : 'agency'));

export function describeEffective(e: EffectiveWorkflow | null, scope: WorkflowScope): string {
  if (!e) return 'No workflow. The question is answered normally.';
  if (scope && e.source === 'agency') return `Inherits the agency workflow (v${e.version}).`;
  return `${SOURCE_LABEL[e.source]} v${e.version}.`;
}

export function revisionNote(r: WorkflowRevision, scope: WorkflowScope): string {
  const what = r.instructions === null ? (scope ? 'Removed. Inherits the agency workflow if there is one.' : 'Removed.') : `${stepsFrom(r.instructions).length} step${stepsFrom(r.instructions).length === 1 ? '' : 's'}`;
  return r.restoredVersion !== null ? `Restored v${r.restoredVersion}. ${what}` : what;
}

export function changeSummary(d: WorkflowDraft): string {
  const where = d.target.clientId ? 'for this client' : 'for the agency';
  if (d.change.kind === 'publish') return `Publish “${d.target.phrase}” ${where}`;
  if (d.change.kind === 'remove') return d.target.clientId ? `Remove this client’s “${d.target.phrase}” so it inherits the agency` : `Remove “${d.target.phrase}” for the agency`;
  return `Restore v${d.change.version} of “${d.target.phrase}” as a new version`;
}

export { workflowPhrase };
