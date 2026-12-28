// Second Brain for assistants and scripts: search and read your notes through the passage index the builder
// writes (--index), and propose new notes into an inbox you review. The MCP server (brain-mcp.mjs) and the command
// line (brain.mjs) are both thin layers over this.
//
//   import { Brain } from './brain-core.mjs';
//   const brain = new Brain({ index: 'brain-index.json', notes: 'notes', arms: 'Builds, School' });
//   brain.search({ query: 'wake word threshold' });
//
// Nothing here writes inside the notes folder. Everything returned is limited to the arms (top-level folders) you
// share with the caller, the way ATLAS_BRAIN_ARMS limits Atlas: whatever an assistant reads goes to the company
// that runs its model, so each assistant gets only the arms you name for it. With no arms shared, nothing is read.
//
// Search matches Atlas's search_brain on the Pi (atlas-room brain_search.py): BM25 over passages, words matched at
// the start of a word, at most two passages from one note, and anything that looks like a credential hidden. On top of
// that (atlas-room doesn't do these yet): a note's title and folders count as words of every passage in it, so
// "physics unit 5 homework" finds School/…/Physics/Canvas/Unit 5/Files/Unit 5 HW.pdf; a number keeps
// the word before it ("unit 5" never matches unit 50); a plural s is dropped; and hw, ch and ws match homework,
// chapter and worksheet.
import { readFileSync, statSync, lstatSync, existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, posix } from 'node:path';
import { randomBytes } from 'node:crypto';
import MarkdownIt from 'markdown-it';

export const MAX_RESULTS = 8, PER_NOTE = 2, SNIPPET = 600;
export const READ_DEFAULT = 12_000, READ_MAX = 50_000, NOTE_MAX = 20_000, LIST_MAX = 50;

const STOPWORDS = new Set('a an and are as at be but by can do does for from how i if in is it its me my of on or so that the this to was what when where which who why with you your'.split(' '));
const WORD = /[\p{L}\p{N}]+/gu;
const ALNUM = /[\p{L}\p{N}]/u;
const TITLE_WEIGHT = 1;   // a word in a note's title or folders counts like one mention in an average passage

// ---- query words ----
// Each search word is a term with its spellings ({ s, end }): s is matched where a word starts, and end stops "unit 5"
// matching "unit 50" (no digit may follow) or "hw" matching "hwy" (no letter may follow).
const SHORT = { homework: ['hw'], chapter: ['ch'], worksheet: ['ws'], question: ['q'], problem: ['prob'] };
const LONG = Object.fromEntries(Object.entries(SHORT).flatMap(([long, shorts]) => shorts.map(s => [s, long])));
// a plural s comes off ("slides" finds slide and slides), as matching at word starts already finds the longer form
const stem = w => (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w);
// an abbreviation matches only as a whole word (hw, never hwy); a long word also matches its abbreviation
const spellings = w => (LONG[w] ? [{ s: w, end: 'letter' }, { s: LONG[w], end: '' }]
  : [{ s: stem(w), end: '' }, ...(SHORT[w] || []).filter(s => s.length > 1).map(s => ({ s, end: 'letter' }))]);
// words a number belongs to: "unit 5" is one term, so it never matches unit 4 or unit 50
const NUMBERED = new Set(('unit chapter ch question q problem prob hw homework lesson section sec page pg slide day week part lab quiz test exam module '
  + 'topic period exercise ex figure fig table step worksheet ws activity assignment project packet set practice review frq mcq number no item example version bell').split(' '));
