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
// Each Canvas file (PDF, Office, OpenDocument, RTF) gets a note beside it with its text (canvas-files.mjs), so assistants
// can search and read it. Then each new lecture recording gets a study pack beside it (study-packs.mjs), each unit of
// this year's courses gets a study guide from the teacher's files and the lectures (unit-guides.mjs, OpenAI; off with
// --no-guides), and the brain page is rebuilt (--rebuild, by default update.mjs beside the store) so they show up everywhere.
// While game mode is on (gaming.flag beside the store, or --pause-flag), the local model is left alone.
// One run at a time: a second run while one is busy (store.lock, under an hour old) skips.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCoursePages, coursePlans, schoolYear } from './course-pages.mjs';
import { summarizeUnits } from './unit-pages.mjs';
import { makeStudyPacks } from './study-packs.mjs';
import { writeCanvasFileNotes } from './canvas-files.mjs';
import { makeUnitGuides } from './unit-guides.mjs';
import { loadStore, saveStore, mergeItems, prune, renderNote, applyTicks, listUpcoming, resolveWhen, ymd, daysUntil, KINDS } from './upcoming-core.mjs';

const SKIP_SOURCES = /^(chatgpt|claude|canvas|upcoming|hub|ai-summary|course-page|unit-)|teacher-comments|summary|study/i;
const ANNOUNCEMENT_DAYS = 14;
const NOTE_CHARS = 14_000;

