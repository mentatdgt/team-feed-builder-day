# Poll app

A tiny poll app for the team demo. Plain Node, no packages.

- `server.mjs`: HTTP server. `createApp(db)` returns the request handler; `openDb()` opens SQLite and runs every file in `db/` in name order.
- `db/`: migrations. Numbers are handed out so file names never clash: 002 and 003 are the votes work, still on its own branch; then Mei 004, Arjun 005, Gabriel 006.
- `public/`: the page.
- `test/`: run with `node --test`.

Everyone works in their own copy and merges to main at the end.
