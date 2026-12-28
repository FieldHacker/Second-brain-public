import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, inQuiet, isVip, phrase, fallbackLine, Queue, Texts, loadConfig, startFeed, DEFAULTS } from '../scripts/text-feed.mjs';
import { createTexts } from '../scripts/texts-tools.mjs';

const cfg = { ...DEFAULTS, vip: ['Alex'], mute: ['Spam Guy'], quiet: '22:30-07:00' };
const at = (h, m = 0) => new Date(2026, 11, 12, h, m);

test('quiet hours wrap past midnight', () => {
  assert.equal(inQuiet('22:30-07:00', at(23)), true);
  assert.equal(inQuiet('22:30-07:00', at(6, 59)), true);
  assert.equal(inQuiet('22:30-07:00', at(7)), false);
  assert.equal(inQuiet('13:00-14:00', at(13, 30)), true);
  assert.equal(inQuiet('', at(3)), false);
});

test('VIPs by name or family word', () => {
  assert.equal(isVip('Alex Smith', cfg), true);
  assert.equal(isVip('Mom', cfg), true);
  assert.equal(isVip('Alexbeth', cfg), false);
  assert.equal(isVip('Sam', cfg), false);
});

test('decide: old, muted, quiet, game mode', () => {
  const now = at(16), msg = { who: 'Sam', text: 'yo', at: now.getTime() / 1000 };
  assert.deepEqual(decide(msg, cfg, { now }), { vip: false });
  assert.equal(decide({ ...msg, at: msg.at - 3600 }, cfg, { now }).skip, 'old');
  assert.equal(decide({ ...msg, who: 'Spam Guy' }, cfg, { now }).skip, 'muted');
  assert.equal(decide({ ...msg, who: 'Mom', at: at(23).getTime() / 1000 }, cfg, { now: at(23) }).skip, 'quiet hours');
  assert.equal(decide({ ...msg, who: 'Mom' }, cfg, { now, gaming: true }).skip, 'game mode');
  assert.deepEqual(decide({ ...msg, who: 'Mom' }, { ...cfg, games: 'vip' }, { now, gaming: true }), { vip: true });
  assert.equal(decide(msg, { ...cfg, games: 'vip' }, { now, gaming: true }).skip, 'game mode');
});

test('phrase: model line, model says no, model down', async () => {
  const msg = { who: 'Mom', text: 'are you home for dinner? https://x.y/z' };
  assert.equal(await phrase(msg, true, async () => ({ speak: true, line: 'Sam, your mom wants to know if you are home for dinner.' })),
    'Sam, your mom wants to know if you are home for dinner.');
  assert.equal(await phrase({ who: 'Sam', text: 'lol' }, false, async () => ({ speak: false, line: '' })), null);
  assert.equal(await phrase({ who: 'Sam', text: 'lol' }, false, async () => { throw new Error('down'); }), null);
  assert.equal(await phrase(msg, true, async () => { throw new Error('down'); }), 'Sam, your mom texted: are you home for dinner? a link');
  assert.equal(fallbackLine({ who: 'Alex', text: 'hi', group: true, chat: 'Fam' }), 'Sam, Alex texted in Fam: hi');
});

test('queue: after, expiry, waiting', async () => {
  const q = new Queue(1000);
  q.push('a', 0); q.push('b', 500);
  assert.deepEqual(q.after(1, 600).map(i => i.line), ['b']);
  assert.deepEqual(q.after(0, 1200).map(i => i.line), ['b']);
  const q2 = new Queue(60000), p = q2.wait(0, 2000);
  q2.push('c');
  assert.deepEqual((await p).map(i => i.line), ['c']);
  assert.deepEqual(await new Queue().wait(0, 10), []);
});

test('server: Mac posts, Pi hears; strangers and wrong tokens refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-')), config = join(dir, 'text-feed.json');
  const c = loadConfig(config);
  assert.ok(c.token.length >= 20);
  const saved = JSON.parse(readFileSync(config, 'utf8'));
  saved.allow = ['127.0.0.1']; saved.pi = ['127.0.0.1']; saved.quiet = ''; saved.vip = ['Alex']; saved.speak = true;
  (await import('node:fs')).writeFileSync(config, JSON.stringify(saved));
  const { server } = await startFeed({ config, port: 0, host: '127.0.0.1', log: () => {}, ask: async u => ({ speak: true, line: /Alex/.test(u) ? 'Sam, Alex says she loves you.' : '' }) });
  const base = `http://127.0.0.1:${server.address().port}`, H = { 'x-atlas-token': saved.token };
  try {
    assert.equal((await fetch(base + '/announce', { headers: { 'x-atlas-token': 'nope' } })).status, 401);
    const first = await (await fetch(base + '/announce', { headers: H })).json();
    const waiting = fetch(`${base}/announce?after=${first.next}&wait=5`, { headers: H }).then(r => r.json());
    const r = await fetch(base + '/live', { method: 'POST', body: JSON.stringify({ messages: [{ who: 'Alex', chat: 'Alex', text: 'love you', at: Date.now() / 1000 }] }) });
    assert.equal(r.status, 202);
    const got = await waiting;
    assert.deepEqual(got.lines, ['Sam, Alex says she loves you.']);
    const again = await (await fetch(`${base}/announce?after=${got.next}&wait=0`, { headers: H })).json();
    assert.deepEqual(again.lines, []);
    const inst = await (await fetch(base + '/pi/install')).text();
    assert.match(inst, /atlas-announce/); assert.ok(inst.includes(saved.token));
    assert.match(await (await fetch(base + '/pi/announcer.py')).text(), /def say/);
  } finally { server.close(); }
});

