-- Match Lauren's Grok contract v0.2: item shape, batches, urgent flag, cursor
alter table public.spaces add column if not exists timezone text not null default 'Asia/Singapore';
alter table public.turns add column if not exists urgent text;
alter table public.turns add column if not exists needs text check (char_length(needs) <= 500);

alter table public.pm_updates
  add column if not exists kind text not null default 'update' check (kind in ('update','current_work','plan','decision')),
  add column if not exists observed text check (char_length(observed) <= 600),
  add column if not exists why_it_matters text check (char_length(why_it_matters) <= 600),
  add column if not exists options text[] not null default '{}',
  add column if not exists plan_step text,
  add column if not exists step_status text check (step_status in ('not_started','in_progress','done','at_risk')),
  add column if not exists from_turn_id bigint,
  add column if not exists to_turn_id bigint,
  add column if not exists as_of timestamptz,
  add column if not exists supersedes bigint,
  add column if not exists batch_id text;
create index if not exists pm_updates_batch_idx on public.pm_updates(space_id, batch_id);

alter table public.person_notes rename column assessment to current_work;
alter table public.person_notes add column if not exists as_of timestamptz;
alter table public.person_notes add column if not exists waiting_on text check (char_length(waiting_on) <= 300);

-- one row per batch sent to Grok; written_at set when write_pm_update lands (idempotency)
create table if not exists public.grok_batches(
  batch_id text primary key,
  space_id uuid not null references public.spaces(id) on delete cascade,
  from_turn_id bigint not null, to_turn_id bigint not null,
  urgent boolean not null default false,
  sent_at timestamptz, net_request_id bigint, written_at timestamptz, items int,
  created_at timestamptz not null default now());

-- per-space webhook config + cursor. Auth header value lives in Vault (secret name in vault_name).
create table if not exists public.grok_hooks(
  space_id uuid primary key references public.spaces(id) on delete cascade,
  url_vault_name text not null,
  auth_header_name text,
  vault_name text,
  enabled boolean not null default true,
  last_sent_to bigint not null default 0,
  updated_at timestamptz not null default now());

alter table public.grok_batches enable row level security;
alter table public.grok_hooks enable row level security;
revoke all on public.grok_batches, public.grok_hooks from anon, authenticated;
