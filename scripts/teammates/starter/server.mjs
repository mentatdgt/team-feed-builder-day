import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const here = (p) => new URL(p, import.meta.url);

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  for (const f of readdirSync(here('./db/')).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(here(`./db/${f}`), 'utf8'));
  }
  return db;
}

export function getPoll(db, id) {
  const poll = db.prepare('select * from polls where id = ?').get(id);
  return poll && { ...poll, options: db.prepare('select id, label from options where poll_id = ? order by id').all(id) };
}

export function createApp(db) {
  return (req, res) => {
    const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const { pathname } = new URL(req.url, 'http://localhost');
    const poll = pathname.match(/^\/api\/polls\/(\d+)$/);
    if (req.method === 'GET' && poll) {
      const found = getPoll(db, Number(poll[1]));
      return found ? json(200, found) : json(404, { error: 'no_such_poll' });
    }
    if (req.method === 'GET' && pathname === '/') {
      return res.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(here('./public/index.html')));
    }
    json(404, { error: 'not_found' });
  };
}

if (import.meta.main) createServer(createApp(openDb())).listen(3000, '127.0.0.1', () => console.log('http://localhost:3000'));
