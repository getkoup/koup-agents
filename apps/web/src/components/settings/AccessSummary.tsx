'use client';
import { useState } from 'react';
import type { ClientCoverage, EffectiveAccess } from '@koup-agents/contracts';
import { request } from '@/lib/api';
import { LEVEL_LABEL } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Disclosure, ErrorState, Facts, LoadingBlock, Notice, Select, Tag } from '../ui';
import { clientAccess, reportSkills, POWER_LABEL } from './effectiveAccess';
import { squareCoverage, statusBadges } from './connectionStatus';

const bookingHelp = {
  client: 'Choose a permitted client.',
  analyst: 'Requires the Account Analyst’s report skill.',
  skill: 'The direct booking skill is unavailable. Ask the Account Analyst instead.',
  unknown: 'The client’s GHL coverage could not be verified.',
  ghl: 'Requires a GHL location and all mapped locations enabled.',
};

const skillLabels = {
  both: 'Reports and flexible queries available',
  reports: 'Reports available. This specialist’s allowed skills don’t include flexible queries.',
  queries: 'Flexible queries available. This specialist’s allowed skills don’t include standard reports.',
  neither: 'This specialist’s allowed skills don’t include reports or flexible queries.',
};

function MappingBadge({ state }: { state: ClientCoverage['ghl'] }) {
  const badge = statusBadges[state === 'complete' ? 'enabled' : state];
  return <Tag tone={badge.tone} className="!whitespace-normal">{badge.label}</Tag>;
}

const names = (agents: { name: string }[]) => agents.length > 3
  ? `${agents.length} specialists listed below` : agents.map(a => a.name).join(', ');

