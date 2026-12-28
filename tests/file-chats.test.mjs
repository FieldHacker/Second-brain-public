import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileChats, folderChoices, schoolYear, placementFor, parseFolder } from '../scripts/file-chats.mjs';
import { hashOf, withHash } from '../scripts/import-chatgpt.mjs';

const chatNote = (id, title, created, body) => withHash(`---\ntitle: ${title}\ncreated: ${created}\nsource: chatgpt\nconversation_id: ${id}\ntags: [chatgpt]\n---\n\n${body}\n`);

function vault() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-file-'));
  for (const f of ['School/Math/2026-27/AP Calc BC Honors/Unit 3', 'School/Science/2026-27/Anatomy', 'Builds/3D printing', '_To Delete/Old', 'School/Science/2026-27/Anatomy/Canvas'])
    mkdirSync(join(dir, ...f.split('/')), { recursive: true });
  writeFileSync(join(dir, 'School', 'calc.md'), chatNote('c1', 'Related rates', '2026-10-02T10:00:00Z', 'A ladder slides down a wall...'));
  writeFileSync(join(dir, 'Builds', 'ender.md'), chatNote('c2', 'Ender homing', '2026-11-02T10:00:00Z', 'The Z axis won\'t home.'));
  writeFileSync(join(dir, 'Builds', 'mystery.md'), chatNote('c3', 'Hello', '2026-11-03T10:00:00Z', 'hi'));
  writeFileSync(join(dir, 'Builds', 'mine.md'), '# my own note\n');
  return dir;
}

test('folder choices skip archives and Canvas, and bare areas', () => {
  const f = folderChoices(vault());
  assert.ok(f.includes('School/Math/2026-27/AP Calc BC Honors/Unit 3'));
  assert.ok(f.includes('Builds/3D printing'));
  assert.ok(!f.some(x => /To Delete|Canvas/.test(x)));
  assert.ok(!f.includes('Builds'));
});

test('school years start in August, and folders become front matter', () => {
  assert.equal(schoolYear('2026-09-03'), '2026-27');
  assert.equal(schoolYear('2026-05-01'), '2025-26');
  assert.deepEqual(placementFor('School/Math/2026-27/AP Calc BC Honors/Unit 3'), { subject: 'Math', year: '2026-27', course: 'AP Calc BC Honors', unit: 'Unit 3' });
  assert.deepEqual(placementFor('Builds/3D printing'), { area: 'Builds', group: '3D printing' });
  assert.equal(parseFolder('{"folder": "builds/3d printing"}', ['Builds/3D printing']), 'Builds/3D printing');
  assert.equal(parseFolder('{"folder": "Made/Up"}', ['Builds/3D printing']), null);
});

test('loose chats are moved into the folder the model picks, and stay updatable', async () => {
  const dir = vault();
  const answers = { 'Related rates': 'School/Math/2026-27/AP Calc BC Honors/Unit 3', 'Ender homing': 'Builds/3D printing', Hello: null };
  const ask = async messages => JSON.stringify({ folder: answers[messages[1].content.match(/^Title: (.*)$/m)[1]] });
  const dry = await fileChats({ notes: dir, ask, dryRun: true, log: () => {} });
  assert.deepEqual([dry.loose, dry.filed, dry.left], [3, 2, 1]);
  assert.ok(existsSync(join(dir, 'School', 'calc.md')), 'a dry run moves nothing');
  const s = await fileChats({ notes: dir, ask, log: () => {} });
  assert.equal(s.filed, 2);
  const calc = readFileSync(join(dir, 'School', 'Math', '2026-27', 'AP Calc BC Honors', 'Unit 3', 'calc.md'), 'utf8');
  assert.match(calc, /^course: AP Calc BC Honors$/m);
  assert.match(calc, /^year: "2026-27"$/m);
  assert.equal(calc.match(/^import_hash: (\w+)$/m)[1], hashOf(calc), 'filing is not an edit');
  assert.ok(existsSync(join(dir, 'Builds', '3D printing', 'ender.md')));
  assert.ok(existsSync(join(dir, 'Builds', 'mystery.md')), 'no fit: left where it was');
  assert.ok(existsSync(join(dir, 'Builds', 'mine.md')), 'notes you wrote are never moved');
  // filed chats aren't loose any more
  assert.equal((await fileChats({ notes: dir, ask, log: () => {} })).loose, 1);
});
