import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadStore, mergeItems, listUpcoming, whenLabel, sameThing, renderNote, prune, resolveWhen } from '../scripts/upcoming-core.mjs';
import { canvasItems, run, saidInText } from '../scripts/upcoming.mjs';
import { upcomingTools, createServer } from '../scripts/brain-mcp.mjs';

const NOW = new Date(2030, 2, 11, 18, 0);   // Monday 11 March 2030, 6 PM local

test('when labels count local days', () => {
  assert.equal(whenLabel('2030-03-11', NOW), 'today');
  assert.equal(whenLabel('2030-03-12', NOW), 'tomorrow');
  assert.equal(whenLabel('2030-03-10', NOW), 'yesterday');
  assert.match(whenLabel('2030-03-14', NOW), /^Thursday \(in 3 days\)$/);
});

test('the same test from Canvas and a transcript is listed once, and done stays done', () => {
  assert.ok(sameThing({ date: '2030-03-12', title: 'Anatomy test' }, { date: '2030-03-12', title: 'anatomy unit 4 test' }));
  assert.ok(!sameThing({ date: '2030-03-12', title: 'Anatomy test' }, { date: '2030-03-13', title: 'Anatomy test' }));
  const store = { items: [], scanned: {} };
  assert.equal(mergeItems(store, [{ title: 'Anatomy unit 4 test', kind: 'test', date: '2030-03-12', source: '[[School/Anatomy/Unit 4/Lecture]]' }], NOW), 1);
  store.items[0].done = true;
  assert.equal(mergeItems(store, [{ title: 'Anatomy test', kind: 'test', date: '2030-03-12', source: 'canvas', time: '09:00' }], NOW), 0);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].done, true);
  assert.equal(store.items[0].time, '09:00');
  assert.equal(listUpcoming(store, { now: NOW }).length, 0);
  assert.equal(listUpcoming(store, { now: NOW, include_done: true })[0].when, 'tomorrow at 09:00');
});

test('Canvas items: due dates in local time, submitted ones done, tests recognised', () => {
  const index = { courses: { 'cps:1': { course: 'Anatomy', assignments: [
    { id: 7, name: 'Lab report', due: new Date(2030, 2, 12, 23, 59).toISOString(), status: 'to do', path: 'School/Anatomy/Canvas/Lab report.md' },
    { id: 8, name: 'Unit 4 Quiz', due: new Date(2030, 2, 13, 9, 30).toISOString(), status: 'submitted' },
    { id: 9, name: 'Old one', due: new Date(2029, 0, 1).toISOString(), status: 'to do' },
  ] } } };
  const items = canvasItems(index, NOW);
  assert.equal(items.length, 2);
  assert.deepEqual([items[0].date, items[0].kind, items[0].done, items[0].source], ['2030-03-12', 'due', false, '[[School/Anatomy/Canvas/Lab report]]']);
  assert.deepEqual([items[1].kind, items[1].done, items[1].time], ['test', true, '09:30']);
});

test('the extractor reads changed notes once with the local model and writes the store, the note and the mirror', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up-')), vault = join(dir, 'notes');
  mkdirSync(join(vault, 'School/Anatomy/Unit 4'), { recursive: true });
  mkdirSync(join(vault, 'ChatGPT'), { recursive: true });
  writeFileSync(join(vault, 'School/Anatomy/Unit 4/Lecture 12.md'), '---\ncreated: 2030-03-11\nsource: apple-notes\ncourse: "Anatomy"\n---\n# Lecture 12\n\nOkay everyone, remember the unit 4 test is tomorrow, so study the muscles.\n');
  writeFileSync(join(vault, 'ChatGPT/Old chat.md'), '---\nsource: chatgpt\n---\n# Old chat\n\nA test tomorrow, long ago.\n');
  for (const f of ['School/Anatomy/Unit 4/Lecture 12.md', 'ChatGPT/Old chat.md']) utimesSync(join(vault, f), NOW, NOW);
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    assert.equal(body.model, 'qwen3:14b'); assert.equal(body.think, false);
    assert.match(body.messages[0].content, /exact words of the text that say the day/);
    assert.doesNotMatch(body.messages[0].content, /Today is/, 'the model is not asked to do date sums');
    return { ok: true, json: async () => ({ message: { content: JSON.stringify({ items: [
      { title: 'Anatomy unit 4 test', kind: 'test', when: 'tomorrow', evidence: 'the unit 4 test is tomorrow' },
      { title: 'Past thing', kind: 'due', when: 'March 1' },
    ] }) } }) };
  };
  const o = { vault, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', mirror: join(dir, 'Documents/Atlas/upcoming.json'), ollama: 'http://x', model: 'qwen3:14b', sinceDays: 7, maxNotes: 30 };
  const log = () => {};
  await run(o, { now: NOW, fetchImpl, log });
  assert.equal(calls.length, 1, 'only the Apple note is read; imported chats are skipped');
  const store = loadStore(o.store);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].course, 'Anatomy');
  assert.match(readFileSync(join(vault, 'Upcoming.md'), 'utf8'), /\*\*tomorrow\*\*: Anatomy unit 4 test \(Anatomy\) 📝 test/);
  assert.ok(existsSync(o.mirror));
  await run(o, { now: NOW, fetchImpl, log });
  assert.equal(calls.length, 1, 'an unchanged note is not read again');
});

