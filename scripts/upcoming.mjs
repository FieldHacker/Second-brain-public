#!/usr/bin/env node
// Finds what's coming up and keeps upcoming.json and the Upcoming note current. Run every half hour by the
// Second Brain app. Everything stays on the PC: Canvas items come from the Canvas sync's index, and new or
// changed notes (Apple Notes, lecture transcripts, your own notes) are read by the local model through Ollama.
//
//   node scripts/upcoming.mjs --vault "ChatGPT notes" --store .pipeline/upcoming.json
//        [--canvas-index .pipeline/canvas/canvas-index.json] [--note Upcoming.md] [--mirror <copy of the store>]
//        [--ollama http://127.0.0.1:11434] [--model qwen3:14b] [--since-days 7] [--max-notes 30] [--no-ai] [--pause-flag <file>]
//        [--no-guides] [--max-guides 2] [--guide-model gpt-5.4-mini] [--guide-budget 5] [--guide-store <file>]
//
// A note is read once per change (the store remembers each note's modified time). Notes that are imported chats,
// Canvas pages, hubs or AI-written summaries (like "<course> Teacher comments") are skipped; the past is not mined, only
// notes changed in the last --since-days days. Canvas announcements from the last two weeks are read too, and the local
// model screens each one: only those that change what the user must do or know are listed (store.announcements).
// The model only quotes the words that give the day ("tomorrow", "next Wednesday"); code works out the date from the
// day the note was said or written, and anything without a stated day is left out rather than guessed.
// A note with lecture recordings is read one recording at a time, and a recording already read isn't read again
// (store.recordings), because one Apple note can gather "Day 1" and "Day 2" over a week: each recording's "tomorrow"
// counts from its own day. A long transcript keeps its start, its end and the passages around words like "test" and
// "due", so a reminder in the middle of class isn't cut out.
// Each Canvas file (PDF, Office, OpenDocument, RTF) gets a note beside it with its text (canvas-files.mjs), so assistants
// can search and read it. Then each new lecture recording gets a study pack beside it (study-packs.mjs), each unit of
// this year's courses gets a study guide from the teacher's files and the lectures (unit-guides.mjs, OpenAI; off with
// --no-guides), and the brain page is rebuilt (--rebuild, by default update.mjs beside the store) so they show up everywhere.
// While game mode is on (gaming.flag beside the store, or --pause-flag), the local model is left alone.
// One run at a time (store.lock). Assistants and the page change the list during a run, so every step here starts from the
// list as it is on disk and saves at once.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCoursePages, coursePlans, schoolYear } from './course-pages.mjs';
import { summarizeUnits } from './unit-pages.mjs';
import { parseModelJson } from './plain-math.mjs';
import { makeStudyPacks, recordings } from './study-packs.mjs';
import { writeCanvasFileNotes } from './canvas-files.mjs';
import { canvasSignIn, syncSignInReminder } from './canvas-status.mjs';
import { assignmentNumber, lastGoodPath, steadyCanvas } from './canvas-keep.mjs';
import { makeUnitGuides } from './unit-guides.mjs';
import { syncNotion, hasNotionToken } from './notion-sync.mjs';
import { snapNotes } from './notion-snap.mjs';
import { createHash } from 'node:crypto';
import { saveWhole } from './save-file.mjs';
import { loadStore, changing, saveStore, mergeItems, dropGone, prune, renderNote, applyTicks, listUpcoming, resolveWhen, isAbsoluteDay, ymd, daysUntil, KINDS } from './upcoming-core.mjs';

const SKIP_SOURCES = /^(chatgpt|claude|canvas|upcoming|hub|ai-summary|course-page|unit-)|teacher-comments|summary|study/i;
const ANNOUNCEMENT_DAYS = 14;
const NOTE_CHARS = 14_000;
// Ollama's default context is smaller than a full note and silently drops the start of the prompt, which is where the
// instructions are. 8192 tokens holds NOTE_CHARS of text plus the instructions (study-packs.mjs uses the same).
const NUM_CTX = 8192;

