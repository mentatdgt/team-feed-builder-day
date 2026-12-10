#!/usr/bin/env node
// Runs simulated teammates: real, independent headless agent sessions that log to a Team Feed space.
//   node teammates.mjs check            password file, tools and space (one read, no AI)
//   node teammates.mjs start            the full demo run, in the background
//   node teammates.mjs start --short    first task only, stopped after 2 minutes
//   node teammates.mjs status | stop
//   node teammates.mjs start --cue      wait for the cue word on the feed, then run the demo from a blank board
//   node teammates.mjs start --quick 30 same, but replays a recorded real build in 30 seconds (or 45, 60); no agents run
//   add --hold to --quick                the fix waits until Grok has spoken (45 seconds after the cue at most)
//   node teammates.mjs cue              backup: give the cue from this Mac
// Options for start: --offline (agents run, nothing is posted), --fake (no AI, scripted stand-ins), --only Mei,Arjun
// The space password is read from ~/.teamfeed/demo.env by this process only. Agents never get it and need no network:
// they drop log entries in their own folder and this process posts them.
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const SELF = fileURLToPath(import.meta.url);
const HERE = join(SELF, '..');
const HOME = join(homedir(), '.teamfeed');
const ENV_FILE = join(HOME, 'demo.env');
const STATE = join(HOME, 'current.json');
const BASE = 'https://bckwrufqtzolfrtgottg.supabase.co/functions/v1/';
const cfg = JSON.parse(readFileSync(join(HERE, 'teammates.json'), 'utf8'));

const [cmd, ...rest] = process.argv.slice(2);
const has = (f) => rest.includes(f);
const offline = has('--offline'), fake = has('--fake'), short = has('--short'), quick = has('--quick'), hold = has('--hold'), armed = has('--cue') || quick;
const replay = quick ? JSON.parse(readFileSync(join(HERE, 'replay.json'), 'utf8')) : null;
const seconds = quick ? Number(rest[rest.indexOf('--quick') + 1]) || 30 : 0;
// Everything up to 7 seconds keeps its time, so the clash reaches Grok early; the rest stretches to the chosen length.
const pace = (at) => (quick && at > 7 ? 7 + ((at - 7) * (seconds - 7)) / 23 : at);
const only = has('--only') ? (rest[rest.indexOf('--only') + 1] ?? '').toLowerCase().split(',') : null;
const team = cfg.teammates.filter((t) => !only || only.includes(t.person.toLowerCase()));
const maxMinutes = short ? 2 : cfg.maxMinutes;
const die = (msg) => { console.error(msg); process.exit(1); };

function secret(name) {
  if (!existsSync(ENV_FILE)) die(`No password file. Create ${ENV_FILE} first (see README.md).`);
  if (statSync(ENV_FILE).mode & 0o077) die(`${ENV_FILE} can be read by other users. Run: chmod 600 ${ENV_FILE}`);
  const v = readFileSync(ENV_FILE, 'utf8').match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1].trim();
  return v || die(`${ENV_FILE} has no ${name}=... line (see README.md).`);
}
const password = () => secret('TEAMFEED_PASSWORD');

async function post(fn, body, stop) {
  const res = await fetch(BASE + fn, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(10000), ...(stop ? [stop] : [])]) });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

async function check() {
  for (const bin of new Set(team.map((t) => (t.agent === 'codex' ? 'codex' : 'claude')))) {
    try { console.log(`ok  ${execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim()}`); } catch { die(`${bin} is not installed or not on PATH`); }
  }
  if (offline) return console.log('ok  offline: nothing will be posted');
  const r = await post('feed', { op: 'read', space: cfg.space, password: password() }).catch((e) => die(`Can't reach the feed: ${e.cause?.code ?? e.message}`));
  if (r.status !== 200) die(`The feed refused the password or space: ${r.error ?? r.status}`);
  if (r.space.status !== 'open') die(`The space is ${r.space.status}.`);
  if (armed) {
    const k = await post('feed', { op: 'read', space: cfg.space, key: secret('TEAMFEED_OWNER_KEY') });
    if (k.role !== 'owner') die(`The owner key in ${ENV_FILE} was not accepted as the owner: ${k.error ?? `it is the ${k.role} key`}`);
    console.log('ok  the owner key works');
    console.log(r.sessions.length || r.plan.steps.length || r.updates.length ? 'NOTE the board is not blank yet' : 'ok  the board is blank');
  }
  console.log(`ok  space "${r.space.name}" is open until ${new Date(r.space.expires_at).toLocaleString()}`);
}

