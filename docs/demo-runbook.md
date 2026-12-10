# Demo runbook: Team Feed (one page)

Hackathon start 6:00 PM SGT. Everything below takes about 15 minutes at the laptop. Never show a password or key on the projector: connect the dashboard and run commands **before** you share the screen.

## A. At the laptop (5:40-5:55 PM)
1. **Bot secret.** In the Supabase SQL editor run `select public.new_pm_key('<SPACE_ID>');`. Paste the value into Grok's TEAMFEED_BOT_SECRET card. This retires the temporary key Claude used. Then run `select public.new_owner_key('<SPACE_ID>');` for **your owner key**, and keep it in a password manager. You use it with `demo.py` and in the dashboard's optional "Owner key" field. The bot secret can't act as owner.
2. **Webhook key.** In Supabase, go to Integrations, then Vault, then Add secret. Name: `grok_hook_auth_<SPACE_ID>`. Value: `Bearer <routine key>`. Then tell Claude "done". Claude points the batcher at Grok's URL. Or run it yourself: `select public.set_grok_hook('<SPACE_ID>', '<cursor.sh webhook url>', 'Authorization');`
3. **Demo password.** Ask Claude for it privately, or rotate it: `select * from public.reopen_space('<SPACE_ID>', interval '7 days');`
4. **Dashboard.** Open `dashboard/index.html` from the repo (or project files) in Chrome. Enter the space id and password, and check that the pill says Live. Press Cmd+Ctrl+F for full screen.
5. **Dry run (about 3 minutes).** Get the scripts with `git clone https://github.com/mentatdgt/team-feed`, then in `scripts/`:
   `python3 demo.py SPACE PW OWNER_KEY reset`, then `python3 demo.py SPACE PW OWNER_KEY conflict`. Grok should post a Needs support update within about 1-2 minutes. If it does, run `reset` again. If it doesn't, see section C.

## B. The demo (about 90 seconds)
1. **Set the scene (20 s).** Four people, four different agents (Claude Code, Codex, ChatGPT), one goal. Each agent logs turn by turn: prompt, a plan with a why, updates with a because, and a reply. Point at a person card, the plan lane and the objective.
2. **Trigger the conflict (10 s).** Run `demo.py ... conflict`, or have a real agent log it: Arjun starts a second `votes` table. Say: "Supabase flags this as urgent with plain rules, no AI, because two sessions named the same table."
3. **While Grok thinks (30-60 s).** Point out the decision log (the "because" lines), "last heard" rather than idle timers, and that there are no rankings or scores. Say that Grok is woken in batches, so a busy team costs one run a minute, not one per message.
4. **The catch (20 s).** Grok's update lands: Needs support, with Seen, Why it matters and three options, and the poll step turns At risk. Say: "Slack plus GitHub would have shown two green PRs. This caught it before either merged."
5. **Close (10 s).** No Supabase keys in any client, a password-gated space, and the owner can close it instantly (`select public.close_space('<id>');`). Don't do this live.

## C. If something goes wrong
- **Grok is slow (more than 90 s):** run `demo.py ... fallback`. It writes the same update Grok would. Use it only if Grok hasn't posted, or you'll get two updates. Last resort: play `demo/conflict-caught.mp4`.
- **Dashboard shows Reconnecting:** the Wi-Fi dropped. It keeps the last data, so carry on talking, or use the recording.
- **Grok out of usage, or the webhook is broken:** pause it with `update public.grok_hooks set enabled=false;` and use the fallback.
- **Stop all Grok wakes:** `select cron.unschedule('grok-dispatch');`

## What's cut (agreed)
ChatGPT and Claude chat connectors, latency and error telemetry. The owner override UI exists but isn't needed for the demo.
