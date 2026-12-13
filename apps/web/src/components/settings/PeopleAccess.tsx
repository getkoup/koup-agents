'use client';
import { useState } from 'react';
import type { AccessGroup, AccessLevel, AccessMatrixRow, ApprovalPower, UserRole } from '@koup-agents/contracts';
import { api, ApiRequestError, errorMessage, request } from '@/lib/api';
import { GROUP_LABEL, GROUPS, LEVEL_LABEL, ROLE_LABEL, ROLES } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Avatar, Button, Checkbox, cx, Disclosure, ErrorState, Field, InlineError, Input, LoadingBlock, Modal, Notice, plainName, Select, Switch, Tag, useToast } from '../ui';
import { Icon } from '../icons';
import { SpecialistAccess } from './SpecialistAccess';
import { AccessSummary } from './AccessSummary';
import { POWER_LABEL } from './effectiveAccess';
import styles from './accessControls.module.css';

const MEMBER_ROLES = ROLES.filter((r) => r !== 'owner' && r !== 'system');
const LEVELS: AccessLevel[] = [0, 1, 2];
const GROUP_DEFAULTS = GROUPS.filter((g) => g !== 'front');

export function OwnAccess() {
  const { session, clients, agents, mock } = useApp();
  if (!mock) return <AccessSummary key={session.user.id} userId={session.user.id} />;
  const mine = new Set(session.clientIds);
  const specialists = agents.filter((a) => a.accessGroup && a.id !== 'mother');
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-line bg-surface px-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3">
          <Disclosure label="Clients" meta={String(mine.size)}>
            <ul className="scroll-y max-h-44 space-y-1.5 text-[13px] text-muted">
              {clients.filter((c) => mine.has(c.id)).map((c) => <li key={c.id}>{c.name}</li>)}
              {!mine.size && <li>No assigned clients</li>}
            </ul>
          </Disclosure>
        </div>
        <div className="flex items-center justify-between gap-2 py-3 text-[13px]">
          <span className="text-muted">Approval rights</span><span>{POWER_LABEL[session.user.approvalPower]}</span>
        </div>
      </div>
      <div>
        <h3 className="mb-2 text-[13px] font-medium">Specialists</h3>
        <ul className="divide-y divide-line border-y border-line">
          {specialists.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2.5 text-[13.5px]">
              <span>{a.name}</span>
              <Tag tone={a.enabled && a.myLevel > 0 ? 'ok' : 'lock'}>{a.enabled ? LEVEL_LABEL[a.myLevel] : 'Disabled'}</Tag>
            </li>
          ))}
          {!specialists.length && <li className="py-2 text-[13px] text-muted">No assigned specialists</li>}
        </ul>
      </div>
    </div>
  );
}

export function PeopleAccess({ admin }: { admin: boolean }) {
  return admin ? <PeopleDirectory /> : <OwnAccess />;
}

