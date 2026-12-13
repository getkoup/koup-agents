'use client';
import { useEffect, useState } from 'react';
import type { SupportChats, SupportTranscript } from '@koup-agents/contracts';
import { errorMessage, isAuthError, isForbidden, request } from '@/lib/api';
import { clock, dateTime, LEVEL_LABEL, ROLE_LABEL } from '@/lib/format';
import { checkPreview, previewStatus } from '@/lib/support';
import { useAsync } from '@/lib/hooks';
import { useApp } from './AppProvider';
import { POWER_LABEL } from './settings/effectiveAccess';
import { Button, Disclosure, ErrorState, Field, InlineError, LoadingBlock, Notice, plainName, Select } from './ui';

// Mounted instead of every workspace page, including direct chat, card and report links.
export function SupportView({ previewId }: { previewId: string }) {
  const { session: original } = useApp();
  const [generation, setGeneration] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const { data: check, error, loading, reload } = useAsync(
    () => checkPreview(generation, choosing), [previewId, generation, choosing].join(':'),
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [snapshot, setSnapshot] = useState<SupportTranscript | null>(null);
  const [hidden, setHidden] = useState(false);
  const status = previewStatus(original, generation, check);
  const changed = status === 'changed' || isAuthError(error) || isForbidden(error);
  const data = status === 'current' ? check?.access : null;
  const read = data?.read;

  useEffect(() => {
    if (changed) window.location.replace('/');
    if (changed || error || (data && snapshot?.id !== read?.id)) setSnapshot(null);
  }, [changed, error, snapshot, data, read?.id]);

  // Revalidate the read without fetching any more text. Hide on suspension
  // until the server confirms the same preview and read are still current.
  useEffect(() => {
    const visibility = () => {
      setHidden(document.hidden);
      if (!document.hidden) setGeneration(n => n + 1);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);

  useEffect(() => {
    if (busy || loading || hidden || error) return;
    const timer = setTimeout(() => void reload(), read ? 5000 : 30000);
    return () => clearTimeout(timer);
  }, [busy, loading, hidden, error, data, read, reload]);

  useEffect(() => {
    if (!snapshot) return;
    const timer = setTimeout(() => { setSnapshot(null); setGeneration(n => n + 1); },
      Math.max(0, Date.parse(snapshot.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [snapshot]);

  async function open(conversationId: string) {
    setBusy(true); setFailure('');
    try {
      const result = await request<SupportTranscript>('POST', '/view-as/chat', { body: { previewId, conversationId } });
      setSnapshot(result);
    } catch (e) { setFailure(errorMessage(e)); }
    finally {
      setChoosing(false); setGeneration(n => n + 1); setBusy(false);
    }
  }

  async function close() {
    if (!read) return;
    setSnapshot(null); setBusy(true); setFailure('');
    try { await request('DELETE', '/view-as/chat/' + read.id); }
    catch (e) { setFailure(errorMessage(e)); }
    finally { await reload(); setBusy(false); }
  }

  if (changed || hidden) return null;
  if (error) return <ErrorState error={error} onRetry={() => void reload()} />;
  if (!data || !check) return <LoadingBlock rows={5} />;
  const { choices } = check;
  const name = plainName(data.user.displayName);

  return <div className="scroll-y h-full">
    <div className="mx-auto max-w-2xl space-y-5 px-4 py-6 sm:px-8 sm:py-10">
      {failure && <InlineError>{failure}</InlineError>}
      {read ? <>
        <div className="sticky top-0 flex items-center justify-between gap-2 border-b border-line bg-bg py-3">
          <div>
            <h1 className="text-[17px] font-semibold">Read-only chat</h1>
            <p className="text-[13px] text-muted">Logged · Closes at {clock(read.expiresAt)}</p>
          </div>
          <Button busy={busy} onClick={() => void close()}>Close chat</Button>
        </div>
        {snapshot?.id === read.id && Date.parse(read.expiresAt) > Date.now() ? <>
          <p className="text-[13px] text-muted">Snapshot of up to 200 messages. Live updates and linked reports are unavailable.</p>
          {snapshot.messages.length === 0 && <p>No messages in this chat.</p>}
          {snapshot.messages.map((m, i) => <article key={i} className="space-y-1">
            <h2 className="text-[13px] font-medium">{m.role === 'user' ? name : 'Assistant'} <span className="font-normal text-muted">· {dateTime(m.createdAt)}</span></h2>
            <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{m.content}</p>
          </article>)}
        </> : !busy && <Notice tone="lock">A chat was opened in this preview. Close it before starting a new logged read.</Notice>}
      </> : <>
        <header>
          <h1 className="text-[22px] font-semibold">Permissions &amp; layout</h1>
          <p className="mt-1 text-[13px] text-muted">{name} · {ROLE_LABEL[data.user.role]}{data.user.canAdmin && ' · Admin'}</p>
        </header>
        <section className="divide-y divide-line rounded-xl border border-line bg-surface px-4 text-[13px]">
          <Disclosure className="py-3" label="Assigned clients" meta={String(data.clients.length)}>
            {data.clients.length ? <ul className="scroll-y max-h-44">{data.clients.map((client, i) => <li key={i}>{client}</li>)}</ul> : 'No assigned clients'}
          </Disclosure>
          <div className="flex flex-wrap justify-between gap-2 py-3"><span className="text-muted">Approvals</span>{POWER_LABEL[data.user.approvalPower]}</div>
          <div className="flex flex-wrap justify-between gap-2 py-3"><span className="text-muted">Private activity</span>{data.activity.running} running · {data.activity.waiting} queued or waiting</div>
        </section>
        <section className="space-y-3">
          <h2 className="text-sm font-medium">Chat support</h2>
          <p className="text-[13px] text-muted">Chat titles and messages are hidden. You can read one chat for five minutes. The audit log records which chat you open.</p>
          {choosing && choices
            ? <Chooser chats={choices.chats} busy={busy} open={open} cancel={() => setChoosing(false)} />
            : <Button disabled={busy} onClick={() => { setFailure(''); setChoosing(true); }}>Choose a chat</Button>}
        </section>
        <p className="text-[12px] text-muted">Reports still require client access and an enabled data source.</p>
        <table className="w-full text-left text-[13px]">
          <thead className="text-muted"><tr>{['Specialist', 'Access', 'Reports', 'Queries'].map(label =>
            <th key={label} className="py-2 pr-1 font-medium">{label}</th>)}</tr></thead>
          <tbody>{data.specialists.map((agent, i) => <tr key={i} className="border-t border-line">
            <td className="py-2.5 pr-2 [overflow-wrap:anywhere]">{agent.name}</td>
            <td className="pr-2">{agent.enabled ? LEVEL_LABEL[agent.level] : 'Disabled'}</td>
            <td>{agent.reports ? 'Yes' : agent.bookings ? 'Bookings only' : 'No'}</td><td>{agent.queries ? 'Yes' : 'No'}</td>
          </tr>)}</tbody>
        </table>
      </>}
    </div>
  </div>;
}

function Chooser({ chats, busy, open, cancel }: {
  chats: SupportChats['chats']; busy: boolean; open: (id: string) => Promise<void>; cancel: () => void;
}) {
  const [selected, setSelected] = useState('');
  const valid = chats.some(chat => chat.id === selected);
  useEffect(() => { if (!valid) setSelected(''); }, [valid]);
  return <>
    {chats.length === 0 ? <Notice>No eligible chats.</Notice> :
      <Field label="Recent chats" hint="Match the last update and the first eight characters of the chat ID.">
        {id => <Select id={id} disabled={busy} value={selected} onChange={e => setSelected(e.target.value)}>
          <option value="">Select a chat</option>
          {chats.map(chat => <option key={chat.id} value={chat.id}>{dateTime(chat.updatedAt)} · {chat.id.slice(0, 8)}</option>)}
        </Select>}
      </Field>}
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" busy={busy} disabled={!valid} onClick={() => void open(selected)}>Log access and read chat</Button>
      <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
    </div>
  </>;
}
