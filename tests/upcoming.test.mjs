import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadStore, mergeItems, listUpcoming, whenLabel, sameThing, renderNote, prune, resolveWhen, isAbsoluteDay, ymd } from '../scripts/upcoming-core.mjs';
import { canvasItems, run, saidInText, excerpt, noteParts } from '../scripts/upcoming.mjs';
import { upcomingTools, createServer } from '../scripts/brain-mcp.mjs';
import { todayGroups } from '../src/tabs.js';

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

test('a test or an event is over once its day has passed, and only what is due or to do becomes overdue', () => {
  const store = { items: [] };
  mergeItems(store, ['test', 'event', 'due', 'task'].map(kind => ({ title: `Old ${kind}`, kind, date: '2030-03-10' })), NOW);
  mergeItems(store, [{ title: 'Dinner tonight', kind: 'event', date: '2030-03-11', time: '09:00' }], NOW);
  assert.deepEqual(listUpcoming(store, { now: NOW }).map(i => i.title), ['Old due', 'Old task', 'Dinner tonight']);
  assert.doesNotMatch(renderNote(store, NOW), /Old (test|event)/);
  assert.deepEqual(todayGroups(store.items, NOW).map(g => [g.key, g.items.map(i => i.title)]), [['overdue', ['Old due', 'Old task']], ['today', ['Dinner tonight']]]);
});

test('a task for a clock time goes after one day, a deadline with a time stays overdue', () => {
  const store = { items: [] };
  mergeItems(store, [{ title: 'Pick up Sam', kind: 'task', date: '2030-03-09', time: '15:00' }, { title: 'Call back', kind: 'task', date: '2030-03-10', time: '15:00' },
    { title: 'Send the form', kind: 'due', date: '2030-03-09', time: '16:00' }], NOW);
  assert.deepEqual(listUpcoming(store, { now: NOW }).map(i => i.title), ['Send the form', 'Call back']);
  assert.deepEqual(todayGroups(store.items, NOW).flatMap(g => g.items.map(i => i.title)), ['Send the form', 'Call back']);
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
  assert.ok(!saidInText('Dec 25', 'We decided on page 25. The quiz is between Thanksgiving and Christmas.'), 'parts of other words are not a day');
  assert.ok(!saidInText('Dec 25', `Break starts in December. ${'More about muscles. '.repeat(20)}Read page 25.`), 'nor are words from two places');
  for (const [when, text] of [['Sept 5', 'due september 5th'], ['September 5', 'Sept. 5 is the lab'], ['12/9', 'on 12/09'], ['the 15th', 'by the 15th'], ['Friday', "Fridays quiz covers unit 4"], ['next week, Wednesday or Thursday', 'next week probably wednesday or thursday']])
    assert.ok(saidInText(when, text), `${when} in "${text}"`);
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

test('an online quiz that Canvas calls missing is overdue work, not a test that is over', () => {
  const store = { items: [] }, quiz = status => canvasItems({ courses: { a: { course: 'Anatomy', assignments: [{ id: 7, name: 'Bones quiz', due: '2030-03-10T18:00:00', status }] } } }, NOW);
  mergeItems(store, quiz('not submitted'), NOW);
  assert.deepEqual(listUpcoming(store, { now: NOW }), []);
  mergeItems(store, quiz('missing'), NOW);
  assert.deepEqual(listUpcoming(store, { now: NOW }).map(i => [i.title, i.kind, i.when]), [['Bones quiz', 'due', 'yesterday at 18:00']]);
});

test('a Canvas due date that moves moves the item, without a second copy', () => {
  const store = { items: [] };
  const a = { id: 'canvas-42', title: 'Lab report', kind: 'due', date: '2030-03-12', time: '', source: '[[School/Lab report]]', via: 'canvas' };
  assert.equal(mergeItems(store, [a], NOW), 1);
  assert.equal(mergeItems(store, [{ ...a, date: '2030-03-19', time: '09:00' }], NOW), 0);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].date, '2030-03-19');
  assert.equal(store.items[0].time, '09:00');
  // an assistant's item on the same day as a Canvas one keeps its own date
  const b = { title: 'Lab report', kind: 'task', date: '2030-03-19', via: 'claude' };
  mergeItems(store, [b], NOW);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].date, '2030-03-19');
  // done stays done when Canvas sends the item again
  store.items[0].done = true;
  mergeItems(store, [{ ...a, date: '2030-03-19' }], NOW);
  assert.equal(store.items[0].done, true);
});

