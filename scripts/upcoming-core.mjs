// Upcoming: what the user has due, tests coming up and things he means to do, so any assistant can nudge him
// ("the anatomy test is tomorrow, did you study?"). One small JSON store (upcoming.json, outside the notes) that
// two things write: the extractor (upcoming.mjs), from Canvas and from new notes and transcripts read by a local
// model, and assistants through the brain MCP tools add_reminder and mark_done. Dates are local days, YYYY-MM-DD.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';

export const KINDS = ['test', 'due', 'task', 'event'];
const DAY = 864e5;

export const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDay = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export const daysUntil = (date, now = new Date()) => Math.round((parseDay(date) - parseDay(ymd(now))) / DAY);
export function whenLabel(date, now = new Date()) {
  const n = daysUntil(date, now);
  if (n < -1) return `${-n} days ago`;
  if (n === -1) return 'yesterday';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n < 7) return `${parseDay(date).toLocaleDateString('en-US', { weekday: 'long' })} (in ${n} days)`;
  return `in ${n} days`;
}

// The day a phrase like "tomorrow", "next Wednesday or Thursday", "on the 15th" or "Dec 12" points to, counted from
// `said` (YYYY-MM-DD, the day it was said or written). Code does this, not the model: a model doing date sums gets
// weekdays wrong. '' when the words give no day ("soon", "next week"), so nothing is ever guessed.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const monthIndex = s => MONTHS.findIndex(n => n.startsWith(s.slice(0, 3)));
export function resolveWhen(phrase, said) {
  const base = parseDay(said); if (!base) return '';
  const p = ` ${String(phrase || '').toLowerCase().replace(/[^\w/-]+/g, ' ').replace(/\s+/g, ' ')} `;
  const add = n => ymd(new Date(base.getFullYear(), base.getMonth(), base.getDate() + n));
  // a month and day with no year: the next one from when it was said (up to a month back stays in that year)
  const md = (m, d) => {
    let t = new Date(base.getFullYear(), m, d);
    if (m < 0 || t.getMonth() !== m) return '';
    if ((t - base) / DAY < -31) t = new Date(base.getFullYear() + 1, m, d);
    return ymd(t);
  };
  let m;
  if ((m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(p))) { const s = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; const t = parseDay(s); return t && ymd(t) === s ? s : ''; }
  if ((m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/.exec(p))) {
    if (!m[3]) return md(+m[1] - 1, +m[2]);
    const t = new Date(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2]);
    return t.getMonth() === +m[1] - 1 ? ymd(t) : '';
  }
  if ((m = new RegExp(`\\b${MONTH} (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(p))) return md(monthIndex(m[1]), +m[2]);
  if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? of ${MONTH}\\b`).exec(p))) return md(monthIndex(m[2]), +m[1]);
  if (/\bday after tomorrow\b/.test(p)) return add(2);
  if (/\b(tomorrow|tmrw|tmr)\b/.test(p)) return add(1);
  if (/\b(today|tonight|this (morning|afternoon|evening)|end of (the )?(day|class))\b/.test(p)) return add(0);
  if ((m = /\bin (\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten) (days?|weeks?)\b/.exec(p))) {
    const n = /^\d+$/.test(m[1]) ? +m[1] : NUMBERS[m[1]];
    return add(m[2].startsWith('week') ? 7 * n : n);
  }
  // "on the 15th" (not "the 2nd period"): this month, or the next if the 15th has passed
  if ((m = /\bthe (\d{1,2})(?:st|nd|rd|th)\b(?! (period|hour|block|grade|place|unit|chapter|class|time|lab))/.exec(p))) {
    for (let k = 0; k < 3; k++) { const t = new Date(base.getFullYear(), base.getMonth() + k, +m[1]); if (t.getDate() === +m[1] && t >= base) return ymd(t); }
    return '';
  }
  if (/\bend of (the |this )?week\b/.test(p)) return add((5 - base.getDay() + 7) % 7);
  // weekdays: "Friday" and "this Friday" are the next one; "next Friday" and "next week, Wednesday or Thursday" fall in
  // next week (weeks start on Monday). With two days named, the earlier one, so a reminder never comes too late.
  const days = [...p.matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)].map(x => WEEKDAYS.indexOf(x[1]));
  if (!days.length) return '';
  const nextWeek = /\bnext (week|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.test(p);
  const toMonday = (8 - base.getDay()) % 7 || 7;
  return days.map(w => nextWeek ? add(toMonday + (w + 6) % 7) : add((w - base.getDay() + 7) % 7 || 7)).sort()[0];
}

