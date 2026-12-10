"""Demo driver. Usage:
  python3 demo.py SPACE PASSWORD OWNER_KEY reset     # fresh plan + 'before' state (cards show Working, no conflict yet)
  python3 demo.py SPACE PASSWORD OWNER_KEY conflict  # Arjun starts a second votes table -> urgent turn (real Grok picks it up)
  python3 demo.py SPACE PASSWORD OWNER_KEY fallback  # writes the scripted Grok conflict update (use if Grok is slow)
Every run uses fresh event ids, so it can be repeated. Secrets come from the command line, never from this file."""
import json, sys, time, urllib.request, datetime
BASE="https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/"
SPACE, PW, KEY, MODE = sys.argv[1:5]
RUN=str(int(time.time()))
def post(fn, body):
    req=urllib.request.Request(BASE+fn, data=json.dumps(body).encode(), headers={"content-type":"application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
n=[0]; ids={}
def turn(name, person, agent, sess, kind, body, **kw):
    n[0]+=1
    st,r=post("log_turn",{"space":SPACE,"password":PW,"event_id":f"demo-{RUN}-{n[0]}","person":person,"agent":agent,"session_id":sess,
        "turn_id":f"t{RUN}","kind":kind,"body":body,"client_ts":datetime.datetime.now(datetime.timezone.utc).isoformat(),**kw})
    if st!=200: print("log_turn failed", st, r); sys.exit(1)
    ids[name]=r["id"]; return r["id"]
def pm(body):
    st,r=post("feed",{"op":"pm","space":SPACE,"key":KEY,**body})
    if st!=200: print("pm write failed", st, r); sys.exit(1)
STEPS=[("write","Write path: log_turn endpoint","done"),("read","Gated read for dashboard and Grok","done"),
       ("dash","One-page dashboard","doing"),("votes","Demo app: team poll with votes table","doing"),
       ("grok","Grok Bot reads feed, writes updates","doing"),("pitch","Demo script and recorded fallback","doing")]
def plan(votes_status="doing", note="Plan set at kickoff."):
    pm({"plan":{"objective":"Ship a live team-feed demo for the Supabase Buildathon: agents log to Supabase, Grok keeps the team aligned on one page.",
        "note":note,"steps":[{"key":k,"title":t,"status":(votes_status if k=="votes" else s)} for k,t,s in STEPS]}})

if MODE=="reset":
    plan()
    turn("g1","Gabriel","claude-code","gab-ui","prompt","Polish the dashboard for the projector.")
    turn("g2","Gabriel","claude-code","gab-ui","plan","Plan: bigger type, calmer callouts. Why: it gets read from the back of the room.")
    turn("g3","Gabriel","claude-code","gab-ui","update","Raised the base font to 14px because 9px labels were unreadable at 1280x720.")
    turn("m1","Mei","codex","mei-1","prompt","Design the schema for the team poll.")
    turn("m2","Mei","codex","mei-1","plan","Plan: create table votes (id, poll_id, voter, choice) with unique (poll_id, voter). Why: one vote per person.")
    turn("m3","Mei","codex","mei-1","update","Drafted 002_votes.sql with RLS, because voters should only see their own row until the poll closes.")
    turn("a1","Arjun","claude-code","arjun-1","prompt","Wire the vote button on the poll page.")
    turn("a2","Arjun","claude-code","arjun-1","plan","Plan: build the button and the results bar first. Why: the page is the visible part of the demo.")
    turn("s1","Sam","chatgpt","sam-1","prompt","Write the 90-second demo script.")
    turn("s2","Sam","chatgpt","sam-1","plan","Plan: open on the conflict being caught, then the plan lane. Why: that's what Slack plus GitHub would miss.")
    pm({"people":[
      {"person":"Gabriel","current_work":"Polishing the dashboard for the projector: larger type and calmer callouts.","turn_ids":[ids["g2"],ids["g3"]]},
      {"person":"Mei","current_work":"Designing the votes table in 002_votes.sql, with RLS per voter.","turn_ids":[ids["m2"],ids["m3"]]},
      {"person":"Arjun","current_work":"Building the vote button and results bar on the poll page.","turn_ids":[ids["a2"]]},
      {"person":"Sam","current_work":"Drafting the 90-second demo script around the conflict moment.","turn_ids":[ids["s2"]]}]})
    pm({"update":{"kind":"update","level":"info","summary":"All four sessions have a plan logged. The poll step has schema and page work running in parallel.","people":[],"turn_ids":[ids["m2"],ids["a2"]]}})
    print("reset ok", ids)
elif MODE=="conflict":
    i=turn("a3","Arjun","claude-code","arjun-1","update","Writing 003_poll_votes.sql to create table votes (poll_id, user_id, option_id), because none exists on main yet.")
    print("conflict turn", i, "-> urgent flag set; Grok is called on the next minute tick")
elif MODE=="fallback":
    st,r=post("feed",{"op":"read","space":SPACE,"password":PW,"full":True})
    pm({"update":{"kind":"update","level":"needs_support","summary":"Two votes table designs are in progress with different columns. Agreeing on one before either migration merges avoids a collision.",
        "observed":"Mei's 002_votes.sql and Arjun's 003_poll_votes.sql each create a votes table.","why_it_matters":"Both target the same table name, so the second migration to merge will fail or overwrite the first.",
        "options":["Keep 002_votes.sql and adapt the page to it","Merge both column sets in one migration","Rename one table if they serve different purposes"],"people":["Mei","Arjun"],"turn_ids":[]}})
    plan("at_risk","Poll step at risk: two schemas for the same table are in progress.")
    pm({"people":[{"person":"Arjun","current_work":"Wiring votes into 003_poll_votes.sql, which also creates a votes table.","needs_support":"Two votes table designs are in progress. A short sync with Mei could settle one schema."},
                  {"person":"Mei","current_work":"Designing the votes table in 002_votes.sql, with RLS per voter.","needs_support":"Two votes table designs are in progress. A short sync with Arjun could settle one schema."}]})
    print("fallback written")