test('assistants add, list and tick off reminders through the MCP tools', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'sb-up-')), 'upcoming.json');
  const up = upcomingTools(path, () => NOW);
  assert.equal(up.add({ title: 'Walk the dog', date: '2030-03-11', time: '19:00' }, 'chatgpt').ok, true);
  assert.equal(up.add({ title: 'Too late', date: '2030-03-01' }).ok, false);
  assert.equal(up.add({ title: 'No date' }).ok, false);
  const list = up.list();
  assert.equal(list.items[0].when, 'today at 19:00');
  assert.equal(list.items[0].via, 'chatgpt');
  assert.equal(up.done({ title: 'dog' }).done, true);
  assert.equal(up.list().items.length, 0);
  assert.equal(up.done({ id: list.items[0].id, undo: true }).done, false);

  const server = createServer({ brain: { inbox: null, handoffs: null }, upcoming: path });
  const names = server.tools.map(t => t.name);
  assert.ok(['upcoming', 'add_reminder', 'mark_done'].every(n => names.includes(n)));
  const init = server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 't' } } });
  assert.match(init.result.instructions, /call upcoming once/);
  const bad = server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'upcoming', arguments: { include_done: 'yes' } } });
  assert.equal(bad.result.isError, true);
  const plain = createServer({ brain: { inbox: null, handoffs: null } });
  assert.ok(!plain.tools.some(t => t.name === 'upcoming'));
});

test('the note groups what is overdue, close and later, and old items are forgotten', () => {
  const store = { items: [], scanned: {} };
  mergeItems(store, [
    { title: 'Essay', kind: 'due', date: '2030-03-10' }, { title: 'Quiz', kind: 'test', date: '2030-03-12' },
    { title: 'Project', kind: 'due', date: '2030-03-20' }, { title: 'Ancient', kind: 'due', date: '2030-02-01' },
  ], NOW);
  prune(store, NOW);
  assert.equal(store.items.length, 3);
  const note = renderNote(store, NOW);
  assert.ok(note.indexOf('## Overdue') < note.indexOf('## Today and tomorrow') && note.indexOf('## Today and tomorrow') < note.indexOf('## Later'));
});

test('ticking a box in the note marks it done, unticking brings it back, and an AI\'s mark_done in between is kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up-')), vault = join(dir, 'notes'), note = join(vault, 'Upcoming.md');
  mkdirSync(vault, { recursive: true });
  const o = { vault, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', noAi: true };
  const up = upcomingTools(o.store, () => NOW, note);
  up.add({ title: 'Lab report', date: '2030-03-12', kind: 'due' });
  up.add({ title: 'Walk the dog', date: '2030-03-11' });
  await run(o, { now: NOW, log: () => {} });
  const ids = Object.fromEntries(loadStore(o.store).items.map(i => [i.title, i.id]));
  // an assistant ticks off the dog walk; the note on disk still shows it open
  up.done({ title: 'dog' });
  // the user ticks the lab report in the note
  writeFileSync(note, readFileSync(note, 'utf8').replace(/- \[ \](.*<!-- id:(\w+) -->)/g, (all, rest, id) => id === ids['Lab report'] ? `- [x]${rest}` : all));
  assert.equal(up.list().items.length, 0, 'the tick counts at once, and the dog walk stays done');
  await run(o, { now: NOW, log: () => {} });
  const text = readFileSync(note, 'utf8');
  assert.match(text, /## Done[\s\S]*- \[x\].*Lab report[\s\S]*- \[x\].*Walk the dog|## Done[\s\S]*- \[x\].*Walk the dog[\s\S]*- \[x\].*Lab report/);
  // he unticks the lab report
  writeFileSync(note, text.replace(new RegExp(`- \\[x\\](.*<!-- id:${ids['Lab report']} -->)`), '- [ ]$1'));
  await run(o, { now: NOW, log: () => {} });
  const items = loadStore(o.store).items;
  assert.equal(items.find(i => i.title === 'Lab report').done, false);
  assert.equal(items.find(i => i.title === 'Walk the dog').done, true);
});