test('texts store: recent by conversation, waiting, replies only to known chats', () => {
  const t = new Texts(48 * 3600000), now = Date.UTC(2026, 11, 12, 15), s = now / 1000;
  t.add({ who: 'Alex', chat: 'Alex', chat_id: 'any;-;+1', text: 'love you', at: s - 600 }, now);
  t.add({ who: 'Mom', chat: 'Mom', chat_id: 'any;-;+2', text: 'dinner?', at: s - 300 }, now);
  t.add({ who: 'Me', me: true, chat: 'Mom', chat_id: 'any;-;+2', text: 'yes', at: s - 200 }, now);
  t.add({ who: 'Sam', chat: 'Sam', chat_id: 'any;-;+3', text: 'old', at: s - 3 * 86400 }, now);
  const r = t.recent({}, now);
  assert.deepEqual(r.map(c => [c.chat, c.waiting]), [['Mom', false], ['Alex', true]]);
  assert.deepEqual(r[0].messages.map(m => m.who), ['Mom', 'Me']);
  assert.deepEqual(t.recent({ who: 'alex' }, now).map(c => c.chat), ['Alex']);
  assert.equal(t.send('Sam', 'hi', now).ok, false);
  const o = t.send('alex', 'love you too', now);
  assert.ok(o.ok); assert.equal(o.to, 'Alex');
  assert.deepEqual(t.take(now), [{ id: o.id, chat_id: 'any;-;+1', text: 'love you too' }]);
  assert.deepEqual(t.take(now), []);
  t.done(o.id, true); assert.equal(t.status(o.id).status, 'sent');
});

test('server + brain tools: texts in, reply out through the Mac, nothing spoken by default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-')), config = join(dir, 'text-feed.json');
  const c = loadConfig(config);
  (await import('node:fs')).writeFileSync(config, JSON.stringify({ ...c, allow: ['127.0.0.1'], quiet: '' }));
  let asked = 0;
  const { server, queue } = await startFeed({ config, port: 0, host: '127.0.0.1', log: () => {}, ask: async () => { asked++; return { speak: true, line: 'x' }; } });
  const base = `http://127.0.0.1:${server.address().port}`;
  (await import('node:fs')).writeFileSync(config, JSON.stringify({ ...c, allow: ['127.0.0.1'], quiet: '', port: server.address().port }));
  const tools = createTexts(config);
  try {
    const r = await (await fetch(base + '/live', { method: 'POST', body: JSON.stringify({ seed: true, messages: [{ who: 'Alex', chat: 'Alex', chat_id: 'any;-;+1', text: 'love you', at: Date.now() / 1000 }] }) })).json();
    assert.equal(r.seeded, true);
    await new Promise(res => setTimeout(res, 20));
    assert.equal(asked, 0); assert.equal(queue.items.length, 0);
    const rec = await tools.recent({ hours: 2 });
    assert.equal(rec.chats[0].chat, 'Alex'); assert.equal(rec.chats[0].waiting, true);
    const draft = await tools.send({ to: 'Alex', text: 'love you too' });
    assert.equal(draft.sent, false);
    assert.deepEqual((await (await fetch(base + '/outbox')).json()).messages, []);
    const sent = await tools.send({ to: 'Alex', text: 'love you too', confirmed: true });
    assert.ok(sent.ok);
    const box = await (await fetch(base + '/outbox')).json();
    assert.deepEqual(box.messages.map(m => [m.chat_id, m.text]), [['any;-;+1', 'love you too']]);
    await fetch(base + '/sent', { method: 'POST', body: JSON.stringify({ id: box.messages[0].id, ok: true }) });
    assert.equal((await tools.send({ id: sent.id })).status, 'sent');
    assert.equal((await fetch(base + '/recent')).status, 401);
  } finally { server.close(); }
});

test('iPhone texts by name merge with the Mac\'s, once each; phone needs its code', async () => {
  const t = new Texts(), now = Date.UTC(2026, 11, 12, 15), s = now / 1000;
  t.add({ who: 'Alex', chat: 'Alex', text: 'love you', at: s - 60 }, now);
  t.add({ who: 'Alex', chat: 'Alex', chat_id: 'any;-;+1', text: 'love you', at: s - 58 }, now);
  t.add({ who: 'Me', me: true, chat: 'Alex', chat_id: 'any;-;+1', text: 'love you too', at: s - 30 }, now);
  t.add({ who: 'Alex', chat: 'Alex', text: 'see you at 6', at: s - 10 }, now);
  const r = t.recent({}, now);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].messages.map(m => m.text), ['love you', 'love you too', 'see you at 6']);
  assert.ok(t.send('Alex', 'ok', now).ok);

  const dir = mkdtempSync(join(tmpdir(), 'tf-')), config = join(dir, 'text-feed.json');
  const c = loadConfig(config);
  assert.ok(c.phoneCode);
  (await import('node:fs')).writeFileSync(config, JSON.stringify({ ...c, allow: [] }));
  const { server, texts } = await startFeed({ config, port: 0, host: '127.0.0.1', log: () => {} });
  const base = `http://127.0.0.1:${server.address().port}/live`;
  try {
    assert.equal((await fetch(base, { method: 'POST', body: '{"who":"Mom","text":"dinner?"}' })).status, 401);
    assert.equal((await fetch(base + '?code=' + c.phoneCode, { method: 'POST', body: '{"who":"Mom","text":"dinner?"}' })).status, 202);
    assert.deepEqual(texts.recent({}).map(x => [x.chat, x.messages[0].text]), [['Mom', 'dinner?']]);
  } finally { server.close(); }
});