// --- processes ---
const ps = () => execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n')
  .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], command: m[3] }));
function tree(roots) {
  const all = ps(), found = new Set(roots.filter((p) => all.some((x) => x.pid === p)));
  for (let grew = true; grew;) { grew = false; for (const p of all) if (found.has(p.ppid) && !found.has(p.pid)) { found.add(p.pid); grew = true; } }
  return [...found];
}
// Each agent leads its own process group, so -pid also reaches tools it started that have lost their parent.
const signal = (pids, sig) => pids.forEach((p) => { for (const q of [p, -p]) try { process.kill(q, sig); } catch {} });
async function killAll(roots) {
  const pids = tree(roots).filter((p) => p !== process.pid);
  signal(pids, 'SIGTERM');
  for (let i = 0; i < 12 && pids.some(alive); i++) await sleep(250);
  signal(pids.filter(alive), 'SIGKILL');
  return pids.length;
}
function alive(p) { try { process.kill(p, 0); return true; } catch { return false; } }
const readState = () => { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return null; } };
// The run id is in the runner's command line, so a reused process number is never mistaken for it.
const release = (id) => { if (readState()?.id === id) rmSync(STATE, { force: true }); };
const runner = (s) => s?.pid && ps().find((p) => p.pid === s.pid && p.command.includes(s.id));

