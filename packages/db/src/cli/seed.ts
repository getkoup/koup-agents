// bun run db:seed: idempotent, runs as koup_agents_owner. Re-running never overwrites edits made in Settings
// (agent model/limits, access, settings); it only refreshes data_as_of, names, currency and static rows.
import { env } from '../env';
import { appDbName, superDb, waitFor } from '../connect';
import { AGENTS, AGENT_TOOLS, GROUPS, HANDOFF_RULES, USERS, defaultSettings, userId } from '../seed-data';

await waitFor(() => superDb(appDbName()), 'app database (run bun run db:up and db:migrate)');
const db = superDb(appDbName());
try {
  const summary = await db.begin(async (tx) => {
    await tx.unsafe('set local role koup_agents_owner');

    // 1. data_as_of
    const [{ asof }] = await tx<{ asof: string | null }[]>`select to_char(max(date), 'YYYY-MM-DD') as asof from src.agency_ad_performance_daily`;
    if (!asof) throw new Error('src.agency_ad_performance_daily is empty; is the source (or fixture) populated?');
    await tx`insert into app.setting (key, value) values ('data_as_of', to_jsonb(${asof}::text))
             on conflict (key) do update set value = excluded.value, updated_at = now()`;

    // 2. Roster: top 50 active, non-hidden clients by Meta spend in the 30 days up to data_as_of. Ties and gaps: by name.
    const [{ n: rosterCount }] = await tx<{ n: number }[]>`select count(*)::int as n from app.client_roster`;
    if (rosterCount === 0) {
      const top = await tx<{ id: string; name: string }[]>`
        select c.id, c.name
        from src.client c
        left join src.agency_client_settings s on s.client_id = c.id
        left join (
          select sa.client_id, sum(p.spend) as spend
          from src.agency_ad_performance_daily p join src.agency_source_account sa on sa.id = p.source_account_id
          where sa.platform in ('meta', 'facebook') and p.date > (${asof}::date - 30) and p.date <= ${asof}::date
          group by sa.client_id) sp on sp.client_id = c.id
        where c.status = 'active' and coalesce(s.hidden, false) = false
        order by coalesce(sp.spend, 0) desc, c.name asc limit 50`;
      if (top.length === 0) throw new Error('No active clients found in the source');
      const ids = top.map((r) => r.id);
      const cur = await tx<{ client_id: string; currency: string }[]>`
        select sa.client_id, mode() within group (order by p.currency) as currency
        from src.agency_ad_performance_daily p join src.agency_source_account sa on sa.id = p.source_account_id
        where sa.client_id = any (${ids}::uuid[]) and p.currency is not null group by sa.client_id`;
      const curBy = new Map(cur.map((r) => [r.client_id, r.currency]));
      const cities = await tx<{ client_id: string; city: string; n: number }[]>`
        select m.client_id, btrim(pii.raw_payload ->> 'city') as city, count(*)::int as n
        from src.agency_ghl_appointment a
        join src.agency_integration_mapping m on m.id = a.integration_mapping_id
        join src_pii.agency_ghl_contact_masking pii on pii.id = a.contact_id and pii.integration_mapping_id = a.integration_mapping_id
        where m.client_id = any (${ids}::uuid[]) and not a.deleted and btrim(coalesce(pii.raw_payload ->> 'city', '')) <> ''
        group by m.client_id, btrim(pii.raw_payload ->> 'city')`;
      // Service area: the area named in the lead form's "do you live in or near <area>?" question (most leads answer it),
      // then the top contact cities by appointments. At most 3, case-insensitive unique. Editable later in Settings.
      const areas = await tx<{ client_id: string; area: string; n: number }[]>`
        select sa.client_id,
               initcap(btrim(replace(regexp_replace(regexp_replace(e.k, '^.*(in|near)_(the_)?', ''),
                 '(_or_the_surrounding_areas|_or_surrounding_areas|_area|_areas)?_*$', ''), '_', ' '))) as area, count(*)::int as n
        from src_pii.agency_lead_masking l join src.agency_source_account sa on sa.id = l.source_account_id,
             jsonb_each_text(case when jsonb_typeof(l.form_answers) = 'object' then l.form_answers else '{}'::jsonb end) e(k, v)
        where sa.client_id = any (${ids}::uuid[]) and e.k ~ '(live|located|based)_?(in|near|with)' and e.k !~ '^(what|which|where)'
        group by 1, 2`;
      const citiesBy = new Map<string, string[]>();
      for (const id of ids) {
        const fromAreas = areas.filter((a) => a.client_id === id && a.area.length >= 3).sort((x, y) => y.n - x.n).map((a) => a.area);
        // Contact cities are sparse on the real copy (about 2% of contacts), so they are used only when the form names no area.
        const fromContacts = fromAreas.length ? [] : cities.filter((c) => c.client_id === id && c.n >= 3)
          .sort((x, y) => y.n - x.n || x.city.localeCompare(y.city)).map((c) => c.city.toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase()));
        const list: string[] = [];
        for (const name of [...fromAreas.slice(0, 2), ...fromContacts]) {
          if (list.length >= 3) break;
          if (!list.some((x) => x.toLowerCase() === name.toLowerCase())) list.push(name);
        }
        citiesBy.set(id, list);
      }
      for (const [i, r] of top.entries()) {
        await tx`insert into app.client_roster (ordinal, client_id, name, currency, service_area_cities)
                 values (${i + 1}, ${r.id}, ${r.name}, ${curBy.get(r.id) ?? null}, ${citiesBy.get(r.id) ?? []}::text[])`;
      }
    } else {
      // Keep ids and editable service areas stable; refresh names and currency only.
      await tx`update app.client_roster r set name = c.name from src.client c where c.id = r.client_id and r.name <> c.name`;
    }

    // 3. Agents, tools, handoff rules. Model, effort, turns, enabled and timeout are editable in Settings: set on insert only.
    const known = new Set((await tx`select id from app.agent`).map(a => a.id));
    for (const [i, a] of AGENTS.entries()) {
      await tx`insert into app.agent (id, name, kind, access_group, hermes_profile, model, reasoning_effort, max_turns, description, sort)
               values (${a.id}, ${a.name}, ${a.kind}, ${a.group}, ${a.profile}, ${a.model}, ${a.reasoning}, ${a.maxTurns}, ${a.description}, ${i + 1})
               on conflict (id) do nothing`;
    }
    for (const [agent, tools] of Object.entries(AGENT_TOOLS)) {
      if (known.has(agent)) continue;
      for (const tool of tools) await tx`insert into app.agent_tool (agent_id, tool) values (${agent}, ${tool})`;
    }
    for (const [from, to] of HANDOFF_RULES) if (!known.has(from)) await tx`insert into app.handoff_rule (from_agent, to_agent) values (${from}, ${to})`;

    // 4. Users, agent levels and client access. Existing rows are left alone (Settings may have edited them).
    for (const u of USERS) {
      const created = await tx`insert into app.app_user (id, handle, display_name, role, approval_power, can_kill_switch, can_admin)
               values (${userId(u.n)}, ${u.handle}, ${u.displayName}, ${u.role}, ${u.approvalPower}, ${u.kill}, ${u.admin})
               on conflict (id) do nothing returning id`;
      if (!created.length) continue;
      for (const [gi, g] of GROUPS.entries()) {
        await tx`insert into app.user_agent_access (user_id, access_group, level) values (${userId(u.n)}, ${g}, ${u.levels[gi]}) on conflict do nothing`;
      }
      await tx`insert into app.user_client_access (user_id, client_id)
               select ${userId(u.n)}, r.client_id from app.client_roster r where r.ordinal between ${u.ordinals[0]} and ${u.ordinals[1]}
               on conflict do nothing`;
    }

    // 5. Settings defaults (daily run limits come from env; Settings edits win afterwards).
    const ids = env('KOUP_DAILY_CLIENT_IDS', '').split(',').map((s) => s.trim()).filter(Boolean);
    const defaults = defaultSettings({ clientLimit: Number(env('KOUP_DAILY_CLIENT_LIMIT', '3')), clientIds: ids.length ? ids : null, timezone: env('KOUP_TIMEZONE', 'Asia/Kolkata') });
    for (const [key, value] of Object.entries(defaults)) {
      await tx`insert into app.setting (key, value) values (${key}, ${tx.json(value as never)}) on conflict (key) do nothing`;
    }

    const [counts] = await tx`select (select count(*) from app.client_roster)::int as roster, (select count(*) from app.agent)::int as agents,
      (select count(*) from app.app_user)::int as users, (select count(*) from app.user_client_access)::int as client_access`;
    return { dataAsOf: asof, ...counts };
  });
  console.log('seed: done', JSON.stringify(summary));
} finally {
  await db.end();
}