// --- dated items from long lecture transcripts and notes with several recordings (Atlas ideas, Dec 8) ---

test('a long transcript keeps its start, its end and the passages around a test or due date', () => {
  const filler = n => Array.from({ length: n }, (_, i) => `So the membrane potential sentence ${i} keeps going about ions.`).join(' ');
  const middle = 'Oh and the terminology quiz moved to Friday, write that down.';
  const body = `Good morning class. ${filler(400)} ${middle} ${filler(400)} See you tomorrow.`;
  assert.ok(body.length > 50_000);
  const cut = excerpt(body);
  assert.ok(cut.length <= 14_000 + 40, `kept ${cut.length} characters`);
  assert.ok(cut.startsWith('Good morning class.'));
  assert.ok(cut.endsWith('See you tomorrow.'));
  assert.ok(cut.includes(middle), 'the reminder from the middle of class reaches the model');
  assert.match(cut, /\n\[\.\.\.\]\n/, 'skipped text is marked');
  assert.equal(excerpt('A short note: quiz Friday.'), 'A short note: quiz Friday.', 'a short note is sent whole');
});

test('days named outright are told apart from days that need to know when they were said', () => {
  for (const p of ['Dec 12', 'December 12th', '12/15', '2026-12-18', '15th of December']) assert.ok(isAbsoluteDay(p), p);
  for (const p of ['tomorrow', 'Friday', 'next Wednesday', 'on the 15th', 'in two weeks', '']) assert.ok(!isAbsoluteDay(p), p);
});

const rec = (name, words) => `> [!recording] ${name}, 40 min recording\n\n### Transcript of ${name}\n\n${words}\n\n`;
const lectureNote = (updated, recs) => `---\ncreated: 2030-03-04\nupdated: ${updated}\nsource: apple-notes\ncourse: "Intro Anatomy"\n---\n# Nervous System\n\n${recs.join('')}`;

