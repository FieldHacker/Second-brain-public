import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { exportGuides, guideBlocks } from '../scripts/notion-export.mjs';
import { renderGuide } from '../scripts/unit-guides.mjs';

const databaseId = '11111111-1111-1111-1111-111111111111';
const pageId = '22222222-2222-2222-2222-222222222222';
const token = 'test-only-not-a-real-token';
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'notion-export-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vault = join(dir, 'notes'), configPath = join(dir, 'private', 'config.json');
  mkdirSync(vault); mkdirSync(join(dir, 'private'));
  writeFileSync(configPath, JSON.stringify({ token, databaseId }));
  return { dir, vault, configPath };
}
function mockFetch(calls, failure) {
  return async (url, options) => {
    const call = { url, ...options, body: JSON.parse(options.body) };
    calls.push(call);
    if (failure) { const failed = failure(call); if (failed) return failed; }
    return { ok: true, json: async () => options.method === 'POST' ? { id: pageId } : { results: [] } };
  };
}
const guide = body => `---\ntitle: "Unit 2 study guide"\nsource: unit-guide\n---\n${body}`;

test('missing config, absent token and blank token skip without touching the vault or fetch', async t => {
  const f = fixture(t), fetchImpl = () => { assert.fail('no network when disabled'); };
  for (const config of [null, {}, { token: '' }, { token: '  ', databaseId }]) {
    if (config === null) rmSync(f.configPath); else writeFileSync(f.configPath, JSON.stringify(config));
    assert.deepEqual(await exportGuides({ configPath: f.configPath, fetchImpl }), { exported: 0, skipped: 0, disabled: true });
  }
  assert.equal(existsSync(join(f.dir, 'private', 'state.json')), false);
});

test('exports actual generated guide content, authenticates and skips unchanged files', async t => {
  const f = fixture(t), calls = [];
  const text = renderGuide({ guide: { topic: 'Forces', overview: 'F = ma.', sections: [{ heading: 'Laws', points: ['Force accelerates mass.'] }] },
    course: 'Physics', unit: { display: 'Unit 2', name: 'Unit 2' }, items: [], model: 'test', pictures: [] });
  writeFileSync(join(f.vault, 'guide.md'), text);
  writeFileSync(join(f.vault, 'ordinary.md'), '# My notes\nsource: unit-guide\n');
  writeFileSync(join(f.vault, 'teacher.md'), '---\nsource: canvas-file\n---\nTeacher material.');
  const options = { ...f, fetchImpl: mockFetch(calls) };
  assert.deepEqual(await exportGuides(options), { exported: 1, skipped: 0, disabled: false });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.notion.com/v1/pages');
  assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
  assert.equal(calls[0].headers['Notion-Version'], '2022-06-28');
  assert.deepEqual(calls[0].body.parent, { database_id: databaseId });
  assert.equal(calls[0].body.properties.Name.title[0].text.content, 'Unit 2 study guide');
  const content = calls[1].body.children.map(b => b.paragraph.rich_text[0].text.content).join('');
  assert.match(content, /F = ma\./);
  assert.equal(content, text.replace(/^---\n[\s\S]*?\n---\n?/, ''));
  assert.doesNotMatch(content, /guide_hash:|model: test/);
  assert.deepEqual(await exportGuides(options), { exported: 0, skipped: 1, disabled: false });
  assert.equal(calls.length, 2);
  assert.ok(!readFileSync(join(f.dir, 'private', 'state.json'), 'utf8').includes(token));
  writeFileSync(join(f.vault, 'guide.md'), text.replace('F = ma.', 'Updated guide.'));
  assert.equal((await exportGuides(options)).exported, 1);
  assert.equal(calls.filter(c => c.method === 'POST').length, 2, 'changed guides create a new snapshot');
});