export function canvasItems(index, now = new Date()) {
  const out = [];
  for (const c of Object.values(index?.courses || {})) {
    for (const a of c.assignments || []) {
      if (!a.due) continue;
      const d = new Date(a.due);
      if (Number.isNaN(+d)) continue;
      const date = ymd(d), n = daysUntil(date, now);
      if (n < -7 || n > 30) continue;
      const done = /^(submitted|graded|excused)/.test(a.status || '');
      const isTest = /\b(test|exam|quiz|midterm|final)\b/i.test(a.name || '');
      out.push({ id: `canvas-${String(a.id || a.path || `${a.name}-${date}`).replace(/[^\w.-]+/g, '-').slice(0, 80)}`, title: a.name, kind: isTest ? 'test' : 'due', date,
        time: /T00:00|T23:59/.test(a.due) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
        course: c.course || '', source: a.path ? `[[${a.path.replace(/\\/g, '/').replace(/\.md$/, '')}]]` : 'canvas', url: a.url, done, via: 'canvas' });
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
    'and general course content. If there is nothing, return an empty list.',
    ...(fm.type === 'announcement' ? [
      'Also screen the announcement. "important" is true only if it changes what the user must do or know in the next two weeks: new or changed',
      'work or due dates, a test or quiz, a class or schedule change, something to bring or do (a form, a sign-up, a check-off), or a grade',
      'that needs action. Greetings, general information, optional events and reminders of work already assigned are not important.',
      '"why": one short line telling the user what he needs to do or know.',
    ] : []),
    '', '---', body,
  ].join('\n');
}

// The model's "when" must be words the text really has, so a day it made up is dropped.
const FILLER = new Set(['the', 'on', 'by', 'at', 'of', 'in', 'is', 'due', 'before', 'until', 'or', 'and', 'probably', 'maybe', 'around', 'this']);
export function saidInText(when, body) {
  const text = String(body).toLowerCase();
  const words = String(when || '').toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').split(/[^a-z0-9]+/).filter(w => w.length > 1 && !FILLER.has(w));
  return words.length > 0 && words.every(w => text.includes(/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/.test(w) ? w.slice(0, 3) : w));
}

// What one note says is coming up ({ items }), and for an announcement the model's screening ({ verdict: { important, why } }).
export async function readNote({ ollama, model, rel, text, mtimeMs = null, now = new Date(), fetchImpl = fetch }) {
  const fm = frontmatter(text);
  const announcement = fm.type === 'announcement', none = { items: [], verdict: null };
  if (!announcement && (SKIP_SOURCES.test(fm.source || '') || /\bhub\b/.test(fm.tags || '') || /^(hub|handoff)$/.test(fm.type || ''))) return none;
  let body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  if (body.length > NOTE_CHARS) body = body.slice(0, NOTE_CHARS / 2) + '\n[...]\n' + body.slice(-NOTE_CHARS / 2);
  if (body.trim().length < 20) return announcement ? { items: [], verdict: { important: false, why: 'empty' } } : none;
  const res = await fetchImpl(`${ollama.replace(/\/$/, '')}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({ model, stream: false, think: false, format: schema(announcement), options: { temperature: 0 },
      messages: [{ role: 'user', content: prompt({ rel, fm, body }) }] }),
  });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  const data = await res.json();
  let parsed; try { parsed = JSON.parse(data?.message?.content || '{}'); } catch { return none; }
  const course = fm.course || '', said = saidOn(fm, mtimeMs, now);
  const items = (parsed.items || []).filter(i => i && saidInText(i.when, body))
    .map(i => ({ ...i, date: resolveWhen(i.when, said) }))
    .filter(i => i.date && daysUntil(i.date, now) >= 0 && daysUntil(i.date, now) <= 120)
    .map(i => ({ title: i.title, kind: i.kind, date: i.date, time: i.time, course, source: `[[${rel.replace(/\.md$/, '')}]]`,
      note: i.evidence ? `"${String(i.evidence).slice(0, 200)}"` : '', via: announcement ? 'canvas-announcement' : 'notes' }));
  // a dated test or due date in an announcement makes it important, whatever the model said
  const verdict = announcement && typeof parsed.important === 'boolean'
    ? { important: parsed.important || items.length > 0, why: String(parsed.why || '').replace(/\s+/g, ' ').trim().slice(0, 200) } : null;
  return { items, verdict };
}

export async function run(o, opts = {}) {
  const lock = `${o.store}.lock`, log = opts.log || (m => process.stderr.write(`upcoming: ${m}\n`));
  try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); }
  catch {
    let age = Infinity; try { age = Date.now() - statSync(lock).mtimeMs; } catch {}
    if (age < 3600e3) { log('another run is still busy, so this one skips'); return { found: 0, store: loadStore(o.store), packs: [] }; }
    writeFileSync(lock, String(process.pid));
  }
  try { return await runOnce(o, { ...opts, log }); } finally { try { rmSync(lock); } catch {} }
}

async function runOnce(o, { now = new Date(), log, fetchImpl = fetch, guides: guideOpts = {} } = {}) {
  const store = loadStore(o.store);
  let found = 0, known = [], canvasIndex = null;
  const notePath = o.vault && o.note ? join(o.vault, o.note) : null;
  if (notePath && existsSync(notePath)) { const n = applyTicks(store, readFileSync(notePath, 'utf8'), now); if (n) log(`${n} ticked or unticked in the note`); }
  if (o.canvasIndex && existsSync(o.canvasIndex)) {
    try { const index = canvasIndex = JSON.parse(readFileSync(o.canvasIndex, 'utf8')); known = Object.values(index.courses || {}).map(c => c.course).filter(Boolean);
      found += mergeItems(store, canvasItems(index, now), now); }
    catch (e) { log(`couldn't read the Canvas index: ${e.message}`); }
  }
  const paused = Boolean(o.pauseFlag && existsSync(o.pauseFlag));
  if (paused) log('game mode is on, so the local model waits until it is off');
  if (!o.noAi && !paused && o.vault) {
    for (const n of changedNotes(o.vault, store, { now, sinceDays: o.sinceDays, max: o.maxNotes })) {
      try {
        const { items, verdict } = await readNote({ ollama: o.ollama, model: o.model, rel: n.rel, text: readFileSync(n.path, 'utf8'), mtimeMs: n.mtimeMs, now, fetchImpl });
        found += mergeItems(store, items, now);
        if (verdict) store.verdicts[n.rel] = verdict;
        store.scanned[n.rel] = n.mtimeMs;
      } catch (e) { log(`${n.rel}: ${e.message}`); if (/ECONNREFUSED|fetch failed/.test(e.message + (e.cause?.code || ''))) break; }
    }
  }
  if (o.vault) {
    store.announcements = announcementList(o.vault, now, store.verdicts);
    const keep = new Set(store.announcements.map(a => a.source.slice(2, -2) + '.md'));
    store.verdicts = Object.fromEntries(Object.entries(store.verdicts).filter(([rel]) => keep.has(rel)));
  }
  prune(store, now);
  if (notePath) writeFileSync(notePath, renderNote(store, now));   // sets store.shown, so it comes before saving
  const keys = Object.keys(store.scanned);
  if (keys.length > 3000) store.scanned = Object.fromEntries(keys.sort((a, b) => store.scanned[b] - store.scanned[a]).slice(0, 2000).map(k => [k, store.scanned[k]]));
  saveStore(o.store, store);
  if (o.mirror) { try { mkdirSync(dirname(o.mirror), { recursive: true }); copyFileSync(o.store, o.mirror); } catch (e) { log(`couldn't copy to ${o.mirror}: ${e.message}`); } }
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
  // Study packs take minutes, so the list is saved first; afterwards only the packs' own record is written back,
  // into a fresh copy, so a reminder or "done" an assistant saved in the meantime isn't lost.
  let packs = [], units = [];
  if (!o.noAi && !paused && o.vault) {
    const state = { packs: { ...store.packs }, units: { ...store.units } };
    const comingUp = rel => listUpcoming(store, { days: 14, now }).filter(i => i.source === `[[${rel.replace(/\.md$/, '')}]]`);
    try { packs = await makeStudyPacks(o.vault, state, { ollama: o.ollama, model: o.model, now, fetchImpl, log, comingUp, max: o.maxPacks ?? 3 }); }
    catch (e) { log(`study packs: ${e.message}`); }
    // then the units of this year's courses whose notes changed get the local model's summary
    try { units = await summarizeUnits(o.vault, coursePlans(o.vault, store, { known, now, canvasIndex }), state, { ollama: o.ollama, model: o.model, now, fetchImpl, log, max: o.maxUnits ?? 3, year: schoolYear(now) }); }
    catch (e) { log(`unit summaries: ${e.message}`); }
    const fresh = loadStore(o.store); fresh.packs = state.packs; fresh.units = state.units; saveStore(o.store, fresh);
    if (units.length) { try { writeCoursePages(o.vault, fresh, { known, now, canvasIndex }); } catch (e) { log(`unit pages: ${e.message}`); } }
  }
  // Unit study guides come after the packs, so a new lecture is in them. The model runs in the cloud, so game mode
  // doesn't hold them back. Only the command line turns them on (o.guides), never a test that calls run() directly.
  let guides = [];
  if (o.guides && !o.noAi && o.vault) {
    try {
      guides = await makeUnitGuides(o.vault, { storePath: o.guideStore || join(dirname(o.store), 'unit-guides.json'), upcoming: loadStore(o.store), known, now, log,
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
  return { found, store, packs, units, fileNotes, guides };
}

function main(argv) {
  const o = { ollama: 'http://127.0.0.1:11434', model: 'qwen3:14b', sinceDays: 7, maxNotes: 30, note: 'Upcoming.md', guides: true };
  const map = { '--vault': 'vault', '--store': 'store', '--canvas-index': 'canvasIndex', '--note': 'note', '--mirror': 'mirror', '--ollama': 'ollama', '--model': 'model', '--since-days': 'sinceDays', '--max-notes': 'maxNotes', '--pause-flag': 'pauseFlag', '--rebuild': 'rebuild', '--max-packs': 'maxPacks', '--max-units': 'maxUnits',
    '--guide-store': 'guideStore', '--guide-model': 'guideModel', '--guide-budget': 'guideBudget', '--max-guides': 'maxGuides' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-ai') o.noAi = true;
    else if (argv[i] === '--no-guides') o.guides = false;
    else if (map[argv[i]]) o[map[argv[i]]] = argv[++i];
    else { process.stderr.write(`upcoming: unknown option ${argv[i]}\n`); return Promise.resolve(1); }
  }
  if (!o.store) { process.stderr.write('Usage: node scripts/upcoming.mjs --vault <notes> --store upcoming.json [--canvas-index <file>] [--mirror <file>] [--no-ai]\n'); return Promise.resolve(1); }
  for (const k of ['vault', 'store', 'canvasIndex', 'mirror', 'pauseFlag', 'rebuild', 'guideStore']) if (o[k]) o[k] = resolve(o[k]);
  for (const k of ['maxGuides', 'guideBudget']) if (o[k] !== undefined) o[k] = Number(o[k]);
  o.rebuild ??= join(dirname(o.store), 'update.mjs');   // the app's own rebuild, beside the store in .pipeline
  if (o.maxPacks !== undefined) o.maxPacks = Number(o.maxPacks);
  if (o.maxUnits !== undefined) o.maxUnits = Number(o.maxUnits);
  o.pauseFlag ??= join(dirname(o.store), 'gaming.flag');   // the app keeps the store in .pipeline, beside game mode's flag
  o.sinceDays = Number(o.sinceDays); o.maxNotes = Number(o.maxNotes);
  return run(o).then(() => 0, e => { process.stderr.write(`upcoming: ${e.stack || e.message}\n`); return 1; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(c => { process.exitCode = c; });