// `listed`: ids already on the list, which follow their due date however far it moves.
export function canvasItems(index, now = new Date(), listed = new Set()) {
  const out = [];
  for (const c of Object.values(index?.courses || {})) {
    for (const a of c.assignments || []) {
      if (!a.due) continue;
      // a day alone is that day here: new Date() would read it as midnight UTC, the evening before in Eastern
      const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(a.due), d = new Date(dayOnly ? `${a.due}T00:00` : a.due);
      if (Number.isNaN(+d)) continue;
      const date = ymd(d), n = daysUntil(date, now);
      const id = `canvas-${String(assignmentNumber(a) || a.id || a.path || `${a.name}-${date}`).replace(/[^\w.-]+/g, '-').slice(0, 80)}`;
      if ((n < -7 || n > 30) && !listed.has(id)) continue;
      const done = /^(submitted|graded|excused)/.test(a.status || '');
      // a quiz Canvas calls missing is still to hand in, so it can be overdue; any other test is over after its day
      const isTest = /\b(test|exam|quiz|midterm|final)\b/i.test(a.name || '') && !/^missing/i.test(a.status || '');
      out.push({ id, title: a.name, kind: isTest ? 'test' : 'due', date,
        time: dayOnly || /T(00:00|23:59)(:\d\d(\.\d+)?)?$/.test(a.due) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
        course: c.course || '', source: a.path ? `[[${a.path.replace(/\\/g, '/').replace(/\.md$/, '')}]]` : 'canvas', url: a.url, done, turned_in: /^submitted/.test(a.status || ''), via: 'canvas' });
    }
  }
  return out;
}

const frontmatter = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); const fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].replace(/^"(.*)"$/, '$1'); }
  return fm;
};

// Canvas announcements posted in the last `days` days: School/<course>/Canvas/Announcements/<YYYY-MM-DD title>.md.
// Only the Announcements folder of each Canvas folder is looked at.
export function announcementFiles(vault, now = new Date(), days = ANNOUNCEMENT_DAYS) {
  const out = [];
  const walk = dir => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const p = join(dir, e.name);
      if (e.name !== 'Canvas') { walk(p); continue; }
      let files; try { files = readdirSync(join(p, 'Announcements')); } catch { continue; }
      for (const f of files) {
        const d = /^(\d{4}-\d{2}-\d{2}) .*\.md$/i.exec(f), n = d ? daysUntil(d[1], now) : NaN;
        if (n >= -days && n <= 1) out.push({ path: join(p, 'Announcements', f), rel: relative(vault, join(p, 'Announcements', f)).split(sep).join('/'), posted: d[1] });
      }
    }
  };
  walk(vault);
  return out.sort((a, b) => b.posted.localeCompare(a.posted) || a.rel.localeCompare(b.rel));
}

