// Practice server: runs the real app and database on your own computer. Records vanish when it stops.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeDb } from './db.mjs';

const { rpc } = await makeDb();
const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

function safeFile(urlPath) {
  const clean = decodeURIComponent((urlPath || '/').split('?')[0]);
  const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  const full = normalize(join(webRoot, rel));
  if (!full.startsWith(webRoot)) return null;
  return full;
}

http.createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
  if (req.method === 'GET') {
    if (req.url === '/config.js') return send(200, types['.js'], "window.CONFIG={url:'',key:'practice'}");
    const file = safeFile(req.url);
    if (!file || !existsSync(file)) return send(404, 'text/plain', 'Not found');
    return send(200, types[extname(file)] || 'application/octet-stream', readFileSync(file));
  }
  const m = req.method === 'POST' && req.url.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
  if (!m) return send(404, 'text/plain', 'Not found');
  let body = '';
  req.on('data', c => body += c);
  req.on('end', async () => {
    try { send(200, 'application/json', JSON.stringify((await rpc(m[1], JSON.parse(body || '{}'))) ?? null)); }
    catch (e) { send(400, 'application/json', JSON.stringify({ message: e.message })); }
  });
}).listen(8790, '127.0.0.1', () => console.log('Open http://localhost:8790  (admin: leave shop code empty, name sulmon, password admin-password-1)'));
