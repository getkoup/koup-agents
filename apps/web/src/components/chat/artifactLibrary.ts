import { artifactTitleLead, artifactTitleFallback, isArtifactAnswer, type ArtifactPin, type ArtifactView, type Message } from '@koup-agents/contracts';
import { answerArtifacts, artifactTimeline, type Artifact } from './artifacts';
import type { RunView } from './runs';
import type { ChatItem } from './timeline';
import { connectAnswers, historicalUploads } from './workspaceModel';
import { isHistoricalUpload, uploadSummary } from './artifactProse';

export type ArtifactSnapshot = { views:ArtifactView[]; previewId?:string; checkingTabs:boolean };

// The library only receives the authorized first line. Use the same words
// in the panel, without requesting a transcript or reading a later table.
function savedTitle(lead: string) {
  const title = lead.replace(/^[>|\s]+|[|\s]+$/g,'').replace(/\s*\|\s*/g,' · ').replace(/\s+/g,' ');
  if (!title) return 'Saved answer';
  if (title.length <= 80) return title;
  const sentence = title.match(/^.{12,76}?[.!?](?=\s)/)?.[0];
  if (sentence) return sentence;
  const short = title.slice(0,79).replace(/\s+\S*$/,'').replace(/[ ,·]+$/,'');
  return (short || title.slice(0,79)) + '…';
}

export function pinnedLinks(pins: ArtifactPin[], search: string, label: (id: string) => string, page = 0) {
  const size = 40;
  const query = search.trim().toLocaleLowerCase();
  const matches = pins.filter(pin => !query || [savedTitle(pin.title),pin.conversationTitle,label(pin.agentId)]
    .some(text => text.toLocaleLowerCase().includes(query)));
  const current = page * size < matches.length ? page : 0;
  const end = (current + 1) * size;
  const shown = matches.slice(current * size,end).map(pin => ({
    ...pin, title:savedTitle(pin.title), agent:label(pin.agentId), href:`/c/${pin.conversationId}?artifact=${pin.messageId}`,
  }));
  return {shown, current, more:matches.length > end};
}

export function pinChange(view: ArtifactView, pinned: boolean) {
  return { artifactId:view.artifactId, messageId:view.messageId, previousMessageId:view.pinnedMessageId, pinned };
}

export function pinConfirmation(view: ArtifactView, pinned: boolean, views?: ArtifactView[]) {
  const updated = views?.find(v => v.messageId === view.messageId && v.artifactId === view.artifactId);
  if (!updated || updated.pinned !== pinned || updated.pinnedMessageId !== (pinned ? view.messageId : undefined)) return;
  return pinned ? 'Pinned in your private library' : 'Removed from your pinned library';
}

export function accessLost(status: number) {
  return status === 401 || status === 403 || status === 404;
}

// An unsuccessful replacement check cannot authorize switching tabs. An
// unrelated transient error leaves the existing, already opened views intact.
export function afterArtifactFailure(current: ArtifactSnapshot, denied = false): ArtifactSnapshot {
  return denied || current.checkingTabs ? {views:[], checkingTabs:false} : current;
}

export function canPromote(message: Message, run?: RunView) {
  return message.role === 'assistant' && !!message.runId && !!message.cardId &&
    isArtifactAnswer(message.content) &&
    run?.status === 'done' && !run.routes.length;
}

// The displayed timeline groups delayed handoffs with their own question.
// Stop at the most recent question even if it was denied or never answered.
export function promotionTarget(items: ChatItem[], runs: Record<string,RunView>, open: string | null) {
  let candidate: Message | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== 'message') return;
    const m = item.message;
    if (m.role === 'user') {
      if (!candidate?.runId || (open && candidate.id !== open)) return;
      const parent = runs[candidate.runId].userMessageId;
      return !parent || parent === m.id ? candidate.id : undefined;
    }
    if (m.role !== 'assistant' || !m.runId) return;
    const run = runs[m.runId];
    if (!run || run.status !== 'done' || m.cardId !== run.cardId || run.messageId !== m.id) return;
    if (run.routes.length) continue;
    if (candidate || !canPromote(m,run)) return;
    candidate = m;
  }
}

