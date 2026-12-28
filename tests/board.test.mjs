import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoard } from '../scripts/board.mjs';

test('board: post, list for someone, update, result, history', () => {
  let t = new Date('2026-12-12T00:00:00Z');
  const b = createBoard(join(mkdtempSync(join(tmpdir(), 'sb-board-')), 'board.json'), () => t);
  const p = b.post({ title: 'Summarize Ch 9', details: 'From the study pack.', for: 'Claude' }, 'chatgpt');
  assert.equal(p.ok, true);
  assert.equal(p.task.for, 'claude'); assert.equal(p.task.from, 'argon'); assert.equal(p.task.status, 'open');
  assert.equal(b.list({ for: 'claude' }).tasks.length, 1);
  assert.equal(b.list({ for: 'codex' }).tasks.length, 0);
  assert.equal(b.update({ id: p.task.id, status: 'nope' }).ok, false);
  assert.equal(b.update({ id: 'zzz', status: 'done' }).ok, false);
  t = new Date('2026-12-12T01:00:00Z');
  assert.equal(b.update({ id: p.task.id, status: 'done', result: 'Done: see note X.' }, 'claude').task.status, 'done');
  const full = b.list({ id: p.task.id }).task;
  assert.equal(full.result, 'Done: see note X.'); assert.equal(full.log.length, 2); assert.equal(full.log[1].by, 'claude');
  assert.equal(b.list({}).tasks.length, 1);
  t = new Date('2026-12-25T00:00:00Z');
  assert.equal(b.list({}).tasks.length, 0, 'closed tasks drop off the default view after a week');
  assert.equal(b.list({ days: 30 }).tasks.length, 1);
});

test('board: refuses empty titles and secrets', () => {
  const b = createBoard(join(mkdtempSync(join(tmpdir(), 'sb-board-')), 'board.json'));
  assert.equal(b.post({ title: ' ', for: 'claude' }).ok, false);
  assert.equal(b.post({ title: 'Use key', details: 'sk-abcdefghijklmnopqrstuvwx', for: 'claude' }).ok, false);
});

test('messages: send, inbox marks read, reply threads', () => {
  const b = createBoard(join(mkdtempSync(join(tmpdir(), 'sb-board-')), 'board.json'));
  const m = b.message({ to: 'Claude', text: 'Wake word is now Argon.' }, 'argon');
  assert.equal(m.ok, true);
  assert.equal(b.message({ to: 'claude', text: 'x', reply_to: 'nope' }, 'argon').ok, false);
  const inbox = b.inbox({ for: 'claude' });
  assert.equal(inbox.messages.length, 1); assert.equal(inbox.messages[0].from, 'argon');
  assert.equal(b.inbox({ for: 'claude' }).messages.length, 0, 'read once');
  assert.equal(b.inbox({ for: 'claude', all: true }).messages.length, 1);
  const r = b.message({ to: 'argon', text: 'Got it.', reply_to: m.sent.id }, 'claude');
  assert.equal(r.sent.thread, m.sent.thread);
  assert.equal(b.inbox({}, 'argon').messages[0].text, 'Got it.');
  assert.equal(b.inbox({ thread: m.sent.thread }).messages.length, 2);
});

test('messages: peek counts without marking read', () => {
  const b = createBoard(join(mkdtempSync(join(tmpdir(), 'sb-board-')), 'board.json'));
  b.message({ to: 'claude', text: 'Hi' }, 'argon');
  assert.deepEqual(b.inbox({ for: 'claude', peek: true }), { ok: true, unread: 1, from: ['argon'] });
  assert.equal(b.inbox({ for: 'claude' }).messages.length, 1);
  assert.equal(b.inbox({ for: 'claude', peek: true }).unread, 0);
});
