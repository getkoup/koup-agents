'use client';
import Link from 'next/link';
import { Icon } from '../icons';

export const promptEditorHref = (agentId?: string) => agentId ? `/settings/prompts?target=${encodeURIComponent(agentId)}` : '/settings/prompts';

/** Agent instructions are edited in Settings › Prompts, with versions, differences and restore. Here they are read-only. */
export function SharedInstructions({ value, agentId, canEdit }: { value: string; agentId?: string; canEdit: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      {value.trim()
        ? <div className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-sunken/60 px-3.5 py-3 text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{value}</div>
        : <p className="rounded-xl border border-dashed border-line px-3.5 py-5 text-center text-[13px] text-faint">No instructions of its own. It follows the shared prompt.</p>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
        <Icon name="lock" size={13} className="shrink-0" />
        <span>{canEdit ? 'Edit this agent’s prompt and the shared prompt in Prompts.' : 'Only the Owner can change instructions.'}</span>
        {canEdit && <Link href={promptEditorHref(agentId)} className="inline-flex items-center gap-1 text-fg underline decoration-line-strong underline-offset-4">Open prompt editor<Icon name="arrowRight" size={12} /></Link>}
      </p>
    </div>
  );
}