// Only the server's saved IDs enter the board. Each answer retains its own
// evidence and the latest view represents its entire group on the board.
export function artifactLibrary(messages: Message[], chat: string | undefined, runs: Map<string, RunView>,
  views: ArtifactView[], link: string | null, oldUploads = historicalUploads(messages,runs)) {
  const saved = new Map(views.map(v => [v.messageId,v]));
  const answers = answerArtifacts(messages.filter(m => saved.has(m.id)),chat);
  const sources = new Map<string,RunView>();
  for (const [id, answer] of answers) {
    const view = saved.get(id)!;
    const run = runs.get(id);
    if (run && !canPromote(answer.message,run)) { answers.delete(id); continue; }
    answer.view = view;
    if (run) sources.set(id,{...run,tools:run.tools.filter(t => t.seq && view.reportSeqs.includes(t.seq))});
  }
  connectAnswers(answers,sources,messages);
  const questions = new Map(messages.filter(m=>m.role==='user' && m.conversationId===chat).map(m=>[m.id,m.content]));
  // Only use completed calls among this exact view's authorized references.
  function evidence(answer: Artifact) {
    const source = sources.get(answer.message.id);
    const calls = source?.tools.flatMap(tool => {
      if (tool.status !== 'done' || tool.ambiguous || !tool.seq) return [];
      const input = tool.input;
      if (!input || typeof input !== 'object' || !('client_id' in input) || typeof input.client_id!=='string') return [];
      const name = tool.name==='booking_counts' ? tool.name : tool.name==='report' && 'name' in input ? input.name : null;
      if (typeof name!=='string') return [];
      const key = JSON.stringify([answer.view!.artifactId,name,input.client_id,tool.reportPeriod?.from,tool.reportPeriod?.to]);
      return [{name,key,seq:tool.seq}];
    }) ?? [];
    const approved = calls.length === answer.view!.reportSeqs.length ? calls : [];
    return {
      lead:artifactTitleLead(answer.message.content),
      question:questions.get(source?.userMessageId ?? '') ?? '',
      reports:approved.map(call=>call.name), calls:approved,
      historical:oldUploads.has(answer.message.id) || isHistoricalUpload(answer.selection),
    };
  }
  // Saved views carry the group's ID, not the selected predecessor. Match
  // the approved report family within the group, never the adjacent tab.
  const titles = new Map(Array.from(answers,([id,answer])=>[id,evidence(answer)]));
  const additions = new Map<string,number>();
  for (const [id,answer] of answers) {
    if (answer.view!.action === 'add') {
      for (const {key,seq} of titles.get(id)!.calls) additions.set(key,Math.min(additions.get(key) ?? Infinity,seq));
    }
  }
  const protectedTitles = new Set<string>();
  for (const [id,answer] of answers) {
    const view = answer.view!;
    const current = titles.get(id)!;
    const fromRevision = current.calls.every(({key,seq})=>(additions.get(key) ?? Infinity) < seq);
    const fallback = artifactTitleFallback({...current,fromRevision},view.action,titles.get(view.artifactId));
    if (fallback) {
      protectedTitles.add(id);
      answer.title = fallback;
    } else if (answer.kind === 'Report' || view.pinnedMessageId === id) {
      answer.title = savedTitle(current.lead.slice(0,100));
    }
  }
  // A daily bookings query can explain an old mistake but grants no report
  // access. Keep the correction in the saved view without borrowing a link.
  for (const id of oldUploads) {
    const answer = answers.get(id);
    if (!answer || isHistoricalUpload(answer.selection)) continue;
    const content = 'This earlier answer could not verify the upload queue. ' + uploadSummary;
    answers.set(id,{...answer,title:'Creative uploads',message:{...answer.message,content}});
  }
  const groups = new Map<string, Artifact[]>();
  for (const item of artifactTimeline(answers)) {
    const view = item.view!;
    if (!answers.has(view.artifactId)) { answers.delete(view.messageId); continue; }
    const group = groups.get(view.artifactId) ?? [];
    group.push(item);
    groups.set(view.artifactId,group);
  }
  const timeline = Array.from(groups, ([root, group]) => ({
    ...group[0], title: protectedTitles.has(root) ? group[0].title : answers.get(root)!.title,
    history: group.map(item => item.message.id),
  }));

  // Only a direct link to a specific earlier answer can request a preview.
  // The board and latest links never infer entries from ordinary chat.
  if (link && !saved.has(link) && messages.some(m => m.id === link && m.conversationId === chat)) {
    const historic = answerArtifacts(messages.filter(m => {
      const run = runs.get(m.id);
      return !run || (run.status === 'done' && !run.routes.length);
    }),chat);
    const preview = connectAnswers(historic,runs,messages).get(link);
    if (preview) {
      answers.set(link,preview);
      const run = runs.get(link);
      if (run) sources.set(link,run);
    }
  }
  return { answers, sources, timeline, latest:timeline[0] };
}
