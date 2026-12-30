import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapNotes } from '../scripts/notion-snap.mjs';

const DB = '11111111-1111-1111-1111-111111111111';
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

function setup({ course = 'AP Physics', bytes = JPG, models = ['qwen3-vl:8b'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ token: 't', parentPageId: DB }));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ classNotesDbId: DB }));
  const page = { id: 'p1', last_edited_time: 'a', properties: { Name: { type: 'title', title: [] }, Course: { select: null }, Updated: { date: null } } };
  const blocks = [{ id: 'b1', type: 'image', image: { file: { url: 'https://files.example/photo' } } }];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null, path = url.replace('https://api.notion.com/v1', '');
    calls.push({ path, method: init.method || 'GET', body });
    const json = v => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) });
    if (url.endsWith('/api/tags')) return json({ models: models.map(name => ({ name })) });
    if (url.endsWith('/api/show')) return json({ capabilities: [] });
    if (url.endsWith('/api/chat')) return json({ message: { content: JSON.stringify({ title: 'Forces', course, notes: '- F = ma' }) } });
    if (url.startsWith('https://files.example')) return { ok: true, arrayBuffer: async () => bytes };
    if (path.endsWith('/query')) return json({ results: [page] });
    if (path === `/databases/${DB}`) return json({ properties: { Course: { select: { options: [{ name: 'AP Physics' }] } } } });
    if (path.startsWith('/blocks/p1/children') && (init.method || 'GET') === 'GET') return json({ results: blocks });
    if (path === '/blocks/p1/children') { page.last_edited_time = 'b'; return json({ results: [] }); }
    return json({});
  };
  const run = () => snapNotes({ configPath: join(dir, 'config.json'), fetchImpl, minIntervalMs: 0 });
  return { run, calls };
}
const appends = calls => calls.filter(c => c.method === 'PATCH' && c.path === '/blocks/p1/children');

test('a photo becomes clean notes, once, and fills in an empty name and course', async () => {
  const t = setup();
  assert.deepEqual(await t.run(), { read: 1, failed: 0 });
  assert.equal(appends(t.calls)[0].body.children[0].type, 'heading_2');
  const props = t.calls.find(c => c.path === '/pages/p1').body.properties;
  assert.equal(props.Course.select.name, 'AP Physics');
  assert.equal(props.Name.title[0].text.content, 'Forces');
  assert.deepEqual(await t.run(), { read: 0, failed: 0 });
  await t.run();
  assert.equal(appends(t.calls).length, 1);
  // only his own pages are asked for, and nothing is deleted
  assert.deepEqual(t.calls.find(c => c.path.endsWith('/query')).body.filter, { property: 'Sync key', rich_text: { is_empty: true } });
  assert.ok(!t.calls.some(c => c.method === 'DELETE'));
});

test('a class that is not on the list is left empty', async () => {
  const t = setup({ course: 'Basket weaving' });
  await t.run();
  assert.equal(t.calls.find(c => c.path === '/pages/p1').body.properties.Course, undefined);
});

test('a picture the model cannot take is said so, not sent to it', async () => {
  const t = setup({ bytes: Buffer.from('ftypheic') });
  await t.run();
  assert.ok(!t.calls.some(c => c.path.endsWith('/api/chat')));
  assert.match(JSON.stringify(appends(t.calls)[0].body), /can't read this kind/);
});

test('with no vision model nothing is written', async () => {
  const t = setup({ models: ['qwen3:14b'] });
  assert.deepEqual(await t.run(), { read: 0, failed: 0 });
  assert.equal(appends(t.calls).length, 0);
});

test('the model that read his test whiteboard is chosen over another one listed first', async () => {
  const t = setup({ models: ['qwen3-vl:4b', 'qwen3-vl:8b-instruct'] });
  await t.run();
  assert.equal(t.calls.find(c => c.path.endsWith('/api/chat')).body.model, 'qwen3-vl:8b-instruct');
});
