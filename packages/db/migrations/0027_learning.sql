-- Learning from corrections (W6). The seed skips agents that already exist, so
-- an upgraded database gets its propose_learning rows here (the same lists as
-- packages/db/src/seed-data.ts AGENT_TOOLS). The tool gate line in
-- app_private.tool_allowed (15_permissions.sql) is gone, so the grant is live.
-- The tool itself (52_learning.sql) only ever inserts a pending
-- app.learning_proposal; an Owner's approval writes the revision.
insert into app.agent_tool (agent_id, tool)
select a.id, 'propose_learning' from app.agent a
where a.id in ('mother', 'account_analyst')
on conflict do nothing;
