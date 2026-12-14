// Prompt lint (build plan 3.6). Owner: W4. Runs on every prompt save and
// restore, and on learning approval (W6). Lint is not a creativity filter: it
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

/** Throws a 400 naming every blocking issue. */
export function assertPromptLint(body: string): void {
  const issues = lintPrompt(body);
  if (issues.length) throw bad(`This prompt cannot be saved: ${issues.map(i => i.message).join(' ')}`);
}
