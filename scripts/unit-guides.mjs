#!/usr/bin/env node
// Unit study guides: one for each unit of each course this school year, the way the teacher organizes it (the Canvas
// modules, or the course's own "Unit N" folders), at School/<Subject>/<Year>/<Course>/Study guides/<Unit> - Study guide.md.
// The model (OpenAI, gpt-5.4-mini by default) reads the unit's material: the teacher's files from Canvas (the text the
// Canvas sync writes beside each file as a canvas-file note), Canvas pages and assignments, and the user's own notes and
// lecture transcripts. It writes what has been taught so far, what the teacher stressed, key terms, diagrams (Mermaid
// flowcharts, drawn by the page), comparison tables, practice questions and flashcards, and goes deep on a test that's
// coming. Notes at the top of a course folder go to the unit whose material they share the most words with, so a lecture
// lands in its unit without being filed. A guide is rewritten when its material changes (at most every 12 hours, at once
// for a newly listed test), never after the user edits it, a few per run, within a monthly budget. upcoming.mjs runs this.
//
//   node scripts/unit-guides.mjs --vault "ChatGPT notes" --store .pipeline/unit-guides.json [--upcoming .pipeline/upcoming.json]
//        [--course "Anatomy"] [--unit "Nervous System"] [--max 2] [--model gpt-5.4-mini] [--budget 5] [--force] [--dry-run]
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { findCourses, schoolYear } from './course-pages.mjs';
import { recordings, packTitle } from './study-packs.mjs';
import { ymd, daysUntil, whenLabel, loadStore } from './upcoming-core.mjs';
import { redact } from './brain-core.mjs';
import { openaiKey, askJson } from './openai.mjs';
import { createRouter } from './llm-router.mjs';

export const GUIDE_DIR = 'Study guides', GUIDE_SOURCE = 'unit-guide', DEFAULT_MODEL = 'gpt-5.4-mini';
const PROMPT_VERSION = 1, REBUILD_HOURS = 12, RETRY_HOURS = 3, MIN_MATERIAL = 2_500, TOTAL = 320_000;
const CAP = { guide: 30_000, file: 24_000, lecture: 36_000, note: 12_000, page: 6_000, assignment: 4_000 };
// Canvas folders that aren't units, the Schoolwork tab's unit pages, and the guides themselves
const NOT_UNIT = /^(announcements|files|other|grades|assignments|units|study guides|resources|syllabus|welcome\b.*|start here\b.*|getting started\b.*|course (info|information|resources|overview)\b.*|first (week|day)\b.*)$/i;
// pages the tools write about other notes: never material
const MADE = /(^|-)hub$|^(course-page|unit-page|unit-guide|study-pack|upcoming|ai-summary|chatgpt-topics|claude-topics|handoff)$/i;
const TEACHER_GUIDE = /study guide|review sheet|\breview\b|test prep|practice (test|quiz|exam)|exam guide/i;

const hash = s => createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const yaml = s => JSON.stringify(String(s ?? ''));
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const squash = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const bodyOf = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const fmOf = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); const fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].trim().replace(/^"(.*)"$/, '$1').replace(/\\"/g, '"'); }
  return fm;
};
const dirs = p => { try { return readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory() && !/^[._]/.test(e.name)).map(e => e.name).sort(); } catch { return []; } };
const day = s => (/^\d{4}-\d{2}-\d{2}/.test(s || '') ? s.slice(0, 10) : '');

// .md notes under rel (or only at its top with top: true): [{ rel, text, mtimeMs }]
function notesUnder(vault, rel, { top = false } = {}) {
  const out = [];
  const walk = r => {
    let entries; try { entries = readdirSync(join(vault, r), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (/^[._]/.test(e.name)) continue;
      const er = `${r}/${e.name}`;
      if (e.isDirectory()) { if (!top) walk(er); continue; }
      if (!/\.md$/i.test(e.name)) continue;
      try { const p = join(vault, er); out.push({ rel: er, text: readFileSync(p, 'utf8'), mtimeMs: statSync(p).mtimeMs }); } catch { /* gone or locked */ }
    }
  };
  walk(rel);
  return out.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true }));
}