test('dates are worked out in code from the day something was said, and never guessed', () => {
  const mon = '2026-12-07';   // a Monday
  const cases = { 'tomorrow': '2026-12-08', 'quiz tomorrow, 1st period': '2026-12-08', 'day after tomorrow': '2026-12-09', 'tonight': '2026-12-07',
    'Friday': '2026-12-11', 'this Friday': '2026-12-11', 'Monday': '2026-12-14', 'next Wednesday': '2026-12-16',
    'next week, probably Wednesday or Thursday': '2026-12-16', 'Wednesday or Thursday': '2026-12-09', 'in two weeks': '2026-12-21', 'in 3 days': '2026-12-10',
    'on the 15th': '2026-12-15', 'Monday the 14th': '2026-12-14', 'Dec. 12': '2026-12-12', '15th of December': '2026-12-15', '12/15': '2026-12-15',
    'Jan 5': '2027-01-05', '2026-12-18': '2026-12-18', 'end of the week': '2026-12-11',
    'soon': '', 'next week': '', 'later this unit': '', 'the 2nd period': '', '2/30': '' };
  for (const [words, want] of Object.entries(cases)) assert.equal(resolveWhen(words, mon), want, words);
  assert.equal(resolveWhen('next Friday', '2026-12-06'), '2026-12-11', 'from a Sunday, next week starts the next day');
  assert.ok(saidInText('next Wednesday', 'The terminology quiz is next Wednesday.'));
  assert.ok(saidInText('Dec 12th', 'due December 12'));
  assert.ok(!saidInText('Dec 9', 'a diagram like the one on the quiz'), 'a day the text never says is dropped');
  assert.ok(!saidInText('', 'tomorrow'));
});

