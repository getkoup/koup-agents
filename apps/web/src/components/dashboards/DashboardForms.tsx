'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { DASHBOARD_FOCUS, DASHBOARD_PERIODS, type Dashboard } from '@koup-agents/contracts';
import { errorMessage, request } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { briefsApi } from '../briefs/api';
import { Button, Checkbox, ErrorState, Field, LoadingBlock, Modal, Notice, Select } from '../ui';

export const focusLabels = {overview:'Client overview',bookings:'Bookings',ads:'Ad spend',sales:'Response times'};
export const periodLabel = (days:number) => days===1 ? 'Latest day' : 'Last '+days+' days';

export function CreateDashboard({onClose,onSaved}:{onClose:()=>void;onSaved:(id:string)=>void}) {
  const params = useSearchParams();
  const options = useAsync(briefsApi.options,'options');
  const me = options.data?.recipients.find(p=>p.me);
  const [client,setClient] = useState(params.get('client') ?? '');
  const [period,setPeriod] = useState<number>(DASHBOARD_PERIODS.find(n=>n===Number(params.get('period'))) ?? 7);
  const [focus,setFocus] = useState<string>(DASHBOARD_FOCUS.find(f=>f===params.get('focus')) ?? 'overview');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const clientId = me?.clients.find(c=>c.id===client || c.name.toLowerCase()===client.toLowerCase())?.id;
  const allowed = (value:string) => value==='ads' ? me?.meta : value==='sales' ? me?.sales : true;
  const ready = clientId && me?.analyst && allowed(focus);
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true); setError('');
    try {
      const {id} = await request<{id:string}>('POST','/dashboards',{body:{clientId,period,focus}});
      onSaved(id);
    } catch(e) { setError(errorMessage(e)); setBusy(false); }
  };
  return <Modal open onClose={onClose} title="New dashboard"
    description="Start with a private view, or reopen your matching dashboard. Each refresh uses the latest available data."
    footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ready} busy={busy} onClick={save}>Open dashboard</Button></>}>
    {options.error ? <ErrorState error={options.error} onRetry={options.reload} compact/> :
      !options.data ? <LoadingBlock/> : !me?.analyst || !me.clients.length ? <Notice tone="lock">You need a client and access to Account Analyst reports.</Notice> :
      <div className="space-y-4">
        <Field label="Client">{id=><Select id={id} value={clientId ?? ''} onChange={e=>setClient(e.target.value)}>
          <option value="">Choose a client</option>
          {me.clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>}</Field>
        <Field label="View" hint={focus==='overview'?'Bookings, ad spend and response times, subject to your access.':undefined}>{id=>
          <Select id={id} value={focus} onChange={e=>setFocus(e.target.value)}>
            {DASHBOARD_FOCUS.map(f=><option key={f} value={f} disabled={!allowed(f)}>{focusLabels[f]}{!allowed(f) && ' · access required'}</option>)}
          </Select>}</Field>
        <Field label="Compare with the previous period">{id=><Select id={id} value={period} onChange={e=>setPeriod(Number(e.target.value))}>
          {DASHBOARD_PERIODS.map(n=><option key={n} value={n}>{periodLabel(n)}</option>)}
        </Select>}</Field>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>}
  </Modal>;
}

export function ShareDashboard({dashboard:d,onClose,onSaved}:{dashboard:Dashboard;onClose:()=>void;onSaved:()=>void}) {
  const options = useAsync(briefsApi.options,'options');
  const people = options.data?.recipients.filter(p=>!p.me && p.analyst && p.clients.some(c=>c.id===d.clientId)) ?? [];
  const [audience,setAudience] = useState(d.everyone?'workspace':d.recipients.length?'people':'private');
  const [ids,setIds] = useState(d.recipients);
  // A background refresh may replace d while this draft is still open.
  const [revision] = useState(d.revision);
  const stale = revision !== d.revision;
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const recipients = audience==='people' ? ids.filter(id=>people.some(p=>p.id===id)) : [];
  const save = async () => {
    if (stale || busy) return;
    setBusy(true); setError('');
    try {
      await request('PATCH','/dashboards/'+d.id,{body:{revision,everyone:audience==='workspace',recipients}});
      onSaved();
    } catch(e) { setError(errorMessage(e)); setBusy(false); }
  };
  return <Modal open onClose={onClose} title={'Share '+d.clientName}
    description="Only people who already have client and Analyst access can open this view. Their own skills determine the figures they see."
    footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={stale || (audience==='people' && !recipients.length)} onClick={save}>Save sharing</Button></>}>
    <div className="space-y-4">
      {stale && <Notice tone="warn">Sharing changed in another tab. Reopen this dialog to review the current audience.</Notice>}
      <Field label="Who can open this dashboard?">{id=><Select id={id} value={audience} onChange={e=>setAudience(e.target.value)}>
        <option value="private">Only me</option><option value="people">Selected teammates</option>
        <option value="workspace">Everyone with access</option>
      </Select>}</Field>
      {audience==='people' && (options.error ? <ErrorState error={options.error} onRetry={options.reload} compact/> :
        !options.data ? <LoadingBlock/> : !people.length ? <Notice>No other teammate has access yet.</Notice> :
        <div className="scroll-y max-h-56 space-y-2">
          {people.map(p=><Checkbox key={p.id} label={p.name} checked={ids.includes(p.id)}
            onChange={checked=>setIds(prev=>checked?[...prev,p.id]:prev.filter(id=>id!==p.id))}/>)}
        </div>)}
      {audience==='workspace' && <Notice icon="users">This includes future teammates who get access to this client.</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
    </div>
  </Modal>;
}
