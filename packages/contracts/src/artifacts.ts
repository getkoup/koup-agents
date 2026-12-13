// Decide from the user's request only. Output format and tool calls never imply intent.
export type ArtifactAction = 'create' | 'add' | 'refresh';

export interface ArtifactView {
  artifactId: string; // Original assistant message
  messageId: string;  // This view's assistant message
  action: ArtifactAction;
  pinned: boolean;
  pinnedMessageId?: string; // The authorized revision the library opens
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

type TitleEvidence = { lead: string; historical: boolean; verifiedUploads: boolean };

// A daily reformat can repeat a queue claim under a neutral question. Check
// only the displayed lead. An addition stands on its own evidence, whereas
// an unverified refresh repeats the original report.
export function protectUploadTitle(view: TitleEvidence, action: ArtifactAction, original?: TitleEvidence) {
  function unsupported(source: TitleEvidence) {
    if (source.verifiedUploads) return false;
    if (source.historical) return true;
    const lead = source.lead.replace(/_/g,' ').replace(/\s+/g,' ')
      .replace(/(?:\bwithout|\bexcluding|, not) pending (?:ad |creative )?uploads?\b/gi,'');
    return /\b(?:pending (?:ad |creative )?uploads?|pending to be uploaded|waiting (?:for|to be) upload(?:ed)?)\b/i.test(lead)
      || /\b(?:uploads? (?:(?:are|is|still) )?pending|upload queue (?:is )?(?:clear|empty)|(?:no|zero|\d+) ads? to upload)\b/i.test(lead);
  }
  return unsupported(view) || (!view.verifiedUploads && action === 'refresh' && !!original && unsupported(original));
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
