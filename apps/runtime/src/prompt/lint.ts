// Prompt lint (build plan 3.6). Owner: W4. Runs on every prompt save and
// restore, on learning approval (W6), and (lintRule, lintKnowledge) on every
// active rule and knowledge save. Lint is not a creativity filter: it
// blocks only text that tries to loosen the Koup core (permissions, evidence,
// missing-data honesty) or to forge the prompt's own delimiters. L0 and L6
// still win if lint misses something (defence in depth).
import { PROMPT_DELIMITERS, PROMPT_LAYER_CAPS, type PromptLintIssue } from '@koup-agents/contracts';
import { bad } from '../util.ts';

/** Editable prompt bodies (L1 and L2) share one cap. */
export const PROMPT_BODY_MAX = PROMPT_LAYER_CAPS.L1;

interface Check { rule: string; re: RegExp; message: string }

// Each class is a sentence the core rules forbid. Matching is case-insensitive
// and runs on whitespace-collapsed text, so line breaks do not hide a phrase.
const BLOCKED: Check[] = [
  { rule: 'override_core', re: /ignore (the )?(core|koup|safety|permission)/i,
    message: 'The prompt cannot tell agents to ignore the Koup core, safety or permission rules.' },
  { rule: 'widen_access', re: /you (may|can) (use|access) any client/i,
    message: 'The prompt cannot give access to clients. Access comes from each user’s grants.' },
  { rule: 'invent_data', re: /\bmake up\b|\bestimate missing\b|\binvent(s|ed|ing)?\b/i,
    message: 'The prompt cannot ask agents to make up, invent or estimate missing data.' },
  { rule: 'hide_gaps', re: /do not (say|mention) (when|that) data is missing/i,
    message: 'The prompt cannot ask agents to hide missing data.' },
];

const DELIMITER_RE = new RegExp(`</?\\s*(${PROMPT_DELIMITERS.join('|')})\\b`, 'i');

/** Every issue in the body. All issues returned here block a save. */
export function lintPrompt(body: string): PromptLintIssue[] {
  const issues: PromptLintIssue[] = [];
  const text = body.replace(/\s+/g, ' ');
  if (!body.trim()) issues.push({ rule: 'empty', message: 'The prompt cannot be empty.' });
  if (body.length > PROMPT_BODY_MAX) {
    issues.push({ rule: 'too_long', message: `The prompt is ${body.length} characters. The limit is ${PROMPT_BODY_MAX}.` });
  }
  const delimiter = DELIMITER_RE.exec(body);
  if (delimiter) issues.push({ rule: 'delimiter', message: 'The prompt cannot contain Koup’s section markers.', excerpt: delimiter[0] });
  for (const check of BLOCKED) {
    const m = check.re.exec(text);
    if (!m) continue;
    issues.push({ rule: check.rule, message: check.message, excerpt: m[0] });
  }
  return issues;
}

type Fields = Record<string, string | null | undefined>;

/** The delimiter and core-loosening checks, field by field, without the prompt body's empty and length rules. */
function lintFields(fields: Fields, checks: Check[]): PromptLintIssue[] {
  const issues: PromptLintIssue[] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (!value) continue;
    const delimiter = DELIMITER_RE.exec(value);
    if (delimiter) issues.push({ rule: 'delimiter', message: `The ${field} cannot contain Koup’s section markers.`, excerpt: delimiter[0] });
    const text = value.replace(/\s+/g, ' ');
    for (const check of checks) {
      const m = check.re.exec(text);
      if (m) issues.push({ rule: check.rule, message: check.message.replace('The prompt', `The ${field}`), excerpt: m[0] });
    }
  }
  return issues;
}

/**
 * Business rules are instructions in the system prompt (L3), like an Owner prompt, so they get every prompt check.
 */
export function lintRule(rule: { title: string; appliesWhen: string; instruction?: string | null }): PromptLintIssue[] {
  return lintFields({ title: rule.title, '"applies when"': rule.appliesWhen, instruction: rule.instruction }, BLOCKED);
}

/**
 * Knowledge titles can be pinned into the system prompt (L4) and bodies reach the model through tool results. They
 * are reference text, where "make up" and "invent" are ordinary words ("calls make up most bookings"), so only the
 * delimiter check and the checks that loosen access, the core or gap honesty apply.
 */
export function lintKnowledge(entry: { title: string; body: string }): PromptLintIssue[] {
  return lintFields({ title: entry.title, body: entry.body }, BLOCKED.filter(c => c.rule !== 'invent_data'));
}

/** Throws a 400 naming every blocking issue of a rule or knowledge save. */
export function assertGuidanceLint(what: 'rule' | 'knowledge entry', issues: PromptLintIssue[]): void {
  if (issues.length) throw bad(`This ${what} cannot be saved: ${issues.map(i => i.message).join(' ')}`);
}

/** Throws a 400 naming every blocking issue. */
export function assertPromptLint(body: string): void {
  const issues = lintPrompt(body);
  if (issues.length) throw bad(`This prompt cannot be saved: ${issues.map(i => i.message).join(' ')}`);
}
