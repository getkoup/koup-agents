'use client';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, EmptyState, ErrorState, IconButton, LoadingBlock, Notice } from '../ui';
import { Icon } from '../icons';
import { briefsApi } from './api';
import { BriefDetail } from './BriefDetail';
import { BriefList } from './BriefList';
import { ScheduleForm } from './ScheduleForm';

/** The signed-in person's briefs in a narrow pane. Fills its parent; `client` is an id and opens that client's brief first. */
export default function BriefPanel({ onClose, client }: { onClose?: () => void; client?: string }) {
  return <Panel key={client ?? ''} onClose={onClose} client={client} />;
}

function Panel({ onClose, client }: { onClose?: () => void; client?: string }) {
  const app = useApp();
  const { data, error, reload } = useAsync(() => briefsApi.list(), 'mine');
  // undefined: follow the client from chat. null: the list. Otherwise one brief or the form.
  const [view, setView] = useState<string | null | undefined>(undefined);
  const refresh = useCallback(() => { void reload(); }, [reload]);
  const readOnly = !!app.session.viewingAs;

  const briefs = data?.briefs ?? [];
  const forClient = client ? briefs.filter((b) => b.client.id === client) : [];
  const open = view === undefined ? (forClient.length === 1 ? forClient[0].id : briefs.length === 1 && !client ? briefs[0].id : null) : view;
  const missing = client && data && !forClient.length ? app.clientById(client) : undefined;
  const back = () => setView(null);

  return (
    <section aria-label="Client briefs" className="flex h-full min-h-0 w-full flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-3">
        {open && (briefs.length > 1 || open === 'new') && <IconButton label="All briefs" size="sm" onClick={back}><Icon name="arrowLeft" size={15} /></IconButton>}
        <h2 className="min-w-0 flex-1 truncate px-1 text-[14px] font-medium">Client briefs</h2>
        {!readOnly && open !== 'new' && <IconButton label="New brief" size="sm" onClick={() => setView('new')}><Icon name="plus" size={15} /></IconButton>}
        <Link href="/briefs" aria-label="Open the briefs page" title="Open the briefs page" className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"><Icon name="external" size={14} /></Link>
        {onClose && <IconButton label="Close" size="sm" onClick={onClose}><Icon name="x" size={15} /></IconButton>}
      </header>
      <div className="@container scroll-y min-h-0 flex-1 px-4 py-4">
        {error && !data ? <ErrorState error={error} onRetry={refresh} compact />
          : !data ? <LoadingBlock rows={6} />
          : open === 'new' ? <ScheduleForm prefill={{ client }} onCancel={back} onSaved={(b) => { void reload(); setView(b.id); }} />
          : open ? <BriefDetail key={open} id={open} onChanged={refresh} onDeleted={() => { back(); refresh(); }} />
          : (
            <>
              {missing && briefs.length > 0 && <Notice className="mb-3" icon="calendar" action={readOnly ? undefined : <Button size="sm" onClick={() => setView('new')}>Schedule</Button>}>You have no brief for {missing.name}.</Notice>}
              {briefs.length ? <div className="-mx-2"><BriefList briefs={forClient.length ? forClient : briefs} onSelect={(b) => setView(b.id)} /></div> : (
                <EmptyState icon="calendar" title={missing ? `No brief for ${missing.name}` : 'No briefs yet'} action={readOnly ? undefined : <Button variant="primary" size="sm" onClick={() => setView('new')}>New brief</Button>}>
                  Get a saved report that compares a client&apos;s latest days with the days before.
                </EmptyState>
              )}
            </>
          )}
      </div>
    </section>
  );
}
