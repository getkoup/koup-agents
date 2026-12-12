'use client';
import { useState, type ReactNode } from 'react';
import { BOOKING_DIMENSIONS, UPLOAD_DIMENSIONS, type ReportOverview } from '@koup-agents/contracts';
import { useApp } from '../AppProvider';
import { RowDetailsContext } from './AnswerTable';
import { display, sourceForRow, type Link, type ReportKind, type Selection } from './workspaceModel';
import { money, Pages, RecordLink, SourceDialog, Unavailable, useSource, type Target } from './SourceRecords';
import { Skeleton } from '../ui';
import styles from './ReportBlock.module.css';

const labels = {source:'Source',service:'Service',status:'Status',day:'Day',variation:'Variation',offer:'Offer',stage:'Stage'};
const pathFor = (conversation:string,seq:number)=>`/conversations/${conversation}/reports/${seq}`;
type Props = { conversation:string; selection?:Selection; evidence?:Selection; active:boolean; compact?:boolean; children:ReactNode };

function Metrics({report}:{report:ReportOverview}) {
  const parts = report.name==='creative_uploads'?
    [['Pending tasks',report.pending],['Pending files',report.pendingFiles],['Needs attention',report.attention]]:
    [['Bookings',report.total],['DM bookings',report.dm],['Expected USD',report.missing===report.total && report.total>0?'Unpriced':money(report.amount)]];
  return <dl className={styles.metrics}>{parts.map(([label,value])=>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Breakdown({report,path,change}:{report:ReportOverview;path:string;change:(n:number)=>void}) {
  const [target,open]=useState<Target>();
  const task = report.name==='creative_uploads';
  const context = task?'Agent 1 · Current snapshot':`GHL · ${report.from} – ${report.to} · UTC`;
  function inspect(key?:string) {
    const label = key===undefined?(task?'All tasks':'All bookings'):display(key!,report.dimension);
    open({title:label+' · '+report.client,note:context,path,filters:{mode:'rows',kind:task?'tasks':'bookings',dimension:report.dimension,key}});
  }
  const max = Math.max(...report.groups.map(g=>g.count),1);
  return <>
    <table className={styles.table}>
      <thead><tr><th scope="col">{labels[report.dimension]}</th><th scope="col">{task?'Tasks':'Booked'}</th>
        <th scope="col">{task?'Files':'Value'}</th><th scope="col"><span className="sr-only">Details</span></th></tr></thead>
      <tbody>{report.groups.map(g=>{
        const label=display(g.key,report.dimension);
        return <tr key={g.key}>
          <th scope="row"><button type="button" onClick={()=>inspect(g.key)} title={label+' · '+Math.round(g.count/report.total*100)+'%'}>
            {label}<span className={styles.track} aria-hidden><i style={{width:(g.count/max*100)+'%'}}/></span>
          </button></th>
          <td>{g.count}</td><td>{task?g.amount:g.missing===g.count?'—':money(g.amount)}</td>
          <td><button type="button" className={styles.view} aria-label={'View '+label} onClick={()=>inspect(g.key)}>View</button></td>
        </tr>;
      })}</tbody>
      {report.total>0 && <tfoot><tr><th scope="row">{task?'All tasks':'All bookings'}</th><td>{report.total}</td>
        <td>{task?report.amount:report.missing===report.total?'—':money(report.amount)}</td>
        <td><button type="button" className={styles.view} onClick={()=>inspect()} aria-label={task?'View all tasks':'View all bookings'}>View</button></td>
      </tr></tfoot>}
    </table>
    {!report.total && <div className="py-3 text-sm text-muted">{task?'No creative tasks found.':'No bookings in this period.'}</div>}
    <Pages offset={report.offset} next={report.nextOffset} change={change} total={report.groupCount}/>
    <p className={styles.note}>{task?
      'Pending counts tasks in the queue. Uploaded includes verified jobs closed after review. Delivery and spend are separate.' :
      `DM is included. ${report.unlabeled} without a source · ${report.missing} unpriced. Excludes cancellations. Expected value is separate from collected payments.`}</p>
    {target && <SourceDialog target={target} close={()=>open(undefined)}/>}
  </>;
}

function Deck({conversation,link,active,kind}:{conversation:string;link:Link;active:boolean;kind:ReportKind}) {
  const task=kind==='tasks';
  const options:readonly (keyof typeof labels)[] = task?UPLOAD_DIMENSIONS:BOOKING_DIMENSIONS;
  const [dimension,pick]=useState(options.find(d=>d===link.dimension)??options[0]);
  const [offset,change]=useState(0);
  const path = pathFor(conversation,link.seq);
  const {data,error,retry}=useSource<ReportOverview>(path,{kind,dimension,offset},active);
  return <>
    {error?<Unavailable error={error} retry={retry}/>:!data?<Skeleton className="my-2 h-32"/>:<>
      <div className={styles.meta}>{data.name==='creative_uploads'?'Agent 1 · Current snapshot':
        `GHL · Created ${data.from} – ${data.to} UTC`}</div>
      <Metrics report={data}/>
      <div className={styles.picker} role="group" aria-label="Break down by">
        {options.map(k=><button type="button" key={k} aria-pressed={dimension===k} onClick={()=>{pick(k);change(0);}}>{labels[k]}</button>)}
      </div>
      <Breakdown report={data} path={path} change={change}/>
    </>}
  </>;
}

function Surface({conversation,selection,active}:{conversation:string;selection:Selection;active:boolean}) {
  const {clientById}=useApp();
  const {links}=selection;
  const [seq,select]=useState(links[0].seq);
  const [kind,switchKind]=useState<ReportKind>(selection.kind);
  const clientChoices=links.filter((l,i)=>links.findIndex(c=>l.clientId===c.clientId)===i);
  const selected=links.find(l=>l.seq===seq)??links[0];
  const allBookings=links.filter(l=>l.kind==='bookings' && l.clientId===selected.clientId);
  const periods=allBookings.filter((l,i)=>l.period && allBookings.findIndex(c=>l.period===c.period)===i);
  const current=kind==='tasks' ? clientChoices.find(l=>l.clientId===selected.clientId)! : selected;
  const bookings=allBookings[0];
  const source=kind==='bookings' && current.kind==='tasks' ? bookings : current;
  const actual=source?kind:'tasks';
  const link=source??current;
  return <section aria-label="Connected report" className={styles.surface}>
    <div className={styles.header}>
      <div>
        <div className={styles.eyebrow}>{selection.revision?'Updated report':selection.historical?'Current source data':'Connected report'}</div>
        <h3>{clientById(current.clientId)?.name??'Client report'}</h3>
      </div>
      <div className={styles.segment}>
        {bookings && <button type="button" aria-pressed={actual==='bookings'} onClick={()=>switchKind('bookings')}>Bookings</button>}
        <button type="button" aria-pressed={actual==='tasks'} onClick={()=>switchKind('tasks')}>Ad tasks</button>
      </div>
    </div>
    {clientChoices.length>1 && <select aria-label="Report client" value={current.clientId}
      onChange={e=>{const l=clientChoices.find(x=>x.clientId===e.target.value);if(l) select(l.seq);}}>
      {clientChoices.map(l=><option key={l.seq} value={l.clientId}>{clientById(l.clientId)?.name}</option>)}
    </select>}
    {actual==='bookings' && periods.length>1 && <select aria-label="Booking period" value={link.seq} onChange={e=>select(Number(e.target.value))}>
      {periods.map(l=><option key={l.seq} value={l.seq}>{l.period}</option>)}
    </select>}
    <Deck key={link.seq+actual} conversation={conversation} link={link} active={active} kind={actual}/>
  </section>;
}

// The same component catalog is used in chat and the artifact. Historic answers remain intact.
export function ReportBlock({conversation,selection,evidence=selection,active,compact,children}:Props) {
  const {clientById}=useApp();
  const [expanded,setExpanded]=useState(false);
  if (!selection || !evidence) return <>{children}</>;
  const enabled=active||expanded;
  const first=selection.links[0];
  return <RowDetailsContext.Provider value={(h,v)=>{
    const datedClients = h.some(label=>/^(client|account)$/i.test(label)) && evidence.links.every(l=>l.name==='client_summary');
    if (!datedClients && !h.some(label=>/book(?:ed|ings?)|appointment/i.test(label))) return null;
    const row=sourceForRow(evidence.links,h,v,id=>clientById(id)?.name);
    if (!row) return null;
    const client=clientById(row.link.clientId)?.name;
    const group=row.dimension?display(row.key??'',row.dimension):'All bookings';
    return <RecordLink target={{path:pathFor(conversation,row.link.seq),title:group+' · '+client,
      note:'GHL · Booking creation in UTC · Cancellations excluded · '+(row.link.period||'Saved report period'),
      filters:{kind:'bookings',mode:'rows',dimension:row.dimension,key:row.key}}}>{row.dimension?'View matching bookings':'View client bookings'}</RecordLink>;
  }}>
    {selection.hideDeck ? null : compact && !enabled ? <button type="button" className={styles.reopen} onClick={()=>setExpanded(true)}>
      View {selection.kind==='tasks'?'upload tracker':'booking report'} · {clientById(first.clientId)?.name} ↗</button> :
      <div className={styles.wrap}><Surface key={first.seq} conversation={conversation} selection={selection} active={enabled}/></div>}
    {compact && active && !selection.hideDeck && selection.historical?
      <details className={styles.original}><summary>Original answer · Saved before this report</summary>{children}</details>:children}
  </RowDetailsContext.Provider>;
}