test('each recording in a note counts "tomorrow" from its own day, and a recording is read once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up3-')), vault = join(dir, 'notes'), file = join(vault, 'Nervous System.md');
  mkdirSync(vault, { recursive: true });
  const day1 = rec('Day 1.m4a', 'Welcome to the nervous system unit. Homework one is due tomorrow.');
  const day2 = rec('Day 2.m4a', 'Neurons today. The neuron quiz is Friday, and the lab report is due March 20.');
  const day3 = rec('Day 3.m4a', 'Glia today. Remember the unit test is tomorrow.');
  const calls = [], answers = {
    'Day 1': [{ title: 'Homework one', kind: 'due', when: 'tomorrow' }],
    'Day 2': [{ title: 'Neuron quiz', kind: 'test', when: 'Friday' }, { title: 'Lab report', kind: 'due', when: 'March 20' }],
    'Day 3': [{ title: 'Unit test', kind: 'test', when: 'tomorrow' }],
    'Day 4': [{ title: 'Unit test', kind: 'test', when: 'tomorrow' }],
  };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body), content = body.messages[0].content;
    assert.equal(body.options.num_ctx, 8192, 'the context holds the whole prompt, instructions included');
    const which = /Homework one/.test(content) ? 'Day 1' : /Neuron quiz|neuron quiz/.test(content) ? 'Day 2' : /Glia/.test(content) ? 'Day 3' : 'Day 4';
    calls.push(which);
    return { ok: true, json: async () => ({ message: { content: JSON.stringify({ items: answers[which] }) } }) };
  };
  const o = { vault, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', ollama: 'http://x', model: 'qwen3:14b', sinceDays: 7, maxNotes: 30 };
  // Monday 11 March: the note was made Monday 4 March and holds three recordings, the last added today
  writeFileSync(file, lectureNote('2030-03-11', [day1, day2, day3])); utimesSync(file, NOW, NOW);
  await run(o, { now: NOW, fetchImpl, log: () => {} });
  assert.deepEqual(calls, ['Day 1', 'Day 2', 'Day 3'], 'one model call per recording');
  let items = loadStore(o.store).items.map(i => `${i.date} ${i.title}`).sort();
  // Day 1 was said on 4 March, so its "tomorrow" is past; Day 2's day is unknown, so only "March 20" is kept, not "Friday";
  // Day 3 was added today, so its "tomorrow" is Tuesday 12 March (counting from 4 March would have lost it)
  assert.deepEqual(items, ['2030-03-12 Unit test', '2030-03-20 Lab report']);
  await run(o, { now: NOW, fetchImpl, log: () => {} });
  assert.equal(calls.length, 3, 'an unchanged note is not read again');
  // Wednesday 13 March: a fourth recording is added to the same note; only it is read, said today
  const WED = new Date(2030, 2, 13, 18, 0);
  writeFileSync(file, lectureNote('2030-03-13', [day1, day2, day3, rec('Day 4.m4a', 'Review day. The unit test moved, it is tomorrow now.')])); utimesSync(file, WED, WED);
  await run(o, { now: WED, fetchImpl, log: () => {} });
  assert.deepEqual(calls.slice(3), ['Day 4'], 'recordings read before are not read again');
  items = loadStore(o.store).items.map(i => `${i.date} ${i.title}`).sort();
  assert.ok(items.includes('2030-03-14 Unit test'), items.join(', '));
  assert.ok(Object.values(loadStore(o.store).recordings).every(r => r.note === 'Nervous System.md'));
});

test('one recording in a note counts from the day the note was made, as before', async () => {
  const known = {}, text = lectureNote('2030-03-11', [rec('Day 1.m4a', 'The quiz is tomorrow, everyone.')]);
  const { parts, seen } = noteParts({ rel: 'A.md', text, now: NOW, known });
  assert.deepEqual(parts.map(p => p.said), ['2030-03-04']);
  assert.equal(Object.keys(seen).length, 1);
  assert.equal(noteParts({ rel: 'A.md', text, now: NOW, known: seen }).parts.length, 0, 'read once');
  const untranscribed = lectureNote('2030-03-11', ['> [!recording] Day 2.m4a, 3 min recording\n> No transcript yet.\n\n']);
  assert.equal(noteParts({ rel: 'B.md', text: untranscribed, now: NOW }).parts.length, 0, 'a recording without its transcript waits');
});

test('a test from a lecture and the same test on Canvas are listed once, even when named differently', () => {
  const store = { items: [] };
  mergeItems(store, [{ id: 'canvas-5', title: 'Unit 4 Exam', kind: 'test', date: '2030-03-12', course: 'Intro Anatomy & Physiology', source: 'canvas', via: 'canvas' }], NOW);
  assert.equal(mergeItems(store, [{ title: 'Anatomy quiz', kind: 'test', date: '2030-03-12', source: '[[Lecture]]', via: 'notes' }], NOW), 0, 'same class, same day');
  assert.equal(mergeItems(store, [{ title: 'Physics quiz', kind: 'test', date: '2030-03-12', course: 'AP Physics', source: '[[Lecture]]', via: 'notes' }], NOW), 1, 'another class');
  assert.equal(mergeItems(store, [{ title: 'Anatomy worksheet', kind: 'due', date: '2030-03-12', source: '[[Lecture]]', via: 'notes' }], NOW), 1, 'something due is not a test');
  assert.equal(mergeItems(store, [{ title: 'Anatomy quiz', kind: 'test', date: '2030-03-13', source: '[[Lecture]]', via: 'notes' }], NOW), 1, 'another day');
  assert.equal(store.items.find(i => i.id === 'canvas-5').title, 'Unit 4 Exam', 'Canvas keeps its own name');
});

