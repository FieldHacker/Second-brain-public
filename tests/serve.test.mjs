import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, inboxNotes } from '../scripts/serve.mjs';

// A raw request, so the test controls Host and Origin the way another website or a rebinding trick would.
function call(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, agent: false, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', fail);
    if (body) req.write(body);
    req.end();
  });
}

test('the launcher serves the page and passes only model requests to Ollama', async () => {
  const seen = [];
  const ollama = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === '/api/tags') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"models":[{"name":"qwen3:8b"}]}'); }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"message":{"content":"Hel"}}\n');
      setTimeout(() => res.end('{"message":{"content":"lo"},"done":true}\n'), 20);
    });
  });
  await new Promise(r => ollama.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'sb-serve-'));
  const page = join(dir, 'brain.html');
  writeFileSync(page, '<!doctype html><title>Test Second Brain</title>');
  const server = await startServer({ page, port: 0, ollama: `http://127.0.0.1:${ollama.address().port}`, log: () => {} });
  const port = server.address().port, self = `http://127.0.0.1:${port}`;
  const json = { 'Content-Type': 'application/json', Origin: self };
  try {
    const home = await call(port);
    assert.equal(home.status, 200);
    assert.match(home.body, /Test Second Brain/);
    assert.equal(home.headers['x-frame-options'], 'DENY');
    assert.equal(home.headers['cache-control'], 'no-store');

    assert.match((await call(port, { path: '/ollama/api/tags' })).body, /qwen3:8b/);
    const chat = await call(port, { method: 'POST', path: '/ollama/api/chat', headers: json, body: '{"model":"qwen3:8b"}' });
    assert.equal(chat.status, 200);
    assert.equal(chat.body, '{"message":{"content":"Hel"}}\n{"message":{"content":"lo"},"done":true}\n');   // streamed through whole

    // refused: anything but the four model requests, other sites, other host names, other content types
    assert.equal((await call(port, { method: 'POST', path: '/ollama/api/pull', headers: json, body: '{}' })).status, 403);
    assert.equal((await call(port, { method: 'DELETE', path: '/ollama/api/delete', headers: json, body: '{}' })).status, 403);
    assert.equal((await call(port, { method: 'POST', path: '/ollama/api/chat', headers: { ...json, Origin: 'https://evil.example' }, body: '{}' })).status, 403);
    assert.equal((await call(port, { method: 'POST', path: '/ollama/api/chat', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await call(port, { method: 'POST', path: '/ollama/api/chat', headers: { ...json, 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await call(port, { headers: { Host: 'evil.example' } })).status, 421);
    assert.equal((await call(port, { path: '/etc/passwd' })).status, 404);
    assert.deepEqual(seen, ['GET /api/tags', 'POST /api/chat']);

    // Ollama stopped: a clear answer instead of a hang
    await new Promise(r => ollama.close(r));
    const down = await call(port, { path: '/ollama/api/tags' });
    assert.equal(down.status, 502);
    assert.match(down.body, /not running/);
  } finally {
    server.close();
    ollama.close();
  }
  await assert.rejects(startServer({ page, port: 0, ollama: 'http://192.168.1.5:11434', log: () => {} }), /on this computer/);
});

test('Home sees the notes waiting in the inbox, and nothing else can ask for them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-inbox-')), box = join(dir, 'Inbox');
  mkdirSync(box);
  writeFileSync(join(box, '2026-12-01 Pump oil.md'), '---\ntitle: "Pump oil"\ncreated: 2026-12-01T09:00:00-05:00\nsource: codex\nstatus: proposed\n---\n\nChange the pump oil every 300 hours.\n');
  writeFileSync(join(box, '2026-12-03 Router.md'), '---\ntitle: Router\ncreated: 2026-12-03T21:30:00-05:00\nsource: atlas\nstatus: proposed\n---\n\nThe router key is sk-live1234567890abcdefghij now.\n');
  writeFileSync(join(box, 'notes.txt'), 'not a note');
  const notes = inboxNotes(box);
  assert.deepEqual(notes.map(n => [n.title, n.from]), [['Router', 'Atlas'], ['Pump oil', 'Codex']]);
  assert.equal(notes[0].preview, 'The router key is [hidden] now.');
  assert.deepEqual(inboxNotes(join(dir, 'missing')), []);

  const page = join(dir, 'brain.html');
  writeFileSync(page, '<!doctype html><title>Test</title>');
  const withBox = await startServer({ page, port: 0, inbox: box, log: () => {} });
  const without = await startServer({ page, port: 0, log: () => {} });
  try {
    const port = withBox.address().port;
    const ok = await call(port, { path: '/inbox', headers: { 'X-Second-Brain': 'page' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.equal(JSON.parse(ok.body).notes.length, 2);
    assert.equal((await call(port, { path: '/inbox' })).status, 403);
    assert.equal((await call(port, { path: '/inbox', headers: { 'X-Second-Brain': 'page', Host: 'evil.example:80' } })).status, 421);
    assert.equal((await call(without.address().port, { path: '/inbox', headers: { 'X-Second-Brain': 'page' } })).status, 404);
  } finally { withBox.close(); without.close(); }
});

test('the tabs get the latest upcoming list, only from the page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up-')), page = join(dir, 'brain.html'), list = join(dir, 'upcoming.json');
  writeFileSync(page, '<!doctype html><title>Test Second Brain</title>');
  writeFileSync(list, JSON.stringify({ items: [{ id: 'x', title: 'Unit 4 test', date: '2026-12-10', kind: 'test' }], shown: {} }));
  const withList = await startServer({ page, port: 0, upcoming: list, log: () => {} });
  const without = await startServer({ page, port: 0, log: () => {} });
  try {
    const port = withList.address().port;
    const ok = await call(port, { path: '/upcoming', headers: { 'X-Second-Brain': 'page' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { items: [{ id: 'x', title: 'Unit 4 test', date: '2026-12-10', kind: 'test' }] });
    assert.equal((await call(port, { path: '/upcoming' })).status, 403);
    assert.equal((await call(port, { path: '/upcoming', headers: { 'X-Second-Brain': 'page', Host: 'evil.example:80' } })).status, 421);
    assert.equal((await call(without.address().port, { path: '/upcoming', headers: { 'X-Second-Brain': 'page' } })).status, 404);
  } finally { withList.close(); without.close(); }
});

test('the page can share a course through the launcher, and nothing else can', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-serve-share-')), notes = join(dir, 'Notes'), course = join(notes, 'School/Science/2026-27/Anatomy');
  mkdirSync(course, { recursive: true });
  writeFileSync(join(course, 'Lecture.md'), '---\nsource: "apple-notes"\n---\n# Lecture\nBONE_TEXT');
  const page = join(dir, 'brain.html');
  writeFileSync(page, '<!doctype html><title>x</title>');
  const shown = [];
  const server = await startServer({ page, port: 0, notes, reveal: p => shown.push(p), log: () => {} });
  const port = server.address().port, h = { 'Content-Type': 'application/json', 'X-Second-Brain': 'page' };
  try {
    assert.equal((await call(port, { method: 'POST', path: '/share', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const r = await call(port, { method: 'POST', path: '/share', headers: h, body: JSON.stringify({ subjects: ['Anatomy'] }) });
    assert.equal(r.status, 200);
    assert.equal(shown.length, 1);
    assert.match(shown[0], /Shared/);
    assert.equal((await call(port, { method: 'POST', path: '/share', headers: h, body: '{"subjects":["Nope"]}' })).status, 400);
  } finally { server.close(); }
});
