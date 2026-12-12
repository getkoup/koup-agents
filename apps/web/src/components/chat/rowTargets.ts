import type { EntityKind } from '@koup-agents/contracts';
import type { Target } from './SourceRecords';
import { sourceForRow, type Link } from './workspaceModel';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const total=/^(?:grand total|total|all|all clients|all bookings)$/i;
const segment=/^(?:city|location|state|country|category|region|form|pipeline|owner|stage|rep|salesperson|week|month|hour|channel|team|agent|variation|offer|tag|medium|platform|type|segment|audience|device|age|gender|placement|period|date range|network|objective|market|branch|location id)$/;
const personal=/^(?:lead|contact|booking|appointment)(?: name| id)?$/;
const ads = [
  ['ad',/^(?:ad|creative)(?: name)?$/, /^(?:ad|creative) id$/,'Ad'],
  ['ad_set',/^ad ?set(?: name)?$/, /^ad ?set id$/,'Ad set'],
  ['campaign',/^campaign(?: name)?$/, /^campaign id$/,'Campaign']
] as const;
type Filters = Target['filters'];
const labelFor=(v:string)=>v.trim().replaceAll('_',' ').toLowerCase();

export function adTargets(path:string,entity:'ad'|'ad_set'|'campaign',identity:Filters,labels:string[],column:number|undefined,
    note:string,period:Filters={},statuses?:string) {
  const record={kind:'entity',entity,...identity,...period};
  const options:Target[]=[];
  const metric=column===undefined?'':labelFor(labels[column]??'');
  if(!metric) options.push({path,filters:record,title:ads.find(([key])=>key===entity)![3],note});
  if ((!metric || metric==='bookings') && labels.some(s=>labelFor(s)==='bookings')) options.push({
    path,filters:{...record,metric:'bookings',statuses},title:'Bookings',note:note+' · Exact attribution only'});
  if ((!metric || metric==='leads') && labels.some(s=>labelFor(s)==='leads')) options.push({
    path,filters:{...record,metric:'leads'},title:'Form leads',note:note+' · Form submissions only. Conversation totals may differ.'});
  return options;
}

