// server.js — le "traceur" : sert la page et garde les empreintes de pièces côté serveur.
// node server.js  puis  http://localhost:8080  (localhost = contexte sécurisé, le micro marche)
import http from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url)), DB = join(dir, 'rooms-db.json');
const PORT = process.env.PORT || 8080;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json' };
const STATIC = new Set(['/index.html', '/app.js', '/plan.html', '/plan.js', '/live.html', '/live.js', '/sonar-core.js', '/sim.js', '/recon.js']);
const load = async () => { try { return JSON.parse(await readFile(DB, 'utf8')); } catch { return []; } };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/rooms' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': TYPES['.json'] }); return res.end(JSON.stringify(await load()));
  }
  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    let body = ''; for await (const c of req) { body += c; if (body.length > 1e5) return res.writeHead(413).end(); }
    try {
      const { name, fp } = JSON.parse(body);
      if (typeof name !== 'string' || !Array.isArray(fp) || fp.length > 256 || !fp.every(Number.isFinite)) throw 0;
      const db = await load(); db.push({ name: name.slice(0, 60), fp, at: Date.now() });
      await writeFile(DB, JSON.stringify(db));
      console.log(`[traceur] nouvelle pièce enregistrée : ${name}`);
      res.writeHead(201).end();
    } catch { res.writeHead(400).end(); }
    return;
  }
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!STATIC.has(path)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[extname(path)] });
  res.end(await readFile(join(dir, path)));
}).listen(PORT, () => console.log(`EchoCookie sur http://localhost:${PORT}`));
