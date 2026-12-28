#!/usr/bin/env node
// Live text feed: the Mac posts each new text (his own replies too) within seconds (POST /live). They are kept in memory
// for two days, never on disk, so Argon and Claude can bring them up in conversation through the brain's recent_texts
// tool and write back with send_text (the reply waits in an outbox that the Mac picks up and sends from Messages).
// Speaking texts out loud on the Atlas Pi is off unless "speak": true; then the local model (Ollama) picks the ones
// worth saying and words them ("${OWNER}, your mom wants to know if you're home for dinner") for GET /announce.
// Only the Mac (texts, outbox) and this PC (recent, send; with the token) can reach it, plus the Pi for /announce.
//
//   node scripts/text-feed.mjs --config .pipeline/text-feed.json
//   settings (made on first start, edit freely; read again on every text):
//     speak    true to have the Pi say texts out loud (default false)
//     vip      names that are always announced (matched against the contact name; family words count too)
//     mute     names that are never announced
//     quiet    "22:30-07:00": nothing is announced in these hours
//     games    "mute" (default): nothing while game mode is on; "vip": only VIPs while gaming
//     allow    the Mac's Tailscale addresses (may post texts); pi: the Pi's addresses (may read lines)
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const OWNER = process.env.BRAIN_OWNER || 'Sam';
export const DEFAULTS = {
  port: 8769, speak: false, keepHours: 48, vip: [], mute: [], quiet: '22:30-07:00', games: 'mute',
  allow: [], pi: [],   // the Mac's and the announcer's addresses: nothing is trusted until you add them
  model: 'qwen3:14b', ollama: 'http://127.0.0.1:11434', maxAgeMinutes: 10, keepMinutes: 10,
};
const FAMILY = /\b(mom|mum|mommy|mama|mother|dad|daddy|papa|father|grandma|grandpa|granny|nana)\b/i;

export function loadConfig(path) {
  let c = {};
  try { c = JSON.parse(readFileSync(path, 'utf8')); } catch {}
  let changed = false;
  if (!c.token || String(c.token).length < 20) { c.token = randomBytes(18).toString('base64url'); changed = true; }
  if (!c.phoneCode) { c.phoneCode = randomBytes(12).toString('base64url'); changed = true; }
  if (changed) { c = { ...DEFAULTS, ...c }; writeFileSync(path, JSON.stringify(c, null, 1)); }
  return { ...DEFAULTS, ...c };
}

const words = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').trim();
export const nameMatches = (who, list) => (list || []).some(n => { const a = words(n); return a && (' ' + words(who) + ' ').includes(' ' + a + ' '); });
export const isVip = (who, cfg) => nameMatches(who, cfg.vip) || FAMILY.test(String(who || ''));

export function inQuiet(quiet, now = new Date()) {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(quiet || '').trim());
  if (!m) return false;
  const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4], t = now.getHours() * 60 + now.getMinutes();
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

// What to do with one text before the model sees it: skip it, or ask the model (vip says it is always spoken).
export function decide(msg, cfg, { now = new Date(), gaming = false } = {}) {
  if (!msg || !String(msg.text || '').trim()) return { skip: 'empty' };
  if (msg.at && now.getTime() / 1000 - msg.at > cfg.maxAgeMinutes * 60) return { skip: 'old' };
  if (nameMatches(msg.who, cfg.mute) || nameMatches(msg.chat, cfg.mute)) return { skip: 'muted' };
  if (inQuiet(cfg.quiet, now)) return { skip: 'quiet hours' };
  const vip = isVip(msg.who, cfg);
  if (gaming && !(cfg.games === 'vip' && vip)) return { skip: 'game mode' };
  return { vip };
}