// Recent announcements for the store, so any assistant (and the check-in) can say what teachers posted, each with the
// local model's verdict (important, and why) once it has read it.
export function announcementList(vault, now = new Date(), verdicts = {}, days = ANNOUNCEMENT_DAYS) {
  return announcementFiles(vault, now, days).map(a => {
    let text = ''; try { text = readFileSync(a.path, 'utf8'); } catch {}
    const fm = frontmatter(text), body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    const title = (/^# (.+)$/m.exec(body)?.[1] || a.rel.split('/').pop().replace(/^\d{4}-\d{2}-\d{2} /, '').replace(/\.md$/, '')).trim();
    const gist = body.split(/\r?\n/).filter(l => l.trim() && !/^#|^\*[^*].*\*\s*\[Open in Canvas\]/.test(l)).join(' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim();
    const v = verdicts[a.rel];
    return { title, course: fm.course || '', posted: a.posted, source: `[[${a.rel.replace(/\.md$/, '')}]]`, url: fm.canvas_url || '', gist: gist.length > 240 ? `${gist.slice(0, 237)}...` : gist,
      ...(v ? { important: Boolean(v.important), why: String(v.why || '').slice(0, 200) } : {}) };
  });
}

export function changedNotes(vault, store, { now = new Date(), sinceDays = 7, max = 30 } = {}) {
  const out = [], cutoff = +now - sinceDays * 864e5;
  const walk = dir => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'Canvas') walk(p); continue; }
      if (!/\.md$/i.test(e.name) || /^(Upcoming|Canvas Due Soon)\.md$/i.test(e.name)) continue;
      let st; try { st = statSync(p); } catch { continue; }
      const rel = relative(vault, p).split(sep).join('/');
      if (st.mtimeMs < cutoff || store.scanned[rel] === st.mtimeMs) continue;
      out.push({ path: p, rel, mtimeMs: st.mtimeMs });
    }
  };
  walk(vault);
  for (const a of announcementFiles(vault, now)) {
    let st; try { st = statSync(a.path); } catch { continue; }
    if (store.scanned[a.rel] !== st.mtimeMs || !store.verdicts?.[a.rel]) out.push({ path: a.path, rel: a.rel, mtimeMs: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, max);
}

const ITEM = { type: 'object', properties: {
  title: { type: 'string' }, kind: { type: 'string', enum: KINDS }, when: { type: 'string' }, time: { type: 'string' }, evidence: { type: 'string' },
}, required: ['title', 'kind', 'when'] };
export const schema = announcement => announcement
  ? { type: 'object', properties: { items: { type: 'array', items: ITEM }, important: { type: 'boolean' }, why: { type: 'string' } }, required: ['items', 'important', 'why'] }
  : { type: 'object', properties: { items: { type: 'array', items: ITEM } }, required: ['items'] };

// The day the note was said or written, which relative dates count from: an announcement's posted day, else the day the
// note (a lecture recording) was created, else the day it was last edited.
export function saidOn(fm, mtimeMs = null, now = new Date()) {
  for (const d of [fm.posted, fm.created, fm.updated]) if (/^\d{4}-\d{2}-\d{2}/.test(d || '')) return d.slice(0, 10);
  return ymd(mtimeMs ? new Date(mtimeMs) : now);
}

export function prompt({ rel, fm, body }) {
  const what = fm.type === 'announcement' ? `a Canvas announcement${fm.course ? ` from ${fm.course}` : ''}` : `one of the user's notes ("${rel}"); it may be a lecture transcript`;
  return [
    `Below is ${what}.`,
    'List only concrete things the user must do or attend whose day the text gives: tests, quizzes and exams (kind "test"), homework or projects due',
    '("due"), things he means to do ("task", e.g. "walk the dog tonight"), and appointments or events ("event").',
    'For each give a short title naming the class when known; "when": the exact words of the text that say the day, such as "tomorrow",',
    '"next Wednesday", "on the 15th" or "Dec 12"; a time as HH:MM if one is stated; and the few words that say it as evidence.',
    'Do not work out or guess dates. Leave out anything whose day is not said (like "soon", "later this unit", or "next week" with no day),',
    'and general course content. If there is nothing, return an empty list. A formula in a title is plain text (x², θ), never LaTeX.',
    ...(fm.type === 'announcement' ? [
      'Also screen the announcement. "important" is true only if it changes what the user must do or know in the next two weeks: new or changed',
      'work or due dates, a test or quiz, a class or schedule change, something to bring or do (a form, a sign-up, a check-off), or a grade',
      'that needs action. Greetings, general information, optional events and reminders of work already assigned are not important.',
      '"why": one short line telling the user what he needs to do or know.',
    ] : []),
    '', '---', body,
  ].join('\n');
}

// The model's "when" must be words the text really has, close together, so a day it made up is dropped ("Dec 25" is not in
// a text that says "decided" and "page 25").
const FILLER = new Set(['the', 'on', 'by', 'at', 'of', 'in', 'is', 'due', 'before', 'until', 'or', 'and', 'probably', 'maybe', 'around', 'this']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export function saidInText(when, body) {
  const plain = s => String(s || '').toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1'), text = plain(body);
  const words = plain(when).split(/[^a-z0-9]+/).filter(w => (w.length > 1 || /\d/.test(w)) && !FILLER.has(w));
  const said = w => { const m = MONTHS.find(m => m === w || (w.length < 5 && m.startsWith(w))); return new RegExp(`\\b(?:${m ? `${m}|${m.slice(0, 4)}|${m.slice(0, 3)}` : `0?${w}s?`})\\b`, 'g'); };
  const places = words.map(w => [...text.matchAll(said(w))].map(m => m.index));
  return words.length > 0 && places[0].some(at => places.every(list => list.some(i => Math.abs(i - at) < 80)));
}

// Words near which a teacher gives a date, and words that give one. A long transcript keeps the passages around the
// first, those with a day word too first, so "the quiz is moved to Friday" 40 minutes into class reaches the model.
const CUE = /\b(tests?|quiz(?:zes)?|exams?|midterms?|finals?|due|turn(?:ed)? (?:it |them )?in|submit|homework|hw|project|lab report|essay|presentation|assignment|deadline|bring)\b/gi;
const DAY_WORD = /\b(today|tonight|tomorrow|tmrw|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|in (?:two|three|\d+) (?:days|weeks)|the \d{1,2}(?:st|nd|rd|th)|jan|feb|march|april|may|june|july|aug|sept?|oct|nov|dec|\d{1,2}\/\d{1,2})\b/i;
const WINDOW = 700;   // characters kept on each side of a cue word: a few spoken sentences
export function excerpt(body, cap = NOTE_CHARS) {
  if (body.length <= cap) return body;
  const edge = Math.round(cap * 0.2);   // start and end of class, where reminders are most often given
  const spans = [[0, edge], [body.length - edge, body.length]];
  const cues = [...body.matchAll(CUE)].map(m => [Math.max(0, m.index - WINDOW), Math.min(body.length, m.index + m[0].length + WINDOW)]);
  // windows that also hold a day word first, then in order through the lecture
  cues.sort((a, b) => Number(DAY_WORD.test(body.slice(...b))) - Number(DAY_WORD.test(body.slice(...a))) || a[0] - b[0]);
  const covered = list => { let n = 0, end = -1; for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) { if (b > end) { n += b - Math.max(a, end); end = b; } } return n; };
  for (const w of cues) { if (covered([...spans, w]) <= cap) spans.push(w); }
  // join overlapping spans and mark each gap, so the model knows the text skips
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of spans) { const last = merged[merged.length - 1]; if (last && a <= last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]); }
  return merged.map(([a, b]) => body.slice(a, b)).join('\n[...]\n');
}

