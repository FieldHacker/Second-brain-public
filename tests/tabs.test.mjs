import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { upcomingItems, upcomingForPage, todayGroups, whenText, sinceText, recentNotes, schoolPlace, sourceLabel,
  courseCards, courseItems, currentUnit, courseYears, currentSchoolYear, daysFromToday } from '../src/tabs.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date(2026, 11, 9, 10, 0);   // Wednesday 9 December 2026, local time
const day = n => { const d = new Date(2026, 11, 9 + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

test('upcoming items are cleaned: known kinds, real days, web links only', () => {
  const items = upcomingItems({ items: [
    { title: '  Lab   report ', date: day(1), kind: 'due', course: 'Anatomy', url: 'https://canvas.example/a/1', time: '09:30' },
    { title: 'Bad link', date: day(2), kind: 'party', url: 'javascript:alert(1)', time: '9am' },
    { title: 'No date', date: 'soon' }, { date: day(1) }, null,
  ] });
  assert.deepEqual(items.map(i => [i.title, i.kind, i.url, i.time]), [['Lab report', 'due', 'https://canvas.example/a/1', '09:30'], ['Bad link', 'task', '', '']]);
  assert.equal(upcomingForPage({ items: [{ title: 'old', date: day(-30) }, { title: 'soon', date: day(3) }, { title: 'far', date: day(200) }] }, now).length, 1);
});

test('Today groups open items like the Upcoming note and words the days', () => {
  const items = upcomingItems([
    { title: 'Missed lab', date: day(-2), kind: 'due' }, { title: 'Ancient', date: day(-10) }, { title: 'Quiz already taken', date: day(-1), kind: 'test' },
    { title: 'Essay', date: day(0), kind: 'due', time: '23:59' }, { title: 'Anatomy test', date: day(1), kind: 'test', time: '08:00' },
    { title: 'Read ch. 5', date: day(4) }, { title: 'Project', date: day(10), kind: 'due' }, { title: 'Done thing', date: day(1), done: true },
    { title: 'Way later', date: day(30) },
  ]);
  const groups = todayGroups(items, now);
  assert.deepEqual(groups.map(g => [g.key, g.items.map(i => i.title)]), [
    ['overdue', ['Missed lab']], ['today', ['Essay']], ['tomorrow', ['Anatomy test']], ['week', ['Read ch. 5']], ['later', ['Project']]]);
  assert.equal(whenText(day(0), '23:59', now), 'Today at 11:59 PM');
  assert.equal(whenText(day(1), '08:00', now), 'Tomorrow at 8 AM');
  assert.equal(whenText(day(-2), '', now), '2 days ago');
  assert.equal(whenText(day(4), '', now), 'Sunday');
  assert.equal(whenText(day(10), '', now), 'Sat, Dec 19');
  assert.equal(daysFromToday(day(31), now), 31);
  assert.equal(sinceText(now.getTime() - 20e3, now.getTime()), 'just now');
  assert.equal(sinceText(now.getTime() - 5 * 60e3, now.getTime()), '5 min ago');
  assert.equal(sinceText(now.getTime() - 3 * 3600e3, now.getTime()), '3 h ago');
});

const node = (path, extra = {}) => ({ path, title: path.split('/').pop().replace(/\.md$/, ''), created: now.getTime() - 30 * 864e5, updated: now.getTime() - 30 * 864e5, meta: {}, ...extra });

test('new notes leave out what the tools write about other notes', () => {
  const fresh = now.getTime() - 3600e3;
  const nodes = [
    node('School/Science/2026-27/Anatomy/Unit 4/Muscles.md', { updated: fresh, meta: { source: 'apple-notes' } }),
    node('Upcoming.md', { updated: fresh, meta: { source: 'upcoming' } }),
    node('School/Science/2026-27/Anatomy/Anatomy.md', { updated: fresh, meta: { source: 'course-page' } }),
    node('School/Science/2026-27/Anatomy/Canvas/Lab 3.md', { updated: fresh, meta: { source: 'canvas' } }),
    node('Ideas/Old.md'),
    node('Inbox/From texts.md', { updated: fresh - 60e3 }),
    node('Builds/Hub.md', { updated: fresh, meta: { source: 'apple-notes-hub' } }),
  ];
  assert.deepEqual(recentNotes(nodes, now.getTime()), [0, 5]);
  assert.equal(sourceLabel('apple-notes'), 'Apple Notes');
  assert.equal(sourceLabel('', 'Inbox/From texts.md'), 'Texts');
  assert.equal(sourceLabel('chatgpt'), 'ChatGPT');
  assert.deepEqual(schoolPlace(nodes[0].path), { subject: 'Science', year: '2026-27', course: 'Anatomy' });
  assert.equal(schoolPlace('Ideas/Old.md'), null);
});

test('a card per course, with its unit pages in order, study guides, notes, new notes and next thing due', () => {
  const fresh = now.getTime() - 2 * 864e5;
  const A = 'School/Science/2026-27/Anatomy';
  const nodes = [
    node(`${A}/Anatomy.md`, { meta: { source: 'apple-notes-hub' } }),
    node(`${A}/Bones.md`),
    node(`${A}/Muscles.md`, { created: fresh, updated: fresh }),
    node(`${A}/Canvas/Chap 7/Reading.md`, { meta: { source: 'canvas' } }),
    node(`${A}/Units/Nervous System 1 & 2 Copy.md`, { title: 'Anatomy: Nervous System 1 & 2', meta: { source: 'unit-page', unit: 'Nervous System 1 & 2 Copy', order: 2,
      gist: 'Neurons fire.', test: `${day(2)} Nervous quiz`, latest: day(-1), counts: '3 notes' } }),
    node(`${A}/Units/Chap 7.md`, { title: 'Anatomy: Chap 7', meta: { source: 'unit-page', unit: 'Chap 7', order: 1, latest: day(-40) } }),
    node(`${A}/Study guides/Nervous - Study guide.md`, { meta: { source: 'unit-guide', unit: 'Nervous System 1 & 2 Copy' } }),
    node('School/Math/2026-27/AP Calc BC/AP Calc BC.md', { meta: { source: 'course-page' } }),
    node('School/Math/2025-26/AP Calc AB/AP Calc AB.md', { meta: { source: 'course-page' } }),
    node('School/Math/2025-26/AP Calc AB/Limits.md'),
    node('School/Courses.md', { meta: { source: 'course-page' } }),
    node('Ideas/Anatomy art.md'),
  ];
  const items = upcomingItems([
    { title: 'Unit 4 test', date: day(2), kind: 'test', course: 'Anatomy' },
    { title: 'Lab report', date: day(5), kind: 'due', course: 'Anatomy' },
    { title: 'Old lab', date: day(-1), kind: 'due', course: 'Anatomy' },
    { title: 'Done', date: day(1), kind: 'due', course: 'Anatomy', done: true },
    { title: 'Problem set', date: day(9), kind: 'due', course: 'AP Calc BC' },
  ]);
  const cards = courseCards(nodes, items, now);
  assert.deepEqual(cards.map(c => [c.name, c.subject, c.year, c.i, c.notes, c.units.length, c.fresh, c.next?.title || null, c.soon]), [
    ['Anatomy', 'Science', '2026-27', 0, 2, 2, 1, 'Unit 4 test', 2],
    ['AP Calc BC', 'Math', '2026-27', 7, 0, 0, 0, 'Problem set', 0],
    ['AP Calc AB', 'Math', '2025-26', 8, 1, 0, 0, null, 0]]);
  const anat = cards[0];
  assert.deepEqual(anat.units.map(u => [u.title, u.order, u.guide, u.test?.title || null]), [['Chap 7', 1, null, null], ['Nervous System 1 & 2', 2, 6, 'Nervous quiz']]);
  assert.equal(currentUnit(anat, now)?.title, 'Nervous System 1 & 2', 'the unit with notes in the last three weeks');
  assert.deepEqual(courseItems(items, anat, now).map(i => i.title), ['Old lab', 'Unit 4 test', 'Lab report']);
  assert.equal(currentSchoolYear(now), '2026-27');
  assert.equal(currentSchoolYear(new Date(2027, 3, 1)), '2026-27');
  const years = courseYears(cards, now);
  assert.deepEqual(years.map(y => [y.year, y.current, y.cards.map(c => c.name)]), [
    ['2026-27', true, ['AP Calc BC', 'Anatomy']], ['2025-26', false, ['AP Calc AB']]]);
  assert.deepEqual(courseCards([node('Ideas/x.md')], items, now), []);
});

test('the page carries the upcoming list kept beside it, and leaves it out when asked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-tabs-')), vault = join(dir, 'notes');
  mkdirSync(join(vault, 'School/Science/2026-27/Anatomy'), { recursive: true });
  writeFileSync(join(vault, 'School/Science/2026-27/Anatomy/Anatomy.md'), '---\nsource: course-page\n---\n# Anatomy\n');
  mkdirSync(join(dir, '.pipeline'));
  const soon = new Date(Date.now() + 2 * 864e5);
  const date = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;
  writeFileSync(join(dir, '.pipeline/upcoming.json'), JSON.stringify({ items: [{ id: 'a1', title: 'Unit 4 test', kind: 'test', date, course: 'Anatomy', note: 'private', added: 'x' }] }));
  const graphOf = file => JSON.parse(readFileSync(file, 'utf8').match(/<script type="application\/json" id="graph">([\s\S]*?)<\/script>/)[1]);
  const build = (...args) => execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), vault, ...args], { encoding: 'utf8' });
  build('--out', join(dir, 'brain.html'));
  const g = graphOf(join(dir, 'brain.html'));
  assert.deepEqual(g.upcoming.items, [{ id: 'a1', title: 'Unit 4 test', kind: 'test', date, time: '', course: 'Anatomy', source: '', url: '', done: false }]);
  assert.ok(g.upcoming.at > 0);
  build('--out', join(dir, 'off.html'), '--upcoming', 'off');
  assert.equal(graphOf(join(dir, 'off.html')).upcoming, undefined);
  // a page built elsewhere has no list, and the tabs say so instead of failing
  build('--out', join(dir, 'other', 'brain.html'));
  assert.equal(graphOf(join(dir, 'other', 'brain.html')).upcoming, undefined);
});
