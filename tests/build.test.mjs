import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const build = (vault, out, ...args) => execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), vault, '--out', out, ...args], { encoding: 'utf8' });
const graphOf = html => JSON.parse(html.match(/<script type="application\/json" id="graph">([\s\S]*?)<\/script>/)[1]);

test('sample vault builds into one self-contained page', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-'));
  const out = join(dir, 'brain.html');
  const log = build(join(root, 'examples/sample-vault'), out, '--owner', 'Test');
  assert.match(log, /53 notes, \d+ links, 7 spiral arms/);
  const html = readFileSync(out, 'utf8');
  const graph = graphOf(html);
  assert.equal(graph.nodes.length, 53);
  assert.equal(graph.clusters.length, 7);
  const glovebox = graph.nodes.find(n => n.title === 'Glovebox');
  assert.deepEqual(glovebox.links.map(i => graph.nodes[i].title).sort(),
    ['Argon Purge', 'Inert Atmosphere', 'Lab Safety', 'Moisture Traps', 'Oxygen Sensor', 'Vacuum Pump']);
  assert.equal(new Date(glovebox.created).toISOString().slice(0, 10), '2026-06-12');
  assert.deepEqual(glovebox.sections, ['Systems', 'Goal', 'Checklist', 'Purge cycle', 'Readings', 'Open issues']);
  assert.equal(glovebox.meta.source, 'sample');
  // nothing that could reach the network
  assert.doesNotMatch(html, /\b(src|href)=["']?https?:/i);
  assert.match(html, /default-src 'none'/);
});

test('raw HTML and script tricks in notes stay inert text', () => {
  const vault = mkdtempSync(join(tmpdir(), 'sb-vault-'));
  writeFileSync(join(vault, 'Evil.md'), [
    '# Evil',
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(2)>',
    '[click me](javascript:alert(3))',
    '</script><script>alert(4)</script>',
    'Link to [[Target]] and [web](https://example.com).',
    ' line separator ',
  ].join('\n'));
  writeFileSync(join(vault, 'Target.md'), '# Target\nHello.');
  const out = join(tmpdir(), `sb-evil-out-${Date.now()}.html`);
  build(vault, out);
  const html = readFileSync(out, 'utf8');
  // exactly two script elements: the JSON data and the app
  assert.equal((html.match(/<script/gi) || []).length, 2);
  const graph = graphOf(html);
  const evil = graph.nodes.find(n => n.title === 'Evil');
  // no real tags beyond what Markdown makes, no event-handler attributes, no script URLs in links
  assert.doesNotMatch(evil.html, /<(script|img|iframe|object|svg)\b/i);
  assert.doesNotMatch(evil.html, /<[^>]*\son\w+\s*=/i);
  for (const [, href] of evil.html.matchAll(/<a [^>]*href="([^"]*)"/g)) assert.match(href, /^(#|https:\/\/)/);
  assert.match(evil.html, /&lt;script&gt;/);
  assert.match(evil.html, /data-page="\d+"/);
  assert.match(evil.html, /href="https:\/\/example.com" target="_blank" rel="noopener noreferrer"/);
});

test('notes are only read, never changed', () => {
  const vault = mkdtempSync(join(tmpdir(), 'sb-ro-'));
  mkdirSync(join(vault, 'A'));
  writeFileSync(join(vault, 'A', 'One.md'), '---\ntags: [x]\n---\n# One\nSee [[Two]].');
  writeFileSync(join(vault, 'Two.md'), '# Two\n#tagged text');
  const before = readdirSync(vault, { recursive: true }).map(f => [f, statSync(join(vault, f)).mtimeMs]);
  build(vault, join(tmpdir(), `sb-ro-out-${Date.now()}.html`));
  const after = readdirSync(vault, { recursive: true }).map(f => [f, statSync(join(vault, f)).mtimeMs]);
  assert.deepEqual(after, before);
});

test('refuses to write into the notes folder or over other files', () => {
  const vault = mkdtempSync(join(tmpdir(), 'sb-guard-'));
  writeFileSync(join(vault, 'Note.md'), '# Note');
  const run = out => { try { build(vault, out); return null; } catch (e) { return String(e.stderr || e.message); } };
  assert.match(run(join(vault, 'brain.html')), /inside your notes folder/);
  assert.match(run(join(vault, 'Note.md')), /inside your notes folder/);
  const other = join(tmpdir(), `sb-guard-${Date.now()}.html`);
  writeFileSync(other, '<html><title>My homework</title></html>');
  assert.match(run(other), /isn't a Second Brain page/);
  assert.equal(readFileSync(other, 'utf8'), '<html><title>My homework</title></html>');
  const fresh = join(tmpdir(), `sb-guard-ok-${Date.now()}.html`);
  assert.equal(run(fresh), null);
  assert.equal(run(fresh), null, 'rebuilding over its own page is fine');
});

test('--index saves every note and passage as plain text for an assistant to search', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-')), vault = join(dir, 'vault');
  mkdirSync(join(vault, 'Builds'), { recursive: true });
  writeFileSync(join(vault, 'Builds', 'Wake word.md'), [
    '---', 'title: "Wake word tuning"', 'created: 2026-05-01', 'updated: 2026-05-03', 'tags: [jarvis]', 'activity: 2026-05-01:3 2026-05-03:1', '---',
    'Notes on the wake word.', '', '*Related: [[Pump oil]]*', '',
    '## How do I lower the threshold?', '', 'Set **threshold** to 0.4 &amp; re-arm after 2 s.', '',
    '### Results', '', 'Fewer misses <script>alert(1)</script> at night.', '',
  ].join('\n'));
  writeFileSync(join(vault, 'Pump oil.md'), '# Pump oil\n\nChange it every 300 hours.\n');
  const index = join(dir, 'brain-index.json');
  build(vault, join(dir, 'brain.html'), '--index', index);
  const data = JSON.parse(readFileSync(index, 'utf8'));
  assert.equal(data.app, 'second-brain-index');
  assert.equal(data.version, 1);
  const k = data.notes.findIndex(n => n.title === 'Wake word tuning');
  assert.deepEqual({ ...data.notes[k], created: undefined, updated: undefined },
    { title: 'Wake word tuning', path: 'Builds/Wake word.md', folder: 'Builds', tags: ['jarvis'], created: undefined, updated: undefined });
  assert.equal(new Date(data.notes[k].updated).toISOString().slice(0, 10), '2026-05-03');
  const mine = data.passages.filter(p => p.note === k);
  assert.deepEqual(mine.map(p => [p.section, p.heading]), [[-1, ''], [0, 'How do I lower the threshold?'], [1, 'Results']]);
  assert.equal(mine[0].text, 'Notes on the wake word.');               // the Related line is left out
  assert.equal(mine[1].text, 'Set threshold to 0.4 & re-arm after 2 s.');
  assert.equal(mine[2].text, 'Fewer misses <script>alert(1)</script> at night.');  // typed text stays text
  assert.doesNotMatch(JSON.stringify(data.passages), /<\/?(p|strong|em|h\d|a|code)\b/);  // no rendered markup
  build(vault, join(dir, 'brain.html'), '--index', index);                // its own file is replaced
  writeFileSync(join(dir, 'other.json'), '{"keep": true}');
  for (const bad of [join(dir, 'other.json'), join(vault, 'index.json'), join(dir, 'index.txt')]) {
    assert.throws(() => build(vault, join(dir, 'brain.html'), '--index', bad), /won't be overwritten|inside your notes folder|must end in \.json/);
  }
  assert.equal(readFileSync(join(dir, 'other.json'), 'utf8'), '{"keep": true}');
});
