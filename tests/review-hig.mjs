// HIG usability review. Read-only: aborts any request whose op != "read".
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";
const { SPACE, PW } = process.env; // pass via env, never commit
const PAGE = "file:///home/user/feed/dashboard/index.html";
const API = "https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/feed";
const OUT = "/home/user/feed/shots/review-hig";
const browser = await chromium.launch({ channel: "chrome" });
const R = {};
let lastBody = null;
async function newPage(vp, dark = false) {
  const ctx = await browser.newContext({ viewport: vp, colorScheme: dark ? "dark" : "light" });
  const page = await ctx.newPage();
  await page.route(API, async (r) => {
    const b = JSON.parse(r.request().postData() || "{}");
    if (b.op !== "read") { R.blockedWrites = (R.blockedWrites || 0) + 1; return r.abort(); }
    const res = await r.fetch(); const txt = await res.text(); lastBody = txt;
    return r.fulfill({ response: res, body: txt });
  });
  return { ctx, page };
}
const frag = "#" + new URLSearchParams({ space: SPACE, pw: PW });
const live = (p) => p.waitForFunction(() => document.querySelector("#live-text")?.textContent === "Live", null, { timeout: 20000 });

// Task 1a: connect via form (keyboard only)
{
  const { ctx, page } = await newPage({ width: 1280, height: 800 });
  await page.goto(PAGE);
  const t0 = Date.now();
  R.initialFocus = await page.evaluate(() => document.activeElement.id);
  await page.keyboard.type(SPACE); await page.keyboard.press("Tab"); await page.keyboard.type(PW);
  await page.screenshot({ path: `${OUT}/01-connect-form.png` });
  await page.keyboard.press("Enter");
  await live(page);
  R.connectFormMs = Date.now() - t0;
  await page.screenshot({ path: `${OUT}/02-connected-1280.png` });
  // Keyboard walk
  const stops = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    stops.push(await page.evaluate(() => { const a = document.activeElement; const cs = getComputedStyle(a);
      return { tag: a.tagName, id: a.id, text: (a.textContent || "").trim().slice(0, 30), outline: cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor }; }));
    if (i === 0) await page.screenshot({ path: `${OUT}/03-focus-first.png` });
  }
  R.tabStops = stops;
  // Landmarks/headings
  R.headings = await page.evaluate(() => [...document.querySelectorAll("h1,h2,h3")].filter(e => e.offsetParent).map(e => e.tagName + ":" + e.textContent.trim()));
  R.liveRegions = await page.evaluate(() => [...document.querySelectorAll("[aria-live],[role=status],[role=alert]")].map(e => e.id || e.className));
  await ctx.close();
}

// Task 1b + glance tasks via fragment at three sizes, light + dark
for (const [w, h, dark] of [[1280, 800, false], [1440, 900, false], [1920, 1080, false], [1920, 1080, true], [1280, 720, false]]) {
  const { ctx, page } = await newPage({ width: w, height: h }, dark);
  await page.goto(PAGE + frag); await live(page); await page.waitForTimeout(300);
  const name = `${w}x${h}${dark ? "-dark" : ""}`;
  await page.screenshot({ path: `${OUT}/10-glance-${name}.png` });
  R[name] = await page.evaluate(() => {
    const vis = (e) => e && e.offsetParent !== null && getComputedStyle(e).display !== "none";
    const se = document.scrollingElement;
    return {
      noScroll: se.scrollHeight <= innerHeight && se.scrollWidth <= innerWidth,
      urlHasSecret: location.href.includes("pw="),
      until: document.querySelector("#until").textContent,
      support: [...document.querySelectorAll(".support")].filter(vis).map(s => s.closest(".card").querySelector("h3").textContent + ": " + s.querySelector("p").textContent),
      atRisk: [...document.querySelectorAll(".step")].filter(s => /at_risk|blocked/.test(s.className)).map(s => s.textContent),
      planNote: document.querySelector("#plan-note").textContent,
      updatesVisible: [...document.querySelectorAll("#updates .upd")].filter(vis).length,
      updatesTotal: document.querySelectorAll("#updates .upd").length,
      latest: document.querySelector("#updates .upd.latest")?.textContent,
      workHidden: [...document.querySelectorAll(".card .work")].filter(w => !vis(w)).length,
      sessHidden: [...document.querySelectorAll(".card .sess")].filter(w => !vis(w)).length,
      fontPx: { root: getComputedStyle(document.documentElement).fontSize,
        smallest: Math.min(...[...document.querySelectorAll("body *")].filter(e => vis(e) && e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => parseFloat(getComputedStyle(e).fontSize))) },
    };
  });
  if (w === 1280 && h === 800 && !dark) {
    // Contrast of every visible text run
    R.contrast = await page.evaluate(() => {
      const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
      const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
      const bgOf = (e) => { const stack = []; for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0) stack.push(c); if (c.a === 1) break; }
        let bg = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) bg = blend(stack[i], bg); return bg; };
      const out = {};
      document.querySelectorAll("body *").forEach((e) => {
        if (!e.offsetParent || ![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return;
        const cs = getComputedStyle(e); let fg = parse(cs.color); const op = parseFloat(cs.opacity);
        const bg = bgOf(e); fg = blend({ ...fg, a: fg.a * op }, bg);
        const L1 = lum(fg), L2 = lum(bg); const cr = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const key = (e.className || e.tagName) + " " + cs.fontSize + "/" + cs.fontWeight;
        if (!out[key] || out[key].cr > cr) out[key] = { cr: +cr.toFixed(2), sample: [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim().slice(0, 25) };
      });
      return Object.entries(out).sort((a, b) => a[1].cr - b[1].cr).slice(0, 18);
    });
    // History drawer via keyboard
    const hb = page.locator("#history-btn");
    R.historyBtnVisible = await hb.isVisible();
  }
  await ctx.close();
}

// Narrow
{
  const { ctx, page } = await newPage({ width: 390, height: 844 });
  await page.goto(PAGE + frag); await live(page); await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/20-narrow-390-top.png` });
  await page.screenshot({ path: `${OUT}/21-narrow-390-full.png`, fullPage: true });
  R.narrow = await page.evaluate(() => {
    const se = document.scrollingElement; const vis = (e) => e.offsetParent && getComputedStyle(e).display !== "none";
    const y = (s) => Math.round(document.querySelector(s).getBoundingClientRect().top);
    return { hScroll: se.scrollWidth > innerWidth, pageH: se.scrollHeight, updatesVisible: [...document.querySelectorAll("#updates .upd")].filter(vis).length,
      yFirstSupport: y(".support"), yPlan: y("#plan-panel"), yUpdates: y("#updates-panel"), tapTargets: [...document.querySelectorAll("button")].filter(vis).map(b => Math.round(b.getBoundingClientRect().height)) };
  });
  await ctx.close();
}
// Raw response shape (read-only) for field coverage
try { const j = JSON.parse(lastBody); R.apiKeys = Object.keys(j); R.updateKeys = [...new Set((j.updates || []).flatMap(Object.keys))]; R.telemetry = j.telemetry; R.decisions = (j.decisions || []).length; R.updatesN = (j.updates||[]).length; R.sampleUpdate = j.updates?.[0]; R.space = j.space; } catch {}
writeFileSync(`${OUT}/results.json`, JSON.stringify(R, null, 2));
console.log(JSON.stringify(R, null, 2));
await browser.close();
