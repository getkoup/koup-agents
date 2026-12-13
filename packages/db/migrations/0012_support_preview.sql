-- One current preview per Owner. Neither cookies nor audit entries grant a
-- transcript read. Store only the identity and deadline of the open snapshot.
create table app.support_preview (
  owner_id uuid primary key references app.app_user(id) on delete cascade,
  user_id uuid not null references app.app_user(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  read_id uuid,
  conversation_id uuid references app.conversation(id) on delete cascade,
  expires_at timestamptz,
  check (owner_id <> user_id),
  check (num_nonnulls(read_id, conversation_id, expires_at) in (0, 3))
);

-- Re-enabling either account cannot revive a preview, even if the role
-- changed back between two requests. The app role already owns these writes.
create function app_private.revoke_support_preview() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare p app.support_preview;
begin
  for p in delete from app.support_preview
    where (owner_id=new.id and (not new.active or not new.can_kill_switch or new.role='system'))
       or (user_id=new.id and (not new.active or new.can_kill_switch or new.role in ('owner','system')))
    returning *
  loop
    if p.read_id is not null then
      insert into app.audit_log(actor_kind, actor_user_id, action, target_type, target_id, outcome, details)
        values ('system', p.owner_id, 'support_chat_end', 'conversation', p.conversation_id, 'info',
          jsonb_build_object('userId', p.user_id, 'reason', 'access changed'));
    end if;
    insert into app.audit_log(actor_kind, actor_user_id, action, target_type, target_id, outcome, details)
      values ('system', p.owner_id, 'view_as_end', 'user', p.user_id, 'info', '{"reason":"access changed"}');
  end loop;
  return null;
end $$;

create trigger revoke_support_preview after update of active, can_kill_switch, role on app.app_user
  for each row execute function app_private.revoke_support_preview();
