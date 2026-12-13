import type { AgentId, Client } from '@koup-agents/contracts';
import { mentionedClients } from './clientMatches';
import { parseCommand, type CommandResult } from './commands';

export type ClientQuestion = { current: Client; alternatives: Client[]; command: boolean };
type Scope = { clients: Client[]; clientId: string; agentId: AgentId };
type Turn = { clientId: string; action: CommandResult | null };

function targets(action: CommandResult | null, input: string, clients: Client[]) {
  if (!action || 'artifact' in action) return mentionedClients(input, clients);
  if ('promote' in action) return [];
  if ('error' in action) return action.choices ?? [];
  const id = 'panel' in action ? action.client : new URLSearchParams(action.href.split('?')[1]).get('client');
  return clients.filter(c => c.id === id);
}

// Use the chosen client on the pending operation itself. Updating the picker
// cannot change a command URL or a message already captured by the sender.
function forClient(action: CommandResult | null, clientId: string) {
  if (action && 'panel' in action) return { ...action, client: clientId };
  if (action && 'href' in action) {
    const [path, query] = action.href.split('?');
    const params = new URLSearchParams(query);
    params.set('client', clientId);
    return { ...action, href: path + '?' + params };
  }
  return action;
}

export async function resolveTurn(input: string, scope: Scope, terminal: boolean,
  confirm: (question: ClientQuestion) => Promise<string | null>): Promise<Turn | null> {
  let action = parseCommand(input, scope, terminal);
  const { clients, clientId } = scope;
  const denied = { clientId, action: { error: 'Your access changed. Choose a different client.' } };
  const current = clients.find(c => c.id === clientId);
  if (!current) return clientId ? denied : { action, clientId };
  const matches = targets(action, input, clients);
  const alternatives = matches.filter(c => c.id !== clientId);
  if (!alternatives.length) return { action, clientId };

  const chosen = await confirm({ current, alternatives, command: !!action && !('artifact' in action) });
  if (chosen === null) return null;
  if (chosen !== clientId && !alternatives.some(c => c.id === chosen)) return denied;
  if (action && 'error' in action && action.choices) {
    // Parse all options with one exact match, then apply Keep current if chosen.
    const target = matches.find(c => c.id === chosen) ?? matches[0];
    action = parseCommand(input, { ...scope, clients: [target] }, terminal);
  }
  return { action: forClient(action, chosen), clientId: chosen };
}
