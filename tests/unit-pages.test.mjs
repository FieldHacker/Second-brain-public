import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCoursePages, coursePlans } from '../scripts/course-pages.mjs';
import { summarizeUnits, words, unitTitle } from '../scripts/unit-pages.mjs';

const NOW = new Date(2026, 11, 9, 18, 0);   // Wednesday 9 December 2026
const put = (root, rel, text = '') => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };
const A = 'School/Science/2026-27/Anatomy', NS = `${A}/Canvas/Nervous System 1 & 2 Copy`;

function vault() {
  const v = mkdtempSync(join(tmpdir(), 'units-'));
  put(v, `${A}/Anatomy.md`, '---\nsource: apple-notes-hub\n---\n# Anatomy');
  put(v, `${A}/Canvas/Anatomy Canvas.md`, '---\nsource: canvas-hub\n---\nhub');
  put(v, `${A}/Canvas/First week business/Files/Syllabus.pdf`);
  put(v, `${A}/Canvas/Chapter 1/Files/Ch 1 Intro to Anatomy.pptx`);
  put(v, `${A}/Canvas/Chap 7 - Skeletal System/Files/Ch 7 Skeletal System.pptx`);
  put(v, `${A}/Canvas/Chap 7 - Skeletal System/Files/Bone markings.pdf`);
  put(v, `${A}/Canvas/Muscular System/Files/The Muscular System - 2018.pptx.pdf`);
  put(v, `${NS}/Files/NS Part 1 slides.pdf`);
  put(v, `${NS}/Files/Diagram of a neuron.pdf`);
  put(v, `${NS}/Nervous System Terminology Quiz.md`, '---\nsource: canvas\ntype: assignment\ndue: "2026-12-11T13:00:00Z"\nstatus: to do\n---\n# Nervous System Terminology Quiz');
  put(v, `${A}/Canvas/Announcements/2026-12-01 Hello.md`, '---\nsource: canvas\ntype: announcement\n---\nhi');
  put(v, `${A}/2026-10-27 Skeletal System Study Guide.md`, '---\ntitle: "Skeletal System Study Guide"\nsource: chatgpt\ncreated: 2026-10-27\n---\nOsteoblasts build bone.');
  put(v, `${A}/The Muscular System.md`, '---\nsource: apple-notes\ncreated: 2026-11-10\n---\nSarcomeres and motor units.');
  put(v, `${A}/Nervous System Day 1.m4a.md`, '---\nsource: apple-notes\ncreated: 2026-12-02\n---\n> [!recording] Nervous System Day 1.m4a, 40 min recording\nneurons');
  put(v, `${A}/Nervous System Day 1 - Study pack.md`, '---\nsource: study-pack\ncreated: 2026-12-03\n---\n# Day 1\n\n## Summary\n\n- Neurons carry signals.\n- Glia support neurons.\n\n## Key terms\n\n- **Axon**: the long part');
  put(v, `${A}/v=6-x.md`, '---\nsource: apple-notes\ncreated: 2026-12-01\n---\nv = 6 - x');
  put(v, `${A}/Study guides/Nervous System 1 & 2 - Study guide.md`, '---\nsource: unit-guide\ncourse: "Anatomy"\nunit: "Nervous System 1 & 2 Copy"\ntitle: "Nervous System 1 & 2 study guide"\n---\nguide');
  put(v, 'School/Science/2026-27/Physics/Canvas/Unit 2/Files/Unit 2 Forces.pdf');
  put(v, 'School/Science/2026-27/Physics/Canvas/Unit 1/Files/Kinematics.pdf');
  put(v, 'School/Science/2026-27/Physics/Canvas/Scope and Sequence/Files/Plan.pdf');
  put(v, 'School/Science/2026-27/Physics/Rotation/2026-10-04 Torque.md', '---\nsource: chatgpt\n---\nangular momentum');
  put(v, 'School/Math/2025-26/AP Calc AB/Unit 1 Limits/Limits.md', 'limits');
  return v;
}
const store = { items: [
  { title: 'Nervous System Terminology Quiz', kind: 'test', date: '2026-12-11', course: 'Anatomy', source: `[[${NS}/Nervous System Terminology Quiz]]` },
  { title: 'Skeletal system test', kind: 'test', date: '2026-12-08', course: 'Anatomy' },
  { title: 'Bring a lab coat', kind: 'task', date: '2026-12-12', course: 'Anatomy' },
  { title: 'Calc homework', kind: 'due', date: '2026-12-10', course: 'AP Calc BC' },
] };

