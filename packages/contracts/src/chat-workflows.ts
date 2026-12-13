// A workflow is named by its whole normalized question. No regular expressions,
// arguments or executable steps. Lengths are measured in UTF-16 code units.
export const WORKFLOW_PHRASE_MAX = 120;
export const WORKFLOW_INSTRUCTIONS_MAX = 1200;
export const WORKFLOW_SCOPE_LIMIT = 20;
export const WORKFLOW_HISTORY_LIMIT = 20;

// Used by the editor, the local dry run and dispatch. Never truncate a
// question to make it match. Internal punctuation and accents stay distinct.
export function workflowPhrase(text: string): string | null {
  const key = text.toLowerCase().normalize('NFC').replace(/\s+/gu, ' ').trim()
    .replace(/[.!?。！？ ]+$/u, '');
  return key && key.length <= WORKFLOW_PHRASE_MAX && !key.startsWith('/')
    && /[\p{L}\p{N}]/u.test(key) && !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u.test(key) ? key : null;
}

// Keep the editor, approval endpoint and stored revisions on the same plain
// text boundary. Normalize before preview, never after the Owner confirms.
export function validWorkflowInstructions(text: string): boolean {
  return text.length >= 1 && text.length <= WORKFLOW_INSTRUCTIONS_MAX && text === text.trim()
    && text === text.normalize('NFC') && !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u.test(text.replaceAll('\n', ''));
}

export function workflowMatches(phrase: string, example: string): boolean {
  const key = workflowPhrase(phrase);
  return key !== null && key === workflowPhrase(example);
}

// Each (scope, phrase) has independent, append-only versions. Zero is
// unpublished. A null revision removes a workflow or restores inheritance.
export interface WorkflowHead {
  version: number;
  instructions: string | null;
}
export interface EffectiveWorkflow {
  source: 'agency' | 'client';
  version: number;
  instructions: string;
}
export function effectiveWorkflow(agency: WorkflowHead, client?: WorkflowHead): EffectiveWorkflow | null {
  if (client?.instructions != null) return { source: 'client', version: client.version, instructions: client.instructions };
  if (agency.instructions !== null) return { source: 'agency', version: agency.version, instructions: agency.instructions };
  return null;
}

// Owner-only management. GET /chat-workflows?expectedUserId=...&scope=agency|<uuid>
// lists active phrases plus recent removals in the selected scope. Never put
// phrases, instructions, the original draft or example questions in URLs.
export interface WorkflowList {
  items: { phrase: string; source: 'agency' | 'client' | null }[];
}
// POST /chat-workflows/history with WorkflowSelection returns WorkflowHistory.
// Always use a canonical phrase. A changed phrase selects a different workflow.
export interface WorkflowSelection {
  expectedUserId: string;
  clientId: string | null;
  phrase: string;
}
export interface WorkflowTarget extends WorkflowSelection {
  agencyVersion: number;
  clientVersion: number; // zero when managing the agency
}
export interface WorkflowRevision extends WorkflowHead {
  createdAt: string;
  restoredVersion: number | null;
}
export interface WorkflowHistory {
  target: WorkflowTarget;
  effective: EffectiveWorkflow | null;
  revisions: WorkflowRevision[]; // selected scope only, newest first
}
// POST /chat-workflows/preview returns WorkflowPreview. Test examples locally
// with workflowMatches. No client data or model answer is needed to preview.
export interface WorkflowDraft {
  target: WorkflowTarget;
  change: { kind: 'publish'; instructions: string } | { kind: 'restore'; version: number } | { kind: 'remove' };
}
export interface WorkflowPreview {
  draft: WorkflowDraft;
  before: EffectiveWorkflow | null;
  after: EffectiveWorkflow | null;
  confirmation: string;
}
// POST /chat-workflows/publish with WorkflowApproval returns WorkflowHistory.
export interface WorkflowApproval {
  draft: WorkflowDraft;
  confirmation: string;
  confirm: true;
}
