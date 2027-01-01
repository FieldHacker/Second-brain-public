// A handoff that held something like a key was refused without saying what set it off, so the assistant guessed and tried again.
// The ids assistants write every day (a session, a message) were taken for keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Brain, redact, whySecret } from '../scripts/brain-core.mjs';

test('a refused handoff says what set it off, and ids are not keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-why-')), brain = new Brain({ index: join(dir, 'none.json'), handoffs: join(dir, 'handoffs') });
  const madeUp = 'Zx9Qk2Lm8Pq4Rt6V' + 'w1Yb3Nc5Hd7Jf0Gs';   // in two parts, so that no scanner takes it for a real one
  const word = brain.saveHandoff({ topic: 'Made-up lock', summary: 'Passcode mode is built.' });
  assert.equal(word.ok, false);
  assert.match(word.error, /What set it off: the word "passcode"/);
  const key = brain.saveHandoff({ topic: 'Link', summary: `It uses ${madeUp} now.` });
  assert.match(key.error, /something that looks like a key or token \(it starts "Zx9Q", 32 characters\)/);
  assert.doesNotMatch(key.error, /Zx9Qk2/);
  assert.match(whySecret('the card 4111 1111 1111 1111'), /a long number/);
  assert.equal(whySecret('Nothing private here.'), '');
  for (const kind of ['session', 'cmsg', 'chan', 'trig']) {
    const id = `${kind}_01${'Ab3'.repeat(9)}`;
    assert.equal(redact(`Tell ${id} when it is in.`), `Tell ${id} when it is in.`);
    assert.equal(brain.saveHandoff({ topic: `Told ${kind}`, summary: `Tell ${id} when it is in.` }).ok, true, id);
  }
  assert.match(redact(`x session_01${'Ab3'.repeat(9)}/${madeUp}`), /hidden/, 'a key behind such an id is still hidden');
});
