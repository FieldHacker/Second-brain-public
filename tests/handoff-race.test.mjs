// ChatGPT and Claude each have their own program that saves handoffs. When both saved on one topic at the same moment, each moved the
// other's away as "the older one", and none was left: the next assistant started from nothing, though both had heard "saved".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Brain } from '../scripts/brain-core.mjs';

test('two assistants saving on one topic at the same moment leave one current handoff, and the later one is shown the other', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-handoff-race-')), handoffs = join(dir, 'Handoffs'), rounds = 40;
  // both programs start each round at the same instant
  const code = `import { Brain } from ${JSON.stringify(new URL('../scripts/brain-core.mjs', import.meta.url).href)};
    const [index, handoffs, client, start] = process.argv.slice(1), brain = new Brain({ index, handoffs, client }), out = [];
    for (let i = 0; i < ${rounds}; i++) { while (Date.now() < +start + i * 40); const r = brain.saveHandoff({ topic: 'Made-up topic ' + i, summary: 'Written by ' + client + '.' }); out.push(r.ok ? r.replaced?.length || 0 : r.error); }
    console.log(JSON.stringify(out));`;
  const start = Date.now() + 1500;
  const told = await Promise.all(['chatgpt', 'claude'].map(client => new Promise(done => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code, join(dir, 'none.json'), handoffs, client, String(start)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.on('close', () => done(JSON.parse(out)));
  })));
  const current = new Brain({ index: join(dir, 'none.json'), handoffs }), files = readdirSync(handoffs).filter(f => f.endsWith('.md'));
  const without = [...Array(rounds).keys()].filter(i => !files.some(f => f.includes(` Made-up topic ${i} (`)));
  assert.deepEqual(without, [], 'no topic is left without a current handoff');
  assert.equal(files.length, rounds, 'and none has two');
  for (let i = 0; i < rounds; i++) assert.deepEqual([told[0][i], told[1][i]].sort(), [0, 1], `round ${i}: one saved first, the other was shown it`);
  assert.equal(current.recentHandoffs({ query: 'topic', limit: 20 }).handoffs.length, 20);
  assert.deepEqual(readdirSync(handoffs).filter(f => /lock/.test(f)), [], 'no lock is left');
});
