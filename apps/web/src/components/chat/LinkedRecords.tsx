'use client';
import {useState} from 'react';
import type { EntityKind, EntityRecord, RecordPage } from '@koup-agents/contracts';
import { Modal, Skeleton } from '../ui';
import { EntityFields, Pages, RecordList, Unavailable, useSource, type Target } from './SourceRecords';
import styles from './ReportBlock.module.css';

export function LinkedRecords({options}:{options:Target[]}) {
  const [index,pick]=useState(0);
  const current=options[index] ?? options[0];
  if (!current) return null;
  return <div className="min-w-0">
    {options.length===1 ? <h4 className={styles.label}>{current.title}</h4> :
      <div className={styles.segment} role="group" aria-label="Related records">
        {options.map((o,i)=><button type="button" key={i} onClick={()=>pick(i)} aria-pressed={current===o}>{o.title}</button>)}
      </div>}
    <p className="my-2 text-xs text-muted">{current.note}</p>
    <RecordList key={current.path+JSON.stringify(current.filters)} target={current}/>
  </div>;
}

const titles = {lead:'Form leads',contact:'GHL contacts',ad:'Ads',ad_set:'Ad sets',campaign:'Campaigns'};
export function EntityTable({path,entity,active,period}:{path:string;entity:EntityKind;active:boolean;period:string}) {
  const [offset,page]=useState(0);
  const [selected,pick]=useState<EntityRecord>();
  const {data,error,retry}=useSource<RecordPage<EntityRecord>>(path,{kind:'entity',entity,offset},active);
  const heading=titles[entity];
  if(error) return <Unavailable error={error} retry={retry}/>;
  if(!data) return <Skeleton className="my-2 h-32"/>;
  return <>
    <p className={styles.meta}>{heading} · {period||'Original reporting period'}</p>
    <table className={styles.table}>
      <thead><tr><th scope="col">{heading}</th><th scope="col">Summary</th><th scope="col">Details</th></tr></thead>
      <tbody>{data.rows.map(r=><tr key={r.id}>
        <th scope="row">{r.title}</th>
        <td className="text-xs text-muted [overflow-wrap:anywhere]">{r.subtitle.replace(/T(\d\d:\d\d):\d\d\.\d+Z/,' $1 UTC')}</td>
        <td><button type="button" className={styles.view} aria-label={'View '+r.title} aria-haspopup="dialog" onClick={()=>pick(r)}>View</button></td>
      </tr>)}</tbody>
    </table>
    {!data.rows.length && <p className="py-3 text-xs text-muted">No matching records.</p>}
    {entity==='lead' && <p className={styles.note}>Individual form submissions only. Reported leads can also include conversations.</p>}
    <Pages offset={offset} next={data.nextOffset} change={page}/>
    {selected && <Modal open wide title={selected.title} description={selected.subtitle} onClose={()=>pick(undefined)}>
      <EntityFields entity={selected}/>
    </Modal>}
  </>;
}
