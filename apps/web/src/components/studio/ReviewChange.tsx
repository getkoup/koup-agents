'use client';
import { useCallback, useEffect, useState } from 'react';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { Button, Checkbox, cx, Field, InlineError, Input, LoadingBlock, Modal, Notice, Tag } from '../ui';
import type { ChangeResult, FieldChange } from './api';

/** Line-level comparison (longest common subsequence). Instructions are capped at 6,000 characters, so this stays small. */
export function lineDiff(before: string, after: string): { kind: 'same' | 'add' | 'del'; text: string }[] {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  if (a.length * b.length > 250_000) return [...a.map((text) => ({ kind: 'del' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))];
  const w = b.length + 1;
  const t = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out: { kind: 'same' | 'add' | 'del'; text: string }[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ kind: 'same', text: a[i] }); i++; j++; }
    else if (i < a.length && (j >= b.length || t[(i + 1) * w + j] >= t[i * w + j + 1])) out.push({ kind: 'del', text: a[i++] });
    else out.push({ kind: 'add', text: b[j++] });
  }
  return out;
}

export function ChangeList({ changes }: { changes: FieldChange[] }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {changes.map((c) => (
        <li key={c.field} className="py-3">
          <p className="mb-1.5 text-[12.5px] font-medium text-muted">{c.label}</p>
          {c.field === 'instructions' ? (
            <div className="scroll-y max-h-64 rounded-xl border border-line bg-surface py-1.5 text-[13px] leading-relaxed">
              {lineDiff(c.before, c.after).map((l, i) => (
                <div key={i} className={cx('flex gap-2 px-3 py-px', l.kind === 'add' ? 'bg-ok-soft' : l.kind === 'del' ? 'bg-danger-soft text-muted' : 'text-muted')}>
                  <span aria-hidden="true" className="w-3 shrink-0 select-none font-mono text-faint">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
                  <span className="min-w-0 whitespace-pre-wrap break-words">{l.kind !== 'same' && <span className="sr-only">{l.kind === 'add' ? 'Added: ' : 'Removed: '}</span>}{l.text || ' '}</span>
                </div>
              ))}
            </div>
          ) : c.added ? (
            <div className="flex flex-wrap gap-1.5">
              {c.added.map((x) => <Tag key={`a${x}`} tone="ok"><span aria-hidden="true">+</span><span className="sr-only">Added </span>{x}</Tag>)}
              {c.removed?.map((x) => <Tag key={`r${x}`} tone="danger"><span aria-hidden="true">−</span><span className="sr-only">Removed </span>{x}</Tag>)}
            </div>
          ) : <p className="break-words text-[13.5px]"><span className="text-muted line-through decoration-line-strong">{c.before || 'Empty'}</span><span aria-label="becomes" className="px-2 text-faint">→</span>{c.after || 'Empty'}</p>}
        </li>
      ))}
    </ul>
  );
}

/** Shows the server's own preview of a change, then saves it only when confirmed. Used for edits, proposals and restores. */
export function ReviewChange({ title, confirmLabel, run, onClose, onSaved, onStale, noteHint = 'Saved in this agent’s history.' }: {
  title: string; confirmLabel: string; noteHint?: string; run: (o: { confirm: boolean; note?: string; toolsApproved?: boolean }) => Promise<ChangeResult>;
  onClose: () => void; onSaved: (r: ChangeResult) => void; onStale: () => void;
}) {
  // Keep the exact version and patch previewed, even if the live page refreshes.
  const [submit] = useState(() => run);
  const [preview, setPreview] = useState<ChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [note, setNote] = useState('');
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const fail = useCallback((e: unknown) => { setStale(e instanceof ApiRequestError && e.status === 409); setError(errorMessage(e)); }, []);
  useEffect(() => {
    let gone = false;
    submit({ confirm: false }).then((r) => { if (!gone) setPreview(r); }, (e) => { if (!gone) fail(e); });
    return () => { gone = true; };
  }, [fail, submit]);
  const save = async () => {
    setBusy(true); setError(null);
    try { onSaved(await submit({ confirm: true, note: note.trim() || undefined, toolsApproved: approved })); } catch (e) { fail(e); setBusy(false); }
  };
  const blocked = !preview || stale || (preview.needsToolApproval && !approved);
  return (
    <Modal open wide onClose={onClose} title={title} description="Applies to new work for everyone who uses this agent."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        {stale ? <Button variant="primary" onClick={onStale}>Load latest version</Button> : <Button variant="primary" busy={busy} disabled={blocked} onClick={() => void save()}>{confirmLabel}</Button>}
      </>}>
      <div className="flex flex-col gap-4">
        {!preview && !error && <LoadingBlock rows={3} />}
        {preview && <ChangeList changes={preview.changes} />}
        {preview?.warnings.map((w) => <Notice key={w} tone="warn" icon="alert">{w}</Notice>)}
        {preview?.needsToolApproval && <Checkbox checked={approved} onChange={setApproved} label="I approve the new skills" description="Each person’s client and agent access still applies." />}
        {preview && !stale && <Field label="Reason (optional)" hint={noteHint}>{(id) => <Input id={id} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Why this change?" />}</Field>}
        {error && <InlineError>{error}</InlineError>}
      </div>
    </Modal>
  );
}
