# Simulated teammates

Three real, independent agent sessions build one small poll app and log to the demo space, so the dashboard and Grok react live. The people are simulated; the agents, the work and the log entries are real.

| Person | Agent | Starts | Works on |
|---|---|---|---|
| Mei | Codex (gpt-6.2-sol, medium) | at once | comments table in `db/004_comments.sql` |
| Arjun | Claude Code (Sonnet 5.5, medium) | after 30 s | comments on the page, with `db/005_poll_comments.sql` |
| Gabriel | Claude Code (Sonnet 5.5, medium) | after 60 s | results panel for the projector |

Mei and Arjun are each asked to store comments, so two different `comments` tables appear: the overlap Grok should catch. It is comments, not votes, because Grok already reported the votes overlap in this space and is told not to repeat itself. For the same reason, rehearse all three with `--offline`, and use `--only Gabriel` to rehearse live posting. Change people, tasks and timing in `teammates.json`.

## Once: save the space password
In Terminal on the iMac. It asks for the password, hides what you type, and saves it where only your user can read it:

```
mkdir -p ~/.teamfeed && chmod 700 ~/.teamfeed && read -rs "p?Space password: " && (umask 077; printf 'TEAMFEED_PASSWORD=%s\n' "$p" > ~/.teamfeed/demo.env); unset p
```

Run it again after the password is rotated.

## The demo, from a blank board
1. Clear the board: run `reset.sql` (moves the demo space's rows to a closed archive space; undo is at the bottom of the file).
2. `./start.sh --quick 30`: arms the launcher. It waits up to 3 hours.
3. Type **hackathon** on the connected dashboard. Backup, on the iMac: `node teammates.mjs cue`.

`--quick 30` replays the unedited entries of a real build (`replay.json`, recorded 10 Dec 2026, 72 seconds, sped up). No agents run, but Grok's replies are live. The plan note says it is a replay. In the 19:49 live rehearsal Grok first spoke 38 seconds after the cue, so at 30 seconds the build is done before Grok's first words. `--quick 30 --hold` keeps the clash open until Grok has spoken (45 seconds at most), then plays the fix: about 50 seconds in all.

`./start.sh --cue` is the same opening with real agents: one task each, then Arjun merges the work and runs the tests, in about 75 to 90 seconds. It needs `TEAMFEED_OWNER_KEY` in `demo.env` too, as does `--quick`, to write the objective and workstreams.

## Other commands
- `node teammates.mjs check`: tools, password and space. One read, no AI.
- `./start.sh`: the longer run, three tasks each, about 4 minutes. Add `--short` for the first task only.
- `node teammates.mjs status`: the latest lines. `./stop.sh`: close every session now.
- `--offline` runs without posting. `--offline --fake` tests the launcher with no AI at all.

## How it's kept safe
- Only the launcher reads the password. (The file is hidden from other users, not from the agents, which run as you. They aren't told about it, and the contract keeps them in their own folder.) Agents drop entries in their own folder and the launcher posts them, so Codex runs with its network off and Claude Code needs no `curl`. The launcher removes the password from any text before posting.
- If the feed refuses the password, the run stops at once, so it can't lock the space with repeated tries.
- Each agent works in its own copy of `starter/` under `~/.teamfeed/runs/`. Nothing is pushed or merged.
- API keys are removed from the agents' environment, so they use the subscription logins.
- These sessions start outside the Wren bridge, which allows 1 job per project and 2 at once.