test('Notion limits: all text survives Unicode chunking and blocks append in batches of 100', async t => {
  const f = fixture(t), calls = [], body = `${'a'.repeat(1899)}😀\n${'study\n'.repeat(34000)}`;
  const blocks = guideBlocks(body);
  assert.ok(blocks.length > 100);
  assert.equal(blocks.map(b => b.paragraph.rich_text[0].text.content).join(''), body);
  for (const b of blocks) {
    const text = b.paragraph.rich_text[0].text.content;
    assert.ok(text.length <= 1900);
    assert.ok(!/[\uD800-\uDBFF]$/.test(text));
  }
  writeFileSync(join(f.vault, 'large.md'), guide(body));
  await exportGuides({ ...f, fetchImpl: mockFetch(calls) });
  assert.deepEqual(calls.slice(1).map(c => c.body.children.length), [100, blocks.length - 100]);
});

test('multibyte guides also respect the request byte limit', async t => {
  const f = fixture(t), calls = [], body = '神'.repeat(1900 * 101);
  writeFileSync(join(f.vault, 'large.md'), guide(body));
  await exportGuides({ ...f, fetchImpl: mockFetch(calls) });
  assert.ok(calls[1].body.children.length < 100);
  for (const c of calls.slice(1)) assert.ok(Buffer.byteLength(JSON.stringify(c.body)) <= 450_000);
  assert.equal(calls.slice(1).flatMap(c => c.body.children).map(b => b.paragraph.rich_text[0].text.content).join(''), body);
});

test('failed append checkpoints resume the same page after confirmed batches; errors are not persisted', async t => {
  const f = fixture(t), calls = [];
  writeFileSync(join(f.vault, 'g.md'), guide('a'.repeat(1900 * 101)));
  let appended = 0;
  const failed = mockFetch(calls, c => c.method === 'PATCH' && ++appended === 2 && { ok: false, status: 429,
    json: async () => { assert.fail('error body must not be read'); } });
  await assert.rejects(exportGuides({ ...f, fetchImpl: failed }), /HTTP 429/);
  const statePath = join(f.dir, 'private', 'state.json');
  const record = Object.values(JSON.parse(readFileSync(statePath, 'utf8')).guides)[0];
  assert.equal(record.pageId, pageId);
  assert.equal(record.complete, false);
  assert.equal(record.nextBlock, 100);
  assert.equal((await exportGuides({ ...f, fetchImpl: mockFetch(calls) })).exported, 1);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  assert.equal(calls.at(-1).url, `https://api.notion.com/v1/blocks/${pageId}/children`);
  assert.equal(calls.at(-1).body.children.length, 1, 'does not repeat the first confirmed batch');
});

test('validates config, sanitizes failures and supports a custom database title property', async t => {
  const f = fixture(t), calls = [];
  writeFileSync(join(f.vault, 'g.md'), guide('Content'));
  writeFileSync(f.configPath, '{bad-json');
  await assert.rejects(exportGuides(f), /Cannot read Notion config/);
  writeFileSync(f.configPath, JSON.stringify({ token }));
  await assert.rejects(exportGuides(f), /valid databaseId/);
  writeFileSync(f.configPath, JSON.stringify({ token, databaseId, titleProperty: 'Guide' }));
  await assert.rejects(exportGuides({ ...f, statePath: f.configPath }), /different files/);
  await assert.rejects(exportGuides({ ...f, fetchImpl: async () => { throw new Error(token); } }), e => !e.message.includes(token));
  await assert.rejects(exportGuides({ ...f, fetchImpl: mockFetch([], () => ({ ok: false, status: 401 })) }), /HTTP 401/);
  await exportGuides({ ...f, fetchImpl: mockFetch(calls) });
  assert.equal(calls[0].body.properties.Guide.title[0].text.content, 'Unit 2 study guide');
});

test('CLI skips with no token and rejects incomplete arguments', t => {
  const f = fixture(t);
  writeFileSync(f.configPath, '{}');
  assert.match(execFileSync(process.execPath, ['scripts/notion-export.mjs', '--config', f.configPath], { encoding: 'utf8' }), /skipped: no token/);
  assert.throws(() => execFileSync(process.execPath, ['scripts/notion-export.mjs', '--config'], { encoding: 'utf8', stdio: 'pipe' }), /Usage:/);
});