test('the extractor skips AI-written summaries, screens recent Canvas announcements, and waits during game mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up2-')), vault = join(dir, 'notes');
  const course = join(vault, 'School/Science/2029-30/Anatomy'), ann = join(vault, 'School/Tech/2029-30/Honors Engineering/Canvas/Announcements');
  mkdirSync(course, { recursive: true }); mkdirSync(ann, { recursive: true });
  mkdirSync(join(vault, 'School/Tech/2029-30/Honors Engineering/Canvas/Unit 3'), { recursive: true });
  const files = {
    [join(course, 'Nervous System Day 1.m4a.md')]: '---\ncreated: 2030-03-07\nupdated: 2030-03-11\nsource: apple-notes\ncourse: "Anatomy"\n---\n# Nervous System Day 1\n\nThe terminology quiz is next Wednesday. This diagram is like the one on the quiz. Diagram quizzes come soon.\n',
    [join(course, 'Anatomy Teacher comments.md')]: '---\nsource: apple-notes-teacher-comments\ntags: [hub, teacher-comments, apple-notes]\n---\n# Anatomy Teacher comments\n\n## [[Nervous System Day 1.m4a]] (2030-03-11)\n\n- This is a diagram very similar to what you will see on the quiz.\n',
    [join(ann, '2030-03-10 Chair project.md')]: '---\nsource: canvas\ntype: announcement\ncourse: "Honors Engineering"\nposted: 2030-03-10\ncanvas_url: "https://canvas.example/a/1"\ntags: [canvas, announcement]\n---\n# Chair project\n\n*Ms. S, Sunday 10 March.* [Open in Canvas](https://canvas.example/a/1) · [[Honors Engineering Canvas]]\n\nBring cardboard **tomorrow**; the chair sketch is due Friday.\n',
    [join(ann, '2030-03-09 Have a good weekend.md')]: '---\nsource: canvas\ntype: announcement\ncourse: "Honors Engineering"\nposted: 2030-03-09\n---\n# Have a good weekend\n\nGreat work this week, everyone. Enjoy the sunshine!\n',
    [join(ann, '2030-01-05 Welcome back.md')]: '---\nsource: canvas\ntype: announcement\nposted: 2030-01-05\n---\n# Welcome back\n\nTest on Friday.\n',
    [join(vault, 'School/Tech/2029-30/Honors Engineering/Canvas/Unit 3/Page.md')]: '---\nsource: canvas\n---\n# A Canvas page\n\nQuiz tomorrow.\n',
  };
  for (const [f, t] of Object.entries(files)) { writeFileSync(f, t); utimesSync(f, NOW, NOW); }
  const read = [];
  const fetchImpl = async (url, init) => {
    const content = JSON.parse(init.body).messages[0].content; read.push(content);
    const screen = /Canvas announcement from Honors Engineering/.test(content);
    if (screen) assert.match(content, /"important" is true only if/);
    else assert.doesNotMatch(content, /"important"/, 'only announcements are screened');
    const answer = /Chair project/.test(content)   // the model calls it unimportant, but a due date in it overrules that
      ? { items: [{ title: 'Chair sketch', kind: 'due', when: 'Friday', evidence: 'the chair sketch is due Friday' }], important: false, why: 'Bring cardboard tomorrow.' }
      : screen ? { items: [], important: false, why: 'Just a greeting.' }
      : { items: [{ title: 'Terminology quiz', kind: 'test', when: 'next Wednesday', evidence: 'The terminology quiz is next Wednesday' },
        { title: 'Nervous system quiz', kind: 'test', when: '2030-03-12', evidence: 'like the one on the quiz' },
        { title: 'Diagram quizzes', kind: 'test', when: 'soon' }] };
    return { ok: true, json: async () => ({ message: { content: JSON.stringify(answer) } }) };
  };
  const o = { vault, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', ollama: 'http://x', model: 'qwen3:14b', sinceDays: 7, maxNotes: 30, pauseFlag: join(dir, 'gaming.flag') };
  writeFileSync(o.pauseFlag, '');
  const logs = [];
  await run(o, { now: NOW, fetchImpl, log: m => logs.push(m) });
  assert.equal(read.length, 0, 'game mode: the local model is not used');
  assert.ok(logs.some(m => /game mode/.test(m)));
  assert.equal(loadStore(o.store).announcements.length, 2, 'announcements are still listed during game mode');
  assert.match(readFileSync(join(vault, 'Upcoming.md'), 'utf8'), /_Screened by your local model: 0 important, 0 not, 2 still to read\._/);
  assert.equal(upcomingTools(o.store, () => NOW).list({}).announcements.length, 0, 'nothing unscreened reaches the assistants');
  rmSync(o.pauseFlag);
  await run(o, { now: NOW, fetchImpl, log: () => {} });
  assert.equal(read.length, 3, 'the lecture and the two new announcements; not the summary, the old announcement or Canvas pages');
  await run(o, { now: NOW, fetchImpl, log: () => {} });
  assert.equal(read.length, 3, 'screened announcements are not read again');
  const items = loadStore(o.store).items.map(i => `${i.date} ${i.title} ${i.via}`).sort();
  assert.deepEqual(items, ['2030-03-13 Terminology quiz notes', '2030-03-15 Chair sketch canvas-announcement'],
    'next Wednesday counts from the recording (Thu 7 March), not today; made-up and dateless quizzes are dropped');
  const store = loadStore(o.store);
  assert.deepEqual(store.announcements.map(a => [a.title, a.important]), [['Chair project', true], ['Have a good weekend', false]]);
  assert.equal(store.announcements[0].why, 'Bring cardboard tomorrow.');
  assert.equal(store.announcements[0].url, 'https://canvas.example/a/1');
  assert.match(store.announcements[0].gist, /^Bring cardboard tomorrow; the chair sketch is due Friday\.$/);
  const note = readFileSync(join(vault, 'Upcoming.md'), 'utf8');
  assert.match(note, /## New from your teachers\n\n- \*\*yesterday\*\* Honors Engineering: Chair project\. Bring cardboard tomorrow\. · \[\[School\/Tech\/2029-30\/Honors Engineering\/Canvas\/Announcements\/2030-03-10 Chair project\]\]\n\n_Screened by your local model: 1 important, 1 not\._/);
  assert.doesNotMatch(note, /Have a good weekend/);
  const listed = upcomingTools(o.store, () => NOW).list({}).announcements;
  assert.deepEqual(listed.map(a => a.title), ['Chair project'], 'assistants see only the important ones');
});
