import type { ArtifactView, Message } from '@koup-agents/contracts';
import { answerArtifacts, artifactTimeline, type Artifact } from './artifacts';
import type { RunView } from './runs';
import { connectAnswers } from './workspaceModel';

export function canPromote(message: Message, run?: RunView) {
  return message.role === 'assistant' && !!message.runId && !!message.cardId &&
    !!message.content.trim() && message.content.trim() !== '(no answer)' &&
    run?.status === 'done' && !run.routes.length;
}

// Only the server's saved IDs enter the board. Each answer retains its own
// evidence and the latest view represents its entire group on the board.
export function artifactLibrary(messages: Message[], chat: string | undefined, runs: Map<string, RunView>,
  views: ArtifactView[], link: string | null) {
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
  const groups = new Map<string, Artifact[]>();
  for (const view of views) {
    const item = answers.get(view.messageId);
    if (!item || !answers.has(view.artifactId)) continue;
    const group = groups.get(view.artifactId) ?? [];
    group.push(item);
    groups.set(view.artifactId,group);
  }
  const timeline = Array.from(groups, ([root, group]) => ({
    ...group[0], title: answers.get(root)!.title, history: group.map(item => item.message.id),
  }));

  // Pre-migration links are previews, never a write or a reason to catalogue
  // the conversation. Keep the historical report-replay rules for those links.
  if (link && !saved.has(link) && (link !== 'board' && link !== 'latest' || !timeline.length)) {
    const historic = answerArtifacts(messages.filter(m => {
      const run = runs.get(m.id);
      return !run || (run.status === 'done' && !run.routes.length);
    }),chat);
    const prior = connectAnswers(historic,runs,messages);
    const preview = link === 'board' ? artifactTimeline(prior) : link === 'latest'
      ? artifactTimeline(prior).slice(0,1) : prior.has(link) ? [prior.get(link)!] : [];
    for (const item of preview) {
      answers.set(item.message.id,item);
      const run = runs.get(item.message.id);
      if (run) sources.set(item.message.id,run);
    }
    return { answers, sources, timeline:link === 'board' ? preview : timeline, latest:timeline[0] ?? preview[0] };
  }
  return { answers, sources, timeline, latest:timeline[0] };
}
