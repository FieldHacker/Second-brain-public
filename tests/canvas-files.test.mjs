import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canvasFiles, writeCanvasFileNotes, hashOf } from '../scripts/canvas-files.mjs';
import { Brain, queryTerms, numberedNames } from '../scripts/brain-core.mjs';
import { run } from '../scripts/upcoming.mjs';
import { writeCoursePages } from '../scripts/course-pages.mjs';
import { pdf, pptx, docx, odt, odp } from './file-fixtures.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PHYS = 'School/Science/2026-27/Physics/Canvas';
const put = (vault, rel, data) => { mkdirSync(dirname(join(vault, rel)), { recursive: true }); writeFileSync(join(vault, rel), data); };

// Two physics units with a homework PDF each, slides, a file outside any module, and calc's own Unit 5 homework.
function vault() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-canvas-files-')), v = join(dir, 'notes');
  put(v, `${PHYS}/Unit 5/Files/Unit 5 HW.pdf`, pdf([['Physics: Rotation practice', '1. A wheel spins.'], ['5. A uniform rod of mass 2 kg pivots about one end.', '6. Explain why.']]));
  put(v, `${PHYS}/Unit 4/Files/Unit 4 HW.pdf`, pdf([['Physics: Energy practice', '1. A block slides.'], ['5. A spring launches a cart.']]));
  put(v, `${PHYS}/Unit 50/Files/Unit 50 HW.pdf`, pdf([['Not a real unit']]));
  put(v, `${PHYS}/Unit 5/Files/Rotation slides.pptx`, pptx());
  put(v, `${PHYS}/Files/Syllabus.docx`, docx());
  put(v, `${PHYS}/Unit 5/Files/diagram.png`, 'png');
  put(v, `${PHYS}/Physics Canvas.md`, '---\nsource: canvas-hub\n---\n# Physics Canvas\n\n## Units\n\n- Unit 4 and Unit 5\n');
  put(v, 'School/Math/2026-27/AP Calculus BC/Canvas/Unit 5/Files/Unit 5 HW.pdf', pdf([['Related rates practice', '1. A ladder slides.']]));
  put(v, '_To Delete/Old/Canvas/Files/old.pdf', pdf([['old']]));
  put(v, 'Life/Groceries.md', '# Groceries\n\nMilk and rice.\n');
  return { dir, v };
}

