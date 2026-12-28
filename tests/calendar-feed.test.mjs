import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderIcs, startFeed } from '../scripts/calendar-feed.mjs';

const now = new Date('2026-12-10T15:00:00Z');
const store = { items: [
  { id: 'a', title: 'Quiz, big', kind: 'test', date: '2026-12-10', time: '', course: 'Anatomy', done: false },
  { id: 'b', title: 'HW', kind: 'due', date: '2026-12-31', time: '23:59', course: 'Eng', done: false },
  { id: 'c', title: 'Lab', kind: 'task', date: '2026-12-11', time: '14:30', done: false },
  { id: 'd', title: 'Done', kind: 'due', date: '2026-12-11', done: true },
  { id: 'e', title: 'Far', kind: 'due', date: '2027-06-01', done: false }] };

test('ics has open items in range, escaped, all-day and timed', () => {
  const t = renderIcs(store, now);
  assert.match(t, /SUMMARY:Anatomy: Quiz\\, big/);
  assert.match(t, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(t, /DTSTART:20261211T143000/);
  assert.doesNotMatch(t, /Done|Far/);
  assert.equal((t.match(/BEGIN:VEVENT/g) || []).length, 3);
});

test('only the secret path is served', async () => {
  const d = mkdtempSync(join(tmpdir(), 'feed-')), path = join(d, 'upcoming.json');
  writeFileSync(path, JSON.stringify({ version: 1, items: store.items }));
  const { server, code } = await startFeed({ store: path, port: 0, log: () => {} });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/cal/wrong.ics`)).status, 404);
  assert.equal((await fetch(`${base}/`)).status, 404);
  const ok = await fetch(`${base}/cal/${code}.ics`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /BEGIN:VCALENDAR/);
  assert.equal(JSON.parse(readFileSync(join(d, 'calendar-feed.json'), 'utf8')).code, code);
  server.close();
});