export const normTitle = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const itemId = (kind, date, title) => createHash('sha1').update(`${kind}|${date}|${normTitle(title)}`).digest('hex').slice(0, 10);

// Two items are the same thing when they fall on the same day and share most of their words
// ("Anatomy test" and "anatomy unit 4 test"), so a transcript and Canvas don't list one test twice.
export function sameThing(a, b) {
  if (a.date !== b.date) return false;
  const wa = new Set(normTitle(a.title).split(' ').filter(w => w.length > 2)), wb = new Set(normTitle(b.title).split(' ').filter(w => w.length > 2));
  if (!wa.size || !wb.size) return normTitle(a.title) === normTitle(b.title);
  let common = 0; for (const w of wa) if (wb.has(w)) common++;
  return common / Math.min(wa.size, wb.size) >= 0.6;
}

export function loadStore(path) {
  if (!path || !existsSync(path)) return { version: 1, items: [], scanned: {}, verdicts: {} };
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    return { version: 1, items: Array.isArray(s.items) ? s.items : [], scanned: s.scanned && typeof s.scanned === 'object' ? s.scanned : {}, shown: s.shown && typeof s.shown === 'object' ? s.shown : {},
      announcements: Array.isArray(s.announcements) ? s.announcements : [], verdicts: s.verdicts && typeof s.verdicts === 'object' ? s.verdicts : {},
      packs: s.packs && typeof s.packs === 'object' ? s.packs : {}, units: s.units && typeof s.units === 'object' ? s.units : {} };
  } catch { return { version: 1, items: [], scanned: {}, verdicts: {} }; }
}
export function saveStore(path, store) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 1));
  renameSync(tmp, path);
}

