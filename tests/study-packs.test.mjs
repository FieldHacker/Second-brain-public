import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { recordings, chunks, makeStudyPacks, packTitle } from '../scripts/study-packs.mjs';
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
