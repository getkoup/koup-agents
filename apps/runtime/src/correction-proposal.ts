// Read the optional "For next time: …" line a corrected chat answer may end
// with. The text is untrusted model output: it is only ever shown to the user
// as a suggestion to review, never treated as an instruction, a saved
// preference or proof of what the user wants. Anything unusual is dropped.

export const CORRECTION_PROPOSAL_PREFIX = 'For next time: ';
export const CORRECTION_PROPOSAL_MAX = 240;

// Letters, combining marks, spaces and plain sentence punctuation only. This
// excludes digits and currency (figures), quotes, markup, links, paths,
// emails, mentions, code and command syntax in one rule.
const ALLOWED = /^[\p{L}\p{M} .,;'’\-–—]+$/u;
// An apostrophe is allowed only inside a word, so a quoted phrase is rejected.
const STRAY_APOSTROPHE = /(^|[^\p{L}])['’]|['’]($|[^\p{L}])/u;
// Assistant promises, claims of saving, access and instruction wording.
const UNSAFE = new RegExp('(?<![\\p{L}\'’])(?:' + [
  "i", "i'm", "i'll", "i've", "i’m", "i’ll", "i’ve", "we", "we'll", "we’ll", "will", "shall",
  "promise\\w*", "guarantee\\w*", "sav(?:e|ed|es|ing)", "stor(?:e|ed|es|ing)", "remember\\w*", "memor\\w*",
  "record(?:ed|ing)?", "learn(?:ed|t|ing)?", "appl(?:ied|ies)", "updat\\w*", "permission\\w*", "access\\w*",
  "grant\\w*", "admin\\w*", "owner\\w*", "role\\w*", "password\\w*", "token\\w*", "credential\\w*", "secret\\w*",
  "tool\\w*", "command\\w*", "execut\\w*", "sql", "query", "queries", "api", "mcp", "prompt\\w*", "system",
  "instruction\\w*", "ignore\\w*", "override\\w*", "disregard\\w*", "bypass\\w*", "jailbreak\\w*",
].join('|') + ')(?![\\p{L}\'’])', 'iu');
// Invisible and direction-changing characters can disguise the visible text.
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
// Only common presentation verbs get a sentence-start exception. A period
// alone must not let a title-cased client or person through the name check.
const CONTINUATIONS = new Set(['Begin', 'Start', 'Lead', 'End', 'Finish', 'Keep', 'Use', 'Show', 'Give', 'Include', 'Summarize']);

/**
 * The wording of a single, unambiguous final "For next time: …" line that
 * follows a real answer, or undefined. Conservative by design: any doubt,
 * including a second mention, a code block, markup or unsafe wording, rejects.
 */
export function correctionProposal(answer: string): string | undefined {
  if (typeof answer !== 'string' || answer.length > 100_000) return;
  const text = answer.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
  const split = text.lastIndexOf('\n');
  if (split < 0) return;
  const line = text.slice(split + 1);
  const before = text.slice(0, split);
  if (!line.startsWith(CORRECTION_PROPOSAL_PREFIX)) return;
  // Exactly one mention, in any case or spacing, across the whole answer.
  if ((text.match(/for\s+next\s+time/giu) ?? []).length !== 1) return;
  // A real answer must come first, outside any open code block.
  if (!/\p{L}/u.test(before) || (before.match(/```|~~~/g) ?? []).length % 2) return;
  const wording = line.slice(CORRECTION_PROPOSAL_PREFIX.length);
  const length = [...wording].length;
  if (!length || length > CORRECTION_PROPOSAL_MAX || wording !== wording.trim() || /\s{2,}/u.test(wording)) return;
  if (HIDDEN.test(wording) || !ALLOWED.test(wording) || STRAY_APOSTROPHE.test(wording) || /[.,;][^ ]/u.test(wording) || UNSAFE.test(wording)) return;
  // Reject likely proper names while permitting short acronyms such as DM.
  const words = wording.split(' ');
  if (words.length < 2 || !/^\p{Lu}/u.test(words[0]!)) return;
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (words[i-1]!.endsWith('.') && CONTINUATIONS.has(word) && i+1 < words.length) continue;
    const bare = word.replace(/[.,;\-–—]+$/u, '');
    if (/^\p{Lu}/u.test(bare) && !/^\p{Lu}{2,5}$/u.test(bare)) return;
  }
  if (!/[\p{L}]$/u.test(wording.replace(/\.$/, ''))) return;
  return wording;
}
