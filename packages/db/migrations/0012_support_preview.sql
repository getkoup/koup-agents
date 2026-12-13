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
