-- Owner-published chat workflows. A null client is the agency scope. Each
-- (scope, phrase) has its own append-only versions; missing rows mean version
-- 0 with no workflow. A null revision removes the workflow, or for a client
-- restores agency inheritance. Rows hold only the canonical phrase and the
-- approved advisory instructions, never chats, notes or example questions.
create table app.chat_workflow_revision (
  client_id uuid references app.client_roster(client_id) on delete cascade,
  phrase text not null check (
    char_length(phrase) between 1 and 120
    and phrase is nfc normalized
    and phrase = btrim(phrase)
    and position('  ' in phrase) = 0
    and left(phrase, 1) <> '/'
    and phrase !~ '[A-Z]'
    and phrase !~ '[[:cntrl:]]'
    and phrase !~ '[.!?。！？]$'),
  version integer not null check (version >= 1),
  instructions text check (instructions is null or (
    char_length(instructions) between 1 and 1200
    and instructions is nfc normalized
    and instructions = btrim(instructions, E' \n')
    and replace(instructions, E'\n', '') !~ '[[:cntrl:]]')),
  restored_version integer check (restored_version is null or (restored_version >= 0 and restored_version < version)),
  created_at timestamptz not null default clock_timestamp(),
  author_id uuid not null references app.app_user(id),
  unique nulls not distinct (client_id, phrase, version)
);

create function app_private.chat_workflow_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'chat workflow revisions are append-only';
end $$;
create trigger chat_workflow_append_only before update on app.chat_workflow_revision
  for each row execute function app_private.chat_workflow_append_only();

-- Versions are contiguous, each revision changes the head, a restore names an
-- existing version, and a scope holds at most 20 active workflows. Messages
-- carry no phrase or instruction text.
create function app_private.chat_workflow_check() returns trigger language plpgsql as $$
declare
  head_version integer;
  head_instructions text;
  active integer;
begin
  select version, instructions into head_version, head_instructions from app.chat_workflow_revision
    where client_id is not distinct from new.client_id and phrase = new.phrase order by version desc limit 1;
  if new.version <> coalesce(head_version, 0) + 1 then
    raise exception using errcode = '23514', message = 'chat workflow versions must be contiguous';
  end if;
  if new.instructions is not distinct from head_instructions then
    raise exception using errcode = '23514', message = 'chat workflow revision must change the workflow';
  end if;
  if new.restored_version is not null and new.restored_version > 0 and not exists (
      select 1 from app.chat_workflow_revision where client_id is not distinct from new.client_id
        and phrase = new.phrase and version = new.restored_version
        and instructions is not distinct from new.instructions) then
    raise exception using errcode = '23514', message = 'chat workflow restore must copy an existing version';
  end if;
  if new.restored_version = 0 and new.instructions is not null then
    raise exception using errcode = '23514', message = 'chat workflow restore of version 0 removes it';
  end if;
  if new.instructions is not null and head_instructions is null then
    select count(*) into active from (
      select distinct on (phrase) instructions from app.chat_workflow_revision
        where client_id is not distinct from new.client_id order by phrase, version desc) h
      where h.instructions is not null;
    if active >= 20 then
      raise exception using errcode = '23514', message = 'chat workflow scope is full';
    end if;
  end if;
  return new;
end $$;
create trigger chat_workflow_check before insert on app.chat_workflow_revision
  for each row execute function app_private.chat_workflow_check();
