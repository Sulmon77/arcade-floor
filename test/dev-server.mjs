// Practice server: runs the real app and database on your own computer. Records vanish when it stops.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { makeDb } from './db.mjs';
const { rpc } = await makeDb();
const web = n => readFileSync(new URL('../web/' + n, import.meta.url), 'utf8');
http.createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
  if (req.url === '/') return send(200, 'text/html; charset=utf-8', web('index.html'));
  if (req.url === '/config.js') return send(200, 'text/javascript', "window.CONFIG={url:'',key:'practice'}");
  const m = req.method === 'POST' && req.url.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
  if (!m) return send(404, 'text/plain', 'Not found');
  let body = '';
  req.on('data', c => body += c);
  req.on('end', async () => {
    try { send(200, 'application/json', JSON.stringify((await rpc(m[1], JSON.parse(body || '{}'))) ?? null)); }
    catch (e) { send(400, 'application/json', JSON.stringify({ message: e.message })); }
  });
}).listen(8790, '127.0.0.1', () => console.log('Open http://localhost:8790  (admin: leave shop code empty, name sulmon, password admin-password-1)'));
