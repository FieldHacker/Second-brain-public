// Unit pages: one generated note per unit of a course, organized the way the teacher organizes it (the Canvas
// modules, or the course's own folders when it has no Canvas), at School/<Subject>/<Year>/<Course>/Units/<Unit>.md.
// Each says which tests are coming for the unit and what to study for them, sums up what the unit has taught so far,
// and lists the user's own notes matched to it (lectures, study packs, chats), his study guide for it, and what Canvas
// holds for it. course-pages.mjs writes them with the course pages; upcoming.mjs has the local model sum them up.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, openSync, readSync, closeSync } from 'node:fs';
import { removeFile } from './save-file.mjs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ymd, daysUntil, whenLabel } from './upcoming-core.mjs';
import { plainMath, parseModelJson, FORMULA_STYLE } from './plain-math.mjs';

export const UNIT_SOURCE = 'unit-page';
export const GUIDE_SOURCE = 'unit-guide';
export const UNITS_DIR = 'Units';
// folders in a course that aren't units: Canvas's own, these pages, the study guides, and My notes from Notion
const NOT_UNITS = /^(canvas|announcements|assignments|files|units|study guides|notion notes)$/i;
// pages the tools write about other notes; they aren't the user's notes
const MADE = /(^|-)hub$|^(course-page|unit-page|unit-guide|unit-summary|question-bank|hw-solutions|test-pattern|upcoming|ai-summary|chatgpt-topics|claude-topics)$/i;
const MIN_DIGEST = 400, DIGEST_MAX = 12_000, NUM_CTX = 8192;

const hash = s => createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const yaml = s => JSON.stringify(String(s ?? ''));
const fmOf = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); const fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].replace(/^"(.*)"$/, '$1'); }
  return fm;
};
const bodyOf = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const dirs = p => { try { return readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory() && !/^[._]/.test(e.name)).map(e => e.name).sort(); } catch { return []; } };
const link = (rel, label) => `[[${rel.replace(/\.md$/i, '')}${label ? `|${String(label).replace(/[|\[\]]/g, ' ')}` : ''}]]`;
const squash = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const sameCourse = (a, b) => { a = squash(a); b = squash(b); return !!a && !!b && (a === b || (a.length > 3 && b.includes(a)) || (b.length > 3 && a.includes(b))); };
// "Nervous System 1 & 2 Copy" is how Canvas names a copied module; the copy is the teacher's, not a second unit
export const unitTitle = name => String(name).replace(/\s+copy(\s*\d+)?$/i, '').trim() || String(name);
const dayOf = t => (t ? ymd(new Date(t)) : '');
// a bare day (2026-12-03) is that day here, not midnight in London; a full time is what it says
const timeOf = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim()); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : Date.parse(s || '') || 0; };

// Words that tell units apart, cut to their first four letters (skeletal/skeleton, muscle/muscular, nerve/nervous).
const STOP = new Set(('also about after again ahead answer answers before being between both cannot class copy could does done down each from '
  + 'have here into just like made make more most much need next note notes only other over part parts quiz quizzes really review same should '
  + 'some study such take test tests than that their them then there these they thing this those through unit units very want week what when '
  + 'where which while will with would your guide guides pack packs lecture lectures recording recordings chapter chap module modules lesson '
  + 'lessons topic topics intro introduction worksheet worksheets slides slide notes copy final first second third business').split(' '));
export function words(s) {
  const out = new Set();
  for (const w of String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z]+/)) {
    if (w.length >= 4 && !STOP.has(w)) out.add(w.slice(0, 4));
  }
  return out;
}
const chaptersIn = s => new Set([...String(s || '').matchAll(/\b(?:chapter|chap|ch)\.?\s*(\d{1,2})\b/gi)].map(m => Number(m[1])));
const NUM = /\b(?:unit|chapter|chap|ch|module|topic|week|lesson)\.?\s*(\d{1,3})\b/i;

