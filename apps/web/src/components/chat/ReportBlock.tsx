'use client';
import { useState, type ReactNode } from 'react';
import { BOOKING_DIMENSIONS, UPLOAD_DIMENSIONS, type ReportOverview } from '@koup-agents/contracts';
import { useApp } from '../AppProvider';
import { RowDetailsContext } from './AnswerTable';
import { display, type Link, type ReportKind, type Selection } from './workspaceModel';
import { rowTargets } from './rowTargets';
import { EntityTable, LinkedRecords } from './LinkedRecords';
import { money, Pages, SourceDialog, Unavailable, useSource, type Target } from './SourceRecords';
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
          <td><button type="button" aria-haspopup="dialog" className={styles.count} onClick={()=>inspect(g.key)}
            aria-label={g.count+' '+(task?'tasks':'bookings')+' for '+label}>{g.count}</button></td><td>{task?g.amount:g.missing===g.count?'—':money(g.amount)}</td>
          <td><button type="button" aria-haspopup="dialog" className={styles.view} aria-label={'View '+label} onClick={()=>inspect(g.key)}>View</button></td>
        </tr>;
      })}</tbody>
      {report.total>0 && <tfoot><tr><th scope="row">{task?'All tasks':'All bookings'}</th><td><button type="button" className={styles.count} onClick={()=>inspect()} aria-haspopup="dialog">{report.total}</button></td>
        <td>{task?report.amount:report.missing===report.total?'—':money(report.amount)}</td>
        <td><button type="button" aria-haspopup="dialog" className={styles.view} onClick={()=>inspect()} aria-label={task?'View all tasks':'View all bookings'}>View</button></td>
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
  const same = links.filter(l=>l.clientId===selected.clientId);
  const byKind = same.filter(l=>l.kind===kind);
  const choices = byKind.length ? byKind : same;
  const link = choices.find(l=>l.seq===seq) ?? choices[0];
  const actual = selection.historical && selection.kind==='tasks' ? 'tasks' : link.kind;
  const picker = choices.filter((l,i)=>choices.findIndex(c=>c.period===l.period && c.entity===l.entity)===i);
  const options = [...new Set(same.map(l=>l.kind))];
  const names={bookings:'Bookings',tasks:'Ad tasks',records:'Records'};
  // Legacy upload questions may rely on a dated client report for access, but
  // shouldn't show the unrelated performance and bookings tools by default.
  const historicalTasks = selection.historical && selection.kind==='tasks';
  return <section aria-label="Connected report" className={styles.surface}>
    <div className={styles.header}>
      <div>
        <div className={styles.eyebrow}>{selection.revision?'Updated report':selection.historical?'Current source data':'Connected report'}</div>
        <h3>{clientById(selected.clientId)?.name??'Client report'}</h3>
      </div>
      {!historicalTasks && options.length>1 && <div className={styles.segment}>
        {options.map(k=><button type="button" key={k} aria-pressed={actual===k} onClick={()=>switchKind(k)}>{names[k]}</button>)}
      </div>}
    </div>
    {clientChoices.length>1 && <select aria-label="Report client" value={selected.clientId}
      onChange={e=>{const l=clientChoices.find(x=>x.clientId===e.target.value);if(l) select(l.seq);}}>
      {clientChoices.map(l=><option key={l.seq} value={l.clientId}>{clientById(l.clientId)?.name}</option>)}
    </select>}
    {!historicalTasks && picker.length>1 && <select aria-label="Report selection" value={link.seq} onChange={e=>select(Number(e.target.value))}>
      {picker.map(l=><option key={l.seq} value={l.seq}>{[l.entity,l.period].filter(Boolean).join(' · ') || 'Original period'}</option>)}
    </select>}
    {actual==='records' && link.entity ?
      <EntityTable key={link.seq} path={pathFor(conversation,link.seq)} active={active} entity={link.entity} period={link.period}/> :
      <Deck key={link.seq+actual} conversation={conversation} link={link} active={active} kind={actual}/>}

  </section>;
}

// The same component catalog is used in chat and the artifact. Historic answers remain intact.
export function ReportBlock({conversation,selection,evidence=selection,active,compact,children}:Props) {
  const {clientById}=useApp();
  if (!selection || !evidence) return <>{children}</>;
  const first=selection.links[0];
  const draw = !selection.hideDeck && (!compact || active);
  const targets=(headers:string[],values:string[],column?:number)=>
    rowTargets(conversation,evidence.links,headers,values,id=>clientById(id)?.name,column);
  function details(headers:string[],values:string[],column?:number) {
    const options=targets(headers,values,column);
    return options.length ? <LinkedRecords options={options}/> : null;
  }
  details.canOpen=(headers:string[],values:string[],column:number)=>targets(headers,values,column).length>0;
  return <RowDetailsContext.Provider value={details}>
    {compact && children}
    {draw && <div className={styles.wrap}><Surface key={first.seq} conversation={conversation} selection={selection} active={active}/></div>}
    {!compact && children}
  </RowDetailsContext.Provider>;
}
