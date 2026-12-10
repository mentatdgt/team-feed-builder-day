// Records video/director.html (scripted replay of the real dashboard) to an MP4.
// Usage: node video/record.js [out.mp4] [dark|light]
// No network and no secrets: the dashboard's fetch is replaced by a local scripted feed.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'out', 'team-feed-30s.mp4'));
const SCHEME = process.argv[3] || 'dark';
const PAGE = process.env.PAGE || 'director.html';
const LEN = +(process.env.LEN || 30), FPS = 30;

const SHIM = `<script>(function(){var of=window.fetch;window.fetch=function(u,o){u=String(u);
if(u.indexOf('/functions/v1/')>=0){var b=u.indexOf('/feed')>=0?parent.__feed():{ok:true};
return Promise.resolve(new Response(JSON.stringify(b),{status:200,headers:{'content-type':'application/json'}}));}
return of.apply(this,arguments);};})();</script>`;

(async () => {
  let dash = fs.readFileSync(path.join(ROOT, 'dashboard', 'index.html'), 'utf8');
  dash = dash.replace('<head>', '<head>' + SHIM).replace('var POLL_MS = 5000;', 'var POLL_MS = 120;');
  if (!dash.includes('POLL_MS = 120')) throw new Error('POLL_MS not patched');
  const director = fs.readFileSync(path.join(__dirname, PAGE), 'utf8');
  let arch = fs.readFileSync(path.join(__dirname, 'architecture', 'architecture.html'), 'utf8');
  arch = arch.replace('<html lang="en">', '<html lang="en" data-theme="dark">').replace('</head>', `<style>
    .head,.legend,.foot{display:none!important} html{overflow:hidden!important} body{padding:0!important;margin:0;overflow:visible!important}
    .page{width:auto!important;margin:21px 0 0 0!important;max-width:none!important} .scroller{border:0!important;overflow:visible!important;border-radius:0!important}
    .canvas{transform:scale(1.92);transform-origin:0 0}</style></head>`);

  const browser = await chromium.launch({ args: ['--force-color-profile=srgb', '--font-render-hinting=none'] });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, colorScheme: SCHEME, timezoneId: 'Asia/Singapore' });
  await ctx.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.hostname !== 'teamfeed.local') return r.abort();
    if (u.pathname === '/dash.html') return r.fulfill({ contentType: 'text/html', body: dash });
    if (u.pathname === '/arch.html') return r.fulfill({ contentType: 'text/html', body: arch });
    if (u.pathname.startsWith('/assets/')) { const f = path.join(__dirname, 'assets', path.basename(u.pathname));
      if (fs.existsSync(f)) return r.fulfill({ path: f }); return r.fulfill({ status: 404, body: '' }); }
    return r.fulfill({ contentType: 'text/html', body: director });
  });
  const page = await ctx.newPage();
  await page.goto('http://teamfeed.local/' + PAGE);
  await page.waitForFunction(() => { const d = document.getElementById('dash').contentDocument; return d && !d.getElementById('app').classList.contains('hidden'); });
  await page.waitForTimeout(1200);

  const frames = [];
  const cdp = await ctx.newCDPSession(page);
  cdp.on('Page.screencastFrame', async (f) => {
    frames.push({ ts: f.metadata.timestamp, data: f.data });
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  await page.waitForTimeout(400);
  const t0 = Date.now() / 1000;
  await page.evaluate(() => window.__start());
  await page.waitForTimeout(LEN * 1000 + 600);
  await cdp.send('Page.stopScreencast');
  await browser.close();

  // Build a constant-rate sequence: for each output frame, take the latest captured frame.
  const tmp = fs.mkdtempSync('/tmp/tfv-');
  frames.sort((a, b) => a.ts - b.ts);
  let j = 0, written = 0;
  for (let n = 0; n < LEN * FPS; n++) {
    const want = t0 + n / FPS;
    while (j + 1 < frames.length && frames[j + 1].ts <= want) j++;
    fs.writeFileSync(path.join(tmp, String(n).padStart(5, '0') + '.jpg'), Buffer.from(frames[j].data, 'base64'));
    written++;
  }
  console.log('captured', frames.length, 'frames, wrote', written);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(tmp, '%05d.jpg'),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT], { stdio: 'inherit' });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('wrote', OUT);
})().catch((e) => { console.error(e); process.exit(1); });
