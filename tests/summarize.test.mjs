import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeNotes, parseSummary, digestOf, noteHash, readNotes, summaryMessages } from '../scripts/summarize-notes.mjs';
import { Brain } from '../scripts/brain-core.mjs';
import { createRouter } from '../scripts/llm-router.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const build = (...args) => execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), ...args], { encoding: 'utf8' });
const graphOf = html => JSON.parse(html.match(/<script type="application\/json" id="graph">([\s\S]*?)<\/script>/)[1]);
const quiet = () => {};

test('summary jobs fall back during game mode and save the actual cloud provider', async () => {
  const { dir, notes } = vault(), out = join(dir, 'summaries.json'), flag = join(dir, 'gaming.flag');
  writeFileSync(flag, 'gaming');
  const calls = [];
  const route = createRouter({ env: {}, pauseFlag: flag, fetchImpl: async () => assert.fail('gaming must not wake Ollama'),
    delegation: { call: async (name, args) => {
      calls.push({ name, args });
      return { ok: true, status: 'done', answer: 'GIST: A plan.\nDECIDED:\n- Three cycles\nOPEN:\n- none' };
    } } });
  const stats = await summarizeNotes({ notes, out, limit: 1, route, log: quiet });
  assert.equal(stats.done, 1);
  assert.equal(calls[0].name, 'ask_chatgpt');
  assert.match(calls[0].args.task, /GIST:[\s\S]*Title: Glovebox purge/);
  const entry = JSON.parse(readFileSync(out, 'utf8')).notes['abc-1'];
  assert.equal(entry.model, 'chatgpt');
  assert.equal(entry.provider, 'chatgpt');
  assert.equal(entry.gist, 'A plan.');
  // A failed cloud job doesn't erase the successful summary or write a bogus summary.
  const before = readFileSync(out, 'utf8');
  await summarizeNotes({ notes, out, limit: 1, redo: true, log: quiet, route: async () => { throw new Error('daily limit'); } });
  assert.equal(readFileSync(out, 'utf8'), before);
});

// A stand-in for Ollama's chat: answers by the chat's title. "Flaky" answers in the wrong shape once, "Always bad" always.
function fakeOllama(model = 'qwen3:14b') {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const send = obj => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/api/tags') return send({ models: [{ name: model }] });
      if (req.url !== '/api/chat') { res.writeHead(404); return res.end('{}'); }
      const b = JSON.parse(body);
      const title = b.messages[1].content.match(/^Title: (.+)$/m)[1];
      calls.push({ title, model: b.model, think: b.think, stream: b.stream, messages: b.messages });
      const tries = calls.filter(c => c.title === title).length;
      let content = `<think>Let me read it.</think>**GIST:** ${title} ended with a plan.\nDECIDED:\n1. **Three** purge cycles\n2) argon at 5 psi\nOPEN:\n- None.`;
      if (title.startsWith('Flaky') && tries % 2 === 1) content = 'Sure! Here is a summary of the chat.';
      if (title.startsWith('Always bad')) content = 'GIST: half of it\nDECIDED:\n- something';
      send({ message: { role: 'assistant', content } });
    });
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, calls, base: `http://127.0.0.1:${server.address().port}` })));
}

const chat = ({ title, id, updated, arm = 'Builds', extra = '' }) => [
  '---', `title: "${title}"`, 'created: 2026-08-01T10:00:00Z', `updated: ${updated}`, 'source: chatgpt', 'tags: [chatgpt]', `conversation_id: ${id}`, 'import_hash: 0123456789abcdef', '---', '',
  '*Related: [[Other chat]] · [[Room hub]]*', '',
  '## How many purge cycles should I run?', '', 'Three cycles get the oxygen under 10 ppm. '.repeat(12), '',
  '```python', 'cycles = 3  # a long script the summary never needs', '```', '',
  '## Ok, three it is. What pressure?', '', `Keep the argon at 5 psi. ${extra}`.repeat(8), '',
].join('\n');

function vault() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-sum-')), notes = join(dir, 'notes');
  for (const arm of ['Builds', 'School', 'Notes']) mkdirSync(join(notes, arm), { recursive: true });
  writeFileSync(join(notes, 'Builds', 'Glovebox purge.md'), chat({ title: 'Glovebox purge', id: 'abc-1', updated: '2026-10-05T09:00:00Z' }));
  writeFileSync(join(notes, 'School', 'Flaky one.md'), chat({ title: 'Flaky one', id: 'abc-2', updated: '2026-09-02T09:00:00Z', arm: 'School' }));
  writeFileSync(join(notes, 'School', 'Always bad.md'), chat({ title: 'Always bad', id: 'abc-3', updated: '2026-08-01T09:00:00Z', arm: 'School' }));
  writeFileSync(join(notes, 'Builds', 'Short chat.md'), '---\ntitle: Short chat\nconversation_id: abc-4\n---\n## Hi?\n\nHello.\n');
  writeFileSync(join(notes, 'Notes', 'Plain note.md'), `---\ntitle: Plain note\ncreated: 2026-07-01\n---\n${'My own thoughts on the glovebox. '.repeat(30)}\n`);
  return { dir, notes };
}