function PeopleDirectory() {
  const { session, mock, switchUser } = useApp();
  const owner = session.user.canKillSwitch && !session.viewingAs;
  const { data, error, loading, set, reload } = useAsync(api.access, session.user.id);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [switching, setSwitching] = useState('');
  const [dirty, setDirty] = useState(false);
  const discardDraft = () => !dirty || window.confirm('Discard the unsaved access changes?');
  const toast = useToast();
  if (loading && !data) return <LoadingBlock rows={6} />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void reload()} />;
  const matchesPerson = (user: AccessMatrixRow['user'], value: string) => `${user.displayName} ${user.handle} ${ROLE_LABEL[user.role]}`.toLowerCase().includes(value.trim().toLowerCase());
  const rows = data.rows.filter(({ user }) => user.role !== 'system' && (owner || (!user.canKillSwitch && user.role !== 'owner')));
  const visible = rows.filter(({ user }) => matchesPerson(user, search));
  const viewAs = async (userId: string) => {
    if (!owner || switching || !discardDraft()) return;
    setSwitching(userId);
    try {
      await switchUser(userId);
    } catch (e) {
      toast('danger', errorMessage(e));
      setSwitching('');
    }
  };

  return (
    <div className={`space-y-5 ${styles.touchTargets}`}>
      <div className="flex flex-wrap gap-2">
        <Input type="search" className="min-w-32 flex-1" aria-label="Search people" placeholder="Search by name or role" value={search} onChange={(e) => {
          const next = e.target.value;
          if (dirty && open && !rows.some(({ user }) => user.id === open && matchesPerson(user, next))) {
            if (!discardDraft()) return;
            setOpen(null);
            setDirty(false);
          }
          setSearch(next);
        }} />
        {owner && <Button variant="primary" className="self-center" onClick={() => { if (discardDraft()) { setOpen(null); setDirty(false); setAdding(true); } }}><Icon name="plus" size={14} />Add person</Button>}
      </div>
      <ul className="divide-y divide-line border-y border-line">
        {visible.map((row) => {
          const { user } = row;
          const name = plainName(user.displayName);
          const selected = open === user.id;
          const own = user.id === session.user.id;
          const panel = `person-${user.id}`;
          return (
            <li key={user.id}>
              <div className="flex items-center gap-2 py-1.5">
                <button type="button" aria-expanded={selected} aria-controls={panel} onClick={() => { if (discardDraft()) { setDirty(false); setOpen(selected ? null : user.id); } }}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-2 text-left hover:bg-hover">
                  <Avatar name={name} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5 text-[14px] font-medium">
                      <span className="truncate">{name}</span>
                      {own && <span className="text-[12px] font-normal text-muted">You</span>}
                      {user.canAdmin && !user.canKillSwitch && <Tag>Admin</Tag>}
                      {!user.active && <Tag>Inactive</Tag>}
                    </span>
                    <span className="block truncate text-[12.5px] text-muted">{ROLE_LABEL[user.role]} · {row.clientOrdinals.length} {row.clientOrdinals.length === 1 ? 'client' : 'clients'}</span>
                  </span>
                  <Icon name="chevronDown" className={cx('shrink-0 text-muted transition-transform', selected && 'rotate-180')} size={16} />
                </button>
                {owner && !own && !user.canKillSwitch && user.active && (
                  <Button variant="secondary" size="sm" aria-label={`View as ${name}`} disabled={!!switching} busy={switching === user.id} onClick={() => void viewAs(user.id)}>View as</Button>
                )}
              </div>
              {selected && (
                <div id={panel} className="fade-in mb-4 rounded-xl border border-line bg-sunken/40 p-3 @md:p-4">
                  {own ? <OwnAccess /> : <PersonEditor key={JSON.stringify([row, mock])} row={row} owner={owner} adminCanAssign={!!data.adminCanAssign} onDirty={setDirty} saved={() => void reload()} />}
                </div>
              )}
            </li>
          );
        })}
        {!visible.length && <li className="py-6 text-center text-[13px] text-muted">No matching teammates.</li>}
      </ul>
      {owner ? <AdminPolicy enabled={!!data.adminCanAssign} onChanged={adminCanAssign => set(prev => prev && { ...prev, adminCanAssign })} /> : !session.viewingAs && (
        <Notice icon="lock">You can edit other teammates’ client permissions{data.adminCanAssign ? ' and specialist group assignments' : ''}. The Owner controls roles, tools and approvals.</Notice>
      )}
      {adding && owner && (
        <AddPerson open onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); setSearch(''); setOpen(id); void reload(); }} />
      )}
    </div>
  );
}

