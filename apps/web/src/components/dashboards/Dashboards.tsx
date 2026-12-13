'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { Dashboard } from '@koup-agents/contracts';
import { errorMessage, request } from '@/lib/api';
import { useAsync, useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, EmptyState, ErrorState, LoadingBlock, Modal, Notice, Tag, useToast } from '../ui';
import { briefsApi, type BriefContent } from '../briefs/api';
import { briefState, localZone, scheduleText } from '../briefs/format';
import { ReportContent } from '../briefs/ReportView';
import { CreateDashboard, focusLabels, periodLabel, ShareDashboard } from './DashboardForms';

const path = (id:string) => '/dashboards?id=' + encodeURIComponent(id);
const visibility = (d:Dashboard) => !d.mine ? 'Shared with you' : d.everyone ? 'Workspace' :
  d.recipients.length ? `Shared with ${d.recipients.length}` : 'Private';

export function Dashboards() {
  const { session } = useApp();
  const params = useSearchParams();
  const id = params.get('id');
  if (session.viewingAs) return <Notice className="m-6" tone="lock">Return to your account to open dashboards.</Notice>;
  return (
    <div className="scroll-y h-full">
      <main className="mx-auto max-w-[940px] px-5 pb-16 pt-6 sm:px-8 sm:pt-9">
        {id ? <Detail key={id} id={id} /> : <Library />}
      </main>
    </div>
  );
}

function Library() {
  const { clients, session } = useApp();
  const example = clients.find(c=>session.clientIds.includes(c.id))?.name;
  const params = useSearchParams();
  const router = useRouter();
  const list = useAsync(() => request<{dashboards:Dashboard[]}>('GET','/dashboards'),'dashboards');
  const briefs = useAsync(()=>briefsApi.list('mine'),'briefs');
  useBoardEvents(event => { if (event.type === 'board.resumed') { void list.reload(); void briefs.reload(); } });
  const schedules = briefs.data?.briefs.filter(b=>b.access.ok) ?? [];
  const create = () => router.push('/dashboards?new=1');
  return <>
    <header className="mb-7 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="font-display text-[29px] leading-tight">Dashboards</h1>
        <p className="mt-1 text-[13px] text-muted">Saved views of your clients’ latest numbers</p>
      </div>
      <Button variant="primary" onClick={create}><Icon name="plus" size={15} />New dashboard</Button>
    </header>
    {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <LoadingBlock rows={4} /> :
      list.data.dashboards.length ? <ul className="grid gap-3 sm:grid-cols-2">
        {list.data.dashboards.map(d=><li key={d.id}>
          <Link className="block rounded-2xl border border-line bg-surface p-5 transition-colors hover:border-faint" href={path(d.id)}>
            <div className="mb-4 flex items-center justify-between gap-2 text-[13px] text-muted">
              <span className="inline-flex items-center gap-2"><Icon name="chart" size={16} />{focusLabels[d.focus]}</span>
              <Tag>{visibility(d)}</Tag>
            </div>
            <h2 className="break-words text-[17px] font-medium">{d.clientName}</h2>
            <p className="mt-1 text-[13px] text-muted">{periodLabel(d.period)} · compared with the previous period</p>
          </Link>
        </li>)}
      </ul> : <div className="rounded-2xl border border-line bg-surface px-5 py-2">
        <EmptyState icon="chart" title="Start with a client question" action={<Button onClick={create}>Choose a client</Button>}>
          {example ? <>Try “Create a bookings dashboard for {example} for the last 7 days” in chat, or choose a view here.</> : 'Ask the Owner for client and Account Analyst access to get started.'}
        </EmptyState>
      </div>}
    <section className="mt-10">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="font-display text-[21px]">Scheduled briefs</h2>
        <Link className="text-[13px] text-muted hover:text-fg" href="/briefs">Manage briefs</Link>
      </div>
      {briefs.error ? <ErrorState error={briefs.error} onRetry={briefs.reload} /> : !briefs.data ? <LoadingBlock rows={2}/> :
        schedules.length ? <ul className="divide-y divide-line border-y border-line">
          {schedules.map(b=><li key={b.id}>
            <Link href={'/briefs?brief='+b.id} className="flex flex-wrap items-center justify-between gap-2 py-3 hover:bg-hover">
              <span><span className="block font-medium">{b.client.name}</span><span className="text-[13px] text-muted">{scheduleText(b)}</span></span>
              <Tag>{b.lastReport?.unread ? 'New brief' : briefState(b).label}</Tag>
            </Link>
          </li>)}
        </ul> : <p className="text-sm text-muted">No schedules yet. <Link href="/briefs?new=1" className="underline">Schedule a brief</Link></p>}
    </section>
    {params.get('new')==='1' && <CreateDashboard onClose={()=>router.replace('/dashboards')} onSaved={id=>router.replace(path(id))} />}
  </>;
}

function Detail({id}:{id:string}) {
  const {session} = useApp();
  const router = useRouter();
  const toast = useToast();
  const [modal,setModal] = useState<'share'|'remove'|null>(null);
  const [busy,setBusy] = useState(false);
  const route = '/dashboards/'+encodeURIComponent(id);
  const view = useAsync(()=>request<{dashboard:Dashboard;content:BriefContent}>('GET',route),id);
  useBoardEvents(event=>{ if (event.type==='board.resumed') void view.reload(); });
  const back = <Link href="/dashboards" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-fg"><Icon name="arrowLeft" size={14}/>Dashboards</Link>;
  if (view.error) return <>{back}<ErrorState error={view.error} onRetry={view.reload}/></>;
  if (!view.data) return <>{back}<LoadingBlock rows={8}/></>;
  const { dashboard:d, content } = view.data;
  const remove = async () => {
    setBusy(true);
    try { await request('DELETE',route); router.replace('/dashboards'); }
    catch (e) { toast('danger',errorMessage(e)); setBusy(false); }
  };
  return <>
    {back}
    <header className="mb-6 border-b border-line pb-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="break-words font-display text-[28px] leading-tight">{d.clientName}</h1>
        <Tag>{visibility(d)}</Tag>
      </div>
      <p className="mt-1 text-[13px] text-muted">{focusLabels[d.focus]} · {periodLabel(d.period)}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={view.reload} busy={view.loading}><Icon name="refresh" size={14}/>Refresh</Button>
        {d.mine && session.user.canKillSwitch && <Button size="sm" onClick={()=>setModal('share')}><Icon name="users" size={14}/>Share</Button>}
        {(!d.mine || d.everyone || d.recipients.length>0) && <Button size="sm" onClick={async()=>{
          try { await navigator.clipboard.writeText(location.origin+path(d.id)); toast('ok','Dashboard link copied'); }
          catch { toast('danger','Copy the address from your browser.'); }
        }}><Icon name="link" size={14}/>Copy link</Button>}
        {d.mine && <Button size="sm" variant="ghost" onClick={()=>setModal('remove')}>Remove</Button>}
      </div>
    </header>
    <ReportContent content={content} timezone={localZone()} dashboard/>
    {modal==='share' && <ShareDashboard dashboard={d} onClose={()=>setModal(null)} onSaved={()=>{setModal(null);void view.reload();}}/>}
    <Modal open={modal==='remove'} onClose={()=>setModal(null)} title="Remove this dashboard?"
      description="Everyone will lose access to this view. Your client data, chats and scheduled briefs will stay in place."
      footer={<><Button onClick={()=>setModal(null)}>Cancel</Button><Button variant="danger" busy={busy} onClick={remove}>Remove</Button></>}/>
  </>;
}