// every file under rel, skipping hidden and _ folders and any folder skip() names
function walk(vault, rel, skip = () => false) {
  const out = [];
  const go = r => {
    let entries; try { entries = readdirSync(join(vault, r), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (/^[._]/.test(e.name)) continue;
      const er = `${r}/${e.name}`;
      if (e.isDirectory()) { if (!skip(er)) go(er); } else out.push(er);
    }
  };
  go(rel);
  return out.sort();
}
// the start of a file only: long chats run to megabytes, and only their start is read
function readHead(path, bytes) {
  const fd = openSync(path, 'r');
  try { const buf = Buffer.alloc(bytes); return buf.subarray(0, readSync(fd, buf, 0, bytes, 0)).toString('utf8'); } finally { closeSync(fd); }
}
function readNote(vault, rel, max = 4000) {
  let text, st;
  try { st = statSync(join(vault, rel)); text = readHead(join(vault, rel), max * 2).slice(0, max); } catch { return null; }
  const fm = fmOf(text), stem = rel.split('/').pop().replace(/\.md$/i, '');
  const named = /^(\d{4}-\d{2}-\d{2})\b/.exec(stem)?.[1];
  const created = timeOf(fm.created) || timeOf(named) || timeOf(fm.updated) || st.mtimeMs;
  const when = timeOf(fm.updated || fm.modified) || created;   // a sync rewriting the file isn't news
  return { rel, fm, text, created, when, title: fm.title || stem.replace(/^\d{4}-\d{2}-\d{2}\s+/, '') };
}

// The teacher's units of one course, with what Canvas has for each and the user's notes matched to them.
export function planCourse(vault, c, { canvasCourse = null, store = null, now = new Date() } = {}) {
  const canvasRel = `${c.rel}/Canvas`;
  const modules = dirs(join(vault, canvasRel)).filter(d => !NOT_UNITS.test(d));
  const fromCanvas = modules.length > 0;
  const units = (fromCanvas ? modules : dirs(join(vault, c.rel)).filter(d => !NOT_UNITS.test(d))).map(name => ({
    name, title: unitTitle(name), dir: fromCanvas ? `${canvasRel}/${name}` : `${c.rel}/${name}`,
    notes: [], pages: [], assignments: [], files: [], texts: {}, tests: [], due: [], guide: null, solutions: [], num: Number(NUM.exec(name)?.[1] ?? NaN),
  }));
  for (const u of units) if (Number.isNaN(u.num)) u.num = null;
  if (fromCanvas) for (const u of units) for (const rel of walk(vault, u.dir)) {
    if (!/\.md$/i.test(rel)) { u.files.push(rel.split('/').pop()); continue; }
    const n = readNote(vault, rel, 1500);
    if (n?.fm.source === 'canvas-file') { u.texts[n.fm.file || rel.split('/').pop().replace(/\.md$/i, '')] = rel; continue; }   // a file's text (canvas-files.mjs): the file is listed already
    if (n) (n.fm.type === 'assignment' ? u.assignments : u.pages).push(n);
  }
  const own = [];
  for (const rel of walk(vault, c.rel, r => r === canvasRel || r === `${c.rel}/${UNITS_DIR}`)) {
    if (!/\.md$/i.test(rel) || rel === `${c.rel}/${c.course}.md`) continue;
    const n = readNote(vault, rel);
    if (!n) continue;
    const src = n.fm.source || '';
    if (src === 'hw-solutions') { const u = units.find(x => x.name === n.fm.unit || squash(x.title) === squash(n.fm.unit)); if (u) u.solutions.push(n); continue; }
    if (src === GUIDE_SOURCE) { const u = units.find(x => x.name === n.fm.unit || squash(x.title) === squash(n.fm.unit)); if (u) u.guide = n; continue; }
    if (MADE.test(src) || /\bhub\b/.test(n.fm.tags || '')) continue;
    own.push(n);
  }

  // what tells the units apart: their names and the names of what's in them
  for (const u of units) {
    const inside = [...u.files, ...u.pages.map(p => p.title), ...u.assignments.map(a => a.title)].join(' ');
    u.nameWords = words(u.title);
    u.words = new Set([...u.nameWords, ...words(inside)]);
    u.chapters = chaptersIn(`${u.title} ${inside}`);
  }
  const df = new Map();
  for (const u of units) for (const w of u.words) df.set(w, (df.get(w) || 0) + 1);
  const idf = w => Math.log(1 + units.length / (df.get(w) || units.length));
  const best = (title, body, chapters, min) => {
    let top = 0, second = 0, pick = null;
    for (const u of units) {
      let s = 0;
      for (const w of title) if (u.words.has(w)) s += 2 * idf(w) * (u.nameWords.has(w) ? 2 : 1);
      for (const w of body) if (!title.has(w) && u.words.has(w)) s += 0.25 * idf(w) * (u.nameWords.has(w) ? 2 : 1);
      for (const k of chapters) if (u.chapters.has(k)) s += 5;
      if (s > top) { second = top; top = s; pick = u; } else if (s > second) second = s;
    }
    return top >= min && top >= 1.5 * second ? pick : null;
  };
  const unmatched = [];
  for (const n of own) {
    const folders = n.rel.slice(c.rel.length + 1).split('/').slice(0, -1).join(' ');
    let u = n.fm.unit ? units.find(x => x.name === n.fm.unit || squash(x.title) === squash(n.fm.unit)) : null;   // a unit: field wins
    if (!u && !fromCanvas) u = units.find(x => n.rel.startsWith(`${x.dir}/`));
    u ||= best(words(`${n.title} ${folders}`), words(bodyOf(n.text).slice(0, 1500)), chaptersIn(`${n.title} ${folders}`), 3);
    (u ? u.notes : unmatched).push(n);
  }

  // tests and due dates: by the note they came from, else by their words
  const member = new Map();
  for (const u of units) for (const n of [...u.notes, ...u.pages, ...u.assignments]) member.set(n.rel.replace(/\.md$/i, '').toLowerCase(), u);
  const courseItems = [];
  for (const i of store?.items || []) {
    const n = daysUntil(i.date, now);   // tests from a week back; other things only while they're open
    if (i.kind === 'test' ? !(n >= -7 && n <= 60) : (i.done || !(n >= -3 && n <= 30))) continue;
    const from = member.get((/^\[\[([^\]|#]+)/.exec(i.source || '')?.[1] || '').replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase());
    if (!from && !sameCourse(i.course, c.course)) continue;
    const u = from || best(words(i.title), new Set(), chaptersIn(i.title), 2);
    if (!u) { courseItems.push(i); continue; }
    (i.kind === 'test' ? u.tests : u.due).push(i);
  }

  unmatched.sort((a, b) => b.when - a.when || a.title.localeCompare(b.title));
  for (const u of units) {
    u.notes.sort((a, b) => b.when - a.when || a.title.localeCompare(b.title));
    const dated = [...u.notes.map(n => n.created), ...u.assignments.map(a => timeOf(a.fm.due)).filter(Boolean)];
    u.start = dated.length ? Math.min(...dated) : null;
    u.latest = Math.max(0, ...u.notes.map(n => n.when), ...u.assignments.map(a => timeOf(a.fm.due)).filter(t => t <= +now));
    for (const list of [u.tests, u.due]) list.sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')));
  }
  return { ...c, fromCanvas, units: orderUnits(units, positionsOf(canvasCourse)), unmatched, items: courseItems };
}

// The teacher's order when the Canvas index has it (modules[].position or units[name].position)
function positionsOf(cc) {
  const pos = new Map();
  for (const m of Array.isArray(cc?.modules) ? cc.modules : []) if (Number.isFinite(m?.position)) pos.set(String(m.unit || m.name), m.position);
  for (const [k, v] of Object.entries(cc?.units || {})) if (Number.isFinite(v?.position)) pos.set(k, v.position);
  return pos;
}
// Otherwise numbered units (Unit 1..5, Chapter 7) by number, and the rest by when their material started; a unit
// with nothing dated yet goes after the numbered units below it, or first when it has no number ("First week").
export function orderUnits(units, positions = new Map()) {
  if (units.length && units.every(u => positions.has(u.name))) return units.sort((a, b) => positions.get(a.name) - positions.get(b.name));
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  if (units.every(u => u.num !== null)) return units.sort((a, b) => a.num - b.num || byName(a, b));
  const list = units.filter(u => u.start).sort((a, b) => a.start - b.start || byName(a, b));
  for (const u of units.filter(x => !x.start && x.num !== null).sort((a, b) => a.num - b.num)) {
    let at = -1;
    list.forEach((x, k) => { if (x.num !== null && x.num < u.num) at = k; });
    list.splice(at + 1, 0, u);
  }
  return [...units.filter(u => !u.start && u.num === null).sort(byName), ...list];
}

const plain = s => plainMath(s).replace(/\s+/g, ' ').trim();   // formulas first: a tab can be what is left of \theta
const kindOf = n => {
  const s = String(n.fm.source || '').toLowerCase();
  return s === 'study-pack' ? 'study pack' : s.startsWith('apple-notes') ? 'Apple Notes' : s.startsWith('chatgpt') ? 'ChatGPT' : s.startsWith('claude') ? 'Claude' : s.startsWith('text') ? 'texts' : '';
};
const itemLine = (i, now) => {
  const late = daysUntil(i.date, now) < 0;
  const from = /^\[\[([^\]|#]+)/.exec(i.source || '')?.[1];
  const src = from ? ` · from ${link(from, from.split('/').pop())}` : '';
  return `- **${i.title}**: ${late ? `was ${whenLabel(i.date, now)}` : whenLabel(i.date, now)} (${i.date}${i.time ? ` at ${i.time}` : ''})${src}${i.url ? ` · [Canvas](${i.url})` : ''}`;
};

// One unit's page. `summary` is the local model's { learned, focus } for it, when it has one.
export function renderUnitPage(plan, u, k, summary, now = new Date()) {
  const coming = u.tests.filter(i => daysUntil(i.date, now) >= 0);
  const learned = (summary?.learned?.length ? summary.learned : fallbackLearned(u)).map(plain), focus = (summary?.focus || []).map(plain);
  const counts = [u.notes.length && `${u.notes.length} note${u.notes.length === 1 ? '' : 's'}`, u.files.length && `${u.files.length} file${u.files.length === 1 ? '' : 's'}`,
    u.assignments.length && `${u.assignments.length} assignment${u.assignments.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  const fm = ['---', `title: ${yaml(`${plan.course}: ${u.title}`)}`, `source: ${UNIT_SOURCE}`, `course: ${yaml(plan.course)}`, `unit: ${yaml(u.name)}`,
    `subject: ${yaml(plan.subject)}`, `year: ${plan.year}`, `order: ${k + 1}`, `of: ${plan.units.length}`,
    ...(coming.length ? [`next_test: ${yaml(`${coming[0].date} ${coming[0].title}`)}`] : []),
    ...(u.latest ? [`latest: ${dayOf(u.latest)}`] : []),
    ...(learned.length ? [`gist: ${yaml(learned[0].slice(0, 200))}`] : []),
    ...(counts ? [`counts: ${yaml(counts)}`] : []), 'tags: [unit-page]'];
  const L = [`# ${u.title}`, '',
    `${link(`${plan.rel}/${plan.course}`, plan.course)} · unit ${k + 1} of ${plan.units.length}${plan.fromCanvas ? ', as the teacher has it on Canvas' : ''}${u.guide ? ` · Study guide: ${link(u.guide.rel, u.guide.title)}` : ''}`,
    '', '## Tests', ''];
  if (!u.tests.length) L.push('No test on the calendar for this unit.');
  for (const i of u.tests) L.push(itemLine(i, now));
  if (coming.length && focus.length) L.push('', '### What to study', '', ...focus.map(s => `- ${s}`));
  const packs = u.notes.filter(n => n.fm.source === 'study-pack');
  if (coming.length && (packs.length || u.guide)) L.push('', `Study from: ${[u.guide && link(u.guide.rel, 'the study guide'), ...packs.map(n => link(n.rel, n.title))].filter(Boolean).join(' · ')}`);
  if (u.solutions.length) L.push('', '## Homework solutions', '', 'Worked step by step and checked against the answer key, for when a problem goes wrong.', '',
    ...u.solutions.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })).map(n => `- ${link(n.rel, n.title)}`));
  if (u.due.length) L.push('', '## Due', '', ...u.due.map(i => itemLine(i, now)));
  L.push('', "## What you've learned", '');
  if (!learned.length) L.push('Nothing to sum up yet. This fills in once there are notes or lecture recordings for the unit.');
  else L.push(...learned.map(s => `- ${s}`), '', summary?.learned?.length
    ? `*Summed up by ${summary.model || 'the local model'} on ${summary.at} from your notes, lectures and Canvas.*` : '*From your lecture study packs.*');
  L.push('', '## Your notes', '');
  if (!u.notes.length) L.push('None matched to this unit yet. A note with `unit: ' + u.name + '` in its front matter is always filed here.');
  for (const n of u.notes) L.push(`- ${link(n.rel, n.title)} · ${dayOf(n.created)}${kindOf(n) ? ` · ${kindOf(n)}` : ''}`);
  if (u.assignments.length || u.pages.length || u.files.length) {
    L.push('', '## From Canvas', '');
    for (const a of u.assignments) L.push(`- ${link(a.rel, a.title)}${a.fm.due ? ` · due ${dayOf(timeOf(a.fm.due))}` : ''}${a.fm.status ? ` · ${a.fm.status}` : ''}`);
    for (const p of u.pages) L.push(`- ${link(p.rel, p.title)}`);
    if (u.files.length) L.push(`- Files: ${u.files.slice(0, 40).map(f => (u.texts[f] ? link(u.texts[f], f) : f)).join(' · ')}${u.files.length > 40 ? ` · and ${u.files.length - 40} more` : ''}`);
  }
  const body = L.join('\n') + '\n';
  return `${[...fm, `page_hash: ${hash(body)}`, '---'].join('\n')}\n${body}`;
}
// without the model's summary: the first points of each lecture's study pack
function fallbackLearned(u) {
  const out = [];
  for (const n of u.notes.filter(x => x.fm.source === 'study-pack')) {
    const sec = /^## Summary\s*$([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(bodyOf(n.text))?.[1] || '';
    out.push(...sec.split('\n').map(l => /^- (.+)/.exec(l.trim())?.[1]).filter(Boolean).slice(0, 3));
  }
  return out.slice(0, 8);
}

export const unitKey = (plan, u) => `${plan.rel}#${u.name}`;
export const unitPath = (plan, u) => `${plan.rel}/${UNITS_DIR}/${u.name.replace(/[\\/:*?"<>|]+/g, ' ').trim()}.md`;

// Writes every unit page that changed, never over a note of the user's or a page he edited; a page for a unit
// that's gone is removed when it is still as it was written. Returns how many files changed.
export function writeUnitPages(vault, plans, store, now = new Date()) {
  let n = 0;
  const isOurs = text => { const fm = fmOf(text); return fm.source === UNIT_SOURCE && fm.page_hash === hash(bodyOf(text)); };
  for (const plan of plans) {
    const keep = new Set();
    plan.units.forEach((u, k) => {
      const rel = unitPath(plan, u), path = join(vault, rel), text = renderUnitPage(plan, u, k, store?.units?.[unitKey(plan, u)], now);
      keep.add(rel);
      if (existsSync(path)) {
        let cur = ''; try { cur = readFileSync(path, 'utf8'); } catch { return; }
        if (cur === text || !isOurs(cur)) return;
      }
      mkdirSync(join(vault, plan.rel, UNITS_DIR), { recursive: true });
      writeFileSync(path, text); n++;
    });
    for (const rel of walk(vault, `${plan.rel}/${UNITS_DIR}`)) {
      if (keep.has(rel) || !/\.md$/i.test(rel)) continue;
      try { if (isOurs(readFileSync(join(vault, rel), 'utf8'))) { removeFile(join(vault, rel)); n++; } } catch {}
    }
  }
  return n;
}

// ---- the local model's summary of each unit: what it has taught so far, and what to study for a test ----
const LIST = { type: 'array', items: { type: 'string' } };
const SCHEMA = { type: 'object', properties: { learned: LIST, focus: LIST }, required: ['learned', 'focus'] };
const flat = s => String(s || '').replace(/\s+/g, ' ').trim();
const section = (text, name) => /^## (.+)$/m.test(text) ? (new RegExp(`^## ${name}\\s*$([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(text)?.[1] || '') : '';

// What the model reads for a unit: study packs' summaries, the start of each note, Canvas pages, file names, tests.
export function unitDigest(vault, plan, u) {
  const parts = [];
  for (const n of u.notes) {
    let text; try { text = bodyOf(readHead(join(vault, n.rel), 60_000)); } catch { continue; }
    const body = n.fm.source === 'study-pack' ? `${section(text, 'Summary')}\n${section(text, 'What the teacher stressed')}` : text;
    parts.push(`### ${n.title} (${kindOf(n) || 'note'}, ${dayOf(n.created)})\n${flat(body).slice(0, n.fm.source === 'study-pack' ? 2500 : 1500)}`);
  }
  for (const p of u.pages) parts.push(`### Canvas page: ${p.title}\n${flat(bodyOf(p.text)).slice(0, 800)}`);
  if (u.assignments.length) parts.push(`### Canvas assignments\n${u.assignments.map(a => `- ${a.title}${a.fm.due ? ` (due ${dayOf(timeOf(a.fm.due))})` : ''}`).join('\n')}`);
  if (u.files.length) parts.push(`### Teacher's files\n${u.files.join('; ')}`);
  if (u.tests.length) parts.push(`### Tests\n${u.tests.map(i => `- ${i.title} on ${i.date}`).join('\n')}`);
  return parts.join('\n\n').slice(0, DIGEST_MAX);
}
export function unitPrompt(plan, u, digest) {
  return [
    `Below is what the user has for one unit of his ${plan.course} class, "${u.title}": his own notes and chats, study packs made from`,
    'lecture recordings, and what the teacher posted on Canvas. Lecture transcripts are automatic and noisy.',
    'Return "learned": 5 to 8 points that sum up what this unit has taught so far, in the order it was taught where you can tell,',
    'each one clear sentence a student could study from, using only what the material shows;',
    'and "focus": up to 6 short points to study first for a test on this unit (what the teacher stressed or said would be on it,',
    'key terms, diagrams to know), or an empty list if the material says nothing about that.',
    FORMULA_STYLE,
    '', '---', digest,
  ].join('\n');
}
async function askModel({ ollama, model, fetchImpl, content }) {
  const res = await fetchImpl(`${ollama.replace(/\/$/, '')}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(300_000),
    body: JSON.stringify({ model, stream: false, think: false, format: SCHEMA, options: { temperature: 0, num_ctx: NUM_CTX }, messages: [{ role: 'user', content }] }),
  });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  const data = await res.json();
  try { return parseModelJson(data?.message?.content || '{}'); } catch { return {}; }
}

// Sums up the units of this school year's courses whose material changed, the unit being taught now first, at most
// `max` a run. store.units keeps each summary with the hash of what it read. Returns the units summed up.
export async function summarizeUnits(vault, plans, store, { ollama, model, now = new Date(), fetchImpl = fetch, log = () => {}, max = 3, year } = {}) {
  store.units ||= {};
  const todo = [];
  for (const plan of plans) {
    if (year && plan.year !== year) continue;
    for (const u of plan.units) {
      const digest = unitDigest(vault, plan, u), key = unitKey(plan, u);
      if (digest.length < MIN_DIGEST) continue;
      const h = hash(`${model}\n${digest}`);
      if (store.units[key]?.hash !== h) todo.push({ plan, u, key, digest, h });
    }
  }
  todo.sort((a, b) => b.u.latest - a.u.latest);
  const done = [];
  for (const t of todo.slice(0, max)) {
    const r = await askModel({ ollama, model, fetchImpl, content: unitPrompt(t.plan, t.u, t.digest) });
    const learned = (r.learned || []).map(plain).filter(Boolean).slice(0, 10), focus = (r.focus || []).map(plain).filter(Boolean).slice(0, 8);
    store.units[t.key] = { hash: t.h, learned, focus, at: ymd(now), model };
    done.push(t.key);
    log(`unit summary: ${t.plan.course} · ${t.u.title}`);
  }
  return done;
}