const dayOf = v => (/^\d{4}-\d{2}-\d{2}/.test(v || '') ? String(v).slice(0, 10) : '');
const textHash = t => createHash('sha1').update(String(t)).digest('hex').slice(0, 16);

// The parts of a note to read, each with the day its relative dates count from ("said"; '' when not known, and then only
// a day named outright, like "Dec 12", is kept). A note without recordings is one part, said on saidOn(). A note with
// recordings gives its typed text (if any) and each recording not read before or whose transcript changed. A recording
// takes its day the first time it is seen, and keeps it:
// - a new recording in a note whose other recordings were read before was just added, so it was said the day the note
//   last changed (its updated date, else the file's);
// - in a note seen for the first time, a single recording was said the day the note was created (as before); with several,
//   the first was said on the created day and the last on the day the note last changed. Those between can't be placed.
// Returns { parts, seen }: seen holds the store entries for the recordings read now.
export function noteParts({ rel, text, fm = frontmatter(text), mtimeMs = null, now = new Date(), known = {} }) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const recs = fm.type === 'announcement' ? [] : recordings(text);
  if (!recs.length) return { parts: [{ text: body, said: saidOn(fm, mtimeMs, now) }], seen: {} };
  const lastChanged = dayOf(fm.updated) || dayOf(fm.modified) || ymd(mtimeMs ? new Date(mtimeMs) : now);
  const parts = [], seen = {}, count = {};
  // typed text before the first recording, without its title line
  const typed = body.slice(0, body.search(/^> \[!recording\]/m)).replace(/^#.*$/gm, '').trim();
  if (typed.length >= 20) parts.push({ text: typed, said: saidOn(fm, mtimeMs, now) });
  const noteKnown = Object.values(known).some(r => r && r.note === rel);
  recs.forEach((r, i) => {
    if (r.transcript.length < 20 || /^> No transcript yet\.?$/.test(r.transcript)) return;   // Notes hasn't transcribed it yet
    count[r.name] = (count[r.name] || 0) + 1;   // two recordings with one name ("New Recording.m4a") stay apart
    const key = `${rel}#${r.name}${count[r.name] > 1 ? `#${count[r.name]}` : ''}`, hash = textHash(r.transcript), old = known[key];
    if (old && old.hash === hash) return;
    const said = old ? old.said
      : noteKnown ? lastChanged
      : recs.length === 1 ? saidOn(fm, mtimeMs, now)
      : i === 0 ? (dayOf(fm.created) || '') : i === recs.length - 1 ? lastChanged : '';
    parts.push({ text: r.transcript, said, base: lastChanged });
    seen[key] = { hash, said, note: rel };
  });
  return { parts, seen };
}

