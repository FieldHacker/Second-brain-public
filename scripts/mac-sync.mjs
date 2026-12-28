#!/usr/bin/env node
// The PC side of the Mac app: lets your Mac keep its own copy of the brain over Tailscale. It hands out the notes
// (Markdown only), the built page, the upcoming list and the Mac app's own files, read-only, and only to the
// addresses given with --allow (the Mac's Tailscale address). It listens on this computer's Tailscale address,
// never on the home network or the internet, and it never changes a file.
//
//   node scripts/mac-sync.mjs --vault <notes folder> --page <page.html> [--upcoming upcoming.json]
//                             --allow 100.64.0.20 [--port 8767] [--host <address to listen on>]
//
//   GET /manifest       every note's path, size and time, the page's and the list's, and the Mac app's hash
//   GET /note?path=...  one note, by the path the manifest gave
//   GET /page           the built page          GET /upcoming   the upcoming list
//   GET /app/<file>     the Mac app's files (app/mac), for its installer and its updates; /app/hash names them.
//                       Also the Notes and texts sync installers (they ask questions, so download, then run):
//                       curl -fsSO <server>/app/install-atlas-texts-sync.sh && bash install-atlas-texts-sync.sh <PC address>
//   GET /install        the Mac installer, with this server's address filled in
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync, existsSync, createReadStream } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve, relative, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MAC_DIR = join(root, 'app', 'mac');
export const MAC_FILES = ['SecondBrain.swift', 'build.sh', 'icon.png'];
// the Mac's sync agents (Apple Notes, texts): served like the app's files, but not part of the app's hash
export const MAC_AGENTS = ['install-atlas-notes-sync.sh', 'install-atlas-texts-sync.sh'];
const MAX_NOTE = 8_000_000;

// This computer's Tailscale address: IPv4 in 100.64.0.0/10.
export function tailscaleAddress(ifaces = networkInterfaces()) {
  for (const list of Object.values(ifaces)) {
    for (const a of list || []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      const [x, y] = a.address.split('.').map(Number);
      if (x === 100 && y >= 64 && y <= 127) return a.address;
    }
  }
  return null;
}