function AdminPolicy({ enabled, onChanged }: { enabled: boolean; onChanged: (next: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await request('PUT', '/admin-assign', { body: { enabled: next } });
      onChanged(next);
      toast('ok', next ? 'Admins can assign agent groups' : 'Agent assignments restricted to the Owner');
    } catch (e) {
      toast('danger', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4">
      <div>
        <h3 className="text-[13.5px] font-medium">Let Admins assign agent groups</h3>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">Admins can already manage other teammates’ clients. This switch only adds group assignments. The Owner keeps control of individual skills and connections.</p>
      </div>
      <Switch checked={enabled} disabled={busy} onChange={(v) => void save(v)} label="Let Admins assign agent groups" />
    </div>
  );
}

const groups = ['Access', 'Clients', 'Agents', 'Role'] as const;
type Panel = (typeof groups)[number];
interface Draft { levels: Record<AccessGroup, AccessLevel>; clients: number[]; role: UserRole; power: ApprovalPower; admin: boolean; active:boolean }
const draftOf = (r: AccessMatrixRow): Draft => ({ levels: { ...r.agentLevels }, clients: [...r.clientOrdinals], role: r.user.role, power: r.user.approvalPower, admin: r.user.canAdmin, active:r.user.active });

function PersonEditor({ row, owner, adminCanAssign, onDirty, saved }: { row: AccessMatrixRow; owner: boolean; adminCanAssign: boolean; onDirty: (value: boolean) => void; saved: () => void }) {
  const { session, mock, clients } = useApp();
  const editable = !session.viewingAs && !row.user.canKillSwitch && row.user.role !== 'owner' && row.user.id !== session.user.id;
  const canAssign = editable && (owner || adminCanAssign);
  const person = plainName(row.user.displayName);
  const [tab, setTab] = useState<Panel>(mock ? 'Clients' : 'Access');
  const [draft, updateDraft] = useState(() => draftOf(row));
  const setDraft = (value: Draft) => {
    onDirty(JSON.stringify(value) !== JSON.stringify(base));
    updateDraft(value);
  };
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [stale, setStale] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  const base = draftOf(row);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const removed = row.clientOrdinals.filter((id) => !draft.clients.includes(id));
  const reducedGroups = GROUP_DEFAULTS.filter(group => draft.levels[group] < base.levels[group]);
  const lostGroups = reducedGroups.filter(group => draft.levels[group] === 0);
  const deactivating = base.active && !draft.active;
  const adminRemoved = base.admin && !draft.admin;
  const approvalReduced = base.power !== draft.power && (base.power === 'all' || draft.power === 'none');
  const workAffected = deactivating || removed.length > 0 || reducedGroups.length > 0;
  const save = async () => {
    if (!editable || saving || !dirty || stale) return;
    setSaving(true);
    setFailure('');
    try {
      await api.putAccess(row.user.id, {
        expectedVersion: row.version,
        clientOrdinals: draft.clients,
        ...(canAssign && GROUP_DEFAULTS.some((group) => draft.levels[group] !== base.levels[group]) ? { agentLevels: draft.levels } : {}),
        ...(owner && base.role !== draft.role ? { role: draft.role } : {}),
        ...(owner && base.power !== draft.power ? { approvalPower: draft.power } : {}),
        ...(owner && base.active !== draft.active ? { active:draft.active } : {}),
        ...(owner && base.admin !== draft.admin ? { canAdmin: draft.admin } : {}),
      });
      toast('ok', `Saved access for ${person}`);
      onDirty(false);
      saved();
    } catch (e) {
      setStale(e instanceof ApiRequestError && e.status === 409);
      setFailure(errorMessage(e));
    } finally {
      setSaving(false);
      setConfirm(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 border-b border-line">
        {groups.filter(g => !mock || g !== 'Access').map((g) => (
          <button key={g} type="button" aria-pressed={g === tab} onClick={() => setTab(g)}
            className={cx('-mb-px border-b-2 px-2 py-2 text-[13px] font-medium', g === tab ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-fg')}>{g}</button>
        ))}
      </div>
      {tab === 'Access' && <>
        {dirty && <Notice>These are the saved permissions. Review the effect of your edits before saving.</Notice>}
        <AccessSummary key={String(adminCanAssign)} userId={row.user.id} />
      </>}
      {tab === 'Clients' && <ClientGrants selected={draft.clients} editable={editable && !saving} onChange={(clients) => setDraft({ ...draft, clients })} />}
      {tab === 'Agents' && (
        <div className="space-y-4">
          <div>
            <h3 className="text-[13.5px] font-medium">Group defaults</h3>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">An individual override takes priority over its group. Assigning work and approving a change are separate permissions.</p>
          </div>
          <ul className="divide-y divide-line">
            {GROUP_DEFAULTS.map((group) => (
              <li key={group} className="flex flex-wrap items-center justify-between gap-1 py-2 text-[13px]">
                <span>{GROUP_LABEL[group]}</span>
                {canAssign ? <Select aria-label={`${GROUP_LABEL[group]} access for ${person}`} className="!h-8 !w-36" disabled={saving} value={draft.levels[group]}
                  onChange={(e) => setDraft({ ...draft, levels: { ...draft.levels, [group]: Number(e.target.value) as AccessLevel } })}>
                  {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
                </Select> : <Tag>{LEVEL_LABEL[draft.levels[group]]}</Tag>}
              </li>
            ))}
          </ul>
          <h3 className="text-[13.5px] font-medium">Individual specialists</h3>
          {dirty ? <Notice icon="info">Save or discard your changes before reviewing individual permissions.</Notice> :
            <SpecialistAccess person={person} userId={row.user.id} edit={owner && editable} />}
        </div>
      )}
      {tab === 'Role' && (
        <div className="grid gap-4 @md:grid-cols-2">
          <Field label="Job title" hint="Client, specialist and approval permissions are set separately.">
            {(id) => <Select id={id} disabled={!owner || !editable || saving} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as UserRole })}>
              {MEMBER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>}
          </Field>
          <Field label="Approval rights" hint="Both levels require access to the client.">
            {(id) => <Select id={id} disabled={!owner || !editable || saving} value={draft.power} onChange={(e) => setDraft({ ...draft, power: e.target.value as ApprovalPower })}>
              {(Object.keys(POWER_LABEL) as ApprovalPower[]).map((p) => <option key={p} value={p}>{POWER_LABEL[p]}</option>)}
            </Select>}
          </Field>
          <div className="flex items-center justify-between gap-4 @md:col-span-2">
            <div><p className="text-[13.5px] font-medium">Administrator</p><p className="text-[12.5px] text-muted">Can manage client access and inspect connections.</p></div>
            <Switch checked={draft.admin} disabled={!owner || !editable || saving} onChange={(v) => setDraft({ ...draft, admin: v })} label={`Admin rights for ${person}`} />
          </div>
          {owner && <div className="flex items-center justify-between gap-4 border-t border-line pt-4 @md:col-span-2">
            <div><p className="text-[13.5px] font-medium">Active account</p><p className="text-[12.5px] text-muted">Turning this off blocks account access and pauses scheduled briefs.</p></div>
            <Switch checked={draft.active} disabled={!editable || saving} onChange={(v) => setDraft({ ...draft, active: v })} label={`Active account for ${person}`} />
          </div>}
        </div>
      )}
      {failure && <InlineError>{failure}</InlineError>}
      {stale && <Button onClick={() => { setDraft(base); setFailure(''); setStale(false); saved(); }}>Discard draft and reload</Button>}
      {editable && dirty && !stale && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Button busy={saving} variant="primary" onClick={() => workAffected || adminRemoved || approvalReduced ? setConfirm(true) : void save()}>Save access</Button>
          <Button disabled={saving} variant="ghost" onClick={() => { setDraft(base); setFailure(''); }}>Discard</Button>
        </div>
      )}
      <Modal open={confirm} onClose={() => { if (!saving) setConfirm(false); }} title={deactivating ? 'Deactivate account?' : 'Reduce access?'}
        description={deactivating ? `${person} will lose access to this workspace while the account is inactive.` : `Review what will change for ${person}.`}
        footer={<><Button variant="ghost" disabled={saving} onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" busy={saving} onClick={() => void save()}>{deactivating ? 'Deactivate account' : 'Save changes'}</Button></>}>
        <ul className="list-disc space-y-2 pl-4 text-[13px] leading-relaxed">
          {removed.length > 0 && <li className="break-words">
            Reports, queries and approvals will be blocked for {removed.slice(0, 3).map(id => clients.find(c => c.ordinal === id)?.name ?? `#${id}`).join(', ')}
            {removed.length > 3 && ` and ${removed.length - 3} more`}. A chat that includes a removed client can be hidden in full.
          </li>}
          {reducedGroups.length > 0 && <li>
            New defaults for {reducedGroups.map(g => `${GROUP_LABEL[g]} (${LEVEL_LABEL[draft.levels[g]]})`).join(', ')}. Individual overrides still apply.
            {lostGroups.length > 0 && ' Losing a specialist can hide entire chats that used it.'}
          </li>}
          {adminRemoved && <li>Admin tools, including team access and Connections, will be unavailable. Personal client grants are separate.</li>}
          {approvalReduced && <li>{draft.power === 'none' ? 'This person will no longer be able to approve changes.' : 'This person will no longer be able to approve elevated changes.'}</li>}
          {workAffected && <li>Work that loses required access can be cancelled and pending proposals blocked.</li>}
          {(deactivating || removed.length > 0 || lostGroups.includes('analyst')) && <li>Losing account, client or Account Analyst report access stops direct booking counts and pauses affected briefs. Resume them manually after restoring access.</li>}
          {(lostGroups.includes('meta') || lostGroups.includes('sales')) && <li>Losing Meta Manager or Sales Manager reporting hides the corresponding brief sections.</li>}
        </ul>
      </Modal>
    </div>
  );
}

function ClientGrants({ selected, editable, onChange }: { selected: number[]; editable: boolean; onChange: (next: number[]) => void }) {
  const { clients } = useApp();
  const [term, setTerm] = useState('');
  const query = term.trim().toLowerCase();
  const matches = clients.filter((client) => `${client.ordinal} ${client.name}`.toLowerCase().includes(query));
  const update = (values: number[], allowed: boolean) => {
    const next = new Set(selected);
    for (const value of values) {
      if (allowed) next.add(value); else next.delete(value);
    }
    onChange([...next].sort((a, b) => a - b));
  };
  const shown = matches.map((client) => client.ordinal);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto text-[13.5px] font-medium">{selected.length} {selected.length === 1 ? 'client' : 'clients'} assigned</span>
        {editable && <>
          <Button variant="ghost" size="sm" disabled={shown.every((v) => selected.includes(v))} onClick={() => update(shown, true)}>{query ? 'Add matches' : 'Select all'}</Button>
          <Button variant="ghost" size="sm" disabled={shown.every((v) => !selected.includes(v))} onClick={() => update(shown, false)}>{query ? 'Remove matches' : 'Clear'}</Button>
        </>}
      </div>
      <Input type="search" aria-label="Search clients" placeholder="Search clients by name or number" value={term} onChange={(e) => setTerm(e.target.value)} />
      <ul className="scroll-y grid max-h-64 gap-3 rounded-xl border border-line bg-surface p-3 @lg:grid-cols-2">
        {matches.map((client) => (
          <li key={client.id}>
            <Checkbox disabled={!editable} checked={selected.includes(client.ordinal)} onChange={(v) => update([client.ordinal], v)}
              label={<span className="break-words"><span className="tabular text-muted">#{client.ordinal}</span> {client.name}</span>} />
          </li>
        ))}
        {!matches.length && <li className="text-[13px] text-muted">No matching clients</li>}
      </ul>
    </div>
  );
}

function AddPerson({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (id: string) => void }) {
  const toast = useToast();
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('media_buyer');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    if (!/^[a-z0-9_]{2,32}$/.test(handle)) { setErr('Use 2–32 lowercase letters, numbers or underscores.'); return; }
    if (!name.trim()) { setErr('Enter a display name.'); return; }
    setBusy(true); setErr(null);
    try { const user = await api.createUser({ handle, displayName: name.trim(), role }); toast('ok', `Added ${name.trim()} with a personal agent`); setHandle(''); setName(''); onAdded(user.id); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={() => { if (!busy) onClose(); }} title="Add person" description="New people start with a personal agent. Choose their clients and specialists after creating the account."
      footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void submit()}>Add person</Button></>}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {err && <InlineError>{err}</InlineError>}
        <Field label="Display name">{(id) => <Input id={id} data-autofocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Priya" />}</Field>
        <Field label="Handle" hint="Use a unique lowercase handle.">{(id) => <Input id={id} maxLength={32} value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} placeholder="priya" />}</Field>
        <Field label="Job title" hint="Set client, specialist and approval permissions separately.">{(id) => <Select id={id} value={role} onChange={(e) => setRole(e.target.value as UserRole)}>{MEMBER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</Select>}</Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
