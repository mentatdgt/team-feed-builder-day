// Usage: node shot.mjs            (mocked checks + wrong-password check against the live API)
//        SPACE=... PW=... KEY=... node shot.mjs   (also runs the live sections when PW is the real password)
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";

// The space id is not a secret; without a real PW the live sections are skipped automatically.
const SPACE = process.env.SPACE;
const PW = process.env.PW || "not-the-password";
const KEY = process.env.KEY || "";
const FILE = "/home/user/feed/dashboard/index.html";
const PAGE = "file://" + FILE;
const API = "https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/feed";
const OUT = process.env.OUT || "/home/user/feed/tests/out";
const MORE = OUT + "/more";
mkdirSync(MORE, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
let failed = 0, passed = 0;
const ok = (cond, msg) => { console.log((cond ? "PASS " : "FAIL ") + msg); if (cond) passed++; else failed++; };
const frag = (o) => "#" + new URLSearchParams(o).toString();
const APP = "#app:not(.hidden) #headline";

async function newPage(vp, opts = {}) {
  const ctx = await browser.newContext({ viewport: vp, colorScheme: opts.dark ? "dark" : "light", deviceScaleFactor: opts.dsf || 1,
    reducedMotion: opts.reducedMotion || "no-preference" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/ERR_FAILED/.test(m.text())) errors.push(m.text()); });
  return { ctx, page, errors };
}
async function noScroll(page) {
  return page.evaluate(() => ({ sh: document.scrollingElement.scrollHeight, ih: innerHeight, sw: document.scrollingElement.scrollWidth, iw: innerWidth }));
}
const fulfill = (r, body) => r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });

// 0. Source check: the page never renders HTML strings (feed text is untrusted).
{
  const src = readFileSync(FILE, "utf8");
  const js = src.split("<script>")[1] || "";
  ok(!/\.(innerHTML|outerHTML)\s*\+?=|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser/.test(js), "source: no innerHTML/outerHTML/insertAdjacentHTML/document.write in the script");
  ok(!/fonts\.googleapis|<link[^>]+stylesheet/.test(src), "source: system font only, no external stylesheet");
}

// 1. Can we reach the live space with this password? If not, skip the live sections.
let LIVE = false, REACH = false;
{
  const { ctx, page } = await newPage({ width: 1280, height: 800 });
  await page.goto(PAGE + frag({ space: SPACE, pw: PW }));
  await page.waitForSelector(APP + ", #connect-error:not(.hidden)", { timeout: 20000 }).catch(() => {});
  LIVE = await page.locator(APP).count() > 0;
  REACH = LIVE || /password doesn't match/i.test(await page.textContent("#connect-error").catch(() => ""));
  console.log(`INFO live API: ${LIVE ? "connected" : REACH ? "reachable, password rejected -> live sections skipped" : "unreachable -> live sections skipped"}`);
  await ctx.close();
}

// 2. Real data at several sizes (only with the real password)
for (const [w, hgt] of LIVE ? [[1280, 720], [1280, 800], [1440, 900], [1512, 732], [1920, 1080]] : []) {
  for (const dark of [false, true]) {
    const { ctx, page, errors } = await newPage({ width: w, height: hgt }, { dark });
    await page.goto(PAGE + frag({ space: SPACE, pw: PW }));
    await page.waitForSelector(APP);
    await page.waitForFunction(() => document.querySelector("#live-text").textContent === "Live");
    const name = `${w}x${hgt}${dark ? "-dark" : ""}`;
    await page.screenshot({ path: `${MORE}/live-${name}.png` });
    const m = await noScroll(page);
    ok(m.sh <= m.ih && m.sw <= m.iw, `live ${name} no page scroll (${m.sh}/${m.ih}, ${m.sw}/${m.iw})`);
    if (!dark && w === 1280 && hgt === 800) {
      ok(!page.url().includes("#"), "fragment removed from URL: " + page.url());
      ok(!(await page.content()).includes(PW), "password not present in DOM");
      ok(!!(await page.evaluate(() => sessionStorage.getItem("teamfeed.creds"))), "creds kept in sessionStorage");
      await page.reload();
      await page.waitForSelector(APP);
      ok(true, "reload reconnects from sessionStorage");
      await page.route(API, (r) => r.abort());
      await page.waitForFunction(() => /^Reconnecting · data from /.test(document.querySelector("#live-text").textContent), null, { timeout: 30000 });
      ok(await page.locator("#people .prow").count() > 0, "network failure keeps last data");
      await page.unroute(API);
      await page.waitForFunction(() => document.querySelector("#live-text").textContent === "Live", null, { timeout: 40000 });
      ok(true, "recovers to Live after network returns");
      await page.click("#disconnect");
      ok(await page.locator("#connect-form").isVisible(), "disconnect shows connect form");
      ok(await page.evaluate(() => sessionStorage.getItem("teamfeed.creds")) === null, "disconnect clears creds");
    }
    ok(errors.length === 0, `live ${name} no console errors ${errors.join(" | ")}`);
    await ctx.close();
  }
}

