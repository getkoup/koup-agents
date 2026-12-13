import { test } from 'node:test';
import { strictEqual } from 'node:assert/strict';
import type { SessionInfo, SupportPreview } from '@koup-agents/contracts';
import { previewStatus } from './support';

const original: SessionInfo = {
  viewingAs: { id: 'member', displayName: 'Member', previewId: 'preview' },
  user: { id: 'member', displayName: 'Member', handle: 'member', active: true, role: 'media_buyer',
    canAdmin: false, canKillSwitch: false, approvalPower: 'none' },
  agentLevels: { front: 1, liaison: 0, analyst: 1, sales: 1, creative: 0, meta: 1, success: 0 }, clientIds: [],
};
const access: SupportPreview = {
  previewId: 'preview', user: original.user, canReadGroups: false, clients: [], specialists: [],
  activity: { running: 0, waiting: 0 }, read: { id: 'open', expiresAt: '2026-12-12T01:10:00Z' },
};

test('a late revalidation from an earlier visit cannot reveal the previous read', () => {
  const old = { generation: 1, access, choices: null };
  const current = { generation: 2, access: { ...access, read: null }, choices: null };
  strictEqual(previewStatus(original, 1, old), 'current');
  strictEqual(previewStatus(original, 2, old), 'pending');
  strictEqual(previewStatus(original, 2, current), 'current');
  strictEqual(previewStatus(original, 2, old), 'pending');
});

test('reset on a replaced preview, changed group access, foreign chooser or different person', () => {
  const current = { generation: 1, access, choices: { previewId: 'preview', chats: [] } };
  strictEqual(previewStatus(original, 1, current), 'current');
  for (const changed of [
    { ...current, access: { ...access, previewId: 'new' } },
    { ...current, access: { ...access, canReadGroups: true } },
    { ...current, access: { ...access, user: { ...access.user, id: 'another' } } },
    { ...current, choices: { previewId: 'old', chats: [] } },
  ]) strictEqual(previewStatus(original, 1, changed), 'changed');
});
