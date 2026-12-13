import { BOOKING_DIMENSIONS, CALCULATION_NAME_MAX, isArtifactAnswer, UPLOAD_DIMENSIONS } from '@koup-agents/contracts';
import { z } from 'zod';
import { permittedReports, reportHistory, REPORT_RUN_LIMIT } from './report-events.ts';
import type { Q } from './db.ts';
import { DENY_CLIENT, isUuid, type Row } from './util.ts';

export interface Clarification {
  request: string;
  previousPeriod?: { from: string; to: string };
}

// Called under the conversation lock, before inserting the new user message.
// Bind an explicit repeat to the immediately preceding single-client question.
// It may still be queued. An opaque equality check keeps the prior card ID,
// results and filters out of the new card's agent-readable input.
export async function repeatReportSource(q: Q, user: string, chat: string, body: {
  content: string; clientId?: string; repeatFromClientId?: string; artifactSourceId?: string;
}) {
  const { clientId, repeatFromClientId: from } = body;
  if (!from || !clientId || from === clientId || body.artifactSourceId) return;
  const target = /^(?:\/artifact\s+)?(?:(?:can|could|would) you )?(?:please[, ]+)?(?:(?:(?:do|show|run) )?(?:the )?same(?: report)?|repeat(?: that| it| the report)?) (?:for|on|with) (.+)$/i.exec(body.content.trim())?.[1];
  if (!target) return;
  const [row] = await q<{binding:string; name:string; ordinal:number}[]>`
    select md5(c.id::text) as binding, r.name, r.ordinal from app.card c
    join app.client_roster r on r.client_id=${clientId}
    join app.user_client_access u on u.client_id=r.client_id and u.user_id=${user}
    where c.conversation_id=${chat} and c.acting_user_id=${user} and c.client_id=${from}
      and c.client_scope=array[c.client_id] and c.kind='question' and c.origin='user'
      and c.interactive and c.parent_card_id is null and c.root_card_id is null
      and app_private.card_access_ok(c)
      and c.input->>'messageId'=(select m.id::text from app.message m where m.conversation_id=${chat}
        and m.role='user' order by m.created_at desc,m.id desc limit 1)
    limit 1`;
  if (!row) return;
  const normalize = (text: string) => text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu)?.join(' ');
  const name = normalize(row.name);
  if (target.replace(/[.!?]+$/, '') === '#' + row.ordinal || (name && normalize(target) === name)) return row.binding;
}

type Answer = {
  run_id: string; card_id: string; scope: string[]; report: boolean; repeat_for: string | null;
  question: string; current_text: string; reply: string; lookup_allowed: boolean; delegated: boolean;
};

