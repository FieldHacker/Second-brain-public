#!/usr/bin/env node
// Opens a Second Brain page through a small server on this computer, so the page can ask a local model
// (Ollama) about your notes. Opened as a plain file, the page can't reach anything: that's on purpose, and
// Ollama refuses pages opened from files anyway.
//
//   node scripts/serve.mjs my-brain.html [--port 8742] [--ollama http://127.0.0.1:11434] [--inbox folder] [--upcoming upcoming.json] [--notes folder] [--no-open]
//
// The server listens on 127.0.0.1 only. It serves the one page, and passes four kinds of request through
// to Ollama: the list of models, chat, embeddings and the model's details. With --inbox, the page's Home also
// lists the notes waiting in that folder (proposed by an assistant or Atlas); with --upcoming, the Today and Courses
// tabs get the latest list of what's due. Everything else is refused, and
// so is any request that doesn't come from the page itself (another website, or a DNS rebinding trick).
import { createServer, request as httpRequest } from 'node:http';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redact } from './brain-core.mjs';
import { shareNotes } from './share.mjs';

const PASS = new Map([['GET /api/tags', 1], ['POST /api/chat', 1], ['POST /api/embed', 1], ['POST /api/show', 1]]);
const MAX_BODY = 2_000_000;

// The notes waiting in the inbox folder, newest first: title, who proposed it, when, and the start of its text.
export function inboxNotes(folder, max = 30) {
  let names;
  try { names = readdirSync(folder, { withFileTypes: true }).filter(e => e.isFile() && /\.md$/i.test(e.name)).map(e => e.name); } catch { return []; }
  const out = [];
  for (const name of names.sort().reverse().slice(0, 200)) {
    let text;
    try {
      const file = join(folder, name);
      if (statSync(file).size > 400_000) continue;
      text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    } catch { continue; }
    const fm = text.match(/^---\n([\s\S]*?)\n---\n?/), front = fm ? fm[1] : '';
    const field = k => (front.match(new RegExp(`^${k}:\\s*(.+)$`, 'mi')) || [])[1]?.trim().replace(/^["']|["']$/g, '') || '';
    const from = field('source').replace(/[^\w .-]/g, '').slice(0, 40);
    out.push({
      title: redact(field('title') || name.replace(/\.md$/i, '')).slice(0, 140), from: from && from[0].toUpperCase() + from.slice(1), at: field('created'),
      preview: redact((fm ? text.slice(fm[0].length) : text).replace(/\s+/g, ' ').trim()).slice(0, 600),
    });
  }
  return out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).slice(0, max);
}

// A small script added to the served page (not the file): it asks /version every 15 seconds and, when the page
// file has been rebuilt (new notes, or a code update), reloads. It waits while someone is typing, and while
// the window is in front and was used in the last 2 minutes it shows a "reload" bar instead.
export function withLiveReload(html, version) {
  const script = `<script>(()=>{const v=${JSON.stringify(version)};let last=Date.now(),bar=null;
['keydown','pointerdown','wheel'].forEach(e=>addEventListener(e,()=>{last=Date.now()},{passive:true}));
const busy=()=>{const a=document.activeElement;return a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA'||a.isContentEditable)};
setInterval(async()=>{let now;try{now=await (await fetch('/version',{cache:'no-store'})).text()}catch{return}
if(!now||now===v)return;if(busy())return;
if(document.hidden||Date.now()-last>120000)return location.reload();
if(!bar){bar=document.createElement('div');bar.textContent='Second Brain was updated. Click to reload.';
bar.style.cssText='position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:99999;padding:8px 16px;border-radius:8px;background:#ffb04a;color:#111;font:14px system-ui;cursor:pointer;box-shadow:0 2px 12px #0008';
bar.onclick=()=>location.reload();document.body.appendChild(bar)}},15000)})();</script>`;
  return /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, script + '</body>') : html + script;
}

