-- Least-privilege grants. Re-applied on every migrate. Runs as koup_agents_owner (owner of every object).
revoke all on schema app, app_private, app_mcp, src, src_pii, koup_data from public;
revoke all on all tables in schema app, src, src_pii, koup_data from public;
revoke all on all functions in schema app_private, app_mcp from public;

-- koup_agents_api: runtime and API. Full DML on app.*, SELECT on koup_data.*, helper functions.
grant usage on schema app, app_private, koup_data to koup_agents_api;
grant select, insert, update, delete on all tables in schema app to koup_agents_api;
grant usage, select on all sequences in schema app to koup_agents_api;
grant select on all tables in schema koup_data to koup_agents_api;
grant execute on all functions in schema app_private to koup_agents_api;
-- Reporting rule, chat workflow and calculation histories (revisions,
-- suggestions and decisions) are append-only for the API: select and insert
-- only. Some partial fixtures replay these grants without the tables, so only
-- revoke when each exists. The MCP role never reads any of them directly.
do $$ begin
  if to_regclass('app.reporting_rule_revision') is not null then
    revoke update, delete, truncate on app.reporting_rule_revision from koup_agents_api;
  end if;
  if to_regclass('app.chat_workflow_revision') is not null then
    revoke update, delete, truncate on app.chat_workflow_revision from koup_agents_api;
  end if;
  if to_regclass('app.calculation_revision') is not null then
    revoke update, delete, truncate on app.calculation_revision from koup_agents_api;
  end if;
  if to_regclass('app.calculation_proposal') is not null then
    revoke update, delete, truncate on app.calculation_proposal from koup_agents_api;
  end if;
  if to_regclass('app.calculation_decision') is not null then
    revoke update, delete, truncate on app.calculation_decision from koup_agents_api;
  end if;
end $$;

-- Mira intelligence tables (0019). The API gets full DML, which the blanket
-- grant above already gives; it is repeated here so the intent survives a
-- later tightening of that grant. koup_ai_runtime gets no direct access: it
-- reaches these tables only through the security definer app_mcp functions in
-- 50_knowledge.sql, 51_delegation.sql, 52_learning.sql and 53_context.sql.
-- Partial fixtures replay these grants without 0019, so check each table.
do $$
declare t text;
begin
  foreach t in array array['app.prompt_revision','app.prompt_head','app.knowledge_revision','app.knowledge_head',
      'app.business_rule_revision','app.business_rule_head','app.learning_proposal','app.answer_evidence','app.client_read'] loop
    if to_regclass(t) is not null then
      execute format('grant select, insert, update, delete on %s to koup_agents_api', t);
      execute format('revoke all on %s from koup_ai_runtime', t);
    end if;
  end loop;
end $$;

-- koup_ai_runtime: the MCP server only. EXECUTE on app_mcp.*, acting_client_ids() and SELECT on koup_data.*.
-- Direct src.*, src_pii.* and app.* access is denied (no schema usage, no table grants).
grant usage on schema app_mcp, app_private, koup_data to koup_ai_runtime;
grant execute on all functions in schema app_mcp to koup_ai_runtime;
grant execute on function app_private.acting_client_ids() to koup_ai_runtime;
grant execute on function app_private.mask_text(text, text) to koup_ai_runtime;  -- called from koup_data.messages (functions in a view run as the caller)
grant select on all tables in schema koup_data to koup_ai_runtime;