// --- the run ---
async function run(id) {
  // start() reserves the run and records this process number; only then is it safe to begin.
  for (let i = 0; readState()?.pid !== process.pid; i++) { if (i > 40 || readState()?.id !== id) die('this run was cancelled before it began'); await sleep(50); }
  const dir = join(HOME, 'runs', id), pw = offline ? null : password(), key = armed && !offline ? secret('TEAMFEED_OWNER_KEY') : null;
  const children = new Map();
  let stopping = false;
  const halt = new AbortController();
  let t0 = Date.now();
  const say = (m) => console.log(`${new Date().toTimeString().slice(0, 8)}  ${m}`);
  const saveState = () => { writeFileSync(STATE + '.tmp', JSON.stringify({ id, pid: process.pid, dir, children: [...children.values()].map((c) => c.pid) })); renameSync(STATE + '.tmp', STATE); };
  const finish = async (why) => {
    if (stopping) return; stopping = true; halt.abort();
    say(`stopping: ${why}`);
    await killAll([...children.values()].map((c) => c.pid));
    release(id);
    say('all sessions closed'); process.exit(0);
  };
  process.on('SIGTERM', () => finish('stop requested')); process.on('SIGINT', () => finish('stop requested'));
  saveState();
  spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}); // keep the Mac awake

  async function send(t, s, e) {
    const clean = (x) => [pw, key].filter(Boolean).reduce((y, k) => y.replaceAll(k, '[redacted]'), x).replaceAll('`', '');
    const row = { space: cfg.space, event_id: `${s.id}-${e.id}`, person: t.person, agent: t.agent, session_id: s.id, turn_id: `t${s.turn}`, kind: e.kind, body: clean(e.body), client_ts: e.client_ts, ...(e.needs ? { needs: clean(e.needs) } : {}) };
    let r = offline ? { status: 200 } : { status: 0, error: 'stopped' };
    if (!offline) for (let i = 0; i < 2 && !stopping; i++) {
      r = await post('log_turn', { ...row, password: pw }, halt.signal).catch((err) => ({ status: 0, error: err.cause?.code ?? err.name }));
      if (r.status && r.status < 500) break;
      await sleep(1000);
    }
    s.log.write(JSON.stringify({ ...row, status: r.status, id: r.id, error: r.error }) + '\n');
    say(`${t.person.padEnd(8)} t${s.turn} ${e.kind.padEnd(6)} ${r.status === 200 ? (offline ? 'kept offline' : 'posted') : `FAILED ${r.status} ${r.error}`}  ${row.body.replace(/\s+/g, ' ').slice(0, 90)}`);
    if (r.status === 401 || r.status === 403) finish(`the feed said ${r.error}`); // never keep retrying a bad password
    return { ok: r.status === 200, error: r.error ?? `status ${r.status}`, reminder: r.reminder };
  }

  async function relay(t, s) {
    const out = join(s.ws, '.feed/out'), ack = join(s.ws, '.feed/ack'), seen = new Set();
    for (let last = false; !last && !stopping;) {
      last = s.done; // one full pass after the final task, so nothing is left behind
      for (const f of readdirSync(out).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f) && !seen.has(f))) {
        if (stopping) return;
        seen.add(f);
        const st = lstatSync(join(out, f));
        if (!st.isFile() || st.size > 40000) continue;
        let r;
        try {
          const e = JSON.parse(readFileSync(join(out, f), 'utf8'));
          if (!['prompt', 'plan', 'update', 'reply'].includes(e.kind) || typeof e.body !== 'string') throw new Error('bad entry');
          r = await send(t, s, { ...e, id: f.slice(0, 36) });
        } catch (err) { r = { ok: false, error: err.message }; }
        writeFileSync(join(ack, f + '.tmp'), JSON.stringify(r)); renameSync(join(ack, f + '.tmp'), join(ack, f));
      }
      await sleep(250);
    }
  }

  function command(t, s, text) {
    const first = s.turn === 1;
    if (fake) return [process.execPath, [join(HERE, 'fake-agent.mjs'), t.person]];
    if (t.agent === 'codex') {
      const opts = ['-m', t.model, '-c', `model_reasoning_effort="${t.effort}"`, '-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=false', '-c', 'approval_policy="never"', '--ignore-user-config', '--skip-git-repo-check', '--json'];
      return ['codex', first ? ['exec', ...opts, text] : ['exec', 'resume', ...opts, s.thread, text]];
    }
    return ['claude', ['-p', text, ...(first ? ['--session-id', s.uuid] : ['--resume', s.uuid]), '--model', t.model, '--effort', t.effort,
      '--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands', '--permission-mode', 'acceptEdits', '--tools', 'Bash,Read,Write,Edit,Glob,Grep',
      '--allowedTools', 'Edit(./**)', 'Bash(node tools/log.mjs *)', 'Bash(node --test)', 'Bash(node --test *)', 'Bash(ls *)', 'Bash(rm db/005_comments.sql)', // the one file the merge step deletes, in the agent's own copy
     
      '--disallowedTools', 'Read(~/.teamfeed/demo.env)', 'Bash(curl *)', 'Bash(git push *)', '--output-format', 'stream-json', '--verbose']];
  }

  function turn(t, s, text) {
    return new Promise((resolve) => {
      const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
      // Subscription logins only: no API key can reach an agent. Drop this launcher's own Claude session markers too.
      for (const k of Object.keys(env)) if (/^(ANTHROPIC_|OPENAI_|CODEX_API|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE|REMOTE)|TEAMFEED_)/.test(k)) delete env[k];
      const [bin, args] = command(t, s, text);
      const c = spawn(bin, args, { cwd: s.ws, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      if (c.pid) { children.set(t.person, c); saveState(); }
      let head = '';
      const out = createWriteStream(join(dir, `${t.person}-t${s.turn}.jsonl`));
      c.stdout.on('data', (d) => {
        out.write(d);
        if (s.thread) return;
        head += d;
        for (const l of head.split('\n').slice(0, -1)) try { s.thread ??= JSON.parse(l).thread_id; } catch {}
      });
      c.stderr.pipe(createWriteStream(join(dir, `${t.person}-t${s.turn}.err`)));
      c.on('error', (e) => { say(`${t.person} could not start: ${e.message}`); resolve(1); });
      c.on('close', (code, sig) => {
        if (c.pid) signal([c.pid], 'SIGKILL'); // anything the agent left running
        if (!stopping) { children.delete(t.person); saveState(); }
        resolve(code === 0 ? 0 : sig ?? code);
      });
    });
  }

  const sessions = new Map(team.map((t) => {
    const uuid = randomUUID();
    const s = { id: `${t.person.toLowerCase()}-${uuid.slice(0, 6)}`, uuid, turn: 0, ws: join(dir, t.person.toLowerCase()), log: createWriteStream(join(dir, `${t.person}-sent.jsonl`)) };
    cpSync(join(HERE, 'starter'), s.ws, { recursive: true });
    mkdirSync(join(s.ws, '.feed/out'), { recursive: true }); mkdirSync(join(s.ws, '.feed/ack'));
    s.firstTask = new Promise((ok) => { s.ready = ok; });
    return [t.person, s];
  }));

  // Waits for the cue word as a new entry on the feed, or for the local `cue` command.
  async function waitForCue() {
    const limit = Date.now() + 3 * 3600e3, word = new RegExp(`^\\W*${cfg.cue.word}\\W*$`, 'i'), local = join(dir, 'cue');
    // The cue is the owner's "kickoff" entry, sent by the dashboard. Only one written after arming counts.
    const latest = (r) => { const k = r.sessions.find((x) => x.session_id === 'kickoff' && x.person === cfg.cue.owner && word.test(x.last_text ?? '')); return k ? Date.parse(k.last_write) : 0; };
    let before = null;
    if (offline) { writeFileSync(join(dir, 'armed'), ''); say('armed: waiting for the local cue'); }
    while (!stopping) {
      if (existsSync(local)) return 'this Mac';
      if (Date.now() > limit) return finish('no cue within 3 hours');
      if (!offline) {
        const r = await post('feed', { op: 'read', space: cfg.space, password: pw }, halt.signal).catch(() => ({}));
        if (r.status === 401 || r.status === 403) return finish(`the feed said ${r.error}`);
        if (r.status === 200 && before === null) { before = latest(r); writeFileSync(join(dir, 'armed'), ''); say(`armed: waiting for "${cfg.cue.word}"`); }
        else if (r.status === 200 && latest(r) > before) return 'the feed';
      }
      await sleep(700);
    }
  }

  // The plan is written as the owner. Steps move only when an agent really starts or finishes and its tests pass.
  let shown = 0, writing = Promise.resolve();
  const status = {}, risky = new Set();
  const writePlan = (label) => { const steps = cfg.cue.workstreams.slice(0, shown).map(({ key, title }) => ({ key, title, status: status[key] ?? 'todo' })); return (writing = writing.then(async () => {
    if (!offline) { // keep a risk Grok has flagged until that work is done
      const now = await post('feed', { op: 'read', space: cfg.space, password: pw }, halt.signal).catch(() => ({}));
      for (const o of now.plan?.steps ?? []) o.status === 'at_risk' ? risky.add(o.key) : risky.delete(o.key);
      for (const x of steps) if (risky.has(x.key) && x.status !== 'done') x.status = 'at_risk';
    }
    const r = offline ? { status: 200 } : await post('feed', { op: 'pm', space: cfg.space, key, plan: { objective: cfg.cue.objective, note: quick ? replay.note : 'Set at kickoff.', steps } }, halt.signal).catch((e) => ({ error: e.name }));
    say(`plan     ${label}  ${r.status === 200 ? 'ok' : `FAILED ${r.error}`}`);
  })); };
  function step(person, merging, to) {
    const w = cfg.cue.workstreams.filter((x) => x.person === person)[merging ? 1 : 0];
    if (w) { status[w.key] = to; if (shown) writePlan(`${w.title}: ${to}`); }
  }
  const passes = (ws, needs, gone) => { if (!needs.every((f) => existsSync(join(ws, f))) || (gone && existsSync(join(ws, gone)))) return false; try { execFileSync(process.execPath, ['--test'], { cwd: ws, stdio: 'ignore', timeout: 20000, env: { PATH: process.env.PATH } }); return true; } catch { return false; } };

  // Waits for everyone's first task and for Grok's callout (or the latest time), then brings the work together in one folder.
  async function merge(s) {
    const { merge: m } = cfg.cue;
    if (!(await Promise.all([...sessions.values()].map((x) => x.firstTask))).every(Boolean)) { say('merging  skipped: not everyone finished their part'); return null; }
    let seen = false;
    while (!offline && !seen && !stopping && Date.now() - t0 < m.latestAt * 1000) {
      const now = await post('feed', { op: 'read', space: cfg.space, password: pw }, halt.signal).catch(() => ({}));
      seen = (now.updates ?? []).some((u) => u.actor === 'grok' && Date.parse(u.created_at) > t0 && /comments/i.test(`${u.summary} ${u.observed ?? ''}`));
      if (!seen) await sleep(1000);
    }
    for (const t of team) if (sessions.get(t.person) !== s) for (const f of t.delivers) cpSync(join(sessions.get(t.person).ws, f), join(s.ws, f));
    say(`merging  ${seen ? 'Grok has flagged the clash' : 'no Grok callout seen'}`);
    status[cfg.cue.workstreams.at(-1).key] = 'doing'; writePlan('Merge and demo: doing');
    return `${seen ? m.seen : m.unseen} ${m.task}`;
  }

  async function opening(from) {
    const cue = quick ? { ...cfg.cue, join: replay.join, objectiveAt: replay.objectiveAt, workstreams: cfg.cue.workstreams.map((w, i) => ({ ...w, at: replay.workstreamsAt[i] })) } : cfg.cue, at = (sec, fn) => sleep(sec * 1000).then(() => (stopping ? null : fn()));
    const find = (name) => team.find((t) => t.person === name);
    const hello = (name) => { const t = find(name); return t && send(t, sessions.get(name), { id: 'join', kind: 'update', body: `${name} joined with ${t.agent === 'codex' ? 'Codex' : 'Claude Code'}. Logging is set up.`, client_ts: new Date().toISOString() }); };
    const plan = (n) => { shown = n; return writePlan(n ? cue.workstreams[n - 1].title : cue.objective); };
    await Promise.all([
      from === 'the feed' ? null : hello(cue.owner), // on the feed, the cue itself is the owner's first entry
      ...cue.join.map((j) => at(j.at, () => hello(j.person))),
      (async () => { let t = 0; for (const [n, sec] of [cue.objectiveAt, ...cue.workstreams.map((w) => w.at)].entries()) { await at(sec - t, () => plan(n)); t = sec; } })(),
    ]);
  }

  async function playRecording() {
    const FIX = 20; // the recording's resolution starts after this second
    const released = hold ? (async () => {
      await sleep(pace(FIX) * 1000);
      while (!stopping && Date.now() - t0 < 45e3) {
        const now = offline ? {} : await post('feed', { op: 'read', space: cfg.space, password: pw }, halt.signal).catch(() => ({}));
        if ((now.updates ?? []).some((u) => u.actor === 'grok' && Date.parse(u.created_at) > t0)) { say('Grok has spoken'); return sleep(4000); } // time to read it
        await sleep(700);
      }
      say('no word from Grok yet, carrying on');
    })() : null;
    const at = async (sec, fn) => {
      if (hold && sec > FIX) { await released; await sleep((pace(sec) - pace(FIX)) * 1000); } else await sleep(pace(sec) * 1000);
      if (!stopping) return fn();
    };
    await Promise.all([
      ...replay.entries.map((e, i) => at(e.at, () => send(team.find((t) => t.person === e.person), { ...sessions.get(e.person), turn: e.turn }, { id: `r${i}`, kind: e.kind, body: e.body, client_ts: new Date().toISOString() }))),
      ...replay.steps.map((x) => at(x.at, () => { status[x.key] = x.to; return writePlan(`${x.key}: ${x.to}`); })),
    ]);
    say(`replay complete ${Math.round((Date.now() - t0) / 1000)} seconds after the cue`);
    await sleep(12000); // Grok may still be answering the clash; its at_risk would otherwise stay on finished work
    if (!stopping) await writePlan('final state');
  }

  async function teammate(t) {
    await sleep((armed ? t.startAfterCueSeconds : t.startAfterSeconds * (short || fake ? 0.2 : 1)) * 1000);
    if (stopping) return;
    const s = sessions.get(t.person);
    const contract = readFileSync(join(HERE, 'contract.md'), 'utf8').replaceAll('{{PERSON}}', t.person).replaceAll('{{AGENT}}', t.agent)
      .replace('{{SIZE}}', armed ? 'Be quick: the team demos in about a minute. Write short files in one go, skip extras, and run the tests once.' : 'Keep each turn small: about 2 minutes of work, with short files and a few focused tests.');
    const relaying = relay(t, s).catch((e) => say(`${t.person} relay error: ${e.message}`));
    const turns = armed ? [t.cueTask] : short ? t.turns.slice(0, 1) : [...t.turns];
    if (armed) step(t.person, false, 'doing');
    for (let i = 0; i < turns.length; i++) {
      const text = turns[i];
      if (s.turn && !armed) await sleep(cfg.pauseBetweenTurnsSeconds * (fake ? 20 : 1000));
      if (stopping) return;
      if (s.turn && t.agent === 'codex' && !s.thread) { say(`${t.person} has no session id to continue, so they stop after t${s.turn}`); break; }
      s.turn++;
      say(`${t.person.padEnd(8)} t${s.turn} starts (${fake ? 'stand-in' : `${t.agent}, ${t.model}, ${t.effort}`})`);
      const code = await turn(t, s, s.turn === 1 ? `${contract}\n\n---\n\n${text}` : text);
      if (stopping) return;
      if (code) { say(`${t.person} t${s.turn} ended early (${code}); see ${t.person}-t${s.turn}.err. Their session stops here, the others carry on.`); s.failed = true; break; }
      if (armed) {
        const all = team.flatMap((x) => x.delivers), gone = cfg.cue.merge.removes;
        const good = i ? passes(s.ws, all.filter((f) => f !== gone), gone) : passes(s.ws, t.delivers);
        if (good) step(t.person, i > 0, 'done'); else say(`${t.person}'s files or tests aren't complete, so that workstream stays open`);
        if (i === 0) { s.ready(good); if (t.person === cfg.cue.merge.person && team.length === cfg.teammates.length) { const next = await merge(s); if (next) turns.push(next); } }
        else if (good) say(`build complete ${Math.round((Date.now() - t0) / 1000)} seconds after the cue`);
      }
    }
    s.ready(false); s.done = true; await relaying;
    say(`${t.person} is finished after ${s.turn} task${s.turn > 1 ? 's' : ''}`);
  }
  let start = null;
  if (armed) {
    const from = await waitForCue();
    if (stopping) return;
    writeFileSync(join(dir, 'fired'), '');
    say(`cue received from ${from}`);
    start = opening(from).catch((e) => say(`opening failed: ${e.message}`));
  }
  t0 = Date.now();
  setTimeout(() => finish(`time limit of ${maxMinutes} minutes`), maxMinutes * 60e3);
  await Promise.all([start, ...(quick ? [playRecording()] : team).map((t) => quick ? t : teammate(t).catch((e) => { say(`${t.person} failed: ${e.message}`); sessions.get(t.person).ready(false); }))]);
  await writing;
  if (stopping) return;
  say(`everyone is finished after ${Math.round((Date.now() - t0) / 1000)} seconds`);
  release(id); process.exit(0);
}

