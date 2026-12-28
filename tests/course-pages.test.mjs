import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findCourses, writeCoursePages, schoolYear } from '../scripts/course-pages.mjs';

const NOW = new Date(2026, 11, 9, 18, 0);
const put = (root, rel, text) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };

test('course pages: due items, recent notes, units, Canvas modules, and a courses index by year', () => {
  const v = mkdtempSync(join(tmpdir(), 'cp-'));
  const c = 'School/Science/2026-27/Anatomy';
  put(v, `${c}/Unit 1 Bones/Skeleton.md`, '---\ntitle: "Skeleton"\ncreated: 2026-11-01\n---\nbones');
  put(v, `${c}/Unit 2 Muscles/Muscle types.md`, '---\ntitle: "Muscle types"\ncreated: 2026-12-05\n---\nmuscles');
  put(v, `${c}/Canvas/Week 3/Reading.md`, '---\ntitle: "Reading"\nsource: canvas\n---\nx');
  put(v, 'School/Math/2025-26/AP Calc AB/Unit 1 Limits/Limits.md', 'limits');
  put(v, 'School/Other/2025-26/Budgeting/Plan.md', 'money');
  put(v, 'School/Arts/2026-27/Ceramics/Canvas/Intro/Clay.md', 'clay');
  const store = { items: [
    { title: 'Bones test', kind: 'test', date: '2026-12-11', course: 'Anatomy', source: `[[${c}/Unit 1 Bones/Skeleton]]` },
    { title: 'Done lab', kind: 'due', date: '2026-12-10', course: 'Anatomy', done: true },
    { title: 'Other class', kind: 'due', date: '2026-12-10', course: 'Ceramics' },
  ] };
  assert.equal(schoolYear(NOW), '2026-27');
  assert.deepEqual(findCourses(v, ['Ceramics']).map(x => x.course), ['Ceramics', 'AP Calc AB', 'Anatomy']);
  assert.equal(writeCoursePages(v, store, { known: ['Ceramics'], now: NOW }), 6, '4 course files and a unit page for each Canvas module this year');
  const page = readFileSync(join(v, c, 'Anatomy.md'), 'utf8');
  assert.match(page, /source: course-page/);
  assert.match(page, /\*\*Test:\*\* Bones test — Friday/);
  assert.doesNotMatch(page, /Done lab|Other class/);
  const recent = page.split('## Recent notes')[1].split('## Units')[0];
  assert.ok(recent.indexOf('Muscle types') < recent.indexOf('Skeleton'), 'newest note first');
  assert.match(page, /## Units\n\n1\. \[\[School\/Science\/2026-27\/Anatomy\/Units\/Week 3\|Week 3\]\] · 0 notes/, "this year: the teacher's units");
  assert.match(page, /### Not matched to a unit\n\n- \[\[.*\|Muscle types\]\]\n- \[\[.*\|Skeleton\]\]/);
  assert.ok(existsSync(join(v, c, 'Units/Week 3.md')));
  const calc = readFileSync(join(v, 'School/Math/2025-26/AP Calc AB/AP Calc AB.md'), 'utf8');
  assert.match(calc, /### Unit 1 Limits\n\n- \[\[School\/Math\/2025-26\/AP Calc AB\/Unit 1 Limits\/Limits\|Limits\]\]/, 'past years keep their folders');
  const idx = readFileSync(join(v, 'School/Courses.md'), 'utf8');
  assert.ok(idx.indexOf('Anatomy') < idx.indexOf('## 2025-26') && idx.indexOf('AP Calc AB') > idx.indexOf('## 2025-26'));
  assert.ok(!existsSync(join(v, 'School/Other/2025-26/Budgeting/Budgeting.md')));
  assert.equal(writeCoursePages(v, store, { known: ['Ceramics'], now: NOW }), 0, 'unchanged pages are not rewritten');
  put(v, 'School/Math/2025-26/AP Calc AB/AP Calc AB.md', 'my own note');
  writeCoursePages(v, store, { now: NOW });
  assert.equal(readFileSync(join(v, 'School/Math/2025-26/AP Calc AB/AP Calc AB.md'), 'utf8'), 'my own note', 'never overwrites a real note');
});
