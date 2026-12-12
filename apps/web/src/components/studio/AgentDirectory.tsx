'use client';
import Link from 'next/link';
import { useState } from 'react';
import { GROUP_LABEL, dateTime } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { cx, EmptyState, ErrorState, Facts, Input, Skeleton, Tag } from '../ui';
import { studioApi, type DirectoryAgent } from './api';
import { matchesAgent } from './directory';
import { AgentMark, roleLabel, useOwner } from './parts';

/** Read-only agent configurations for admins. Rendered inside Settings, which supplies the heading. */
export function AgentDirectory() {
  const { isAdmin, session } = useApp();
  if (!isAdmin) return <EmptyState icon="lock" title="Not available to you">Admins can review how agents are set up.</EmptyState>;
  return <Directory key={session.user.id} />;
}

function Directory() {
  const { data, error, loading, reload } = useAsync(() => studioApi.directory(), 'directory');
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  if (loading) return <div className="flex flex-col gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>;
  if (!data) return <ErrorState error={error} onRetry={() => void reload()} compact />;
  const list = data.agents.filter((a) => matchesAgent(a, search));
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Input type="search" aria-label="Find an agent" placeholder="Search agents, teams or models" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:!w-[260px]" />
        <span role="status" className="tabular text-[12.5px] text-muted">{search.trim() && `${list.length} of `}{data.agents.length} roles</span>
      </div>
      {!list.length ? <EmptyState icon="search" title="No agents match" /> : (
        <ul className="divide-y divide-line border-y border-line">
          {list.map((a) => (
            <li key={a.id}>
              <button type="button" aria-expanded={open === a.id} aria-controls={`agent-${a.id}`} onClick={() => setOpen((o) => (o === a.id ? null : a.id))} className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left transition-colors hover:bg-hover">
                <AgentMark agent={a} size={32} />
                <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-[13.5px] font-medium"><span className="truncate">{a.name}</span>{!a.enabled && <Tag tone="lock">Off</Tag>}</span><span className="block truncate text-[12.5px] text-muted">{a.description}</span></span>
                <span className="hidden shrink-0 text-[12.5px] text-muted sm:block">{roleLabel(a)}</span>
                <Icon name="chevron" size={13} className={cx('shrink-0 text-faint transition-transform', open === a.id && 'rotate-90')} />
              </button>
              {open === a.id && <div id={`agent-${a.id}`} className="fade-in px-2 pb-5 pt-1 sm:pl-[52px]"><Configuration a={a} /></div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Configuration({ a }: { a: DirectoryAgent }) {
  const owner = useOwner();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13.5px] leading-relaxed text-muted">{a.description}</p>
      {owner && a.kind === 'ai' && (
        <Link href={`/agents?id=${encodeURIComponent(a.id)}&section=setup`} className="inline-flex w-fit items-center gap-1.5 text-[13px] font-medium text-accent hover:underline">
          Open agent setup <Icon name="arrowRight" size={14} />
        </Link>
      )}
      {a.kind === 'ai' && <div><h3 className="mb-1.5 text-[13px] font-medium">Shared instructions</h3><p className={cx('whitespace-pre-wrap break-words rounded-xl bg-sunken/60 px-3.5 py-3 text-[13.5px] leading-relaxed', !a.instructions && 'text-muted')}>{a.instructions || 'None added. It follows its built-in role.'}</p></div>}
      {a.tools.length > 0 && <div><h3 className="mb-1.5 text-[13px] font-medium">Skills</h3><ul className="flex flex-wrap gap-1.5">{a.tools.map((t) => <li key={t.tool}><Tag title={t.description}>{t.reserved && <Icon name="lock" size={10} />}{t.label}</Tag></li>)}</ul></div>}
      <Facts rows={[
        ['Type', `${roleLabel(a)}${a.templateName ? ` from ${a.templateName}` : ''}`],
        ...(a.accessGroup ? [['Team', GROUP_LABEL[a.accessGroup]] as [string, string]] : []),
        ['Hands work to', a.handsTo.join(', ') || 'Nobody'],
        ...(a.kind === 'ai' ? [['Model', [a.model ?? 'Not set', a.reasoningEffort && `${a.reasoningEffort} effort`, `up to ${a.maxTurns} turns`].filter(Boolean).join(', ')] as [string, string]] : []),
        ...(a.version > 0 ? [['Last changed', `${dateTime(a.updatedAt)}, version ${a.version}`] as [string, string]] : []),
      ]} />
    </div>
  );
}
