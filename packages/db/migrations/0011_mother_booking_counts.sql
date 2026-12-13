-- Seed skips existing agents. Add only the dedicated read, leaving the
-- Analyst's grants and all per-person restrictions intact.
insert into app.agent_tool (agent_id, tool)
select id, 'booking_counts' from app.agent where id = 'mother'
on conflict do nothing;
