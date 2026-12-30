import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { recordings, chunks, handwritingOf, scribblesOf, makeStudyPacks, packTitle } from '../scripts/study-packs.mjs';
import { run } from '../scripts/upcoming.mjs';
import { loadStore } from '../scripts/upcoming-core.mjs';
import { upcomingTools } from '../scripts/brain-mcp.mjs';

const NOW = new Date(2030, 2, 11, 18, 0);
const talk = (topic, n) => Array.from({ length: n }, (_, i) => `So the ${topic} point number ${i} is something you need to know for the quiz.`).join('\n\n');
const NOTE = `---\ncreated: 2030-03-07\nsource: apple-notes\ncourse: "Anatomy"\ntags: [apple-notes, lecture-recording]\n---\n# Nervous System Day 1.m4a\n\n`
  + `> [!recording] Nervous System Day 1.m4a, 38 min recording\n\n### Transcript of Nervous System Day 1.m4a\n\n${talk('neuron', 60)}\n\n`
  + `> [!recording] Nervous System Day 2.m4a, 45 min recording\n\n### Transcript of Nervous System Day 2.m4a\n\n${talk('glia', 400)}\n`;

// A fake Ollama: map calls get points and terms from the part they read; the final call writes the summary and questions.
function fakeOllama(calls, onCall = () => {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body), content = body.messages[0].content; calls.push(content);
    assert.equal(body.options.num_ctx, 8192); assert.equal(body.think, false);
    onCall(calls.length);
    const topic = /glia/.test(content) ? 'glia' : 'neuron';
    const answer = /^These notes come from/.test(content)
      ? { summary: [`The ${topic} lecture, in order.`], questions: [{ question: `What is a ${topic}?`, answer: `A cell of the nervous system.` }] }
      : { points: [`${topic} point`], terms: [{ term: topic === 'glia' ? 'Astrocyte' : 'Neuron', definition: 'A nervous system cell.' }], stressed: ['Know the neuron diagram for the quiz'] };
    return { ok: true, json: async () => ({ message: { content: JSON.stringify(answer) } }) };
  };
}

test('a note with two recordings is read as two lectures, and long transcripts are cut at paragraph ends', () => {
  const recs = recordings(NOTE);
  assert.deepEqual(recs.map(r => [r.name, r.minutes]), [['Nervous System Day 1.m4a', 38], ['Nervous System Day 2.m4a', 45]]);
  assert.match(recs[0].transcript, /^So the neuron point number 0/);
  assert.doesNotMatch(recs[0].transcript, /glia|\[!recording\]/);
  assert.equal(packTitle('Nervous System Day 2.m4a'), 'Nervous System Day 2');
  const parts = chunks(recs[1].transcript, 12_000);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 18_000));
  assert.equal(parts.join('\n\n'), recs[1].transcript);
});

test('each recording gets a study pack beside it, newest first; unchanged or edited packs are left alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-pack-')), vault = join(dir, 'notes'), course = join(vault, 'School/Science/2029-30/Anatomy');
  mkdirSync(course, { recursive: true });
  writeFileSync(join(course, 'Nervous System Day 1.m4a.md'), NOTE);
  utimesSync(join(course, 'Nervous System Day 1.m4a.md'), NOW, NOW);
  writeFileSync(join(course, 'Old lecture.md'), NOTE.replace(/Nervous System Day/g, 'Old Day'));
  utimesSync(join(course, 'Old lecture.md'), new Date(2029, 0, 1), new Date(2029, 0, 1));
  const calls = [], store = {}, log = [];
  const opts = { ollama: 'http://x', model: 'qwen3:14b', now: NOW, fetchImpl: fakeOllama(calls), log: m => log.push(m),
    comingUp: rel => rel.endsWith('Nervous System Day 1.m4a.md') ? [{ when: 'tomorrow', title: 'Nervous system quiz' }] : [] };
  const written = await makeStudyPacks(vault, store, opts);
  assert.deepEqual(written.map(p => basename(p)), ['Nervous System Day 2 - Study pack.md', 'Nervous System Day 1 - Study pack.md']);
  const day2 = readFileSync(join(course, 'Nervous System Day 2 - Study pack.md'), 'utf8');
  for (const part of ['source: study-pack', 'course: "Anatomy"', '# Nervous System Day 2: study pack', 'From the recording "Nervous System Day 2.m4a" (45 min) in [[Nervous System Day 1.m4a]]',
    '## Coming up\n\n- **tomorrow**: Nervous system quiz', '## Summary\n\n- The glia lecture, in order.', '## What the teacher stressed\n\n- Know the neuron diagram for the quiz',
    '## Key terms\n\n- **Astrocyte**: A nervous system cell.', '## Likely quiz questions\n\n1. What is a glia?\n   *Answer:* A cell of the nervous system.', '## Flashcards\n\nAstrocyte::A nervous system cell.'])
    assert.ok(day2.includes(part), part);
  assert.ok(!existsSync(join(course, 'Old Day 1 - Study pack.md')), 'old recordings are not mined');
  const n = calls.length;
  assert.deepEqual(await makeStudyPacks(vault, store, opts), [], 'unchanged transcripts are not read again');
  assert.equal(calls.length, n);
  // the user edits the Day 2 pack, then the recording's transcript changes: his pack is kept
  writeFileSync(join(course, 'Nervous System Day 2 - Study pack.md'), day2.replace('## Summary', '## Summary\n\n- my own note'));
  writeFileSync(join(course, 'Nervous System Day 1.m4a.md'), NOTE.replace('glia point number 3 ', 'glia point number three '));
  utimesSync(join(course, 'Nervous System Day 1.m4a.md'), NOW, NOW);
  assert.deepEqual(await makeStudyPacks(vault, store, opts), []);
  assert.match(readFileSync(join(course, 'Nervous System Day 2 - Study pack.md'), 'utf8'), /my own note/);
  assert.ok(log.some(m => /kept your edited/.test(m)));
});

