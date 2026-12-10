create or replace function public.step_to_grok(s text) returns text language sql immutable set search_path = '' as $$
  select case s when 'todo' then 'not_started' when 'doing' then 'in_progress' when 'done' then 'done'
                when 'at_risk' then 'at_risk' when 'blocked' then 'at_risk' end $$;
create or replace function public.step_from_grok(s text) returns text language sql immutable set search_path = '' as $$
  select case s when 'not_started' then 'todo' when 'in_progress' then 'doing' when 'done' then 'done' when 'at_risk' then 'at_risk' end $$;

-- deterministic urgent flag for a just-inserted turn (no LLM)
create or replace function public.turn_urgency(v_id bigint) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.turns%rowtype; nm text;
begin
  select * into t from public.turns where id = v_id;
  if t.maybe_secret then return 'secret'; end if;
  if coalesce(t.needs,'') <> '' or t.body ~* '\m(blocked|blocker|stuck|need help|needs help)\M' then return 'blocker'; end if;
  for nm in
    select distinct lower(m[1]) from regexp_matches(t.body, '\mtable\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]{2,})', 'gi') as m
    union
    select distinct lower(m[1]) from regexp_matches(t.body, '([a-z0-9_-]+\.(?:sql|ts|tsx|js|jsx|py|go|rs|css|html))\M', 'gi') as m
  loop
    if nm in ('the','this','that','and','for','with','new','one') then continue; end if;
    if exists (select 1 from public.turns o where o.space_id = t.space_id and o.id <> t.id
               and (o.person <> t.person or o.session_id <> t.session_id)
               and o.created_at > now() - interval '90 minutes'
               and position(nm in lower(o.body)) > 0) then
      return 'overlap:' || nm;
    end if;
  end loop;
  return null;
end $$;