export const SYS = `You are Atlas, ${OWNER}'s home assistant, speaking out loud in his room like a calm butler.
A text just arrived. Decide whether it is worth interrupting him for, and if so say it in one short spoken sentence.
Worth it: a question or request for ${OWNER}, a plan or time involving him, something urgent, or something warm and
personal from someone close. Not worth it: small talk that needs nothing, reactions, links or memes alone, ads, codes.
If VIP is yes, always speak it. Start with "${OWNER}," then pass the message on in your own words, short, as if
relaying it: "${OWNER}, your mom wants to know if you're home for dinner." "${OWNER}, Alex says she loves you."
Call a parent "your mom" or "your dad". Use the sender's name otherwise, and say "they" unless the text makes clear
how they refer to themselves. Never read out links, codes or long passages. In a group chat, name the group.
Answer JSON {"speak": true|false, "line": "..."}.`;

export async function askModel(cfg, user, fetchImpl = fetch) {
  const r = await fetchImpl(`${cfg.ollama}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ model: cfg.model, stream: false, think: false, format: 'json', keep_alive: '30m',
      options: { temperature: 0.3, num_ctx: 2048 }, messages: [{ role: 'system', content: SYS }, { role: 'user', content: user }] }) });
  if (!r.ok) throw new Error('ollama ' + r.status);
  const j = await r.json();
  return JSON.parse(j.message?.content || '{}');
}

const clean = s => String(s || '').replace(/https?:\/\/\S+/g, 'a link').replace(/\s+/g, ' ').trim();
export function fallbackLine(msg) {
  const t = clean(msg.text);
  return `${OWNER}, ${FAMILY.test(msg.who) ? 'your ' + words(msg.who).split(' ')[0] : msg.who} texted${msg.group ? ` in ${msg.chat}` : ''}: ${t.length > 140 ? t.slice(0, 137) + '...' : t}`;
}

// The spoken line for a text, or null. If the model is away, VIPs are still read out plainly.
export async function phrase(msg, vip, ask = u => null) {
  const user = `From: ${msg.who}${msg.group ? `\nGroup chat: ${msg.chat}` : ''}\nVIP: ${vip ? 'yes' : 'no'}\nText: ${clean(msg.text).slice(0, 600)}`;
  let a = null;
  try { a = await ask(user); } catch {}
  const line = a && typeof a.line === 'string' ? clean(a.line).slice(0, 220) : '';
  if (a && (a.speak === true || vip) && line) return line;
  if (a && a.speak === false && !vip) return null;
  return vip ? fallbackLine(msg) : null;
}

// The last two days of texts, by conversation, in memory only.
export class Texts {
  constructor(keepMs = 48 * 3600000) { this.keepMs = keepMs; this.chats = new Map(); this.outbox = []; this.nextOut = 1; }
  // the iPhone sends texts by name only, the Mac by chat id too: both land in one conversation, each text once
  add(m, now = Date.now()) {
    if (!m || !String(m.text || '').trim()) return;
    const name = String(m.chat || m.who || '?'), byName = `name:${words(name)}`;
    let key = m.chat_id ? String(m.chat_id) : null;
    if (!key) key = [...this.chats].find(([, c]) => c.chat_id && words(c.chat) === words(name))?.[0] || byName;
    let c = this.chats.get(key);
    if (m.chat_id && this.chats.has(byName)) {   // the phone got there first: fold its texts into the Mac's conversation
      const p = this.chats.get(byName); this.chats.delete(byName);
      c = c || { chat_id: m.chat_id, chat: name, group: Boolean(m.group), messages: [] };
      c.messages = [...c.messages, ...p.messages.filter(x => !c.messages.some(y => y.text === x.text && y.me === x.me && Math.abs(y.at - x.at) < 900))];
    }
    c = c || { chat_id: m.chat_id || null, chat: name, group: Boolean(m.group), messages: [] };
    c.chat = m.chat || c.chat; c.chat_id = c.chat_id || m.chat_id || null;
    const msg = { who: m.me ? 'Me' : m.who || name, me: Boolean(m.me), text: String(m.text).slice(0, 1500), at: Number(m.at) || now / 1000 };
    const dup = c.messages.some(x => x.me === msg.me && x.text === msg.text && Math.abs(x.at - msg.at) < 900);
    if (!dup) c.messages.push(msg);
    c.messages = c.messages.sort((a, b) => a.at - b.at).slice(-40); this.chats.set(key, c); this.prune(now);
  }
  prune(now = Date.now()) {
    for (const [k, c] of this.chats) { c.messages = c.messages.filter(x => now / 1000 - x.at < this.keepMs / 1000); if (!c.messages.length) this.chats.delete(k); }
    this.outbox = this.outbox.filter(o => now - o.made < 3600000);
  }
  // conversations with texts in the last `hours`, newest first; waiting = the last text is theirs (not answered yet)
  recent({ hours = 12, who = '', limit = 10 } = {}, now = Date.now()) {
    this.prune(now);
    const since = now / 1000 - Math.min(Math.max(Number(hours) || 12, 0.1), 48) * 3600;
    const out = [];
    for (const c of this.chats.values()) {
      if (who && !nameMatches(c.chat, [who]) && !c.messages.some(m => !m.me && nameMatches(m.who, [who]))) continue;
      const msgs = c.messages.filter(m => m.at >= since); if (!msgs.length) continue;
      const last = c.messages.at(-1);
      out.push({ chat: c.chat, group: c.group, waiting: !last.me, last_at: new Date(last.at * 1000).toISOString(),
        messages: c.messages.slice(-8).map(m => ({ who: m.who, text: m.text, at: new Date(m.at * 1000).toISOString() })) });
    }
    return out.sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, Math.min(Number(limit) || 10, 30));
  }
  find(to) {
    const all = [...this.chats.values()].filter(c => c.chat_id);
    return all.find(c => words(c.chat) === words(to)) || all.filter(c => nameMatches(c.chat, [to])).sort((a, b) => b.messages.at(-1).at - a.messages.at(-1).at)[0] || null;
  }
  send(to, text, now = Date.now()) {
    const c = this.find(to), t = String(text || '').trim();
    if (!t) return { ok: false, error: 'Nothing to send.' };
    if (!c) return { ok: false, error: `No recent conversation with "${to}" (only chats with texts in the last two days can be answered).` };
    const o = { id: this.nextOut++, chat_id: c.chat_id, chat: c.chat, text: t.slice(0, 2000), made: now, status: 'waiting for the Mac' };
    this.outbox.push(o); return { ok: true, id: o.id, to: c.chat, status: o.status };
  }
  take(now = Date.now()) { this.prune(now); const due = this.outbox.filter(o => o.status === 'waiting for the Mac'); for (const o of due) o.status = 'sending'; return due.map(({ id, chat_id, text }) => ({ id, chat_id, text })); }
  done(id, ok, error) { const o = this.outbox.find(x => x.id === Number(id)); if (o) o.status = ok ? 'sent' : `failed: ${String(error || 'unknown').slice(0, 200)}`; return Boolean(o); }
  status(id) { const o = this.outbox.find(x => x.id === Number(id)); return o ? { ok: true, id: o.id, to: o.chat, status: o.status } : { ok: false, error: 'No such message (sent ones are forgotten after an hour).' }; }
}

export class Queue {
  constructor(keepMs = 600000) { this.keepMs = keepMs; this.items = []; this.next = 1; this.waiters = new Set(); }
  push(line, now = Date.now()) {
    const it = { id: this.next++, at: now, line }; this.items.push(it); this.prune(now);
    for (const w of this.waiters) w(); this.waiters.clear(); return it;
  }
  prune(now = Date.now()) { this.items = this.items.filter(i => now - i.at < this.keepMs).slice(-20); }
  after(id, now = Date.now()) { this.prune(now); return this.items.filter(i => i.id > id); }
  wait(id, ms) {
    const got = this.after(id); if (got.length || ms <= 0) return Promise.resolve(got);
    return new Promise(done => { const w = () => { clearTimeout(t); done(this.after(id)); }; const t = setTimeout(() => { this.waiters.delete(w); done([]); }, ms); this.waiters.add(w); });
  }
}

const ipOf = req => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && timingSafeEqual(x, y); };

export function piInstall(cfg, base) {
  return `#!/bin/bash
# Atlas text announcer for the Pi: speaks important texts that reach the PC. Safe to run again.
set -euo pipefail
D="$HOME/atlas-announce"; mkdir -p "$D" "$HOME/.config/systemd/user"
curl -fsS "${base}/pi/announcer.py" -o "$D/announcer.py"
printf '%s\\n' '${JSON.stringify({ feed: base, token: cfg.token })}' > "$D/config.json"; chmod 600 "$D/config.json"
command -v pw-play >/dev/null || sudo apt-get install -y pipewire-bin
command -v espeak-ng >/dev/null || sudo apt-get install -y espeak-ng || true
[ -x "$D/venv/bin/python" ] || python3 -m venv "$D/venv"
"$D/venv/bin/pip" install -q piper-tts==1.9.1
[ -f "$D/voices/en_GB-alan-medium.onnx" ] || "$D/venv/bin/python" -m piper_tts.download_voices en_GB-alan-medium --data-dir "$D/voices" || echo "Voice download failed; espeak-ng will be used."
cat > "$HOME/.config/systemd/user/atlas-announce.service" <<EOF
[Unit]
Description=Atlas text announcer
After=pipewire.service
[Service]
ExecStart=$D/venv/bin/python $D/announcer.py
Restart=always
RestartSec=10
[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now atlas-announce
"$D/venv/bin/python" "$D/announcer.py" --say "Text announcements are on."
echo "Done. Logs: journalctl --user -u atlas-announce -f"
`;
}

export function startFeed({ config, isGaming = () => false, ask, log = console.log, host = '0.0.0.0', port } = {}) {
  const cfg0 = loadConfig(config);
  const conf = () => ({ ...loadConfig(config) });
  const queue = new Queue(cfg0.keepMinutes * 60000), texts = new Texts(cfg0.keepHours * 3600000);
  const asker = ask || (u => askModel(conf(), u));
  let busy = Promise.resolve();
  const handle = async msg => {
    const cfg = conf();
    if (!cfg.speak || msg.me) return;
    const d = decide(msg, cfg, { gaming: isGaming() });
    if (d.skip) { log(`text skipped (${d.skip})`); return; }
    const line = await phrase(msg, d.vip, asker);
    if (!line) { log('text not worth announcing'); return; }
    queue.push(line); log(`announcement queued${d.vip ? ' (vip)' : ''}`);
  };
  const server = createServer((req, res) => {
    const reply = (code, obj, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(obj) : obj); };
    const url = new URL(req.url || '/', 'http://x'), ip = ipOf(req), cfg = conf();
    if (req.method === 'GET' && url.pathname === '/health') return reply(200, { ok: true });
    if (req.method === 'POST' && url.pathname === '/live') {
      // the Mac by its address; the iPhone's Shortcut (any address on the tailnet) by the phone code in text-feed.json
      const phone = Boolean(cfg.phoneCode) && same(url.searchParams.get('code'), cfg.phoneCode);
      if (!cfg.allow.includes(ip) && !phone) return reply(401, { ok: false });
      const chunks = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > 1e6) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, { ok: false }); }
        if (phone && !Array.isArray(body.messages)) body = { messages: [{ who: body.who || body.sender, chat: body.who || body.sender, text: body.text, at: Date.now() / 1000 }] };
        const msgs = Array.isArray(body.messages) ? body.messages.slice(-400) : [];
        if (body.seed) texts.seeded = true;
        for (const m of msgs) texts.add(m);
        if (msgs.length) log(`${msgs.length} text${msgs.length > 1 ? 's' : ''} from the ${phone ? 'iPhone' : 'Mac'}${body.seed ? ' (catch-up)' : ''}`);
        for (const m of msgs) busy = busy.then(() => handle(m)).catch(e => log('failed: ' + e.message));
        reply(202, { ok: true, got: msgs.length, seeded: Boolean(texts.seeded) });
      });
      return;
    }
    const readBody = done => {
      const chunks = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > 1e6) req.destroy(); else chunks.push(c); });
      req.on('end', () => { let b; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return reply(400, { ok: false }); } done(b); });
    };
    // the Mac collects replies to send, and says how each went
    if (url.pathname === '/outbox' || url.pathname === '/sent') {
      if (!cfg.allow.includes(ip)) return reply(401, { ok: false });
      if (req.method === 'GET' && url.pathname === '/outbox') return reply(200, { ok: true, messages: texts.take() });
      if (req.method === 'POST') return readBody(b => { if (texts.done(b.id, b.ok, b.error)) log(`reply ${b.id} ${b.ok ? 'sent' : 'failed'}`); reply(200, { ok: true }); });
    }
    // the brain's tools on this PC: what came in lately, and replies to send
    if (url.pathname === '/recent' || url.pathname === '/send' || url.pathname === '/status') {
      if (ip !== '127.0.0.1' || !same(req.headers['x-atlas-token'], cfg.token)) return reply(401, { ok: false });
      if (req.method === 'GET' && url.pathname === '/recent') return reply(200, { ok: true, chats: texts.recent(Object.fromEntries(url.searchParams)) });
      if (req.method === 'GET' && url.pathname === '/status') return reply(200, texts.status(url.searchParams.get('id')));
      if (req.method === 'POST' && url.pathname === '/send') return readBody(b => { const r = texts.send(b.to, b.text); if (r.ok) log(`reply ${r.id} queued`); reply(200, r); });
    }
    if (!cfg.pi.includes(ip) && ip !== '127.0.0.1') return reply(401, { ok: false });
    const base = `http://${req.headers.host}`;
    if (req.method === 'GET' && url.pathname === '/pi/install') return reply(200, piInstall(cfg, base), 'text/plain');
    if (req.method === 'GET' && url.pathname === '/pi/announcer.py') return reply(200, readFileSync(join(HERE, '..', 'pi', 'announcer.py'), 'utf8'), 'text/plain');
    if (req.method === 'GET' && url.pathname === '/announce') {
      if (!same(req.headers['x-atlas-token'], cfg.token)) return reply(401, { ok: false });
      const after = Number(url.searchParams.get('after')) || 0, wait = Math.min(Number(url.searchParams.get('wait')) || 0, 50) * 1000;
      // a fresh announcer (no "after") starts from now: it does not replay what is already queued
      if (!url.searchParams.has('after')) return reply(200, { ok: true, next: queue.next - 1, lines: [] });
      queue.wait(after, wait).then(lines => reply(200, { ok: true, next: lines.length ? lines.at(-1).id : Math.max(after, 0), lines: lines.map(l => l.line) }));
      return;
    }
    reply(404, { ok: false });
  });
  return new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(port ?? cfg0.port, host, () => {
      const lan = Object.values(networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
      log(`text feed on ${host}:${server.address().port} (this PC: ${lan.join(', ')}); Pi install: curl -fsS http://<PC address>:${server.address().port}/pi/install | bash`);
      ok({ server, queue, texts });
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), get = k => a.includes(k) ? a[a.indexOf(k) + 1] : null;
  const config = resolve(get('--config') || '.pipeline/text-feed.json');
  const flag = join(dirname(config), 'gaming.flag');
  const ts = () => new Date().toISOString();
  startFeed({ config, isGaming: () => existsSync(flag), log: m => console.log(ts(), m) }).catch(e => { console.error(e.message); process.exitCode = 1; });
}
