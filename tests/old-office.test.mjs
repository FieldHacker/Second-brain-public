// Old .ppt and .doc files. The two samples in fixtures/ hold made-up text and were saved by LibreOffice in the
// "97-2003" formats (the .ppt is gzipped: LibreOffice pads it to 460 KB).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileText } from '../scripts/file-text.mjs';
import { pptPages, docLines, openCompound, realKind } from '../scripts/old-office.mjs';
import { writeCanvasFileNotes, renderFileNote, hashOf } from '../scripts/canvas-files.mjs';
import { docx, pptx, rtf } from './file-fixtures.mjs';

const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const PPT = gunzipSync(fixture('lecture-slides.ppt.gz')), DOC = fixture('guided-notes.doc');
const dir = mkdtempSync(join(tmpdir(), 'sb-old-'));
const file = (name, data) => { const p = join(dir, name); writeFileSync(p, data); return p; };

test('old PowerPoint: a section per slide with its speaker notes; Symbol and Wingdings characters as they look', async () => {
  const t = await fileText(file('lecture.ppt', PPT));
  assert.equal(t.kind, 'ppt');
  assert.equal(t.total, 2);
  assert.equal(t.note, undefined);
  assert.deepEqual(t.pages, [
    { label: 'Slide 1', text: 'Sample slides: nerve cells\nNa⁺ goes out → K⁺ comes in\nangle θ\n\nSpeaker notes:\nThree out, two in.' },
    { label: 'Slide 2', text: 'Second slide\nThe café “resting” voltage' },
  ]);
});

test('old Word: list numbers written in, table rows, a link shown by its words, Symbol characters', async () => {
  const t = await fileText(file('guided.doc', DOC));
  assert.equal(t.kind, 'doc');
  assert.equal(t.note, undefined);
  assert.equal(t.text, [
    'Sample guided notes: nerve cells',
    '1. Name the two ions the pump moves.',
    '  (a) which one goes out',
    '  (b) which one comes in',
    '2. What is the café “resting” voltage?',
    'Ion | Where it starts',
    'Na⁺ | outside the cell',
    'See the diagram, angle θ.',
    'Name:\tPeriod:',
  ].join('\n'));
});

test('a newer file saved under an old name is read as what it is', async () => {
  const word = await fileText(file('really-docx.doc', docx()));
  assert.equal(word.kind, 'doc');   // the name's kind, so the Canvas notes don't read it again every run
  assert.match(word.text, /^Unit 5 Homework & Practice\n1\. Find the angular momentum\./);
  assert.equal((await fileText(file('really-pptx.ppt', pptx()))).pages.length, 2);
  assert.match((await fileText(file('really-rtf.doc', rtf()))).text, /1\. Find the torque\./);
  assert.equal((await fileText(file('page.doc', '<html><body><p>From a web page</p></body></html>'))).text, 'From a web page');
  assert.equal(realKind(DOC, 'doc'), 'doc');
});

test('a password, a file that is something else and a damaged file say so, and damage never hangs the reader', async () => {
  // the "encrypted" flag in Word's header: find the stream by its first bytes and set the bit
  const locked = Buffer.from(DOC), at = locked.indexOf(Buffer.from([0xec, 0xa5]));
  locked[at + 11] |= 1;
  assert.equal((await fileText(file('locked.doc', locked))).note, 'the file has a password');
  // PowerPoint marks it in the "Current User" stream
  const user = Buffer.from(PPT), mark = user.indexOf(Buffer.from([0x5f, 0xc0, 0x91, 0xe3]));
  user.writeUInt32LE(0xf3d1c4df, mark);
  assert.equal((await fileText(file('locked.ppt', user))).note, 'the file has a password');
  assert.match((await fileText(file('other.doc', 'just some bytes'))).note, /couldn't be read \(it isn't an old Office file\)/);
  assert.match((await fileText(file('swapped.ppt', DOC))).note, /no slides in it/);
  assert.throws(() => openCompound(Buffer.alloc(0)));
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 300; i++) {
    for (const [src, read] of [[DOC, docLines], [PPT, pptPages]]) {
      const bad = Buffer.from(src);
      for (let k = 0; k < 20; k++) bad[rnd(k % 2 ? 4096 : bad.length)] = rnd(256);
      try { read(i % 5 ? bad : bad.subarray(0, rnd(bad.length))); } catch (e) { assert.ok(e instanceof Error); }
    }
  }
});

test('Canvas notes: one that said an old file could not be read is written again, once; the rest are left alone', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'sb-old-vault-')), rel = 'School/Science/2026-27/Biology/Canvas/Unit 1/Files';
  const ppt = join(vault, rel, 'Lecture.ppt'), txt = join(vault, rel, 'Read me.txt'), mine = join(vault, rel, 'Edited.doc');
  mkdirSync(dirname(ppt), { recursive: true });
  writeFileSync(ppt, PPT); writeFileSync(txt, 'plain'); writeFileSync(mine, DOC);
  // the notes the version before this one left
  const before = (path, name) => {
    const st = statSync(path), text = renderFileNote({ name, course: 'Biology', unit: 'Unit 1', size: st.size, modified: new Date(st.mtimeMs).toISOString(),
      result: { kind: 'old', pages: [], total: 0, text: '', note: "old files can't be read yet" } });
    return text.replace(/\n---\n/, `\nimport_hash: ${hashOf(text)}\n---\n`);
  };
  writeFileSync(`${ppt}.md`, before(ppt, 'Lecture.ppt'));
  writeFileSync(`${mine}.md`, before(mine, 'Edited.doc') + 'My own line\n');
  const first = await writeCanvasFileNotes(vault);
  assert.deepEqual(first.written.sort(), [`${rel}/Lecture.ppt.md`, `${rel}/Read me.txt.md`]);
  assert.equal(first.kept, 1);   // a note he edited stays his
  const note = readFileSync(`${ppt}.md`, 'utf8');
  assert.match(note, /file_kind: ppt\n/);
  assert.match(note, /\(PowerPoint slides, 2 slides\)/);
  assert.match(note, /## Slide 1\n\n~~~text\nSample slides: nerve cells\n/);
  const again = await writeCanvasFileNotes(vault);
  assert.deepEqual([again.written, again.same, again.kept], [[], 2, 1]);
});