// --- commands ---
if (cmd === 'check') await check();
else if (cmd === 'start') {
  if (quick && (seconds < 20 || seconds > 120 || only)) die('--quick takes 20 to 120 seconds and always replays everyone');
  if (!team.length) die('--only matched nobody in teammates.json');
  if (existsSync(STATE)) die(runner(readState()) ? 'A run is already going. Use status or stop.' : 'The last run did not close cleanly. Run ./stop.sh, then start again.');
  await check();
  const id = new Date().toISOString().slice(0, 19).replace(/\D/g, '') + '-' + randomUUID().slice(0, 4), dir = join(HOME, 'runs', id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { closeSync(openSync(STATE, 'wx')); } catch { die('Another run started a moment ago. Use status or stop.'); }
  const log = openSync(join(dir, 'run.log'), 'a');
  const p = spawn(process.execPath, [SELF, 'run', id, ...rest], { detached: true, stdio: ['ignore', log, log] });
  writeFileSync(STATE, JSON.stringify({ id, pid: p.pid, dir, children: [] }));
  p.unref();
  console.log(`started ${team.map((t) => t.person).join(', ')}; ${armed ? `waiting for "${cfg.cue.word}", then ` : ''}stops by itself within ${maxMinutes} minutes\nlog: ${join(dir, 'run.log')}`);
} else if (cmd === 'run' && /^[\w-]+$/.test(rest[0] ?? '')) await run(rest[0]);
else if (cmd === 'status') {
  const s = readState(), runs = join(HOME, 'runs');
  const last = s?.dir ?? (existsSync(runs) && readdirSync(runs).sort().at(-1) ? join(runs, readdirSync(runs).sort().at(-1)) : null);
  console.log(runner(s) ? 'running' : 'nothing running');
  if (last) console.log(readFileSync(join(last, 'run.log'), 'utf8').trim().split('\n').slice(-15).join('\n'));
} else if (cmd === 'cue') {
  const s = readState();
  if (!runner(s)) die('Nothing is armed. Run: ./start.sh --cue');
  if (!existsSync(join(s.dir, 'armed'))) die('This run is not waiting for a cue (or is still connecting). Check status.');
  if (existsSync(join(s.dir, 'cue')) || existsSync(join(s.dir, 'fired'))) die('The cue was already given.');
  writeFileSync(join(s.dir, 'cue'), ''); console.log('cue given');
} else if (cmd === 'stop') {
  const s = readState(), r = runner(s);
  if (r) {
    const pids = tree([s.pid, ...s.children]); // note everyone first, so nobody is orphaned when the runner exits
    process.kill(s.pid, 'SIGTERM');
    for (let i = 0; i < 24 && pids.some(alive); i++) await sleep(250);
    signal(pids.filter(alive), 'SIGKILL');
  } else if (s) {
    // The runner died. Its sessions still run inside the run folder, so match on that before stopping anything.
    const mine = s.children.filter((p) => { try { return execFileSync('lsof', ['-a', '-d', 'cwd', '-p', String(p), '-Fn'], { encoding: 'utf8' }).includes(s.dir); } catch { return false; } });
    await killAll(mine);
  }
  rmSync(STATE, { force: true });
  console.log(s ? 'stopped: all teammate sessions are closed' : 'nothing was running');
} else die('usage: node teammates.mjs check | start [--cue] [--short] [--offline] [--fake] [--only Mei,Arjun] | cue | status | stop');
