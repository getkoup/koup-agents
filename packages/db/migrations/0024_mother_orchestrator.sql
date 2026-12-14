-- Mira as orchestrator (Mira intelligence build plan, W3). The seed skips
-- existing agents, so upgrades get the new coordinator tools and step limits
-- here. Every data read stays behind the Analyst's grant for the same tool
-- (app_private.tool_allowed); ask_specialist reuses route_to_agent's checks.
-- Settings edits win: step limits move only while they are the old defaults.
insert into app.agent_tool (agent_id, tool)
select a.id, t.tool from app.agent a cross join unnest(array['report','describe_data','query_data','ask_specialist']) as t(tool)
where a.id = 'mother'
on conflict do nothing;

update app.agent set max_turns = 24 where id = 'mother' and max_turns = 6;
update app.agent set max_turns = 24 where id = 'account_analyst' and max_turns = 14;
