'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BOOKING_STATUSES, type CreativeReport } from '@koup-agents/contracts';
import { errorMessage, request } from '@/lib/api';
import { useApp } from '../AppProvider';
import { Button, Input, Select, Skeleton } from '../ui';
import { LinkedRecords } from './LinkedRecords';
import { adTargets } from './rowTargets';
import { AnswerTable, RowDetailsContext } from './AnswerTable';
import { creativeEvents, type Artifact } from './artifacts';
import type { RunView } from './runs';

export function CreativeExplorer({ conversation, run, visible, updates=[] }: { updates?: Artifact['creativeUpdates']; conversation: string; run?: RunView; visible: boolean }) {
  const { clientById } = useApp();
  const [seq, setSeq] = useState<number>();
  const entries = creativeEvents(run,updates);
  const selected = entries.find(e => e.seq === seq) ?? entries[0];
  if (!selected) return null;
  return (
    <section aria-label="Explore creatives" className="mb-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-xl">Creative performance</h2>
        <Link href="/settings/about#report-definitions" className="text-xs text-muted underline underline-offset-4 hover:text-fg">How reports count</Link>
      </div>
      {entries.length > 1 && <Select aria-label="Client and report period" value={selected.seq} onChange={e => setSeq(Number(e.target.value))}>
        {entries.map((e,i) => <option key={e.seq} value={e.seq}>
          {clientById(e.clientId)?.name || 'Report ' + (i + 1)}{e.period ? ' · ' + e.period : ' · Original period'}
        </option>)}
      </Select>}
      <LiveReport key={selected.seq} path={`/conversations/${conversation}/creatives/${selected.seq}`} visible={visible} />
      <h3 className="mt-6 border-t border-line pt-4 text-xs font-medium uppercase tracking-wide text-muted">Original answer</h3>
    </section>
  );
}