test('units follow the teacher: Canvas modules in order, notes matched to them, tests and guides', () => {
  const v = vault();
  assert.equal(unitTitle('Nervous System 1 & 2 Copy'), 'Nervous System 1 & 2');
  assert.ok(words('Skeletal skeleton').size === 1 && words('the muscular muscles').has('musc'));
  const [anat, phys] = ['Anatomy', 'Physics'].map(c => coursePlans(v, store, { now: NOW }).find(p => p.course === c));
  assert.deepEqual(anat.units.map(u => u.name), ['First week business', 'Chapter 1', 'Chap 7 - Skeletal System', 'Muscular System', 'Nervous System 1 & 2 Copy']);
  assert.deepEqual(phys.units.map(u => u.name), ['Scope and Sequence', 'Unit 1', 'Unit 2'], 'numbered units by number, an unnumbered one first');
  const notesOf = name => anat.units.find(u => u.name === name).notes.map(n => n.title).sort();
  assert.deepEqual(notesOf('Chap 7 - Skeletal System'), ['Skeletal System Study Guide']);
  assert.deepEqual(notesOf('Muscular System'), ['The Muscular System']);
  assert.deepEqual(notesOf('Nervous System 1 & 2 Copy'), ['Nervous System Day 1 - Study pack', 'Nervous System Day 1.m4a']);
  assert.deepEqual(anat.unmatched.map(n => n.title), ['v=6-x']);
  assert.deepEqual(anat.items.map(i => i.title), ['Bring a lab coat'], 'what belongs to no unit stays with the course');
  assert.equal(coursePlans(v, store, { now: NOW }).some(p => p.course === 'AP Calc AB'), false, 'only this school year');
  const order = coursePlans(v, store, { now: NOW, canvasIndex: { courses: { 'school:1': { course: 'Physics', modules: [
    { name: 'Unit 2', position: 1 }, { name: 'Scope and Sequence', position: 3 }, { name: 'Unit 1', position: 2 }] } } } }).find(p => p.course === 'Physics');
  assert.deepEqual(order.units.map(u => u.name), ['Unit 2', 'Unit 1', 'Scope and Sequence'], "the Canvas index's own order wins");

  assert.ok(writeCoursePages(v, store, { now: NOW }) > 0);
  const page = readFileSync(join(v, `${A}/Units/Nervous System 1 & 2 Copy.md`), 'utf8');
  assert.match(page, /^title: "Anatomy: Nervous System 1 & 2"$/m);
  assert.match(page, /^source: unit-page$/m);
  assert.match(page, /^order: 5$/m);
  assert.match(page, /^next_test: "2026-12-11 Nervous System Terminology Quiz"$/m);
  assert.match(page, /\*\*Nervous System Terminology Quiz\*\*: Friday/);
  assert.match(page, /Study guide: \[\[School\/Science\/2026-27\/Anatomy\/Study guides\/Nervous System 1 & 2 - Study guide\|/);
  assert.match(page, /- Neurons carry signals\.\n- Glia support neurons\.\n\n\*From your lecture study packs\.\*/);
  assert.match(page, /Files: Diagram of a neuron\.pdf · NS Part 1 slides\.pdf/);
  assert.match(readFileSync(join(v, `${A}/Units/Chap 7 - Skeletal System.md`), 'utf8'), /\*\*Skeletal system test\*\*: was yesterday/);
  assert.ok(!existsSync(join(v, `${A}/Units/Study guides.md`)) && !existsSync(join(v, `${A}/Units/Announcements.md`)));
  assert.equal(readFileSync(join(v, `${A}/Anatomy.md`), 'utf8'), '---\nsource: apple-notes-hub\n---\n# Anatomy', 'a hub of the same name stays');
  const physPage = readFileSync(join(v, 'School/Science/2026-27/Physics/Physics.md'), 'utf8');
  assert.match(physPage, /## Units\n\n1\. \[\[School\/Science\/2026-27\/Physics\/Units\/Scope and Sequence\|Scope and Sequence\]\]/);
  assert.match(physPage, /### Not matched to a unit\n\n- \[\[.*\/Rotation\/2026-10-04 Torque\|Torque\]\]/);
  assert.equal(writeCoursePages(v, store, { now: NOW }), 0, 'unchanged pages are not rewritten');

  // a page the user edited is left alone; a page for a unit that's gone goes
  const muscle = join(v, `${A}/Units/Muscular System.md`);
  writeFileSync(muscle, readFileSync(muscle, 'utf8') + '\nMy own line.\n');
  put(v, `${A}/Units/Old unit.md`, readFileSync(join(v, `${A}/Units/Chapter 1.md`), 'utf8'));
  writeCoursePages(v, { items: [] }, { now: NOW });
  assert.match(readFileSync(muscle, 'utf8'), /My own line/);
  assert.ok(!existsSync(join(v, `${A}/Units/Old unit.md`)));
});

test('the local model sums up each unit once, the unit taught most recently first', async () => {
  const v = vault(), asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(JSON.parse(init.body).messages[0].content);
    return { ok: true, json: async () => ({ message: { content: JSON.stringify({ learned: ['Neurons fire action potentials.'], focus: ['Label a neuron'] }) } }) };
  };
  const plans = () => coursePlans(v, store, { now: NOW });
  put(v, `${A}/Nervous System Day 1.m4a.md`, `---\nsource: apple-notes\ncreated: 2026-12-02\n---\n${'The neuron has dendrites, a cell body and an axon. '.repeat(12)}`);
  const s = {};
  const done = await summarizeUnits(v, plans(), s, { ollama: 'http://x', model: 'm', now: NOW, fetchImpl, max: 1, year: '2026-27' });
  assert.deepEqual(done, [`${A}#Nervous System 1 & 2 Copy`]);
  assert.match(asked[0], /"Nervous System 1 & 2"[\s\S]*Neurons carry signals[\s\S]*NS Part 1 slides\.pdf/);
  assert.deepEqual(s.units[done[0]].learned, ['Neurons fire action potentials.']);
  assert.deepEqual(await summarizeUnits(v, plans(), s, { ollama: 'http://x', model: 'm', now: NOW, fetchImpl, max: 1, year: '2026-27' }).then(d => d.filter(k => k === done[0])), [], 'unchanged units are not asked again');
  writeCoursePages(v, { ...store, units: s.units }, { now: NOW });
  const page = readFileSync(join(v, `${A}/Units/Nervous System 1 & 2 Copy.md`), 'utf8');
  assert.match(page, /- Neurons fire action potentials\.\n\n\*Summed up by m on 2026-12-09/);
  assert.match(page, /### What to study\n\n- Label a neuron/);
  assert.match(page, /^gist: "Neurons fire action potentials\."$/m);
});

test("a day-only Canvas due date is that day here, not the evening before", () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const v = vault();
    put(v, `${NS}/Reflex lab.md`, '---\nsource: canvas\ntype: assignment\ndue: "2030-03-12"\n---\n# Reflex lab');
    writeCoursePages(v, store, { now: NOW });
    assert.match(readFileSync(join(v, `${A}/Units/Nervous System 1 & 2 Copy.md`), 'utf8'), /Reflex lab\]\] · due 2030-03-12/);
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('My notes from Notion and what tests lean on are no unit of a course without Canvas', () => {
  const v = mkdtempSync(join(tmpdir(), 'units-')), c = 'School/Science/2026-27/Robotics';
  put(v, `${c}/Robotics.md`, '---\nsource: apple-notes-hub\n---\n# Robotics');
  put(v, `${c}/Gears/Gears.md`, '---\nsource: apple-notes\n---\ngear ratios');
  put(v, `${c}/Notion notes/Gears - My notes.md`, '---\nsource: notion\n---\nmy words');
  put(v, `${c}/What tests lean on.md`, '---\nsource: test-pattern\n---\n- 2026-12-01 | topics: gears');
  const plan = coursePlans(v, { items: [] }, NOW);
  const text = JSON.stringify([...(plan.values?.() || plan)]);
  assert.match(text, /"name":"Gears"/);
  assert.doesNotMatch(text, /"name":"Notion notes"/);
  assert.doesNotMatch(text, /What tests lean on/);
});
