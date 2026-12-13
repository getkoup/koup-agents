-- Private chat metadata only. The original answer and its report inputs remain
-- in app.message and app.run_event. Existing chats are never auto-promoted.
create table app.artifact_view (
  message_id uuid primary key references app.message(id) on delete cascade,
  conversation_id uuid not null references app.conversation(id) on delete cascade,
  artifact_id uuid not null,
  request_id uuid unique references app.message(id) on delete set null,
  action text not null check (action in ('create','add','refresh')),
  pinned boolean not null default false,
  report_seqs bigint[] not null default '{}',
  created_at timestamptz not null default clock_timestamp(),
  unique (conversation_id, message_id),
  foreign key (conversation_id, artifact_id) references app.artifact_view(conversation_id, message_id) on delete cascade,
  check ((action = 'create') = (artifact_id = message_id)),
  check (not pinned or action = 'create')
);
create index on app.artifact_view (conversation_id, created_at desc);
create index on app.artifact_view (artifact_id, created_at desc);