// "Unit 3: Forces" and a "Unit 3" folder are one unit; "Chap 7 - Skeletal System" is "chapter 7"
export function unitKey(name) {
  const m = /\b(unit|chapter|chap|ch\.?|module|topic)\s*(\d+[a-z]?)\b/i.exec(name || '');
  if (m) return `${/^ch/i.test(m[1]) ? 'chapter' : m[1].toLowerCase()} ${m[2].toLowerCase()}`;
  return String(name || '').toLowerCase().replace(/\bcopy\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}
export const displayName = name => clean(String(name || '').replace(/\s*\bcopy\s*$/i, '')) || clean(name);
const fileName = s => clean(String(s).replace(/[\\/:*?"<>|]+/g, ' ')).slice(0, 90);

const tidy = (text, cap) => {
  let t = redact(text).replace(/^> \[!recording\].*$/gm, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > cap) t = `${t.slice(0, Math.round(cap * 0.8))}\n[...]\n${t.slice(-Math.round(cap * 0.2))}`;
  return t;
};

// What one Canvas note gives a guide: the teacher's file text, a page, or an assignment. Null for hubs and the rest.
export function canvasItem(n) {
  const fm = fmOf(n.text), body = bodyOf(n.text).replace(/^~~~\w*[ \t]*$/gm, '');   // file notes keep each page's text in a ~~~ fence
  if (fm.source === 'canvas-file') {
    const title = fm.file || n.rel.split('/').pop().replace(/\.md$/i, '');
    const guide = TEACHER_GUIDE.test(title);
    return { kind: guide ? 'guide' : 'file', title, rel: n.rel, date: day(fm.file_modified) || day(fm.updated), text: tidy(body, guide ? CAP.guide : CAP.file) };
  }
  if (fm.source !== 'canvas' || !/^(page|assignment)$/.test(fm.type || '')) return null;
  const title = (/^# (.+)$/m.exec(body)?.[1] || n.rel.split('/').pop().replace(/\.md$/i, '')).trim();
  return { kind: fm.type, title, rel: n.rel, date: day(fm.due) || day(fm.updated), due: day(fm.due), text: tidy(body, CAP[fm.type]) };
}

// What one of the user's notes gives: each lecture recording on its own, or the note itself. Nothing for made pages.
export function noteItems(n) {
  const fm = fmOf(n.text);
  if (MADE.test(fm.source || '') || MADE.test(fm.type || '') || /\bhub\b/.test(fm.tags || '') || fm.source === 'canvas-file') return [];
  const name = n.rel.split('/').pop().replace(/\.md$/i, ''), date = day(fm.created) || day(fm.updated) || ymd(new Date(n.mtimeMs || Date.now()));
  const recs = recordings(n.text).filter(r => r.transcript.length > 300);
  const unit = fm.unit || '';
  if (recs.length) return recs.map(r => ({ kind: 'lecture', title: packTitle(r.name), minutes: r.minutes, rel: n.rel, date, unit, text: tidy(r.transcript, CAP.lecture) }));
  const text = tidy(bodyOf(n.text).replace(/^\s*Part of \[\[[^\]]*\]\]\.?\s*$/gm, ''), CAP.note);
  return text.length < 80 ? [] : [{ kind: 'note', title: fm.title || name, rel: n.rel, date, unit, text }];
}

// ---- which unit a loose note belongs to: TF-IDF over the words the course's units use ----
const STOP = new Set(('the and for are but not you your with this that from have has had was were will can our out all any its into than then them they their there these those what when '
  + 'where which who why how about also just like more most some such very each other only over under after before because while been being does did doing done here onto upon off per '
  + 'via yes okay right um uh so we he she it is in on of to a an as at by be or if no do go get got let make made know need yeah gonna wanna thing things really going little bit lot '
  + 'one two three four five first second next last page slide part notes note unit chapter chap module copy').split(' '));
export const words = text => (String(text).toLowerCase().match(/[a-z][a-z'-]{2,}/g) || []).map(w => w.replace(/'s$/, '').replace(/'/g, '')).filter(w => w.length > 2 && !STOP.has(w));
const tf = (text, boost = '', k = 4) => {
  const v = new Map();
  for (const w of words(text)) v.set(w, (v.get(w) || 0) + 1);
  for (const w of words(boost)) v.set(w, (v.get(w) || 0) + k);
  return v;
};
export function unitMatcher(units) {
  const profiles = units.map(u => tf(u.items.filter(i => i.kind !== 'assignment').map(i => i.text.slice(0, 20_000)).join('\n'), `${u.name} ${u.name}`));
  const df = new Map();
  for (const p of profiles) for (const t of p.keys()) df.set(t, (df.get(t) || 0) + 1);
  const idf = t => Math.log(1 + units.length / df.get(t));
  const weigh = v => { const w = new Map(); for (const [t, n] of v) if (df.has(t)) w.set(t, (1 + Math.log(n)) * idf(t)); return w; };
  const norm = w => Math.sqrt([...w.values()].reduce((s, x) => s + x * x, 0)) || 1;
  const vecs = profiles.map(weigh), norms = vecs.map(norm);
  // the best unit for a text, or null when nothing fits or two units fit about as well
  return (text, title = '') => {
    const w = weigh(tf(text, title, 5)), n = norm(w);
    const scores = vecs.map((u, k) => {
      let dot = 0, shared = 0;
      for (const [t, x] of w) { const y = u.get(t); if (y) { dot += x * y; shared++; } }
      return { k, score: shared >= 2 ? dot / (n * norms[k]) : 0 };
    }).sort((a, b) => b.score - a.score);
    const [best, next] = scores;
    if (!best || best.score < 0.08 || (next && best.score < next.score * 1.25)) return null;
    return units[best.k];
  };
}

// A course's units with their material: the Canvas modules when it has them (as the Schoolwork tab's unit pages do),
// else its own folders. the user's notes go to the unit their unit: field or folder names, else to the one they match
// best; the rest are listed as `loose`.
export function courseUnits(vault, course) {
  const units = new Map();
  const unitFor = name => { const key = unitKey(name); if (!units.has(key)) units.set(key, { key, name, display: displayName(name), items: [] }); return units.get(key); };
  for (const d of dirs(join(vault, course.rel, 'Canvas'))) {
    if (NOT_UNIT.test(d)) continue;
    const u = unitFor(d);
    for (const n of notesUnder(vault, `${course.rel}/Canvas/${d}`)) { const it = canvasItem(n); if (it) u.items.push(it); }
  }
  const fromCanvas = units.size > 0, mine = [];
  for (const d of dirs(join(vault, course.rel))) {
    if (d === 'Canvas' || NOT_UNIT.test(d)) continue;
    const items = notesUnder(vault, `${course.rel}/${d}`).flatMap(noteItems).map(it => ({ ...it, folder: d }));
    // My notes from Notion (notion-sync.mjs) are about the units, not one of them
    if (fromCanvas || d === 'Notion notes') mine.push(...items); else unitFor(d).items.push(...items);
  }
  const list = [...units.values()], loose = [];
  const own = course.course.toLowerCase();
  mine.push(...notesUnder(vault, course.rel, { top: true }).filter(n => n.rel.split('/').pop().replace(/\.md$/i, '').toLowerCase() !== own).flatMap(noteItems));
  const match = list.length ? unitMatcher(list) : () => null;
  for (const it of mine) {
    const named = (it.unit && units.get(unitKey(it.unit))) || (it.folder && units.get(unitKey(it.folder)));
    const u = named || match(it.text, `${it.title} ${it.folder || ''}`);
    if (u) u.items.push({ ...it, matched: !named }); else loose.push(it);
  }
  return { units: list, loose, match };
}

// The material that goes to the model, within TOTAL characters: the teacher's study guides, then lectures (newest
// first), the teacher's files, the user's notes, Canvas pages and assignments.
const RANK = { guide: 0, lecture: 1, file: 2, note: 3, page: 4, assignment: 5 };
export function pickMaterial(items) {
  const order = [...items].sort((a, b) => RANK[a.kind] - RANK[b.kind] || (a.kind === 'lecture' || a.kind === 'note' ? b.date.localeCompare(a.date) : 0)
    || a.title.localeCompare(b.title, undefined, { numeric: true }));
  const out = []; let left = TOTAL;
  for (const it of order) {
    if (left < 1_500) break;
    const text = it.text.length > left ? `${it.text.slice(0, left - 20)}\n[...]` : it.text;
    out.push({ ...it, text }); left -= text.length;
  }
  return out;
}

// tests and quizzes for this course from the Upcoming list, from yesterday to three weeks out
export function courseTests(store, course, now = new Date()) {
  return (store?.items || []).filter(i => i.kind === 'test' && !i.done && (i.course === course || squash(i.course) === squash(course))
    && daysUntil(i.date, now) >= -1 && daysUntil(i.date, now) <= 21);
}

export const SYSTEM = [
  "You write unit study guides for the user, a student. You get everything from one unit of one course:",
  "the teacher's files from Canvas (slides, handouts, the teacher's own study guides), Canvas pages and assignments, and the user's own notes and lecture",
  "recordings (automatic transcripts: noisy, with classroom chatter, so ignore anything off topic).",
  "Write the guide he studies from: what has been taught so far in this unit and what he needs to know, accurate and specific (names, numbers, steps,",
  "structures and functions, formulas), in the order it was taught. Use only the material given. Where a transcript and the teacher's files disagree,",
  "follow the files. No general study advice and no filler.",
  "- topic: what the unit covers, in under 12 words.",
  "- overview: 2 to 4 sentences, the big picture.",
  "- sections: the content by subtopic in teaching order, each a heading and 3 to 10 points of one or two sentences.",
  "- stressed: what the teacher stressed or said would be tested, a few words each; empty if nothing.",
  "- terms: the important terms with short, exact definitions (up to 40).",
  "- diagrams: 1 to 4 flowcharts that make the unit easier to see: a process in order (like the steps of an action potential), cause and effect, or a",
  "  classification (like the divisions of the nervous system). Each has 3 to 14 nodes whose labels have at most 6 words, edges between node ids with an",
  "  optional label of 1 to 3 words, direction TD (top-down, best for classifications and steps) or LR, and a one-line caption. Each node also has a",
  "  detail: one sentence on what that part or step is or does (shown when the user clicks it, and used to quiz him on the labels).",
  "- tables: comparison tables for things that are easy to mix up (like sympathetic vs parasympathetic); empty if none.",
  "- test: when a test or quiz is listed under \"Coming up\", what exactly it covers (the teacher's study guide comes first) and 8 to 15 practice",
  "  questions with answers aimed at it; otherwise null.",
  "- questions: 8 to 15 practice questions with short correct answers, mixing recall and understanding.",
  "- gaps: topics in the teacher's files that the lectures and notes haven't reached yet, and anything in the material that looks wrong or unclear; empty if none.",
].join('\n');

const STR = { type: 'string' }, STRS = { type: 'array', items: STR };
const obj = props => ({ type: 'object', additionalProperties: false, properties: props, required: Object.keys(props) });
const QA = { type: 'array', items: obj({ question: STR, answer: STR }) };
export const GUIDE_SCHEMA = obj({
  topic: STR, overview: STR,
  sections: { type: 'array', items: obj({ heading: STR, points: STRS }) },
  stressed: STRS,
  terms: { type: 'array', items: obj({ term: STR, definition: STR }) },
  diagrams: { type: 'array', items: obj({ title: STR, direction: { type: 'string', enum: ['TD', 'LR'] }, nodes: { type: 'array', items: obj({ id: STR, label: STR, detail: STR }) },
    edges: { type: 'array', items: obj({ from: STR, to: STR, label: STR }) }, caption: STR }) },
  tables: { type: 'array', items: obj({ title: STR, columns: STRS, rows: { type: 'array', items: STRS } }) },
  test: { anyOf: [obj({ name: STR, covers: STRS, practice: QA }), { type: 'null' }] },
  questions: QA, gaps: STRS,
});

const HEAD = { guide: "Teacher's study guide", file: "Teacher's file", lecture: 'Lecture recording', note: "the user's note", page: 'Canvas page', assignment: 'Assignment' };
export function userPrompt({ course, unit, items, tests, now = new Date() }) {
  const today = now.toLocaleDateString('en-US', { weekday: 'long' });
  const L = [`Course: ${course} · Unit: ${unit.display}${unit.display !== unit.name ? ` (Canvas module "${unit.name}")` : ''} · Today: ${today} ${ymd(now)}`, ''];
  L.push('Coming up:', ...(tests.length ? tests.map(t => `- Test: ${t.title}, ${whenLabel(t.date, now)} (${t.date})${t.note ? `. ${t.note}` : ''}`) : ['- No test or quiz listed for this unit.']), '');
  const order = ['guide', 'file', 'lecture', 'note', 'page', 'assignment'];
  for (const kind of order) for (const it of items.filter(i => i.kind === kind).sort((a, b) => kind === 'lecture' || kind === 'note' ? a.date.localeCompare(b.date) : 0)) {
    const extra = [it.minutes ? `${it.minutes} min` : '', it.kind === 'assignment' && it.due ? `due ${it.due}` : '', it.kind !== 'file' && it.kind !== 'guide' && it.date ? it.date : ''].filter(Boolean).join(', ');
    L.push(`=== ${HEAD[kind]}: ${it.title}${extra ? ` (${extra})` : ''} ===`, it.text, '');
  }
  return L.join('\n');
}

// ---- the note ----
// node labels sit in quotes, so brackets are fine there; edge labels sit between pipes, so they keep only plain text
const label = (s, max = 80, node = false) => clean(s).replace(/["“”]/g, "'").replace(node ? /[^\p{L}\p{N} ,.'+\-/:%&=*^±→°()]/gu : /[^\p{L}\p{N} ,.'+\-/:%&=*^±→°]/gu, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, max);
export function toMermaid(d) {
  const ids = new Map(), byLabel = new Map(), nodes = [];
  for (const n of d?.nodes || []) {
    const l = label(n.label, 80, true);
    if (!l || ids.has(String(n.id)) || nodes.length >= 16) continue;
    const id = `n${nodes.length + 1}`; ids.set(String(n.id), id); byLabel.set(l.toLowerCase(), id); nodes.push(`  ${id}["${l}"]`);
  }
  const find = x => ids.get(String(x)) || byLabel.get(label(x, 80, true).toLowerCase());   // a model sometimes names the label, not the id
  const seen = new Set(), edges = [];
  for (const e of d?.edges || []) {
    const a = find(e.from), b = find(e.to), l = label(e.label, 40);
    if (!a || !b || a === b || seen.has(`${a}>${b}`) || edges.length >= 30) continue;
    seen.add(`${a}>${b}`); edges.push(`  ${a} -->${l ? `|${l}|` : ''} ${b}`);
  }
  if (nodes.length < 2 || !edges.length) return null;
  return [`flowchart ${d.direction === 'LR' ? 'LR' : 'TD'}`, ...nodes, ...edges].join('\n');
}
// "- **Box label**: what it is" under a diagram; the page turns these into the boxes' click-to-explain text
export function diagramParts(d) {
  const seen = new Set();
  return (d?.nodes || []).map(n => [label(n.label, 80, true), clean(n.detail)]).filter(([l, t]) => l && t && !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase()))
    .slice(0, 16).map(([l, t]) => `- **${l.replace(/[*_]/g, m => `\\${m}`)}**: ${t}`);
}
const cell = s => clean(s).replace(/\|/g, '/');
const bullets = list => (list || []).map(clean).filter(Boolean).map(s => `- ${s}`);

export function renderGuide({ guide: g, course, unit, items, tests = [], model, now = new Date() }) {
  const title = `${unit.display} study guide`;
  const lectures = items.filter(i => i.kind === 'lecture'), files = items.filter(i => i.kind === 'file' || i.kind === 'guide');
  const newest = items.map(i => i.date).filter(Boolean).sort().pop();
  const made = [files.length && `${files.length} of the teacher's file${files.length === 1 ? '' : 's'}`, lectures.length && `${lectures.length} lecture recording${lectures.length === 1 ? '' : 's'}`,
    items.filter(i => i.kind === 'note').length && `${items.filter(i => i.kind === 'note').length} of your notes`].filter(Boolean).join(', ') || 'the Canvas pages';
  const L = [`# ${title}`, ''];
  if (clean(g.topic)) L.push(`**${clean(g.topic)}**`, '');
  L.push(`Made by ${model} from ${made}${newest ? ` (newest ${newest})` : ''}. It updates itself when new material comes in; if something looks off, check the source.`, '');
  const t = g.test;
  if (t && (t.covers?.length || t.practice?.length)) {
    const when = tests[0] ? ` (${whenLabel(tests[0].date, now)}, ${tests[0].date})` : '';
    L.push(`## Test prep: ${clean(t.name) || tests[0]?.title || 'coming up'}${when}`, '', ...bullets(t.covers), '');
    if (t.practice?.length) L.push('**Practice:**', '', ...t.practice.flatMap((q, i) => [`${i + 1}. ${clean(q.question)}`, `   *Answer:* ${clean(q.answer)}`]), '');
  }
  if (clean(g.overview)) L.push('## Big picture', '', clean(g.overview), '');
  const sections = (g.sections || []).filter(s => clean(s.heading) && s.points?.length);
  if (sections.length) L.push('## What you have learned so far', '', ...sections.flatMap(s => [`### ${clean(s.heading)}`, '', ...bullets(s.points), '']));
  if (g.stressed?.length) L.push('## What the teacher stressed', '', ...bullets(g.stressed), '');
  const diagrams = (g.diagrams || []).map(d => ({ d, code: toMermaid(d) })).filter(x => x.code);
  if (diagrams.length) L.push('## Diagrams', '', ...diagrams.flatMap(({ d, code }) => [`### ${clean(d.title) || 'Diagram'}`, '', '```mermaid', code, '```', '', ...(clean(d.caption) ? [`*${clean(d.caption)}*`, ''] : []),
    ...(diagramParts(d).length ? [...diagramParts(d), ''] : [])]));
  for (const tb of (g.tables || []).filter(tb => tb.columns?.length >= 2 && tb.rows?.length)) {
    const n = tb.columns.length;
    L.push(`## ${clean(tb.title) || 'Compare'}`, '', `| ${tb.columns.map(cell).join(' | ')} |`, `|${' --- |'.repeat(n)}`,
      ...tb.rows.map(r => `| ${Array.from({ length: n }, (_, k) => cell(r[k] ?? '')).join(' | ')} |`), '');
  }
  const terms = (g.terms || []).filter(x => clean(x.term) && clean(x.definition));
  if (terms.length) L.push('## Key terms', '', ...terms.map(x => `- **${clean(x.term)}**: ${clean(x.definition)}`), '');
  if (g.questions?.length) L.push('## Practice questions', '', ...g.questions.flatMap((q, i) => [`${i + 1}. ${clean(q.question)}`, `   *Answer:* ${clean(q.answer)}`]), '');
  if (terms.length) L.push('## Flashcards', '', ...terms.map(x => `${clean(x.term).replace(/::/g, ':')}::${clean(x.definition).replace(/::/g, ':')}`), '');
  if (g.gaps?.length) L.push('## Not covered yet, or worth checking', '', ...bullets(g.gaps), '');
  const KINDS = ['file', 'guide', 'lecture', 'note', 'page', 'assignment'];
  const sources = [...new Map(items.map(i => [i.rel, i])).values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.title.localeCompare(b.title, undefined, { numeric: true }));
  L.push('## Made from', '', ...sources.map(i => `- [[${i.rel.replace(/\.md$/i, '')}|${String(i.kind === 'lecture' ? i.rel.split('/').pop().replace(/\.md$/i, '') : i.title).replace(/[|[\]]/g, ' ')}]]`), '');
  const body = L.join('\n');
  const fm = ['---', `title: ${yaml(title)}`, `source: ${GUIDE_SOURCE}`, 'type: study-guide', `course: ${yaml(course)}`, `unit: ${yaml(unit.name)}`, `updated: ${ymd(now)}`,
    `model: ${model}`, 'ai_generated: true', 'tags: [study-guide]', `guide_hash: ${hash(body)}`, '---'].join('\n');
  return `${fm}\n${body}`;
}

const loadJson = (p, d) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return d; } };
const saveJson = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(`${p}.tmp`, JSON.stringify(v, null, 1)); renameSync(`${p}.tmp`, p); };

// What needs a guide now: [{ course, unit, items, tests, hash, id, path }], soonest test first, then newest material.
export function guideJobs(vault, store, { upcoming = null, known = [], now = new Date(), model = DEFAULT_MODEL, only = {}, force = false } = {}) {
  const jobs = [], year = schoolYear(now);
  for (const c of findCourses(vault, known)) {
    if (c.year !== year || (only.course && squash(c.course) !== squash(only.course))) continue;
    const { units, match } = courseUnits(vault, c);
    const tests = courseTests(upcoming, c.course, now);
    const testUnit = new Map();
    const latest = u => u.items.map(i => i.date).filter(Boolean).sort().pop() || '';
    const current = [...units].sort((a, b) => latest(b).localeCompare(latest(a)))[0];
    for (const t of tests) testUnit.set(t.id, (units.length === 1 ? units[0] : match(`${t.title} ${t.note || ''}`, t.title)) || current);
    for (const u of units) {
      if (only.unit && !squash(u.name).includes(squash(only.unit)) && !squash(u.display).includes(squash(only.unit))) continue;
      const items = pickMaterial(u.items);
      if (items.reduce((s, i) => s + i.text.length, 0) < MIN_MATERIAL) continue;
      const mine = tests.filter(t => testUnit.get(t.id) === u).sort((a, b) => a.date.localeCompare(b.date));
      const id = `${c.rel}#${u.key}`, prev = store.guides[id];
      if (!force && prev?.failed && (+now - Date.parse(prev.failed)) / 36e5 < RETRY_HOURS) continue;   // a failed try waits, so it can't cost money every run
      const h = hash(JSON.stringify([PROMPT_VERSION, model, items.map(i => [i.rel, i.title, i.text])]));
      const newTest = mine.some(t => !(prev?.tests || []).includes(t.id));
      const waited = !prev?.built || (+now - Date.parse(prev.built)) / 36e5 >= REBUILD_HOURS;
      if (!force && prev && !newTest && (prev.hash === h || !waited)) continue;
      jobs.push({ course: c.course, rel: c.rel, unit: u, items, tests: mine, hash: h, id, latest: latest(u),
        path: `${c.rel}/${GUIDE_DIR}/${fileName(u.display)} - Study guide.md` });
    }
  }
  const soon = j => (j.tests.length ? daysUntil(j.tests[0].date, now) : 99);
  return jobs.sort((a, b) => soon(a) - soon(b) || b.latest.localeCompare(a.latest) || a.path.localeCompare(b.path));
}

// Writes up to `max` guides. Returns the vault paths written. The store (unit-guides.json) remembers each guide's
// material, its tests, when it was made, this month's spending, and how the last run went.
// ChatGPT first, then Claude, each through the router's delegation; the answer must be JSON in the shape of the schema.
export function viaPlans({ routers = ['chatgpt', 'claude'].map(cloud => [cloud, createRouter({ settings: { cloud } })]) } = {}) {
  return async (system, user, schema) => {
    const task = `${system}\n\n${user}\n\nAnswer with only one JSON object matching this JSON Schema, no other text:\n${JSON.stringify(schema)}`;
    let last;
    for (const [cloud, r] of routers) {
      try {
        const { answer } = await r(task, { kind: 'unit-guide' });
        const m = answer.match(/```(?:json)?\s*([\s\S]*?)```/), txt = m ? m[1] : answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1);
        return { data: JSON.parse(txt), cost: 0, by: cloud === 'claude' ? 'Claude' : 'ChatGPT' };
      } catch (e) { last = e; }
    }
    throw new Error(`no assistant could write the guide: ${last?.message || 'unknown error'}`);
  };
}

export async function makeUnitGuides(vault, { storePath, upcoming = null, known = [], now = new Date(), max = 2, model = DEFAULT_MODEL, budget = 5,
  key, keyFn = openaiKey, fetchImpl = fetch, log = () => {}, only = {}, force = false, route } = {}) {
  // By default guides are written by ChatGPT through the router (the user's plan, no API money), Claude as backup.
  // route: null keeps the OpenAI API path (key, budget).
  if (route === undefined) route = viaPlans();
  const store = loadJson(storePath, {}); store.guides ||= {}; store.spend ||= {};
  const month = ymd(now).slice(0, 7), written = [];
  const jobs = guideJobs(vault, store, { upcoming, known, now, model, only, force });
  const finish = (error = '') => { store.last = { at: now.toISOString(), made: written.length, waiting: Math.max(0, jobs.length - written.length), error }; saveJson(storePath, store); return written; };
  if (!jobs.length) return finish();
  if ((store.spend[month] || 0) >= budget) { log(`study guides wait: this month's $${budget} is spent`); return finish(`monthly budget of $${budget} spent`); }
  const k = route ? 'plan' : (key ?? keyFn());
  if (!k) { log('study guides wait: no OpenAI key (OPENAI_API_KEY, or "PlotlineHotline/OPENAI_API_KEY" in Credential Manager)'); return finish('no OpenAI key'); }
  let error = '', madeBy = model;
  for (const job of jobs.slice(0, max)) {
    const abs = join(vault, job.path), tests = job.tests.map(t => t.id);
    if (existsSync(abs)) {   // never overwrite a note of the user's, or a guide he edited
      const cur = readFileSync(abs, 'utf8'), fm = fmOf(cur);
      if (fm.source !== GUIDE_SOURCE || fm.guide_hash !== hash(bodyOf(cur))) {
        log(`kept your edited ${job.path}`); store.guides[job.id] = { hash: job.hash, tests, built: now.toISOString(), path: job.path, kept: true }; continue;
      }
    }
    try {
      const user = userPrompt({ course: job.course, unit: job.unit, items: job.items, tests: job.tests, now });
      const { data, cost, by } = route ? await route(SYSTEM, user, GUIDE_SCHEMA)
        : await askJson({ key: k, model, system: SYSTEM, user, schema: GUIDE_SCHEMA, name: 'unit_study_guide', fetchImpl });
      madeBy = by || model;
      store.spend[month] = Math.round(((store.spend[month] || 0) + cost) * 1e4) / 1e4;
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, renderGuide({ guide: data, course: job.course, unit: job.unit, items: job.items, tests: job.tests, model: route ? madeBy : model, now }));
      store.guides[job.id] = { hash: job.hash, tests, built: now.toISOString(), path: job.path, cost: Math.round(cost * 1e4) / 1e4 };
      written.push(abs);
      log(`study guide: ${job.path} ($${cost.toFixed(3)})`);
    } catch (e) {
      error = `${job.course} / ${job.unit.display}: ${e.message}`; log(error);
      if (e.cost) store.spend[month] = Math.round(((store.spend[month] || 0) + e.cost) * 1e4) / 1e4;
      store.guides[job.id] = { ...(store.guides[job.id] || {}), failed: now.toISOString(), error: e.message.slice(0, 200) };
      if (/key|credit|rate limit/i.test(e.message)) break;
    }
    if ((store.spend[month] || 0) >= budget) break;
  }
  return finish(error);
}

function main(argv) {
  const o = { max: 2, model: DEFAULT_MODEL, budget: 5, only: {} };
  const map = { '--vault': 'vault', '--store': 'store', '--upcoming': 'upcoming', '--max': 'max', '--model': 'model', '--budget': 'budget' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--force') o.force = true;
    else if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--course' || argv[i] === '--unit') o.only[argv[i].slice(2)] = argv[++i];
    else if (map[argv[i]]) o[map[argv[i]]] = argv[++i];
    else { console.error(`unit-guides: unknown option ${argv[i]}`); return Promise.resolve(1); }
  }
  if (!o.vault || !o.store) { console.error('Usage: node scripts/unit-guides.mjs --vault <notes> --store unit-guides.json [--upcoming upcoming.json] [--course <name>] [--unit <name>] [--max 2] [--force] [--dry-run]'); return Promise.resolve(1); }
  const vault = resolve(o.vault), upcoming = o.upcoming ? loadStore(resolve(o.upcoming)) : null, now = new Date();
  if (o.dryRun) {
    const year = schoolYear(now);
    for (const c of findCourses(vault)) {
      if (c.year !== year || (o.only.course && squash(c.course) !== squash(o.only.course))) continue;
      const { units, loose } = courseUnits(vault, c);
      console.log(`\n${c.course} (${c.rel})`);
      for (const u of units) {
        const size = pickMaterial(u.items).reduce((s, i) => s + i.text.length, 0);
        console.log(`  ${u.display}: ${u.items.length} items, ${size} chars${size < MIN_MATERIAL ? ' (too little for a guide)' : ''}`);
        for (const i of u.items.filter(i => i.matched)) console.log(`    + ${i.kind} ${i.title}`);
      }
      for (const i of loose) console.log(`  (no unit) ${i.kind} ${i.title}`);
    }
    const jobs = guideJobs(vault, loadJson(resolve(o.store), { guides: {} }), { upcoming, now, model: o.model, only: o.only, force: o.force });
    console.log(`\nWould make ${Math.min(jobs.length, Number(o.max))} of ${jobs.length}: ${jobs.map(j => j.path).join('; ') || 'none'}`);
    return Promise.resolve(0);
  }
  return makeUnitGuides(vault, { storePath: resolve(o.store), upcoming, now, max: Number(o.max), model: o.model, budget: Number(o.budget), only: o.only, force: o.force, log: m => console.log(m) })
    .then(w => { console.log(`${w.length} study guide${w.length === 1 ? '' : 's'} written`); return 0; }, e => { console.error(`unit-guides: ${e.stack || e.message}`); return 1; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(c => { process.exitCode = c; });