// Use the root question's order even for a retry or a background handoff. Pick
// the preceding user message BEFORE checking success, so a denial, cancellation
// or failed turn cannot silently substitute an older answer.
async function previousAnswers(q: Q, card: Row, skip: 0 | 1) {
  const { acting_user_id:user, conversation_id:chat } = card;
  return q<Answer[]>`
    with recursive anchor as (
      select root.id, root.created_at, m.id as message_id, m.created_at as sent, m.content,
        root.input->>'repeatOf' as repeat_of, root.client_id as target
      from app.card live join app.card root on root.id=coalesce(live.root_card_id,live.id)
      join app.message m on m.id::text=root.input->>'messageId' and m.conversation_id=root.conversation_id
      where live.id=${card.id} and live.agent_id=${card.agent_id} and live.acting_user_id=${user}
        and root.conversation_id=${chat} and m.role='user' and m.author_user_id=${user}
        and app_private.conversation_visible(${user},${chat})
    ), previous as (
      -- Use the same (created_at,id) tuple as the dispatcher, without
      -- truncating timestamps to JS milliseconds. Cardless refusals count too.
      select root.id,m.author_user_id,left(m.content,2000) as question,root.client_id,
        case when ${skip}=0 and md5(root.id::text)=a.repeat_of and root.client_id<>a.target
          and root.client_scope=array[root.client_id] then a.target end as repeat_for
      from anchor a
      join app.message m on m.conversation_id=${chat} and m.role='user' and m.created_at<=a.sent
      left join app.card root on root.conversation_id=m.conversation_id and root.kind='question'
        and root.parent_card_id is null and root.root_card_id is null and root.input->>'messageId'=m.id::text
      where m.id<>a.message_id and (coalesce(root.created_at,m.created_at),coalesce(root.id,m.id))<(a.created_at,a.id)
      order by coalesce(root.created_at,m.created_at) desc,coalesce(root.id,m.id) desc limit 1 offset ${skip}
    ), family as (
      select c.id, c.id as root, c.agent_id, c.id=a.id as current_turn, c.input->>'messageId' as message_id,
        case when c.client_id is not null then array[c.client_id]
          else coalesce(c.client_scope,array(select client_id from app.user_client_access where user_id=${user})) end as scope
      from anchor a cross join previous p cross join app.card c
      where p.author_user_id=${user} and c.conversation_id=${chat} and c.acting_user_id=${user}
        and c.kind='question' and c.origin='user' and c.interactive
        and c.root_card_id is null and c.parent_card_id is null and coalesce(c.input->>'intent','ask')='ask'
        and (c.client_id is null or c.client_scope is null or c.client_id=any(c.client_scope))
        and (c.id=a.id or (c.id=p.id
          and c.status in ('done','waiting_child') and c.lease_owner is null))
        and app_private.card_access_ok(c)
      union all
      select c.id, f.root, c.agent_id, f.current_turn, f.message_id,
        case when c.client_id is not null then array[c.client_id] else coalesce(c.client_scope,f.scope) end
      from family f join app.card c on c.parent_card_id=f.id and c.root_card_id=f.root
      where c.conversation_id=${chat} and c.acting_user_id=${user} and coalesce(c.input->>'intent','ask')='ask'
        and ((c.kind='question' and c.origin='user' and c.interactive and c.input->>'messageId'=f.message_id)
          or (c.kind='handoff' and c.origin='handoff'))
        and (f.current_turn or (c.status in ('done','waiting_child') and c.lease_owner is null))
        and (c.client_id is null or c.client_id=any(f.scope))
        and (c.client_scope is null or (c.client_scope <@ f.scope and (c.client_id is null or c.client_id=any(c.client_scope))))
        and app_private.card_access_ok(c)
        and app_private.tool_allowed(${user},f.agent_id,case when c.kind='question' then 'route_to_agent' else 'handoff' end)
    )
    select r.id as run_id, prior.id as card_id, p.question, a.content as current_text, reply.content as reply,
      p.repeat_for, case when p.repeat_for is not null then prior.scope
        else array(select id from unnest(prior.scope) id where id=any(live.scope)) end as scope,
      app_private.tool_allowed(${user},prior.agent_id,'resolve_client')
        and app_private.tool_allowed(${user},live.agent_id,'resolve_client') as lookup_allowed,
      exists(select from app.card child where child.parent_card_id=prior.id) as delegated,
      exists(select from app.run_event e where e.run_id=r.id and e.conversation_id=${chat}
        and e.type='tool.started' and e.data->>'name' in ('report','booking_counts')) as report
    from family live cross join previous p cross join anchor a
    join family prior on not prior.current_turn and (
      (p.repeat_for is null and prior.scope && live.scope) or
      (p.repeat_for is not null and prior.scope=array[p.client_id] and live.scope=array[p.repeat_for]))
    join lateral (select id,agent_id,status from app.run where card_id=prior.id
      order by started_at desc,id desc limit 1) r on r.status='succeeded' and r.agent_id=prior.agent_id
    join app.message reply on reply.run_id=r.id and reply.card_id=prior.id and reply.agent_id=r.agent_id
      and reply.role='assistant' and reply.conversation_id=${chat}
    where live.current_turn and live.id=${card.id}
    order by reply.created_at desc,reply.id desc limit 26`;
}

