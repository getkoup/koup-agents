'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { GROUP_LABEL, LEVEL_LABEL, dateTime } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, cx, EmptyState, ErrorState, Facts, Input, Notice, Skeleton, Tag } from '../ui';
import { studioApi, type DirectoryAgent } from './api';
import { agentTotals, matchesAgent, sameAssignments, studioName } from './directory';
import { AgentMark, roleLabel, Stats, useLiveReload, useOwner } from './parts';

export function AgentDirectory() {
  const { session } = useApp();
  return <Directory key={session.user.id} />;
}

function Directory() {
  const { agents, isAdmin, session, refreshAgents } = useApp();
  const owner = useOwner();
  const { data, error, loading, reload } = useAsync(() => studioApi.directory(isAdmin), String(isAdmin));
  useLiveReload(reload);
  const stale = data && !sameAssignments(data.agents, agents);
  useEffect(() => {
    if (stale) void refreshAgents();
  }, [stale, data, refreshAgents]);
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  if (loading) return <div className="flex flex-col gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>;
  if (!data || error) return <ErrorState error={error} onRetry={() => void reload()} compact />;
  if (stale) return <Notice icon="lock">Updating specialist access… <Button size="sm" onClick={() => void reload()}>Retry</Button></Notice>;
  const totals = agentTotals(data.agents);
  const name = (a: DirectoryAgent) => a.id === 'mother' && !isAdmin ? session.persona?.name || studioName(a) : studioName(a);
  const list = data.agents.filter((a) => matchesAgent(a, search) || name(a).toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <div>
      <Stats items={[
        { label: 'System AI', value: totals.system },
        { label: 'Custom AI', value: totals.custom },
        { label: 'Live runs', value: totals.instances, tone: 'accent' },
      ]} />
      <p className="mt-2 text-[12.5px] text-muted">
        {totals.total} AI {totals.total === 1 ? 'agent' : 'agents'} {isAdmin ? 'in the workspace' : 'available to you'}. Each active instance counts as one run {owner ? 'across the team' : 'for your account'}.
      </p>
      <div className="mb-3 mt-5 flex flex-wrap items-center justify-between gap-2">
        <Input type="search" aria-label="Find an agent or skill" placeholder="Search agents or skills" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:!w-[260px]" />
        <span role="status" className="tabular text-[12.5px] text-muted">{search.trim() && `${list.length} of `}{data.agents.length} {isAdmin ? 'roles' : 'agents'}</span>
      </div>
      {!list.length ? <EmptyState icon="search" title={search.trim() ? 'No agents match' : 'No agents available'} /> : (
        <ul className="divide-y divide-line border-y border-line">
          {list.map((a) => (
            <li key={a.id}>
              <button type="button" aria-expanded={open === a.id} aria-controls={`agent-${a.id}`} onClick={() => setOpen((o) => (o === a.id ? null : a.id))} className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left transition-colors hover:bg-hover">
                <AgentMark agent={a} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] font-medium">
                    <span className="break-words">{name(a)}</span>
                    {!a.enabled && <Tag tone="lock">Off</Tag>}
                    {a.counts.running > 0 && <Tag tone="accent">{a.counts.running} running</Tag>}
                  </span>
                  <span className="block text-[12.5px] text-muted">
                    {roleLabel(a)}{a.kind === 'ai' && a.enabled && a.accessGroup && ` · ${LEVEL_LABEL[a.myLevel]}`}
                    {a.myLevel > 0 && a.kind === 'ai' && ` · ${a.tools.filter((t) => t.allowed).length} skills available to you`}
                  </span>
                  <span className="block truncate text-[12.5px] text-muted">{a.description}</span>
                </span>
                <Icon name="chevron" size={13} className={cx('shrink-0 text-faint transition-transform', open === a.id && 'rotate-90')} />
              </button>
              <div hidden={open !== a.id} id={`agent-${a.id}`} className="px-2 pb-5 pt-1 sm:pl-[52px]">
                {open === a.id && <Configuration a={a} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Configuration({ a }: { a: DirectoryAgent }) {
  const { session } = useApp();
  const owner = useOwner();
  const ai = a.kind === 'ai';
  const canChat = ai && a.myLevel > 0 && !session.viewingAs;
  const coordinator = a.id === 'mother';
  const agent = encodeURIComponent(a.id);
  return (
    <div className="flex flex-col gap-4">
      <p className="break-words text-[13.5px] leading-relaxed text-muted">{a.description}</p>
      {(canChat || (owner && ai)) && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-[13px] font-medium text-accent">
          {canChat && <Link className="hover:underline" href={`/?agent=${agent}`}>Chat</Link>}
          {canChat && <Link className="hover:underline" href={coordinator ? '/settings/personal' : `/settings/personal?suggest=&agent=${agent}`}>{coordinator ? 'Edit my preferences' : 'Suggest a change'}</Link>}
          {owner && <>
            <Link className="hover:underline" href={`/agents?id=${agent}&section=setup`}>Shared setup</Link>
            <Link className="hover:underline" href={`/agents?id=${agent}&section=history`}>Version history</Link>
            {a.accessGroup && !coordinator && <Link className="hover:underline" href="/settings/people">Manage access</Link>}
          </>}
        </div>
      )}
      {ai && a.instructions !== undefined && <div><h3 className="mb-1.5 text-[13px] font-medium">Shared rules &amp; instructions</h3><p className={cx('whitespace-pre-wrap break-words rounded-xl bg-sunken/60 px-3.5 py-3 text-[13.5px] leading-relaxed', !a.instructions && 'text-muted')}>{a.instructions || 'None added. It follows its built-in role.'}</p></div>}
      {a.id === 'client_liaison' && <Notice>Only an incoming client message can trigger a handoff from this agent.</Notice>}
      <Facts rows={[
        ['Type', `${roleLabel(a)}${a.templateName ? ` from ${a.templateName}` : ''}`],
        ...(a.accessGroup ? [['Team', GROUP_LABEL[a.accessGroup]] as [string, string]] : []),
        ...(a.handsTo && !coordinator ? [['Configured handoffs', a.handsTo.join(', ') || 'None'] as [string, string]] : []),
        ...(ai && a.myLevel > 0 ? [[coordinator ? 'Routes your questions to' : 'Handoffs for you', a.myHandoffs.join(', ') || 'None'] as [string, string]] : []),
        ...(ai && a.model !== undefined ? [['Model', [a.model ?? 'Not set', a.reasoningEffort && `${a.reasoningEffort} effort`, `up to ${a.maxTurns} turns`].filter(Boolean).join(', ')] as [string, string]] : []),
        ...(a.version ? [['Last changed', `${dateTime(a.updatedAt)}, version ${a.version}`] as [string, string]] : []),
      ]} />
      {ai && (a.tools.length ? <div>
        <h3 className="text-[13px] font-medium">{a.instructions !== undefined ? 'Configured skills' : 'Skills available to you'}</h3>
        <ul className="divide-y divide-line">
          {a.tools.map((t) => <li key={t.tool} className="py-2 text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{t.label}{t.reserved && <span className="text-muted"> · Built in</span>}</span>
              {a.instructions !== undefined && <Tag tone={t.allowed ? 'ok' : 'lock'}>{t.allowed ? 'Available to you' : 'Unavailable to you'}</Tag>}
            </div>
            <p className="mt-0.5 text-[12.5px] text-muted">{t.description}</p>
          </li>)}
        </ul>
      </div> : <Notice icon="lock">No skills available.</Notice>)}
    </div>
  );
}