export function queryTerms(query) {
  const tokens = String(query).toLowerCase().match(/[\p{L}\p{N}]+(?:\.\p{N}+)*/gu) || [];
  const terms = [], seen = new Set();
  const add = (label, alts) => {
    if (seen.has(label)) return;
    seen.add(label);
    terms.push({ label, alts: alts.filter((a, i) => alts.findIndex(x => x.s === a.s) === i) });
  };
  const isNumber = t => /^\p{N}+(?:\.\p{N}+)*$/u.test(t || '');
  const phrase = (word, num) => [word, ...(SHORT[word] || []), ...(LONG[word] ? [LONG[word]] : [])]
    .flatMap(f => [{ s: `${f} ${num}`, end: 'digit' }, ...(f.length <= 2 ? [{ s: `${f}${num}`, end: 'digit' }] : [])]);
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k], next = tokens[k + 1];
    if (isNumber(t)) { if (t.length > 1) add(t, [{ s: t, end: 'digit' }]); continue; }   // 2026 or 5.3; a lone digit says too little
    const glued = t.match(/^(\p{L}+)(\p{N}+(?:\.\p{N}+)*)$/u);   // unit5, hw3, q5
    if (glued) { add(NUMBERED.has(stem(glued[1])) ? `${glued[1]} ${glued[2]}` : t, [{ s: t, end: 'digit' }, ...(NUMBERED.has(stem(glued[1])) ? phrase(stem(glued[1]), glued[2]) : [])]); continue; }
    if (STOPWORDS.has(t)) continue;
    if (isNumber(next) && NUMBERED.has(stem(t))) { add(`${t} ${next}`, phrase(stem(t), next)); k++; continue; }   // unit 5, question 3
    if (t.length > 1) add(t, spellings(t));
  }
  return terms;
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = alt => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(alt.s)}${alt.end === 'digit' ? '(?!\\p{N})' : alt.end === 'letter' ? '(?!\\p{L})' : ''}`, 'u');
// what a note's title and folders say, as one line of lowercase words
const whereOf = n => `${n.title || ''} ${String(n.path || '').replace(/\.(md|markdown)$/i, '')}`.toLowerCase().replace(/[\/_]+/g, ' ').replace(/\s+/g, ' ').trim();

// ---- secrets ----
// The same patterns as atlas-room: anything that looks like a key, token, password, card or account number is
// replaced before it leaves, and a proposed note that holds one is refused rather than trimmed.
const SECRETS = [
  /\bsk-[A-Za-z0-9_-]{16,}/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/gi,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/gi,
  /\bAKIA[0-9A-Z]{16}\b/gi,
  /\bAIza[0-9A-Za-z_-]{35}\b/gi,
  /\bbearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b(?:password|passcode|passwd|pin|api[ _]key|access[ _]token|refresh[ _]token|secret[ _]key)\b\s*[:=]\s*\S+/gi,
  /\b\d(?:[ -]?\d){12,18}\b/gi,
  /\b\d{3}-\d{2}-\d{4}\b/gi,
];
// a long run of letters and digits with no spaces is a key or token; one with several slashes is a path
const LONG_TOKEN = /[A-Za-z0-9+/=_-]{32,}/g;
export const SECRET_TERMS = ['password', 'passcode', 'api key', 'api_key', 'access token', 'refresh token', 'secret key', 'credit card', 'bank account', 'social security'];

export function redact(text) {
  let out = String(text ?? '');
  for (const re of SECRETS) out = out.replace(re, '[hidden]');
  return out.replace(LONG_TOKEN, t => ((t.match(/\//g) || []).length > 1 || !/\d/.test(t) || !/[A-Za-z]/.test(t) ? t : '[hidden]'));
}
export const holdsSecret = text => SECRET_TERMS.some(t => String(text).toLowerCase().includes(t)) || redact(text) !== String(text);

// "Builds, School" -> {'builds', 'school'}; "*" -> {'*'}; empty -> nothing shared
export function parseArms(raw) {
  const s = String(raw ?? '').trim();
  if (s === '*') return new Set(['*']);
  return new Set(s.split(',').map(a => a.trim().toLowerCase()).filter(Boolean));
}

const dayMs = (value, name) => {
  if (value == null || value === '') return null;
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== m[0]) throw new Error(`${name} must be a date like 2026-05-31`);
  return t;
};
const dateOf = ms => (ms ? new Date(ms).toISOString().slice(0, 10) : '');

// Up to size characters of text around the first place one of the terms starts a word.
export function snippet(text, terms, size = SNIPPET) {
  const lower = text.toLowerCase();
  let first = Infinity;
  for (const t of terms) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u');
    const m = re.exec(lower);
    if (m && m.index < first) first = m.index;
  }
  if (first === Infinity) first = 0;
  let start = Math.max(0, first - Math.floor(size / 4));
  if (start) { const space = text.indexOf(' ', start); start = space >= 0 && space < first ? space + 1 : start; }
  let end = Math.min(text.length, start + size);
  if (end < text.length) { const space = text.lastIndexOf(' ', end - 1); end = space > start + Math.floor(size / 2) ? space : end; }
  return (start ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

// ---- the notes' Markdown, for full-fidelity reads and links ----
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const md = new MarkdownIt({ html: false, linkify: false });
const field = (front, name) => (front.match(new RegExp(`^${name}:\\s*(.+)$`, 'mi')) || [])[1]?.trim().replace(/^["']|["']$/g, '');

// A note's body split the way the builder numbers sections: the opening (-1), then each h2 and h3 in order.
export function sectionsOf(body) {
  const lines = body.split('\n');
  const starts = md.parse(body, {}).filter(t => t.type === 'heading_open' && (t.tag === 'h2' || t.tag === 'h3') && t.map).map(t => t.map[0]);
  const out = [{ section: -1, text: lines.slice(0, starts[0] ?? lines.length).join('\n') }];
  starts.forEach((s, k) => out.push({ section: k, text: lines.slice(s, starts[k + 1] ?? lines.length).join('\n') }));
  return out;
}

export class Brain {
  constructor({ index, notes = null, similar = null, arms = '', inbox = null, handoffs = null, client = '' } = {}) {
    if (!index) throw new Error('needs the passage index (brain-index.json, from build-brain.mjs --index)');
    this.indexPath = resolve(index);
    this.notesRoot = notes ? resolve(notes) : null;
    this.similarPath = similar ? resolve(similar) : null;
    this.inbox = inbox ? resolve(inbox) : null;
    this.handoffs = handoffs ? resolve(handoffs) : null;
    this.arms = arms instanceof Set ? arms : parseArms(arms);
    this.client = String(client || '').replace(/[^\w.-]/g, '').slice(0, 40);
    if (this.notesRoot && this.inbox) {
      const r = relative(this.notesRoot, this.inbox);
      if (r === '' || (!r.startsWith('..') && !isAbsolute(r))) throw new Error('the inbox must be outside the notes folder, so a proposal only joins your notes once you accept it');
    }
    this._key = null; this._similarKey = null; this._links = null;
  }

  // ---- loading (again whenever the file changes, so an update's new index is picked up) ----
  load() {
    let st;
    try { st = statSync(this.indexPath); } catch { throw new Error(`there's no passage index at ${this.indexPath} yet. Build one with build-brain.mjs --index.`); }
    const key = `${st.mtimeMs}:${st.size}`;
    if (key === this._key) return this;
    const data = JSON.parse(readFileSync(this.indexPath, 'utf8'));
    if (data?.app !== 'second-brain-index' || data.version !== 1) throw new Error(`${this.indexPath} isn't a Second Brain passage index (version 1)`);
    this.owner = data.owner || '';
    this.built = data.built || 0;
    this.notes = Array.isArray(data.notes) ? data.notes : [];
    this.passages = Array.isArray(data.passages) ? data.passages : [];
    const parts = [], starts = [];
    let pos = 0;
    this.byNote = new Map();
    this.passages.forEach((p, k) => {
      // a summary (section -2) is searched by its own words: not its heading or the labels every summary shares
      const part = (p.section === -2 ? String(p.text || '').replace(/\b(?:Decided|Still open):/g, ' ') : `${p.heading || ''}\n${p.text || ''}`).toLowerCase();
      starts.push(pos); parts.push(part); pos += part.length + 1;
      if (!this.byNote.has(p.note)) this.byNote.set(p.note, []);
      this.byNote.get(p.note).push(k);
    });
    this.text = parts.join('\0');
    this.starts = starts;
    this.lengths = parts.map(p => p.length);
    this.avg = parts.length ? this.lengths.reduce((a, b) => a + b, 0) / parts.length : 1;
    this.byPath = new Map(this.notes.map((n, i) => [n.path, i]));
    this.where = this.notes.map(whereOf);
    this._key = key; this._links = null;
    return this;
  }

  similar() {
    if (!this.similarPath) return null;
    let st;
    try { st = statSync(this.similarPath); } catch { return null; }
    const key = `${st.mtimeMs}:${st.size}`;
    if (key !== this._similarKey) {
      try {
        const data = JSON.parse(readFileSync(this.similarPath, 'utf8'));
        this._similar = data?.app === 'second-brain-similar' ? data : null;
      } catch { this._similar = null; }
      this._similarKey = key;
    }
    return this._similar;
  }

  // ---- what is shared ----
  shared(folder) { return this.arms.has('*') || this.arms.has(String(folder || '').trim().toLowerCase()); }
  refusal() {
    return this.arms.size ? null
      : 'No part of the Second Brain is shared with this assistant. the user chooses the arms it may read (--arms "Builds, School", or * for all) in its MCP settings.';
  }
  noteInfo(i) {
    const n = this.notes[i] || {};
    return { title: redact(n.title || ''), path: n.path, arm: n.folder || '', created: dateOf(n.created), last_changed: dateOf(n.updated || n.created) };
  }
  findNote({ path, title }) {
    this.load();
    let i = path != null && path !== '' ? this.byPath.get(String(path).replace(/\\/g, '/')) : undefined;
    if (i === undefined && title) {
      const want = String(title).trim().toLowerCase();
      const hits = this.notes.map((n, k) => [n, k]).filter(([n]) => String(n.title || '').toLowerCase() === want && this.shared(n.folder));
      hits.sort((a, b) => (b[0].updated || 0) - (a[0].updated || 0));
      i = hits[0]?.[1];
    }
    if (i === undefined) return { error: `There's no note ${path ? `at ${path}` : `titled "${title}"`} in the shared arms. Search for it first; results give each note's path.` };
    if (!this.shared(this.notes[i].folder)) return { error: `The ${this.notes[i].folder} arm isn't shared with this assistant.` };
    return { i };
  }

  status() {
    const why = this.refusal();
    this.load();
    const counts = new Map();
    for (const n of this.notes) counts.set(n.folder || 'Notes', (counts.get(n.folder || 'Notes') || 0) + 1);
    const arms = [...counts].filter(([a]) => this.shared(a)).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([arm, notes]) => ({ arm, notes }));
    return {
      ok: true, owner: this.owner, built: this.built ? new Date(this.built).toISOString() : '', shared_arms: arms,
      other_arms: counts.size - arms.length, notes: arms.reduce((n, a) => n + a.notes, 0),
      full_text: Boolean(this.notesRoot), by_meaning: Boolean(this.similar()), inbox: Boolean(this.inbox), handoffs: Boolean(this.handoffs),
      ...(why ? { note: why } : {}),
    };
  }

  // ---- search: the same ranking as Atlas's search_brain, plus titles, folders and numbers ----
  // passage -> how often the term starts a word in it (end: 'digit' or 'letter' says what may not come right after)
  counts(term, end = '') {
    const counts = new Map(), text = this.text, starts = this.starts;
    const stop = end === 'digit' ? /\p{N}/u : end === 'letter' ? /\p{L}/u : null;
    for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) {
      if (at > 0 && ALNUM.test(text[at - 1])) continue;
      if (stop && stop.test(text[at + term.length] || '')) continue;
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
      counts.set(lo, (counts.get(lo) || 0) + 1);
    }
    return counts;
  }
  // every spelling of a term, added up
  countsOf(term) {
    const all = new Map();
    for (const alt of term.alts) for (const [p, c] of this.counts(alt.s, alt.end)) all.set(p, (all.get(p) || 0) + c);
    return all;
  }
  // the notes whose title or folders have the term
  titled(term, ok) {
    const res = term.alts.map(termRe), out = new Set();
    this.where.forEach((w, i) => { if (ok(i) && res.some(re => re.test(w))) out.add(i); });
    return out;
  }

  search({ query = '', arm = '', after = null, before = null, limit = 5 } = {}) {
    const why = this.refusal();
    if (why) return { ok: false, error: why };
    if (arm && !this.shared(arm)) return { ok: false, error: `The ${String(arm).trim()} part of the Second Brain isn't shared with this assistant.` };
    this.load();
    const terms = queryTerms(query);
    if (!terms.length) return { ok: false, error: "Give a few keywords to search for, such as 'wake word threshold'." };
    let start, end;
    try { start = dayMs(after, 'after'); end = dayMs(before, 'before'); } catch (e) { return { ok: false, error: e.message }; }
    if (end != null) end += 86_400_000;
    const want = String(arm || '').trim().toLowerCase();
    const noteOk = i => {
      const n = this.notes[i];
      if (!n || !this.shared(n.folder)) return false;
      if (want && String(n.folder || '').toLowerCase() !== want) return false;
      if (end != null && (n.created || 0) >= end) return false;
      if (start != null && (n.updated || n.created || 0) < start) return false;
      return true;
    };
    const n = this.passages.length;
    const perTerm = terms.map(t => this.countsOf(t));
    const idf = perTerm.map(c => Math.log(1 + (n - c.size + 0.5) / (c.size + 0.5)));
    // a word in a note's title or folders (its course, unit, file name) counts for every passage of the note
    const titled = terms.map(t => this.titled(t, noteOk));
    const candidates = new Set(perTerm.flatMap(c => [...c.keys()]));
    for (const notes of titled) for (const i of notes) for (const p of this.byNote.get(i) || []) candidates.add(p);
    const k1 = 1.2, b = 0.75, scores = new Map();
    for (const p of candidates) {
      const note = this.passages[p].note;
      if (!noteOk(note)) continue;
      let score = 0, hits = 0;
      perTerm.forEach((c, j) => {
        const f = c.get(p) || 0, named = titled[j].has(note);
        if (f) score += idf[j] * f * (k1 + 1) / (f + k1 * (1 - b + b * this.lengths[p] / this.avg));
        if (named) score += idf[j] * TITLE_WEIGHT;
        if (f || named) hits++;
      });
      // a passage missing some of the words counts half as much for each one missing
      scores.set(p, score * 0.5 ** (terms.length - hits));
    }
    const cap = Math.max(1, Math.min(MAX_RESULTS, Number.parseInt(limit, 10) || 5));
    const results = [], perNote = new Map();
    for (const [p] of [...scores].sort((x, y) => y[1] - x[1] || x[0] - y[0])) {
      const passage = this.passages[p];
      if ((perNote.get(passage.note) || 0) >= PER_NOTE) continue;
      perNote.set(passage.note, (perNote.get(passage.note) || 0) + 1);
      const note = this.noteInfo(passage.note);
      results.push({
        note: note.title, arm: note.arm, last_changed: note.last_changed,
        section: redact(passage.heading || '') || '(opening)', text: redact(snippet(passage.text || '', terms.flatMap(t => t.alts.map(a => a.s)))),
        path: note.path, section_index: passage.section,
      });
      if (results.length === cap) break;
    }
    const out = { ok: true, query: terms.map(t => t.label).join(' '), matches: scores.size, results };
    if (!results.length) out.note = 'Nothing in the Second Brain matched. Try other words, or fewer.';
    return out;
  }

  // ---- reading a note or one of its sections ----
  markdownOf(i) {
    if (!this.notesRoot) return null;
    const rel = String(this.notes[i].path || '');
    if (!/\.(md|markdown)$/i.test(rel)) return null;
    const file = resolve(this.notesRoot, ...rel.split('/'));
    const r = relative(this.notesRoot, file);
    if (!r || r.startsWith('..') || isAbsolute(r)) return null;
    try {
      if (lstatSync(file).isSymbolicLink()) return null;
      const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const fm = text.match(FRONT);
      return { front: fm ? fm[1] : '', body: fm ? text.slice(fm[0].length) : text };
    } catch { return null; }
  }

  read({ path = '', title = '', section = null, offset = 0, max_chars = READ_DEFAULT } = {}) {
    const why = this.refusal();
    if (why) return { ok: false, error: why };
    const found = this.findNote({ path, title });
    if (found.error) return { ok: false, error: found.error };
    const i = found.i, note = this.noteInfo(i);
    const mine = (this.byNote.get(i) || []).map(k => this.passages[k]);
    const file = this.markdownOf(i);
    const sections = mine.filter(p => p.section >= 0).map(p => ({ index: p.section, heading: redact(p.heading || '') }));
    let text, label = null;
    if (section != null && section !== '') {
      let k = Number.isInteger(section) || /^-?\d+$/.test(String(section)) ? Number(section) : null;
      if (k === null) {
        const want = String(section).trim().toLowerCase();
        k = mine.find(p => String(p.heading || '').toLowerCase() === want)?.section ?? mine.find(p => String(p.heading || '').toLowerCase().startsWith(want))?.section ?? null;
      }
      const passage = mine.find(p => p.section === k);
      if (k === null || !passage) return { ok: false, error: `"${note.title}" has no section ${JSON.stringify(section)}. Its sections: ${sections.slice(0, 40).map(s => `${s.index} ${s.heading}`).join('; ') || 'none'}.` };
      label = { index: k, heading: redact(passage.heading || '') || '(opening)' };
      text = file ? (sectionsOf(file.body).find(s => s.section === k)?.text ?? passage.text) : [passage.heading, passage.text].filter(Boolean).join('\n\n');
    } else {
      text = file ? file.body : mine.filter(p => p.section !== -2).map(p => (p.section >= 0 ? `## ${p.heading}\n\n${p.text}` : p.text)).join('\n\n');
    }
    // a summary from scripts/summarize-notes.mjs comes with the whole note, marked as AI work
    const summary = label ? null : mine.find(p => p.section === -2);
    text = redact(text.trim());
    const cap = Math.max(500, Math.min(READ_MAX, Number.parseInt(max_chars, 10) || READ_DEFAULT));
    let from = Math.max(0, Number.parseInt(offset, 10) || 0);
    if (from >= text.length && text.length) return { ok: false, error: `offset ${from} is past the end (${text.length} characters).` };
    let to = Math.min(text.length, from + cap);
    if (to < text.length) { const nl = text.lastIndexOf('\n', to); if (nl > from + cap / 2) to = nl + 1; }
    const out = { ok: true, note: { ...note, ...(file ? metaOf(file.front) : {}) }, ...(label ? { section: label } : {}), text: text.slice(from, to), offset: from, total_chars: text.length };
    if (to < text.length) out.next_offset = to;
    if (!label) out.sections = sections.slice(0, 300);
    if (summary) out.summary = { by: 'an AI model, from this note; check the note before relying on it', text: redact(summary.text || '') };
    return out;
  }

  // ---- related notes: links both ways, and by meaning ----
  links() {
    if (this._links) return this._links;
    const keyed = new Map();
    const add = (k, i) => { k = String(k).trim().toLowerCase(); if (k && !keyed.has(k)) keyed.set(k, i); };
    const files = this.notes.map((n, i) => this.markdownOf(i));
    this.notes.forEach((n, i) => {
      const stem = String(n.path).replace(/\.(md|markdown)$/i, '');
      add(stem, i); add(stem.split('/').pop(), i); add(n.title, i);
      const front = files[i]?.front || '';
      const al = front.match(/^aliases?:[ \t]*(.*)((?:\n[ \t]*-.*)*)/mi);
      if (al) (al[1].trim() ? al[1].replace(/^\s*\[|\]\s*$/g, '').split(/,\s*/) : al[2].split('\n').map(l => l.replace(/^\s*-\s*/, ''))).forEach(a => add(a.replace(/^["']|["']$/g, ''), i));
    });
    const out = this.notes.map(() => new Set()), back = this.notes.map(() => new Set());
    files.forEach((f, i) => {
      if (!f) return;
      let fenced = false;
      for (const line of f.body.split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
        if (fenced) continue;
        for (const m of line.matchAll(/(?<!!)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) { const j = keyed.get(m[1].trim().toLowerCase()); if (j !== undefined && j !== i) out[i].add(j); }
        for (const m of line.matchAll(/\]\(([^)\s]+\.(?:md|markdown))(?:#[^)]*)?\)/gi)) {
          let target;
          try { target = posix.normalize(posix.join(posix.dirname(this.notes[i].path), decodeURIComponent(m[1]))).replace(/\.(md|markdown)$/i, ''); } catch { continue; }
          const j = keyed.get(target.toLowerCase());
          if (j !== undefined && j !== i) out[i].add(j);
        }
      }
    });
    out.forEach((s, i) => s.forEach(j => back[j].add(i)));
    return (this._links = { out, back });
  }

  related({ path = '', title = '', limit = 10 } = {}) {
    const why = this.refusal();
    if (why) return { ok: false, error: why };
    const found = this.findNote({ path, title });
    if (found.error) return { ok: false, error: found.error };
    const i = found.i, cap = Math.max(1, Math.min(LIST_MAX, Number.parseInt(limit, 10) || 10));
    const list = ids => [...ids].filter(j => this.shared(this.notes[j]?.folder)).map(j => this.noteInfo(j))
      .sort((a, b) => (b.last_changed > a.last_changed ? 1 : b.last_changed < a.last_changed ? -1 : 0)).slice(0, cap)
      .map(({ title: t, path: p, arm, last_changed }) => ({ title: t, path: p, arm, last_changed }));
    const out = { ok: true, note: this.noteInfo(i) };
    if (this.notesRoot) {
      const { out: to, back } = this.links();
      out.links_to = list(to[i]);
      out.linked_from = list(back[i]);
    }
    const sim = this.similar();
    if (sim) {
      out.similar = (sim.notes?.[this.notes[i].path] || []).map(([p, score]) => [this.byPath.get(p), score])
        .filter(([j]) => j !== undefined && j !== i && this.shared(this.notes[j].folder)).slice(0, cap)
        .map(([j, score]) => { const { title: t, path: p, arm, last_changed } = this.noteInfo(j); return { title: t, path: p, arm, last_changed, score: Math.round(Number(score) * 1000) / 1000 }; });
    }
    if (!this.notesRoot && !sim) out.hint = 'Links need the notes folder (--notes) and meaning-based matches need similar.json (--similar); neither was given.';
    return out;
  }

  recent({ arm = '', since = null, limit = 10 } = {}) {
    const why = this.refusal();
    if (why) return { ok: false, error: why };
    if (arm && !this.shared(arm)) return { ok: false, error: `The ${String(arm).trim()} part of the Second Brain isn't shared with this assistant.` };
    this.load();
    let start;
    try { start = dayMs(since, 'since'); } catch (e) { return { ok: false, error: e.message }; }
    const want = String(arm || '').trim().toLowerCase(), cap = Math.max(1, Math.min(LIST_MAX, Number.parseInt(limit, 10) || 10));
    const notes = this.notes.map((n, i) => [n, i])
      .filter(([n]) => this.shared(n.folder) && (!want || String(n.folder || '').toLowerCase() === want) && (start == null || (n.updated || n.created || 0) >= start))
      .sort((a, b) => (b[0].updated || b[0].created || 0) - (a[0].updated || a[0].created || 0)).slice(0, cap)
      .map(([, i]) => this.noteInfo(i));
    return { ok: true, notes };
  }

  // ---- proposing a note: it waits in the inbox until the user accepts it into an arm ----
  propose({ text = '', title = '', via = '' } = {}, now = new Date()) {
    if (!this.inbox) return { ok: false, error: 'Proposing notes is switched off for this assistant (no inbox folder was given).' };
    const body = String(text || '').replace(/\r\n?/g, '\n').trim();
    const name = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 100).trim();
    if (!body) return { ok: false, error: "There's nothing to note." };
    if (body.length > NOTE_MAX) return { ok: false, error: `That's too long for one note (over ${NOTE_MAX.toLocaleString('en-US')} characters). Split it or shorten it.` };
    if (holdsSecret(`${name}\n${body}`)) return { ok: false, error: 'The Second Brain will not save passwords, keys or other secrets.' };
    const id = randomBytes(16).toString('hex');
    const label = name || body.split(/\s+/).slice(0, 8).join(' ').replace(/[.,;:!?]+$/, '');
    const when = localIso(now);
    const source = String(via || this.client || 'mcp').replace(/[^\w.-]/g, '').slice(0, 40) || 'mcp';
    const safe = label.normalize('NFC').replace(/[<>:"/\\|?*#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70).replace(/[.,;: ]+$/, '') || 'note';
    mkdirSync(this.inbox, { recursive: true });
    let file = join(this.inbox, `${when.slice(0, 10)} ${safe}.md`);
    if (existsSync(file)) file = join(this.inbox, `${when.slice(0, 10)} ${safe} (${id.slice(0, 6)}).md`);
    const yaml = s => JSON.stringify(String(s).replace(/[\r\n\t]+/g, ' ').trim());
    try {
      writeFileSync(file, ['---', `title: ${yaml(label)}`, `created: ${when}`, `source: ${source}`, 'status: proposed', 'ai_generated: true', `proposal_id: ${id}`, '---', '', body, ''].join('\n'), { flag: 'wx' });
    } catch (e) { return { ok: false, error: `The note couldn't be saved (${e.code || e.message}).` }; }
    return { ok: true, saved: { title: label, time: when }, where: "the user's Second Brain inbox. He reviews it on his PC before it joins his notes." };
  }

  // ---- handoffs: short summaries any assistant saves at the end of a chat, so the next one (any AI) can pick up ----
  // They are written straight to the handoffs folder (no review) and read back live, so they don't wait for an update.
  saveHandoff({ topic = '', summary = '', decided = '', still_open = '', next_steps = '', via = '' } = {}, now = new Date()) {
    if (!this.handoffs) return { ok: false, error: 'Handoffs are switched off for this assistant.' };
    const clean = s => String(s || '').replace(/\r\n?/g, '\n').trim();
    const name = clean(topic).replace(/\s+/g, ' ').slice(0, 100).trim();
    const parts = { summary: clean(summary), decided: clean(decided), still_open: clean(still_open), next_steps: clean(next_steps) };
    if (!name || !parts.summary) return { ok: false, error: 'A handoff needs a topic and a summary.' };
    const all = [name, ...Object.values(parts)].join('\n');
    if (all.length > NOTE_MAX) return { ok: false, error: `That handoff is too long (over ${NOTE_MAX.toLocaleString('en-US')} characters). Keep it to the essentials.` };
    if (holdsSecret(all)) return { ok: false, error: 'The Second Brain will not save passwords, keys or other secrets.' };
    const when = localIso(now);
    const source = String(via || this.client || 'mcp').replace(/[^\w.-]/g, '').slice(0, 40) || 'mcp';
    const safe = name.normalize('NFC').replace(/[<>:"/\\|?*#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[.,;: ]+$/, '') || 'handoff';
    mkdirSync(this.handoffs, { recursive: true });
    let file = join(this.handoffs, `${when.slice(0, 10)} ${when.slice(11, 13)}${when.slice(14, 16)} ${safe} (${source}).md`);
    if (existsSync(file)) file = file.replace(/\.md$/, ` ${randomBytes(3).toString('hex')}.md`);
    const yaml = s => JSON.stringify(String(s).replace(/[\r\n\t]+/g, ' ').trim());
    const body = [`# ${name}`, '', parts.summary];
    if (parts.decided) body.push('', '## Decided', '', parts.decided);
    if (parts.still_open) body.push('', '## Still open', '', parts.still_open);
    if (parts.next_steps) body.push('', '## Next', '', parts.next_steps);
    try {
      writeFileSync(file, ['---', `title: ${yaml(name)}`, `created: ${when}`, `source: ${source}`, 'type: handoff', 'ai_generated: true', '---', '', ...body, ''].join('\n'), { flag: 'wx' });
    } catch (e) { return { ok: false, error: `The handoff couldn't be saved (${e.code || e.message}).` }; }
    return { ok: true, saved: { topic: name, time: when, via: source }, where: "the user's Second Brain handoffs. Every assistant connected to his brain sees it with recent_handoffs." };
  }

  recentHandoffs({ limit = 5, query = '', days = 0 } = {}, now = new Date()) {
    if (!this.handoffs) return { ok: false, error: 'Handoffs are switched off for this assistant.' };
    if (!existsSync(this.handoffs)) return { ok: true, handoffs: [] };
    const n = Math.min(Math.max(Number(limit) || 5, 1), 20);
    const terms = String(query || '').toLowerCase().match(WORD)?.filter(t => !STOPWORDS.has(t)) || [];
    const since = days > 0 ? now.getTime() - days * 86_400_000 : 0;
    const out = [];
    for (const f of readdirSync(this.handoffs).filter(f => /\.md$/i.test(f)).sort().reverse()) {
      if (out.length >= n) break;
      let raw; try { raw = readFileSync(join(this.handoffs, f), 'utf8'); } catch { continue; }
      const front = raw.match(FRONT)?.[1] || '';
      const created = field(front, 'created') || '';
      if (since && created && Date.parse(created) < since) break;
      const text = raw.replace(FRONT, '').trim();
      if (terms.length && !terms.some(t => text.toLowerCase().includes(t))) continue;
      out.push({ topic: redact(field(front, 'title') || f), time: created, via: field(front, 'source') || '', text: redact(text).slice(0, 4000) });
    }
    return { ok: true, handoffs: out };
  }
}

// front matter fields worth showing with a note
function metaOf(front) {
  const out = {};
  for (const k of ['source', 'author', 'model', 'project', 'status']) { const v = field(front, k); if (v) out[k] = redact(v).slice(0, 120); }
  if (/^ai_generated:\s*(true|yes|1)\s*$/mi.test(front)) out.ai_generated = true;
  const tags = front.match(/^tags?:\s*\[(.*)\]\s*$/mi)?.[1];
  if (tags) out.tags = tags.split(',').map(t => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean).slice(0, 24);
  return out;
}

// this computer's local time with its offset, like 2026-12-04T21:30:00-05:00
export function localIso(d = new Date()) {
  const pad = n => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`;
}

// Proposals waiting in an inbox folder, newest first (for scripts that want to list them).
export function proposals(inbox) {
  if (!inbox || !existsSync(inbox)) return [];
  return readdirSync(inbox).filter(f => /\.md$/i.test(f)).sort().reverse();
}
