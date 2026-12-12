'use client';
import { useEffect, useState } from 'react';
import type { BookingRecord, EntityRecord, RecordPage, SourcePage, TaskRecord } from '@koup-agents/contracts';
import { request, errorMessage } from '@/lib/api';
import { Button, Modal, Skeleton } from '../ui';
import { display } from './workspaceModel';
import styles from './ReportBlock.module.css';

type Filters = Record<string,string|number|undefined>;
export interface Target { path: string; filters: Filters; title: string; note: string }

export function useSource<T>(path: string, filters: Filters, active=true) {
  // Do not issue duplicate reads on every streamed delta. Results cannot cross a filter or tab change.
  const query = JSON.stringify(filters);
  const [attempt,setAttempt] = useState(0);
  const key = [path,query,attempt].join('|');
  const [state,set] = useState<{key:string; data?:T; error?:string}>();
  useEffect(()=>{
    if (!active) { set(undefined); return; }
    let current=true;
    const params: Filters = JSON.parse(query);
    // Empty is an intentional group for records with missing labels.
    if (params.key==='') { delete params.key; params.unlabeled='1'; }
    void request<T>('GET',path,{query:params}).then(data=>{ if (current) set({key,data}); },
      e=>{ if (current) set({key,error:errorMessage(e)}); });
    return ()=>{current=false;};
  },[key,path,query,active]);
  return { ...(active && state?.key===key?state:{}), retry:()=>setAttempt(n=>n+1) };
}

export function Pages({offset,next,change,total,size=10}: {offset:number;next:number|null;change:(n:number)=>void;total?:number;size?:number}) {
  if (!offset && next===null) return null;
  return <div className={styles.pagination}>
    <span>{total!==undefined ? `${offset+1}–${Math.min(total,offset+size)} of ${total}` : 'Page '+(Math.floor(offset/size)+1)}</span>
    <Button size="sm" disabled={offset===0} onClick={()=>change(Math.max(0,offset-size))}>Previous</Button>
    <Button size="sm" disabled={next===null} onClick={()=>next!==null && change(next)}>Next</Button>
  </div>;
}
export function Unavailable({error,retry}:{error:string;retry:()=>void}) {
  return <div role="status" className="flex items-center justify-between gap-2 p-3 text-xs text-muted">
    <span>{error}</span><Button size="sm" variant="ghost" onClick={retry}>Retry</Button></div>;
}
export const money = (n:number|null)=>n===null?'Unpriced':n.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:Number.isInteger(n)?0:2});
const date = (v:string|null,short=false)=>v?new Date(v).toLocaleString('en-US',{timeZone:'UTC',month:'short',day:'numeric',
  ...(short?{}:{year:'numeric'}),hour:'numeric',minute:'2-digit'})+(short?'':' UTC'):'—';
type Value = string | number | null | undefined;
function Fields({items}:{items:[string,Value][]}) {
  return <dl className={styles.fields}>{items.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'—'}</dd></div>)}</dl>;
}
function Booking({b}:{b:BookingRecord}) {
  const c=b.contact;
  return <>
    <h4 className={styles.label}>GHL appointment</h4>
    <Fields items={[[ 'Booking ID',b.id],['Status',display(b.status)],['Booked',date(b.created)],['Starts',date(b.starts)],
      ['Service',b.service],['Category',b.category],['Expected value',money(b.value)],['Calendar',b.calendar],
      ['Booking source',b.source],['Created via',b.createdBy]]}/>
    <h4 className={styles.label}>GHL contact · masked</h4>
    {c?<Fields items={[[ 'Contact reference',c.key],['First seen',date(c.created)],['Contact source',c.source],
      ['Location',[c.city,c.state,c.country].filter(Boolean).join(', ')||null],['Tags',c.tags?.join(' · ')||null],
      ['First-touch campaign',c.campaign],['First-touch ad',c.ad]]}/>:<p className="text-xs text-muted">No linked contact in the available data.</p>}
  </>;
}

