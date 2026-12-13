'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { errorMessage } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, EmptyState, ErrorState, LoadingBlock, Modal, Notice, Select, Spinner, Tag, useToast } from '../ui';
import { Icon } from '../icons';
import { briefsApi, type Brief, type BriefReportInfo } from './api';
import { briefState, inZone, scheduleText } from './format';
import { ReportView } from './ReportView';
import { ScheduleForm } from './ScheduleForm';

const POLL_MS = 2500;

/** One schedule: its controls and its saved copies. `onChanged` lets the list refresh after any change. */
export function BriefDetail({ id, reportId, onChanged, onDeleted }: { id: string; reportId?: string; onChanged: () => void; onDeleted: () => void }) {
  const app = useApp();
  const toast = useToast();
  const { data, error, reload } = useAsync(() => briefsApi.get(id), id);
  const [picked, setPicked] = useState<string | null>(reportId ?? null);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const running = data?.reports.some((r) => r.status === 'running') || data?.brief.lastReport?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(t);
  }, [running, reload]);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) onChanged();
    wasRunning.current = !!running;
  }, [running, onChanged]);

  if (error && !data) return <ErrorState error={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={8} className="py-6" />;
  const { brief, reports, reportsPrivate } = data;
  const readOnly = !!app.session.viewingAs;
  const killed = app.killSwitch?.enabled === true;
  const st = briefState(brief);

  const act = async (name: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(name);
    try { await fn(); if (done) toast('ok', done); await reload(); onChanged(); } catch (e) { toast('danger', errorMessage(e)); } finally { setBusy(null); }
  };
  const run = () => act('run', async () => { const r = await briefsApi.run(id); setPicked(r.report.id); }, brief.mine ? undefined : `Preparing a brief for ${brief.recipient.name}`);

  if (editing) {
    return <div className="@container"><ScheduleForm brief={brief} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); toast('ok', 'Schedule saved'); void reload(); onChanged(); }} /></div>;
  }

  const current = reports.find((r) => r.id === picked) ?? reports.find((r) => r.status === 'ready') ?? reports[0];
  return (
    <div className="@container">
      <header className="flex flex-col gap-3 border-b border-line pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 break-words font-display text-[24px] leading-tight">{brief.client.name}</h2>
            <Tag tone={st.tone}>{st.label}</Tag>
          </div>
          <p className="mt-1 text-[13px] text-muted">{scheduleText(brief)}. Compares {brief.periodDays} days.{!brief.mine && ` For ${brief.recipient.name}.`}</p>
          {brief.status === 'active' && <p className="text-[13px] text-muted">{killed ? 'Waiting for the kill switch to be turned off' : st.line}</p>}
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" busy={busy === 'run' || running} disabled={killed || !brief.access.ok || !!busy} onClick={() => void run()}>{!running && busy !== 'run' && <Icon name="play" size={13} />}{running ? 'Preparing' : 'Run now'}</Button>
            {brief.status === 'active'
              ? <Button size="sm" busy={busy === 'pause'} onClick={() => void act('pause', () => briefsApi.pause(id), 'Paused. It stays paused until someone resumes it.')}>Pause</Button>
              : <Button size="sm" busy={busy === 'resume'} disabled={!brief.access.ok} onClick={() => void act('resume', () => briefsApi.resume(id), 'Schedule resumed')}>Resume</Button>}
            <Button size="sm" onClick={() => setEditing(true)}><Icon name="edit" size={13} />Edit</Button>
            {brief.mine && brief.access.ok && <Link className="inline-flex items-center gap-1.5 rounded-lg px-2 text-[13px] hover:bg-hover" href={`/dashboards?new=1&client=${brief.client.id}&period=${brief.periodDays}&focus=${brief.includeMeta || brief.includeSales ? 'overview' : 'bookings'}`}><Icon name="chart" size={14}/>Create dashboard</Link>}
            <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>Delete</Button>
          </div>
        )}
        {!brief.access.ok ? <Notice tone="lock" title="Access was removed">{brief.mine ? 'You need' : `${brief.recipient.name} needs`} access to this client and to the Account Analyst. After that is restored, resume the schedule here.</Notice>
          : brief.pauseReason === 'access' && <Notice title="Access is back">The schedule paused when access was removed. Resume it to start again.</Notice>}
      </header>

      <div className="pt-5">
        {reportsPrivate ? (
          <EmptyState icon="lock" title="Reports are private">Only {brief.recipient.name} can open the saved reports.{brief.lastReport && ` The last one ${brief.lastReport.status === 'failed' ? `failed ${timeAgo(brief.lastReport.startedAt)}` : brief.lastReport.status === 'running' ? 'is being prepared' : `was saved ${timeAgo(brief.lastReport.finishedAt)}`}.`}</EmptyState>
        ) : !current ? (
          <EmptyState icon="doc" title="No reports yet">{brief.status === 'active' ? 'The first one is saved at the scheduled time. You can also run it now.' : 'Resume the schedule, or run it now.'}</EmptyState>
        ) : (
          <>
            {reports.length > 1 && (
              <label className="mb-5 flex items-center gap-2 text-[13px] text-muted"><span className="shrink-0">Saved copy</span>
                <Select value={current.id} onChange={(e) => setPicked(e.target.value)} className="w-full max-w-[300px]">
                  {reports.map((r) => <option key={r.id} value={r.id}>{inZone(r.startedAt, brief.timezone)}{r.status === 'failed' ? ', failed' : r.status === 'running' ? ', preparing' : r.trigger === 'manual' ? ', run by hand' : ''}</option>)}
                </Select>
              </label>
            )}
            <Copy key={current.id + current.status} info={current} timezone={brief.timezone} onOpened={onChanged} />
          </>
        )}
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="Delete this brief?" tone="danger"
        description={`The ${brief.client.name} schedule and all its saved reports are deleted. This cannot be undone.`}
        footer={<><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button variant="danger" busy={busy === 'delete'} onClick={async () => {
            setBusy('delete');
            try { await briefsApi.remove(id); setConfirm(false); toast('ok', 'Brief deleted'); onDeleted(); } catch (e) { toast('danger', errorMessage(e)); setBusy(null); }
          }}>Delete</Button></>} />
    </div>
  );
}

function Copy({ info, timezone, onOpened }: { info: BriefReportInfo; timezone: string; onOpened: () => void }) {
  if (info.status === 'running') {
    return <div role="status" className="flex items-center gap-2.5 py-8 text-[13.5px] text-muted"><Spinner />Reading the numbers. This can take a minute.</div>;
  }
  if (info.status === 'failed') return <Notice tone="warn" icon="alert" title="This run did not finish">{info.error}</Notice>;
  return <ReadyCopy info={info} timezone={timezone} onOpened={onOpened} />;
}

function ReadyCopy({ info, timezone, onOpened }: { info: BriefReportInfo; timezone: string; onOpened: () => void }) {
  const { data, error, reload } = useAsync(() => briefsApi.report(info.id), info.id);
  const opened = useRef(false);
  useEffect(() => {
    if (data?.unread && !opened.current) { opened.current = true; onOpened(); }
  }, [data, onOpened]);
  if (error && !data) return <ErrorState error={error} onRetry={() => void reload()} compact />;
  if (!data) return <LoadingBlock rows={7} />;
  return <ReportView report={data} timezone={timezone} />;
}