// What one note says is coming up ({ items }), and for an announcement the model's screening ({ verdict: { important, why } }).
export async function readNote({ ollama, model, rel, text, mtimeMs = null, now = new Date(), fetchImpl = fetch, known = {} }) {
  const fm = frontmatter(text);
  const announcement = fm.type === 'announcement', none = { items: [], verdict: null };
  if (!announcement && (SKIP_SOURCES.test(fm.source || '') || /\bhub\b/.test(fm.tags || '') || /^(hub|handoff)$/.test(fm.type || ''))) return none;
  const { parts, seen } = noteParts({ rel, text, fm, mtimeMs, now, known });
  const course = fm.course || '', items = [];
  let verdict = null;
  for (const part of parts) {
    const body = excerpt(part.text);
    if (body.trim().length < 20) { if (announcement) verdict = { important: false, why: 'empty' }; continue; }
    const res = await fetchImpl(`${ollama.replace(/\/$/, '')}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({ model, stream: false, think: false, format: schema(announcement), options: { temperature: 0, num_ctx: NUM_CTX },
        messages: [{ role: 'user', content: prompt({ rel, fm, body }) }] }),
    });
    if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
    const data = await res.json();
    let parsed; try { parsed = parseModelJson(data?.message?.content || '{}'); } catch { continue; }
    // a recording whose day isn't known keeps only days named outright, counted from when the note last changed
    const when = i => part.said ? resolveWhen(i.when, part.said) : isAbsoluteDay(i.when) ? resolveWhen(i.when, part.base) : '';
    const found = (parsed.items || []).filter(i => i && saidInText(i.when, body))
      .map(i => ({ ...i, date: when(i) }))
      .filter(i => i.date && daysUntil(i.date, now) >= 0 && daysUntil(i.date, now) <= 120)
      .map(i => ({ title: i.title, kind: i.kind, date: i.date, time: i.time, course, source: `[[${rel.replace(/\.md$/, '')}]]`,
        note: i.evidence ? `"${String(i.evidence).slice(0, 200)}"` : '', via: announcement ? 'canvas-announcement' : 'notes' }));
    items.push(...found);
    // a dated test or due date in an announcement makes it important, whatever the model said
    if (announcement && typeof parsed.important === 'boolean')
      verdict = { important: parsed.important || found.length > 0, why: String(parsed.why || '').replace(/\s+/g, ' ').trim().slice(0, 200) };
  }
  if (!parts.length && !announcement) return { ...none, recordings: seen };   // every recording was read before
  return { items, verdict, recordings: seen };
}

// The lock holds the run's process number and is touched every minute. One left by a run that was cut off (a restart, a crash)
// holds nothing up, and a long run keeps its turn. Its age only counts when that number belongs to another program by now.
const LOCK_AGE = 15 * 60e3;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
export async function run(o, opts = {}) {
  const lock = `${o.store}.lock`, log = opts.log || (m => process.stderr.write(`upcoming: ${m}\n`));
  try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); }
  catch {
    let pid = 0, age = Infinity; try { pid = Number(readFileSync(lock, 'utf8')); age = Date.now() - statSync(lock).mtimeMs; } catch {}
    if (age < LOCK_AGE && pid > 0 && alive(pid)) { log('another run is still busy, so this one skips'); return { found: 0, store: loadStore(o.store), packs: [] }; }
    writeFileSync(lock, String(process.pid));
  }
  const touch = setInterval(() => { try { const t = new Date(); utimesSync(lock, t, t); } catch {} }, 60e3);
  touch.unref();
  try { return await runOnce(o, { ...opts, log }); } finally { clearInterval(touch); try { rmSync(lock); } catch {} }
}

async function runOnce(o, { now = new Date(), log, fetchImpl = fetch, guides: guideOpts = {}, notion: notionOpts = {} } = {}) {
  let found = 0, known = [], canvasIndex = null, canvasWhole = false;
  const notePath = o.vault && o.note ? join(o.vault, o.note) : null;
  const change = fn => changing(o.store, () => { const store = loadStore(o.store); fn(store); saveStore(o.store, store); return store; });
  const readTicks = store => { if (notePath && existsSync(notePath)) { const n = applyTicks(store, readFileSync(notePath, 'utf8'), now); if (n) log(`${n} ticked or unticked in the note`); } };
  if (o.canvasIndex && existsSync(o.canvasIndex)) {
    try { canvasIndex = JSON.parse(readFileSync(o.canvasIndex, 'utf8'));
      try { ({ index: canvasIndex, whole: canvasWhole } = steadyCanvas(canvasIndex, { indexPath: o.canvasIndex, keep: lastGoodPath(dirname(o.store)) })); }
      catch (e) { log(`couldn't compare with the last good Canvas run: ${e.message}`); }
      known = Object.values(canvasIndex.courses || {}).map(c => c.course).filter(Boolean); }
    catch (e) { log(`couldn't read the Canvas index: ${e.message}`); }
  }
  const before = change(store => {
    readTicks(store);
    if (canvasIndex) found += mergeItems(store, canvasItems(canvasIndex, now, new Set(store.items.flatMap(i => [i.id, i.canvas_id]))), now);
    if (canvasWhole) {
      const all = Object.values(canvasIndex.courses).filter(c => !c.fromFeed && c.assignments?.length);
      const n = dropGone(store, new Set(all.map(c => c.course)), new Set(all.flatMap(c => c.assignments.filter(a => a.due).map(a => `canvas-${assignmentNumber(a)}`))), now);
      if (n) log(`${n} no longer on Canvas`);
    }
    if (o.canvasIndex) {
      // a lapsed Canvas sign-in goes on the list as a task for today, and comes off once the sync is signed in again
      const signIn = canvasSignIn({ index: o.canvasIndex, pipeline: dirname(o.store), notes: o.vault, now: +now });
      if (syncSignInReminder(store, signIn, now)) log(signIn ? `Canvas sign-in needed (${signIn.schools.join(', ')})` : 'Canvas sign-in is working again');
    }
  });
  const gaming = () => Boolean(o.pauseFlag && existsSync(o.pauseFlag));
  if (gaming()) log('game mode is on, so the local model waits until it is off');
  if (!o.noAi && !gaming() && o.vault) {
    for (const n of changedNotes(o.vault, before, { now, sinceDays: o.sinceDays, max: o.maxNotes })) {
      if (gaming()) { log('a game started, so the other notes wait'); break; }
      try {
        const { items, verdict, recordings: read = {} } = await readNote({ ollama: o.ollama, model: o.model, rel: n.rel, text: readFileSync(n.path, 'utf8'), mtimeMs: n.mtimeMs, now, fetchImpl, known: before.recordings });
        change(store => {   // only after the whole note was read, so a failed run reads it again
          found += mergeItems(store, items, now);
          if (verdict) store.verdicts[n.rel] = verdict;
          Object.assign(store.recordings, read);
          store.scanned[n.rel] = n.mtimeMs;
        });
      } catch (e) { log(`${n.rel}: ${e.message}`); if (/ECONNREFUSED|fetch failed/.test(e.message + (e.cause?.code || ''))) break; }
    }
  }
  const announcements = o.vault ? announcementList(o.vault, now, loadStore(o.store).verdicts) : null;
  const store = change(store => {
    readTicks(store);   // again: he may have ticked one while the model was reading
    if (announcements) {
      store.announcements = announcements;
      const keep = new Set(announcements.map(a => a.source.slice(2, -2) + '.md'));
      store.verdicts = Object.fromEntries(Object.entries(store.verdicts).filter(([rel]) => keep.has(rel)));
    }
    prune(store, now);
    store.ran = new Date().toISOString();
    if (notePath) {   // renderNote sets store.shown, which must match the boxes in the note on disk
      const shown = store.shown, text = renderNote(store, now);
      try { if (!existsSync(notePath) || readFileSync(notePath, 'utf8') !== text) writeFileSync(notePath, text); }
      catch (e) { store.shown = shown; log(`couldn't write ${o.note}: ${e.message}`); }
    }
    const keys = Object.keys(store.scanned);
    if (keys.length > 3000) store.scanned = Object.fromEntries(keys.sort((a, b) => store.scanned[b] - store.scanned[a]).slice(0, 2000).map(k => [k, store.scanned[k]]));
    // recordings are remembered as long as their note is (a note dropped from scanned is read whole again if it changes)
    store.recordings = Object.fromEntries(Object.entries(store.recordings).filter(([, r]) => r && r.note in store.scanned));
  });
  if (o.mirror) { try { saveWhole(o.mirror, JSON.stringify(store, null, 1)); } catch (e) { log(`couldn't copy to ${o.mirror}: ${e.message}`); } }
  let fileNotes = [];
  if (o.vault) {
    try {
      const r = await writeCanvasFileNotes(o.vault, { log });
      fileNotes = r.written;
      if (r.written.length || r.failed || r.left) log(`${r.written.length} Canvas file notes written${r.left ? `, ${r.left} left for the next run` : ''}${r.failed ? `, ${r.failed} failed` : ''}`);
    } catch (e) { log(`Canvas files: ${e.message}`); }
  }
  if (o.vault) { try { const n = writeCoursePages(o.vault, store, { known, now, canvasIndex }); if (n) log(`${n} course and unit pages updated`); } catch (e) { log(`course pages: ${e.message}`); } }
  log(`${found} new, ${store.items.filter(i => !i.done && daysUntil(i.date, now) >= 0).length} coming up`);
  // Study packs take minutes; afterwards only their own record is written back
  let packs = [], units = [];
  if (!o.noAi && !gaming() && o.vault) {
    const state = { packs: { ...store.packs }, units: { ...store.units } };
    const comingUp = rel => listUpcoming(store, { days: 14, now }).filter(i => i.source === `[[${rel.replace(/\.md$/, '')}]]`);
    try { packs = await makeStudyPacks(o.vault, state, { ollama: o.ollama, model: o.model, now, fetchImpl, log, comingUp, max: o.maxPacks ?? 3 }); }
    catch (e) { log(`study packs: ${e.message}`); }
    // then the units of this year's courses whose notes changed get the local model's summary
    try { units = await summarizeUnits(o.vault, coursePlans(o.vault, store, { known, now, canvasIndex }), state, { ollama: o.ollama, model: o.model, now, fetchImpl, log, max: o.maxUnits ?? 3, year: schoolYear(now) }); }
    catch (e) { log(`unit summaries: ${e.message}`); }
    const fresh = change(s => { s.packs = state.packs; s.units = state.units; });
    if (units.length) { try { writeCoursePages(o.vault, fresh, { known, now, canvasIndex }); } catch (e) { log(`unit pages: ${e.message}`); } }
  }
  // Unit study guides come after the packs, so a new lecture is in them. The model runs in the cloud, so game mode
  // doesn't hold them back. Only the command line turns them on (o.guides), never a test that calls run() directly.
  let guides = [];
  if (o.guides && !o.noAi && o.vault) {
    try {
      const guideStore = o.guideStore || join(dirname(o.store), 'unit-guides.json');
      guides = await makeUnitGuides(o.vault, { storePath: guideStore, upcoming: loadStore(o.store), known, now, log,
        max: o.maxGuides ?? 2, ...(o.guideModel ? { model: o.guideModel } : {}), ...(o.guideBudget !== undefined ? { budget: o.guideBudget } : {}), ...guideOpts });
    } catch (e) { log(`study guides: ${e.message}`); }
    // the unit pages link each unit's guide
    if (guides.length) { try { writeCoursePages(o.vault, loadStore(o.store), { known, now, canvasIndex }); } catch (e) { log(`unit pages: ${e.message}`); } }
  }
  if ((packs.length || units.length || fileNotes.length || guides.length) && o.rebuild && existsSync(o.rebuild)) {
    spawn(process.execPath, [o.rebuild, '--no-ai'], { cwd: dirname(o.rebuild), detached: true, stdio: 'ignore', windowsHide: true }).unref();
    const made = [packs.length && `${packs.length} study pack${packs.length === 1 ? '' : 's'}`, units.length && `${units.length} unit summar${units.length === 1 ? 'y' : 'ies'}`,
      fileNotes.length && `${fileNotes.length} Canvas file note${fileNotes.length === 1 ? '' : 's'}`, guides.length && `${guides.length} study guide${guides.length === 1 ? '' : 's'}`];
    log(`${made.filter(Boolean).join(' and ')} made; rebuilding the brain page`);
  }
  // Optional one-home Notion sync: runs only when a token is configured and --no-notion is not passed.
  // A Notion failure must never break the upcoming job.
  let notion = null;
  const notionConfig = o.notionConfig || join(dirname(o.store), 'notion-export', 'config.json');
  if (!o.noNotion && o.vault && hasNotionToken(notionConfig)) {
    try {
      notion = await syncNotion({
        vault: o.vault,
        upcomingPath: o.store,
        configPath: notionConfig,
        ...(o.notionState ? { statePath: o.notionState } : {}),
        now,
        log,
        ...notionOpts,
      });
    } catch (e) {
      log(`Notion sync: ${e.message}`);
    }
    // photos he dropped into Class notes become clean notes, read by the model on this PC
    if (!o.noAi) {
      try {
        await snapNotes({ configPath: notionConfig, ...(o.notionState ? { statePath: o.notionState } : {}), ollama: o.ollama, now, log, ...notionOpts });
      } catch (e) {
        log(`Snap to Notion: ${e.message}`);
      }
    }
  }
  return { found, store, packs, units, fileNotes, guides, notion };
}

