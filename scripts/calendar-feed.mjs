#!/usr/bin/env node
// A calendar feed (.ics) of what's coming up, for Google Calendar and Apple Calendar to subscribe to. They refresh it
// on their own every few hours. It listens on this computer only (127.0.0.1); Tailscale Funnel makes the one path
// public. The path holds a secret code, kept in calendar-feed.json beside the list, and nothing else is served.
//
//   node scripts/calendar-feed.mjs --store .pipeline/upcoming.json [--port 8768]
//   feed address: <public address>/cal/<code>.ics   (the code is printed at start and kept in calendar-feed.json)
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStore, daysUntil } from './upcoming-core.mjs';

const esc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const compact = d => d.replace(/-/g, '');
const addDay = d => { const [y, mo, da] = d.split('-').map(Number); const x = new Date(y, mo - 1, da); x.setDate(x.getDate() + 1); return `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, '0')}${String(x.getDate()).padStart(2, '0')}`; };
const fold = line => { const out = []; for (let i = 0; i < line.length; i += 70) out.push((i ? ' ' : '') + line.slice(i, i + 70)); return out.join('\r\n'); };

// Open items from a few days back to two months ahead. Times are America/New_York wall time ("floating" in the file,
// so every calendar shows the same clock time). A 23:59 due time is shown as an all-day event.
export function renderIcs(store, now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Atlas//Second Brain//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Atlas', 'REFRESH-INTERVAL;VALUE=DURATION:PT4H', 'X-PUBLISHED-TTL:PT4H'];
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  for (const i of store.items || []) {
    if (i.done) continue;
    const n = daysUntil(i.date, now); if (n < -3 || n > 60) continue;
    const title = `${i.course ? i.course + ': ' : ''}${i.title}${i.kind === 'due' ? ' (due)' : ''}`;
    const timed = i.time && i.time !== '23:59';
    const ev = ['BEGIN:VEVENT', `UID:atlas-${i.id}@second-brain`, `DTSTAMP:${stamp}`, `SUMMARY:${esc(title)}`, 'TRANSP:TRANSPARENT'];
    if (timed) {
      const [h, m] = i.time.split(':').map(Number); const t = (hh, mm) => `${compact(i.date)}T${String(hh).padStart(2, '0')}${String(mm).padStart(2, '0')}00`;
      ev.push(`DTSTART:${t(h, m)}`, `DTEND:${t(h + 1 > 23 ? 23 : h + 1, h + 1 > 23 ? 59 : m)}`);
    } else ev.push(`DTSTART;VALUE=DATE:${compact(i.date)}`, `DTEND;VALUE=DATE:${addDay(i.date)}`);
    const desc = [i.note, i.time === '23:59' ? 'Due 11:59 PM' : '', i.url].filter(Boolean).join('\n'); if (desc) ev.push(`DESCRIPTION:${esc(desc)}`);
    ev.push('END:VEVENT'); lines.push(...ev);
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function loadCode(path) {
  try { const c = JSON.parse(readFileSync(path, 'utf8')).code; if (c && c.length >= 20) return c; } catch {}
  const code = randomBytes(18).toString('base64url'); writeFileSync(path, JSON.stringify({ code }, null, 1)); return code;
}

export function startFeed({ store, port = 8768, host = '127.0.0.1', codeFile = join(dirname(store), 'calendar-feed.json'), log = console.log }) {
  const code = loadCode(codeFile), want = Buffer.from(`/cal/${code}.ics`);
  const server = createServer((req, res) => {
    const got = Buffer.from((req.url || '').split('?')[0]);
    if (req.method !== 'GET' || got.length !== want.length || !timingSafeEqual(got, want)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' }).end(renderIcs(existsSync(store) ? loadStore(store) : { items: [] }));
  });
  return new Promise((ok, bad) => { server.once('error', bad); server.listen(port, host, () => { log(`calendar feed at /cal/${code}.ics on ${host}:${server.address().port}`); ok({ server, code }); }); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), get = k => a.includes(k) ? a[a.indexOf(k) + 1] : null;
  const store = get('--store');
  if (!store) { console.error('Usage: node scripts/calendar-feed.mjs --store upcoming.json [--port 8768]'); process.exitCode = 1; }
  else startFeed({ store: resolve(store), port: Number(get('--port') || 8768) }).catch(e => { console.error(e.message); process.exitCode = 1; });
}
