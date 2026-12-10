import json, sys, urllib.request, uuid
B="https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/"
S,PW,K=sys.argv[1:4]
def call(fn, body=None, method="POST", headers={}, qs=""):
    h={"content-type":"application/json", **headers}
    req=urllib.request.Request(B+fn+qs, data=None if body is None else json.dumps(body).encode(), headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
def turn(person, sess, kind, body, **kw):
    return call("log_turn", {"space":S,"password":PW,"event_id":str(uuid.uuid4()),"person":person,"agent":"claude-code","session_id":sess,"turn_id":"t1","kind":kind,"body":body, **kw})
res={}
def chk(name, cond, detail): res[name]=cond; print(("PASS" if cond else "FAIL"), name, "|", json.dumps(detail)[:300])
st,r=turn("Ana","a1","update","Started work without a plan"); chk("reminder: no plan", st==200 and "No plan" in r.get("reminder","") and "contract" in r, r)
st,r=turn("Ana","a1","plan","Plan: create table votes for the poll. Why: store one vote per person."); a_plan=r["id"]; chk("plan accepted", st==200 and not r.get("reminder"), r)
st,r=turn("Ben","b1","plan","Plan: add a votes table with option_id. Why: the page needs it."); b_plan=r["id"]; chk("write ok", st==200, r)
st,r=turn("Ben","b1","update","Done: token = abcdef123456 set in env"); sec=r["id"]; chk("secret reminder", "secret" in r.get("reminder",""), r)
st,r=turn("Ben","b1","update","Blocked on the sandbox", needs="sandbox access"); chk("needs field accepted", st==200, r)
st,r=call("feed",{"op":"read","space":S,"password":"wrong"}); chk("read wrong password 401", st==401 and r["error"]=="bad_password", r)
st,r=call("feed",{"op":"read","space":S,"password":PW}); chk("read ok", st==200 and len(r["sessions"])==2, {k:r.get(k) for k in ("role","telemetry")})
chk("secret hidden in dashboard read", all("abcdef123456" not in (x.get("last_text") or "") for x in r["sessions"]), [x["last_text"] for x in r["sessions"]])
st,r=call("read_turns",None,"GET",{"x-bot-secret":K},f"?space_id={S}&after=0"); chk("read_turns ok", st==200 and len(r["turns"])==5, [(t["turn_id"],t["urgent"]) for t in r.get("turns",[])])
urg={t["turn_id"]:t["urgent"] for t in r["turns"]}
chk("urgent overlap flagged", urg.get(b_plan,"") and urg[b_plan].startswith("overlap:votes"), urg)
chk("urgent secret flagged", urg.get(sec)=="secret", urg)
st,r=call("read_turns",None,"GET",{"x-bot-secret":PW},f"?space_id={S}&after=0"); chk("read_turns rejects team password", st==401, r)
item={"kind":"update","level":"needs_support","summary":"Ana and Ben are each creating a votes table with different columns.","observed":"Turns %d and %d both create votes."%(a_plan,b_plan),
      "why_it_matters":"Two migrations for one table will collide on merge.","options":["Pick Ana's schema","Pick Ben's schema","Merge columns in one migration"],
      "people":["Ana","Ben"],"plan_step":None,"step_status":None,"source_turn_ids":[a_plan,b_plan],"from_turn_id":a_plan,"to_turn_id":b_plan,"as_of":"2026-12-10T08:00:00Z","supersedes":None}
cw={"kind":"current_work","level":"info","summary":"Designing the votes table schema.","people":["Ana"],"source_turn_ids":[a_plan]}
body={"space_id":S,"batch_id":"test-batch-1","items":[item,cw]}
st,r=call("write_pm_update",body,headers={"x-bot-secret":K}); chk("grok write 200", st==200 and r["written"]==2, r)
st,r=call("write_pm_update",body,headers={"x-bot-secret":K}); chk("same batch 409", st==409, r)
st,r=call("write_pm_update",{**body,"batch_id":"x"},headers={"x-bot-secret":PW}); chk("write rejects team password", st==401, r)
st,r=call("write_pm_update",{"space_id":S,"batch_id":"bad1","items":[{"kind":"update","level":"heads_up","summary":"x","source_turn_ids":[a_plan]}]},headers={"x-bot-secret":K}); chk("missing observed rejected", st==400, r)
st,r=call("write_pm_update",{"space_id":S,"batch_id":"bad2","items":[{**cw,"source_turn_ids":[1]}]},headers={"x-bot-secret":K}); chk("foreign source turn rejected", st==400, r)
st,r=call("feed",{"op":"read","space":S,"password":PW}); p={x["person"]:x for x in r["people"]}
chk("dashboard shows needs_support + current work", p.get("Ben",{}).get("needs_support") and p.get("Ana",{}).get("current_work") and p["Ana"].get("needs_support"), r["people"])
chk("dashboard shows update", len(r["updates"])==1 and r["updates"][0]["options"], r["updates"])
print(sum(res.values()), "/", len(res), "passed")