// show the shared file in the file manager (the page's Share button)
function revealFile(path) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [`/select,${path}`]]
    : process.platform === 'darwin' ? ['open', ['-R', path]] : ['xdg-open', [resolve(path, '..')]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

export async function startServer({ page, port = 8742, ollama = 'http://127.0.0.1:11434', inbox = null, upcoming = null, notes = null, reveal = revealFile, log = console.log }) {
  const target = new URL(ollama);
  if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(target.hostname)) throw new Error('--ollama must be on this computer (127.0.0.1 or localhost)');
  let html = null, stamp = 0;
  const pageHtml = () => {
    const t = statSync(page).mtimeMs;
    if (html === null || t !== stamp) { html = withLiveReload(readFileSync(page, 'utf8'), String(t)); stamp = t; }
    return html;
  };
  const server = createServer((req, res) => {
    const deny = (code, why) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(why); };
    const self = `127.0.0.1:${server.address().port}`;
    // only this address, so a web page can't reach the server through a name it controls
    if (req.headers.host !== self && req.headers.host !== `localhost:${server.address().port}`) return deny(421, 'Wrong host');
    const url = new URL(req.url, `http://${self}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" });
      return res.end(pageHtml());
    }
    if (req.method === 'GET' && url.pathname === '/version') {
      // the page asks every few seconds; when the page file was rebuilt, it reloads itself
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(String(statSync(page).mtimeMs));
    }
    if (req.method === 'GET' && url.pathname === '/inbox') {
      // the page sends this header; another website can't without the server agreeing first, which it never does
      if (req.headers['x-second-brain'] !== 'page') return deny(403, 'Not from the page');
      if (!inbox) return deny(404, 'No inbox');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(JSON.stringify({ notes: inboxNotes(inbox) }));
    }
    if (req.method === 'GET' && url.pathname === '/upcoming') {
      // what's due, for the Today and Courses tabs (the page cleans the items itself); same rule as the inbox
      if (req.headers['x-second-brain'] !== 'page') return deny(403, 'Not from the page');
      let items;
      try { items = JSON.parse(readFileSync(upcoming, 'utf8')).items; } catch { return deny(404, 'No upcoming list'); }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(JSON.stringify({ items: Array.isArray(items) ? items : [] }));
    }
    if (req.method === 'POST' && url.pathname === '/share') {
      // the page's Share button: the same export as the share_notes tool (scripts/share.mjs), then show the file
      if (req.headers['x-second-brain'] !== 'page') return deny(403, 'Not from the page');
      if (!notes) return deny(404, 'Sharing is not set up here');
      let raw = '';
      req.on('data', c => { raw += c; if (raw.length > 10000) req.destroy(); });
      return req.on('end', () => {
        const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(obj)); };
        try {
          const b = JSON.parse(raw), list = v => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string');
          const r = shareNotes({ root: notes, subjects: list(b.subjects), notes: list(b.notes) });
          reveal(r.path);
          send(200, { ok: true, title: r.title, count: r.count, path: r.path });
        } catch (e) { send(400, { ok: false, error: String(e.message || e) }); }
      });
    }
    if (!url.pathname.startsWith('/ollama/')) return deny(404, 'Not found');
    const api = url.pathname.slice('/ollama'.length);
    if (!PASS.has(`${req.method} ${api}`)) return deny(403, 'Not passed through');
    // the page sends its own origin on every request it makes here; other sites' requests carry theirs
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin !== `http://${self}` && origin !== `http://localhost:${server.address().port}`) return deny(403, 'Wrong origin');
    if (req.method !== 'GET' && !/^application\/json\b/.test(req.headers['content-type'] || '')) return deny(415, 'JSON only');
    if (Number(req.headers['content-length'] || 0) > MAX_BODY) return deny(413, 'Too large');
    // the body is read whole first (it's small: a question and its sources), so it goes on with its length
    const chunks = [];
    let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size <= MAX_BODY) chunks.push(chunk); });
    req.on('end', () => {
      if (size > MAX_BODY) return deny(413, 'Too large');
      const body = Buffer.concat(chunks);
      const up = httpRequest({
        hostname: target.hostname.replace(/^\[|\]$/g, ''), port: target.port || 11434, path: api, method: req.method, agent: false,   // a fresh connection each time: no reused socket that Ollama already closed
        headers: req.method === 'GET' ? {} : { 'Content-Type': 'application/json', 'Content-Length': body.length },
      }, upRes => {
        res.writeHead(upRes.statusCode || 502, { 'Content-Type': upRes.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' });
        upRes.pipe(res);
      });
      up.on('error', () => { if (!res.headersSent) deny(502, 'Ollama is not running'); else res.end(); });
      res.on('close', () => up.destroy());   // the page stopped the answer
      up.end(req.method === 'GET' ? undefined : body);
    });
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => {
      log(`Second Brain is at http://127.0.0.1:${server.address().port}/ (close this window to stop it).`);
      done(server);
    });
  });
}

async function main(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '--ollama' || a === '--inbox' || a === '--upcoming' || a === '--notes') opts[a.slice(2)] = argv[++i];
    else if (a === '--no-open') opts.noOpen = true;
    else opts._.push(a);
  }
  const page = opts._[0] && resolve(opts._[0]);
  if (!page || !existsSync(page)) { console.log('Usage: node scripts/serve.mjs my-brain.html [--port 8742] [--ollama http://127.0.0.1:11434] [--inbox folder] [--upcoming upcoming.json] [--notes folder] [--no-open]'); return 1; }
  const inbox = opts.inbox ? resolve(opts.inbox) : null;
  const upcoming = opts.upcoming ? resolve(opts.upcoming) : null;
  const notes = opts.notes ? resolve(opts.notes) : null;
  let server;
  try { server = await startServer({ page, port: Number(opts.port || 8742), ollama: opts.ollama, inbox, upcoming, notes }); }
  catch (e) {
    if (e.code !== 'EADDRINUSE') { console.error(`Error: ${e.message}`); return 1; }
    server = await startServer({ page, port: 0, ollama: opts.ollama, inbox, upcoming, notes });   // that port is taken: any free one
  }
  if (!opts.noOpen) {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const [cmd, args, extra] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url], { windowsHide: true }]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {}];
    spawn(cmd, args, { stdio: 'ignore', detached: true, ...extra }).on('error', () => console.log(`Open ${url} in your browser.`)).unref();
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { if (code) process.exitCode = code; });
}
