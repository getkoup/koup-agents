'use client';
import { useState } from 'react';
import type { AccessLevel } from '@koup-agents/contracts';
import { errorMessage, request } from '@/lib/api';
import { LEVEL_LABEL } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { Icon } from '../icons';
import { Button, Checkbox, ErrorState, Field, InlineError, LoadingBlock, Modal, Notice, Select, Tag, useToast } from '../ui';

interface Specialist {
  id: string;
  name: string;
  enabled: boolean;
  defaultLevel: AccessLevel;
  level: AccessLevel;
  inherited: boolean;
  configuredLevel: AccessLevel | null;
  tools: string[];
  disabledTools: string[];
}
type Overrides = { agents: Specialist[] };
const label = (tool: string) => tool === 'report' ? 'Run standard reports' : tool === 'query_data' ? 'Run flexible queries and open report records'
  : tool.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());

export function SpecialistAccess({ person, userId, edit }: { person: string; userId: string; edit: boolean }) {
  const path = `/user-agents/${encodeURIComponent(userId)}`;
  const { data, error, loading, reload } = useAsync(() => request<Overrides>('GET', path), path);
  const [selected, setSelected] = useState<Specialist | null>(null);
  if (loading && !data) return <LoadingBlock rows={4} />;
  if (error || !data) return <ErrorState compact error={error} onRetry={() => void reload()} />;
  return (
    <>
      <p className="mb-3 text-[13px] text-muted">Built-in specialists inherit group access. Custom agents need an individual assignment. Open a specialist to review individual skill limits.</p>
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
        {data.agents.map((a) => (
          <li key={a.id}>
            <button type="button" onClick={() => setSelected(a)}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-hover">
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium">{a.name}</span>
                <span className="block text-[12px] text-muted">{a.inherited ? (a.id.startsWith('custom_') ? 'Not assigned' : 'Group default') : 'Individual override'}{a.tools.some(t => a.disabledTools.includes(t)) && ' · Skill limits'}</span>
              </span>
              <Tag tone={a.level > 0 ? 'ok' : 'lock'}>{a.enabled === false ? 'Disabled' : LEVEL_LABEL[a.level]}</Tag>
              <Icon name="chevron" className="shrink-0 text-muted" size={14} />
            </button>
          </li>
        ))}
      </ul>
      {selected && (
        <SpecialistEditor agent={selected} userName={person} path={path} edit={edit} onClose={() => setSelected(null)}
          onSaved={() => { setSelected(null); void reload(); }} />
      )}
    </>
  );
}

function SpecialistEditor({ agent, userName, path, edit, onSaved, onClose }: {
  agent: Specialist; userName: string; path: string; edit: boolean; onSaved: () => void; onClose: () => void;
}) {
  const initialLevel = agent.configuredLevel == null ? '' : String(agent.configuredLevel);
  const [level, setLevel] = useState(initialLevel);
  const [disabled, setDisabled] = useState(() => new Set(agent.disabledTools));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const dirty = level !== initialLevel || agent.disabledTools.length !== disabled.size || agent.disabledTools.some((s) => !disabled.has(s));
  const nextLevel = level === '' ? agent.defaultLevel : Number(level);
  const reduced = nextLevel < agent.level;
  const blocked = (tool: string) => agent.level > 0 && agent.tools.includes(tool) && !agent.disabledTools.includes(tool)
    && (nextLevel === 0 || disabled.has(tool));

  const save = async () => {
    if (!edit || busy || !dirty) return;
    setBusy(true);
    setError('');
    try {
      await request('PUT', path, { body: { agentId: agent.id, level: level === '' ? null : Number(level), disabledTools: [...disabled] } });
      toast('ok', `Updated ${agent.name} for ${userName}`);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title={agent.name}
      description={`${userName} · ${LEVEL_LABEL[agent.level]} currently`}
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>{edit ? 'Cancel' : 'Done'}</Button>
        {edit && <Button variant="primary" disabled={!dirty} busy={busy} onClick={() => void save()}>Save specialist</Button>}</>}>
      <div className="space-y-4">
        {error && <InlineError>{error}</InlineError>}
        {edit && dirty && (reduced || agent.tools.some(blocked)) && <Notice tone="warn" title="What changes">
          {reduced && 'Work that needs a higher level can be cancelled. '}
          {reduced && nextLevel === 0 && 'Losing this specialist can hide entire chats. '}
          {blocked('report') && agent.id === 'account_analyst' && 'Direct booking counts will stop. Briefs will pause until access is restored and they are resumed. '}
          {blocked('report') && ['sales_manager', 'meta_manager'].includes(agent.id) && 'Briefs will hide this specialist’s figures. '}
          {blocked('report') && 'Report links from this specialist may stop opening. '}
          {blocked('query_data') && 'Flexible queries and contact details through this specialist will be blocked. '}
          Other specialists keep their own permissions. Written answers are not erased.
        </Notice>}
        <Field label="Access level">
          {(id) => <Select id={id} disabled={!edit || busy} value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">{agent.id.startsWith('custom_') ? 'Not assigned' : 'Use group default'}</option>
            {([0, 1, 2] as const).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
          </Select>}
        </Field>
        <div>
          <h3 className="text-[13.5px] font-medium">Individual skill limits</h3>
          <p className="mt-1 text-[12.5px] text-muted">Uncheck a skill to block it for this person. Checked skills still require the right access level, client and approvals.</p>
        </div>
        {agent.tools.length === 0 ? <p className="text-[13px] text-muted">No tools configured.</p> : (
          <ul className="grid gap-3">
            {agent.tools.map((tool) => (
              <li key={tool}>
                <Checkbox checked={!disabled.has(tool)} disabled={!edit || busy} label={label(tool)} onChange={(enabled) => {
                  const next = new Set(disabled);
                  if (enabled) next.delete(tool); else next.add(tool);
                  setDisabled(next);
                }} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
