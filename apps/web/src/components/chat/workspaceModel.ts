import { isArtifactContent } from './artifactProse';
import type { EntityKind, Message } from '@koup-agents/contracts';
import type { RunView } from './runs';
import type { Artifact } from './artifacts';

export type ReportKind = 'tasks' | 'bookings' | 'records';
export interface Link {
  entity?:EntityKind; level?:string; seq: number; clientId: string; name: string; dimension?: string;
  updateOf?: number; rootSeq?: number; period: string; kind: ReportKind;
}
export interface Selection { links: Link[]; kind: ReportKind; historical: boolean; revision?: boolean; hideDeck?: boolean }

export function reportLinks(run?: RunView): Link[] {
  if (run?.status!=='done') return [];
  const links: Link[] = [];
  for (const tool of run.tools) {
    if (tool.name!=='report' || !tool.seq || tool.status!=='done' || tool.ambiguous || !tool.input || typeof tool.input!=='object') continue;
    const arg = tool.input as Record<string,unknown>;
    if (typeof arg.client_id!=='string' || typeof arg.name!=='string' ||
      !['lead_sources','lead_quality','record_list','booking_breakdown','creative_uploads','creative_performance','ad_breakdown','client_summary'].includes(arg.name)) continue;
    const entity = arg.entity;
    const kind = entity==='contact' || entity==='lead' || entity==='campaign' || entity==='ad_set' || entity==='ad' ? entity : undefined;
    if (arg.name==='record_list' && !kind) continue;
    links.push({entity:kind,level:typeof arg.level==='string'?arg.level:undefined,seq:tool.seq,clientId:arg.client_id,name:arg.name,
      updateOf:typeof arg.update_of==='number'?arg.update_of:undefined,
      dimension:typeof arg.dimension==='string'?arg.dimension:undefined,
      period:[tool.reportPeriod?.from??arg.from,tool.reportPeriod?.to??arg.to].filter(v=>typeof v==='string').join(' – '),
      kind:arg.name==='creative_uploads'?'tasks':arg.name==='record_list'?'records':'bookings'});
  }
  return links;
}

// A reformat can contain only a daily fact query. Reuse explicit, previously verified
// client_summary links for the exact same period. The query itself grants no access.
function dailyReformat(run:RunView|undefined,prior:Map<string,Link[]>):Link[] {
  if (run?.status!=='done') return [];
  const periods = new Set<string>();
  for (const t of run.tools) {
    if (t.name!=='query_data' || t.status!=='done' || t.ambiguous || !t.input || typeof t.input!=='object') continue;
    const args=t.input as Record<string,unknown>;
    if (args.view!=='daily_bookings' || !Array.isArray(args.filters) || args.filters.length!==1) continue;
    const f:unknown=args.filters[0];
    if (!f || typeof f!=='object' || !('op' in f) || f.op!=='between' || !('column' in f) ||
      f.column!=='metric_date' || !('value' in f) || !Array.isArray(f.value) || f.value.length!==2) continue;
    if (f.value.every(v=>typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v))) periods.add(f.value.join(' – '));
  }
  return periods.size===1 ? prior.get([...periods][0])??[] : [];
}

