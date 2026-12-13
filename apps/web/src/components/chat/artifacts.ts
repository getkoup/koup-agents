import type { Link, Selection } from './workspaceModel';
import type { RunView } from './runs';
import type { ArtifactView, Message, Uuid } from '@koup-agents/contracts';
import { normalizeAlignedTables } from './alignedTables';

export interface Artifact {
  message: Message;
  view?: ArtifactView;
  history?: string[];
  selection?: Selection;
  revision?: Selection;
  creativeUpdates?: (Link & {rootSeq:number})[];
  title: string;
  kind: 'Report' | 'Code' | 'Answer';
}

// Labels only. Rendering always uses the original answer and the chat Markdown component.
function describe(message: Message): Artifact {
  const text = normalizeAlignedTables(message.content).trim();
  const fence = /^ {0,3}(?:`{3,}|~{3,})[ \t]*([\w.+#-]*)/m.exec(text);
  const intro = text.slice(0, fence?.index);
  const report = /^ {0,3}(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+(?:\|[ \t]*)?$/m.test(intro);
  const heading = /^ {0,3}#{1,6}[ \t]+(.+)/m.exec(intro)?.[1];
  // A table following a long takeaway is easier to find by its columns.
  // Keep any short client / period prefix, without clipping a figure mid-word.
  const columns = report && !heading ? intro.split('\n').find((line, i, lines) =>
    line.includes('|') && /^\s*\|?\s*:?-+:?\s*\|/.test(lines[i + 1] ?? '')) : undefined;
  const lead = intro.split('\n', 1)[0];
  const context = lead.match(/^([^:|]{1,46}):\s/)?.[1];
  const summary = columns && lead.length > 80 && lead !== columns
    ? [context, ...columns.split('|').map(s => s.trim()).filter(Boolean).slice(0, 3)].filter(Boolean).join(' · ')
    : undefined;
  const first = (heading ?? summary ?? lead).slice(0, 160)
    .replace(/^[>|\s]+|[|\s]+$/g, '').replace(/[*`]/g, '').replace(/\s*\|\s*/g, ' · ');
  const kind = report ? 'Report' : fence ? 'Code' : 'Answer';
  const title = first || (fence?.[1] ? fence[1].slice(0, 24) + ' code' : kind);
  const short = title.slice(0, 79).replace(/\s+\S*$/, '').replace(/[ ,·]+$/, '');
  return { message, title: title.length > 80 ? (short.length >= 40 ? short : title.slice(0, 79)) + '…' : title, kind };
}

/** Only delivered answers. Never read partial run text, tool previews or front-door refusals. */
export function answerArtifacts(messages: Message[], conversationId?: Uuid) {
  const answers = new Map<Uuid, Artifact>();
  const titles = new Map<string, number>();
  for (const m of messages) {
    if (m.conversationId === conversationId && m.role === 'assistant' && (m.runId || m.cardId) && m.content.trim()) {
      const artifact = describe(m);
      const count = (titles.get(artifact.title) ?? 0) + 1;
      titles.set(artifact.title, count);
      if (count > 1) artifact.title = count + ' · ' + artifact.title;
      answers.set(m.id, artifact);
    }
  }
  return answers;
}

// Prefer creation time to delivery order. For matching timestamps, the later
// message in the conversation comes first. Never reorder the conversation.
export function artifactTimeline(answers: ReadonlyMap<string, Artifact>) {
  return Array.from(answers.values()).reverse().sort((a, b) =>
    Date.parse(b.view?.createdAt ?? b.message.createdAt) - Date.parse(a.view?.createdAt ?? a.message.createdAt));
}

// A newer saved view can have a different date, title and specialist.
// Only the authorized pin can describe a row in the Pinned filter.
export function pinnedTimeline(timeline: Artifact[], answers: ReadonlyMap<string, Artifact>) {
  const pins = new Map<string,Artifact>();
  for (const group of timeline) {
    const id = group.view?.pinnedMessageId;
    const pinned = id && answers.get(id);
    if (pinned && pinned.view?.artifactId === group.view?.artifactId) {
      pins.set(pinned.message.id,{...pinned,history:group.history});
    }
  }
  return artifactTimeline(pins);
}

export interface ArtifactTabs { ids: Uuid[]; active: Uuid | null }
export const noTabs: ArtifactTabs = { ids: [], active: null };

