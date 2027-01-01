// Upcoming: what the user has due, tests coming up and things he means to do, so any assistant can nudge him
// ("the anatomy test is tomorrow, did you study?"). One small JSON store (upcoming.json, outside the notes) that
// two things write: the extractor (upcoming.mjs), from Canvas and from new notes and transcripts read by a local
// model, and assistants through the brain MCP tools add_reminder and mark_done. Dates are local days, YYYY-MM-DD.
import { createHash } from 'node:crypto';
import { inTurn, readSaved, saveWhole } from './save-file.mjs';
import { resolveWhen, WHEN_MONTH as MONTH } from '../src/when.js';

export { resolveWhen };

export const KINDS = ['test', 'due', 'task', 'event'];
const DAY = 864e5;

export const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDay = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export const daysUntil = (date, now = new Date()) => Math.round((parseDay(date) - parseDay(ymd(now))) / DAY);
/** "Package arriving": only for the keyboard's screen, so calendars leave it out. What is in it is never written down. */
export const isPackage = i => /^\s*(?:a )?packages?\b.*\b(?:arriv\w*|com(?:es|ing)|deliver\w*)\b/i.test(i?.title || '');
export function whenLabel(date, now = new Date()) {
  const n = daysUntil(date, now);
  if (n < -1) return `${-n} days ago`;
  if (n === -1) return 'yesterday';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n < 7) return `${parseDay(date).toLocaleDateString('en-US', { weekday: 'long' })} (in ${n} days)`;
  return `in ${n} days`;
}