// Replay successful, same-client revisions. Neither the historic text nor its source link is mutated.
// An unknown target, a cross-client reference or a failed tool leaves the original artifact unchanged.
export function connectAnswers(answers: Map<string, Artifact>, runs: Map<string, RunView>, messages: Message[]) {
  const ids = new Map<number,{id:string;clientId:string;rootSeq:number}>();
  const summaries = new Map<string,Link[]>();
  const prompts = new Map<string,string>();
  const textOnly = new Set<string>();
  let previous = '';
  for (const m of messages) {
    if (m.role==='user') { previous=m.content; prompts.set(m.id,m.content); continue; }
    const answer = answers.get(m.id);
    if (!answer) continue;
    const run = runs.get(m.id);
    const direct = reportLinks(run);
    const links = direct.length ? direct : dailyReformat(run,summaries);
    for (const period of new Set(direct.filter(l=>l.name==='client_summary' && l.period.includes(' – ')).map(l=>l.period))) {
      summaries.set(period,direct.filter(l=>l.name==='client_summary' && l.period===period));
    }
    if (!links.length) {
      if (!isArtifactContent(m.content)) answers.delete(m.id);
      continue;
    }
    const prompt = run?.userMessageId ? prompts.get(run.userMessageId) ?? '' : previous;
    const primary = links.find(l=>l.name==='booking_breakdown' || l.name==='creative_uploads' || l.name==='record_list');
    const upload = /\bupload(?:s|ed|ing)?\b|agent\s*1|task manager|tax manager|pending ad/i.test(prompt);
    const hint = /bookings?|kpis?|upload|variation|task manager|tax manager/i.test(prompt+' '+m.content);
    const kind = primary?.kind ?? (upload?'tasks':'bookings');
    const sorted = [...links].sort((a,b)=>rank(b)-rank(a));
    function rank(l: Link) {
      return Number(l.kind===kind)*10 + Number(['creative_uploads','booking_breakdown'].includes(l.name))*4 +
        Number(l.name==='creative_performance')*2 + Number(!!l.period);
    }
    const advertising = links.some(l=>l.level==='campaign' || l.level==='ad_set') || /\b(?:campaigns?|ad sets?|creatives?)\b/i.test(prompt);
    const wantsReport = /\b(?:table|report|artifact|kpis?|breakdown|chart|dashboard|compare|visuali[sz]e|show all|list|by (?:day|service|source|status))\b/i.test(prompt);
    const tabular = isArtifactContent(m.content);
    const concise = /\b(?:text only|plain text|just (?:the )?(?:answer|count|number|total)|no (?:table|chart|report|artifact|breakdown)|one sentence)\b/i.test(prompt) ||
      (!wantsReport && /\b(?:how many|what(?:'s| is) the total|total number of)\b/i.test(prompt));
    if (concise && !tabular && !upload && primary?.name!=='record_list') textOnly.add(m.id);
    const leadsOnly = links.every(l=>l.name==='lead_sources' || l.name==='lead_quality');
    const selection: Selection = {links:sorted,kind,historical:!primary,hideDeck:!primary && !upload &&
      (!hint || advertising || leadsOnly || !(wantsReport || tabular))};
    const title = kind==='tasks' ? 'Creative uploads' : primary?.name==='booking_breakdown' ? 'Booking breakdown' : answer.title;
    answers.set(m.id,{...answer,selection,title,kind:'Report'});
    // References belong only to successful calls on earlier turns. A revision's
    // number points back to the same root even after another specialist takes over.
    const targets = direct.map(link=>{
      const prior = link.updateOf ? ids.get(link.updateOf) : undefined;
      return prior?.clientId===link.clientId ? prior : undefined;
    });
    direct.forEach((link,i)=>{
      const target = targets[i];
      ids.set(link.seq,target ?? {id:m.id,clientId:link.clientId,rootSeq:link.seq});
      if (!target) return;
      const original = answers.get(target.id);
      if (!original?.selection) return;
      const old = original.revision ?? original.selection;
      const isCreative = (l:Link)=>l.name==='ad_breakdown' || l.name==='creative_performance';
      const creative = isCreative(link);
      const replacement = {...link,rootSeq:target.rootSeq};
      const changes = original.creativeUpdates ?? [];
      const creativeUpdates = creative
        ? [replacement,...changes.filter(c=>c.rootSeq!==target.rootSeq)] : changes;
      // A client can have two different periods in one answer. Only replace the
      // targeted lineage. Keep an explicit KPI component alongside a revised ad.
      const keep = old.links.filter(l=> (l.rootSeq??l.seq)!==target.rootSeq ||
        (creative ? !isCreative(l) : l.kind!==link.kind));
      const primary = creative && keep.find(l=>l.name==='booking_breakdown' || l.name==='creative_uploads' || l.name==='record_list');
      const revision:Selection = primary
        ? {...old,revision:true,kind:primary.kind,links:[primary,replacement,...keep.filter(l=>l!==primary)]}
        : {...selection,kind:link.kind,revision:true,hideDeck:creative && selection.hideDeck,links:[replacement,...keep]};
      answers.set(target.id,{...original,creativeUpdates,revision});
    });
  }
  for (const [id,a] of answers) {
    if (!a.revision && !a.creativeUpdates?.length && (textOnly.has(id) ||
      (a.selection?.hideDeck && a.selection.links.every(l=>l.name!=='creative_performance' && l.name!=='client_summary')
        && !isArtifactContent(a.message.content)))) answers.delete(id);
  }
  return answers;
}

const stages: Record<string,string> = {
  in_queue:'Pending upload',need_attention:'Needs attention',uploaded:'Uploaded',
  production:'In production',untracked:'No active upload job',in_progress:'In progress',in_review:'In review',
  in_second_review:'Second review',noshow:'No show',dm:'DM','dm lead':'DM lead',
};
export function display(value: string | null, dimension?: string) {
  if (!value) return 'Unlabeled';
  if ((!dimension || dimension==='stage' || dimension==='source' || dimension==='status') &&
    Object.prototype.hasOwnProperty.call(stages,value)) return stages[value];
  return value[0].toUpperCase()+value.slice(1).replaceAll('_',' ');
}

export function sourceForRow(links: Link[],headers:string[],values:string[],name:(id:string)=>string|undefined) {
  const matching = links.filter(l=>l.kind==='bookings');
  const at = headers.findIndex(h=>/^(?:client|account)(?: name)?$/i.test(h.trim()));
  const normalized = (s?:string)=>s?.trim().toLowerCase();
  const possible = at<0 ? matching : matching.filter(l=>name(l.clientId) && normalized(name(l.clientId))===normalized(values[at]));
  if (new Set(possible.map(l=>l.clientId)).size!==1 || new Set(possible.map(l=>l.period).filter(Boolean)).size>1) return;
  const link = possible[0];
  // The records endpoint accepts one dimension. Never turn a compound row
  // into an apparently exact link to a broader set of bookings.
  const dimensions = headers.map((h,i)=>/^(?:lead )?source$|^status$|^service$|^date$|^day$/i.test(h.trim()) ? i : -1)
    .filter(i=>i>=0);
  if (dimensions.length>1) return;
  const col = dimensions[0] ?? -1;
  if (col<0) return {link};
  const label = values[col]?.trim();
  if (!label || /^(?:all|total|grand total)\b/i.test(label)) return {link};
  const dimension = headers[col].trim().toLowerCase().replace('lead ','').replace('date','day');
  if (dimension==='day' && !/^\d{4}-\d\d-\d\d$/.test(label)) return;
  let key = dimension==='service'?label:label.toLowerCase();
  if (key==='unlabeled' || key==='Unlabeled') key='';
  if (dimension==='status' && key==='no show') key='noshow';
  return {link,dimension,key};
}
