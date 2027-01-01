// A handoff can hold 20,000 characters, but only the first 4,000 were ever shown, with no way to the rest. And a save that replaced
// others gave back the text of one of them, cut without a word, while telling the assistant to carry over what is still true.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Brain } from '../scripts/brain-core.mjs';

const at = m => new Date(2026, 11, 24, 9, m);
const brainOf = () => { const dir = mkdtempSync(join(tmpdir(), 'sb-handoff-')); return new Brain({ index: join(dir, 'none.json'), handoffs: join(dir, 'Handoffs'), client: 'claude' }); };
const long = `The start. ${'Made-up detail. '.repeat(500)}The plotter waits for the new pen.`;   // 8,045 characters

test('a long handoff says how to get all of it, and then all of it comes', () => {
  const brain = brainOf();
  const saved = brain.saveHandoff({ topic: 'Made-up plotter', summary: long }, at(1));
  assert.match(saved.long, /first 4,000/, 'who saves it hears what the next one sees first');
  brain.saveHandoff({ topic: 'Something else', summary: 'Short.' }, at(2));
  const seen = brain.recentHandoffs({}, at(30)).handoffs.find(h => h.topic === 'Made-up plotter');
  assert.equal(seen.text.length, 4000);
  assert.match(seen.cut, /limit 1/);
  const [whole, ...more] = brain.recentHandoffs({ query: 'Made-up plotter', limit: 1 }, at(30)).handoffs;
  assert.match(whole.text, /waits for the new pen\.$/);
  assert.equal(whole.cut, undefined); assert.equal(more.length, 0);
  assert.equal(brain.saveHandoff({ topic: 'Short one', summary: 'Short.' }, at(3)).long, undefined);
});

test('what a save replaces comes back whole, one text for every topic it replaced', () => {
  const brain = brainOf();
  brain.saveHandoff({ topic: 'Made-up lights', summary: 'The lamp waits for a new bulb.' }, at(1));
  brain.saveHandoff({ topic: 'Made-up plotter', summary: long }, at(2));
  const { replaced } = brain.saveHandoff({ topic: 'Made-up plotter', summary: 'All done.', replaces: 'Made-up lights' }, at(3));
  assert.deepEqual(replaced.map(h => h.topic), ['Made-up plotter', 'Made-up lights']);
  assert.match(replaced[0].text, /waits for the new pen\.$/);
  assert.match(replaced[1].text, /waits for a new bulb/, 'another topic was not taken up by the newest one');
});

test('its topic as query brings back that one, not a newer one with a longer name', () => {
  const brain = new Brain({ index: join(tmpdir(), 'none.json'), handoffs: mkdtempSync(join(tmpdir(), 'sb-topic-')), arms: '*', client: 'claude' });
  brain.saveHandoff({ topic: 'Made-up plotter', summary: `${'The plotter draws. '.repeat(400)}The end.` }, new Date(2026, 11, 1));
  brain.saveHandoff({ topic: 'Made-up plotter line finder', summary: 'The made-up plotter plotter plotter line finder.' }, new Date(2026, 11, 2));
  const [one] = brain.recentHandoffs({ query: 'made-up plotter', limit: 1 }).handoffs;
  assert.equal(one.topic, 'Made-up plotter');
  assert.match(one.text, /The end\.$/);
});
