// Hands one log entry to the launcher, which adds the space password and posts it.
// This folder never holds the password, and this script makes no network call.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
const at = args.indexOf('--needs');
const needs = at >= 0 ? args.splice(at, 2)[1] : undefined;
const [kind, body, extra] = args;
const fail = (msg) => { console.error(`not logged: ${msg}`); process.exit(1); };
if (!['prompt', 'plan', 'update', 'reply'].includes(kind)) fail('kind must be prompt, plan, update or reply');
if (!body?.trim() || extra !== undefined) fail("put the whole text in one pair of single quotes: node tools/log.mjs update '...'");
if (body.length > 4000 || (needs ?? '').length > 500) fail('too long (text 4000 characters, needs 500)');

const box = (p) => new URL(`../.feed/${p}`, import.meta.url);
mkdirSync(box('out/'), { recursive: true });
const id = randomUUID();
writeFileSync(box(`out/${id}.tmp`), JSON.stringify({ id, kind, body, needs, client_ts: new Date().toISOString() }));
renameSync(box(`out/${id}.tmp`), box(`out/${id}.json`));
for (let i = 0; i < 120; i++) {
  await sleep(250);
  if (!existsSync(box(`ack/${id}.json`))) continue;
  const r = JSON.parse(readFileSync(box(`ack/${id}.json`), 'utf8'));
  if (!r.ok) fail(r.error);
  console.log(`logged ${kind}${r.reminder ? `. Reminder: ${r.reminder}` : ''}`);
  process.exit(0);
}
fail('no answer from the launcher after 30 seconds');
