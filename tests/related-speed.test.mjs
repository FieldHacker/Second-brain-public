// related_notes reads every note to find who links to whom. It did all of that in one go, again after each sync: 6 s with 5,000 made-up
// notes, and nobody else got an answer meanwhile, not even to dim a lamp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Brain } from '../scripts/brain-core.mjs';
import { createServer } from '../scripts/brain-mcp.mjs';

const N = 300;
test('looking for related notes lets other calls through, and after a sync reads only what changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-related-')), index = join(dir, 'brain-index.json'), notes = join(dir, 'notes'), file = i => join(notes, 'Builds', `n${i}.md`);
  mkdirSync(join(notes, 'Builds'), { recursive: true });
  const put = (i, to) => writeFileSync(file(i), `---\ntitle: Note ${i}\naliases: [Name ${i}]\n---\n${'made up `code` and words\n'.repeat(200)}\nSee [[n${to}]] and [this](n${to + 1}.md).\n`);
  for (let i = 0; i < N; i++) put(i, 1);
  const sync = built => writeFileSync(index, JSON.stringify({ app: 'second-brain-index', version: 1, built, notes: Array.from({ length: N }, (_, i) => ({ title: `Note ${i}`, path: `Builds/n${i}.md`, folder: 'Builds', created: 1, updated: 1 })), passages: [] }));
  sync(1);
  const brain = new Brain({ index, notes, arms: '*' }), server = createServer({ brain, client: 'chatgpt' });
  server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'test' }, capabilities: {} } });
  const related = async i => (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'related_notes', arguments: { path: `Builds/n${i}.md` } } })).result.structuredContent;

  let turns = 0, looking = true; const others = () => { turns++; if (looking) setImmediate(others); }; setImmediate(others);
  const first = await related(5); looking = false;
  assert.ok(turns > 3, `something else had ${turns} turns meanwhile`);
  assert.deepEqual(first.links_to.map(n => n.title).sort(), ['Note 1', 'Note 2']);

  put(7, 20); utimesSync(file(7), new Date(), new Date(Date.now() + 5000)); sync(22);
  const read = []; const markdownOf = brain.markdownOf; brain.markdownOf = i => { read.push(i); return markdownOf.call(brain, i); };
  brain.load();
  assert.deepEqual((await related(20)).linked_from.map(n => n.title), ['Note 7'], 'the changed link counts');
  assert.deepEqual(read, [7]);
});

test('without an index it still says what is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-related-')); mkdirSync(join(dir, 'notes'));
  const server = createServer({ brain: new Brain({ index: join(dir, 'none.json'), notes: join(dir, 'notes'), arms: '*' }), client: 'chatgpt' });
  server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'test' }, capabilities: {} } });
  const { result } = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'related_notes', arguments: { title: 'x' } } });
  assert.match(result.content[0].text, /no passage index/);
});
