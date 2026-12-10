// Scripted stand-in for an agent, for testing the launcher without AI. Runs in a teammate's folder.
import { spawnSync } from 'node:child_process';
const say = (kind, body) => { const r = spawnSync('node', ['tools/log.mjs', kind, body], { encoding: 'utf8' }); process.stdout.write(r.stdout + r.stderr); };
console.log('{"thread_id":"00000000-0000-4000-8000-000000000000"}');
for (const k of ['prompt', 'plan', 'update', 'reply']) { say(k, `[test] ${process.argv[2]} ${k} about table \`votes\``); await new Promise((r) => setTimeout(r, 700)); }
