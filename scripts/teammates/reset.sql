-- Blank the demo space without deleting anything: its rows move to a new, closed archive space.
-- The space id, password, keys and Grok hook stay as they are. Returns the archive id.
with s as (select '50e9b60c-f46c-41ef-96cc-3ab4f2a5dc83'::uuid as demo),
a as (insert into public.spaces (name, owner, status, expires_at, password_hash)
      select 'Archive: demo rows before ' || to_char(now() at time zone 'Asia/Singapore', 'DD Mon HH24:MI'), 'Gabriel', 'closed', now(),
             extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf', 8)) returning id),
t as (update public.turns        x set space_id = a.id from a, s where x.space_id = s.demo returning 1),
u as (update public.pm_updates   x set space_id = a.id from a, s where x.space_id = s.demo returning 1),
n as (update public.person_notes x set space_id = a.id from a, s where x.space_id = s.demo returning 1),
p as (update public.space_plans  x set space_id = a.id from a, s where x.space_id = s.demo returning 1),
q as (update public.plan_steps   x set space_id = a.id from a, s where x.space_id = s.demo returning 1),
b as (update public.grok_batches x set space_id = a.id from a, s where x.space_id = s.demo returning 1),
e as (update public.events       x set space_id = a.id from a, s where x.space_id = s.demo returning 1)
select (select id from a) as archive_id, (select count(*) from t) as turns, (select count(*) from u) as updates, (select count(*) from n) as people,
       (select count(*) from q) as steps, (select count(*) from b) as batches, (select count(*) from e) as events;

-- Undo: blank the board again if needed, then move one archive back by running the seven updates with
--   set space_id = '50e9b60c-f46c-41ef-96cc-3ab4f2a5dc83' where space_id = '<archive_id>'
