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

export function LintList({ issues, blocking }: { issues: PromptLintIssue[]; blocking: boolean }) {
  if (!issues.length) return null;
  return (
    <Notice tone={blocking ? 'danger' : 'warn'} icon="alert" title={blocking ? 'Not saved. Fix these first.' : 'Saved with warnings'}>
      <ul className="mt-1 flex flex-col gap-1.5">
        {issues.map((i, n) => (
          <li key={n} className="[overflow-wrap:anywhere]">
            <span className="font-medium text-fg">{i.message}</span>
            {i.excerpt && <> <q className="text-muted">{i.excerpt}</q></>}
            <span className="ml-1.5 font-mono text-[11.5px] text-faint">{i.rule}</span>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** One failed write. A stale version offers to load the latest; nothing is retried on its own. */
export function FailureNotice({ failure, onReload, what = 'This' }: { failure: Failure; onReload?: () => void; what?: string }) {
  if (failure.kind === 'lint') return <LintList issues={failure.issues} blocking />;
  if (failure.kind === 'stale') {
    const v = failure.conflict.currentVersion;
    return (
      <Notice tone="warn" icon="refresh" title={`${what} changed since you opened it`}
        action={onReload && <Button size="sm" onClick={onReload}>Load latest</Button>}>
        <p>{v !== null ? `Version ${v} is now current. ` : ''}Your text is kept here. Load the latest version, then review your change again.</p>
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
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
      <span className="tabular w-8 shrink-0 font-medium">v{version}</span>
      {restoredVersion != null && <Tag>Restored v{restoredVersion}</Tag>}
      {source && <Tag tone="accent">{source}</Tag>}
      {note && <span className="min-w-0 text-muted [overflow-wrap:anywhere]">{note}</span>}
      <span className="text-[12px] text-faint">{dateTime(createdAt)}</span>
    </span>
  );
}

/** Tags are short lowercase words separated by commas. */
export function parseTags(raw: string): string[] {
  const tags = raw.split(',').map(t => t.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40)).filter(Boolean);
  return [...new Set(tags)].slice(0, 12);
}
