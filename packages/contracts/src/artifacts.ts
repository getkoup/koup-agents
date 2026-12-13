// Decide from the user's request only. Output format and tool calls never imply intent.
export type ArtifactAction = 'create' | 'add' | 'refresh';

export interface ArtifactView {
  artifactId: string; // Original assistant message
  messageId: string;  // This view's assistant message
  action: ArtifactAction;
  pinned: boolean;
  pinnedMessageId?: string; // The authorized revision the library opens
  verifiedBookingSource?: true; // Current access and exact refresh chain back to an independent booking addition
  createdAt: string;
  reportSeqs: number[];
}

export const ARTIFACT_PIN_LIMIT = 120;

export interface ArtifactPin {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  title: string;
  agentId: string;
  createdAt: string;
}

export function artifactTitleLead(content: string) {
  return content.slice(0,240).trim().split('\n',1)[0]!.replace(/^#{1,6}\s+|[*`]/g,'').trim();
}

type TitleEvidence = { lead: string; question: string; reports: string[]; historical?: boolean; verifiedBookingSource?: true };

// Identify the subject, not the wording, punctuation or numerical value of
// a claimed status. Excluding uploads from a comparison is not a status.
function uploadSubject(text: string) {
  const words = text.replace(/[^a-z0-9]+/gi,' ');
  return /\b(?:agent (?:task|tax) manager|ads? to upload)\b/i.test(words) ||
    (/\bupload(?:s|ed)?\b/i.test(words) && /\b(?:pending|waiting|queue|tracker|status|tasks?)\b/i.test(words));
}

function unsupportedUpload(view: TitleEvidence) {
  if (view.reports.includes('creative_uploads')) return false;
  const question = view.question.replace(/\bdid you not check\b|\bwhy not\b/gi,'');
  const comparison = /\b(?:compare|comparison|campaigns?|ad sets?|performance|roas|spend|without|exclude|except|ignore|skip|no|not|never|don't|don’t|versus|vs|instead of)\b/i;
  const lead = view.lead.replace(/(?:\bwithout|\bexcluding|, not) (?:the )?(?:pending (?:ad |creative )?uploads?|upload (?:queue|tracker))\b/gi,'');
  return view.historical || uploadSubject(lead) || (!comparison.test(question) && uploadSubject(question));
}

export function bookingReportsOnly(reports: string[]) {
  return reports.length > 0 && reports.every(name=>name==='booking_breakdown' || name==='booking_counts');
}

// A sibling with identical reports says nothing about which question the
// user refreshed. Only the server can verify the selected source chain.
export function artifactTitleFallback(view: TitleEvidence, action: ArtifactAction, root?: TitleEvidence) {
  if (view.reports.includes('creative_uploads')) return;
  if (unsupportedUpload(view)) return 'Creative uploads';
  if (action !== 'refresh' || !root || !unsupportedUpload(root)) return;
  if (bookingReportsOnly(view.reports)) return view.verifiedBookingSource ? undefined : 'Booking report';
  return 'Creative uploads';
}

// A successful routing run can end with a standard access refusal.
export function isArtifactAnswer(content: string) {
  const text = content.trim();
  return !!text && text !== '(no answer)' && !/^No client by that name in your accounts\.?$/i.test(text)
    && !/^You don['’]t have access to the .+\. Ask (?:the .+ or )?an admin\.?$/i.test(text);
}

// Only a standalone reference to the delivered reply. Instructions to
// generate, reformat or save something new still use ordinary chat.
export function artifactPromotion(text: string): 'save' | 'pin' | undefined {
  const phrase = text.trim().toLowerCase().replace(/\s+/g,' ')
    .replace(/^(?:(?:can|could|would|will) you )?(?:please[ ,]+)?/, '')
    .replace(/[?.!]+$/, '').replace(/,? please$/, '');
  const match = /^(save|pin|save and pin) (?:this|that|it|(?:this|that|the|the last|the previous) (?:answer|reply|report|table|result|view|artifact))(?: as (?:an? )?(?:artifact|view))?$/.exec(phrase);
  if (match) return match[1] === 'save' ? 'save' : 'pin';
}

export function artifactIntent(text: string): ArtifactAction | undefined {
  const request = text.trim();
  if (artifactPromotion(request)) return;
  if (/^\/artifact\s+\S/i.test(request)) return 'create';
  if (/^add to this artifact:\s+\S/i.test(request)) return 'add';
  const phrase = request.toLowerCase().replace(/\s+/g, ' ')
    .replace(/^(?:(?:can|could|would|will) you )?(?:please[ ,]+)?/, '').replace(/[?.!]+$/, '');
  if (/\b(?:not|never|no|without|instead|unless|if|whether|maybe|or|example|instructions?|tutorial|sql|database)\b|n['’]t\b/.test(phrase)) return;
  if (/^refresh (?:this|that|the|my|the current) artifact$/.test(phrase)) return 'refresh';
  if (/^(?:add .+ (?:to|in)|add to|update|revise) (?:this|that|the|my|the same|the current) artifact(?:$|[ :,])/.test(phrase)) return 'add';
  const create = /^(?:create|make|build|generate|save|add)(?: me)? (?:an? |a new |another |this )?(?:(?:bookings|ads|sales|overview|interactive) )?(artifact|dashboard|view)(.*)$/.exec(phrase);
  if (create && /^(?:$|[:,]| (?:for|of|in|with|showing|that|from|on|using|to show|about|here|please)\b)/.test(create[2]!)) return 'create';
  if (/^(?:turn|make|save|show|put) (?:this|that|it|the (?:answer|report|table|results?)) (?:into|as|in) an? (?:artifact|dashboard|view)$/.test(phrase)) return 'create';
}