test('what changes on the list while the model reads a note is kept: a reminder, a done, a tick in the note', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up-')), vault = join(dir, 'notes'), note = join(vault, 'Upcoming.md');
  mkdirSync(vault, { recursive: true });
  const o = { vault, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', ollama: 'http://x', model: 'm', sinceDays: 7, maxNotes: 30, pauseFlag: join(dir, 'gaming.flag') };
  const up = upcomingTools(o.store, () => NOW, note);
  for (const title of ['Lab report', 'Watch Sam', 'Buy glue']) up.add({ title, date: '2030-03-12' });
  await run({ ...o, noAi: true }, { now: NOW, log: () => {} });
  const written = statSync(note).mtimeMs;
  await run({ ...o, noAi: true }, { now: NOW, log: () => {} });
  assert.equal(statSync(note).mtimeMs, written, 'a note that would say the same is left alone');

  for (const f of ['One.md', 'Two.md']) { writeFileSync(join(vault, f), 'Mr. Ray said the quiz is tomorrow, so bring a pencil.\n'); utimesSync(join(vault, f), NOW, NOW); }
  let calls = 0;
  const fetchImpl = async () => {
    if (++calls === 1) {   // while the model reads the first note
      up.add({ title: 'Call the dentist', date: '2030-03-13' });
      up.done({ title: 'Sam' });
      writeFileSync(note, readFileSync(note, 'utf8').replace(/- \[ \](.*Buy glue)/, '- [x]$1'));
      writeFileSync(o.pauseFlag, '');
    }
    return { ok: true, json: async () => ({ message: { content: JSON.stringify({ items: [{ title: 'Quiz', kind: 'test', when: 'tomorrow' }] }) } }) };
  };
  const said = [];
  await run(o, { now: NOW, fetchImpl, log: m => said.push(m) });
  const items = loadStore(o.store).items, done = t => items.find(i => i.title === t)?.done;
  assert.deepEqual(['Lab report', 'Watch Sam', 'Buy glue', 'Call the dentist', 'Quiz'].map(done), [false, true, true, false, false]);
  assert.match(readFileSync(note, 'utf8'), /- \[ \].*Call the dentist[\s\S]*- \[x\].*Buy glue/);
  assert.equal(calls, 1, 'the second note waits: a game started');
  assert.ok(said.some(l => /a game started/.test(l)));
});

test('one run at a time: a running one is left alone, one that was cut off holds nothing up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up-')), vault = join(dir, 'notes'), store = join(dir, 'upcoming.json'), lock = `${store}.lock`;
  mkdirSync(vault, { recursive: true });
  const go = async () => { const said = []; await run({ vault, store, note: 'Upcoming.md', noAi: true }, { now: NOW, log: m => said.push(m) }); return said.some(l => /still busy/.test(l)) ? 'skipped' : 'ran'; };
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(lock, String(process.ppid));
  assert.equal(await go(), 'skipped', 'its program is running');
  assert.ok(existsSync(lock), 'and its lock is still there');
  const old = new Date(Date.now() - 20 * 60e3); utimesSync(lock, old, old);
  assert.equal(await go(), 'ran', 'its number belongs to another program by now');
  assert.ok(!existsSync(lock));
  for (const left of [String(gone), '', 'x']) { writeFileSync(lock, left); assert.equal(await go(), 'ran', `a lock with "${left}"`); assert.ok(!existsSync(lock)); }
});

test('a Canvas time that only reads as midnight or 23:59 in UTC is kept', () => {
  // 00:00Z and 23:59Z are ordinary daytime or evening hours in America/New_York
  for (const due of ['2030-03-13T00:00:00Z', '2030-03-12T23:59:00Z']) {
    const d = new Date(due), [item] = canvasItems({ courses: { a: { course: 'Anatomy', assignments: [{ id: 7, name: 'Lab report', due }] } } }, NOW);
    const local = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    assert.equal(item.time, local, due);
  }
  // with no zone the clock reading is local, so end of day still means no particular time
  const [plain] = canvasItems({ courses: { a: { course: 'Anatomy', assignments: [{ id: 7, name: 'Lab report', due: '2030-03-12T23:59:00' }] } } }, NOW);
  assert.equal(plain.time, '');
});