type Filters = { from?: string; to?: string; statuses?: string; offset?: number };
function LiveReport({ path, visible }: { path: string; visible: boolean }) {
  const [query, setQuery] = useState<Filters>({});
  const [report, setReport] = useState<CreativeReport>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    let current = true;
    setError('');
    void request<CreativeReport>('GET', path, { query }).then(result => {
      if (current) setReport(result);
    }, e => {
      if (current) { setReport(undefined); setError(errorMessage(e)); }
    });
    return () => { current = false; };
  }, [path, query, visible]);
  const apply = (next: Filters) => { setReport(undefined); setQuery(next); };
  if (error) return <div role="alert" className="py-4 text-sm text-danger">{error}
    <Button size="sm" className="ml-2" onClick={() => apply({})}>Reset filters</Button>
  </div>;
  if (!report) return <Skeleton className="my-4 h-40" />;
  const { from, to, statuses, totals, sources, currency, totalAds, rows, nextOffset } = report;
  const offset = query.offset ?? 0;
  const ratio = (n: number | null) => n === null ? '—' : n.toFixed(2) + '×';
  const currencyFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cost = (n: number | null) => n === null ? '—' : currencyFormat.format(n);
  const observed = (value: number) => sources.metaComplete || value ? value : null;
  const labels = [
    ['Spend · ' + currency, cost(observed(totals.spend))], ['Leads', observed(totals.leads) ?? '—'],
    ['Meta bookings', totals.bookings ?? '—'], ['Value · USD', cost(totals.bookingValue)], ['Booking ROAS', ratio(totals.bookingRoas)],
  ];
  const names = new Set<string>();
  return <>
    <p className="my-3 text-[13px] text-muted">{report.client} · {totalAds} ads · Current data · {report.timezone}</p>
    <form className="mb-3 flex flex-wrap items-end gap-2 text-xs" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      apply({ from: String(form.get('from')), to: String(form.get('to')), statuses: form.getAll('status').join(',') || BOOKING_STATUSES.join(',') });
    }}>
      <label className="min-w-0 flex-1 basis-32">From<Input className="mt-1 !h-8 !text-xs" type="date" required name="from" defaultValue={from} /></label>
      <label className="min-w-0 flex-1 basis-32">To<Input className="mt-1 !h-8 !text-xs" type="date" required name="to" defaultValue={to} /></label>
      <Button type="submit" size="sm">Apply</Button>
      <div className="flex w-full items-center gap-1">
        <span className="pr-1 text-muted">Ending {to}</span>
        {[3,7,30].map(days => <Button key={days} size="sm" variant="ghost" type="button" onClick={() => {
          const start = new Date(Date.parse(to) - (days - 1) * 86_400_000).toISOString().slice(0,10);
          apply({ from: start, to, statuses: statuses.join(',') });
        }}>{days} days</Button>)}
      </div>
      <details className="w-full text-muted">
        <summary className="cursor-pointer py-1">{statuses.length === BOOKING_STATUSES.length ? 'All booking statuses' : statuses.join(', ')}</summary>
        <div className="flex flex-wrap gap-3 py-2">
          {BOOKING_STATUSES.map(status => <label key={status} className="inline-flex items-center gap-1.5 capitalize">
            <input type="checkbox" name="status" value={status} defaultChecked={statuses.includes(status)} />{status === 'noshow' ? 'No show' : status}
          </label>)}
        </div>
        Clear all to reset the status filter.
      </details>
    </form>
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-3 rounded-xl border border-line bg-sunken p-3">
      {labels.map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="text-xs text-muted">{label}</dt><dd className="mt-1 break-words text-base font-medium tabular-nums">{value}</dd>
      </div>)}
    </dl>
    <p className="my-3 text-xs leading-relaxed text-muted">
      {sources.attributionAvailable ? <>Exact Meta ad matches{statuses.includes('cancelled')?', including cancellations':''}. Expected value excludes {totals.unpriced} {totals.unpriced === 1 ? 'booking' : 'bookings'} without a price. Payments are separate.</> : 'Attribution unavailable. Check source connections before comparing bookings.'}
      {report.warning && <span className="mt-1 block">{report.warning}</span>}
    </p>
    {rows.length ? <div className="md"><RowDetailsContext.Provider value={(headers,values,column)=>{
      const adId=values[headers.indexOf('Ad ID')];
      const ad=rows.find(r=>r.adId===adId);
      if (!ad) return null;
      const options=adTargets(path.replace('/creatives/','/reports/'),'ad',{recordId:adId},headers,column,
        report.client+' · '+from+' – '+to+' · '+report.timezone,{from,to},statuses.join(','));
      return <LinkedRecords options={options}/>;
    }}><AnswerTable>
      <thead><tr><th>Creative</th><th>Spend ({currency})</th><th>Leads</th><th>Bookings</th><th>Value (USD)</th><th>ROAS</th><th>Unpriced</th><th>Headline</th><th>Ad ID</th></tr></thead>
      <tbody>{rows.map(r => {
        const name = r.ad || 'Untitled';
        const label = names.has(name) ? name + ' · ' + r.adId.slice(-8) : name;
        names.add(name);
        return <tr key={r.adId}><td><span title={label} className="block w-[clamp(88px,27cqw,164px)] break-all leading-snug">{label}</span></td><td>{cost(observed(r.spend))}</td><td>{observed(r.leads) ?? '—'}</td><td>{r.bookings ?? '—'}</td>
          <td>{cost(r.bookingValue)}</td><td>{ratio(r.bookingRoas)}</td><td>{r.unpriced ?? '—'}</td><td><span title={r.headline ?? undefined} className="block w-48 truncate">{r.headline ?? '—'}</span></td>
          <td><span title={r.adId} className="block w-32 truncate">{r.adId}</span></td></tr>;
      })}</tbody>
    </AnswerTable></RowDetailsContext.Provider></div> : <p className="text-sm">No matching ads in this period.</p>}
    {(offset > 0 || nextOffset !== null) && <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">
      <span className="mr-auto">Table and charts cover ads {offset + 1}–{offset + rows.length} of {totalAds}. Totals include all ads.</span>
      <Button size="sm" disabled={!offset} onClick={() => apply({ ...query, offset: Math.max(0,offset-250) })}>Previous set</Button>
      <Button size="sm" disabled={nextOffset === null} onClick={() => apply({ ...query, offset: nextOffset ?? 0 })}>Next set</Button>
    </div>}
  </>;
}
