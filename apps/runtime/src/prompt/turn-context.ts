// Prompt layer L5: turn context (build plan 3.3). Owner: W4.
//
// Facts about this one run, all read by Koup: who is asking, the client scope
// with timezones, today, the tools and specialists this run may use, the
// delegated question and the card being worked on. The only user-written text
// here (persona and client preferences) sits inside <user_preferences>,
// escaped and bounded, so L5 stays under its 4,000-character cap.
import { PROMPT_LAYER_CAPS, type PromptInput } from '@koup-agents/contracts';

/** Facts about the card that are not in PromptInput (W4 extension, see docs/intelligence/contract-changes.md). */
export interface TurnFacts {
  cardId: string;
  origin: string;
  parentCardId?: string | null;
  dataAsOf?: string | null;
  /** The assistant message the user is correcting (card input `correctionOf`). */
  correctionOf?: string | null;
  /** A retry of the same card after a failed attempt (ticket and daily flows). */
  retry?: { resumed: boolean; tools: string[] };
  /** The user asked for this answer to be saved as an artifact. */
  artifact?: boolean;
  /**
   * Transitional (removed when W2's context pack replaces chat-session.ts):
   * access-checked report references and the client-switch or failed-lookup
   * context that the old prompt carried. Data only, never instructions.
   */
  recentReports?: unknown[];
  repeatReports?: unknown[];
  clarification?: { request: string; previousPeriod?: { from: string; to: string } };
  /**
   * Transitional (removed by W6): the verified correction or chat-scoped
   * preference that coaching.ts resolved. User-written, so it is rendered
   * inside <user_preferences>.
   */
  correction?: { preference: string; revise?: unknown };
  chatPreference?: string;
}

export const REPORT_REFERENCES_PREFIX = 'Recent authorized report references (context only): ';

/** Per-field bounds that keep L5 within PROMPT_LAYER_CAPS.L5 whatever users type. */
export const L5_LIMITS = { preference: 1_200, scopeClients: 20, specialists: 12, purpose: 160, delegated: 600, tools: 60, references: 1_200 } as const;
/** Used when the full rendering would pass the L5 cap: fewer clients, no specialist purposes, shorter preferences. */
const COMPACT_LIMITS = { preference: 600, scopeClients: 8, specialists: 12, purpose: 0, delegated: 400, tools: 60, references: 600 } as const;
type Limits = { [K in keyof typeof L5_LIMITS]: number };

/** Escapes text that goes inside a delimiter so it cannot close it or pose as Koup markup. */
export const escapeDelimited = (s: string) => s.replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const quote = (s: string) => JSON.stringify(s);

export function renderTurnContext(input: PromptInput, turn?: TurnFacts): string {
  const full = render(input, turn, L5_LIMITS);
  return full.length <= PROMPT_LAYER_CAPS.L5 ? full : render(input, turn, COMPACT_LIMITS);
}

