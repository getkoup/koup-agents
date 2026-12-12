-- Narrow synthetic Agent 1 mirror, including existing local fixtures.
create table if not exists agent_client_settings (client_id uuid, hidden boolean);
create table if not exists agent_task (id uuid, client_id uuid, title text, stage text, video_count int, offer text, offer_id uuid, variation_id uuid,
  assigned_date date, created_at timestamptz, completed_at timestamptz, deleted_at timestamptz);
create table if not exists agent_task_variation (id uuid, name text);
create table if not exists agent_offer (id uuid, client_id uuid, name text, category_id uuid);
create table if not exists agent_offer_category (id uuid, client_id uuid, name text);
create table if not exists agent_ads_upload_task (task_id uuid, current_handoff_id uuid, stage text, is_active boolean, queued_at timestamptz, uploaded_at timestamptz,
  verification_state text, attention_code text, verified_at timestamptz);
create table if not exists agent_ads_upload_handoff (id uuid, task_id uuid, client_id uuid, invalidated_at timestamptz, offer_name text, category_name text,
  assigned_at timestamptz, due_at timestamptz, priority text);
create table if not exists agent_task_assignment (task_id uuid, assignment_id uuid);
create table if not exists agent_assignment (id uuid, client_id uuid, video_name text, status text, upload_status text);