// Every note the Mac copies: .md files, leaving out hidden and underscore folders (such as "_To Delete").
export function listNotes(vault) {
  const out = [];
  (function walk(rel) {
    let entries;
    try { entries = readdirSync(join(vault, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (/^[._]/.test(e.name) || e.isSymbolicLink() || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile() && /\.md$/i.test(e.name)) {
        try { const st = statSync(join(vault, r)); if (st.size <= MAX_NOTE) out.push({ p: r, s: st.size, t: Math.round(st.mtimeMs) }); } catch { /* gone */ }
      }
    }
  })('');
  return out.sort((a, b) => (a.p < b.p ? -1 : 1));
}

// A path from the Mac, checked against the rules listNotes follows, or null.
export function notePath(vault, wanted) {
  const p = String(wanted || '');
  if (!p || p.length > 600 || !/\.md$/i.test(p) || p.includes('\\') || p.includes('\0') || isAbsolute(p)) return null;
  const parts = p.split('/');
  if (parts.some(s => !s || s === '.' || s === '..' || /^[._]/.test(s))) return null;
  const full = resolve(vault, ...parts), rel = relative(resolve(vault), full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) return null;
  return full;
}

export function macHash(dir = MAC_DIR) {
  const h = createHash('sha256');
  for (const f of MAC_FILES) {
    h.update(f); h.update('\0');
    try { const b = readFileSync(join(dir, f)); h.update(f.endsWith('.png') ? b : b.toString('utf8').replace(/\r\n/g, '\n')); } catch { h.update('missing'); }
  }
  return h.digest('hex').slice(0, 16);
}

const stamp = file => { try { const st = statSync(file); return { s: st.size, t: Math.round(st.mtimeMs) }; } catch { return null; } };

export async function startMacSync({ vault, page, upcoming = null, allow, host, port = 8767, macDir = MAC_DIR, log = console.log }) {
  const allowed = new Set((Array.isArray(allow) ? allow : String(allow || '').split(',')).map(s => s.trim()).filter(Boolean));
  if (!allowed.size) throw new Error('--allow needs the Mac\'s address');
  let cache = null, gz = null;
  const manifest = () => {
    if (cache && Date.now() - cache.at < 15000) return cache;
    const body = JSON.stringify({ app: 'second-brain-sync', version: 1, at: Date.now(), notes: listNotes(vault), page: stamp(page),
      upcoming: upcoming ? stamp(upcoming) : null, mac: { hash: macHash(macDir) } });
    cache = { at: Date.now(), body, zipped: gzipSync(body) };
    return cache;
  };
  const server = createServer((req, res) => {
    const who = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const deny = (code, why) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(why); };
    if (!allowed.has(who)) { log(`refused ${who}`); return deny(403, 'Not allowed'); }
    if (req.method !== 'GET') return deny(405, 'GET only');
    const url = new URL(req.url, 'http://sync');
    const zip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    const send = (type, body, zipped) => {
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', ...(zipped ? { 'Content-Encoding': 'gzip' } : {}) });
      res.end(zipped || body);
    };
    const file = (path, type) => {
      let st; try { st = statSync(path); } catch { return deny(404, 'Not here'); }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-store' });
      createReadStream(path).on('error', () => res.destroy()).pipe(res);
    };
    if (url.pathname === '/manifest') { const m = manifest(); return send('application/json', m.body, zip ? m.zipped : null); }
    if (url.pathname === '/note') {
      const full = notePath(vault, url.searchParams.get('path'));
      if (!full) return deny(400, 'Not a note path');
      return file(full, 'text/markdown; charset=utf-8');
    }
    if (url.pathname === '/page') {
      if (!zip) return file(page, 'text/html; charset=utf-8');
      const s = stamp(page);
      if (!s) return deny(404, 'No page yet');
      if (!gz || gz.t !== s.t || gz.s !== s.s) gz = { ...s, body: gzipSync(readFileSync(page)) };
      return send('text/html; charset=utf-8', null, gz.body);
    }
    if (url.pathname === '/upcoming') return upcoming ? file(upcoming, 'application/json') : deny(404, 'No list');
    if (url.pathname === '/app/hash') return send('text/plain; charset=utf-8', macHash(macDir));
    const m = /^\/app\/([\w.-]+)$/.exec(url.pathname);
    if (m && (MAC_FILES.includes(m[1]) || MAC_AGENTS.includes(m[1]))) {
      if (m[1].endsWith('.png')) return file(join(macDir, m[1]), 'image/png');
      // scripts and source with Unix line ends, whatever Git did on Windows
      let text; try { text = readFileSync(join(macDir, m[1]), 'utf8'); } catch { return deny(404, 'Not here'); }
      return send('text/plain; charset=utf-8', text.replace(/\r\n/g, '\n'));
    }
    if (url.pathname === '/install') {
      // the address the Mac used to reach this server, when it looks like one (else the one it listens on)
      const hostHeader = String(req.headers.host || '');
      const base = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(hostHeader) ? `http://${hostHeader}` : `http://${server.address().address}:${server.address().port}`;
      let text; try { text = readFileSync(join(macDir, 'install.sh'), 'utf8'); } catch { return deny(404, 'No installer'); }
      return send('text/plain; charset=utf-8', text.replace(/\r\n/g, '\n').replaceAll('@@SERVER@@', base));
    }
    return deny(404, 'Not found');
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, host, () => { log(`Mac sync at http://${host}:${server.address().port}/ for ${[...allowed].join(', ')}`); done(server); });
  });
}

async function main(argv) {
  const o = { port: 8767 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--vault', '--page', '--upcoming', '--allow', '--host', '--port'].includes(a)) o[a.slice(2)] = argv[++i];
    else { console.error(`unknown option ${a}`); return 1; }
  }
  if (!o.vault || !o.page || !o.allow) { console.error('Usage: node scripts/mac-sync.mjs --vault <notes> --page <page.html> [--upcoming upcoming.json] --allow <Mac address> [--port 8767] [--host <address>]'); return 1; }
  const opts = { vault: resolve(o.vault), page: resolve(o.page), upcoming: o.upcoming ? resolve(o.upcoming) : null, allow: o.allow, port: Number(o.port) };
  if (!existsSync(opts.vault)) { console.error(`no notes folder at ${opts.vault}`); return 1; }
  // Tailscale can come up after the app does: wait for its address, then listen on it alone
  for (;;) {
    const host = o.host || tailscaleAddress();
    if (host) {
      try { await startMacSync({ ...opts, host, log: m => console.log(`${new Date().toISOString()} ${m}`) }); return 0; }
      catch (e) { console.error(`${new Date().toISOString()} couldn't listen on ${host}:${opts.port} (${e.code || e.message}); trying again in a minute`); }
    } else console.log(`${new Date().toISOString()} no Tailscale address yet; waiting`);
    await new Promise(r => setTimeout(r, 60000));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { if (code) process.exitCode = code; });
}
