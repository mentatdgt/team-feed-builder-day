# 30-second explainer video

`director.html` wraps the real dashboard (`dashboard/index.html`) in a camera rig with captions,
title and end cards. The dashboard's `fetch` is replaced by a scripted feed (`window.__feed` in
`director.html`), so recording needs no network, passwords or keys.

    node video/record.js out.mp4 dark    # or light

Output: 1920×1080, 30 fps, 30 s, H.264. Story: join → plan → Grok narrates → `comments` table
clash → Grok flags it with a fix → team ships. Edit `SHOTS` (zooms) and `CAPS` (captions) in
`director.html` to retime. Latest render: `docs/demo/team-feed-30s-dark.mp4`.