// 3. Wrong password and unknown space (needs the live API to be reachable)
if (REACH) {
  const { ctx, page } = await newPage({ width: 1280, height: 800 });
  await page.goto(PAGE + frag({ space: SPACE, pw: "wrong-password" }));
  await page.waitForSelector("#connect-error:not(.hidden)");
  const msg = await page.textContent("#connect-error");
  ok(/password doesn't match/i.test(msg), "wrong password message: " + msg);
  ok((await page.inputValue("#f-space")) === SPACE, "space id prefilled after bad password");
  ok(!page.url().includes("#"), "fragment stripped after bad password");
  ok(await page.evaluate(() => sessionStorage.getItem("teamfeed.creds")) === null, "bad password leaves no creds in sessionStorage");
  await page.screenshot({ path: `${MORE}/wrong-password.png` });
  await page.fill("#f-space", "00000000-0000-0000-0000-000000000000");
  await page.fill("#f-pw", "x");
  await page.click("#connect-btn");
  await page.waitForFunction(() => /No space/.test(document.querySelector("#connect-error").textContent));
  ok(true, "unknown space message");
  if (LIVE) {
    await page.fill("#f-space", SPACE); await page.fill("#f-pw", PW); await page.click("#connect-btn");
    await page.waitForSelector(APP);
    ok(true, "form connect works");
  }
  await ctx.close();
} else console.log("INFO live API unreachable: wrong-password check skipped");

// 4. Mocked data
const iso = (minAgo) => new Date(Date.now() - minAgo * 60000).toISOString();
const XSS = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>`;
const HEADLINE = "Everything on track! Key to prove plumbing in next 30 mins.";
const PM_IDLE = () => ({ connected: true, working: false, working_since: null, last_write: iso(6) });
const mock = (status, pm = PM_IDLE()) => ({
  ok: true, now: new Date().toISOString(), role: "owner", pm,
  space: { id: SPACE, name: "Mock: Demo day " + XSS, owner: "Gabriel", status, expires_at: status === "closed" ? iso(20) : iso(-60 * 26), timezone: "Asia/Singapore" },
  telemetry: { people: 4, sessions: 8, last_write: iso(1) },
  sessions: [
    ...["a", "b", "c", "d"].map((x, i) => ({ person: "Gabriel", agent: i % 2 ? "codex" : "claude-code", session_id: "g" + x, first_write: iso(80), last_write: iso(i * 9), turns: 4, has_plan: true,
      last_kind: i === 2 ? "reply" : "update", last_text: `Session ${x}: ` + "long text about polling and cards ".repeat(8) + XSS })),
    { person: "Mei", agent: "codex", session_id: "m", first_write: iso(60), last_write: iso(2), turns: 3, last_kind: "plan", last_text: "Schema for votes" },
    { person: "Arjun", agent: "claude-code", session_id: "a", first_write: iso(60), last_write: iso(40), turns: 3, last_kind: "update", last_text: "Migration 003" },
    { person: "Sam", agent: "chatgpt", session_id: "s", first_write: iso(60), last_write: iso(3), turns: 3, last_kind: "prompt", last_text: "Recording fallback scripted " + XSS },
    { person: "Sam", agent: "claude-chat", session_id: "s2", first_write: iso(60), last_write: iso(30), turns: 1, last_kind: "update", last_text: "Pitch outline" },
  ],
  plan: { objective: "Ship a live team-feed demo with voting before the 9:30 recording", note: "Keep scope tight " + XSS, updated_at: iso(2), steps: [
    { key: "a", title: "Write path", status: "done" }, { key: "b", title: "Read path", status: "done" },
    { key: "c", title: "Dashboard", status: "doing", owner_status: "doing", owner_note: "Owner note " + XSS }, { key: "d", title: "Votes table", status: "at_risk" },
    { key: "e", title: "Grok commentary", status: "todo" }, { key: "f", title: "Pitch", status: "todo" },
    { key: "g", title: "Recording", status: "todo" }, { key: "h", title: "Extra step " + "x".repeat(200), status: "weird" }] },
  updates: [{ id: 10, kind: "update", level: "heads_up", summary: HEADLINE,
    bullets: ["Gabriel has the dashboard polling live data; cards show real sessions.",
      "Mei is retrying the votes migration with a simpler schema after two failed runs.",
      "Arjun is waiting on the votes table before wiring the voting endpoint " + XSS,
      "Sam has the recording fallback scripted, so the 9:30 slot is safe either way.", "fifth bullet must not show"],
    observed: "Two failed runs of migration 003. " + XSS, why_it_matters: "Voting is the main beat of the demo.",
    options: ["Pair Mei and Arjun for 20 minutes on the votes schema", "Record without votes and add them live " + XSS, "third option must not show"],
    people: ["Mei", "Arjun"], turn_ids: [1], actor: "grok", created_at: iso(1), as_of: iso(1) },
    ...Array.from({ length: 9 }, (_, i) => ({ id: 9 - i, kind: "update", level: ["needs_support", "heads_up", "info"][i % 3],
      summary: `Update ${9 - i}: ` + (i === 0 ? "Votes migration failed again; the team is regrouping around a simpler schema." : "words ".repeat(30)) + XSS,
      bullets: i % 2 ? ["Older bullet A for update " + (9 - i), "Older bullet B " + XSS] : undefined,
      observed: i % 2 ? null : "Mei's migration 003 failed twice on the votes table " + XSS,
      why_it_matters: i % 2 ? null : "Voting is the demo's main beat and the recording slot is at 9:30 " + XSS,
      options: ["Older option must not show on the page"],
      people: ["Mei", "Arjun"], turn_ids: [1], actor: "grok", created_at: iso(3 + i * 4), as_of: iso(3 + i * 4) }))],
  people: [
    { person: "Gabriel", current_work: "Polishing the dashboard layout and checking it at every screen size " + XSS, assessment: "OLD FIELD SHOULD NOT SHOW",
      needs_support: "Needs someone to sanity-check the copy " + XSS, waiting_on: "Mei's votes table", turn_ids: [1], updated_at: iso(2) },
    { person: "Mei", assessment: "Designing the votes table (legacy field).", needs_support: null, updated_at: iso(20) },
    { person: "Arjun", current_work: "Wiring voting once the table exists", needs_support: "Short ask", waiting_on: null, updated_at: iso(35) },
  ],
  decisions: [{ id: 1, person: "Gabriel", text: "Polling over Realtime because no client key " + XSS, created_at: iso(10) }, { id: 2, person: "Mei", text: "RLS on votes", created_at: iso(5) },
    { id: 3, person: "Sam", text: "Third decision must not show", created_at: iso(1) }],
});

async function mockPage(vp, opts = {}) {
  const { ctx, page, errors } = await newPage(vp, opts);
  const state = { data: mock(opts.status || "open", opts.pm === undefined ? PM_IDLE() : opts.pm) };
  await page.route(API, (r) => {
    const body = JSON.parse(r.request().postData() || "{}");
    if (body.op === "pm") return fulfill(r, '{"ok":true}');
    return fulfill(r, JSON.stringify({ ...state.data, now: new Date().toISOString() }));
  });
  await page.goto(PAGE + frag({ space: SPACE, pw: "mock", key: "mock" }));
  await page.waitForSelector(APP);
  await page.waitForSelector("#people .prow");
  return { ctx, page, errors, state,
    nextPoll: () => page.evaluate(() => new Promise((res) => { const o = new MutationObserver(() => { o.disconnect(); res(); }); o.observe(document.querySelector("#people"), { childList: true }); })) };
}

const layout = (page) => page.evaluate(() => {
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && r.height > 0 && r.top >= -1 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1; };
  const sb = document.querySelector("#story").getBoundingClientRect();
  const inStory = (el) => vis(el) && el.getBoundingClientRect().bottom <= sb.bottom + 1;
  const hd = document.querySelector("#headline"), root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const hpx = parseFloat(getComputedStyle(hd).fontSize);
  return {
    headline: hd.textContent, headVis: inStory(hd), headPx: hpx, headRem: +(hpx / root).toFixed(2),
    headTop: Math.round(hd.getBoundingClientRect().top), headCut: hd.scrollHeight > hd.clientHeight + 1,
    bullets: [...document.querySelectorAll("#bullets li")].map((li) => li.textContent), bulletsVis: [...document.querySelectorAll("#bullets li")].filter(inStory).length,
    older: [...document.querySelectorAll("#older li")].map((li) => ({ vis: inStory(li), op: +getComputedStyle(li).opacity, h: Math.round(li.getBoundingClientRect().height) })),
    earlier: inStory(document.querySelector("#earlier-btn")) && /^Earlier updates \(9\)$/.test(document.querySelector("#earlier-btn").textContent),
    sugg: [...document.querySelectorAll("#suggest-list li")].filter(inStory).length, suggLabel: document.querySelector("#suggest-title").textContent,
    warm: document.querySelector("#suggest").classList.contains("warm"),
    people: [...document.querySelectorAll("#people .prow")].map((r) => ({ name: r.getAttribute("aria-label"), vis: vis(r), on: !!r.querySelector(".pdot.on"),
      work: r.querySelector(".pwork").textContent, oneLine: r.querySelector(".pwork").getBoundingClientRect().height < parseFloat(getComputedStyle(r.querySelector(".pwork")).lineHeight) * 1.5 })),
    steps: [...document.querySelectorAll("#steps .step")].map((s) => { const l = s.querySelector(".lbl"); return { cls: s.className, ic: s.querySelector(".ic").textContent, vis: vis(s), ell: l.scrollWidth > l.clientWidth + 1, title: s.title }; }),
    pills: document.querySelectorAll(".chip, .lvl, .pill, .flag").length,
    text: document.body.innerText,
  };
});

const SIZES = [[1280, 720], [1280, 800], [1440, 900], [1508, 732], [1512, 732], [1920, 1080]];
const MATRIX = [...SIZES.flatMap(([w, h]) => [[w, h, "open", false], [w, h, "open", true]]), [1280, 800, "closed", false], [1280, 720, "closed", true]];
for (const [w, hgt, status, dark] of MATRIX) {
  const { ctx, page, errors } = await mockPage({ width: w, height: hgt }, { dark, status, dsf: 2 });
  const name = `${status}-${w}x${hgt}-${dark ? "dark" : "light"}`;
  await page.waitForTimeout(150);
  if (status === "open" && w === 1512 && !dark) await page.screenshot({ path: `${OUT}/redesign-1512x732-light.png` });
  else if (status === "open" && w === 1512 && dark) await page.screenshot({ path: `${OUT}/redesign-1512x732-dark.png` });
  else if (status === "open" && w === 1440 && dark) await page.screenshot({ path: `${OUT}/redesign-1440x900-dark.png` });
  else await page.screenshot({ path: `${MORE}/mock-${name}.png` });
  const m = await noScroll(page);
  ok(m.sh <= m.ih && m.sw <= m.iw, `${name} no page scroll (${m.sh}/${m.ih}, ${m.sw}/${m.iw})`);
  ok(!(await page.evaluate(() => window.__pwned)) && (await page.locator("img").count()) === 0, `${name} injection strings inert, no injected <img>`);
  const L = await layout(page);
  ok(L.headline === HEADLINE && L.headVis && !L.headCut && L.headPx >= 24 && L.headRem >= 1.5 && L.headRem <= 2.05 && L.headTop < hgt * 0.3,
    `${name} headline visible, big and at the top (${L.headPx}px = ${L.headRem}rem, top ${L.headTop})`);
  ok(L.bullets.length === 4 && L.bulletsVis === 4 && L.bullets[0].startsWith("Gabriel has"), `${name} 4 commentary bullets rendered and visible (${L.bulletsVis})`);
  ok(L.older.length === 2 && L.older[0].vis && (hgt < 800 || L.older[1].vis) && L.older[0].op < 1 && L.older[1].op < L.older[0].op,
    `${name} older updates: 2 faded one-liners, fading ${JSON.stringify(L.older)}`);
  ok(L.older.every((o) => o.h < 30), `${name} older updates are one line each`);
  ok(L.earlier, `${name} Earlier updates button visible`);
  ok(L.sugg === 2 && L.suggLabel === "Grok suggests" && !L.warm, `${name} Grok suggests: 2 offers, no warm tint for heads_up`);
  ok(L.people.length === 4 && L.people.every((p) => p.vis && p.oneLine), `${name} 4 people rows visible, work on one line`);
  const by = Object.fromEntries(L.people.map((p) => [p.name, p]));
  if (status === "open") ok(by.Gabriel.on && by.Mei.on && by.Sam.on && !by.Arjun.on, `${name} dots: Arjun quiet, others active`);
  else ok(L.people.every((p) => !p.on), `${name} closed space: no one shows as active`);
  ok(/^Polishing the dashboard/.test(by.Gabriel.work) && /legacy field/.test(by.Mei.work) && /^Recording fallback scripted/.test(by.Sam.work),
    `${name} current work: note, legacy note, else last session text`);
  const icons = new Set(L.steps.map((s) => s.ic));
  ok(L.steps.length === 8 && L.steps.every((s) => s.vis) && ["✓", "●", "⚠︎", "○"].every((i) => icons.has(i)),
    `${name} plan strip: all 8 steps visible with all 4 icon types ${[...icons].join(" ")}`);
  const long = L.steps.find((s) => /^Extra step/.test(s.title));
  ok(long && long.ell && long.title.includes("x".repeat(200)), `${name} long step label truncated with ellipsis, full text in title`);
  ok(L.pills === 0, `${name} no pills or level chips`);
  ok(!/needs_support|heads_up|turn_ids|\bkind\b|\blevel\b|must not show|OLD FIELD/.test(L.text), `${name} no jargon, caps respected (bullets 4, options 2, decisions 2)`);
  if (status === "closed") {
    ok(await page.locator("#banner").isVisible() && (await page.textContent("#live-text")) === "Closed", `${name} closed banner + Closed pill`);
  }
  ok(errors.length === 0, `${name} no console errors ${errors.join(" | ")}`);
  await ctx.close();
}

// 5. Interactions: Earlier dialog, person expand, owner controls
{
  const { ctx, page, errors, nextPoll } = await mockPage({ width: 1512, height: 732 }, { dsf: 2 });
  // Earlier dialog
  await page.click("#earlier-btn");
  await page.waitForSelector("#earlier[open]");
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${OUT}/redesign-earlier-open.png` });
  const dlg = await page.evaluate(() => {
    const d = document.querySelector("#earlier"), r = d.getBoundingClientRect(), list = document.querySelector("#earlier-list");
    return { items: list.children.length, inView: r.top >= 0 && r.bottom <= innerHeight, focus: document.activeElement.id,
      fallback: /Mei's migration 003 failed twice/.test(list.textContent), bullets: /Older bullet A for update 8/.test(list.textContent),
      first: list.querySelector(".sum").textContent, noOpts: !/Older option/.test(list.textContent) };
  });
  ok(dlg.items === 9 && dlg.inView && dlg.focus === "earlier-close" && /^Update 9/.test(dlg.first), `Earlier opens: 9 older updates, newest first, in view ${JSON.stringify(dlg)}`);
  ok(dlg.bullets && dlg.fallback && dlg.noOpts, "Earlier lists summary + bullets, falls back to observed/why when no bullets");
  let m = await noScroll(page);
  ok(m.sh <= m.ih, `Earlier open: no page scroll (${m.sh}/${m.ih})`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#earlier").open);
  ok(await page.evaluate(() => document.activeElement.id === "earlier-btn"), "Earlier closes on Esc and returns focus to the button");
  await page.click("#earlier-btn");
  await page.click("#earlier-close");
  ok(!(await page.evaluate(() => document.querySelector("#earlier").open)), "Earlier closes with the Close button");
  await page.click("#earlier-btn");
  await page.mouse.click(8, 8);
  ok(!(await page.evaluate(() => document.querySelector("#earlier").open)), "Earlier closes on a backdrop click");

  // Person row expands; only one at a time; detail scrolls inside, never the page
  const rowBtn = (n) => page.locator(`#people .prow[aria-label="${n}"] .prow-btn`);
  await rowBtn("Gabriel").click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${OUT}/redesign-person-expanded.png` });
  const det = await page.evaluate(() => {
    const open = [...document.querySelectorAll("#people .prow.open")], d = document.querySelector("#people .prow.open .pdetail");
    const r = d.getBoundingClientRect();
    return { open: open.map((o) => o.getAttribute("aria-label")), exp: open[0].querySelector(".prow-btn").getAttribute("aria-expanded"),
      sess: d.querySelectorAll(".dsess li").length, waiting: /Waiting on Mei's votes table/.test(d.textContent), ask: /Could use a hand/.test(d.textContent),
      clear: !!d.querySelector(".ask .btn.link"), capped: parseFloat(getComputedStyle(d).maxHeight) > 0 && d.clientHeight <= parseFloat(getComputedStyle(d).maxHeight) + 1,
      scrollsInside: d.scrollHeight > d.clientHeight, inView: r.bottom <= innerHeight + 1, focus: document.activeElement.closest(".prow").getAttribute("aria-label") };
  });
  ok(det.open.join() === "Gabriel" && det.exp === "true" && det.sess === 4 && det.waiting && det.ask, `person row expands with sessions, waiting on, help request ${JSON.stringify(det)}`);
  ok(det.capped && det.focus === "Gabriel", `expanded detail height is capped (scrolls inside: ${det.scrollsInside}) and focus stays on the row`);
  ok(det.clear, "owner sees Clear on the help request");
  m = await noScroll(page);
  ok(m.sh <= m.ih && m.sw <= m.iw, `person expanded: no page scroll (${m.sh}/${m.ih})`);
  await nextPoll();
  ok(await page.locator("#people .prow.open").count() === 1, "expanded row stays open across a poll");
  await rowBtn("Mei").click();
  ok((await page.evaluate(() => [...document.querySelectorAll("#people .prow.open")].map((o) => o.getAttribute("aria-label")).join())) === "Mei", "only one row expanded at a time");
  await rowBtn("Mei").click();
  ok(await page.locator("#people .prow.open").count() === 0, "clicking the open row collapses it");
  // every row expanded in turn keeps the page from scrolling, at the smallest size too
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(200);
  let worst = 0;
  for (const n of ["Arjun", "Gabriel", "Mei", "Sam"]) { await rowBtn(n).click(); const s = await noScroll(page); worst = Math.max(worst, s.sh - s.ih); }
  ok(worst <= 0, `1280x720: expanding any row never scrolls the page (worst overflow ${worst}px)`);
  // owner plan popover
  await page.locator("#steps .step.editable").nth(3).click();
  ok(await page.locator(".pop").isVisible(), "owner: clicking a plan step opens the status popover");
  await page.screenshot({ path: `${MORE}/owner-popover.png` });
  await page.keyboard.press("Escape");
  ok(await page.locator(".pop").count() === 0, "owner popover closes on Esc");
  ok(errors.length === 0, `interactions no console errors ${errors.join(" | ")}`);
  await ctx.close();
}

// 6. Change highlight, headline transition and PM bot mascot (mocked; the page polls every 5 s)
const hlList = (page) => page.evaluate(() => [...document.querySelectorAll(".hl")].map((e) => (e.id || (e.classList.contains("step") ? e.className.replace(/ ?editable/, "") : e.getAttribute("aria-label")) || e.className) + (e.classList.contains("warm") ? " warm" : "")));
const botAnims = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.effect && a.effect.target && document.querySelector("#pm").contains(a.effect.target) && a.playState === "running").length);
{
  const { ctx, page, errors, state, nextPoll } = await mockPage({ width: 1280, height: 800 }, { pm: { connected: true, working: true, working_since: iso(1), last_write: iso(6) } });
  ok((await hlList(page)).length === 0, "highlight: first render has no highlight");
  ok(await page.evaluate(() => !document.querySelector("#story-top").classList.contains("enter")), "headline: first render does not animate");
  ok(await page.evaluate(() => document.querySelector("#pm").classList.contains("working")), "mascot: working state class");
  ok(/^Grok is reading new activity… · last update \d/.test(await page.textContent("#pm-label")), "mascot: working label = " + (await page.textContent("#pm-label")));
  ok((await botAnims(page)) > 0, "mascot: working state animates");
  await nextPoll();
  ok((await hlList(page)).length === 0, "highlight: unchanged re-render adds no highlight");
  // one person's current work changes -> exactly that row glows, then clears after ~1.5 s
  state.data = structuredClone(state.data);
  state.data.people.find((p) => p.person === "Mei").current_work = "Votes table migrated; now wiring the tally endpoint";
  await page.waitForSelector("#people .prow.hl", { timeout: 9000 });
  const t0 = Date.now();
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${MORE}/highlight.png` });
  const hl = await hlList(page);
  ok(hl.length === 1 && hl[0] === "Mei", "highlight: exactly Mei's row " + JSON.stringify(hl));
  await page.setViewportSize({ width: 1281, height: 800 });
  await page.waitForTimeout(200);
  const hl2 = await hlList(page);
  ok(hl2.length === 1 && hl2[0] === "Mei", "highlight: re-render mid-flash keeps only Mei " + JSON.stringify(hl2));
  await page.waitForFunction(() => !document.querySelector(".hl"), null, { timeout: 4000 });
  const dt = Date.now() - t0;
  ok(dt >= 900 && dt <= 2200, `highlight: removed after ~1.5 s (${dt} ms after detection)`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(200);
  ok((await hlList(page)).length === 0, "highlight: re-render after flash does not re-trigger");
  // idle + new help request (warm) + a new Grok update without bullets (glow + celebrate + headline transition) in one poll
  state.data = structuredClone(state.data);
  state.data.pm = { connected: true, working: false, working_since: null, last_write: new Date().toISOString() };
  state.data.people.push({ person: "Sam", current_work: "Recording", needs_support: "Needs the recording slot moved", updated_at: iso(0) });
  state.data.updates.unshift({ id: 20, kind: "update", level: "needs_support", summary: "Votes are the one risk. A quick sync now keeps the 9:30 recording on track.",
    observed: "Mei's migration failed a third time.", why_it_matters: "Arjun can't wire voting until it lands.",
    options: ["Pair Mei and Arjun for 20 minutes", "Record without votes"], people: ["Mei", "Arjun"], created_at: new Date().toISOString() });
  await page.waitForSelector("#pm.idle", { timeout: 9000 });
  const after = await page.evaluate(() => ({ celebrate: document.querySelector("#pm").classList.contains("celebrate"), enter: document.querySelector("#story-top").classList.contains("enter"),
    anims: document.getAnimations().filter((a) => a.effect && document.querySelector("#story-top").contains(a.effect.target) && !a.effect.pseudoElement).length }));
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${MORE}/highlight-new-update.png` });
  const hl3 = await hlList(page);
  ok(/^Updated \d{1,2}:\d\d/.test(await page.textContent("#pm-label")), "mascot: idle label = " + (await page.textContent("#pm-label")));
  ok(after.celebrate, "mascot: celebrates when a new Grok update arrives");
  ok(after.enter && after.anims >= 2, `headline: new update fades/slides in (${after.anims} animations)`);
  ok(hl3.includes("story-top") && hl3.includes("Sam warm") && hl3.length === 2, "highlight: headline area + warm row for Sam only " + JSON.stringify(hl3));
  const story = await page.evaluate(() => ({ head: document.querySelector("#headline").textContent, bullets: [...document.querySelectorAll("#bullets li")].map((l) => l.textContent),
    warm: document.querySelector("#suggest").classList.contains("warm"), bg: getComputedStyle(document.querySelector("#suggest")).backgroundColor,
    older0: document.querySelector("#older li").textContent }));
  ok(story.head.startsWith("Votes are the one risk") && /^\d{1,2}:\d\d\s?[AP]M/.test(story.older0) && story.older0.includes(HEADLINE), "new update takes the headline; previous headline becomes the first faded line");
  ok(story.bullets.length === 2 && /third time/.test(story.bullets[0]) && /can't wire voting/.test(story.bullets[1]), "no bullets: falls back to observed / why it matters");
  const [r, g, b] = story.bg.match(/[\d.]+/g).map(Number);
  ok(story.warm && r >= g && g > b && !(r > 200 && g < 120), `needs_support: soft warm tint, not red (${story.bg})`);
  await page.waitForTimeout(1200);
  await page.locator("#story").screenshot({ path: `${MORE}/mascot-idle.png` });
  state.data = { ...state.data }; delete state.data.pm;
  await page.waitForSelector("#pm.off", { timeout: 9000 });
  ok(/^Not connected/.test(await page.textContent("#pm-label")), "mascot: pm missing -> Not connected");
  state.data = { ...state.data, pm: { connected: true, working: true } };
  await page.waitForSelector("#pm.working", { timeout: 9000 });
  state.data = { ...state.data, pm: { connected: false, working: true } };
  await page.waitForSelector("#pm.off", { timeout: 9000 });
  ok(/^Not connected/.test(await page.textContent("#pm-label")), "mascot: connected=false -> Not connected");
  const m = await noScroll(page);
  ok(m.sh <= m.ih && m.sw <= m.iw, `mascot/highlight page no scroll (${m.sh}/${m.ih})`);
  ok(errors.length === 0, `highlight/mascot no console errors ${errors.join(" | ")}`);
  await ctx.close();
}
// Dark mode highlight
{
  const { ctx, page, errors, state } = await mockPage({ width: 1440, height: 900 }, { dark: true });
  state.data = structuredClone(state.data);
  state.data.people.find((p) => p.person === "Arjun").current_work = "Voting endpoint wired, testing";
  state.data.plan.steps.find((s) => s.key === "d").status = "done";
  await page.waitForSelector("#people .prow.hl", { timeout: 9000 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${MORE}/highlight-dark.png` });
  const hl = await hlList(page);
  ok(hl.length === 2 && hl.includes("Arjun") && hl.some((c) => /^step done/.test(c)), "dark: highlight on Arjun's row and the changed step " + JSON.stringify(hl));
  ok(errors.length === 0, `dark highlight no console errors ${errors.join(" | ")}`);
  await ctx.close();
}
// Reduced motion: mascot static in every state; headline swaps without animation; highlight is a static outline
{
  const { ctx, page, state } = await mockPage({ width: 1280, height: 800 }, { reducedMotion: "reduce", pm: { connected: true, working: true, working_since: iso(1), last_write: iso(6) } });
  await page.waitForSelector("#pm.working");
  ok((await botAnims(page)) === 0, "reduced motion: no running animations on the mascot (working)");
  state.data = structuredClone(state.data);
  state.data.pm = { connected: true, working: false, last_write: iso(1) };
  state.data.updates.unshift({ id: 21, level: "info", summary: "Update 11", bullets: ["One"], created_at: new Date().toISOString() });
  state.data.people.find((p) => p.person === "Mei").current_work = "Changed";
  await page.waitForSelector("#pm.idle", { timeout: 9000 });
  ok((await botAnims(page)) === 0, "reduced motion: no running animations on the mascot (idle + celebrate)");
  ok(await page.evaluate(() => document.getAnimations().filter((a) => document.querySelector("#story-top").contains(a.effect.target)).length === 0), "reduced motion: headline changes without animation");
  ok(await page.evaluate(() => document.getAnimations().every((a) => !String(a.effect.pseudoElement || "").includes("after"))), "reduced motion: highlight has no animation");
  ok((await hlList(page)).length >= 2, "reduced motion: highlight still marks changes (static outline)");
  state.data = { ...state.data, pm: undefined };
  await page.waitForSelector("#pm.off", { timeout: 9000 });
  ok((await botAnims(page)) === 0, "reduced motion: no running animations on the mascot (not connected)");
  await ctx.close();
}

