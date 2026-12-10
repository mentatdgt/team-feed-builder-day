-- Team feed v0.1: plan, Grok updates, person notes, PM key, gated read/write functions
alter table public.spaces add column if not exists pm_key_hash text;
alter table public.turns add column if not exists maybe_secret boolean not null default false;
create index if not exists turns_space_id_id_idx on public.turns(space_id, id desc);

create table if not exists public.space_plans(
  space_id uuid primary key references public.spaces(id) on delete cascade,
  objective text not null default '' check (char_length(objective) <= 400),
  plan_note text check (char_length(plan_note) <= 600),
  updated_by text,
  updated_at timestamptz not null default now());

create table if not exists public.plan_steps(
  id bigint generated always as identity primary key,
  space_id uuid not null references public.spaces(id) on delete cascade,
  step_key text not null check (char_length(step_key) <= 60),
  position int not null default 0,
  title text not null check (char_length(title) <= 200),
  status text not null default 'todo' check (status in ('todo','doing','done','at_risk','blocked')),
  owner_status text check (owner_status in ('todo','doing','done','at_risk','blocked')),
  owner_note text check (char_length(owner_note) <= 300),
  updated_at timestamptz not null default now(),
  unique (space_id, step_key));

create table if not exists public.pm_updates(
  id bigint generated always as identity primary key,
  space_id uuid not null references public.spaces(id) on delete cascade,
  level text not null check (level in ('info','heads_up','needs_support')),
  summary text not null check (char_length(summary) between 1 and 600),
  people text[] not null default '{}',
  turn_ids bigint[] not null default '{}',
  actor text not null default 'grok',
  created_at timestamptz not null default now());
create index if not exists pm_updates_space_idx on public.pm_updates(space_id, id desc);

