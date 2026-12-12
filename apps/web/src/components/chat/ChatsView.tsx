'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAgentLabels } from './useAgentLabels';
import { timeAgo } from '@/lib/format';
import { useApp } from '../AppProvider';
import { bucket, useConvAgents, useConversationActions } from '../Shell';
import { Button, EmptyState, IconButton, Input, PageTitle, Skeleton } from '../ui';
import { Icon } from '../icons';

/** Every chat, searchable. Archive replaces delete (the API has no delete). */
export function ChatsView() {
  const { conversations, conversationsLoaded, session } = useApp();
  const { label } = useAgentLabels();
  const agents = useConvAgents();
  const { archive } = useConversationActions();
  const router = useRouter();
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? conversations.filter((c) => c.title.toLowerCase().includes(s)) : conversations;
  }, [conversations, q]);
  const groups = useMemo(() => bucket(shown), [shown]);
  return (
    <div className="scroll-y h-full">
      <div className="mx-auto w-full max-w-[760px] px-5 pb-16 pt-6 md:pt-10">
        <PageTitle actions={!session.viewingAs && <Button variant="primary" onClick={() => router.push('/')}><Icon name="plus" size={15} />New chat</Button>}>Chats</PageTitle>
        <div className="relative mt-6">
          <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <Input aria-label="Search your chats" placeholder="Search your chats" value={q} onChange={(e) => setQ(e.target.value)} className="!h-11 !rounded-xl !pl-9" />
        </div>
        <p className="mt-3 text-[12.5px] text-muted">{conversationsLoaded ? `${shown.length} chat${shown.length === 1 ? '' : 's'}${q.trim() ? ` matching “${q.trim()}”` : ''}` : ' '}</p>
        {!conversationsLoaded ? (
          <div className="mt-4 flex flex-col gap-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : shown.length === 0 ? (
          <EmptyState icon="chats" title={q.trim() ? 'No chats match' : 'No chats yet'} className="mt-10">{q.trim() ? 'Try a different word.' : 'Start one and it will show up here.'}</EmptyState>
        ) : groups.map((g) => (
          <section key={g.label} className="mt-6">
            <h2 className="mb-1 text-[12px] font-medium text-faint">{g.label}</h2>
            <ul className="divide-y divide-line border-y border-line">
              {g.items.map((c) => {
                const a = agents[c.id] ?? c.pinnedAgentId;
                return (
                  <li key={c.id} className="group relative">
                    <Link href={`/c/${c.id}`} className="flex flex-col px-2 py-3 pr-12 transition-colors hover:bg-hover">
                      <span className="truncate text-[14px]">{c.title}</span>
                      <span className="text-[12.5px] text-muted">{label(a ?? 'mother')} · {timeAgo(c.updatedAt)}</span>
                    </Link>
                    {!session.viewingAs && <IconButton label={`Archive “${c.title}”`} className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={() => void archive(c)}><Icon name="archive" size={15} /></IconButton>}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