// True when the words name a calendar day on their own ("Dec 12", "12/15", "2026-12-18", "15th of December"), so the
// day they were said only matters for the year. Used for a recording whose own day isn't known: its "tomorrow" can't be
// placed, but its "Dec 12" can.
export function isAbsoluteDay(phrase) {
  const p = ` ${String(phrase || '').toLowerCase().replace(/[^\w/-]+/g, ' ').replace(/\s+/g, ' ')} `;
  return /\b\d{4}-\d{1,2}-\d{1,2}\b/.test(p) || /\b\d{1,2}\/\d{1,2}(?:\/(?:\d{4}|\d{2}))?\b/.test(p)
    || new RegExp(`\\b${MONTH} (?:the )?\\d{1,2}(?:st|nd|rd|th)?\\b`).test(p) || new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)? of ${MONTH}\\b`).test(p);
}

export const normTitle = s =>String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const itemId = (kind, date, title) => createHash('sha1').update(`${kind}|${date}|${normTitle(title)}`).digest('hex').slice(0, 10);

// Stricter than sameThing, for changing what is there: "Buy snacks for the swim meet" has the words of "Swim meet" and is another plan.
export function sameWords(a, b) {
  const wa = titleWords(a.title), wb = titleWords(b.title);
  return sameThing(a, b) && [...wa].filter(w => wb.has(w)).length >= 0.75 * Math.max(wa.size, wb.size);
}

// Two items are the same thing when they fall on the same day and share most of their words
// ("Anatomy test" and "anatomy unit 4 test"), so a transcript and Canvas don't list one test twice.
export function sameThing(a, b) {
  if (a.date !== b.date) return false;
  const wa = titleWords(a.title), wb = titleWords(b.title);
  if (!wa.size || !wb.size) return normTitle(a.title) === normTitle(b.title);
  let common = 0; for (const w of wa) if (wb.has(w)) common++;
  // "Unit 5 homework" and "Unit 6 homework" are two things: with numbers in both titles, one has to be the same
  const na = numbers(a.title), nb = numbers(b.title);
  return (common / Math.min(wa.size, wb.size) >= 0.6 && (!na.length || !nb.length || na.some(n => nb.includes(n)))) || sameTest(a, b);
}

// What a title is about: "Go pick up Sam" and "Sam pickup" are both sam + pickup. "The" and the verbs every errand
// has say nothing, or "Wash the car" and "Wash the sheets" would be one thing (found by the stand-in, December 29).
const SAY_NOTHING = new Set(['the', 'and', 'for', 'with', 'out', 'off', 'get', 'his', 'her', 'our', 'appointment', 'appt']);
const titleWords = title => new Set(normTitle(title).replace(/\bpick(?:ing)? (?:(\S+) )?up\b/g, 'pickup $1').replace(/^(?:go|going) (?:to )?/, '').split(' ').filter(w => w.length > 2 && !SAY_NOTHING.has(w)));

const numbers = title => normTitle(title).split(' ').map(w => /^\p{L}{0,3}0*(\d+)\p{L}?$/u.exec(w)?.[1]).filter(Boolean);

// Two tests on one day for the same class are one test, however differently they are named: a teacher saying "anatomy
// quiz tomorrow" in a lecture and Canvas's "Unit 4 Exam" in "Intro Anatomy & Physiology" share only the class's name.
// The class is found in the title or the course of either side, with the words every test name has left out. Only for
// tests: a class can have two things due on one day, but rarely two tests.
const TEST_WORDS = new Set(['test', 'tests', 'quiz', 'quizzes', 'exam', 'exams', 'midterm', 'final', 'unit', 'chapter', 'the', 'and', 'intro', 'honors']);
function sameTest(a, b) {
  if (a.kind !== 'test' || b.kind !== 'test') return false;
  const words = i => new Set(normTitle(`${i.title} ${i.course || ''}`).split(' ').filter(w => w.length > 2 && !TEST_WORDS.has(w)));
  const wa = words(a), wb = words(b);
  for (const w of wa) if (wb.has(w)) return true;
  return false;
}

const table = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export function loadStore(path) {
  const s = table(readSaved(path));
  return { version: 1, items: (Array.isArray(s.items) ? s.items : []).filter(i => i && typeof i === 'object'), scanned: table(s.scanned), shown: table(s.shown),
    announcements: Array.isArray(s.announcements) ? s.announcements : [], verdicts: table(s.verdicts), packs: table(s.packs), units: table(s.units),
    // each lecture recording already read for dates: "<note>#<recording>" -> { hash, said, note } (upcoming.mjs readNote)
    recordings: table(s.recordings),
    ...(typeof s.ran === 'string' ? { ran: s.ran } : {}) };   // when upcoming.mjs last went through it (PC health)
}
// Every change to the list goes through changing(path, () => { load, change, save }), so two programs never undo each other's.
export const changing = inTurn;
export const saveStore = (path, store) => saveWhole(path, JSON.stringify(store, null, 1));

// An event's own times, kept apart: when to be there, warm up, the real start and the end. A missing one is not known;
// none is ever worked out from another (the feed once made an arrival the start and gave it an hour).
export const PARTS = ['arrive', 'warmup', 'start', 'end'];
const clock = v => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v).padStart(5, '0') : '');

// Clean one item from any writer; null when it can't be used.
export function cleanItem(raw, now = new Date()) {
  const title = String(raw?.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const date = String(raw?.date || '').slice(0, 10);
  if (!title || !parseDay(date) || ymd(parseDay(date)) !== date) return null;   // "2027-02-30" is no day
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'task';
  // `time` stays what every reader uses: when he has to be there.
  const time = /^\d{1,2}:\d{2}$/.test(String(raw.time || '')) ? String(raw.time).padStart(5, '0') : clock(raw.arrive) || clock(raw.start);
  const out = { id: raw.id || itemId(kind, date, title), title, kind, date, time, course: String(raw.course || '').slice(0, 80),
    source: String(raw.source || '').slice(0, 300), via: String(raw.via || '').slice(0, 40), note: String(raw.note || '').replace(/\s+/g, ' ').slice(0, 300),
    added: raw.added || now.toISOString(), done: Boolean(raw.done) };
  if (raw.done_at) out.done_at = raw.done_at;
  if (raw.turned_in === true) out.turned_in = true;   // Canvas itself says submitted (room-effects.mjs)
  if (typeof raw.critical === 'boolean') out.critical = raw.critical;   // the silent alert he can't miss
  for (const k of ['leave', ...PARTS]) if (clock(raw[k])) out[k] = clock(raw[k]);
  if (raw.url) out.url = String(raw.url).slice(0, 500);
  if (raw.calendar) out.calendar = raw.calendar;
  return out;
}

// Add or update items. An item that matches one already there updates it (Canvas wins on its own items, due date
// included) but never undoes "done". Returns how many were new.
export function mergeItems(store, items, now = new Date()) {
  let added = 0;
  for (const raw of items) {
    const it = cleanItem(raw, now); if (!it) continue;
    // Canvas numbers its assignments, so two of them are never one thing, however alike their names. An item from elsewhere
    // that turned out to be one keeps that number (canvas_id).
    const number = i => i.canvas_id || (/^canvas-\d+$/.test(i.id) ? i.id : ''), mine = number(it);
    const old = store.items.find(o => o.id === it.id || (mine && o.canvas_id === mine))
      || store.items.find(o => sameThing(o, it) && !(mine && number(o)));
    if (old && mine && old.id !== mine) old.canvas_id = mine;
    if (!old) { store.items.push(it); added++; continue; }
    if (it.source.startsWith('canvas') || !old.source) { old.title = it.title; old.source = it.source; if (it.url) old.url = it.url; }
    // A Canvas assignment keeps its id when the teacher moves the due date, so the new date and time win.
    if (it.via === 'canvas' && (old.id === it.id || old.canvas_id === it.id)) { old.title = it.title; old.kind = it.kind; old.date = it.date; old.time = it.time; }
    else if (it.time && (!old.time || PARTS.some(k => it[k]))) old.time = it.time;
    for (const k of PARTS) if (it[k]) old[k] = it[k];
    if (it.critical !== undefined) old.critical = it.critical;
    if (it.leave) old.leave = it.leave;
    if (it.course && !old.course) old.course = it.course;
    if (it.note && !old.note) old.note = it.note;
    if (it.turned_in) old.turned_in = true;
    if (it.done && !old.done) { old.done = true; old.done_at = it.done_at || now.toISOString(); }
  }
  return added;
}

// What the teacher took off Canvas, or took the due date from, is not due any more. Only after a run that saw all of Canvas,
// and only in courses it still lists; `ids` are the ids of everything due there. Returns how many went.
export function dropGone(store, courses, ids, now = new Date()) {
  const before = store.items.length;
  store.items = store.items.filter(i => !(i.via === 'canvas' && /^canvas-\d+$/.test(i.id) && !i.done && daysUntil(i.date, now) >= 0 && courses.has(i.course) && !ids.has(i.id)));
  return before - store.items.length;
}

// Forget items more than `keepDays` in the past.
export function prune(store, now = new Date(), keepDays = 7) {
  store.items = store.items.filter(i => daysUntil(i.date, now) >= -keepDays);
}

// Mark one upcoming item done (or not done with undo). Shared by the brain MCP mark_done tool and the launcher's
// POST /upcoming/done route so both match and update store items identically. `at` is when he ticked it, for one that comes
// in later (the Mac was away): a newer tick made elsewhere since then stands, and the answer says `late`.
export function markItemDone(store, { id = '', title = '', undo = false, at = null } = {}, now = new Date()) {
  const want = normTitle(title);
  const items = store?.items || [];
  let matches = items.filter(i => (id && i.id === id) || (!id && want && normTitle(i.title).includes(want)));
  if (!matches.length && !id) {   // "the anatomy test" for "Anatomy unit 4 test": every word of it is in the title
    const words = want.split(' ').filter(w => w && !['the', 'a', 'an', 'my'].includes(w));
    if (words.length) matches = items.filter(i => { const has = new Set(normTitle(i.title).split(' ')); return words.every(w => has.has(w)); });
  }
  // Of several with that title, the one that can still be ticked (or unticked, with undo)
  const open = matches.filter(i => Boolean(i.done) === Boolean(undo));
  if (!id && open.length === 1) matches = open;
  if (!matches.length) return { ok: false, error: 'Nothing on the list matches that. Call upcoming for the ids.' };
  if (matches.length > 1 && !id) return { ok: false, error: `That matches ${matches.length} items; give the id.`, matches: matches.map(i => ({ id: i.id, title: i.title, date: i.date })) };
  const it = matches[0], when = at instanceof Date && at < now ? at : now;
  if (at && Date.parse(it.ticked_at) > +when) return { ok: true, late: true, id: it.id, title: it.title, done: Boolean(it.done) };
  it.done = !undo;
  it.ticked_at = when.toISOString();
  if (undo) delete it.done_at;
  else it.done_at = when.toISOString();
  return { ok: true, id: it.id, title: it.title, done: it.done };
}

// Something due or to do stays on the list for three days after its day. A test or an event is over then, not overdue.
// A task with a clock time ("pick up Sam at 3") was for then: it stays one day more and goes.
export function listUpcoming(store, { days = 7, include_done = false, now = new Date() } = {}) {
  const back = i => (i.done ? -1 : i.kind === 'test' || i.kind === 'event' ? 0 : i.kind === 'task' && i.time ? -1 : -3);
  return store.items
    .filter(i => (include_done || !i.done) && daysUntil(i.date, now) <= days && daysUntil(i.date, now) >= back(i))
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
    if (ticked && !it.done) { it.done = true; it.done_at = it.ticked_at = now.toISOString(); it.done_by = 'the user'; changed++; }
    else if (!ticked && it.done) { it.done = false; it.ticked_at = now.toISOString(); delete it.done_at; delete it.done_by; changed++; }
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
