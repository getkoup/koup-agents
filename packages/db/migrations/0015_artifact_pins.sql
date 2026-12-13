-- A group has one pin. Pre-existing pins only identified the original answer.
alter table app.artifact_view add column pinned_message_id uuid
  references app.artifact_view(message_id) on delete set null;
update app.artifact_view set pinned_message_id=message_id where pinned;
create index artifact_pins on app.artifact_view (conversation_id, pinned_message_id) where pinned;
create index artifact_tool_starts on app.run_event (run_id) where type='tool.started';