export function openTab(tabs: ArtifactTabs, id: Uuid, answers?: ReadonlyMap<string,Artifact> | ArtifactView[]): ArtifactTabs {
  const group = (messageId:string) => Array.isArray(answers)
    ? answers.find(view => view.messageId === messageId)?.artifactId
    : answers?.get(messageId)?.view?.artifactId;
  const root = group(id);
  if (root && tabs.ids.some(other => group(other) === root)) {
    return {ids:tabs.ids.map(other => group(other) === root ? id : other), active:id};
  }
  return { ids: tabs.ids.includes(id) ? tabs.ids : [...tabs.ids, id], active: id };
}

// Reads may still update permissions after dismissal. Only the latest user
// navigation may change which panel is shown.
export function artifactNavigation() {
  let generation = 0;
  let clearing: string | undefined;
  return {
    cancel() { generation++; },
    beginClear(href: string) {
      if (clearing === href) return false;
      clearing = href;
      return true;
    },
    // Back/Forward can land on the same URL as a pending replace.
    historyChanged() { clearing = undefined; generation++; },
    linkChanged(param: string | null, href: string) {
      const ownClear = param === null && href === clearing;
      clearing = undefined;
      if (!ownClear) generation++;
      return ownClear;
    },
    async check<T>(request: Promise<T>) {
      const current = ++generation;
      const result = await request;
      return current === generation ? result : undefined;
    },
  };
}

// Losing the last authorized tab goes back to the board only if it is still open.
export function artifactPanelState(panel: string | null, previous: ArtifactTabs, checking: boolean,
  answers: ReadonlyMap<Uuid, Artifact>) {
  const tabs = availableTabs(previous, answers);
  const board = panel === 'board' || (panel === 'artifacts' && !tabs.active);
  const visible = board || panel === 'artifacts';
  return { tabs, board, visible, checking:visible && checking };
}

export function closeTab(tabs: ArtifactTabs, id: Uuid): ArtifactTabs {
  const index = tabs.ids.indexOf(id);
  if (index === -1) return tabs;
  const ids = tabs.ids.filter(other => other !== id);
  const active = tabs.active === id ? ids[index] ?? ids[index - 1] ?? null : tabs.active;
  return { ids, active };
}

// Never replace an entry that Back or another navigation has already changed.
export function closedArtifactHref(href: string, chat: string, opened: {param:string; group?:string}, closingGroup?: string) {
  if (closingGroup && closingGroup !== opened.group) return;
  const url = new URL(href);
  if (url.pathname !== '/c/' + chat || url.searchParams.get('artifact') !== opened.param) return;
  url.searchParams.delete('artifact');
  return url.pathname + url.search + url.hash;
}

// Replay can reveal that a saved message was a routing notice rather than an answer.
export function availableTabs(tabs: ArtifactTabs, answers: ReadonlyMap<Uuid, Artifact>): ArtifactTabs {
  if (tabs.ids.every(id => answers.has(id))) return tabs;
  const ids = tabs.ids.filter(id => answers.has(id));
  return { ids, active: tabs.active && answers.has(tabs.active) ? tabs.active : ids.at(-1) ?? null };
}


export function creativeEvents(run?: RunView, updates: Artifact['creativeUpdates']=[]) {
  const entries = new Map<string, { seq: number; clientId: string; period: string }>();
  const ads = updates.filter(l=>!l.level || l.level==='ad');
  if (run?.status !== 'done') return ads;
  for (const { seq, name, input, status, ambiguous, reportPeriod } of run.tools) {
    if (ambiguous || !seq || name !== 'report' || status !== 'done' || !input || typeof input !== 'object') continue;
    if (!('name' in input) || (input.name !== 'ad_breakdown' && input.name !== 'creative_performance')) continue;
    if (input.name==='ad_breakdown' && 'level' in input && input.level!=='ad') continue;
    if (!('client_id' in input) || typeof input.client_id !== 'string') continue;
    const period = [reportPeriod?.from ?? ('from' in input && input.from), reportPeriod?.to ?? ('to' in input && input.to)].filter(v => typeof v === 'string').join(' – ');
    const filter = 'statuses' in input && Array.isArray(input.statuses) ? input.statuses.join(', ') : '';
    const label = [period, filter].filter(Boolean).join(' · ');
    const key = input.client_id + ':' + label;
    if (!entries.has(key)) entries.set(key, { seq, clientId: input.client_id, period: label });
  }
  // Keep any other periods for the same client available in the picker.
  const replaced = new Set(updates.map(u=>u.rootSeq));
  const saved = [...entries.values()].filter(e=>!replaced.has(e.seq));
  return [...ads,...saved.sort((a,b)=>Number(!!b.period)-Number(!!a.period))];
}