test('a Canvas due date moved past the 30 day window moves the item already on the list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-up-')), store = join(dir, 'upcoming.json'), canvasIndex = join(dir, 'canvas-index.json');
  const write = due => writeFileSync(canvasIndex, JSON.stringify({ courses: { a: { course: 'Anatomy', assignments: [
    { id: 42, name: 'Lab report', due }, { id: 43, name: 'Far essay', due: new Date(2030, 5, 1, 12, 0).toISOString() }] } } }));
  const go = () => run({ store, canvasIndex, noAi: true }, { now: NOW, log: () => {} });
  write(new Date(2030, 2, 12, 12, 0).toISOString()); await go();
  write(new Date(2030, 4, 20, 12, 0).toISOString()); await go();
  assert.deepEqual(loadStore(store).items.filter(i => i.via === 'canvas').map(i => [i.id, i.date]), [['canvas-42', '2030-05-20']]);
});

test('mark_done takes the words of a title, the open one of two alike, and done: true or false', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'sb-up-')), 'upcoming.json');
  const up = upcomingTools(path, () => NOW), server = createServer({ brain: { inbox: null, handoffs: null }, upcoming: path });
  server.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 't' } } });
  const call = async args => (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mark_done', arguments: args } })).result;
  const said = async args => JSON.parse((await call(args)).content[0].text);
  return (async () => {
    await up.add({ title: 'Anatomy unit 4 test', date: '2030-03-12', kind: 'test' });
    await up.add({ title: 'Watch Sam', date: '2030-03-11' });
    await up.add({ title: 'Watch Sam', date: '2030-03-13' });
    assert.equal((await said({ title: 'the anatomy test' })).title, 'Anatomy unit 4 test');
    assert.equal((await call({ title: 'anatomy unit 5 test' })).isError, true);
    const [first] = (await up.list()).items.filter(i => i.title === 'Watch Sam');
    await up.done({ id: first.id });
    assert.equal((await said({ title: 'watch sam', done: true })).done, true);
    assert.equal((await up.list()).items.length, 0);
    assert.equal((await said({ id: first.id, done: false })).done, false);
  })();
});

test('a Canvas due given as a day alone stays on that day, with no made-up time', () => {
  const items = canvasItems({ courses: { a: { course: 'Anatomy', assignments: [{ id: 7, name: 'Essay', due: '2030-03-12', status: 'to do' }] } } }, NOW);
  assert.deepEqual([items[0].date, items[0].time], ['2030-03-12', '']);
});

test('one plan in other words is listed once, and errands that only look alike stay apart', () => {
  const same = (a, b) => sameThing({ date: '2030-03-12', title: a }, { date: '2030-03-12', title: b });
  for (const [a, b] of [['Pick up Sam', 'Sam pickup'], ['Go pick up Sam', 'Sam pickup'], ['Pick Sam up', 'Sam pickup'], ['Dentist appointment', 'Go to the dentist'], ['Take out the trash', 'Trash out']]) assert.ok(same(a, b), `${a} = ${b}`);
  for (const [a, b] of [['Pick up Sam', 'Pick up groceries'], ['Wash the car', 'Wash the sheets'], ['Take out the trash', 'Take out the chicken'], ['Call mom', 'Call grandma']]) assert.ok(!same(a, b), `${a} is not ${b}`);
});

test('saving a handoff shows what is still on the list, so finished things get ticked', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'sb-up-')), 'upcoming.json');
  upcomingTools(path).add({ title: 'Art project', date: ymd(new Date()), kind: 'due' });
  const server = createServer({ brain: { inbox: null, handoffs: '.', saveHandoff: () => ({ ok: true }) }, upcoming: path });
  server.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 't' } } });
  const said = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_handoff', arguments: { topic: 'T', summary: 'Art project is skipped.' } } });
  assert.match(said.result.content[0].text, /still_on_list.*Art project/s);
});