CREATE OR REPLACE FUNCTION public.log_turn_v2(p jsonb, meta jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
declare
  t0 timestamptz := clock_timestamp();
  sid uuid; sp public.spaces%rowtype; v_reason text; v_id bigint; v_ev bigint; v_status int; v_lag int;
  v_body text := p->>'body'; v_kind text := p->>'kind'; v_reminder text; v_prev timestamptz; v_urgent text;
  v_recv timestamptz := to_timestamp(coalesce((meta->>'recv_ms')::double precision, extract(epoch from now())*1000)/1000.0);
begin
  begin sid := (p->>'space')::uuid; exception when others then sid := null; end;
  if p->>'client_ts' ~ '^\d{4}-' then
    begin v_lag := (extract(epoch from (v_recv - (p->>'client_ts')::timestamptz))*1000)::int; exception when others then v_lag := null; end;
  end if;

  select * into sp from public.spaces where id = sid;
  if not found then v_reason := 'unknown_space';
  elsif (select count(*) from public.events e where e.space_id = sid and e.reason = 'bad_password'
         and e.created_at > now() - interval '10 minutes') >= 20 then v_reason := 'rate_limited';
  elsif coalesce(p->>'password','') = '' or extensions.crypt(p->>'password', sp.password_hash) <> sp.password_hash then v_reason := 'bad_password';
  elsif sp.status <> 'open' then v_reason := 'closed';
  elsif sp.expires_at <= now() then v_reason := 'expired';
  elsif v_kind is null or v_kind not in ('prompt','plan','update','reply') then v_reason := 'bad_kind';
  elsif v_body is null or char_length(v_body) > 4000 or char_length(coalesce(p->>'needs','')) > 500 then v_reason := 'too_big';
  elsif coalesce(p->>'event_id','') = '' or char_length(p->>'event_id') > 200
     or coalesce(p->>'person','') = '' or coalesce(p->>'agent','') = ''
     or coalesce(p->>'session_id','') = '' or coalesce(p->>'turn_id','') = ''
     or char_length(concat(p->>'person',p->>'agent',p->>'session_id',p->>'turn_id',p->>'agent_version')) > 600 then v_reason := 'missing_or_bad_field';
  elsif (select count(*) from public.events e where e.space_id = sid and e.session_id = p->>'session_id'
         and e.created_at > now() - interval '1 minute') >= 30 then v_reason := 'rate_limited';
  end if;

  if v_reason is null then
    select max(created_at) into v_prev from public.turns where space_id = sid and session_id = p->>'session_id' and person = p->>'person';
    insert into public.turns(event_id, team, person, agent, agent_version, session_id, turn_id, kind, body, client_ts, space_id, needs, maybe_secret)
    values (p->>'event_id', sp.name, p->>'person', p->>'agent', nullif(p->>'agent_version',''), p->>'session_id', p->>'turn_id',
            v_kind, v_body, case when p->>'client_ts' ~ '^\d{4}-' then (p->>'client_ts')::timestamptz end, sid, nullif(p->>'needs',''),
            concat(v_body, ' ', p->>'needs') ~* '(sk-[a-z0-9_-]{20,}|sk_(live|test)_[a-z0-9]{10,}|gh[pousr]_[a-z0-9]{20,}|github_pat_|AKIA[0-9A-Z]{16}|xox[baprs]-[a-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.|(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*[^\s,;]{6,})')
    on conflict (event_id) do nothing
    returning id into v_id;
    if v_id is null then v_reason := 'duplicate';
    else
      v_urgent := public.turn_urgency(v_id);
      if v_urgent is not null then update public.turns set urgent = v_urgent where id = v_id; end if;
      if v_urgent = 'secret' then
        v_reminder := 'Possible secret in this body (key, token or password). It is hidden on the dashboard. Redact secrets in future writes.';
      elsif v_kind in ('update','reply') and not exists (select 1 from public.turns where space_id = sid
              and session_id = p->>'session_id' and person = p->>'person' and kind = 'plan') then
        v_reminder := 'No plan logged yet for this session. Log a short plan (kind "plan", with a one-line why) before the next step.';
      elsif v_kind in ('update','reply') and v_prev is not null and v_prev < now() - interval '10 minutes' then
        v_reminder := 'Long gap since this session last logged. On long tasks, send a short update about once a minute.';
      end if;
    end if;
  end if;

  v_status := case when v_reason is null or v_reason = 'duplicate' then 200
    when v_reason in ('bad_password','unknown_space') then 401 when v_reason in ('closed','expired') then 403
    when v_reason = 'too_big' then 413 when v_reason = 'rate_limited' then 429 else 400 end;

  insert into public.events(space_id, session_id, person, agent, agent_version, kind, outcome, reason,
                            http_status, db_ms, client_lag_ms, payload_bytes, fn_version)
  values (case when sp.id is not null then sid end, left(p->>'session_id',200), left(p->>'person',100), left(p->>'agent',100),
          left(p->>'agent_version',100), left(v_kind,20),
          case when v_status = 200 then 'accepted' else 'rejected' end, v_reason,
          v_status, (extract(epoch from clock_timestamp() - t0)*1000)::int, v_lag,
          (meta->>'bytes')::int, left(meta->>'ver',20))
  returning id into v_ev;

  if random() < 0.01 then delete from public.events where created_at < now() - interval '30 days'; end if;

  return jsonb_strip_nulls(jsonb_build_object('ok', v_status = 200, 'id', v_id, 'duplicate', coalesce(v_reason = 'duplicate', false),
    'error', case when v_reason <> 'duplicate' then v_reason end, 'reminder', v_reminder,
    'contract', 'Keep logging every turn: prompt, plan (with why), updates (with because), reply. Redact secrets.',
    'status', v_status, 'ev', v_ev));
end $function$;

-- dashboard read (team password) / owner+Grok read (bot secret)
create or replace function public.feed_read(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sid uuid; g text; sp public.spaces%rowtype;
begin
  begin sid := (p->>'space')::uuid; exception when others then sid := null; end;
  g := public.space_gate(sid, p->>'password', p->>'key');
  if left(g,1) = '!' then return public.feed_reject(sid, 'read', substr(g,2)); end if;
  select * into sp from public.spaces where id = sid;
  return jsonb_build_object('ok', true, 'status', 200, 'role', g, 'now', now(),
    'space', jsonb_build_object('id', sp.id, 'name', sp.name, 'owner', sp.owner, 'timezone', sp.timezone,
       'status', case when sp.status <> 'open' then 'closed' when sp.expires_at <= now() then 'expired' else 'open' end,
       'expires_at', sp.expires_at),
    'telemetry', jsonb_build_object(
        'people', (select count(distinct person) from public.turns where space_id = sid),
        'sessions', (select count(distinct (person, session_id)) from public.turns where space_id = sid),
        'last_write', (select max(created_at) from public.turns where space_id = sid)),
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
        select jsonb_build_object('id', id, 'kind', kind, 'level', level, 'summary', summary, 'observed', observed,
          'why_it_matters', why_it_matters, 'options', options, 'people', people, 'turn_ids', turn_ids,
          'actor', actor, 'created_at', created_at, 'as_of', as_of) u
        from public.pm_updates where space_id = sid and (kind = 'update' or (kind = 'plan' and level <> 'info'))
        order by id desc limit 20) y), '[]'::jsonb),
    'decisions', coalesce((select jsonb_agg(d order by (d->>'id')::bigint desc) from (
        select jsonb_build_object('id', id, 'person', array_to_string(people, ', '), 'text', summary, 'created_at', created_at) d
        from public.pm_updates where space_id = sid and kind = 'decision' order by id desc limit 10) w), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object('person', person, 'current_work', nullif(current_work,''),
          'needs_support', case when support_dismissed then null else needs_support end, 'waiting_on', waiting_on,
          'turn_ids', turn_ids, 'updated_at', coalesce(as_of, updated_at)))
        from public.person_notes where space_id = sid), '[]'::jsonb));