// 7. Narrow screen (scroll allowed)
{
  const { ctx, page } = await mockPage({ width: 390, height: 844 });
  await page.screenshot({ path: `${MORE}/narrow-390.png`, fullPage: true });
  ok(await page.evaluate(() => document.querySelector("#story").getBoundingClientRect().top < document.querySelector("#people").getBoundingClientRect().top), "narrow: headline before people");
  ok(await page.evaluate(() => document.querySelector("#disconnect").getBoundingClientRect().height >= 44), "narrow: Disconnect >= 44px tall");
  const m = await noScroll(page);
  ok(m.sw <= m.iw, `narrow no horizontal scroll (${m.sw}/${m.iw})`);
  await ctx.close();
}

// 8. Owner override round trip on the live API (set, then revert to null)
if (KEY && LIVE) {
  const { ctx, page } = await newPage({ width: 1440, height: 900 });
  await page.goto(PAGE + frag({ space: SPACE, pw: PW, key: KEY }));
  await page.waitForSelector(".step.editable");
  ok(await page.locator("#owner-badge").isVisible(), "owner badge visible with owner key");
  await page.locator(".step.editable", { hasText: "votes" }).first().click();
  await page.selectOption(".pop select", "blocked");
  await page.fill(".pop input", "Test override, reverting");
  await page.click(".pop button[type=submit]");
  await page.waitForFunction(() => [...document.querySelectorAll(".step")].some((s) => /votes/.test(s.textContent) && s.classList.contains("owned")), null, { timeout: 15000 });
  ok(true, "owner override applied and shown");
  await page.locator(".step.editable", { hasText: "votes" }).first().click();
  await page.selectOption(".pop select", "");
  await page.click(".pop button[type=submit]");
  await page.waitForFunction(() => [...document.querySelectorAll(".step")].some((s) => /votes/.test(s.textContent) && !s.classList.contains("owned")), null, { timeout: 15000 });
  ok(true, "owner override reverted (status null)");
  await ctx.close();
}

await browser.close();
console.log(`${passed} passed, ${failed} failed`);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