test('each Canvas file gets a note beside it with its course, unit and text, and only once', async () => {
  const { v } = vault();
  assert.deepEqual(canvasFiles(v).map(f => [f.rel.split('/Canvas/')[1], f.course, f.unit]), [
    ['Unit 5/Files/Unit 5 HW.pdf', 'AP Calculus BC', 'Unit 5'],
    ['Files/Syllabus.docx', 'Physics', ''],
    ['Unit 4/Files/Unit 4 HW.pdf', 'Physics', 'Unit 4'],
    ['Unit 5/Files/Rotation slides.pptx', 'Physics', 'Unit 5'],
    ['Unit 5/Files/Unit 5 HW.pdf', 'Physics', 'Unit 5'],
    ['Unit 50/Files/Unit 50 HW.pdf', 'Physics', 'Unit 50'],
  ], 'pictures, notes and the _To Delete folder are left out');
  const r = await writeCanvasFileNotes(v);
  assert.equal(r.written.length, 6);
  const note = readFileSync(join(v, PHYS, 'Unit 5/Files/Unit 5 HW.pdf.md'), 'utf8');
  assert.match(note, /^---\ntitle: "Unit 5 HW\.pdf"\nsource: canvas-file\ntype: file\ncourse: "Physics"\nunit: "Unit 5"\nfile: "Unit 5 HW\.pdf"\nfile_kind: pdf\n/);
  assert.match(note, /\npages: 2\n/);
  assert.match(note, /The text of Unit 5 HW\.pdf \(PDF, 2 pages, homework\), a file from Canvas for Physics, Unit 5\. \[Open the file\]\(<Unit 5 HW\.pdf>\) · \[\[Physics Canvas\]\]/);
  assert.match(note, /## Page 2\n\n~~~text\n5\. A uniform rod of mass 2 kg pivots about one end\.\n6\. Explain why\.\n~~~/);
  assert.equal(note.match(/^import_hash: (\w+)$/m)[1], hashOf(note));
  const slides = readFileSync(join(v, PHYS, 'Unit 5/Files/Rotation slides.pptx.md'), 'utf8');
  assert.match(slides, /## Slide 1\n\n~~~text\nTorque\n[\s\S]*Speaker notes:\nThe lever arm is perpendicular\.\n~~~\n\n## Slide 2\n/);
  assert.match(readFileSync(join(v, PHYS, 'Files/Syllabus.docx.md'), 'utf8'), /unit: ""\n[\s\S]*## Text\n\n~~~text\nUnit 5 Homework & Practice\n1\. Find the angular momentum\./);
  // nothing changed: nothing is written
  const again = await writeCanvasFileNotes(v);
  assert.deepEqual([again.written.length, again.same], [0, 6]);
});

test('OpenDocument and RTF files from Canvas get their notes too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-canvas-odf-')), v = join(dir, 'notes');
  put(v, `${PHYS}/Unit 5/Files/HW Unit 5.odt`, odt());
  put(v, `${PHYS}/Unit 5/Files/2.8 Rotation.odp`, odp());
  put(v, 'School/Science/2026-27/Anatomy/Canvas/Files/Chap 6 guided notes.rtf', '{\\rtf1\\ansi {\\fonttbl{\\f0 Arial;}}Tissues\\par Epithelial tissue\\par}');
  const r = await writeCanvasFileNotes(v);
  assert.equal(r.written.length, 3);
  const hw = readFileSync(join(v, PHYS, 'Unit 5/Files/HW Unit 5.odt.md'), 'utf8');
  assert.match(hw, /file_kind: odt\n/);
  assert.match(hw, /The text of HW Unit 5\.odt \(OpenDocument text, homework\), a file from Canvas for Physics, Unit 5\./);
  assert.match(hw, /## Text\n\n~~~text\nUnit 5 Homework & Practice\n1\. Find the speed when v = Δx\/Δt\.\n2\. Find the torque\./);
  assert.match(readFileSync(join(v, PHYS, 'Unit 5/Files/2.8 Rotation.odp.md'), 'utf8'), /\(OpenDocument slides, 2 slides\)[\s\S]*## Slide 1\n\n~~~text\nTorque\n1\. τ = r F sin θ/);
  assert.match(readFileSync(join(v, 'School/Science/2026-27/Anatomy/Canvas/Files/Chap 6 guided notes.rtf.md'), 'utf8'), /\(Rich Text document\)[\s\S]*~~~text\nTissues\nEpithelial tissue\n~~~/);
});

test('a changed file is read again, an edited note is kept, and a note it did not write is never touched', async () => {
  const { v } = vault();
  await writeCanvasFileNotes(v);
  const hw4 = join(v, PHYS, 'Unit 4/Files/Unit 4 HW.pdf');
  writeFileSync(hw4, pdf([['Physics: Energy practice, version 2']]));
  utimesSync(hw4, new Date(2031, 0, 1), new Date(2031, 0, 1));
  const edited = join(v, PHYS, 'Unit 5/Files/Rotation slides.pptx.md');
  writeFileSync(edited, readFileSync(edited, 'utf8') + '\nMy own note about torque.\n');
  const mine = join(v, PHYS, 'Files/Syllabus.docx.md');
  writeFileSync(mine, '---\ntitle: My syllabus notes\n---\nHand-written.\n');
  const calc = join(v, 'School/Math/2026-27/AP Calculus BC/Canvas/Unit 5/Files/Unit 5 HW.pdf');
  utimesSync(calc, new Date(2031, 0, 1), new Date(2031, 0, 1));
  const editedSlides = join(v, PHYS, 'Unit 5/Files/Rotation slides.pptx');
  utimesSync(editedSlides, new Date(2031, 0, 1), new Date(2031, 0, 1));
  const r = await writeCanvasFileNotes(v);
  assert.deepEqual(r.written.map(p => p.split('/').pop()).sort(), ['Unit 4 HW.pdf.md', 'Unit 5 HW.pdf.md']);
  assert.equal(r.kept, 1);
  assert.match(readFileSync(join(v, PHYS, 'Unit 4/Files/Unit 4 HW.pdf.md'), 'utf8'), /version 2/);
  assert.match(readFileSync(edited, 'utf8'), /My own note about torque/);
  assert.equal(readFileSync(mine, 'utf8'), '---\ntitle: My syllabus notes\n---\nHand-written.\n');
  // a failure that isn't the file's (the PDF reader missing) writes nothing, so the next run tries again
  const { v: v3 } = vault();
  const broken = await writeCanvasFileNotes(v3, { read: async () => { throw Object.assign(new Error("Cannot find package 'unpdf'"), { code: 'ERR_MODULE_NOT_FOUND' }); } });
  assert.deepEqual([broken.written.length, broken.failed], [0, 6]);
  assert.equal((await writeCanvasFileNotes(v3)).written.length, 6);
  // past the time budget, the rest wait for the next run
  const { v: v2 } = vault();
  let t = 0;
  const slow = await writeCanvasFileNotes(v2, { budgetMs: 7, clock: () => (t += 5) });
  assert.deepEqual([slow.written.length, slow.left], [1, 5]);
});

test('search finds "physics unit 5 homework question 5" by course, unit and file name, not unit 4 or unit 50', async () => {
  const { dir, v } = vault();
  await writeCanvasFileNotes(v);
  const index = join(dir, 'index.json');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), v, '--out', join(dir, 'page.html'), '--index', index, '--owner', 'Test'], { encoding: 'utf8' });
  const brain = new Brain({ index, notes: v, arms: 'School' });
  const top = q => brain.search({ query: q, limit: 8 }).results[0]?.path;
  assert.equal(top('physics unit 5 homework question 5'), `${PHYS}/Unit 5/Files/Unit 5 HW.pdf.md`);
  assert.equal(top('physics unit 4 hw'), `${PHYS}/Unit 4/Files/Unit 4 HW.pdf.md`);
  assert.equal(top('calc unit 5 homework'), 'School/Math/2026-27/AP Calculus BC/Canvas/Unit 5/Files/Unit 5 HW.pdf.md');
  assert.equal(top('torque slides'), `${PHYS}/Unit 5/Files/Rotation slides.pptx.md`);
  const unit5 = brain.search({ query: 'unit 5', limit: 8 }).results;
  assert.ok(unit5.length && unit5.every(x => !/Unit 50|Unit 4\//.test(x.path)), 'unit 5 never matches unit 50 or unit 4');
  // reading the note gives the page with question 5
  const page = brain.read({ path: `${PHYS}/Unit 5/Files/Unit 5 HW.pdf.md`, section: 'Page 2' });
  assert.match(page.text, /5\. A uniform rod/);
  assert.deepEqual(brain.read({ path: `${PHYS}/Unit 5/Files/Unit 5 HW.pdf.md` }).sections.map(s => s.heading), ['Page 1', 'Page 2']);
});

test('search words: numbers keep their word, plurals and school abbreviations match', () => {
  const t = q => queryTerms(q).map(x => [x.label, x.alts.map(a => a.s)]);
  assert.deepEqual(t('physics unit 5 homework question 5'), [
    ['physics', ['physic']], ['unit 5', ['unit 5']], ['homework', ['homework', 'hw']], ['question 5', ['question 5', 'q 5', 'q5']],
  ]);
  assert.deepEqual(t('HW3 ch 12 notes 5.3 covid19 2026'), [
    ['hw 3', ['hw3', 'hw 3', 'homework 3']], ['ch 12', ['ch 12', 'ch12', 'chapter 12']], ['notes', ['note']], ['5.3', ['5.3']], ['covid19', ['covid19']], ['2026', ['2026']],
  ]);
  assert.deepEqual(t('calc 5 class focus a 6'), [['calc', ['calc']], ['class', ['class']], ['focus', ['focus']]], 'a lone digit after another word says too little');
  assert.deepEqual(t('what is a'), []);
});

test('upcoming.mjs writes the file notes on its run and rebuilds the page when there are new ones', async () => {
  const { dir, v } = vault();
  const o = { vault: v, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', noAi: true, rebuild: join(dir, 'no-rebuild-here.mjs') };
  const logs = [];
  const r = await run(o, { now: new Date(2030, 2, 11, 18, 0), log: m => logs.push(m) });
  assert.equal(r.fileNotes.length, 6);
  assert.ok(existsSync(join(v, PHYS, 'Unit 5/Files/Unit 5 HW.pdf.md')));
  assert.ok(logs.some(l => /6 Canvas file notes written/.test(l)));
  const again = await run(o, { now: new Date(2030, 2, 11, 18, 15), log: () => {} });
  assert.equal(again.fileNotes.length, 0);
});

test('a unit page lists a file once, linked to its text, and never as a Canvas page', async () => {
  const { v } = vault();
  await writeCanvasFileNotes(v);
  writeCoursePages(v, { items: [] }, { now: new Date(2026, 11, 9, 18, 0) });
  const page = readFileSync(join(v, 'School/Science/2026-27/Physics/Units/Unit 5.md'), 'utf8');
  assert.match(page, /- Files: \[\[School\/Science\/2026-27\/Physics\/Canvas\/Unit 5\/Files\/Rotation slides\.pptx\|Rotation slides\.pptx\]\] · \[\[[^\]]*Unit 5 HW\.pdf\|Unit 5 HW\.pdf\]\]/);
  assert.doesNotMatch(page, /^- \[\[[^\]]*\.pdf\|/m);
});

test('search: a lone number after any word puts the note named for it first', () => {
  const hit = (q, name) => numberedNames(q).some(re => re.test(name));
  assert.ok(hit('nervous system 3', 'nervous system 3 & 4') && hit('nervous system 4 guide', 'nervous system 3 & 4') && hit('nervous systems 4', 'nervous system 3, 4 and 5'));
  assert.ok(!hit('nervous system 3', 'nervous system 1 & 2') && !hit('nervous system 3', 'nervous system 30') && !hit('nervous system 3', 'nervous ecosystem 3'));
  assert.deepEqual([numberedNames('unit 5'), numberedNames('a 6'), numberedNames('sat 1400')], [[], [], []], 'unit 5 is one search word already');
  const dir = mkdtempSync(join(tmpdir(), 'names-')), v = join(dir, 'v'), index = join(dir, 'index.json');
  mkdirSync(join(v, 'School'), { recursive: true });
  const body = 'The nervous system carries signals. The nervous system has a brain.\n';
  writeFileSync(join(v, 'School', 'Nervous System 1 & 2 study guide.md'), `# Nervous System 1 & 2 study guide\n\n${body.repeat(2)}`);
  writeFileSync(join(v, 'School', 'Nervous System 3 & 4 study guide.md'), `# Nervous System 3 & 4 study guide\n\n${body}${'Other words about hearing and sight. '.repeat(20)}`);
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), v, '--out', join(dir, 'page.html'), '--index', index, '--owner', 'Test'], { encoding: 'utf8' });
  const brain = new Brain({ index, notes: v, arms: 'School' }), top = query => brain.search({ query }).results[0].note;
  assert.match(top('nervous system 1'), /1 & 2/);
  assert.match(top('nervous system 3'), /3 & 4/);
  assert.match(top('nervous system 4 study guide'), /3 & 4/);
});

test('the connector gives the day it was here: an evening note is not dated the next day', () => {
  const dir = mkdtempSync(join(tmpdir(), 'days-')), index = join(dir, 'index.json');
  const at = Date.parse('2026-12-25T02:30:00Z');   // Dec 24, 9:30 PM in New York
  writeFileSync(index, JSON.stringify({ app: 'second-brain-index', version: 1, notes: [{ title: 'Evening chat', path: 'School/Evening chat.md', folder: 'School', created: at, updated: at }], passages: [{ note: 0, heading: '', text: 'torque', section: 0 }] }));
  const code = `import { Brain } from ${JSON.stringify(new URL('../scripts/brain-core.mjs', import.meta.url).href)};
    const b = new Brain({ index: process.argv[1], arms: 'School' }), days = o => b.search({ query: 'torque', ...o }).results.map(r => r.last_changed);
    console.log(JSON.stringify([days({}), days({ after: '2026-12-24', before: '2026-12-24' }), days({ after: '2026-12-25' }), days({ before: '2026-12-23' })]));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code, index], { encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' } });
  assert.deepEqual(JSON.parse(out), [['2026-12-24'], ['2026-12-24'], [], []]);
});
