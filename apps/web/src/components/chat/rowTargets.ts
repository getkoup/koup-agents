import { BOOKING_STATUSES, reportPeriod } from '@koup-agents/contracts';
import type { Target } from './SourceRecords';
import { totalLabel } from './reportData';
import type { Link } from './workspaceModel';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const total=/^(?:grand total|total|all|all clients|all bookings|all leads|all contacts)$/i;
const clientHeader=/^(?:client|account)(?: name)?$/;
const groupHeader=/^(?:source|status|service|day)$/;
const months='january february march april may june july august september october november december'.split(' ');
const dailyCount=/^\+?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/;
// Allow known measures alongside a dimension. Unknown columns could be
// additional groupings, which must never be silently dropped by a drill-down.
const measure=/^(?:#|no\.?|rank|bookings|appointments|contacts|leads|total|count|spend|impressions|clicks|revenue|(?:booking |expected )?value|cost|cpl|cpa|cac|roas|ctr|cpc|cpm|conversion rate|booking rate|goal|share|%|unpriced|budget|daily budget|cost per (?:lead|booking)|booking roas)(?: \([a-z$%]+\))?$/;
const ads = [
  ['ad',/^ad$/, /^ad id$/,'Ad'],
  ['ad_set',/^ad set$/, /^ad set id$/,'Ad set'],
  ['campaign',/^campaign$/, /^campaign id$/,'Campaign']
] as const;
type Filters = Target['filters'];
function labelFor(v:string) {
  const h=v.trim().toLowerCase().replace(/[_\s]+/g,' ');
  if(h==='lead source') return 'source';
  if(h==='date') return 'day';
  if(h==='booking status') return 'status';
  // Collapse aliases before checking duplicate columns. A row must identify
  // each entity once, even if two different headers could supply its ID.
  return h.replace(/^creative(?=$| name$| id$)/,'ad').replace(/^adset\b/,'ad set')
    .replace(/^(ad|ad set|campaign) name$/,'$1')
    .replace(/^ghl contact id$/,'contact id').replace(/^appointment id$/,'booking id')
    .replace(/^creative task id$/,'task id');
}

// A pivoted row links to the entire saved period. Require one count for
// each actual calendar day, including across year boundaries and leap days.
function coversPeriod(headers:string[],period:string) {
  const [from,to,extra]=period.split(' – ');
  if (extra!==undefined || !to || typeof reportPeriod(from,to)==='string') return false;
  const start=Date.parse(from),end=Date.parse(to);
  if (headers.length!==(end-start)/86_400_000+1) return false;
  const days=new Set(headers.map(h=>h.replace(/ 0([1-9])$/,' $1')));
  for(let t=start;t<=end;t+=86_400_000) {
    const date=new Date(t);
    if(days.delete(date.toISOString().slice(0,10))) continue;
    const month=months[date.getUTCMonth()];
    const day=' '+date.getUTCDate();
    if(!days.delete(month+day) && !days.delete(month.slice(0,3)+day) &&
        !(month==='september' && days.delete('sept'+day))) return false;
  }
  return days.size===0;
}

function adLevel(l:Link) {
  if(l.name==='ad_breakdown') return l.level ?? 'ad';
  if(l.name==='creative_performance') return 'ad';
  return l.entity;
}

// Separate GHL contact sources from appointment sources and Meta forms.
// Repeated pages can share a scope. Distinct status sets or dates cannot.
function unique(candidates:Link[]) {
  const scopes=new Set(candidates.map(l=>JSON.stringify([
    l.clientId,l.period,l.statuses ?? null,l.name,l.entity,adLevel(l)
  ])));
  if(scopes.size===1) return candidates[0];
}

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
  if (headers.length!==values.length || new Set(labels).size!==labels.length ||
      labels.filter(h=>clientHeader.test(h)).length>1) return [];
  const client=field(clientHeader);
  if(client!==undefined && !client) return [];
  const possible=links.filter(l=>!client || name(l.clientId)?.trim().toLowerCase()===client.toLowerCase());
  if(new Set(possible.map(l=>l.clientId)).size!==1) return [];
  const requested=column===undefined?'':labels[column];
  if (column!==undefined && !requested) return [];
  const eligible=(h:string)=>requested ? requested===h : labels.includes(h);
  function target(link:Link,filters:Filters,title:string,reason?:string):Target {
    return {path:'/conversations/'+conversation+'/reports/'+link.seq,filters,title,
      note:[name(link.clientId),link.period||'Saved report period',reason].filter(Boolean).join(' · ')};
  }
  const identifier=field(/^booking id$/);
  if (identifier && uuid.test(identifier)) {
    if (requested && requested!=='bookings') return [];
    const link=unique(possible.filter(l=>l.kind==='bookings'));
    return link ? [target(link,{kind:'bookings',mode:'rows',bookingId:identifier},'Booking')] : [];
  }
  for(const entity of ['contact','lead'] as const) {
    const id=field(entity==='contact'?/^contact id$/:/^lead id$/);
    if(!id || !uuid.test(id) || (requested && requested!==entity+'s')) continue;
    const link=unique(possible.filter(l=>l.kind!=='tasks' && (!l.entity || l.entity===entity)));
    return link ? [target(link,{kind:'entity',entity,recordId:id},entity==='contact'?'GHL contact':'Form lead')] : [];
  }
  const task=field(/^task id$/);
  if(task && uuid.test(task)){
    if(requested) return [];
    const link=possible.find(l=>l.kind==='tasks');
    return link ? [target(link,{kind:'tasks',mode:'rows',task},'Creative task')] : [];
  }
  for (const [entity,byName,byId] of ads) {
    const id=field(byId);
    const text=field(byName);
    if(id===undefined && text===undefined) continue;
    if(!id && !text) return [];
    const value=id||text!;
    if(total.test(value) || totalLabel.test(value) || /^[-—]$/.test(value)) return [];
    const candidates=possible.filter(l=>l.name==='ad_breakdown' || l.name==='creative_performance' || l.entity===entity);
    const same=candidates.filter(l=>adLevel(l)===entity);
    const link=unique(same.length?same:candidates);
    if(!link) return [];
    const {path,note}=target(link,{},'');
    const identity=uuid.test(value)?{recordId:value}:{matchName:value};
    // A dated or segmented advertising row requires an intersection that this
    // modal cannot infer from a label. The entity itself is still safe to show.
    const grouped=labels.some(h=>!measure.test(h) && !clientHeader.test(h) &&
      !ads.some(([,title,id])=>title.test(h) || id.test(h)) && !/^(?:headline|ad status|campaign status|ad set status)$/.test(h));
    if(grouped && requested) return [];
    return adTargets(path,entity,identity,grouped?[]:labels,column,note);
  }
  const dimensions=labels.flatMap((h,i)=>groupHeader.test(h)?[i]:[]);
  if(dimensions.length>1) return [];
  const index=dimensions[0];
  const group=index===undefined ? undefined : values[index]?.trim();
  if(index!==undefined && !group) return [];
  const dimension=group && !total.test(group) ? labels[index] : undefined;
  const ordinary=possible.filter(l=>l.kind!=='tasks');
  const link=unique(ordinary);
  if(!link) return [];
  const dates:string[]=[];
  for(const [i,h] of labels.entries()){
    if(clientHeader.test(h) || groupHeader.test(h) || measure.test(h)) continue;
    if(!client || link.name!=='client_summary' || dimensions.length || !dailyCount.test(values[i].trim())) return [];
    dates.push(h);
  }
  const daily=dates.length>0;
  if(daily && !coversPeriod(dates,link.period)) return [];
  if(!client && !group && !total.test(values[0]?.trim()??'') && labels.length!==1) return [];
  if(dimension==='day' && typeof reportPeriod(group!,group!)==='string') return [];

  const options:Target[]=[];
  if(link.name==='lead_sources'){
    if(dimension && dimension!=='source') return [];
    const source=dimension ? group : undefined;
    if(eligible('bookings')) options.push(target(link,{kind:'bookings',mode:'rows',dimension:'source',key:source},
      'Bookings','GHL · Contact source'));
    if(eligible('leads') || eligible('contacts')) options.push(target(link,{kind:'entity',entity:'contact',source},
      'Contacts','GHL · Leads grouped by contact source'));
    return options;
  }

  // A Meta attribution count cannot be reproduced by listing all GHL appointments.
  const ghl=link.name==='booking_breakdown' || link.name==='client_summary';
  if(ghl && (eligible('bookings') || (!requested && (daily || labels.includes('appointments'))))){
    let key=dimension==='service' ? group : dimension ? group!.toLowerCase() : undefined;
    if(key?.toLowerCase()==='unlabeled') key='';
    if(dimension==='status'){
      if(key==='no show') key='noshow';
      if(!BOOKING_STATUSES.some(s=>s===key)) return [];
    }
    options.push(target(link,{kind:'bookings',mode:'rows',dimension,key},'Bookings','GHL · Created in UTC · Cancellations excluded'));
  }
  for(const entity of ['lead','contact'] as const) {
    if(!eligible(entity+'s') || (link.entity && link.entity!==entity)) continue;
    if(!['client_summary','lead_quality','record_list'].includes(link.name)) continue;
    const filters:Filters={kind:'entity',entity};
    if(dimension==='day') filters.day=group;
    else if(dimension==='source' && entity==='contact') filters.source=group;
    else if(dimension) continue;
    options.push(target(link,filters,entity==='contact'?'Contacts':'Form leads',
      entity==='contact'?'GHL · Created in UTC':'Form submissions only. Reported leads can include conversations.'));
  }
  return options;
}