function Task({task,path}:{task:TaskRecord;path:string}) {
  const [fileOffset,change]=useState(0);
  const {data,error,retry}=useSource<SourcePage>(path,{kind:'tasks',mode:'rows',task:task.id,fileOffset},task.files>0);
  const row = data?.rows[0];
  const files = row && 'assets' in row ? row.assets : null;
  return <>
    <h4 className={styles.label}>Agent 1 · Creative task</h4>
    <Fields items={[[ 'Task ID',task.id],['Variation',task.variation],['Stage',display(task.stage)],['Offer',task.offer],
      ['Category',task.category],['Created',date(task.created)],['Assigned',task.assigned?.slice(0,10)],['Completed',date(task.completed)],
      ['Planned files',task.planned],['Linked files',task.files],['Upload',display(task.upload)],['Priority',task.priority],
      ['Queued',date(task.queued)],['Due',date(task.due)],['Uploaded',date(task.uploaded)],
      ['Verification',task.verification?display(task.verification):null],['Verified',date(task.verified)],['Attention reason',task.attention]]}/>
    {task.files>0 && <>
      <h4 className={styles.label}>Linked assignments</h4>
      {error?<Unavailable error={error} retry={retry}/>:!data?<Skeleton className="h-12"/>:!files?.length?
        <p className="text-xs text-muted">No matching assignments available.</p>:
        <ul className="space-y-2">{files.map((f,i)=><li className="break-words text-[13px]" key={i}>{fileOffset+i+1}. {f.name??'Unavailable file'}
          <div className="text-xs text-muted">Assignment · {display(f.status)} · Upload · {display(f.upload)}</div></li>)}</ul>}
      <Pages offset={fileOffset} next={fileOffset+25<task.files?fileOffset+25:null} total={task.files} change={change} size={25}/>
    </>}
  </>;
}

export function EntityFields({entity}:{entity:EntityRecord}) {
  return <>{entity.sections.map(section=><div key={section.title} className="mb-4">
    <h4 className={styles.label}>{section.title}</h4>
    <Fields items={section.fields.map(({label,value})=>[label,value])}/>
  </div>)}</>;
}

export function RecordList({target}:{target:Target}) {
  const [offset,change]=useState(0);
  const [selected,pick]=useState<string>();
  const {data,error,retry}=useSource<RecordPage<TaskRecord | BookingRecord | EntityRecord>>(target.path,{...target.filters,offset});
  if (error) return <Unavailable error={error} retry={retry}/>;
  if (!data) return <Skeleton className="h-40"/>;
  return <div>
    {!data.rows.length && <p className="py-3 text-sm text-muted">{target.filters.matchName ? 'No unique match for this name. Use the original record ID.' : 'No matching records for this period and selection.'}</p>}
    {data.rows.map(r=>{
      const entity = 'sections' in r;
      const booking = 'contact' in r;
      const current=r.id===selected;
      const title=entity?r.title:booking?r.service||r.calendar||'Booking':r.title;
      const summary=entity?r.subtitle:booking?[date(r.created,true)+' UTC',r.source||'Unlabeled',display(r.status)].join(' · '):
        [r.variation||'No variation',display(r.upload),r.files+' files'].join(' · ');
      const details=entity?<EntityFields entity={r}/>:booking?<Booking b={r}/>:<Task task={r} path={target.path}/>;
      if (!offset && data.rows.length===1 && data.nextOffset===null) return <div className={styles.drawer} key={r.id}>{details}</div>;
      return <div className={styles.record} key={r.id}>
        <button type="button" aria-expanded={current} onClick={()=>pick(current?undefined:r.id)}>
          <span><strong>{title}</strong><small>{summary}</small></span>
          {booking && <span>{money(r.value)}</span>}
          <span className={styles.view}>{current?'Hide':'View'}</span>
        </button>
        {current && <div className={styles.drawer}>{details}</div>}
      </div>;
    })}
    <Pages offset={offset} next={data.nextOffset} change={n=>{pick(undefined);change(n);}}/>
  </div>;
}

export function SourceDialog({target,close}:{target:Target;close:()=>void}) {
  return <Modal wide open onClose={close} title={target.title} description={target.note}>
    <RecordList key={target.path+JSON.stringify(target.filters)} target={target}/>
  </Modal>;
}
