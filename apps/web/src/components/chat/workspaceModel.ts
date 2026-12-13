import { isArtifactContent } from './artifactProse';
import type { EntityKind, Message } from '@koup-agents/contracts';
import type { RunView } from './runs';
import type { Artifact } from './artifacts';

export type ReportKind = 'tasks' | 'bookings' | 'records';
export interface Link {
  statuses?: string[]; entity?:EntityKind; level?:string; seq: number; clientId: string; name: string; dimension?: string;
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
    const statuses=Array.isArray(arg.statuses) && arg.statuses.every(v=>typeof v==='string') ? [...arg.statuses].sort() : undefined;
    links.push({entity:kind,statuses,level:typeof arg.level==='string'?arg.level:undefined,seq:tool.seq,clientId:arg.client_id,name:arg.name,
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

function isAdvertising(link:Link) {
  return link.name==='creative_performance' || link.name==='ad_breakdown';
}

// Older chat turns had no upload tool. Recover only a clear queue request
// for one client. An ad comparison, including "no uploads", keeps its results.
function legacyUpload(prompt:string, links:Link[]) {
  if (new Set(links.map(l=>l.clientId)).size!==1 ||
      links.some(l=>l.name!=='client_summary' && !isAdvertising(l))) return false;
  if (/\b(?:compare|comparison|campaigns?|ad sets?|performance|roas|spend|without|exclude|except|ignore|skip|no|not|never|don't|don’t|versus|vs|instead of)\b/i.test(
    prompt.replace(/\bdid you not check\b/gi,'check').replace(/\bwhy not\b/gi,'why'))) return false;
  if (!links.some(l=>l.name==='client_summary')) {
    return /\b(?:pending to be uploaded|waiting (?:for|to be) upload(?:ed)?|upload queue)\b/i.test(prompt);
  }
  return /\b(?:agent (?:task|tax) manager|pending (?:ad |creative )?uploads?|pending to be uploaded|waiting (?:for|to be) upload(?:ed)?|upload (?:queue|tracker|status|tasks?)|ads? (?:to upload|pending upload))\b/i.test(prompt);
}

function historicalLinks(run: RunView | undefined, summaries: Map<string,Link[]>, direct = reportLinks(run)) {
  if (!direct.length) return dailyReformat(run,summaries);
  for (const period of new Set(direct.filter(l=>l.name==='client_summary' && l.period.includes(' – ')).map(l=>l.period))) {
    summaries.set(period,direct.filter(l=>l.name==='client_summary' && l.period===period));
  }
  return direct;
}

// Preserve the historical upload warning inline even for unsaved answers.
// This classification is independent of the artifact board.
export function historicalUploads(messages: Message[], runs: Map<string,RunView>) {
  const prompts = new Map<string,string>();
  const uploads = new Set<string>();
  const summaries = new Map<string,Link[]>();
  let previous = '';
  for (const m of messages) {
    if (m.role === 'user') { previous=m.content; prompts.set(m.id,m.content); continue; }
    const run = runs.get(m.id);
    if (!run || run.status !== 'done' || run.routes.length) continue;
    const prompt = run.userMessageId ? prompts.get(run.userMessageId) ?? '' : previous;
    if (legacyUpload(prompt,historicalLinks(run,summaries))) uploads.add(m.id);
  }
  return uploads;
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
    const links = answer.view ? direct : historicalLinks(run,summaries,direct);
    if (!links.length) {
      if (!answer.view && !isArtifactContent(m.content)) answers.delete(m.id);
      continue;
    }
    const prompt = run?.userMessageId ? prompts.get(run.userMessageId) ?? '' : previous;
    const primary = links.find(l=>l.name==='booking_breakdown' || l.name==='creative_uploads' || l.name==='record_list');
    const upload = !primary && legacyUpload(prompt,links);
    const hasAds = links.some(isAdvertising);
    const summary = links.some(l=>l.name==='client_summary');
    const hint = /bookings?|kpis?/i.test(prompt+' '+m.content);
    const kind = primary?.kind ?? (upload?'tasks':'bookings');
    const sorted = [...links].sort((a,b)=>rank(b)-rank(a));
    function rank(l: Link) {
      return Number(l.kind===kind)*10 + Number(['creative_uploads','booking_breakdown'].includes(l.name))*4 +
        Number(l.name==='client_summary')*2 + Number(!!l.period);
    }
    const overview = summary && /\b(?:kpis?|overall bookings?|booking breakdown)\b/i.test(prompt) &&
      !/\b(?:ads?|campaigns?|ad sets?|creatives?|spend|roas|performance)\b/i.test(prompt);
    const wantsReport = /\b(?:table|report|artifact|kpis?|breakdown|chart|dashboard|compare|visuali[sz]e|show all|list|by (?:day|service|source|status))\b/i.test(prompt);
    const tabular = isArtifactContent(m.content);
    const concise = /\b(?:text only|plain text|just (?:the )?(?:answer|count|number|total)|no (?:table|chart|report|artifact|breakdown)|one sentence)\b/i.test(prompt) ||
      (!wantsReport && /\b(?:how many|what(?:'s| is) the total|total number of)\b/i.test(prompt));
    if (concise && !tabular && !upload && primary?.name!=='record_list') textOnly.add(m.id);
    const showSummary = summary && hint && (wantsReport || tabular) && (!hasAds || overview);
    const selection: Selection = {links:sorted,kind,historical:!primary && (upload || showSummary),
      hideDeck:!primary && !upload && !showSummary};
    const title = kind==='tasks' ? 'Creative uploads' : primary?.name==='booking_breakdown' ? 'Booking breakdown' : answer.title;
    answers.set(m.id,{...answer,selection,title,kind:'Report'});
    if (answer.view) continue; // Saved views are immutable. Only legacy previews replay update_of.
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
      const creative = isAdvertising(link);
      const replacement = {...link,rootSeq:target.rootSeq};
      const changes = original.creativeUpdates ?? [];
      const creativeUpdates = creative
        ? [replacement,...changes.filter(c=>c.rootSeq!==target.rootSeq)] : changes;
      // A client can have two different periods in one answer. Only replace the
      // targeted lineage. Keep an explicit KPI component alongside a revised ad.
      const keep = old.links.filter(l=> (l.rootSeq??l.seq)!==target.rootSeq ||
        (creative ? !isAdvertising(l) : l.kind!==link.kind));
      const primary = creative && keep.find(l=>l.name==='booking_breakdown' || l.name==='creative_uploads' || l.name==='record_list');
      const revision:Selection = primary
        ? {...old,revision:true,kind:primary.kind,links:[primary,replacement,...keep.filter(l=>l!==primary)]}
        : {...selection,kind:link.kind,revision:true,hideDeck:creative && selection.hideDeck,links:[replacement,...keep]};
      answers.set(target.id,{...original,creativeUpdates,revision});
    });
  }
  for (const [id,a] of answers) {
    if (!a.view && !a.revision && !a.creativeUpdates?.length && (textOnly.has(id) ||
      (a.selection?.hideDeck && a.selection.links.every(l=>!isAdvertising(l) && l.name!=='client_summary')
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