test('the 15-minute run makes packs after the list is saved, and keeps a reminder added meanwhile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-pack2-')), vault = join(dir, 'notes'), course = join(vault, 'School/Anatomy');
  mkdirSync(course, { recursive: true });
  writeFileSync(join(course, 'Nervous System Day 1.m4a.md'), NOTE);
  utimesSync(join(course, 'Nervous System Day 1.m4a.md'), NOW, NOW);
  const o = { vault, store: join(dir, 'upcoming.json'), note: 'Upcoming.md', ollama: 'http://x', model: 'qwen3:14b', sinceDays: 7, maxNotes: 30, rebuild: join(dir, 'nope.mjs') };
  const calls = [];
  const fetchImpl = async (url, init) => {
    const content = JSON.parse(init.body).messages[0].content;
    if (/^Below is one of the user's notes/.test(content))   // the reminder extractor
      return { ok: true, json: async () => ({ message: { content: JSON.stringify({ items: [] }) } }) };
    return fakeOllama(calls, k => { if (k === 1) upcomingTools(o.store, () => NOW).add({ title: 'Walk the dog', kind: 'task', date: '2030-03-12' }); })(url, init);
  };
  const { packs } = await run(o, { now: NOW, fetchImpl, log: () => {} });
  assert.equal(packs.length, 2);
  const store = loadStore(o.store);
  assert.ok(store.items.some(i => i.title === 'Walk the dog'), 'a reminder saved while packs were being made is kept');
  assert.equal(Object.keys(store.packs).length, 2);
  assert.ok(!existsSync(`${o.store}.lock`), 'the run lock is released');
});

test('two recordings with one name ("New Recording") each keep their own study pack, and are read once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-pack-same-')), vault = join(dir, 'notes'), course = join(vault, 'School/Intro Anatomy');
  mkdirSync(course, { recursive: true });
  const rec = topic => `> [!recording] New Recording.m4a, 40 min recording\n\n### Transcript of New Recording.m4a\n\n${talk(topic, 60)}\n\n`;
  const put = (name, body, when) => { writeFileSync(join(course, name), `---\nsource: apple-notes\n---\n${body}`); utimesSync(join(course, name), when, when); };
  put('Monday.md', rec('neuron'), new Date(2030, 2, 4));
  put('Tuesday.md', rec('glia'), new Date(2030, 2, 5));
  put('Thursday.md', rec('neuron') + rec('glia'), new Date(2030, 2, 7));   // and twice in one note
  const calls = [], store = {};
  const opts = { ollama: 'http://x', model: 'qwen3:14b', now: NOW, fetchImpl: fakeOllama(calls), max: 10 };
  await makeStudyPacks(vault, store, opts);
  const packs = () => readdirSync(course).filter(f => f.endsWith(' - Study pack.md'))
    .map(f => { const t = readFileSync(join(course, f), 'utf8'); return `${/in \[\[(.+?)\]\]/.exec(t)[1]} ${/The (\w+) lecture/.exec(t)[1]}`; }).sort();
  const each = ['Monday neuron', 'Thursday glia', 'Thursday neuron', 'Tuesday glia'];
  assert.deepEqual(packs(), each, 'no lecture overwrites another\'s pack');
  const n = calls.length;
  assert.deepEqual(await makeStudyPacks(vault, store, opts), [], 'nothing changed, so nothing is made again');
  assert.equal(calls.length, n);
  // a transcript that changes remakes its own pack, not a second copy
  put('Tuesday.md', rec('glia').replace('point number 3 ', 'point number three '), new Date(2030, 2, 8));
  assert.equal((await makeStudyPacks(vault, store, opts)).length, 1);
  assert.deepEqual(packs(), each);
});

