import type { PromptInput } from '@koup-agents/contracts';
import { renderTurnContext, type TurnFacts } from '../src/prompt/turn-context.ts';

/** A minimal PromptInput for prompt-layer tests. Override any part. */
export function promptInput(over: Omit<Partial<PromptInput>, 'user'> & { user?: Partial<PromptInput['user']> } = {}): PromptInput {
  const { user, ...rest } = over;
  return {
    agent: { id: 'account_analyst', name: 'Account Analyst', template_agent_id: null },
    role: 'specialist',
    scope: { clients: [] },
    tools: [],
    specialists: [],
    card: { kind: 'question' },
    now: { iso: '2026-12-14T15:00:00.000Z', timezone: 'America/Denver' },
    ...rest,
    user: { id: '00000000-0000-4000-8000-000000000001', name: 'Member', role: 'account_manager',
      persona: { name: 'Mira', style: 'Balanced', instructions: '' }, ...user },
  };
}

/**
 * The L5 turn context the dispatcher renders for a follow-up: the
 * access-checked report references, repeat references and clarification from
 * followupContext (W2 bridge). Replaces the old buildPrompt(card, ctx) checks.
 */
export function turnSeen(context: { recentReports?: unknown[]; repeatReports?: unknown[]; clarification?: TurnFacts['clarification'] } = {}, over: Partial<PromptInput> = {}): string {
  return renderTurnContext(promptInput(over), { cardId: 'card', origin: 'user',
    recentReports: context.recentReports, repeatReports: context.repeatReports, clarification: context.clarification });
}
