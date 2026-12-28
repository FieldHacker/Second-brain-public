import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMacSync, listNotes, notePath, tailscaleAddress, macHash } from '../scripts/mac-sync.mjs';

function get(port, path, headers = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, agent: false, headers: { Host: `100.64.0.10:${port}`, ...headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', fail);
    req.end();
  });
}

function vault() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-mac-')), notes = join(dir, 'notes');
  mkdirSync(join(notes, 'School/Science/2026-27/Anatomy/Unit 4'), { recursive: true });
  mkdirSync(join(notes, '_To Delete')); mkdirSync(join(notes, '.obsidian'));
  writeFileSync(join(notes, 'School/Science/2026-27/Anatomy/Unit 4/Muscles + bones.md'), '# Muscles\n');
  writeFileSync(join(notes, 'Ideas.md'), '# Ideas\n');
  writeFileSync(join(notes, 'picture.png'), 'not a note');
  writeFileSync(join(notes, '_To Delete/Old.md'), '# old\n');
  writeFileSync(join(notes, '.obsidian/x.md'), 'hidden');
  writeFileSync(join(dir, 'brain.html'), '<!doctype html><title>the user · Second Brain</title>' + 'x'.repeat(5000));
  writeFileSync(join(dir, 'upcoming.json'), '{"items":[]}');
  const mac = join(dir, 'mac'); mkdirSync(mac);
  writeFileSync(join(mac, 'SecondBrain.swift'), 'print("hi")\r\n');
  writeFileSync(join(mac, 'build.sh'), 'echo build\r\n');
  writeFileSync(join(mac, 'icon.png'), Buffer.from([137, 80, 78, 71]));
  writeFileSync(join(mac, 'install.sh'), 'SERVER="@@SERVER@@"\r\necho "$SERVER"\n');
  writeFileSync(join(mac, 'install-atlas-texts-sync.sh'), 'echo texts\r\n');
  return { dir, notes, mac };
}

test('the Mac gets the notes, the page, the list and its own files, and nothing else', async () => {
  const v = vault();
  assert.deepEqual(listNotes(v.notes).map(n => n.p), ['Ideas.md', 'School/Science/2026-27/Anatomy/Unit 4/Muscles + bones.md']);
  const server = await startMacSync({ vault: v.notes, page: join(v.dir, 'brain.html'), upcoming: join(v.dir, 'upcoming.json'), allow: '127.0.0.1',
    host: '127.0.0.1', port: 0, macDir: v.mac, log: () => {} });
  const port = server.address().port;
  try {
    const m = JSON.parse((await get(port, '/manifest')).body);
    assert.equal(m.app, 'second-brain-sync');
    assert.deepEqual(m.notes.map(n => n.p), ['Ideas.md', 'School/Science/2026-27/Anatomy/Unit 4/Muscles + bones.md']);
    assert.ok(m.page.s > 5000 && m.page.t > 0 && m.upcoming.s > 0);
    assert.equal(m.mac.hash, macHash(v.mac));
    const zipped = await get(port, '/manifest', { 'Accept-Encoding': 'gzip' });
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.equal(JSON.parse(gunzipSync(zipped.body)).notes.length, 2);

    // a note by the manifest's path, percent-encoded the way the Mac sends it ("+" stays a plus)
    const note = await get(port, `/note?path=${encodeURIComponent('School/Science/2026-27/Anatomy/Unit 4/Muscles + bones.md').replace(/%2F/g, '/')}`);
    assert.equal(note.status, 200);
    assert.equal(note.body.toString(), '# Muscles\n');
    for (const bad of ['../brain.html', '/etc/passwd', 'School/../../brain.html', '_To Delete/Old.md', '.obsidian/x.md', 'picture.png', 'School\\x.md', 'Ideas.md/..', '']) {
      assert.equal((await get(port, `/note?path=${encodeURIComponent(bad)}`)).status, 400, bad);
    }
    assert.equal((await get(port, '/note?path=Missing.md')).status, 404);

    const page = await get(port, '/page', { 'Accept-Encoding': 'gzip' });
    assert.match(gunzipSync(page.body).toString(), /Second Brain/);
    assert.match((await get(port, '/page')).body.toString(), /Second Brain/);
    assert.equal((await get(port, '/upcoming')).body.toString(), '{"items":[]}');

    // the app's files with Unix line ends, and the installer pointed back at this server
    assert.equal((await get(port, '/app/SecondBrain.swift')).body.toString(), 'print("hi")\n');
    assert.equal((await get(port, '/app/hash')).body.toString(), macHash(v.mac));
    assert.equal((await get(port, '/app/icon.png')).headers['content-type'], 'image/png');
    assert.equal((await get(port, '/app/install.sh')).status, 404);
    // the sync agents' installers, with Unix line ends, and outside the app's hash
    assert.equal((await get(port, '/app/install-atlas-texts-sync.sh')).body.toString(), 'echo texts\n');
    assert.equal((await get(port, '/app/install-atlas-notes-sync.sh')).status, 404);
    const hash = macHash(v.mac);
    writeFileSync(join(v.mac, 'install-atlas-texts-sync.sh'), 'echo changed\n');
    assert.equal(macHash(v.mac), hash);
    assert.equal((await get(port, '/app/..%2Fbrain.html')).status, 404);
    const install = (await get(port, '/install')).body.toString();
    assert.equal(install, `SERVER="http://100.64.0.10:${port}"\necho "$SERVER"\n`);
    assert.doesNotMatch((await get(port, '/install', { Host: 'evil"$(rm -rf ~)"' })).body.toString(), /rm -rf/);
    assert.equal((await new Promise(done => { const r = request({ host: '127.0.0.1', port, path: '/manifest', method: 'POST', agent: false }, res => { res.resume(); done(res.statusCode); }); r.end(); })), 405);
  } finally { server.close(); }

  // anyone else is turned away
  const other = await startMacSync({ vault: v.notes, page: join(v.dir, 'brain.html'), allow: ['100.64.0.20'], host: '127.0.0.1', port: 0, macDir: v.mac, log: () => {} });
  try {
    assert.equal((await get(other.address().port, '/manifest')).status, 403);
    assert.equal((await get(other.address().port, '/note?path=Ideas.md')).status, 403);
  } finally { other.close(); }
  await assert.rejects(() => startMacSync({ vault: v.notes, page: 'x', allow: '', host: '127.0.0.1', port: 0, log: () => {} }));
});

test('it finds the Tailscale address and checks note paths', () => {
  assert.equal(tailscaleAddress({ lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], eth0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
    Tailscale: [{ address: 'fd7a:115c::1', family: 'IPv6', internal: false }, { address: '100.64.0.10', family: 'IPv4', internal: false }] }), '100.64.0.10');
  assert.equal(tailscaleAddress({ eth0: [{ address: '100.20.1.1', family: 'IPv4', internal: false }] }), null);   // not Tailscale's range
  const v = vault();
  assert.ok(notePath(v.notes, 'Ideas.md'));
  assert.equal(notePath(v.notes, 'a/./b.md'), null);
  assert.equal(notePath(v.notes, 'C:/x.md'.replace('C:', '')), null);
});
