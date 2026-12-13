'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ArtifactPin } from '@koup-agents/contracts';
import { request } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useAsync, useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, EmptyState, ErrorState, Input, LoadingBlock, PageTitle } from '../ui';
import { pinnedLinks } from './artifactLibrary';
import { useAgentLabels } from './useAgentLabels';

export function PinnedLibrary() {
  const { session } = useApp();
  return session.viewingAs ? null : <Library key={session.user.id} />;
}

function Library() {
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()),250);
    return () => clearTimeout(timer);
  },[search]);
  const [generation, setGeneration] = useState(0);
  const [hidden, setHidden] = useState(false);
  useBoardEvents(event => { if (event.type === 'board.resumed') setGeneration(n => n + 1); });
  useEffect(() => {
    const visibility = () => {
      setHidden(document.hidden);
      if (!document.hidden) setGeneration(n => n + 1);
    };
    document.addEventListener('visibilitychange',visibility);
    return () => document.removeEventListener('visibilitychange',visibility);
  },[]);
  return <div className="scroll-y h-full">
    <div className="mx-auto w-full max-w-[760px] px-5 pb-16 pt-6 md:pt-10">
      <PageTitle sub="Only you can see these pins. Each opens the saved view in its original chat.">Pinned library</PageTitle>
      <div className="relative mb-5 mt-6">
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
        <Input type="search" aria-label="Search pinned views" placeholder="Search by title, chat or agent" maxLength={120} value={search}
          onChange={e => setSearch(e.target.value)} className="!h-11 !rounded-xl !pl-9" />
      </div>
      {!hidden && <PinPage key={generation + '/' + term} search={term} />}
    </div>
  </div>;
}

function PinPage({ search }: {search:string}) {
  const { label } = useAgentLabels();
  const [pages, setPages] = useState<{before:string; messageId:string}[]>([]);
  const page = pages.length;
  const { data, error, reload } = useAsync(
    () => request<{pins:ArtifactPin[]; more:boolean}>('GET','/artifacts/pinned',{query:{search,...pages.at(-1)}}),String(page));
  if (error) return <ErrorState error={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock />;
  if (!data.pins.length && !page && !search) return <EmptyState icon="bookmark" title="No pins yet" className="mt-10">
    Choose <strong>Save as artifact</strong> on an answer, then <strong>Pin</strong> the view you want to keep here.
  </EmptyState>;
  const shown = pinnedLinks(data.pins,label);
  const last = data.pins.at(-1);
  return <>
    {shown.length ? <ul className="divide-y divide-line border-y border-line">
      {shown.map(pin => <li key={pin.messageId}>
        <Link href={pin.href} prefetch={false} className="flex items-center gap-3 rounded-lg px-2 py-4 hover:bg-hover">
          <Icon name="bookmark" size={17} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium">{pin.title}</span>
            <span className="mt-1 block truncate text-[13px] text-muted">{pin.conversationTitle}</span>
            <span className="block text-[12px] text-faint">{pin.agent} · <time dateTime={pin.createdAt}>{dateTime(pin.createdAt)}</time></span>
          </span>
          <Icon name="chevron" size={16} className="shrink-0 text-faint" />
        </Link>
      </li>)}
    </ul> : <p role="status" className="py-6 text-sm text-muted">No matching pins.</p>}
    {(page > 0 || data.more) && <div className="mt-4 flex items-center justify-between gap-2">
      <Button size="sm" disabled={!page} onClick={() => setPages(pages.slice(0,-1))}>Newer pins</Button>
      <span className="text-xs text-muted">Page {page+1}</span>
      <Button size="sm" disabled={!data.more} onClick={() => last && setPages([...pages,{before:last.createdAt,messageId:last.messageId}])}>Older pins</Button>
    </div>}
  </>;
}
