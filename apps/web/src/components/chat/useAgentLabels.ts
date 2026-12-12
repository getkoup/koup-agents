import { agentName } from '@/lib/format';
import { useApp } from '../AppProvider';

export function useAgentLabels() {
  const { agentById, session } = useApp();
  const personal = session.persona?.name || 'My agent';
  const label = (id?: string | null) => id === 'mother' ? personal : agentById(id)?.name ?? agentName(id);
  return { label, personal };
}