end $$;

-- owner/seed writes (bot secret, actor owner); kept for seeding and owner overrides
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
  begin
    if jsonb_typeof(u) = 'object' then
      insert into public.pm_updates(space_id, kind, level, summary, observed, why_it_matters, options, people, turn_ids, actor, as_of)
      values (sid, coalesce(u->>'kind','update'), u->>'level', u->>'summary', u->>'observed', u->>'why_it_matters',
              coalesce(array(select jsonb_array_elements_text(u->'options')), '{}'),
              coalesce(array(select jsonb_array_elements_text(u->'people')), '{}'),
              coalesce(array(select (jsonb_array_elements_text(u->'turn_ids'))::bigint), '{}'), v_actor, now())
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
        insert into public.person_notes(space_id, person, current_work, needs_support, waiting_on, turn_ids, as_of, updated_at)
        values (sid, e->>'person', coalesce(e->>'current_work', e->>'assessment', ''), nullif(e->>'needs_support',''), nullif(e->>'waiting_on',''),
                coalesce(array(select (jsonb_array_elements_text(e->'turn_ids'))::bigint), '{}'), now(), now())
        on conflict (space_id, person) do update set current_work = excluded.current_work,
          support_dismissed = case when excluded.needs_support is distinct from public.person_notes.needs_support then false
                                   else public.person_notes.support_dismissed end,
          needs_support = excluded.needs_support, waiting_on = excluded.waiting_on, turn_ids = excluded.turn_ids,
          as_of = now(), updated_at = now();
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
      if ov ? 'undismiss_person' then
        update public.person_notes set support_dismissed = false where space_id = sid and person = ov->>'undismiss_person';
      end if;
    end if;
  exception when others then
    return public.feed_reject(sid, 'pm', 'bad_field: ' || left(sqlerrm, 120));
  end;
  return jsonb_build_object('ok', true, 'status', 200, 'update_id', v_id, 'people', n_people);
end $$;