test('handwriting and typed lines outside the transcript feed the model, add a Last-minute sheet, and remake only unedited packs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-scribble-')), vault = join(dir, 'notes'), course = join(vault, 'School/Science/2026-27/Intro Anatomy');
  mkdirSync(course, { recursive: true });
  const makeNote = (hw, typed) => [
    '---',
    'created: 2026-12-28',
    'source: apple-notes',
    'course: "Intro Anatomy"',
    'tags: [apple-notes, lecture-recording, handwritten]',
    '---',
    '# Synapses.m4a',
    '',
    `[!handwriting] ${hw}`,
    '',
    typed,
    '',
    '> [!recording] Synapses.m4a, 25 min recording',
    '',
    '### Transcript of Synapses.m4a',
    '',
    talk('synapse', 60),
    '',
    'Part of [[Intro Anatomy]].',
  ].join('\n');

  const notePath = join(course, 'Synapses.m4a.md');
  writeFileSync(notePath, makeNote('Focus on neurotransmitter release', 'Check calcium channels before quiz'));
  utimesSync(notePath, NOW, NOW);

  assert.deepEqual(handwritingOf(readFileSync(notePath, 'utf8')), ['Focus on neurotransmitter release']);
  const marks = scribblesOf(readFileSync(notePath, 'utf8'));
  assert.deepEqual(marks.handwriting, ['Focus on neurotransmitter release']);
  assert.deepEqual(marks.typed, ['Check calcium channels before quiz']);
  assert.doesNotMatch(marks.all, /synapse point number/);

  const calls = [], store = {}, log = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body), content = body.messages[0].content;
    calls.push({ content, format: body.format });
    const answer = /^These notes come from/.test(content)
      ? {
        lastMinute: ['Calcium triggers vesicle fusion.', 'Memorize neurotransmitter release steps.'],
        summary: ['Synapse signaling in order.'],
        questions: [{ question: 'What triggers vesicle fusion?', answer: 'Calcium influx.' }],
      }
      : { points: ['Synapse point'], terms: [{ term: 'Synapse', definition: 'Junction between neurons.' }], stressed: ['Calcium channels'] };
    return { ok: true, json: async () => ({ message: { content: JSON.stringify(answer) } }) };
  };

  const opts = { ollama: 'http://x', model: 'qwen3:14b', now: NOW, fetchImpl, log: m => log.push(m) };
  const written1 = await makeStudyPacks(vault, store, opts);
  assert.equal(written1.length, 1);

  assert.ok(calls.some(c => c.content.includes('Focus on neurotransmitter release') && c.content.includes('Check calcium channels before quiz')));
  const reduceCall = calls.find(c => /^These notes come from/.test(c.content));
  assert.ok(reduceCall.format.required.includes('lastMinute'));
  assert.match(reduceCall.content, /weigh these topics first/i);

  const packPath = join(course, 'Synapses - Study pack.md');
  const pack1 = readFileSync(packPath, 'utf8');
  const lmIdx = pack1.indexOf('## Last-minute sheet');
  const sumIdx = pack1.indexOf('## Summary');
  assert.ok(lmIdx >= 0 && lmIdx < sumIdx, 'Last-minute sheet must appear before Summary');
  assert.match(pack1, /Calcium triggers vesicle fusion\./);

  // Changing the scribble remakes an unedited pack.
  const callsBefore = calls.length;
  writeFileSync(notePath, makeNote('Focus on reuptake inhibitors', 'Check calcium channels before quiz'));
  utimesSync(notePath, NOW, NOW);
  const written2 = await makeStudyPacks(vault, store, opts);
  assert.equal(written2.length, 1);
  assert.ok(calls.length > callsBefore);

  // Editing the pack protects it from being overwritten when scribbles change again.
  const pack2 = readFileSync(packPath, 'utf8');
  writeFileSync(packPath, pack2.replace('## Summary', '## Summary\n\n- the user custom note'));
  writeFileSync(notePath, makeNote('Brand new scribble', 'Another typed line'));
  utimesSync(notePath, NOW, NOW);
  const written3 = await makeStudyPacks(vault, store, opts);
  assert.equal(written3.length, 0);
  assert.match(readFileSync(packPath, 'utf8'), /the user custom note/);
  assert.ok(log.some(m => /kept your edited/.test(m)));
});

test('what the Notes sync writes itself is not taken for the user\'s own marks', () => {
  const note = `---\nsource: apple-notes\n---\n# Day 1\n\n> [!drawing] (no recognised text)\n\n> [!recording] A.m4a, 40 min recording\n\n### Transcript of A.m4a\n\n${talk('neuron', 5)}\n\n`
    + `> [!recording] B.m4a, 3 min recording\n> No transcript yet.\n\n> [!recording] 9 min recording\n\n### Transcript\n\n${talk('glia', 5)}\n`;
  assert.equal(scribblesOf(note).all, '');
  assert.equal(scribblesOf(note.replace('# Day 1\n', '# Day 1\n\nknow the vagus nerve\n')).all, 'know the vagus nerve');
});
