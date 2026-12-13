import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { accountStatus, displayAccounts, mappingStatus, sourceBadge, statusBadges, syncEvidence } from './connectionStatus';

const source = { id: 'meta', enabled: true, accountCount: 2, name: 'Meta', description: '' };
const account = { id: 'first', clientId: 'a', clientName: 'Client', platform: 'meta', enabled: true, name: 'Ads' };
const accounts = [account, { ...account, id: 'second', enabled: false }];

test('mapping gaps and local switches remain separate from unreadable inventory', () => {
  strictEqual(mappingStatus(source, accounts, 'a').status, 'partial');
  strictEqual(mappingStatus(source, accounts, 'b').status, 'unmapped');
  strictEqual(mappingStatus(source, accounts.slice(1), 'a').status, 'off');
  strictEqual(mappingStatus(source, accounts.slice(0, 1), 'a').status, 'enabled');
  strictEqual(mappingStatus({ ...source, accountCount: null }, []).status, 'unavailable');
  strictEqual(mappingStatus(source, []).status, 'unknown');
  strictEqual(mappingStatus({ ...source, enabled: false }, accounts).status, 'disabled');
});

test('Square has independent reachability and does not infer location coverage from ad accounts', () => {
  const square = { ...source, id: 'square', accountCount: null };
  strictEqual(mappingStatus(square, accounts).status, 'unknown');
  strictEqual(mappingStatus({ ...square, accessible: false }, accounts).status, 'unavailable');
  strictEqual(mappingStatus({ ...square, enabled: false, accessible: false }, accounts).status, 'disabled');
  strictEqual(mappingStatus({ ...square, accessible: true }, []).status, 'readable');
});

test('legacy mappings, invalid clocks, disabled sources and GHL do not establish a sync time', () => {
  const at = '2025-01-03T00:00:00.000Z';
  const ad = { ...account, lastSyncedAt: at };
  strictEqual(syncEvidence(account, source), null);
  strictEqual(syncEvidence({ ...ad, lastSyncedAt: 'bad date' }, source), null);
  strictEqual(syncEvidence({ ...ad, enabled: false }, source), null);
  strictEqual(syncEvidence(ad, { ...source, enabled: false }), null);
  strictEqual(syncEvidence({ ...ad, platform: 'ghl' }, { ...source, id: 'ghl' }), null);
  deepStrictEqual(syncEvidence(ad, source), { at, spend: false });
  deepStrictEqual(syncEvidence({ ...ad, metaSpend: true }, source), { at, spend: true });
});

test('healthy mappings, active checks, unknown status and read failures have distinct signals', () => {
  const records = [account, { ...account, id: 'second' }];
  const ready = sourceBadge(source, mappingStatus(source, records).status, false);
  const checking = sourceBadge(source, 'enabled', true);
  const unknown = sourceBadge(source, mappingStatus(source, []).status, false);
  const failure = sourceBadge(source, mappingStatus({ ...source, accountCount: null }, []).status, false);
  const states = [ready, checking, unknown, failure];
  deepStrictEqual(states.map(s => s.tone), ['ok', 'warn', 'neutral', 'danger']);
  strictEqual(new Set(states.map(s => s.label)).size, 4);
  strictEqual(statusBadges[accountStatus(account, source)].tone, 'ok');
  strictEqual(accountStatus(account, { ...source, enabled: false }), 'disabled');
  strictEqual(accountStatus(accounts[1], source), 'excluded');
  strictEqual(accountStatus(account), 'unknown');
  strictEqual(accountStatus(account, { ...source, accountCount: null }), 'unavailable');
  strictEqual(syncEvidence(account, source), null);
});

test('Square separates source access from unverified location and date coverage', () => {
  const square = { ...source, id: 'square', accountCount: null };
  const badge = (accessible?: boolean) => {
    const row = { ...square, accessible };
    return sourceBadge(row, mappingStatus(row, accounts).status, false);
  };
  deepStrictEqual(badge(false), statusBadges.required);
  deepStrictEqual(badge(), statusBadges.unverified);
  deepStrictEqual(badge(true), statusBadges.readable);
  strictEqual(badge(false).tone, 'danger');
});

test('GHL placeholders are numbered per client and stay distinguishable across reorder and filtering', () => {
  const first = { ...account, platform: 'ghl', name: 'Location · K9Fr342a' };
  const other = { ...first, id: 'second', enabled: false, name: 'Location · s9MxtE89' };
  const named = { ...first, id: 'named', name: 'Central clinic' };
  const blank = { ...first, id: 'third', clientId: 'b', name: '' };
  const rows = [other, named, blank, first, account];
  const result = displayAccounts(rows);
  deepStrictEqual(result.map(a => a.name), ['Unnamed location 2', 'Central clinic', 'Unnamed location 1', 'Unnamed location 1', 'Ads']);
  deepStrictEqual(result.map(a => [a.id, a.clientId, a.enabled]), rows.map(a => [a.id, a.clientId, a.enabled]));
  deepStrictEqual(displayAccounts([...rows].reverse()).reverse(), result);
  strictEqual(result.filter(a => a.name.includes('K9Fr342a')).length, 0);
  strictEqual(result.find(a => a.name === 'Unnamed location 2')?.id, other.id);
});
