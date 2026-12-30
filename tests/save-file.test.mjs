// Saving and reading the shared lists (scripts/save-file.mjs): never half a file, never an empty list over a good one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inTurn, patiently, readSaved, removeFile, saveWhole } from '../scripts/save-file.mjs';
import { loadStore, saveStore } from '../scripts/upcoming-core.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'sb-save-'));
const busy = code => Object.assign(new Error(code), { code });

test('a file another program holds is tried again, and other errors are not', () => {
  let n = 0;
  assert.equal(patiently(() => { if (++n < 4) throw busy(['EPERM', 'EBUSY', 'EACCES'][n - 1]); return 'saved'; }), 'saved');
  assert.equal(n, 4);
  assert.throws(() => patiently(() => { throw busy('EBUSY'); }, 100), { code: 'EBUSY' }, 'it gives up in the end');
  n = 0;
  assert.throws(() => patiently(() => { n++; throw busy('ENOSPC'); }), { code: 'ENOSPC' });
  assert.equal(n, 1);
});

test('a save that fails leaves the old file and nothing beside it', () => {
  const dir = tmp(), file = join(dir, 'new folder', 'list.json');
  saveWhole(file, '{"a":1}');
  assert.equal(readFileSync(file, 'utf8'), '{"a":1}');
  const folder = join(dir, 'taken.json'); mkdirSync(join(folder, 'inside'), { recursive: true });
  assert.throws(() => saveWhole(folder, 'x'));
  assert.deepEqual(readdirSync(dir).sort(), ['new folder', 'taken.json']);
});

test('a damaged list is kept beside the new one, and a byte order mark is no damage', () => {
  const file = join(tmp(), 'upcoming.json'), half = '{"items": [{"title": "Lab rep';
  assert.equal(readSaved(file), null);
  writeFileSync(file, '\uFEFF{"items":[{"id":"a","title":"Lab report","date":"2030-01-02"}, null]}');   // saved by PowerShell
  assert.deepEqual(loadStore(file).items.map(i => i.title), ['Lab report']);
  assert.ok(!existsSync(`${file}.damaged`));
  writeFileSync(file, half);
  const store = loadStore(file);
  assert.deepEqual(store.items, []);
  saveStore(file, store);
  assert.deepEqual(loadStore(file).items, []);
  assert.equal(readFileSync(`${file}.damaged`, 'utf8'), half);
});

test('a lock left behind by a crash does not stop a save, and a step may take its turn inside another', () => {
  const file = join(tmp(), 'upcoming.json'), lock = `${file}.saving.lock`, old = new Date(Date.now() - 60000);
  writeFileSync(lock, ''); utimesSync(lock, old, old);
  assert.equal(inTurn(file, () => inTurn(file, () => 'saved')), 'saved');
  assert.ok(!existsSync(lock));
  writeFileSync(lock, '');   // someone is saving right now and takes too long
  assert.equal(inTurn(file, () => 'late', { wait: 60 }), 'late');
  assert.ok(existsSync(lock), 'the other one keeps its lock');
  assert.throws(() => inTurn(join(tmp(), 'x.json'), () => { throw new Error('no'); }), /no/);
});

test('taking away a file that is in use fails as an error, whatever its name, and never ends the program', { skip: process.platform !== 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-remove-')), file = join(dir, 'made up 😀 笔记.md'); writeFileSync(file, 'x');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const quoted = `'${file.replace(/'/g, "''")}'`, holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$f = [IO.File]::Open(${quoted}, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [void][Console]::In.ReadLine(); $f.Close()`, 'utf16le').toString('base64')], { windowsHide: true });
  await new Promise(done => holder.stdout.once('data', done));
  const lib = new URL('../scripts/save-file.mjs', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { removeFile } from ${JSON.stringify(lib)}; try { removeFile(${JSON.stringify(file)}); } catch (e) { console.log(e.code); }`], { encoding: 'utf8', windowsHide: true });
  await new Promise(done => { holder.once('close', done); holder.stdin.end('\n'); });
  assert.equal(r.status, 0, 'the program ended by itself'); assert.match(r.stdout, /EBUSY|EPERM|EACCES/);
});

test('taking away a file: gone is fine, a folder is an error, and note files are not taken away with rmSync', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-remove-')), file = join(dir, 'made up 😀.md'); writeFileSync(file, 'x');
  try { removeFile(file); assert.equal(existsSync(file), false); removeFile(file); assert.throws(() => removeFile(dir)); }
  finally { rmSync(dir, { recursive: true, force: true }); }
  for (const f of ['save-file', 'unit-pages']) assert.doesNotMatch(readFileSync(new URL(`../scripts/${f}.mjs`, import.meta.url), 'utf8'), /rmSync\(/, f);
});
