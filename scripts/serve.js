#!/usr/bin/env node
/**
 * scripts/serve.js — zero-dependency local web server for the public/ folder.
 *
 * Why not `wrangler pages dev`? Wrangler/workerd require macOS 13.5+, so they
 * don't run on macOS Big Sur. This server needs only Node.js 22 (works on Big Sur).
 *
 *   npm run dev            → http://localhost:5173
 *   PORT=8080 npm run dev  → custom port
 *
 * It applies the security headers from public/_headers (global "/*" block)
 * and serves 404.html for unknown paths, mirroring Cloudflare Pages.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../public', import.meta.url)));
const PORT = Number(process.env.PORT) || 5173;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function loadGlobalHeaders() {
  const headers = {};
  try {
    const text = await readFile(join(ROOT, '_headers'), 'utf8');
    let inGlobal = false;
    for (const line of text.split('\n')) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      if (!/^\s/.test(line)) { inGlobal = line.trim() === '/*'; continue; }
      if (!inGlobal) continue;
      const idx = line.indexOf(':');
      const name = line.slice(0, idx).trim();
      // HSTS and upgrade-insecure-requests would break plain-http localhost.
      if (name === 'Strict-Transport-Security') continue;
      headers[name] = line.slice(idx + 1).trim().replace('; upgrade-insecure-requests', '');
    }
  } catch {
    console.warn('No public/_headers file found; serving without security headers.');
  }
  return headers;
}

const securityHeaders = await loadGlobalHeaders();

async function resolveFile(urlPath) {
  let p = decodeURIComponent(urlPath.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const full = normalize(join(ROOT, p));
  if (full !== ROOT && !full.startsWith(ROOT + sep)) return null; // path traversal guard
  try {
    const s = await stat(full);
    if (s.isDirectory()) return resolveFile(`${p}/`);
    return full;
  } catch {
    // Cloudflare Pages also serves "/page" from "/page.html"
    if (!extname(full)) {
      try { await stat(`${full}.html`); return `${full}.html`; } catch { /* fall through */ }
    }
    return null;
  }
}

createServer(async (req, res) => {
  const started = Date.now();
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const file = await resolveFile(new URL(req.url, 'http://localhost').pathname);
    const status = file ? 200 : 404;
    const target = file ?? join(ROOT, '404.html');
    const body = await readFile(target);
    res.writeHead(status, {
      ...securityHeaders,
      'Content-Type': TYPES[extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    console.log(`${status} ${req.method} ${req.url} (${Date.now() - started} ms)`);
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Internal server error');
  }
}).listen(PORT, () => {
  console.log(`\n  AI Ads Manager running at http://localhost:${PORT}\n  Serving: ${ROOT}\n  Press Ctrl+C to stop.\n`);
});