-- Grok Bot write: Lauren contract v0.2 item shape. Idempotent per batch_id (409).
create or replace function public.grok_write(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sid uuid; g text; sp public.spaces%rowtype; b text := nullif(p->>'batch_id','');
  it jsonb; i int := 0; n int := 0; skipped jsonb := '[]'::jsonb; v_kind text; v_level text; v_src bigint[]; v_people text[];
  ns_people text[] := '{}'; per text; v_id bigint; v_as_of timestamptz;
begin
  begin sid := (p->>'space_id')::uuid; exception when others then sid := null; end;
  g := public.space_gate(sid, null, p->>'key');
  if g <> 'pm' then return public.feed_reject(sid, 'grok', case when left(g,1) = '!' then substr(g,2) else 'bad_password' end); end if;
  select * into sp from public.spaces where id = sid;
  if sp.status <> 'open' then return public.feed_reject(sid, 'grok', 'closed'); end if;
  if sp.expires_at <= now() then return public.feed_reject(sid, 'grok', 'expired'); end if;
  if b is null or char_length(b) > 120 then return public.feed_reject(sid, 'grok', 'missing_batch_id'); end if;
  if exists (select 1 from public.pm_updates where space_id = sid and batch_id = b) then
    return jsonb_build_object('ok', true, 'status', 409, 'error', 'already_written', 'batch_id', b);
  end if;
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') not between 1 and 30 then
    return public.feed_reject(sid, 'grok', 'items_must_be_1_to_30');
  end if;
  -- people named in needs_support items of this batch keep their callout
  select coalesce(array_agg(distinct x), '{}') into ns_people
  from jsonb_array_elements(p->'items') it2, jsonb_array_elements_text(coalesce(it2->'people','[]')) x
  where it2->>'level' = 'needs_support';
  begin
    for it in select * from jsonb_array_elements(p->'items') loop
      i := i + 1;
      v_kind := it->>'kind'; v_level := it->>'level';
      v_src := coalesce(array(select (jsonb_array_elements_text(it->'source_turn_ids'))::bigint), '{}');
      v_people := coalesce(array(select jsonb_array_elements_text(it->'people')), '{}');
      begin v_as_of := coalesce((it->>'as_of')::timestamptz, now()); exception when others then v_as_of := now(); end;
      if v_kind is null or v_kind not in ('update','current_work','plan','decision') then raise exception 'item %: bad kind', i; end if;
      if v_level is null or v_level not in ('info','heads_up','needs_support') then raise exception 'item %: bad level', i; end if;
      if char_length(coalesce(it->>'summary','')) not between 1 and 400 then raise exception 'item %: summary must be 1-300 chars', i; end if;
      if v_level <> 'info' and (coalesce(it->>'observed','') = '' or coalesce(it->>'why_it_matters','') = '') then
        raise exception 'item %: observed and why_it_matters required unless level is info', i; end if;
      if jsonb_array_length(coalesce(it->'options','[]')) > 3 then raise exception 'item %: at most 3 options', i; end if;
      if cardinality(v_src) < 1 then raise exception 'item %: source_turn_ids needs at least 1', i; end if;
      if (select count(*) from public.turns where space_id = sid and id = any(v_src)) <> cardinality(v_src) then
        raise exception 'item %: source_turn_ids not in this space', i; end if;
      -- output budget: one non-urgent update per 5 minutes
      if v_kind = 'update' and v_level <> 'needs_support' and exists (select 1 from public.pm_updates where space_id = sid
           and kind = 'update' and level <> 'needs_support' and actor = 'grok' and created_at > now() - interval '5 minutes') then
        skipped := skipped || jsonb_build_object('item', i, 'reason', 'budget: one update per 5 min unless needs_support');
        continue;
      end if;
      insert into public.pm_updates(space_id, kind, level, summary, observed, why_it_matters, options, people, turn_ids,
          plan_step, step_status, from_turn_id, to_turn_id, as_of, supersedes, batch_id, actor)
      values (sid, v_kind, v_level, it->>'summary', it->>'observed', it->>'why_it_matters',
          coalesce(array(select jsonb_array_elements_text(it->'options')), '{}'), v_people, v_src,
          nullif(it->>'plan_step',''), nullif(it->>'step_status',''),
          nullif(it->>'from_turn_id','')::bigint, nullif(it->>'to_turn_id','')::bigint, v_as_of,
          nullif(it->>'supersedes','')::bigint, b, 'grok')
      returning id into v_id;
      n := n + 1;
      if v_kind = 'current_work' then
        foreach per in array v_people loop
          insert into public.person_notes(space_id, person, current_work, turn_ids, as_of, updated_at)
          values (sid, per, it->>'summary', v_src, v_as_of, now())
          on conflict (space_id, person) do update set current_work = excluded.current_work, turn_ids = excluded.turn_ids,
            as_of = excluded.as_of, updated_at = now(),
            needs_support = case when per = any(ns_people) then public.person_notes.needs_support end;
        end loop;
      end if;
      if v_level = 'needs_support' then
        foreach per in array v_people loop
          insert into public.person_notes(space_id, person, current_work, needs_support, turn_ids, as_of, updated_at)
          values (sid, per, '', it->>'summary', v_src, v_as_of, now())
          on conflict (space_id, person) do update set
            support_dismissed = case when excluded.needs_support is distinct from public.person_notes.needs_support then false
                                     else public.person_notes.support_dismissed end,
            needs_support = excluded.needs_support, updated_at = now();
        end loop;
      end if;
      if v_kind = 'plan' then
        if nullif(it->>'plan_step','') is not null and public.step_from_grok(it->>'step_status') is not null then
          update public.plan_steps set status = public.step_from_grok(it->>'step_status'), updated_at = now()
          where space_id = sid and step_key = it->>'plan_step';
        elsif nullif(it->>'plan_step','') is null then
          insert into public.space_plans(space_id, plan_note, updated_by) values (sid, left(it->>'summary', 600), 'grok')
          on conflict (space_id) do update set plan_note = excluded.plan_note, updated_by = 'grok', updated_at = now();
        end if;
      end if;
    end loop;
  exception when others then
    return public.feed_reject(sid, 'grok', 'bad_item: ' || left(sqlerrm, 160));
  end;
  update public.grok_batches set written_at = now(), items = n where batch_id = b;
  return jsonb_build_object('ok', true, 'status', 200, 'batch_id', b, 'written', n, 'skipped', skipped);
end $$;

-- the webhook payload for a range of turns
create or replace function public.grok_payload(sid uuid, v_from bigint, v_to bigint, v_batch text, v_urgent boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'space_id', s.id, 'space_name', s.name, 'batch_id', v_batch, 'from_turn_id', v_from, 'to_turn_id', v_to, 'urgent', v_urgent,
    'deadline', s.expires_at, 'timezone', s.timezone, 'now', now(),
    'objective', (select objective from public.space_plans where space_id = sid),
    'plan', coalesce((select jsonb_agg(jsonb_build_object('id', step_key, 'title', title, 'status', public.step_to_grok(status),
              'owner_override', public.step_to_grok(owner_status), 'owner_note', owner_note) order by position)
              from public.plan_steps where space_id = sid), '[]'::jsonb),
    'decisions', coalesce((select jsonb_agg(d) from (select jsonb_build_object('id', id, 'summary', summary, 'people', people,
              'source_turn_ids', turn_ids, 'created_at', created_at) d from public.pm_updates
              where space_id = sid and kind = 'decision' order by id desc limit 20) x), '[]'::jsonb),
    'recent_updates', coalesce((select jsonb_agg(r) from (select jsonb_build_object('id', id, 'kind', kind, 'level', level,
              'summary', summary, 'people', people, 'plan_step', plan_step, 'step_status', step_status,
              'from_turn_id', from_turn_id, 'to_turn_id', to_turn_id, 'as_of', as_of, 'batch_id', batch_id) r
              from public.pm_updates where space_id = sid order by id desc limit 10) y), '[]'::jsonb),
    'turns', coalesce((select jsonb_agg(t order by (t->>'turn_id')::bigint) from (select jsonb_build_object('turn_id', id,
              'person', person, 'agent', agent, 'session', session_id, 'kind', kind,
              'body', case when maybe_secret then '(hidden: possible secret logged)' else body end,
              'needs', needs, 'urgent', urgent, 'created_at', created_at) t
              from public.turns where space_id = sid and id between v_from and v_to order by id limit 50) z), '[]'::jsonb),
    'more', (select count(*) > 50 from public.turns where space_id = sid and id between v_from and v_to))
  from public.spaces s where s.id = sid $$;

-- READ_URL backend: turns after an id (bot secret)
create or replace function public.grok_read(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare sid uuid; g text; v_after bigint;
begin
  begin sid := (p->>'space_id')::uuid; exception when others then sid := null; end;
  begin v_after := coalesce(nullif(p->>'after','')::bigint, 0); exception when others then v_after := 0; end;
  g := public.space_gate(sid, null, p->>'key');
  if g <> 'pm' then return public.feed_reject(sid, 'read', case when left(g,1) = '!' then substr(g,2) else 'bad_password' end); end if;
  return jsonb_build_object('ok', true, 'status', 200, 'space_id', sid, 'after', v_after,
    'turns', coalesce((select jsonb_agg(t order by (t->>'turn_id')::bigint) from (select jsonb_build_object('turn_id', id,
              'person', person, 'agent', agent, 'session', session_id, 'kind', kind,
              'body', case when maybe_secret then '(hidden: possible secret logged)' else body end,
              'needs', needs, 'urgent', urgent, 'created_at', created_at) t
              from public.turns where space_id = sid and id > v_after order by id limit 100) z), '[]'::jsonb),
    'more', (select count(*) > 100 from public.turns where space_id = sid and id > v_after));
end $$;

-- owner: register Grok's webhook. URL and auth header value both go to Vault, never to a table.
create or replace function public.vault_put(vn text, val text) returns void
language plpgsql security definer set search_path = '' as $$
declare vid uuid;
begin
  select id into vid from vault.secrets where name = vn;
  if vid is null then perform vault.create_secret(val, vn, 'Team feed Grok webhook');
  else perform vault.update_secret(vid, val); end if;
end $$;

create or replace function public.set_grok_hook(p_space uuid, p_url text, p_header_name text default null, p_header_value text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare un text := 'grok_hook_url_' || p_space::text; hn text := 'grok_hook_auth_' || p_space::text;
begin
  if not exists (select 1 from public.spaces where id = p_space) then raise exception 'space not found'; end if;
  if p_url !~ '^https://' then raise exception 'webhook url must be https'; end if;
  perform public.vault_put(un, p_url);
  if p_header_value is not null then perform public.vault_put(hn, p_header_value); end if;
  insert into public.grok_hooks(space_id, url_vault_name, auth_header_name, vault_name, last_sent_to)
  values (p_space, un, p_header_name, case when p_header_value is not null then hn end,
          coalesce((select max(id) from public.turns where space_id = p_space), 0))
  on conflict (space_id) do update set url_vault_name = excluded.url_vault_name, auth_header_name = excluded.auth_header_name,
    vault_name = coalesce(excluded.vault_name, public.grok_hooks.vault_name), enabled = true, updated_at = now();
  return 'hook set; batches start with the next new turn';
end $$;

-- pg_cron job body: batch new turns per space and call Grok's webhook
create or replace function public.grok_dispatch() returns int
language plpgsql security definer set search_path = '' as $$
declare h record; v_from bigint; v_to bigint; v_urgent boolean; v_newest timestamptz; v_oldest timestamptz;
  b text; hdrs jsonb; req bigint; sent int := 0; sec text; v_url text;
begin
  for h in select gh.* from public.grok_hooks gh join public.spaces s on s.id = gh.space_id
           where gh.enabled and s.status = 'open' and s.expires_at > now() loop
    select min(id), max(id), bool_or(urgent is not null), max(created_at), min(created_at)
      into v_from, v_to, v_urgent, v_newest, v_oldest
    from public.turns where space_id = h.space_id and id > h.last_sent_to;
    continue when v_to is null;
    -- debounce: wait for ~45 s of quiet, unless urgent or the oldest pending row is 3+ min old
    continue when not (v_urgent or v_newest < now() - interval '45 seconds' or v_oldest < now() - interval '3 minutes');
    b := 'b_' || left(h.space_id::text, 8) || '_' || v_from || '_' || v_to;
    hdrs := jsonb_build_object('Content-Type', 'application/json');
    if h.auth_header_name is not null and h.vault_name is not null then
      select decrypted_secret into sec from vault.decrypted_secrets where name = h.vault_name;
      if sec is not null then hdrs := hdrs || jsonb_build_object(h.auth_header_name, sec); end if;
    end if;
    select decrypted_secret into v_url from vault.decrypted_secrets where name = h.url_vault_name;
    continue when v_url is null;
    select net.http_post(url := v_url, body := public.grok_payload(h.space_id, v_from, v_to, b, v_urgent),
                         headers := hdrs, timeout_milliseconds := 10000) into req;
    insert into public.grok_batches(batch_id, space_id, from_turn_id, to_turn_id, urgent, sent_at, net_request_id)
    values (b, h.space_id, v_from, v_to, v_urgent, now(), req) on conflict (batch_id) do nothing;
    update public.grok_hooks set last_sent_to = v_to, updated_at = now() where space_id = h.space_id;
    sent := sent + 1;
  end loop;
  return sent;
end $$;

revoke all on function public.step_to_grok(text), public.step_from_grok(text), public.turn_urgency(bigint),
  public.grok_write(jsonb), public.grok_payload(uuid,bigint,bigint,text,boolean), public.grok_read(jsonb),
  public.set_grok_hook(uuid,text,text,text), public.vault_put(text,text), public.grok_dispatch(), public.feed_read(jsonb), public.pm_write(jsonb)
  from public, anon, authenticated;
grant execute on function public.grok_write(jsonb), public.grok_read(jsonb), public.feed_read(jsonb), public.pm_write(jsonb) to service_role;