function main(argv) {
  const o = { ollama: 'http://127.0.0.1:11434', model: 'qwen3:14b', sinceDays: 7, maxNotes: 30, note: 'Upcoming.md', guides: true };
  const map = { '--vault': 'vault', '--store': 'store', '--canvas-index': 'canvasIndex', '--note': 'note', '--mirror': 'mirror', '--ollama': 'ollama', '--model': 'model', '--since-days': 'sinceDays', '--max-notes': 'maxNotes', '--pause-flag': 'pauseFlag', '--rebuild': 'rebuild', '--max-packs': 'maxPacks', '--max-units': 'maxUnits',
    '--guide-store': 'guideStore', '--guide-model': 'guideModel', '--guide-budget': 'guideBudget', '--max-guides': 'maxGuides',
    '--notion-config': 'notionConfig', '--notion-state': 'notionState' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-ai') o.noAi = true;
    else if (argv[i] === '--no-guides') o.guides = false;
    else if (argv[i] === '--no-notion') o.noNotion = true;
    else if (map[argv[i]]) o[map[argv[i]]] = argv[++i];
    else { process.stderr.write(`upcoming: unknown option ${argv[i]}\n`); return Promise.resolve(1); }
  }
  if (!o.store) { process.stderr.write('Usage: node scripts/upcoming.mjs --vault <notes> --store upcoming.json [--canvas-index <file>] [--mirror <file>] [--no-ai] [--no-notion]\n'); return Promise.resolve(1); }
  for (const k of ['vault', 'store', 'canvasIndex', 'mirror', 'pauseFlag', 'rebuild', 'guideStore', 'notionConfig', 'notionState']) if (o[k]) o[k] = resolve(o[k]);
  for (const k of ['maxGuides', 'guideBudget']) if (o[k] !== undefined) o[k] = Number(o[k]);
  o.rebuild ??= join(dirname(o.store), 'update.mjs');   // the app's own rebuild, beside the store in .pipeline
  if (o.maxPacks !== undefined) o.maxPacks = Number(o.maxPacks);
  if (o.maxUnits !== undefined) o.maxUnits = Number(o.maxUnits);
  o.pauseFlag ??= join(dirname(o.store), 'gaming.flag');   // the app keeps the store in .pipeline, beside game mode's flag
  o.sinceDays = Number(o.sinceDays); o.maxNotes = Number(o.maxNotes);
  return run(o).then(() => 0, e => { process.stderr.write(`upcoming: ${e.stack || e.message}\n`); return 1; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(c => { process.exitCode = c; });
