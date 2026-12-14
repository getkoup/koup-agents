'use client';
import { useEffect, useMemo, useState } from 'react';
import { KNOWLEDGE_KINDS, type Client, type KnowledgeEntry, type KnowledgeKind, type SaveKnowledgeRequest, type Uuid } from '@koup-agents/contracts';
import { api } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, cx, EmptyState, ErrorState, Field, Input, LoadingBlock, Notice, Select, Tag, Textarea, useToast } from '../ui';
import { DiffView } from './DiffView';
import { canEditScope, intelligenceAccess } from './intelligenceAccess';
import { FailureNotice, parseTags, ScopeSelect, VersionMeta, type ScopeValue } from './intelligenceParts';
import { attempt, type Failure } from './outcome';

export type KnowledgeApi = Pick<typeof api, 'knowledge' | 'knowledgeHistory' | 'saveKnowledge' | 'retireKnowledge' | 'restoreKnowledge'>;

export const KIND_LABEL: Record<KnowledgeKind, string> = { definition: 'Definition', fact: 'Fact', procedure: 'Procedure', glossary: 'Glossary' };
export const KNOWLEDGE_LIMITS = { title: 200, body: 8000, tags: 12 };

/** Split one response into the selected client's own entries, agency entries and retired ones. */
export function groupEntries(entries: KnowledgeEntry[], scope: ScopeValue) {
  const active = entries.filter(e => e.status === 'active');
  return {
    client: scope ? active.filter(e => e.clientId === scope) : [],
    agency: active.filter(e => e.clientId === null),
    retired: entries.filter(e => e.status === 'retired' && (e.clientId === null || e.clientId === scope)),
  };
}

/** The request for a new or changed entry. Updates carry the version they were based on. */
export function knowledgeRequest(form: KnowledgeForm, scope: ScopeValue, editing: KnowledgeEntry | null): SaveKnowledgeRequest {
  return {
    ...(editing ? { entry_id: editing.entryId, base_version: editing.version } : {}),
    client_id: editing ? editing.clientId : scope,
    title: form.title.trim(), body: form.body.trim(), kind: form.kind, tags: parseTags(form.tags),
  };
}

export interface KnowledgeForm { title: string; body: string; kind: KnowledgeKind; tags: string }
const emptyForm: KnowledgeForm = { title: '', body: '', kind: 'definition', tags: '' };
const formOf = (e: KnowledgeEntry): KnowledgeForm => ({ title: e.title, body: e.body, kind: e.kind, tags: e.tags.join(', ') });
export const formProblem = (f: KnowledgeForm): string | null =>
  f.title.trim().length < 2 ? 'Add a short title.' : !f.body.trim() ? 'Write what agents should know.'
    : f.title.length > KNOWLEDGE_LIMITS.title || f.body.length > KNOWLEDGE_LIMITS.body ? 'This is too long.' : null;

/** Owner and Admins. Admins manage entries only for their own clients; agency entries are read-only to them. */
export function KnowledgeEditor() {
  const { session, clients } = useApp();
  const access = intelligenceAccess(session);
  const permitted = useMemo(() => clients.filter(c => session.clientIds.includes(c.id)), [clients, session.clientIds]);
  if (!access.knowledge) return null;
  return <KnowledgePanel client={api} clients={permitted} canEdit={(clientId) => canEditScope(session, session.clientIds, clientId)} owner={access.owner} />;
}

export function KnowledgePanel({ client, clients, canEdit, owner }: { client: KnowledgeApi; clients: Client[]; canEdit: (clientId: Uuid | null) => boolean; owner: boolean }) {
  const [scope, setScope] = useState<ScopeValue>(null);
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(query.trim()), 300); return () => clearTimeout(t); }, [query]);
  const list = useAsync(() => client.knowledge({ ...(scope ? { client_id: scope } : {}), ...(q.length >= 2 ? { q } : {}) }), `${scope ?? 'agency'}:${q}`);
  const [adding, setAdding] = useState(false);
  const writable = canEdit(scope);
  const groups = list.data ? groupEntries(list.data.entries, scope) : null;
  const scopeName = scope ? clients.find(c => c.id === scope)?.name ?? 'This client' : 'Agency';
  const refresh = () => void list.reload();
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ScopeSelect clients={clients} value={scope} onChange={(v) => { setScope(v); setAdding(false); }} label="Show"
          agencyNote="shared by every client"
          describe={scope ? 'This client’s own entries, then the agency entries it also uses.' : owner ? 'Entries every agent can find for every client.' : 'Agency entries are managed by the Owner. Choose one of your clients to add its own.'} />
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="knowledge-search" className="text-[13px] font-medium">Search</label>
          <div className="relative">
            <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
            <Input id="knowledge-search" type="search" className="!pl-8" value={query} onChange={e => setQuery(e.target.value)} placeholder="DM lead, good CPL…" />
          </div>
          <p className="text-[12px] text-muted">Searches titles, tags and text, the same way agents do.</p>
        </div>
      </div>
      {writable && !adding && <div><Button variant="primary" onClick={() => setAdding(true)}><Icon name="plus" size={14} />New entry for {scopeName === 'Agency' ? 'the agency' : scopeName}</Button></div>}
      {adding && <EntryEditor client={client} scope={scope} entry={null} onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); refresh(); }} onReload={refresh} />}
      {list.loading && !list.data ? <LoadingBlock rows={5} /> : !groups ? <ErrorState error={list.error} onRetry={refresh} /> : (
        <>
          {scope && <EntryGroup title={`${scopeName} only`} entries={groups.client} client={client} scope={scope} canEdit={canEdit} onChanged={refresh}
            empty={q ? 'No matching entries for this client.' : 'No entries for this client yet. It uses the agency entries below.'} />}
          <EntryGroup title={scope ? 'From the agency' : 'Agency'} entries={groups.agency} client={client} scope={scope} canEdit={canEdit} onChanged={refresh}
            empty={q ? 'No matching agency entries.' : 'No agency entries yet.'} />
          {groups.retired.length > 0 && (
            <details className="border-t border-line pt-3">
              <summary className="cursor-pointer text-[13px] text-muted hover:text-fg">Retired · {groups.retired.length}</summary>
              <div className="mt-2"><EntryGroup entries={groups.retired} client={client} scope={scope} canEdit={canEdit} onChanged={refresh} empty="" /></div>
            </details>
          )}
          {!groups.client.length && !groups.agency.length && !groups.retired.length && !q && !writable && (
            <EmptyState icon="bookmark" title="Nothing here yet">Knowledge entries appear here once the Owner adds them.</EmptyState>
          )}
        </>
      )}
    </div>
  );
}

