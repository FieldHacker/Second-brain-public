import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedIndex } from '../scripts/embed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const build = (...args) => execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), ...args], { encoding: 'utf8' });
const graphOf = html => JSON.parse(html.match(/<script type="application\/json" id="graph">([\s\S]*?)<\/script>/)[1]);

// A stand-in for Ollama: each word lands in one of 64 dimensions, so text sharing words is similar.
function fakeOllama() {
  const calls = { embed: 0, pull: 0 }, have = new Set();
  const vec = text => { const v = new Array(64).fill(0); for (const w of text.toLowerCase().match(/[a-z]{3,}/g) || []) { let h = 0; for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0; v[h % 64] += 1; } return v; };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const send = obj => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/api/tags') return send({ models: [...have].map(name => ({ name })) });
      const b = JSON.parse(body || '{}');
      if (req.url === '/api/pull') { calls.pull++; have.add(`${b.model}:latest`); res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); return res.end('{"status":"pulling","total":10,"completed":10}\n{"status":"success"}\n'); }
      if (req.url === '/api/embed') { calls.embed++; return send({ embeddings: b.input.map(vec) }); }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, calls, base: `http://127.0.0.1:${server.address().port}` })));
}

test('passages that mean the same thing are linked, through embed.mjs and the builder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-embed-')), vault = join(dir, 'vault');
  mkdirSync(join(vault, 'Builds'), { recursive: true });
  mkdirSync(join(vault, 'Fitness'), { recursive: true });
  const filler = ['astronomy telescope nebula galaxies', 'pottery kiln glaze ceramics', 'sailing harbor knots regatta', 'baking sourdough starter flour',
    'chess openings gambit endgame', 'violin bowing rosin strings', 'origami crane folding paper', 'beekeeping hive honey queen',
    'cycling cadence gears saddle', 'gardening tomatoes compost soil', 'photography aperture shutter lens', 'birdwatching warbler binoculars migration'];
  const pad = words => `${words} `.repeat(12);
  writeFileSync(join(vault, 'Builds', 'Wake word.md'), `## Lowering the wake word threshold\n\n${pad('wakeword threshold microphone sensitivity rearm detector')}`);
  writeFileSync(join(vault, 'Builds', 'Room hub.md'), `## Why the wake word misses at night\n\n${pad('wakeword threshold microphone sensitivity detector misses')}`);
  writeFileSync(join(vault, 'Fitness', 'Bench.md'), `## Bench press form\n\n${pad('bench press barbell chest elbows')}`);
  writeFileSync(join(vault, 'Fitness', 'Chest day.md'), `## Pressing heavier on chest day\n\n${pad('bench press barbell chest triceps')}`);
  filler.forEach((words, k) => writeFileSync(join(vault, `Other ${k}.md`), `## About ${words.split(' ')[0]} and more\n\n${pad(words)}`));
  const index = join(dir, 'index.json');
  build(vault, '--out', join(dir, 'brain.html'), '--index', index);
  const { server, calls, base } = await fakeOllama();
  try {
    const data = JSON.parse(readFileSync(index, 'utf8'));
    await assert.rejects(embedIndex({ index: data, base, log: () => {} }), /isn't in Ollama\. Run: ollama pull nomic-embed-text/);
    const cache = join(dir, 'cache.json');
    const sim = await embedIndex({ index: data, base, cachePath: cache, allowPull: true, log: () => {}, threads: 3 });
    assert.equal(calls.pull, 1);
    assert.equal(sim.app, 'second-brain-similar');
    assert.deepEqual(sim.passages['Builds/Wake word.md#0'].map(([p, s]) => [p, s]).slice(0, 1).map(([p, s]) => p), ['Builds/Room hub.md']);
    assert.equal(sim.passages['Fitness/Bench.md#0'][0][0], 'Fitness/Chest day.md');
    assert.ok(!Object.keys(sim.passages).some(k => k.startsWith('Other')), 'unrelated notes get no links');
    assert.equal(sim.notes['Builds/Room hub.md'][0][0], 'Builds/Wake word.md');
    // a second run embeds nothing new
    const before = calls.embed;
    assert.deepEqual((await embedIndex({ index: data, base, cachePath: cache, log: () => {} })).passages, sim.passages);
    assert.equal(calls.embed, before);
    // the builder puts them on the notes
    writeFileSync(join(dir, 'similar.json'), JSON.stringify(sim));
    build(vault, '--out', join(dir, 'brain.html'), '--similar', join(dir, 'similar.json'));
    const g = graphOf(readFileSync(join(dir, 'brain.html'), 'utf8'));
    const at = title => g.nodes.findIndex(n => n.title === title);
    assert.deepEqual(g.nodes[at('Wake word')].ss, [[0, [[at('Room hub'), 0]]]]);
    assert.equal(g.nodes[at('Wake word')].sim[0][0], at('Room hub'));
    assert.equal(g.nodes[at('Other 3')].ss, undefined);
    writeFileSync(join(dir, 'bad.json'), '{"app":"something-else"}');
    assert.throws(() => build(vault, '--out', join(dir, 'brain.html'), '--similar', join(dir, 'bad.json')), /wasn't made by scripts\/embed\.mjs/);
  } finally { server.close(); }
});