type Report = Awaited<ReturnType<typeof reportHistory>>[number];
const filters = z.object({
  client_id:z.string().uuid(), name:z.string(),
  level:z.enum(['campaign','ad_set','ad']).optional(),
  entity:z.enum(['campaign','ad_set','ad','contact','lead']).optional(),
  dimension:z.enum([...BOOKING_DIMENSIONS,...UPLOAD_DIMENSIONS]).optional(),
  task_stage:z.enum(['in_queue','need_attention','uploaded','production','untracked','all']).optional(),
  stale_days:z.number().int().min(1).max(365).optional(),
  limit:z.number().int().min(1).max(50).optional(),
  offset:z.number().int().min(0).max(1_000_000).optional(),
  // A pinned reference only. The reader re-resolves and rechecks it.
  calculation_name:z.string().min(2).max(CALCULATION_NAME_MAX).optional(),
  calculation_source:z.enum(['agency','client']).optional(),
  calculation_version:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
});

// Deliver only registry parameters. Never include tool previews, raw contact
// values, parent card data or an unresolved period that would default to today.
export function reportReference({seq,input,period}: Report) {
  if (!period && input.name !== 'creative_uploads' && input.name !== 'stuck_opportunities') return;
  const parsed = filters.safeParse(input);
  if (!parsed.success || !Number.isSafeInteger(seq) || seq < 1) return;
  return { reportNumber:seq, ...parsed.data, ...period, ...(input.statuses ? {statuses:input.statuses} : {}) };
}

export function recentReports(reports: Report[]) {
  const references = [];
  for (let i=reports.length-1;i>=0 && references.length<5;i--) {
    const reference = reportReference(reports[i]!);
    if (reference) references.push(reference);
  }
  return references;
}

async function references(q: Q, card: Row, answers: Answer[], correctedClient?: string) {
  const sources = answers.filter(a => a.report && isArtifactAnswer(a.reply)).slice(0,REPORT_RUN_LIMIT);
  if (!sources.length) return [];
  const { acting_user_id:user, conversation_id:chat } = card;
  const reports = await reportHistory(q,user,chat,{runs:sources.map(a=>a.run_id),calculations:true});
  const allowed = await permittedReports(q,user,chat,reports.map(r=>r.seq),card.agent_id,answers[0]?.repeat_for);
  return recentReports(reports.filter(({seq,input}) => isUuid(input.client_id) &&
    (!correctedClient || input.client_id===correctedClient) &&
    sources.find(a=>a.run_id===allowed.get(seq))?.scope.includes(input.client_id)));
}

function emptyLookup(preview: string) {
  try {
    const outer = JSON.parse(preview);
    const value = typeof outer?.result === 'string' ? JSON.parse(outer.result) : outer?.result ?? outer;
    return Array.isArray(value?.matches) && value.matches.length===0;
  } catch { return false; }
}

// The assistant may paraphrase the refusal. Verify a completed, unambiguous
// resolver lookup on that same delivered attempt. A route/access denial, later
// success, or a mixed answer must not become a pending client correction.
async function missingClient(q: Q, chat: string, answer: Answer) {
  if (!answer.lookup_allowed || answer.delegated) return false;
  const reply = answer.reply.trim();
  // The artifact filter also excludes variants of the no-match response.
  // Require resolver evidence for those variants, just as for a paraphrase.
  const normalized = (text:string) => text.toLowerCase().replace(/\.$/,'');
  if (normalized(reply)!==normalized(DENY_CLIENT) && !isArtifactAnswer(reply)) return false;
  const events = await q<{type:string; name:string; call_id:string|null; ok:boolean; preview:string}[]>`
    select type,data->>'name' as name,data->>'toolCallId' as call_id,
      (data->'isError'='false'::jsonb and coalesce(data->'ambiguous','false'::jsonb)='false'::jsonb) as ok,
      case when data->>'name'='resolve_client' then data->>'outputPreview' end as preview
    from app.run_event where run_id=${answer.run_id} and conversation_id=${chat}
      and (card_id is null or card_id=${answer.card_id})
      and (type='route' or (type in ('tool.started','tool.completed')
        and coalesce(data->>'name','') not in ('koup_context','list_clients','update_my_card')))
    order by seq limit 81`;
  if (!events.length) return reply===DENY_CLIENT; // Older replies can predate tool history.
  if (events.length%2) return false;
  for (let i=0;i<events.length;i+=2) {
    const start=events[i]!, end=events[i+1]!;
    if (start.type!=='tool.started' || end.type!=='tool.completed' || start.name!=='resolve_client' ||
        end.name!==start.name || start.call_id!==end.call_id || !end.ok || !emptyLookup(end.preview)) return false;
  }
  return true;
}

