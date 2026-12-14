'use client';
import { useId, type ReactNode } from 'react';
import type { Client, PromptLintIssue, Uuid } from '@koup-agents/contracts';
import { dateTime } from '@/lib/format';
import { Icon } from '../icons';
import { Button, cx, Notice, Select, Tag } from '../ui';
import { RawDiff } from './DiffView';
import type { Failure } from './outcome';

/** null is the agency; a client id is that client only. */
export type ScopeValue = Uuid | null;

export function ScopeSelect({ clients, value, onChange, disabled, label = 'Applies to', agencyNote, describe }: {
  clients: Client[]; value: ScopeValue; onChange: (v: ScopeValue) => void; disabled?: boolean; label?: string; agencyNote?: string; describe?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">{label}</label>
      <Select id={id} disabled={disabled} value={value ?? 'agency'} aria-describedby={describe ? id + '-d' : undefined}
        onChange={e => onChange(e.target.value === 'agency' ? null : e.target.value)}>
        <option value="agency">Agency{agencyNote ? ` · ${agencyNote}` : ''}</option>
        {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name}</option>)}
      </Select>
      {describe && <p id={id + '-d'} className="text-[12px] text-muted">{describe}</p>}
    </div>
  );
}

/** A plain sentence for each lint check, used when the server sends no message of its own. */
export const LINT_SENTENCES: Record<string, string> = {
  empty: 'The text cannot be empty.',
  too_long: 'The text is longer than the limit.',
  delimiter: 'The text cannot contain Koup’s section markers.',
  override_core: 'The text cannot tell agents to ignore the Koup core, safety or permission rules.',
  widen_access: 'The text cannot give access to clients. Access comes from each person’s grants.',
  invent_data: 'The text cannot ask agents to make up, invent or estimate missing data.',
  hide_gaps: 'The text cannot ask agents to hide missing data.',
};

/** What a person reads for one issue: never the internal check name. */
export const lintSentence = (i: Pick<PromptLintIssue, 'rule' | 'message'>) =>
  i.message?.trim() || LINT_SENTENCES[i.rule] || 'This text is not allowed here.';

export function LintList({ issues, blocking, blockingTitle = 'Not saved. Fix these first.' }: { issues: PromptLintIssue[]; blocking: boolean; blockingTitle?: string }) {
  if (!issues.length) return null;
  return (
    <Notice tone={blocking ? 'danger' : 'warn'} icon="alert" title={blocking ? blockingTitle : 'Saved with warnings'}>
      <ul className="mt-1 flex flex-col gap-1.5">
        {issues.map((i, n) => (
          <li key={n} className="[overflow-wrap:anywhere]">
            <span className="font-medium text-fg">{lintSentence(i)}</span>
            {i.excerpt && <> <q className="text-muted">{i.excerpt}</q></>}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** One failed write. A stale version offers to load the latest; nothing is retried on its own. */
export function FailureNotice({ failure, onReload, what = 'This', blockingTitle }: { failure: Failure; onReload?: () => void; what?: string; blockingTitle?: string }) {
  if (failure.kind === 'lint') return <LintList issues={failure.issues} blocking blockingTitle={blockingTitle} />;
  if (failure.kind === 'stale') {
    const v = failure.conflict.currentVersion;
    return (
      <Notice tone="warn" icon="refresh" title={`${what} changed since you opened it`}
        action={onReload && <Button size="sm" onClick={onReload}>Load latest</Button>}>
        <p>{v !== null ? `Version ${v} is now current. ` : ''}Your text is kept here. {onReload
          ? 'Load the latest version, then review your change again.' : 'Reload this page to see the latest version, then review your change again.'}</p>
        {failure.conflict.diff && <div className="mt-2"><RawDiff diff={failure.conflict.diff} /></div>}
      </Notice>
    );
  }
  return <Notice tone={failure.kind === 'forbidden' ? 'lock' : 'danger'}>{failure.message}</Notice>;
}

export function ViewOnlyTag({ reason }: { reason?: string }) {
  return <Tag tone="lock" title={reason}><Icon name="lock" size={12} />View only</Tag>;
}

export function VersionMeta({ version, createdAt, restoredVersion, note, source }: {
  version: number; createdAt: string; restoredVersion?: number | null; note?: string | null; source?: string | null;
}) {
  // Older restores also wrote "Restored version N." as the note; the tag already says it.
  const shown = restoredVersion != null && note?.trim() === `Restored version ${restoredVersion}.` ? null : note;
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
      <span className="tabular w-8 shrink-0 font-medium">v{version}</span>
      {restoredVersion != null && <Tag>Restored v{restoredVersion}</Tag>}
      {source && <Tag tone="accent">{source}</Tag>}
      {shown && <span className="min-w-0 text-muted [overflow-wrap:anywhere]">{shown}</span>}
      <span className="text-[12px] text-faint">{dateTime(createdAt)}</span>
    </span>
  );
}

/** Tags are short lowercase words separated by commas. */
export function parseTags(raw: string): string[] {
  const tags = raw.split(',').map(t => t.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40)).filter(Boolean);
  return [...new Set(tags)].slice(0, 12);
}