export function AccessSummary({ userId }: { userId: string }) {
  const { session, killSwitch } = useApp();
  const path = `/access/effective/${encodeURIComponent(userId)}`;
  const { data, error, loading, reload } = useAsync(() => request<EffectiveAccess>('GET', path), path);
  const [selected, setSelected] = useState<number>();
  if (loading) return <LoadingBlock rows={4} />;
  if (error || !data) return <ErrorState compact error={error} onRetry={() => void reload()} />;

  const { clients, specialists } = data;
  const { client, reports, queries, directBlocker, bookings, leadQuality, attribution, uploadSkill, contacts, adRecords } =
    clientAccess(data, selected ?? clients[0]?.ordinal);
  const coverage = client?.coverage;
  const personalAgent = session.user.id === userId ? session.persona?.name || 'Mira' : 'Personal agent';
  const inspect = session.user.canAdmin ? 'Check Connections' : 'Ask the Owner to check Connections';
  return (
    <div className="space-y-4 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{clients.length} permitted {clients.length === 1 ? 'client' : 'clients'}</h3>
        <Button variant="ghost" size="sm" onClick={() => void reload()}><Icon name="refresh" size={14} />Check again</Button>
      </div>
      {!data.active ? <Notice tone="lock">This account is inactive. Its saved assignments cannot be used.</Notice> : <>
        {data.manageClients && <Notice icon="info">
          Can manage other teammates’ clients{data.assignGroups ? ' and assign agent groups' : '. Assigning agent groups needs separate Owner permission'}.
          {' '}Managing a client gives no access to its records.
        </Notice>}
        {killSwitch?.enabled && <Notice tone="warn">Agent runs and approvals are paused by the kill switch. The permissions below still apply when work resumes.</Notice>}
        {clients.length === 0 ? <Notice tone="lock">Client reports, record queries and approvals require an assigned client. An Admin or the Owner can add one.</Notice> :
          <Select aria-label="Check access for client" value={client?.ordinal ?? ''} onChange={e => setSelected(Number(e.target.value))}>
            {!client && <option value="">Choose a permitted client</option>}
            {clients.map(c => <option key={c.ordinal} value={c.ordinal}>#{c.ordinal} · {c.name}</option>)}
          </Select>}
        {client && <>
          <Facts rows={[
            [<span className="break-words" key="bookings">{personalAgent} · bookings</span>, directBlocker ? bookingHelp[directBlocker] : 'Can count new bookings directly for this client.'],
            ['Standard reports', !reports.length ? 'No specialist has the report skill.' :
              <>{names(reports)}<div className="mt-1 text-[12.5px] text-muted">
                {bookings ? 'GHL booking and follow-up reports allowed.' : coverage ? 'GHL booking and follow-up reports blocked.' : 'GHL coverage unverified.'}
                {leadQuality ? ' Lead quality is also available.' : ' Lead quality needs complete GHL and Meta mappings.'}
                {coverage?.metaSpend && ' Meta spend can be checked for the requested dates.'}
              </div></>],
            ['Flexible queries', queries.length ? <>{names(queries)}
              <div className="mt-1 text-[12.5px] text-muted">Queries can read enabled records even when a missing mapping blocks a complete report.</div>
            </> : 'Off for all specialists. Standard reports have separate permissions.'],
            ['Report details', contacts.length || adRecords.length ? <>
              <div>GHL contacts and bookings · {names(contacts) || 'Blocked'}</div>
              <div>Meta ads and leads · {names(adRecords) || 'Blocked'}</div>
            </> : 'Blocked. The original specialist needs both report and query skills, and the source must have all mappings enabled.'],
            ['Approval rights', POWER_LABEL[data.approvalPower]],
          ]} />
          {reports.length || queries.length ? <div className="rounded-xl border border-line bg-surface px-3.5 py-3">
            <h4 className="mb-1 break-words font-medium">Synced sources for {client.name}</h4>
            {coverage ? <>
              <p className="my-1 flex flex-wrap items-center gap-2">GHL <MappingBadge state={coverage.ghl} /></p>
              <p className="my-1 flex flex-wrap items-center gap-2">Meta <MappingBadge state={coverage.meta} />
                {coverage.metaSpend === false && coverage.meta !== 'disabled' && <span className="text-warn">No enabled spend account</span>}
              </p>
              {coverage.metaSpend === null && <p className="text-danger">Spend coverage unavailable.</p>}
              {coverage.oldestSpendSync !== undefined && <p>{coverage.oldestSpendSync
                ? `Oldest recorded spend sync · ${coverage.oldestSpendSync.slice(0, 16).replace('T', ' ')} UTC`
                : 'At least one spend account has no recorded sync.'}</p>}
              {!!reports.length && <>
                <p>Ad booking attribution · {attribution ? 'Mappings complete' : 'Needs all ad and GHL mappings and a spend account'}</p>
                <p>Agent 1 uploads · {uploadSkill ? 'Requires an active client visible to Agent 1' : 'Requires Meta Manager or Creative Head reporting'}</p>
                <p className="mt-1 flex flex-wrap items-center gap-2">
                  Square <Tag tone={statusBadges.unverified.tone}>{statusBadges.unverified.label}</Tag>
                </p>
                <p className="mt-1 text-[12.5px] text-muted">{squareCoverage}</p>
              </>}
            </> : <p className="text-danger">Source coverage unavailable.</p>}
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              {(!coverage || coverage.ghl !== 'complete' || coverage.meta !== 'complete' || !coverage.metaSpend) && `${inspect} for missing accounts or locations. `}
              The copy’s age and GHL freshness are unknown. Check date coverage in each report.
            </p>
          </div> : <Notice tone="lock">Ask the Owner to review specialist assignments and skills. No report or query skill is available to check sources.</Notice>}
        </>}
        <div>
          <h3 className="mb-2 font-medium">Specialists and skills</h3>
          <ul className="divide-y divide-line border-y border-line">
            {specialists.map(a => (
              <li key={a.id} className="py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="min-w-0 break-words font-medium">{a.name}</span>
                  <Tag>{a.kind === 'human' ? 'Assign work' : LEVEL_LABEL[a.level]}</Tag>
                </div>
                {a.kind === 'ai' && <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-muted">
                  <span>{skillLabels[reportSkills(a)]}</span>
                  {a.skills.length > 0 && <Disclosure label="Allowed skills" meta={String(a.skills.length)}>
                    <p className="break-words leading-relaxed">{a.skills.map(s => s.label).join(' · ')}</p>
                  </Disclosure>}
                </div>}
              </li>
            ))}
            {!specialists.length && <li className="py-3 text-muted">No usable specialists. Ask the Owner to check assignments.</li>}
          </ul>
        </div>
        <Disclosure label="Limits and what happens if access changes">
          <ul className="list-disc space-y-1.5 pl-4 leading-relaxed text-muted">
            <li>Queries read one permitted dataset at a time, up to 500 rows per page. Messages are masked and require one client and a date range spanning at most 92 days.</li>
            <li>Contact and ad details require both skills on the original specialist and a supported report. Agent 1 tasks use separate permissions.</li>
            <li>Losing a client or specialist can hide a whole chat, cancel work and block pending changes. Removing a skill can block new reads while earlier written answers remain.</li>
            <li>Losing the client or Account Analyst report skill pauses affected briefs. Resume them manually after restoring access.</li>
          </ul>
        </Disclosure>
      </>}
    </div>
  );
}