// This only bounds which context may be supplied. The resolver still owns
// client selection. Never pass the roster, lookup output or suggested IDs.
async function correctionMatches(q: Q, user: string, answer: Answer) {
  const text = answer.current_text.trim().replace(/^(?:i meant|i mean|it['’]s|the client is|sorry[, ]+i meant)\s+/i,'');
  const words = (value:string): string[] => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const tokens = words(text);
  if (!tokens.length || text.length>100) return [];
  const clients = await q<{client_id:string;name:string;ordinal:number}[]>`
    select r.client_id,r.name,r.ordinal from app.client_roster r join app.user_client_access u using(client_id)
    where u.user_id=${user} and r.client_id=any(${answer.scope}::uuid[]) limit 50`;
  return clients.filter(c => {
    const name = words(c.name);
    return text==='#'+c.ordinal || tokens.every(token=>name.includes(token));
  });
}

// A short question about the last answer's evidence or confidence. Anchor the
// whole message so "What is a primary source?" or "How sure are you about the
// weather?" stay ordinary conversation.
const FIGURE = '(?:(?:the|your|that|this|those|these) )?(?:figures?|numbers?|totals?|results?|data|stats?|count)';
const EVIDENCE = [
  /^(?:(?:what(?:['’]s| is| was| are) )?(?:the |your )?)?(?:sources?|evidence|proof|citations?)$/i,
  /^(?:how (?:sure|confident|certain) are you|are you (?:sure|certain|confident))$/i,
  new RegExp(`^how (?:sure|confident|certain) are you (?:about|of) where ${FIGURE} (?:came|come|comes) from$`,'i'),
  new RegExp(`^(?:where did you (?:get|find|pull) ${FIGURE}|where (?:did|does|do) ${FIGURE} come from)$`,'i'),
  new RegExp(`^how (?:(?:was|were|is|are) ${FIGURE} |did you )(?:calculated?|computed?|derived?|counted|count|worked out|work (?:it|that|this|them) out)(?: ${FIGURE})?$`,'i'),
];
// An optional leading address, as in “Agent, how sure are you?”.
const addressed = (text: string) => text.replace(/^agent,\s*/i, '');

// A short question about the price coverage, collection status, missing value
// or ROAS completeness of the last money figure. Anchor the whole message, with
// no standalone keyword, so “How many had a price increase?” or “Is that money
// laundering?” never selects pricing guidance.
const SUBSET = '(?: (?:bookings?|appointments?|of them|of those|of these))?';
const MONEY = '(?:that|this|it|those|these|the)(?: (?:money|amount|value|booking value|revenue|total|figure|number|\\$[\\d,.]+))?';
const ZERO = '(?:\\$0(?:\\.00)?|0 dollars|zero(?: dollars)?)';
const PRICING = [
  new RegExp(`^how many${SUBSET} (?:had|have|has|got|came with|carried|(?:did not|didn['’]t|do not|don['’]t) have|(?:were|are) (?:missing|without)|lacked) (?:a |any |no )?(?:structured )?(?:prices?|price data)$`,'i'),
  new RegExp(`^how many${SUBSET} (?:were|are|was|is) (?:un)?priced$`,'i'),
  new RegExp(`^(?:is|was|has|have|are|were) ${MONEY} (?:been )?(?:actually |really )?(?:collected|received|(?:actual|real|collected) (?:cash|money))$`,'i'),
  new RegExp(`^(?:did|have|has) (?:we|they|the client) (?:actually |really )?(?:collect(?:ed)?|receive[d]?) (?:that|this|it)(?: money)?$`,'i'),
  /^how much(?: (?:money|value|booking value|revenue))? (?:is|was|are|were) (?:missing|unpriced|not priced)$/i,
  /^(?:what(?:['’]s| is| was) )?(?:the )?(?:price|pricing) coverage$/i,
  new RegExp(`^(?:is|was) (?:that|this|it|the)(?: the)?(?: booking)?(?: roas)? (?:partial|full|complete|incomplete)(?: (?:booking )?roas)?$`,'i'),
  new RegExp(`^(?:is|was) (?:that|this|it) (?:really |actually |a )?(?:(?:real|genuine|true|known) )?${ZERO}(?: (?:real|genuine|correct|right))?$`,'i'),
  new RegExp(`^why (?:is|was) ${MONEY} ${ZERO}$`,'i'),
];
// Reports whose rows carry booking prices, or whose bookings they describe.
const PRICED_REPORTS = new Set(['booking_counts','booking_breakdown','ad_breakdown','creative_performance']);
function pricingFollowup(text: string) {
  const parts = addressed(text.trim()).replace(/^(?:and|but|so|ok(?:ay)?),?\s+/i,'').replace(/[.!?\s]+$/,'').split(/\?+\s*/);
  return parts.every(part => PRICING.some(pattern => pattern.test(part)));
}

// A short question about booking details the reports lack. Anchor the whole
// message so "What car models does Toyota make?" or "How do bank deposits
// work?" stay ordinary conversation.
const GAP = '(?:deposits?(?: notes?)?|conflicting attribution|attribution conflicts?)';
const REPORT_GAP = new RegExp(`^(?:(?:what|which|any)(?: car| vehicle)? (?:models?|vehicles?)|any ${GAP}|(?:was|were) there (?:any )?${GAP}|(?:what was )?(?:the )?first[- ]touch(?: source)?)$`,'i');

// Only a standalone modifier is implicit context. A new question about
// a time zone or the origin of something is ordinary conversation.
const modifierOf = (text: string) => text.replace(/[.!?,\s]+$/, '')
  .replace(/^(?:in|using|use|for|only|just|include|with|how many(?: (?:are|were|have been|got))?)\s+/i,'')
  .replace(/\s+(?:only|please|instead)$/i,'');

// A short modifier about who sent the follow-up. It carries context only when
// the latest authorized report was speed_to_lead. Anchor it so "How many staff
// should we hire?" stays ordinary conversation.
const SENDER = '(?:(?:actual|real) )?(?:staff|humans?|people|a person|(?:sales )?reps?|team members?)';
const SPEED_FOLLOWUP = new RegExp(`^(?:(?:sent )?by )?(?:${SENDER}|automat(?:ed|ion)|workflows?|never contacted|not contacted)$`,'i');

// Only pull authorized business evidence for continuations. A standalone
// question still uses the local conversation, without consulting source views.
// Corrections after a failed lookup are handled separately below.
function mayReferToReport(card: Row) {
  if (card.kind === 'handoff' || card.root_card_id) return true;
  const text = String(card.input?.text ?? '').trim();
  // "Add 2 and 2" and "now what is 2 + 2?" are standalone even if the
  // last answer was a report. Keep genuine references like "add 2 to that".
  const math = text.toLowerCase().replace(/\b(now|please|what|is|s|the|sum|of|calculate|compute|plus|minus|add|subtract|times|multiply|divide|divided|by|and|from|to|with|over|equals?)\b/g,'');
  if (/\d/.test(math) && /^[\d\s.,'’+*/^%!?=×÷()−-]+$/.test(math)) return false;
  const modifier = modifierOf(text);
  // A paired “How sure are you? Where did you get the figure?” must match in full.
  if (modifier.split(/\?+\s*/).every(part => EVIDENCE.some(pattern => pattern.test(addressed(part))))) return true;
  if (REPORT_GAP.test(modifier)) return true;
  if (/^(?:utc|gmt|[ecmp][sd]?t|ist|time ?zone|cancel(?:led|ed|lations?)|remaining|deleted|created|appointments?)$/i.test(modifier)) return true;
  // Validate the whole zone with the same calendar implementation as the
  // reports. IANA locations can contain punctuation, digits and subregions.
  if (modifier.includes('/') && modifier.length <= 100 && !/\s/.test(modifier)) {
    try { new Intl.DateTimeFormat('en', { timeZone: modifier }); return true; }
    catch (error) { if (!(error instanceof RangeError)) throw error; }
  }
  return /\b(it|this|that|these|those|they|them|earlier|before|above|again|same|previous|repeat|continue|compare|instead|show|explain|why|also|add|remove|more|less|table|chart|breakdown|detail[s]?|campaigns?|ads?|leads?|contacts?|bookings?|revenue|spend|roas|cost|yesterday|today|week|month|period|report|client|[0-9]+ days?)\b/i.test(text)
    || /^(and|but|what about|how about|now|aur|phir)\b/i.test(text);
}

export async function followupContext(q: Q, card: Row) {
  if (!isUuid(card.id) || !card.conversation_id || card.client_scope?.length===0 ||
      !(card.kind === 'question' && card.origin === 'user' && card.interactive ||
        card.kind === 'handoff' && card.origin === 'handoff') ||
      (card.input?.intent && card.input.intent !== 'ask')) return {};
  const answers = await previousAnswers(q,card,0);
  const target = answers[0]?.repeat_for;
  if (target) {
    // A report number links to evidence on the original client. Carry only
    // validated parameters, replacing the old scope with the approved target.
    // A calculation pin belongs to the original client's revision. Never carry it.
    const reports = (await references(q,card,answers)).filter(r => r.name !== 'calculation');
    return { repeatReports: reports.map(({reportNumber, ...params}) => ({ ...params, client_id:target })) };
  }
  if (answers.some(a=>a.report)) {
    // A routed or handed-off card carries a brief. Use the user's own message.
    const delegated = card.kind === 'handoff' || card.root_card_id;
    if (pricingFollowup(String((delegated ? answers[0]?.current_text : card.input?.text) ?? ''))) {
      const priced = (await references(q,card,answers)).filter(r => PRICED_REPORTS.has(r.name));
      if (priced.length) return { recentReports:priced, pricingFollowup:true as const };
    }
    if (mayReferToReport(card)) return { recentReports:await references(q,card,answers) };
    if (!SPEED_FOLLOWUP.test(modifierOf(String(card.input?.text ?? '').trim()))) return {};
    // Carry it only when the latest verified reference is speed_to_lead, so the
    // same words after another report stay ordinary conversation.
    const reports = await references(q,card,answers);
    return reports[0]?.name === 'speed_to_lead' ? { recentReports:reports } : {};
  }
  const leaves = answers.filter(a=>!a.delegated);
  const miss = leaves[0];
  if (!miss || leaves.length!==1 || !await missingClient(q,card.conversation_id,miss)) return {};
  const matches = await correctionMatches(q,card.acting_user_id,miss);
  if (!matches.length) return {};
  const reports = matches.length===1 ? await references(q,card,await previousAnswers(q,card,1),matches[0]!.client_id) : [];
  const dated = reports.find(r=>r.from && r.to);
  const clarification: Clarification = {request:miss.question};
  if (dated?.from && dated.to) clarification.previousPeriod = {from:dated.from,to:dated.to};
  return { clarification, recentReports:reports };
}
