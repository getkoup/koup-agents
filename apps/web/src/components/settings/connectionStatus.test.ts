import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { mappingStatus, syncEvidence } from './connectionStatus';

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
