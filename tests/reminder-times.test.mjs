// "7pm" was dropped without a word and the answer was still ok, so the reminder had no time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, readReminder, upcomingTools } from '../scripts/brain-mcp.mjs';
import { mergeItems, loadStore, saveStore } from '../scripts/upcoming-core.mjs';

const NOW = new Date(2030, 2, 10, 9, 0), date = '2030-03-12';
const list = () => { const path = join(mkdtempSync(join(tmpdir(), 'sb-rem-')), 'upcoming.json'); return { path, ...upcomingTools(path, () => NOW) }; };

test('a time is read the way people say it, and one that can’t be read is refused', () => {
  for (const [said, is] of [['7pm', '19:00'], ['4:30 PM', '16:30'], ['12 a.m.', '00:00'], ['12pm', '12:00'], ['9:05', '09:05'], ['19:00', '19:00']]) assert.equal(readReminder({ time: said }).time, is, said);
  for (const said of ['7', 'after lunch', '25:00', '13pm', '0am']) assert.match(readReminder({ time: said }).error || '', /Nothing was saved/, said);
  const up = list();
  assert.equal(up.add({ title: 'Swim meet', date, time: '7pm' }).time, '19:00');
  assert.equal(up.add({ title: 'Dinner', date, time: 'after lunch' }).ok, false);
  assert.equal(up.add({ title: 'Chapter quiz', date, kind: 'quiz' }).kind, 'test');
  assert.deepEqual(up.list().items.map(i => i.title), ['Swim meet', 'Chapter quiz']);
});

test('the same plan said again with another time moves it, but not a time from Canvas', () => {
  const up = list();
  up.add({ title: 'Pick up Sam', date, time: '3pm' });
  const again = up.add({ title: 'Sam pickup', date, time: '4pm' });
  assert.deepEqual([again.already_there, again.on_the_list_as, again.time], [true, 'Pick up Sam', '16:00']);
  const store = loadStore(up.path);
  mergeItems(store, [{ id: 'canvas-1', title: 'Lab report', kind: 'due', date, time: '23:59', source: 'canvas', via: 'canvas' }], NOW); saveStore(up.path, store);
  const due = up.add({ title: 'Lab report', date, kind: 'due', time: '5pm' });
  assert.equal(due.time, '23:59'); assert.match(due.time_stays, /23:59/);
});

test('an argument sent as null counts as not given', async () => {
  const up = list(); up.add({ title: 'Swim meet', date });
  const server = createServer({ brain: {}, upcoming: up.path });
  server.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 't' } } });
  const said = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upcoming', arguments: { days: null, include_done: null } } });
  assert.notEqual(said.result.isError, true);
  const bad = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mark_done', arguments: { title: null, id: null } } });
  assert.equal(bad.result.isError, true);
});
