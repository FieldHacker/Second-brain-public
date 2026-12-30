import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Brain } from '../scripts/brain-core.mjs';
import { Meaning, MEANING_MODEL, fillMeaning, hasMeaningModel, meaningFile } from '../scripts/meaning.mjs';

const dir = mkdtempSync(join(tmpdir(), 'meaning-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// A stand-in for the model: each topic is a direction, so "plumbing" is close to "sink" though they share no letters.
const TOPICS = [/sink|basin|leak|drip|plumbing/i, /pancake|breakfast/i, /diary|secret/i, /gauge|rain/i, /lamp|light/i];
const vector = text => [...TOPICS.map(t => (t.test(text) ? 1 : 0)), 0.3];
function ollama({ broken = false, wait = 0 } = {}) {
  const asked = [];
  const fetchImpl = async (url, o = {}) => {
    asked.push({ url, body: o.body && JSON.parse(o.body) });
    if (broken) throw new Error('ECONNREFUSED');
    if (wait) await new Promise(r => { setTimeout(r, wait); });
    const data = url.endsWith('/api/tags') ? { models: [{ name: MEANING_MODEL }] } : { embeddings: JSON.parse(o.body).input.map(vector) };
    return { ok: true, json: async () => data };
  };
  return { fetchImpl, asked };
}
const NOTES = [
  ['Under the sink', 'House', 'Tightened the nut and the leak stopped.'], ['Pancakes', 'House', 'Two eggs and buttermilk.'],
  ['Rain gauge', 'House', 'The tipping bucket counts twice.'], ['Desk lamp', 'House', 'Replaced the bulb.'],
  ['Diary', 'Private', 'My secret plan, and the drip in the bathroom basin.'],
  ...Array.from({ length: 20 }, (_, k) => [`Filler ${k}`, 'House', `Nothing much, number ${k}.`]),
];
const index = { app: 'second-brain-index', version: 1, notes: NOTES.map(([title, folder]) => ({ title, path: `${folder}/${title}.md`, folder })), passages: NOTES.map(([, , text], note) => ({ note, section: 0, heading: '', text })) };
const indexFile = join(dir, 'index.json'); writeFileSync(indexFile, JSON.stringify(index));
let made = 0;
async function setup(fake, arms = 'House') {
  const file = join(dir, `m${made++}.json`);
  await fillMeaning({ index, file, fetchImpl: ollama().fetchImpl });
  return new Brain({ index: indexFile, arms, meaning: new Meaning({ file, fetchImpl: fake.fetchImpl }) });
}
const paths = r => (r.results || []).map(x => x.path);

test('a question in other words finds the note; without the model it is words alone', async () => {
  const brain = await setup(ollama());
  assert.ok(!paths(brain.search({ query: 'plumbing' })).includes('House/Under the sink.md'));
  assert.equal(paths(await brain.searchMeaning({ query: 'plumbing' }))[0], 'House/Under the sink.md');
  const down = ollama({ broken: true }), alone = await setup(down), words = alone.search({ query: 'buttermilk' });
  assert.deepEqual(await alone.searchMeaning({ query: 'buttermilk' }), words);
  await alone.searchMeaning({ query: 'bulb' });
  assert.equal(down.asked.length, 1, 'a missing Ollama is left alone for a minute');
});

test('a note that is not shared never shows, and does not change what does', async () => {
  const brain = await setup(ollama()), all = await setup(ollama(), '*');
  assert.ok(paths(await all.searchMeaning({ query: 'basin' })).includes('Private/Diary.md'));
  for (const query of ['dripping basin', 'secret diary', 'diary']) {
    const r = await brain.searchMeaning({ query });
    assert.ok(!JSON.stringify(r).includes('Private/') && !JSON.stringify(r).includes('secret plan'), query);
  }
  // the same answers as a brain that never had the hidden note
  const without = { ...index, notes: index.notes.map((n, k) => (k === 4 ? { ...n, title: 'Other' } : n)), passages: index.passages.filter(p => p.note !== 4) };
  const file = join(dir, 'without.json'), vectors = join(dir, 'without-m.json'); writeFileSync(file, JSON.stringify(without));
  await fillMeaning({ index: without, file: vectors, fetchImpl: ollama().fetchImpl });
  const clean = new Brain({ index: file, arms: 'House', meaning: new Meaning({ file: vectors, fetchImpl: ollama().fetchImpl }) });
  assert.deepEqual(paths(await brain.searchMeaning({ query: 'dripping basin' })), paths(await clean.searchMeaning({ query: 'dripping basin' })));
});

test('a slow model is not waited for when the words already found it, and never for long', async () => {
  const brain = await setup(ollama({ wait: 1500 })), t = Date.now();
  assert.equal(paths(await brain.searchMeaning({ query: 'buttermilk' }))[0], 'House/Pancakes.md');
  assert.ok(Date.now() - t < 1300, 'answered before the model did');
});

test('while the model loads, one question waits a little and the next ones not at all; then it is used', async () => {
  const fake = ollama({ wait: 700 }), brain = await setup(fake), { meaning } = brain;
  brain.search({ query: 'buttermilk' }); meaning.line(brain.notes, brain.passages);
  assert.equal(await meaning.near('plumbing', { ms: 50 }), null);
  const t = Date.now();
  assert.equal(await meaning.near('breakfast', { ms: 2500 }), null);
  assert.ok(Date.now() - t < 400);
  assert.equal(fake.asked.length, 1, 'no queue behind a loading model');
  await meaning.asked.get('plumbing');
  assert.ok(await meaning.near('breakfast', { ms: 5000 }));
});

test('a half-built file is left alone until nearly every passage is in it', async () => {
  const file = join(dir, 'half.json'), fake = ollama();
  await fillMeaning({ index: { ...index, passages: index.passages.slice(0, 15) }, file, fetchImpl: ollama().fetchImpl });
  const brain = new Brain({ index: indexFile, arms: 'House', meaning: new Meaning({ file, fetchImpl: fake.fetchImpl }) });
  assert.ok(!paths(await brain.searchMeaning({ query: 'plumbing' })).includes('House/Under the sink.md'));
  assert.equal(fake.asked.length, 0);
  await fillMeaning({ index, file, fetchImpl: ollama().fetchImpl });
  assert.equal(paths(await brain.searchMeaning({ query: 'plumbing' }))[0], 'House/Under the sink.md');
});

test('only this computer is asked, on the processor, and only for passages that are new', async () => {
  const fake = ollama(), file = join(dir, 'fill.json');
  assert.deepEqual(await fillMeaning({ index, file, fetchImpl: fake.fetchImpl }), { made: NOTES.length, left: 0, all: NOTES.length });
  for (const a of fake.asked) { assert.equal(new URL(a.url).hostname, '127.0.0.1'); assert.equal(a.body.options.num_gpu, 0); }
  assert.ok(!readFileSync(file, 'utf8').includes('buttermilk'), 'the file holds numbers, not the notes');
  const more = { notes: index.notes, passages: [...index.passages.slice(1), { note: 0, section: 1, heading: '', text: 'A new washer.' }] };
  assert.deepEqual(await fillMeaning({ index: more, file, fetchImpl: fake.fetchImpl }), { made: 1, left: 0, all: NOTES.length });
  assert.equal((await fillMeaning({ index: more, file: join(dir, 'late.json'), ms: 0, fetchImpl: fake.fetchImpl })).left, NOTES.length);
  assert.ok(!existsSync(join(dir, 'late.json')));
  const before = fake.asked.length;
  await assert.rejects(fillMeaning({ index, file: join(dir, 'no.json'), base: 'http://example.com:11434', fetchImpl: fake.fetchImpl }), /only asks an Ollama on this computer/);
  assert.equal(await hasMeaningModel({ base: 'https://example.com', fetchImpl: fake.fetchImpl }), false);
  assert.equal(fake.asked.length, before);
  assert.equal(meaningFile(join(dir, 'similar.json')), join(dir, 'meaning.json'));
});