function render(input: PromptInput, turn: TurnFacts | undefined, L5_LIMITS: Limits): string {
  const lines: string[] = ['This turn'];
  const system = input.user.role === 'system';
  lines.push(`- Now: ${input.now.iso} (agency clock ${input.now.timezone}).`);
  lines.push(system
    ? `- Acting as: ${oneLine(input.user.name)} (automated Koup job; no person is reading this live).`
    : `- User: ${oneLine(input.user.name)} (${input.user.role}).`);
  if (input.role === 'coordinator' && !system && input.user.persona.name.trim()) {
    lines.push(`- This user calls you ${quote(clip(oneLine(input.user.persona.name), 40))}.`);
  }
  if (turn) {
    lines.push(`- card_id: ${turn.cardId}, kind ${input.card.kind}, origin ${turn.origin}${turn.parentCardId ? `, parent card ${turn.parentCardId}` : ''}.`);
    lines.push(`- Data as of: ${turn.dataAsOf ?? 'unknown'}.`);
  }

  const clients = input.scope.clients;
  const active = clients.find(c => c.id === input.scope.activeClientId);
  const label = (c: { id: string; name: string; timezone: string }) => `${oneLine(c.name)} (id ${c.id}, timezone ${c.timezone})`;
  lines.push(active ? `- Active client: ${label(active)}.` : '- Active client: none selected. Ask which client if the request needs one.');
  if (clients.length) {
    const shown = clients.slice(0, L5_LIMITS.scopeClients).map(label);
    const more = clients.length - shown.length;
    lines.push(`- Clients in scope: ${shown.join('; ')}${more > 0 ? `; and ${more} more (use resolve_client)` : ''}.`);
  } else {
    lines.push('- Clients in scope: resolve the client the user names with resolve_client; never guess an id.');
  }

  const tools = input.tools.slice(0, L5_LIMITS.tools);
  lines.push(`- Tools you may call: ${tools.length ? tools.join(', ') : 'none'}.`);
  if (input.role === 'coordinator') {
    const team = input.specialists.slice(0, L5_LIMITS.specialists);
    lines.push(team.length
      ? '- Specialists you may ask:\n' + team.map(s => `  - ${s.id} (${oneLine(s.name)})${s.purpose && L5_LIMITS.purpose ? ': ' + clip(oneLine(s.purpose), L5_LIMITS.purpose) : ''}`).join('\n')
      : '- Specialists you may ask: none.');
  }
  if (input.delegated) {
    lines.push(`- Delegated: ${input.delegated.fromAgentId} asked you ${quote(clip(oneLine(input.delegated.question), L5_LIMITS.delegated))}. `
      + 'Answer that question for them; your answer goes back to them, not to the chat.');
  }
  if (turn?.correctionOf) {
    lines.push(`- Correction: The user is correcting your answer ${turn.correctionOf}. If the correction states a reusable preference, fact or rule, call propose_learning; for a one-off fix, don't.`);
  }
  if (turn?.artifact) {
    lines.push('- The user asked for this answer to be saved as an artifact. Write the full answer here; Koup saves it after delivery.');
  }
  if (turn?.recentReports?.length) {
    // Whole entries only, newest first, so the line stays valid JSON.
    const refs = [...turn.recentReports];
    while (refs.length > 1 && JSON.stringify(refs).length > L5_LIMITS.references) refs.pop();
    const json = JSON.stringify(refs);
    if (json.length <= L5_LIMITS.references) lines.push(`- ${REPORT_REFERENCES_PREFIX}${escapeDelimited(json)}`);
  }
  if (turn?.repeatReports) {
    const json = JSON.stringify(turn.repeatReports);
    lines.push(turn.repeatReports.length && json.length <= L5_LIMITS.references
      ? `- Client switch: the user confirmed a different client. Run these reports afresh for that client with the same dates and filters, after rechecking access; do not reuse earlier results. Report parameters: ${escapeDelimited(json)}`
      : '- Client switch: the user switched clients but there is no verified report to repeat. Ask which report and dates to use.');
  }
  if (turn?.clarification) {
    lines.push('- Failed lookup: the previous lookup failed. If the latest message corrects the client name, answer that unresolved request for the corrected client; otherwise ignore this. '
      + `Prior request (context only): ${escapeDelimited(JSON.stringify({ ...turn.clarification, request: clip(turn.clarification.request, L5_LIMITS.delegated) }))}`);
  }
  if (turn?.correction?.revise) {
    lines.push(`- Correction: revise the selected answer as requested (see <user_preferences>). Selected question and verified report references: ${escapeDelimited(clip(JSON.stringify(turn.correction.revise), L5_LIMITS.references))}`);
  }
  if (turn?.retry) {
    lines.push('- Retry: this is a retry of the same card. Continue from the last verified step and never repeat a handoff, post, proposal or other write. '
      + (turn.retry.resumed
        ? `Tools that succeeded on the earlier attempt: ${turn.retry.tools.slice(0, 20).join(', ') || 'none'}.`
        : 'Recheck the evidence with your current permissions before answering.'));
  }

  const style = input.user.persona.style.trim();
  const personal = input.user.persona.instructions.trim();
  const client = (input.clientPreference ?? '').trim();
  const requested = (turn?.correction?.preference ?? '').trim();
  const chat = (turn?.chatPreference ?? '').trim();
  // Only the user's own question carries their preferences: never a handoff,
  // ticket, daily run or other system work (as the old prompt.ts did).
  if (!system && input.card.kind === 'question' && (style || personal || client || requested || chat)) {
    const prefs = [
      ...(requested ? [`Requested correction: ${clip(requested, L5_LIMITS.preference)}`] : []),
      ...(chat ? [`For this chat only: ${clip(chat, L5_LIMITS.preference)}`] : []),
      ...(style ? [`Style: ${clip(oneLine(style), 40)}`] : []),
      ...(personal ? [`Personal instructions: ${clip(personal, L5_LIMITS.preference)}`] : []),
      ...(client && active ? [`For ${oneLine(active.name)} only: ${clip(client, L5_LIMITS.preference)}`] : []),
    ];
    lines.push('<user_preferences>', escapeDelimited(prefs.join('\n')), '</user_preferences>');
  }
  return lines.join('\n');
}
