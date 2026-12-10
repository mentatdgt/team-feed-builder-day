# Grok Bot setup and answers to Lauren's confirm list (10 Dec 2026)

## Placeholder values (demo space)
- SPACE_NAME: Demo: Buildathon team
- SPACE_ID: <SPACE_ID>
- WRITE_PM_UPDATE_URL: https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/write_pm_update
- READ_URL: https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/read_turns  (GET ?space_id=...&after=<turn_id>)
- AUTH_HEADER_NAME: x-bot-secret
- BOT_SECRET_ENV_NAME: TEAMFEED_BOT_SECRET  (value: run `select public.new_pm_key('<space id>');` in the SQL editor; shown once; bot-only, cannot act as owner)

## Gabriel's steps
1. Bot secret: run the new_pm_key line above and paste into the bot's TEAMFEED_BOT_SECRET card. This key can only read and write as Grok. Your owner key is separate: `select public.new_owner_key('<space id>');`.
2. Webhook auth: Supabase > Integrations > Vault > Add secret. Name `grok_hook_auth_<space id>`, value `Bearer <routine key>`.
3. Tell Claude "done"; Claude runs `select public.set_grok_hook('<space id>', '<cursor.sh webhook url>', 'Authorization');` (URL goes to Vault too).
Off switch: `select cron.unschedule('grok-dispatch');` or `update public.grok_hooks set enabled=false;`

## Answers to Lauren's confirm list
1. Urgent with plain rules: yes. log_turn sets turns.urgent to `secret`, `blocker` (a `needs` field or words like blocked/stuck/need help), or `overlap:<name>` (another session in the last 90 min named the same table or file). pg_cron + pg_net call the webhook: yes, tested end to end (200 with the auth header).
2. Payload carries the rows (up to 50 turns, bodies capped at 2,000 chars, `body_truncated` flag). `more: true` means fetch the rest from READ_URL.
3. `turn_id` in the payload is the monotonic bigint row id (turns.id). The agent's own text turn id is not sent.
4. Deadline = space `expires_at`; timezone stored per space (default Asia/Singapore).
5. Plan steps have stable text ids (`plan_step`, e.g. "votes"). Owner overrides are stored on the step (`owner_override` in the payload); Grok's status is kept separately.
6. Each person has a display name (the `person` field agents log).
7. Decision log lives in pm_updates as kind=decision (no separate table).
8. Batch size: 50 turns + last 10 updates + 20 decisions, well under typical limits.

## Server-side rules Grok should expect
- 409 already_written when a batch_id was written before (treat as success).
- 400 with a machine code in `error`, a human `detail` and the 1-based `item` index. Codes: bad_kind, bad_level, bad_summary, missing_field, too_many_options, missing_citation, unknown_turn, bad_field, items_must_be_1_to_30, missing_batch_id, batch_not_in_this_space. Auth: 401 bad_password; 403 closed/expired; 409 already_written.
- Output budget enforced: a non-needs_support `update` within 5 min of the last one is skipped (listed in `skipped`, not an error).
- step_status mapping: not_started/in_progress/done/at_risk <-> dashboard todo/doing/done/at risk.
- Timing: cron every 60 s; a batch goes after 60 s of quiet (so about 60-120 s after a burst), on the next tick if urgent, and never waits more than ~3 min. One wake per batch, not per tick.
