# Codex review, 10 Dec 2026 (gpt-6.2-sol, high, offline, commit bde4497)
13 findings: 5 High, 7 Medium, 1 Low. Status as of 4:45 PM SGT.

| # | Sev | Finding | Status |
|---|---|---|---|
| 1 | High | Bot key could act as owner (pm_write trusted `actor`) | Fixed: separate owner key (new_owner_key); role derived server-side; bot key read/batch-write only |
| 2 | High | Webhook counted as delivered when queued; no retry | Fixed: dispatcher retries failed/timed-out deliveries with the same batch_id, up to 3 attempts |
| 3 | High | Cursor skipped turns past the first 50 | Fixed: batches are exact 50-turn ranges; the rest go next tick |
| 4 | High | Retries could double-write; batch completion matched batch_id only | Fixed: per-space advisory lock, batch must belong to the space, zero-write completion recorded, 409 on repeat |
| 5 | High | `needs` text reached Grok on secret-flagged rows | Fixed: needs redacted in payload and read_turns |
| 6 | Med | log_turn_v2 grants unresolved | Verified live: no public function executable by anon/authenticated; explicit revokes added; null hash fails closed |
| 7 | Med | 20 bad passwords lock out the whole space | Open (after demo): per-source limits |
| 8 | Med | Cron/extension setup not in SQL snapshot | Doc gap: live has pg_net, pg_cron, job grok-dispatch (every minute) |
| 9 | Med | SQL error text returned to callers | Open (after demo) |
| 10 | Med | Bot-supplied turn range unchecked; late callbacks can overwrite | Partly: range checked via registered batch for completion; ordering open |
| 11 | Med | Overlap detection is fuzzy | Accepted for v0.1 (hints only) |
| 12 | Med | Person name like `__proto__` breaks dashboard | Fixed: prototype-free map |
| 13 | Low | Bad client_ts could abort logging | Fixed: safe_ts() |
| extra | - | event_id unique across spaces, not per space | Open (needs constraint change, after demo) |
| extra | - | Duplicate cited ids rejected a batch | Fixed: deduped |