function EntryGroup({ title, entries, client, scope, canEdit, onChanged, empty }: {
  title?: string; entries: KnowledgeEntry[]; client: KnowledgeApi; scope: ScopeValue; canEdit: (c: Uuid | null) => boolean; onChanged: () => void; empty: string;
}) {
  return (
    <section aria-label={title ?? 'Retired entries'} className="flex flex-col gap-2">
      {title && <h3 className="text-[13.5px] font-medium">{title} <span className="font-normal text-faint">· {entries.length}</span></h3>}
      {!entries.length ? (empty && <p className="border-y border-line py-5 text-center text-[13px] text-faint">{empty}</p>) : (
        <ul className="divide-y divide-line border-y border-line">
          {entries.map(e => <li key={e.entryId}><EntryRow entry={e} client={client} scope={scope} editable={canEdit(e.clientId) && !e.locked} onChanged={onChanged} /></li>)}
        </ul>
      )}
    </section>
  );
}

export function EntryRow({ entry, client, scope, editable, onChanged }: { entry: KnowledgeEntry; client: KnowledgeApi; scope: ScopeValue; editable: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [mode, setMode] = useState<'closed' | 'open' | 'edit' | 'history'>('closed');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const retired = entry.status === 'retired';
  const retire = async () => {
    setBusy(true); setFailure(null);
    const r = await attempt(() => client.retireKnowledge(entry.entryId, { base_version: entry.version }));
    setBusy(false);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', `Retired “${entry.title}”`); onChanged();
  };
  return (
    <div className="py-2.5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <button type="button" aria-expanded={mode !== 'closed'} onClick={() => setMode(m => m === 'closed' ? 'open' : 'closed')}
          className="group flex min-w-0 flex-1 basis-[220px] items-start gap-2 text-left">
          <Icon name="chevron" size={13} className={cx('mt-1 shrink-0 text-faint transition-transform', mode !== 'closed' && 'rotate-90')} />
          <span className="min-w-0">
            <span className={cx('block text-[13.5px] font-medium [overflow-wrap:anywhere] group-hover:underline', retired && 'text-muted line-through')}>{entry.title}</span>
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              <Tag>{KIND_LABEL[entry.kind] ?? entry.kind}</Tag>
              {entry.clientId && entry.clientId === scope && <Tag tone="accent">Client</Tag>}
              {entry.locked && <Tag tone="lock" title="Derived from how the code counts. It changes only with the code."><Icon name="lock" size={11} />Locked</Tag>}
              {entry.tags.map(t => <span key={t} className="text-[12px] text-muted">#{t}</span>)}
              <span className="tabular text-[12px] text-faint">v{entry.version}</span>
            </span>
          </span>
        </button>
        <span className="flex flex-wrap items-center gap-1">
          {editable && !retired && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode('edit')}><Icon name="edit" size={13} />Edit</Button>}
          {editable && !retired && <Button size="sm" variant="ghost" busy={busy} onClick={() => void retire()}><Icon name="archive" size={13} />Retire</Button>}
          <Button size="sm" variant="ghost" aria-expanded={mode === 'history'} onClick={() => setMode(m => m === 'history' ? 'open' : 'history')}>History</Button>
        </span>
      </div>
      {failure && <div className="mt-2"><FailureNotice failure={failure} what="This entry" onReload={() => { setFailure(null); onChanged(); }} /></div>}
      {mode === 'open' && <p className="mt-2 whitespace-pre-wrap pl-5 text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{entry.body}</p>}
      {mode === 'edit' && <div className="mt-3"><EntryEditor client={client} scope={scope} entry={entry} onCancel={() => setMode('open')} onSaved={() => { setMode('open'); onChanged(); }} onReload={onChanged} /></div>}
      {mode === 'history' && <div className="mt-3 pl-5"><EntryHistory entry={entry} client={client} editable={editable} onRestored={onChanged} /></div>}
    </div>
  );
}

export function EntryEditor({ client, scope, entry, onCancel, onSaved, onReload }: {
  client: KnowledgeApi; scope: ScopeValue; entry: KnowledgeEntry | null; onCancel: () => void; onSaved: (e: KnowledgeEntry) => void;
  /** Loads the latest version as the base for this edit. The text in the form is kept. */
  onReload?: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<KnowledgeForm>(entry ? formOf(entry) : emptyForm);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const problem = formProblem(form);
  const set = (p: Partial<KnowledgeForm>) => { setForm(f => ({ ...f, ...p })); setFailure(null); };
  const save = async () => {
    if (problem) return;
    setBusy(true); setFailure(null);
    const r = await attempt(() => client.saveKnowledge(knowledgeRequest(form, scope, entry)));
    setBusy(false);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', entry ? `Saved version ${r.value.entry.version}` : 'Entry added');
    onSaved(r.value.entry);
  };
  return (
    <form className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3.5" onSubmit={e => { e.preventDefault(); void save(); }}
      aria-label={entry ? `Edit ${entry.title}` : 'New knowledge entry'}>
      <div className="grid gap-3 @lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Field label="Title">{(id) => <Input id={id} value={form.title} maxLength={KNOWLEDGE_LIMITS.title} onChange={e => set({ title: e.target.value })} placeholder="What counts as a DM lead" />}</Field>
        <Field label="Kind">{(id) => (
          <Select id={id} value={form.kind} onChange={e => set({ kind: e.target.value as KnowledgeKind })}>
            {KNOWLEDGE_KINDS.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </Select>
        )}</Field>
      </div>
      <Field label="What agents should know" hint={<span className="tabular">{form.body.length.toLocaleString()} of {KNOWLEDGE_LIMITS.body.toLocaleString()}</span>}>
        {(id) => <Textarea id={id} rows={6} value={form.body} maxLength={KNOWLEDGE_LIMITS.body} onChange={e => set({ body: e.target.value })} />}
      </Field>
      <Field label="Tags" hint="Separate with commas. Agents also search these. Add “pinned” to keep this title in front of agents on every message.">
        {(id) => <Input id={id} value={form.tags} onChange={e => set({ tags: e.target.value })} placeholder="leads, dm" spellCheck={false} />}
      </Field>
      {entry && form.body.trim() !== entry.body && <DiffView before={entry.body} after={form.body.trim()} beforeLabel={`v${entry.version}`} afterLabel="Your change" />}
      {failure && <FailureNotice failure={failure} what="This entry" onReload={onReload && (() => { setFailure(null); onReload(); })} />}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {problem && <span className="mr-auto text-[12.5px] text-muted">{problem}</span>}
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!!problem}>{entry ? 'Save version' : 'Add entry'}</Button>
      </div>
    </form>
  );
}

function EntryHistory({ entry, client, editable, onRestored }: { entry: KnowledgeEntry; client: KnowledgeApi; editable: boolean; onRestored: () => void }) {
  const toast = useToast();
  const history = useAsync(() => client.knowledgeHistory(entry.entryId), `${entry.entryId}:${entry.version}`);
  const [busy, setBusy] = useState<number | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const restore = async (version: number) => {
    setBusy(version); setFailure(null);
    const r = await attempt(() => client.restoreKnowledge(entry.entryId, { version }));
    setBusy(null);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', `Restored v${version} as version ${r.value.entry.version}`); onRestored();
  };
  if (history.loading && !history.data) return <LoadingBlock rows={2} />;
  if (!history.data) return <ErrorState compact error={history.error} onRetry={() => void history.reload()} />;
  return (
    <div className="flex flex-col gap-2">
      {failure && <FailureNotice failure={failure} what="This entry" onReload={() => { setFailure(null); onRestored(); }} />}
      <ol className="divide-y divide-line border-y border-line">
        {history.data.revisions.map(r => (
          <li key={r.version} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <VersionMeta version={r.version} createdAt={r.createdAt} restoredVersion={r.restoredVersion} note={r.status === 'retired' ? 'Retired' : r.title} source={r.origin && r.origin !== 'owner' ? r.origin : null} />
            {r.version === entry.version ? <Tag tone="ok">Current</Tag>
              : editable && r.status === 'active' && <Button size="sm" variant="ghost" busy={busy === r.version} disabled={busy !== null} onClick={() => void restore(r.version)}>Restore</Button>}
          </li>
        ))}
      </ol>
      {!editable && <Notice icon="lock">{entry.locked ? 'Locked entries follow the code and cannot be restored here.' : 'You can view this history but not change it.'}</Notice>}
    </div>
  );
}
