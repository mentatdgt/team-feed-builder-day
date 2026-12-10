# Team Feed

One page that shows what a team and their AI agents are doing, kept current by an AI project manager.

Landing page and 74-second explainer: https://team-feed-site.vercel.app

Each person adds one short prompt to their agent (Claude Code, Codex). On each turn the agent logs the key points to Supabase: the prompt, the plan, updates with the reason, and decisions, not the full output. An always-on Grok bot reads every update, keeps one page current, flags clashes early and suggests handoffs.

Built for Supabase Builder Day, Singapore, 10 December 2026.

Note on timing: the groundwork (Supabase tables, log_turn function and the agent contract) was prototyped earlier the same day in a private repo. This repository packages the build for Builder Day as one fresh commit.

## Repository

- `site/`: the landing page (static, deployed on Vercel).
- `dashboard/`: the live team page (single HTML file; needs a space id and team password).
- `supabase/`: SQL (tables, password gate, Grok batcher) and Edge Functions (`feed`, `read_turns`, `write_pm_update`).
- `docs/`: kickoff prompt for agents, Grok setup and contract, demo runbook.
- `scripts/`: demo drivers; `scripts/teammates/` runs simulated teammates for the demo.
- `video/`: explainer source (scripted camera over the real dashboard) and architecture diagram.

No passwords, keys or tokens are committed. Scripts take them as arguments or environment variables.

## Build notes

Supabase project bckwrufqtzolfrtgottg. SQL applied in order 01, 02, 03 (02 also enables pg_net and pg_cron; 03 ends with cron.schedule('grok-dispatch','30 seconds', ...)).
Small live patches after 03: turn_urgency also matches "<name> table" and uses word-boundary regex; set_grok_hook picks up a Vault secret added via the dashboard UI; grok_payload truncates bodies to 2000 chars; grok_dispatch quiet window 60 s.
Pre-existing (not in this bundle): spaces, turns, events tables; create_space/close_space/reopen_space; log_turn Edge Function (calls log_turn_v2).
Edge Functions (verify_jwt off; auth is done in SQL): feed (dashboard read + owner writes), write_pm_update (Grok write, header x-bot-secret), read_turns (Grok read).
Dashboard: single HTML file polling feed every 5 s.

## Layout
- supabase/sql: 01 tables and gate, 02 Grok schema (enables pg_net, pg_cron), 03 Grok functions. Later live patches noted above.
- supabase/functions: feed, write_pm_update, read_turns (log_turn predates this repo; see docs/log_turn-endpoint.md).
- dashboard/index.html: open locally, enter space id + password.
- docs: kickoff block, Grok setup values, Grok contract v0.2.
- scripts: seed.py / plumb.py take space id, password and bot secret as arguments (no secrets in the repo).
- tests: Playwright screenshot/no-scroll checks (SPACE, PW env vars).
No passwords, keys or tokens are committed.

## Demo cue and Grok timing (10 Dec, evening)
- Dashboard starts blank and animates people, the objective and plan steps in. With the page connected and nothing focused, typing `hackathon` sends one kickoff log_turn as Gabriel (team password from the page) and polls every 1.5 s for 3 minutes.
- Batcher cron runs every 10 s. Urgent turns go straight to Grok; normal turns wait for 60 s of quiet (max 3 min).
- Demo fast mode per space: `select public.set_grok_demo_mode('<space>', true|false);` (on: 10 s quiet, 30 s max wait, commentary every 15 s, no stacking while Grok is answering).
- pm_updates.bullets (max 4). PM bot prompt addition: docs/pm-bot-commentary-addition.md.
- Live SQL patches after supabase/sql/03 (bullets, demo mode, error codes, pm status) are in the Supabase migration history, not yet re-snapshotted here.
