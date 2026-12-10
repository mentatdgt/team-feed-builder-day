import json, sys, time, urllib.request, datetime
BASE="https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/"
SPACE, PW, KEY = sys.argv[1], sys.argv[2], sys.argv[3]
def post(fn, body):
    req=urllib.request.Request(BASE+fn, data=json.dumps(body).encode(), headers={"content-type":"application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
n=[0]
def turn(person, agent, sess, tid, kind, body):
    n[0]+=1
    st, r = post("log_turn", {"space":SPACE,"password":PW,"event_id":f"demo-{person}-{sess}-{tid}-{kind}-{n[0]}","person":person,"agent":agent,
        "session_id":sess,"turn_id":tid,"kind":kind,"body":body,"client_ts":datetime.datetime.now(datetime.timezone.utc).isoformat()})
    print(st, r.get("id"), r.get("reminder") or r.get("error") or "", "|", person, sess, kind); return r.get("id")
def pm(body):
    st, r = post("feed", {"op":"pm","space":SPACE,"key":KEY, **body}); print("pm", st, r); return r

pm({"plan":{"objective":"Ship a live team-feed demo for the Supabase Buildathon: agents log to Supabase, Grok keeps the team aligned on one page.",
  "note":"Initial plan from kickoff.",
  "steps":[{"key":"write","title":"Write path: log_turn endpoint","status":"done"},
           {"key":"read","title":"Gated read for dashboard and Grok","status":"doing"},
           {"key":"dash","title":"One-page dashboard","status":"doing"},
           {"key":"votes","title":"Demo app: team poll with votes table","status":"todo"},
           {"key":"grok","title":"Grok Bot reads feed, writes updates","status":"todo"},
           {"key":"pitch","title":"Demo script and recorded fallback","status":"todo"}]}})

g1=turn("Gabriel","claude-code","gab-api","t1","prompt","Build the gated read Edge Function for the dashboard.")
g2=turn("Gabriel","claude-code","gab-api","t1","plan","Plan: one 'feed' function, password checked in Postgres, no keys in the browser. Why: same gate as log_turn, one place to audit.")
g3=turn("Gabriel","claude-code","gab-api","t1","update","Read function deployed; returns sessions, plan and Grok updates. Chose polling every 5s over Realtime because Realtime would need a client key.")
g4=turn("Gabriel","claude-code","gab-ui","t1","prompt","Lay out the one-page dashboard: people left, plan and Grok right.")
g5=turn("Gabriel","claude-code","gab-ui","t1","plan","Plan: CSS grid, two lanes, no scroll at 1280x800. Why: the team should read it at a glance.")
m1=turn("Mei","codex","mei-1","t1","prompt","Design the schema for the team poll feature.")
m2=turn("Mei","codex","mei-1","t1","plan","Plan: create a votes table (id, poll_id, voter, choice, created_at) with a unique (poll_id, voter). Why: one vote per person.")
m3=turn("Mei","codex","mei-1","t1","update","Drafted migration 002_votes.sql with the votes table and an RLS policy, because voters must only see their own row until the poll closes.")
a1=turn("Arjun","claude-code","arjun-1","t1","prompt","Add voting to the poll page.")
a2=turn("Arjun","claude-code","arjun-1","t1","plan","Plan: add a votes table (poll_id, user_id, option_id) and wire the vote button. Why: page needs somewhere to store votes.")
a3=turn("Arjun","claude-code","arjun-1","t1","update","Writing migration 003_poll_votes.sql creating table votes, because none exists on main yet.")
s1=turn("Sam","chatgpt","sam-1","t1","prompt","Write the 90-second demo script.")
s2=turn("Sam","chatgpt","sam-1","t1","plan","Plan: open on the conflict being caught, then show the plan lane. Why: that is the moment Slack plus GitHub would miss.")
s3=turn("Sam","chatgpt","sam-1","t1","update","Stuck: not sure how to record a fallback video of the live page without exposing the space password in the URL.")

pm({"people":[
  {"person":"Gabriel","assessment":"Read path is live and the dashboard layout is underway in a second session. On track for the read and dashboard steps.","turn_ids":[g3,g5]},
  {"person":"Mei","assessment":"Designing the votes table for the poll. Worth syncing with Arjun before merging, since he is creating the same table.","turn_ids":[m2,m3]},
  {"person":"Arjun","assessment":"Wiring voting on the poll page. His migration also creates a votes table, with different columns from Mei's.","needs_support":"Arjun and Mei are both designing a votes table. A 2-minute sync could pick one schema before either migration lands.","turn_ids":[a2,a3,m2]},
  {"person":"Sam","assessment":"Drafting the demo script around the conflict moment.","needs_support":"Sam may want help recording the fallback without showing the password. Gabriel may know how the page stores it.","turn_ids":[s3]}]})
pm({"update":{"level":"info","summary":"Write path is done and the gated read is live, so the dashboard can show real data.","people":["Gabriel"],"turn_ids":[g3]}})
pm({"update":{"level":"heads_up","summary":"The poll step has two people on it. Mei is designing the schema while Arjun wires the page, which fits if they share one schema.","people":["Mei","Arjun"],"turn_ids":[m1,a1]}})
pm({"update":{"level":"needs_support","summary":"Mei and Arjun are each creating a votes table with different columns (002_votes.sql and 003_poll_votes.sql). Suggest they agree on one schema before either migration is merged.","people":["Mei","Arjun"],"turn_ids":[m2,m3,a2,a3]},
    "plan":{"steps":[{"key":"write","title":"Write path: log_turn endpoint","status":"done"},
           {"key":"read","title":"Gated read for dashboard and Grok","status":"done"},
           {"key":"dash","title":"One-page dashboard","status":"doing"},
           {"key":"votes","title":"Demo app: team poll with votes table","status":"at_risk"},
           {"key":"grok","title":"Grok Bot reads feed, writes updates","status":"todo"},
           {"key":"pitch","title":"Demo script and recorded fallback","status":"doing"}],
      "note":"Read step marked done. Poll step at risk because two schemas for the same table are in progress."}})