// The displayed row can only narrow a successful source. Unknown groups, names
// shared by multiple clients and unsupported intersections keep their local fields.
export function rowTargets(conversation:string,links:Link[],headers:string[],values:string[],
    name:(id:string)=>string|undefined,column?:number):Target[] {
  const labels=headers.map(labelFor);
  const field=(pattern:RegExp)=>values[labels.findIndex(h=>pattern.test(h))]?.trim();
  const client=field(/^(?:client|account)(?: name)?$/);
  const possible=links.filter(l=>!client || name(l.clientId)?.trim().toLowerCase()===client.toLowerCase());
  if(new Set(possible.map(l=>l.clientId)).size!==1) return [];
  const requested=column===undefined?'':labels[column];
  const segmented=labels.some(h=>segment.test(h));
  const eligible=(h:string)=>requested ? requested===h : labels.includes(h);
  function target(link:Link,filters:Filters,title:string,reason?:string):Target {
    return {path:'/conversations/'+conversation+'/reports/'+link.seq,filters,title,
      note:[name(link.clientId),link.period||'Saved report period',reason].filter(Boolean).join(' · ')};
  }
  function unique(candidates:Link[]) {
    if(new Set(candidates.map(l=>l.period)).size!==1) return;
    return candidates[0];
  }
  const identifier=field(/^(?:appointment|booking) id$/);
  if (identifier && uuid.test(identifier)) {
    if (requested && requested!=='bookings') return [];
    const link=unique(possible.filter(l=>l.kind==='bookings'));
    return link ? [target(link,{kind:'bookings',mode:'rows',bookingId:identifier},'Booking')] : [];
  }
  for(const entity of ['contact','lead'] as const) {
    const id=field(entity==='contact'?/^(?:ghl )?contact id$/:/^lead id$/);
    if(!id || !uuid.test(id) || (requested && requested!==entity+'s')) continue;
    const link=unique(possible.filter(l=>l.kind!=='tasks' && (!l.entity || l.entity===entity)));
    return link ? [target(link,{kind:'entity',entity,recordId:id},entity==='contact'?'GHL contact':'Form lead')] : [];
  }
  const task=field(/^(?:creative )?task id$/);
  if(task && uuid.test(task)){
    if(requested) return [];
    const link=possible.find(l=>l.kind==='tasks');
    return link ? [target(link,{kind:'tasks',mode:'rows',task},'Creative task')] : [];
  }
  for (const [entity,byName,byId] of ads) {
    const id=field(byId);
    const text=field(byName);
    if(!id && !text) continue;
    const value=id||text!;
    if(total.test(value) || /^[-—]$/.test(value)) return [];
    const candidates=possible.filter(l=>l.kind!=='tasks' && (!l.entity || l.entity===entity));
    const same=candidates.filter(l=>l.entity===entity || l.level===entity ||
      (entity==='ad' && l.name==='creative_performance'));
    const link=unique(same.length?same:candidates);
    if(!link) return [];
    const {path,note}=target(link,{},'');
    const identity=uuid.test(value)?{recordId:value}:{matchName:value};
    // A dated or segmented advertising row requires an intersection that this
    // modal cannot infer from a label. The entity itself is still safe to show.
    const grouped=segmented || labels.some(h=>/^(?:day|date|service|source|lead source|booking status|contact source)$/.test(h));
    if(grouped && requested) return [];
    return adTargets(path,entity,identity,grouped?[]:labels,column,note);
  }
  const options:Target[]=[];
  if(segmented || labels.some(h=>personal.test(h) || /^(?:name|id)$/.test(h))) return [];
  const dimension=labels.findIndex(h=>/^(?:lead source|source|status|service|day|date)$/.test(h));
  const group=dimension>=0?values[dimension]?.trim():'';
  const whole=!!client || (dimension>=0 && !!group) || total.test(values[0]?.trim()??'') || headers.length===1;
  if(!whole) return [];
  const sourced=unique(possible.filter(l=>l.name==='lead_sources'));
  if (sourced && (labels[dimension]==='source' || labels[dimension]==='lead source')) {
    if (!group || labels.some(h=>/^(?:service|status|day|date)$/.test(h))) return [];
    const source=total.test(group)?undefined:group;
    if(eligible('bookings')) options.push(target(sourced,{kind:'bookings',mode:'rows',dimension:'source',key:source},
      'Bookings','GHL · Contact source'));
    if(eligible('leads') || eligible('contacts')) options.push(target(sourced,{kind:'entity',entity:'contact',source},
      'Contacts','GHL · Leads grouped by contact source'));
    return options;
  }
  const daily=!!client && possible.every(l=>l.name==='client_summary') &&
    labels.some(h=>/^(?:\d{4}-\d\d-\d\d|[a-z]{3,9} \d{1,2})$/i.test(h));
  if(eligible('bookings') || (!requested && (daily || labels.includes('appointments')))){
    const row=sourceForRow(possible,headers,values,name);
    if(row) options.push(target(row.link,{kind:'bookings',mode:'rows',dimension:row.dimension,key:row.key},
      'Bookings','GHL · Created in UTC · Cancellations excluded'));
  }
  for(const entity of ['lead','contact'] as const satisfies readonly EntityKind[]) {
    if(!eligible(entity+'s')) continue;
    const link=unique(possible.filter(l=>l.kind!=='tasks' && (!l.entity || l.entity===entity)));
    if(!link) continue;
    const filters:Filters={kind:'entity',entity};
    let valid=true;
    for(const [i,h] of labels.entries()){
      const value=values[i]?.trim();
      if(!/^(?:lead source|source|status|service|day|date)$/.test(h) || total.test(value)) continue;
      if((h==='day' || h==='date') && /^\d{4}-\d\d-\d\d$/.test(value)) filters.day=value;
      else if(entity==='contact' && h.endsWith('source') && value) filters.source=value;
      else valid=false;
    }
    if(valid) options.push(target(link,filters,entity==='contact'?'Contacts':'Form leads',
      entity==='contact'?'GHL · Created in UTC':'Form submissions only. Reported leads can include conversations.'));
  }
  return options;
}