// Clean one item from any writer; null when it can't be used.
export function cleanItem(raw, now = new Date()) {
  const title = String(raw?.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const date = String(raw?.date || '').slice(0, 10);
  if (!title || !parseDay(date)) return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'task';
  const time = /^\d{1,2}:\d{2}$/.test(String(raw.time || '')) ? String(raw.time).padStart(5, '0') : '';
  const out = { id: raw.id || itemId(kind, date, title), title, kind, date, time, course: String(raw.course || '').slice(0, 80),
    source: String(raw.source || '').slice(0, 300), via: String(raw.via || '').slice(0, 40), note: String(raw.note || '').replace(/\s+/g, ' ').slice(0, 300),
    added: raw.added || now.toISOString(), done: Boolean(raw.done) };
  if (raw.done_at) out.done_at = raw.done_at;
  if (raw.url) out.url = String(raw.url).slice(0, 500);
  if (raw.calendar) out.calendar = raw.calendar;
  return out;
}

// Add or update items. An item that matches one already there updates it (Canvas wins on its own items) but
// never undoes "done". Returns how many were new.
export function mergeItems(store, items, now = new Date()) {
  let added = 0;
  for (const raw of items) {
    const it = cleanItem(raw, now); if (!it) continue;
    const old = store.items.find(o => o.id === it.id || sameThing(o, it));
    if (!old) { store.items.push(it); added++; continue; }
    if (it.source.startsWith('canvas') || !old.source) { old.title = it.title; old.source = it.source; if (it.url) old.url = it.url; }
    if (it.time && !old.time) old.time = it.time;
    if (it.course && !old.course) old.course = it.course;
    if (it.note && !old.note) old.note = it.note;
    if (it.done && !old.done) { old.done = true; old.done_at = it.done_at || now.toISOString(); }
  }
  return added;
}

// Forget items more than `keepDays` in the past.
export function prune(store, now = new Date(), keepDays = 7) {
  store.items = store.items.filter(i => daysUntil(i.date, now) >= -keepDays);
}

export function listUpcoming(store, { days = 7, include_done = false, now = new Date() } = {}) {
  return store.items
    .filter(i => (include_done || !i.done) && daysUntil(i.date, now) <= days && daysUntil(i.date, now) >= (i.done ? -1 : -3))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99').localeCompare(b.time || '99') || a.title.localeCompare(b.title))
    .map(i => ({ ...i, when: whenLabel(i.date, now) + (i.time ? ` at ${i.time}` : '') }));
}

// Canvas announcements posted in the last `days` days that the local model screened as important (the extractor keeps two
// weeks of them in store.announcements); `all` also gives the ones not important or not screened yet.
export function recentAnnouncements(store, now = new Date(), days = 7, { all = false } = {}) {
  return (Array.isArray(store.announcements) ? store.announcements : [])
    .filter(a => a && parseDay(a.posted) && daysUntil(a.posted, now) >= -days && daysUntil(a.posted, now) <= 1 && (all || a.important === true));
}

// the user ticks boxes in the Upcoming note himself. Each line carries its item's id in a hidden comment, and the store
// remembers how each box looked when the note was written (store.shown). Only a box he changed since counts: ticked
// marks the item done, unticked brings it back. So an assistant's mark_done in between isn't undone by the older note.
export function applyTicks(store, noteText, now = new Date()) {
  let changed = 0;
  const shown = store.shown || {};
  for (const m of String(noteText || '').matchAll(/^\s*[-*] \[([ xX])\].*<!-- id:([\w.-]+) -->/gm)) {
    const it = store.items.find(i => i.id === m[2]), ticked = m[1] !== ' ';
    if (!it || !(m[2] in shown) || shown[m[2]] === ticked) continue;
    if (ticked && !it.done) { it.done = true; it.done_at = now.toISOString(); it.done_by = 'the user'; changed++; }
    else if (!ticked && it.done) { it.done = false; delete it.done_at; delete it.done_by; changed++; }
    shown[m[2]] = ticked;
  }
  return changed;
}

// The note people read, in the notes folder: rebuilt each run after its ticks are read back.
export function renderNote(store, now = new Date(), days = 14) {
  const items = listUpcoming(store, { days, now });
  const line = i => `- [${i.done ? 'x' : ' '}] **${i.when}**: ${i.title}${i.course ? ` (${i.course})` : ''}${i.kind === 'test' ? ' 📝 test' : ''}${i.source ? ` · from ${i.source.startsWith('[[') ? i.source : i.source.replace(/\.md$/, '')}` : ''} <!-- id:${i.id} -->`;
  const groups = [['Overdue', i => daysUntil(i.date, now) < 0], ['Today and tomorrow', i => daysUntil(i.date, now) <= 1], ['This week', i => daysUntil(i.date, now) < 7], ['Later', () => true]];
  const out = ['---', 'source: upcoming', 'type: hub', 'tags: [hub, upcoming]', `updated: ${ymd(now)}`, '---', '# Upcoming', '',
    `What's due, tests and things to do in the next ${days} days, from Canvas, your notes and lecture transcripts, and what your AIs added. `
    + 'Tick a box when something is done (or tell any AI "that\'s done"); untick it to bring it back.', ''];
  const seen = new Set();
  for (const [name, test] of groups) {
    const g = items.filter(i => !seen.has(i.id) && test(i));
    if (!g.length) continue;
    g.forEach(i => seen.add(i.id));
    out.push(`## ${name}`, '', ...g.map(line), '');
  }
  if (!seen.size) out.push('Nothing coming up.', '');
  const news = recentAnnouncements(store, now), all = recentAnnouncements(store, now, 7, { all: true });
  const skipped = all.filter(a => a.important === false).length, pending = all.filter(a => typeof a.important !== 'boolean').length;
  if (all.length) out.push('## New from your teachers', '',
    ...news.map(a => `- **${whenLabel(a.posted, now)}**${a.course ? ` ${a.course}` : ''}: ${a.title}${a.why ? `. ${a.why.replace(/\.$/, '')}.` : ''} · ${a.source}`),
    ...(news.length ? [''] : []),
    `_Screened by your local model: ${news.length} important, ${skipped} not${pending ? `, ${pending} still to read` : ''}._`, '');
  const done = listUpcoming(store, { days, now, include_done: true }).filter(i => i.done);
  if (done.length) out.push('## Done', '', ...done.map(line), '');
  store.shown = Object.fromEntries([...items, ...done].map(i => [i.id, Boolean(i.done)]));
  return out.join('\n');
}