test('the model reads your prompts and the chat, minus code and links to other chats', () => {
  const { notes } = vault();
  const found = readNotes(notes);
  assert.deepEqual(found.map(n => n.title), ['Glovebox purge', 'Flaky one', 'Always bad'], 'chats only, newest first, short ones skipped');
  assert.equal(readNotes(notes, { all: true }).length, 4);
  const digest = digestOf(found[0]);
  assert.match(digest, /^Title: Glovebox purge\nStarted: 2026-08-01\nLast active: 2026-10-05\nTopic area: Builds\nPrompts, in order \(2\):\n- How many purge cycles should I run\?\n- Ok, three it is\. What pressure\?/);
  assert.match(digest, /\[code\]/);
  assert.doesNotMatch(digest, /cycles = 3|Related:|import_hash/);
  // a long chat keeps its start and, mostly, its end
  const long = { ...found[0], body: `## Start\n\nFIRSTWORDS ${'filler words here. '.repeat(2000)} LASTWORDS` };
  const d2 = digestOf(long);
  assert.ok(d2.length < 15_000);
  assert.match(d2, /FIRSTWORDS[\s\S]*\[… middle left out …\][\s\S]*LASTWORDS/);
  // a pasted key never reaches the model
  assert.doesNotMatch(digestOf({ ...found[0], body: 'The api key is sk-live1234567890abcdefghij for now. '.repeat(20) }), /sk-live/);
  const [system] = summaryMessages(found[0], 'the user');
  assert.match(system.content, /the user's past chats/);
  assert.match(system.content, /GIST:[\s\S]*DECIDED:[\s\S]*OPEN:/);
});

test('replies are read leniently but must have all three parts', () => {
  assert.deepEqual(parseSummary('<think>hmm</think>**GIST:** Fixed the pump.\n**DECIDED:**\n* Replace the oil\n2. Order capacitors\nOPEN:\n- none'),
    { gist: 'Fixed the pump.', decided: ['Replace the oil', 'Order capacitors'], open: [] });
  assert.equal(parseSummary('GIST: Fixed the pump.\nDECIDED:\n- Replace the oil'), null);
  assert.equal(parseSummary('Here is a summary.'), null);
  const many = parseSummary(`GIST: x\nDECIDED:\n${Array.from({ length: 9 }, (_, k) => `- item ${k} ${'word '.repeat(60)}`).join('\n')}\nOPEN:\n- N/A`);
  assert.equal(many.decided.length, 5);
  assert.ok(many.decided.every(d => d.length <= 220 && d.endsWith('…')));
  assert.deepEqual(parseSummary('GIST: Set the token to sk-live1234567890abcdefghij.\nDECIDED:\n- none\nOPEN:\n- none').gist, 'Set the token to [hidden].');
});

test('summaries are written newest first, kept until a chat changes, and read by the builder and assistants', async () => {
  const { dir, notes } = vault();
  const out = join(dir, 'summaries.json');
  const { server, calls, base } = await fakeOllama();
  try {
    await assert.rejects(summarizeNotes({ notes, out: join(notes, 'summaries.json'), ollama: base, log: quiet }), /outside the notes folder/);
    writeFileSync(join(dir, 'other.json'), '{"app":"something-else"}');
    await assert.rejects(summarizeNotes({ notes, out: join(dir, 'other.json'), ollama: base, log: quiet }), /wasn't written by this script/);

    const s1 = await summarizeNotes({ notes, out, ollama: base, owner: 'the user', log: quiet });
    assert.deepEqual({ done: s1.done, failed: s1.failed, left: s1.left }, { done: 2, failed: 1, left: 0 });
    assert.deepEqual(calls.map(c => c.title), ['Glovebox purge', 'Flaky one', 'Flaky one', 'Always bad', 'Always bad']);
    assert.ok(calls.every(c => c.model === 'qwen3:14b' && c.think === false && c.stream === false));
    assert.match(calls[2].messages.at(-1).content, /exactly the GIST:, DECIDED: and OPEN: format/);
    const data = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(data.app, 'second-brain-summaries');
    assert.deepEqual(Object.keys(data.notes).sort(), ['abc-1', 'abc-2']);
    const g = data.notes['abc-1'];
    assert.deepEqual([g.gist, g.decided, g.open, g.model, g.title], ['Glovebox purge ended with a plan.', ['Three purge cycles', 'argon at 5 psi'], [], 'qwen3:14b', 'Glovebox purge']);
    assert.equal(g.hash, noteHash(readFileSync(join(notes, 'Builds', 'Glovebox purge.md'), 'utf8')));

    // a rerun only tries the one that failed
    calls.length = 0;
    const s2 = await summarizeNotes({ notes, out, ollama: base, log: quiet });
    assert.deepEqual(calls.map(c => c.title), ['Always bad', 'Always bad']);
    assert.equal(s2.done, 0);

    // new tags, a new import hash and new links to other chats aren't a new conversation; new text is
    const file = join(notes, 'Builds', 'Glovebox purge.md');
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, before.replace('tags: [chatgpt]', 'tags: [chatgpt, lab]').replace('0123456789abcdef', 'fedcba9876543210').replace('[[Room hub]]', '[[Lab hub]]').replace(/\n/g, '\r\n'));
    assert.equal(noteHash(readFileSync(file, 'utf8')), g.hash);
    writeFileSync(file, before.replace('What pressure?', 'What pressure, and for how long?'));
    calls.length = 0;
    await summarizeNotes({ notes, out, ollama: base, limit: 1, log: quiet });
    assert.deepEqual(calls.map(c => c.title), ['Glovebox purge']);

    // --redo with a limit: one at a time, progress kept
    calls.length = 0;
    const s3 = await summarizeNotes({ notes, out, ollama: base, redo: true, limit: 1, log: quiet });
    assert.deepEqual([s3.done, s3.left], [1, 2]);

    // the builder shows them, flags one whose chat changed since, and puts them first in the index
    const index = join(dir, 'index.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('for how long?', 'for how long, roughly?'));
    build(notes, '--out', join(dir, 'brain.html'), '--summaries', out, '--index', index, '--owner', 'the user');
    const graph = graphOf(readFileSync(join(dir, 'brain.html'), 'utf8'));
    const glove = graph.nodes.find(n => n.title === 'Glovebox purge'), flaky = graph.nodes.find(n => n.title === 'Flaky one');
    assert.deepEqual([glove.sum.g, glove.sum.d, glove.sum.o, glove.sum.m, glove.sum.stale], ['Glovebox purge ended with a plan.', ['Three purge cycles', 'argon at 5 psi'], [], 'qwen3:14b', 1]);
    assert.equal(flaky.sum.stale, undefined);
    assert.ok(flaky.sum.t > 0);
    assert.equal(graph.nodes.find(n => n.title === 'Always bad').sum, undefined);
    const idx = JSON.parse(readFileSync(index, 'utf8'));
    const gi = idx.notes.findIndex(n => n.title === 'Glovebox purge');
    const mine = idx.passages.filter(p => p.note === gi);
    assert.deepEqual([mine[0].section, mine[0].heading], [-2, 'AI summary']);
    assert.equal(mine[0].text, 'Glovebox purge ended with a plan. Decided: Three purge cycles; argon at 5 psi.');
    assert.deepEqual(mine.slice(1).map(p => p.section), [0, 1], "then the note's own passages");

    // assistants find the summary and get it with the note, labelled
    const brain = new Brain({ index, notes, arms: 'Builds, School' });
    const hit = brain.search({ query: 'ended plan' }).results.find(r => r.note === 'Glovebox purge');
    assert.deepEqual([hit.section, hit.section_index], ['AI summary', -2]);
    // the labels every summary shares don't make every summary match
    assert.ok(!brain.search({ query: 'decided still open' }).results.some(r => r.section_index === -2));
    const read = brain.read({ path: 'Builds/Glovebox purge.md' });
    assert.match(read.summary.by, /AI model/);
    assert.match(read.summary.text, /^Glovebox purge ended with a plan\./);
    assert.equal(brain.read({ path: 'Builds/Glovebox purge.md', section: -2 }).text, mine[0].text);
    assert.ok(!read.sections.some(s => s.index === -2));
    // without the notes folder, the whole note still doesn't start with the summary
    assert.doesNotMatch(new Brain({ index, arms: 'Builds' }).read({ path: 'Builds/Glovebox purge.md' }).text, /^Glovebox purge ended/);
  } finally { server.close(); }
});
