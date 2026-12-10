# log_turn endpoint (space password gate)

Supabase project: `bckwrufqtzolfrtgottg`. Edge Function `log_turn`, version 3, built 10 Dec 2026.

## Endpoint

`POST https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/log_turn`

No Supabase key or auth header needed. Send `Content-Type: application/json`.

```json
{
  "space": "<space id>",
  "password": "<space password>",
  "event_id": "<unique per write, e.g. person-session-turn-kind-n>",
  "person": "Gabriel",
  "agent": "claude-code",
  "agent_version": "2.x (optional)",
  "session_id": "<agent session id>",
  "turn_id": "<turn id>",
  "kind": "prompt | plan | update | reply",
  "body": "<= 4000 characters",
  "client_ts": "2026-12-10T07:10:00Z (optional, ISO 8601)"
}
```

curl example:

```bash
curl -s -X POST https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/log_turn \
  -H 'content-type: application/json' \
  -d '{"space":"SPACE_ID","password":"PASSWORD","event_id":"gabriel-s1-t1-plan-1","person":"Gabriel","agent":"claude-code","session_id":"s1","turn_id":"t1","kind":"plan","body":"First plan","client_ts":"2026-12-10T07:10:00Z"}'
```

## Responses

| HTTP | body | meaning |
|---|---|---|
| 200 | `{"ok":true,"id":123,"duplicate":false}` | written |
| 200 | `{"ok":true,"id":null,"duplicate":true}` | event_id already stored; safe to retry |
| 401 | `error: bad_password` / `unknown_space` | wrong password or space id |
| 403 | `error: closed` / `expired` | owner closed it, or the time window ran out |
| 413 | `error: too_big` | body over 4000 chars (or request over 20 KB) |
| 429 | `error: rate_limited` | over 30 writes/min per session, or 20 bad passwords/10 min per space |
| 400 | `bad_kind`, `missing_or_bad_field`, `bad_json` | fix the payload |

## Owner controls (run in Supabase SQL editor)

```sql
-- create: returns space_id, password (shown once), expires_at
select * from public.create_space('Team name', 'Gabriel', interval '4 hours');
-- close: everything is cut off at once
select public.close_space('SPACE_ID');
-- reopen: NEW password, old one is dead
select * from public.reopen_space('SPACE_ID', interval '24 hours');
```

Durations: anything above 0 and up to 30 days. Only bcrypt hashes are stored. These functions are not callable with the anon key.

## Telemetry (`public.events`)

One row per attempt: time, space, session, person, agent, agent_version, kind, outcome (accepted / rejected / error), reason, http_status, total_ms (function time), db_ms (gate + insert inside Postgres), client_lag_ms (server receive minus client_ts), payload_bytes, fn_version. No passwords, no bodies, no IPs. No anon access. Rows older than 30 days are pruned automatically.

```sql
-- failure rate by reason, last 24h
select coalesce(reason,'ok') reason, http_status, count(*),
       round(100.0*count(*)/sum(count(*)) over (),1) pct
from public.events where created_at > now() - interval '24 hours'
group by 1,2 order by 3 desc;

-- p50 / p95 latency of accepted writes, last 24h
select count(*),
  percentile_cont(0.5)  within group (order by total_ms) p50_total_ms,
  percentile_cont(0.95) within group (order by total_ms) p95_total_ms,
  percentile_cont(0.5)  within group (order by db_ms)    p50_db_ms,
  percentile_cont(0.95) within group (order by db_ms)    p95_db_ms,
  percentile_cont(0.5)  within group (order by client_lag_ms) p50_client_lag_ms
from public.events where outcome='accepted' and created_at > now() - interval '24 hours';

-- by agent
select agent, agent_version, count(*), count(*) filter (where outcome<>'accepted') failed,
  percentile_cont(0.95) within group (order by total_ms) p95_total_ms
from public.events where created_at > now() - interval '24 hours' group by 1,2 order by 3 desc;

-- function errors
select created_at, reason, http_status, fn_version from public.events where outcome='error' order by id desc limit 20;

-- per-session summary (first/last write, rows by kind, plan before work?)
select * from public.session_summary order by last_write desc;
```