create table if not exists public.person_notes(
  space_id uuid not null references public.spaces(id) on delete cascade,
  person text not null check (char_length(person) <= 100),
  assessment text not null check (char_length(assessment) <= 400),
  needs_support text check (char_length(needs_support) <= 300),
  support_dismissed boolean not null default false,
  turn_ids bigint[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (space_id, person));

alter table public.space_plans enable row level security;
alter table public.plan_steps enable row level security;
alter table public.pm_updates enable row level security;
alter table public.person_notes enable row level security;
revoke all on public.space_plans, public.plan_steps, public.pm_updates, public.person_notes from anon, authenticated;

-- Owner: issue (or rotate) the PM key for Grok Bot and owner overrides. Shown once.
create or replace function public.new_pm_key(p_space uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare k text := 'pm_' || translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/=', '-_');
begin
  update public.spaces set pm_key_hash = extensions.crypt(k, extensions.gen_salt('bf', 8)) where id = p_space;
  if not found then raise exception 'space not found'; end if;
  return k;
end $$;

-- shared gate: returns role ('team' | 'pm') or an error reason prefixed with '!'
create or replace function public.space_gate(sid uuid, pw text, k text) returns text
language plpgsql security definer set search_path = '' as $$
declare sp public.spaces%rowtype;
begin
  select * into sp from public.spaces where id = sid;
  if not found then return '!unknown_space'; end if;
  if (select count(*) from public.events e where e.space_id = sid and e.reason = 'bad_password'
      and e.created_at > now() - interval '10 minutes') >= 20 then return '!rate_limited'; end if;
  if coalesce(k,'') <> '' and sp.pm_key_hash is not null and extensions.crypt(k, sp.pm_key_hash) = sp.pm_key_hash then return 'pm'; end if;
  if coalesce(pw,'') <> '' and extensions.crypt(pw, sp.password_hash) = sp.password_hash then return 'team'; end if;
  return '!bad_password';
end $$;

create or replace function public.feed_reject(sid uuid, v_kind text, v_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st int := case when v_reason in ('bad_password','unknown_space') then 401 when v_reason in ('closed','expired','not_owner') then 403
                       when v_reason = 'rate_limited' then 429 else 400 end;
begin
  insert into public.events(space_id, kind, outcome, reason, http_status, fn_version)
  values ((select id from public.spaces where id = sid), v_kind, 'rejected', v_reason, st, 'feed-1');
  return jsonb_build_object('ok', false, 'error', v_reason, 'status', st);
end $$;

-- Gated read for dashboard (team password) and Grok Bot (pm key)
create or replace function public.feed_read(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sid uuid; g text; sp public.spaces%rowtype;
  v_since bigint := 0; v_full boolean := coalesce(p->>'full','') in ('true','1');
begin
  begin sid := (p->>'space')::uuid; exception when others then sid := null; end;
  begin v_since := coalesce(nullif(p->>'since_id','')::bigint, 0); exception when others then v_since := 0; end;
  g := public.space_gate(sid, p->>'password', p->>'key');
  if left(g,1) = '!' then return public.feed_reject(sid, 'read', substr(g,2)); end if;
  select * into sp from public.spaces where id = sid;
  return jsonb_build_object('ok', true, 'status', 200, 'role', g, 'now', now(),
    'space', jsonb_build_object('id', sp.id, 'name', sp.name, 'owner', sp.owner,
       'status', case when sp.status <> 'open' then 'closed' when sp.expires_at <= now() then 'expired' else 'open' end,
       'expires_at', sp.expires_at),
    'telemetry', (select jsonb_build_object(
        'people', (select count(distinct person) from public.turns where space_id = sid),
        'sessions', (select count(distinct (person, session_id)) from public.turns where space_id = sid),
        'last_write', (select max(created_at) from public.turns where space_id = sid),
        'writes_1h', count(*) filter (where outcome = 'accepted'),
        'avg_ms_1h', round(avg(total_ms) filter (where outcome = 'accepted')),
        'errors_1h', count(*) filter (where outcome <> 'accepted'))
      from public.events where space_id = sid and coalesce(kind,'') <> 'read' and created_at > now() - interval '1 hour'),
    'sessions', coalesce((select jsonb_agg(s order by s->>'person', s->>'last_write' desc) from (
        select jsonb_build_object('person', t.person, 'agent', t.agent, 'session_id', t.session_id,
          'first_write', min(t.created_at), 'last_write', max(t.created_at), 'turns', count(*),
          'has_plan', bool_or(t.kind = 'plan'),
          'last_kind', (array_agg(t.kind order by t.id desc))[1],
          'last_text', (array_agg(case when t.maybe_secret then '(hidden: possible secret logged)' else left(t.body, 160) end order by t.id desc)
                         filter (where t.kind in ('plan','update','reply')))[1]) s
        from public.turns t where t.space_id = sid group by t.person, t.agent, t.session_id) x), '[]'::jsonb),
    'plan', jsonb_build_object(
        'objective', (select objective from public.space_plans where space_id = sid),
        'note', (select plan_note from public.space_plans where space_id = sid),
        'updated_at', (select updated_at from public.space_plans where space_id = sid),
        'steps', coalesce((select jsonb_agg(jsonb_build_object('key', step_key, 'title', title, 'status', status,
                   'owner_status', owner_status, 'owner_note', owner_note) order by position) from public.plan_steps where space_id = sid), '[]'::jsonb)),
    'updates', coalesce((select jsonb_agg(u order by (u->>'id')::bigint desc) from (
        select jsonb_build_object('id', id, 'level', level, 'summary', summary, 'people', people, 'turn_ids', turn_ids,
          'actor', actor, 'created_at', created_at) u from public.pm_updates where space_id = sid order by id desc limit 20) y), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object('person', person, 'assessment', assessment,
          'needs_support', case when support_dismissed then null else needs_support end, 'turn_ids', turn_ids, 'updated_at', updated_at))
        from public.person_notes where space_id = sid), '[]'::jsonb),
    'turns', case when v_full then coalesce((select jsonb_agg(r order by (r->>'id')::bigint) from (
        select jsonb_build_object('id', id, 'person', person, 'agent', agent, 'session_id', session_id, 'turn_id', turn_id,
          'kind', kind, 'body', case when maybe_secret then '(hidden: possible secret logged)' else body end,
          'maybe_secret', maybe_secret, 'created_at', created_at) r
        from public.turns where space_id = sid and id > v_since order by id limit 200) z), '[]'::jsonb) end);
end $$;

-- Grok Bot / owner writes (pm key)
create or replace function public.pm_write(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sid uuid; g text; sp public.spaces%rowtype; v_actor text := coalesce(nullif(p->>'actor',''), 'grok');
  u jsonb := p->'update'; pl jsonb := p->'plan'; ov jsonb := p->'override'; v_id bigint; n_people int := 0; e jsonb;
begin
  begin sid := (p->>'space')::uuid; exception when others then sid := null; end;
  g := public.space_gate(sid, null, p->>'key');
  if left(g,1) = '!' then return public.feed_reject(sid, 'pm', substr(g,2)); end if;
  select * into sp from public.spaces where id = sid;
  if sp.status <> 'open' then return public.feed_reject(sid, 'pm', 'closed'); end if;
  if sp.expires_at <= now() then return public.feed_reject(sid, 'pm', 'expired'); end if;
  if v_actor not in ('grok','owner') then return public.feed_reject(sid, 'pm', 'bad_actor'); end if;
  if jsonb_typeof(ov) = 'object' and v_actor <> 'owner' then return public.feed_reject(sid, 'pm', 'not_owner'); end if;
  if (select count(*) from public.pm_updates where space_id = sid and created_at > now() - interval '1 minute') >= 20
    then return public.feed_reject(sid, 'pm', 'rate_limited'); end if;
  begin
    if jsonb_typeof(u) = 'object' then
      insert into public.pm_updates(space_id, level, summary, people, turn_ids, actor)
      values (sid, u->>'level', u->>'summary',
              coalesce(array(select jsonb_array_elements_text(u->'people')), '{}'),
              coalesce(array(select (jsonb_array_elements_text(u->'turn_ids'))::bigint), '{}'), v_actor)
      returning id into v_id;
    end if;
    if jsonb_typeof(pl) = 'object' then
      insert into public.space_plans(space_id, objective, plan_note, updated_by, updated_at)
      values (sid, coalesce(pl->>'objective',''), pl->>'note', v_actor, now())
      on conflict (space_id) do update set objective = coalesce(nullif(pl->>'objective',''), public.space_plans.objective),
        plan_note = coalesce(pl->>'note', public.space_plans.plan_note), updated_by = v_actor, updated_at = now();
      if jsonb_typeof(pl->'steps') = 'array' then
        delete from public.plan_steps where space_id = sid
          and step_key not in (select s->>'key' from jsonb_array_elements(pl->'steps') s);
        insert into public.plan_steps(space_id, step_key, position, title, status)
        select sid, s->>'key', o::int, s->>'title', coalesce(s->>'status','todo')
        from jsonb_array_elements(pl->'steps') with ordinality as t(s, o)
        on conflict (space_id, step_key) do update set position = excluded.position, title = excluded.title,
          status = excluded.status, updated_at = now();
      end if;
    end if;
    if jsonb_typeof(p->'people') = 'array' then
      for e in select * from jsonb_array_elements(p->'people') loop
        insert into public.person_notes(space_id, person, assessment, needs_support, turn_ids, updated_at)
        values (sid, e->>'person', e->>'assessment', nullif(e->>'needs_support',''),
                coalesce(array(select (jsonb_array_elements_text(e->'turn_ids'))::bigint), '{}'), now())
        on conflict (space_id, person) do update set assessment = excluded.assessment,
          support_dismissed = case when excluded.needs_support is distinct from public.person_notes.needs_support then false
                                   else public.person_notes.support_dismissed end,
          needs_support = excluded.needs_support, turn_ids = excluded.turn_ids, updated_at = now();
        n_people := n_people + 1;
      end loop;
    end if;
    if jsonb_typeof(ov) = 'object' then
      if ov ? 'step_key' then
        update public.plan_steps set owner_status = nullif(ov->>'status',''), owner_note = nullif(ov->>'note',''), updated_at = now()
        where space_id = sid and step_key = ov->>'step_key';
      end if;
      if ov ? 'dismiss_person' then
        update public.person_notes set support_dismissed = true where space_id = sid and person = ov->>'dismiss_person';
      end if;
    end if;
  exception when others then
    return public.feed_reject(sid, 'pm', 'bad_field: ' || left(sqlerrm, 120));
  end;
  return jsonb_build_object('ok', true, 'status', 200, 'update_id', v_id, 'people', n_people);
end $$;

revoke all on function public.new_pm_key(uuid), public.space_gate(uuid,text,text), public.feed_reject(uuid,text,text),
  public.feed_read(jsonb), public.pm_write(jsonb) from public, anon, authenticated;
grant execute on function public.feed_read(jsonb), public.pm_write(jsonb) to service_role;
