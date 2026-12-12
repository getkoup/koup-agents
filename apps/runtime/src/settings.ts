import type { DailyRunSettings, HardLimits, KillSwitch, Settings } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { iso } from './util.ts';

export const DEFAULT_LIMITS: HardLimits = {
  humanAbovePctPerDay: 20,
  autoApplyMaxAbsDelta: { default: 50, INR: 4000, USD: 50 },
  blockAbovePctPerDay: 300,
  accountManagerMaxPct: 100,
  maxChangesPerClientPerDay: 5,
  allowedActions: ['pause_ad', 'resume_ad', 'pause_ad_set', 'resume_ad_set', 'set_daily_budget', 'move_budget', 'update_location_targeting'],
  autoApplyActions: ['pause_ad', 'pause_ad_set', 'set_daily_budget', 'move_budget'],
  reviewerRequired: true,
  approvalTtlHours: 24,
  watchdogIntervalMinutes: 15,
  watchdogWindowHours: 48,
  watchdogOverspendRatio: 1.25,
  followUpDays: [3, 7],
};

async function getRaw(q: Q, key: string): Promise<unknown> {
  const [r] = await q`select value from app.setting where key = ${key}`;
  return r ? r.value : null;
}

export async function getHardLimits(q: Q): Promise<HardLimits> {
  const v = (await getRaw(q, 'hard_limits')) as Partial<HardLimits> | null;
  return { ...DEFAULT_LIMITS, ...(v ?? {}), autoApplyMaxAbsDelta: { ...DEFAULT_LIMITS.autoApplyMaxAbsDelta, ...(v?.autoApplyMaxAbsDelta ?? {}) } };
}

export async function getDailyRun(q: Q, fallback: { clientLimit: number; timezone: string }): Promise<DailyRunSettings> {
  const v = (await getRaw(q, 'daily_run')) as Partial<DailyRunSettings> | null;
  return { clientLimit: v?.clientLimit ?? fallback.clientLimit, clientIds: v?.clientIds ?? null, time: '07:00', timezone: v?.timezone ?? fallback.timezone };
}

export async function getKillSwitch(q: Q): Promise<KillSwitch> {
  const v = (await getRaw(q, 'kill_switch')) as Partial<KillSwitch> | null;
  return { enabled: v?.enabled === true, reason: v?.reason ?? null, changedByUserId: v?.changedByUserId ?? null, changedAt: v?.changedAt ?? null };
}

export async function isKillSwitchOn(q: Q): Promise<boolean> {
  return (await getKillSwitch(q)).enabled;
}

export async function getDataAsOf(q: Q): Promise<string | null> {
  const v = await getRaw(q, 'data_as_of');
  if (v == null) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const d = o.date ?? o.value ?? o.dataAsOf ?? o.data_as_of;
    if (typeof d === 'string') return d.slice(0, 10);
  }
  return null;
}

export async function getSettings(q: Q, fallback: { clientLimit: number; timezone: string }): Promise<Settings> {
  return {
    hardLimits: await getHardLimits(q),
    dailyRun: await getDailyRun(q, fallback),
    killSwitch: await getKillSwitch(q),
    dataAsOf: (await getDataAsOf(q)) ?? '',
  };
}

export async function putSetting(q: Q, key: 'hard_limits' | 'daily_run' | 'kill_switch', value: unknown, userId: string | null): Promise<void> {
  await q`insert into app.setting (key, value, updated_by_user_id, updated_at) values (${key}, ${q.json(value as never)}, ${userId}, now())
          on conflict (key) do update set value = excluded.value, updated_by_user_id = excluded.updated_by_user_id, updated_at = now()`;
}

export { iso };
