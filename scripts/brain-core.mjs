// Second Brain for assistants and scripts: search and read your notes through the passage index the builder
// writes (--index), and propose new notes into an inbox you review. The MCP server (brain-mcp.mjs) and the command
// line (brain.mjs) are both thin layers over this.
//
//   import { Brain } from './brain-core.mjs';
//   const brain = new Brain({ index: 'brain-index.json', notes: 'notes', arms: 'Builds, School' });
//   brain.search({ query: 'wake word threshold' });
//
// Proposals stay in the inbox unless auto-filing into a configured arm is explicitly enabled. Everything returned is
// limited to the arms (top-level folders) you share with the caller, the way ATLAS_BRAIN_ARMS limits Atlas: whatever
// an assistant reads goes to the company that runs its model, so each assistant gets only the arms you name for it.
// With no arms shared, nothing is read.
//
// Search began as Atlas's search_brain on the Pi (atlas-room brain_search.py): BM25 over passages, words matched at the
// start of a word, at most two passages from one note, and anything that looks like a credential hidden. The ranking itself
// is src/note-rank.js, which the page's search box uses too: titles and folders count, a number keeps the word before it
// ("unit 5" never matches unit 50), and other forms, spellings and a few synonyms of a word are found as well. Measure any
// change to it with scripts/search-check.mjs.
import { readFileSync, statSync, lstatSync, existsSync, mkdirSync, writeFileSync, openSync, closeSync, readdirSync, renameSync, copyFileSync, unlinkSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, posix, basename, dirname, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import * as files from './save-file.mjs';
import MarkdownIt from 'markdown-it';
import { ymd } from './upcoming-core.mjs';
import { noteRanker, noteRankerInSlices, numberedNames, queryTerms, rankMarks } from '../src/note-rank.js';
import { Meaning, meaningFile } from './meaning.mjs';
import { MAX_IMAGE_BYTES, detectImageType, sanitizeAttachedSvg } from './image-attach.mjs';
import { inTurn } from './save-file.mjs';

export const MAX_RESULTS = 8, PER_NOTE = 2, SNIPPET = 600;
export const READ_DEFAULT = 12_000, READ_MAX = 50_000, NOTE_MAX = 20_000, LIST_MAX = 50;

export { queryTerms, numberedNames };

const STOPWORDS = new Set('a an and are as at be but by can do does for from how i if in is it its me my of on or so that the this to was what when where which who why with you your'.split(' '));
const WORD = /[\p{L}\p{N}]+/gu;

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

// The ids of Claude's own sessions, messages, projects and scheduled tasks are long but open nothing by themselves, and the
// assistants write them into handoffs every day ("tell session_… when it is in").
const OUR_ID = /^(?:session|cmsg|chan|trig)_[A-Za-z0-9]+$/;
const looksLikeKey = t => !((t.match(/\//g) || []).length > 1 || !/\d/.test(t) || !/[A-Za-z]/.test(t) || OUR_ID.test(t));

export function redact(text) {
  let out = String(text ?? '');
  for (const re of SECRETS) out = out.replace(re, '[hidden]');
  return out.replace(LONG_TOKEN, t => (looksLikeKey(t) ? '[hidden]' : t));
}

// What in a text counts as a secret, in words that never repeat it (at most its first four characters), or '' for nothing.
const SECRET_KINDS = [...Array(6).fill('something that looks like a key or token'), 'a password, PIN or key written out with its value',
  'a long number, like a card or account number', 'a number shaped like a social security number'];
export function whySecret(text) {
  const t = String(text ?? ''), term = SECRET_TERMS.find(w => t.toLowerCase().includes(w));
  if (term) return `the word "${term}"`;
  const hit = SECRETS.findIndex(re => { re.lastIndex = 0; const found = re.test(t); re.lastIndex = 0; return found; });
  if (hit >= 0) return SECRET_KINDS[hit];
  const long = (t.match(LONG_TOKEN) || []).find(looksLikeKey);
  return long ? `something that looks like a key or token (it starts "${long.slice(0, 4)}", ${long.length} characters)` : '';
}
export const holdsSecret = text => Boolean(whySecret(text));
// The refusal says what set it off, so that one more try is enough.
export const secretRefusal = text => `The Second Brain will not save passwords, keys or other secrets. What set it off: ${whySecret(text)}. If that is not a secret, say it another way, or shorten an id to its first 8 characters.`;

// "Builds, School" -> {'builds', 'school'}; "*" -> {'*'}; empty -> nothing shared
export function parseArms(raw) {
  const s = String(raw ?? '').trim();
  if (s === '*') return new Set(['*']);
  return new Set(s.split(',').map(a => a.trim().toLowerCase()).filter(Boolean));
}

function validArmName(name) {
  return Boolean(name && !/[\\/]/.test(name) && !name.includes('..') && !name.startsWith('.'));
}

export function parseAutoAccept(value, { inbox = false, notes = false } = {}) {
  if (value == null) return inbox && notes ? 'AI Notes' : null;
  const arm = String(value).trim();
  if (arm.toLowerCase() === 'off') return null;
  if (!validArmName(arm) || arm === 'Shared') throw new Error('Invalid auto-accept arm name.');
  return inbox && notes ? arm : null;
}

const dayMs = (value, name) => {
  if (value == null || value === '') return null;
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  const t = m ? +new Date(+m[1], +m[2] - 1, +m[3]) : NaN;
  if (!Number.isFinite(t) || dateOf(t) !== m[0]) throw new Error(`${name} must be a date like 2026-05-31`);
  return t;
};
// the day it was here: an evening note is that evening's, not the next day's
const dateOf = ms => (ms ? ymd(new Date(ms)) : '');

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
// "He said \\"hi\\"" is written with escapes inside its quotes (as propose and saveHandoff write titles)
export function unquote(v) {
  if (v && /^".*"$/.test(v)) try { return JSON.parse(v); } catch { /* not escaped that way: just drop the quotes */ }
  return v?.replace(/^["']|["']$/g, '');
}
const field = (front, name) => unquote((front.match(new RegExp(`^${name}:[ \\t]*(.+)$`, 'mi')) || [])[1]?.trim());

// Which lines of a note are code (fenced or indented), as the renderer sees them: what they hold is not the
// note's title, tags or links.
export function codeLines(text) {
  const out = new Set();
  for (const t of md.parse(text, {})) if ((t.type === 'fence' || t.type === 'code_block') && t.map) for (let k = t.map[0]; k < t.map[1]; k++) out.add(k);
  return out;
}

// Runs fn on each line of a note's text, with code (blocks and `spans`) kept exactly as written.
export function outsideCode(text, fn) {
  const code = codeLines(text), lines = text.split('\n'), out = [];
  for (let k = 0; k < lines.length;) {
    if (code.has(k)) { out.push(lines[k++]); continue; }
    let end = k;
    while (end < lines.length && !code.has(end)) end++;
    const spans = [];   // a span can wrap onto the next line, but not past a blank one
    const masked = lines.slice(k, end).join('\n').replace(/(?<![`\\])(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g, span => `\0${spans.push(span) - 1}\0`);
    out.push(masked.split('\n').map(fn).join('\n').replace(/\0(\d+)\0/g, (m, n) => spans[n]));
    k = end;
  }
  return out.join('\n');
}

// A note's body split the way the builder numbers sections: the opening (-1), then each h2 and h3 in order.
export function sectionsOf(body) {
  const lines = body.split('\n');
  const starts = md.parse(body, {}).filter(t => t.type === 'heading_open' && (t.tag === 'h2' || t.tag === 'h3') && t.map).map(t => t.map[0]);
  const out = [{ section: -1, text: lines.slice(0, starts[0] ?? lines.length).join('\n') }];
  starts.forEach((s, k) => out.push({ section: k, text: lines.slice(s, starts[k + 1] ?? lines.length).join('\n') }));
  return out;
}

export class Brain {
  constructor({ index, notes = null, similar = null, meaning = null, arms = '', inbox = null, handoffs = null, client = '', autoAccept = null } = {}) {
    if (!index) throw new Error('needs the passage index (brain-index.json, from build-brain.mjs --index)');
    this.indexPath = resolve(index);
    this.notesRoot = notes ? resolve(notes) : null;
    this.similarPath = similar ? resolve(similar) : null;
    this.meaning = meaning || (similar ? new Meaning({ file: meaningFile(similar) }) : null);   // search by meaning, where it was set up
    this.inbox = inbox ? resolve(inbox) : null;
    this.handoffs = handoffs ? resolve(handoffs) : null;
    this.arms = arms instanceof Set ? arms : parseArms(arms);
    this.client = String(client || '').replace(/[^\w.-]/g, '').slice(0, 40);
    this.autoAccept = autoAccept == null ? null : String(autoAccept).trim();
    if (this.autoAccept && (!validArmName(this.autoAccept) || this.autoAccept === 'Shared')) throw new Error('Invalid auto-accept arm name.');
    if (this.notesRoot && this.inbox) {
      const r = relative(this.notesRoot, this.inbox);
      if (r === '' || (!r.startsWith('..') && !isAbsolute(r))) throw new Error('the inbox must be outside the notes folder, so a proposal only joins your notes once you accept it');
    }
    this._key = null; this._similarKey = null; this._links = null; this._linksIn = new Map();
  }

  // ---- loading (again whenever the file changes, so an update's new index is picked up) ----
  // true when the index file changed since it was last read
  indexChanged() {
    try { const st = statSync(this.indexPath); return `${st.mtimeMs}:${st.size}` !== this._key; } catch { return false; }
  }
  loaded() { return Boolean(this._key); }

  load() {
    let st;
    try { st = statSync(this.indexPath); } catch { throw new Error(`there's no passage index at ${this.indexPath} yet. Build one with build-brain.mjs --index.`); }
    const key = `${st.mtimeMs}:${st.size}`;
    // while preload() reads the new one, the notes it had a moment ago still answer
    if (key === this._key || (this._key && this._preloading === key)) return this;
    const data = this._read();
    return this._take(data, key, noteRanker(this._rankable(data)));
  }

  // the changed index, read in slices so a server goes on answering; load() then has nothing left to do
  async preload() {
    if (this._preloading || !this.indexChanged()) return false;
    const st = statSync(this.indexPath), key = this._preloading = `${st.mtimeMs}:${st.size}`;
    try {
      if (this._key) await new Promise(r => setImmediate(r));   // the call that noticed it is answered first
      const data = this._read(), ranker = await noteRankerInSlices(this._rankable(data));
      this._take(data, key, ranker);
      this.meaning?.line(this.notes, this.passages);
      return true;
    } finally { this._preloading = null; }
  }

  _read() {
    const data = JSON.parse(readFileSync(this.indexPath, 'utf8'));
    if (data?.app !== 'second-brain-index' || data.version !== 1) throw new Error(`${this.indexPath} isn't a Second Brain passage index (version 1)`);
    return data;
  }
  _rankable({ notes, passages }) {
    const list = Array.isArray(notes) ? notes : [];
    return {
      notes: list, readable: i => Boolean(list[i] && this.shared(list[i].folder)),
      // a summary (section -2) is searched by its own words: not its heading or the labels every summary shares
      passages: (Array.isArray(passages) ? passages : []).map(p => ({ note: p.note, text: p.section === -2 ? String(p.text || '').replace(/\b(?:Decided|Still open):/g, ' ') : `${p.heading || ''}\n${p.text || ''}` })),
    };
  }
  _take(data, key, ranker) {
    this.owner = data.owner || '';
    this.built = data.built || 0;
    this.notes = Array.isArray(data.notes) ? data.notes : [];
    this.passages = Array.isArray(data.passages) ? data.passages : [];
    this.byNote = new Map();
    this.passages.forEach((p, k) => {
      if (!this.byNote.has(p.note)) this.byNote.set(p.note, []);
      this.byNote.get(p.note).push(k);
    });
    this.ranker = ranker;
    this.byPath = new Map(this.notes.map((n, i) => [n.path, i]));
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

  // ---- search: ranked by src/note-rank.js ----
  // The same search, with what the words mean counted too (scripts/meaning.mjs) when this computer has it. Words that already
  // found a note with all of them wait only a moment for it; otherwise it may take the time the model needs to load.
  async searchMeaning(args = {}) {
    const words = this.search(args);
    if (!words.ok || !this.meaning) return words;
    try {
      if (!this.meaning.line(this.notes, this.passages)) return words;
      const of = this.passages, near = await this.meaning.near(String(args.query || ''), { ms: words.sure ? 300 : 2500 });
      return near && of === this.passages ? this.search(args, near) : words;
    } catch { return words; }
  }

  search({ query = '', arm = '', after = null, before = null, limit = 5 } = {}, near = null) {
    const why = this.refusal();
    if (why) return { ok: false, error: why };
    if (arm && !this.shared(arm)) return { ok: false, error: `The ${String(arm).trim()} part of the Second Brain isn't shared with this assistant.` };
    this.load();
    if (!queryTerms(query).length) return { ok: false, error: "Give a few keywords to search for, such as 'wake word threshold'." };
    let start, end;
    try { start = dayMs(after, 'after'); end = dayMs(before, 'before'); } catch (e) { return { ok: false, error: e.message }; }
    if (end != null) end = new Date(end).setDate(new Date(end).getDate() + 1);
    const want = String(arm || '').trim().toLowerCase();
    const noteOk = i => {
      const n = this.notes[i];
      if (!n || !this.shared(n.folder)) return false;
      if (want && String(n.folder || '').toLowerCase() !== want) return false;
      if (end != null && (n.created || 0) >= end) return false;
      if (start != null && (n.updated || n.created || 0) < start) return false;
      return true;
    };
    const { terms, hits: worded, lean } = this.ranker.rank(query, noteOk), hits = near ? this.ranker.blend(worded, near, noteOk, lean) : worded;
    const cap = Math.max(1, Math.min(MAX_RESULTS, Number.parseInt(limit, 10) || 5));
    const results = [], perNote = new Map();
    for (const { p } of hits) {
      const passage = this.passages[p];
      if ((perNote.get(passage.note) || 0) >= PER_NOTE) continue;
      perNote.set(passage.note, (perNote.get(passage.note) || 0) + 1);
      const note = this.noteInfo(passage.note);
      results.push({
        note: note.title, arm: note.arm, last_changed: note.last_changed,
        section: redact(passage.heading || '') || '(opening)', text: redact(snippet(passage.text || '', rankMarks(terms))),
        path: note.path, section_index: passage.section,
      });
      if (results.length === cap) break;
    }
    const out = { ok: true, query: terms.map(t => t.label).join(' '), matches: hits.length, results };
    // not part of the answer: whether one note has every word asked for
    Object.defineProperty(out, 'sure', { value: worded[0]?.share === 1 });
    if (!results.length) out.note = 'Nothing in the Second Brain matched. Try other words, or fewer.';
    else { const typos = terms.filter(t => t.respelled); if (typos.length) out.note = `Also searched for ${typos.map(t => `"${t.respelled}" (no note has "${t.label}")`).join(' and ')}.`; }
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
  // The other names and the links written in note i, kept until its file changes: reading them all takes seconds, and every sync asks anew.
  linksIn(i) {
    const path = String(this.notes[i].path || '');
    let key = null;
    try { const st = this.notesRoot && lstatSync(resolve(this.notesRoot, ...path.split('/'))); if (st) key = `${st.mtimeMs}:${st.size}`; } catch { /* gone, so it has none */ }
    const known = this._linksIn.get(path);
    if (known && known.key === key) return known;
    const f = this.markdownOf(i), found = { names: [], wiki: [], files: [] };
    const al = f?.front.match(/^aliases?:[ \t]*(.*)((?:\n[ \t]*-.*)*)/mi);
    if (al) found.names = (al[1].trim() ? al[1].replace(/^\s*\[|\]\s*$/g, '').split(/,\s*/) : al[2].split('\n').map(l => l.replace(/^\s*-\s*/, ''))).map(a => a.replace(/^["']|["']$/g, ''));
    if (f) outsideCode(f.body, line => {
      for (const m of line.matchAll(/(?<!!)\[\[([^\]|#]+?)(?:#[^\]|]*?)?(?:\\?\|[^\]]*)?\]\]/g)) found.wiki.push(m[1]);
      for (const m of line.matchAll(/\]\(([^)\s]+\.(?:md|markdown))(?:#[^)]*)?\)/gi)) found.files.push(m[1]);
      return line;
    });
    // copied, or each short name would hold on to the whole note it was cut from; a file that is busy right now is read again next time
    const kept = { key, ...JSON.parse(JSON.stringify(found)) };
    if (f || key === null) this._linksIn.set(path, kept);
    return kept;
  }
  // reads the notes' links in slices, so a server goes on answering; links() then has little left to do
  async readLinks() {
    if (this._links || !this.notesRoot || !this.notes) return;
    const notes = this.notes;
    for (let i = 0, t = performance.now(); i < notes.length && notes === this.notes; i++) {
      this.linksIn(i);
      if (performance.now() - t > 15) { await new Promise(r => setImmediate(r)); t = performance.now(); }
    }
  }
  links() {
    if (this._links) return this._links;
    const keyed = new Map();
    const add = (k, i) => { k = String(k).trim().toLowerCase(); if (k && !keyed.has(k)) keyed.set(k, i); };
    const written = this.notes.map((n, i) => this.linksIn(i));
    this.notes.forEach((n, i) => {
      const stem = String(n.path).replace(/\.(md|markdown)$/i, '');
      add(stem, i); add(stem.split('/').pop(), i); add(n.title, i);
      written[i].names.forEach(a => add(a, i));
    });
    const out = this.notes.map(() => new Set()), back = this.notes.map(() => new Set());
    written.forEach(({ wiki, files }, i) => {
      for (const name of wiki) { const j = keyed.get(name.trim().toLowerCase()); if (j !== undefined && j !== i) out[i].add(j); }
      for (const file of files) {
        let target;
        try { target = posix.normalize(posix.join(posix.dirname(this.notes[i].path), decodeURIComponent(file))).replace(/\.(md|markdown)$/i, ''); } catch { continue; }
        const j = keyed.get(target.toLowerCase()) ?? keyed.get(file.replace(/%20/g, ' ').replace(/^\//, '').replace(/\.(md|markdown)$/i, '').toLowerCase());
        if (j !== undefined && j !== i) out[i].add(j);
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

  // ---- proposing a note ----
  propose({ text = '', title = '', via = '' } = {}, now = new Date()) {
    if (!this.inbox) return { ok: false, error: 'Proposing notes is switched off for this assistant (no inbox folder was given).' };
    const body = String(text || '').replace(/\r\n?/g, '\n').trim();
    const name = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 100).trim();
    if (!body) return { ok: false, error: "There's nothing to note." };
    if (body.length > NOTE_MAX) return { ok: false, error: `That's too long for one note (over ${NOTE_MAX.toLocaleString('en-US')} characters). Split it or shorten it.` };
    if (holdsSecret(`${name}\n${body}`)) return { ok: false, error: secretRefusal(`${name}\n${body}`) };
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
    const saved = { title: label, time: when, file: basename(file) };
    if (this.autoAccept && this.notesRoot) {
      try {
        const accepted = acceptInboxNote({ inbox: this.inbox, notesRoot: this.notesRoot, file: saved.file, arm: this.autoAccept, createArm: true });
        if (accepted.ok) {
          saved.file = basename(accepted.path);
          return { ok: true, saved, where: `Filed into the ${this.autoAccept} arm of the user's Second Brain.` };
        }
      } catch {}
    }
    return { ok: true, saved, where: "the user's Second Brain inbox. He reviews it on his PC before it joins his notes." };
  }

  // ---- attaching an image (png, jpg, webp, svg; <= 1 MB) to a proposed note in the inbox ----
  attachImage({ note = '', filename = '', data = '', caption = '', credit = '' } = {}) {
    if (!this.inbox) return { ok: false, error: 'Attaching images is switched off for this assistant (no inbox folder was given).' };
    const noteQuery = String(note || '').trim();
    const rawName = String(filename || '').trim();
    if (!noteQuery) return { ok: false, error: 'Specify which proposed note to attach the image to.' };
    if (!rawName) return { ok: false, error: 'Give a filename for the image.' };
    const cleanCaption = String(caption || '').replace(/[\r\n]+/g, ' ').replace(/[[\]]/g, '').trim();
    const cleanCredit = String(credit || '').replace(/[\r\n]+/g, ' ').trim();
    if (holdsSecret(`${cleanCaption}\n${cleanCredit}`)) return { ok: false, error: secretRefusal(`${cleanCaption}\n${cleanCredit}`) };

    let targetDir = this.inbox;
    let targetFile = resolveInboxNote(targetDir, noteQuery);
    if (!targetFile && this.notesRoot && this.autoAccept) {
      targetDir = join(this.notesRoot, this.autoAccept);
      targetFile = resolveInboxNote(targetDir, noteQuery);
    }
    if (!targetFile) return { ok: false, error: `No proposed note matching "${noteQuery}" was found in the inbox or auto-accept arm.` };

    const rawBase64 = String(data || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (!rawBase64 || rawBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(rawBase64)) {
      return { ok: false, error: 'Image data must be valid base64.' };
    }
    if (rawBase64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) {
      return { ok: false, error: 'Image is over the 1 MB limit.' };
    }
    let bytes = Buffer.from(rawBase64, 'base64');
    if (!bytes.length) return { ok: false, error: 'Image data is empty.' };
    if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, error: 'Image is over the 1 MB limit.' };

    const type = detectImageType(bytes);
    if (!type) return { ok: false, error: 'Unsupported image format. Only png, jpg, webp, and svg (verified by magic bytes) are allowed.' };

    if (type === 'svg') {
      const sanitized = sanitizeAttachedSvg(bytes.toString('utf8'));
      if (!sanitized) return { ok: false, error: 'The SVG image could not be sanitized.' };
      bytes = Buffer.from(sanitized, 'utf8');
      if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, error: 'Image is over the 1 MB limit.' };
    }

    const base = basename(rawName).replace(/\.[^.]+$/, '')
      .normalize('NFC')
      .replace(/[<>:"/\\|?*#^[\]\u0000-\u001f]+/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 80) || 'image';
    const attDir = join(targetDir, 'attachments');
    mkdirSync(attDir, { recursive: true });
    let storedName = `${base}.${type}`;
    if (existsSync(join(attDir, storedName))) {
      storedName = `${base}-${randomBytes(3).toString('hex')}.${type}`;
    }
    writeFileSync(join(attDir, storedName), bytes, { flag: 'wx' });

    const notePath = join(targetDir, targetFile);
    const mdImage = `![${cleanCaption}](attachments/${storedName})`;
    const addition = cleanCredit ? `\n\n${mdImage}\n\n*${cleanCredit}*\n` : `\n\n${mdImage}\n`;
    // in turn and in one piece: another assistant may be adding to this note right now, and half of it must never be read as all of it
    files.inTurn(notePath, () => files.saveWhole(notePath, files.patiently(() => readFileSync(notePath, 'utf8')).replace(/\r\n?/g, '\n').replace(/\n+$/, '') + addition));

    return { ok: true, note: targetFile, attachment: `attachments/${storedName}`, type, bytes: bytes.length };
  }

  // ---- handoffs: short summaries any assistant saves at the end of a chat, so the next one (any AI) can pick up ----
  // They are written straight to the handoffs folder (no review) and read back live, so they don't wait for an update.
  // One topic has one current handoff: a new one moves the older ones on it (and any it names in `replaces`) to the
  // Replaced folder, and hands their text back, so nothing that is still true gets lost. `keep`: a job's log, moves nothing.
  // ChatGPT's and Claude's programs save one after the other (inTurn): at the same moment each moved the other's away, and none was left.
  saveHandoff(handoff, now = new Date()) {
    if (!this.handoffs) return { ok: false, error: 'Handoffs are switched off for this assistant.' };
    mkdirSync(this.handoffs, { recursive: true });
    return inTurn(join(this.handoffs, 'handoffs'), () => this._saveHandoff(handoff, now));
  }
  _saveHandoff({ topic = '', summary = '', decided = '', still_open = '', next_steps = '', replaces = '', via = '', keep = false } = {}, now) {
    const clean = s => String(s || '').replace(/\r\n?/g, '\n').trim();
    const name = clean(topic).replace(/\s+/g, ' ').slice(0, 100).trim();
    const parts = { summary: clean(summary), decided: clean(decided), still_open: clean(still_open), next_steps: clean(next_steps) };
    if (!name || !parts.summary) return { ok: false, error: 'A handoff needs a topic and a summary.' };
    const all = [name, ...Object.values(parts)].join('\n');
    if (all.length > NOTE_MAX) return { ok: false, error: `That handoff is too long (over ${NOTE_MAX.toLocaleString('en-US')} characters). Keep it to the essentials.` };
    if (holdsSecret(all)) return { ok: false, error: secretRefusal(all) };
    const when = localIso(now);
    const source = String(via || this.client || 'mcp').replace(/[^\w.-]/g, '').slice(0, 40) || 'mcp';
    const safe = name.normalize('NFC').replace(/[<>:"/\\|?*#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[.,;: ]+$/, '') || 'handoff';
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
    const replaced = keep ? [] : this.replaceHandoffs([name, ...[replaces].flat().flatMap(t => String(t || '').split('\n'))], file);
    return { ok: true, saved: { topic: name, time: when, via: source }, ...(replaced.length ? { replaced, check: 'Yours is now the only current handoff on this. If something in the replaced text is still true and missing from yours, save yours again with it.' } : {}),
      ...(body.join('\n').length > HANDOFF_SHOWN ? { long: `The next assistant sees the first ${HANDOFF_SHOWN.toLocaleString('en-US')} characters, and the rest only when it asks for this one alone. Put what matters most first.` } : {}), where: "the user's Second Brain handoffs. Every assistant connected to his brain sees it with recent_handoffs." };
  }

  // Moves every current handoff on these topics out of the way, except `file`, and returns what they said, newest first.
  replaceHandoffs(topics, file) {
    const keys = new Set(topics.map(topicKey).filter(Boolean)), shown = new Set(), out = [];
    for (const f of readdirSync(this.handoffs).filter(f => /\.md$/i.test(f)).sort().reverse()) {
      const from = join(this.handoffs, f);
      if (from === file) continue;
      try {
        const raw = readFileSync(from, 'utf8'), front = raw.match(FRONT)?.[1] || '', title = field(front, 'title') || f;
        if (!keys.has(topicKey(title))) continue;
        mkdirSync(join(this.handoffs, REPLACED), { recursive: true });
        let to = join(this.handoffs, REPLACED, f);
        if (existsSync(to)) to = to.replace(/\.md$/i, ` ${randomBytes(3).toString('hex')}.md`);
        renameSync(from, to);
        // the newest on each topic whole, because whoever saves has to carry over what is still true; the rest by name: older ones on
        // the same topic were already taken up by it
        const key = topicKey(title);
        out.push({ topic: redact(title), time: field(front, 'created') || '', via: field(front, 'source') || '', ...(shown.has(key) ? {} : { text: redact(raw.replace(FRONT, '').trim()) }) });
        shown.add(key);
      } catch { /* open elsewhere or gone: it stays, and the newer one is listed first */ }
    }
    return out;
  }

  recentHandoffs({ limit = 5, query = '', days = 0, replaced = false } = {}, now = new Date()) {
    if (!this.handoffs) return { ok: false, error: 'Handoffs are switched off for this assistant.' };
    if (!existsSync(this.handoffs)) return { ok: true, handoffs: [] };
    const n = Math.min(Math.max(Number(limit) || 5, 1), 20);
    const terms = (String(query || '').toLowerCase().match(WORD) || []).filter(t => !STOPWORDS.has(t)).map(root);
    const since = days > 0 ? now.getTime() - days * 86_400_000 : 0;
    const out = [];
    const old = join(this.handoffs, REPLACED), list = d => readdirSync(d).filter(f => /\.md$/i.test(f)).map(f => [f, d]);
    const files = [...list(this.handoffs), ...(replaced && existsSync(old) ? list(old) : [])];
    for (const [f, folder] of files.sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))) {
      // without a query the newest few will do; with one, a better match may be further back
      if (!terms.length && out.length >= n) break;
      let raw; try { raw = readFileSync(join(folder, f), 'utf8'); } catch { continue; }
      const front = raw.match(FRONT)?.[1] || '';
      const created = field(front, 'created') || '';
      if (since && created && Date.parse(created) < since) break;
      const text = raw.replace(FRONT, '').trim();
      const lower = terms.length ? text.toLowerCase() : '', found = terms.map(t => Math.min(lower.split(t).length - 1, 3));
      if (terms.length && !found.some(Boolean)) continue;
      out.push({ found,  topic: redact(field(front, 'title') || f), time: created, via: field(front, 'source') || '', ...(folder === old ? { replaced: true } : {}), text: redact(text) });
    }
    // a rare query word counts for more than one every handoff has, saying it again counts a little, and then the
    // newest first (the sort keeps the date order), so a day of other work can't bury the right one
    const rare = terms.map((_, i) => Math.log(1 + out.length / (out.filter(h => h.found[i]).length || 1)));
    const score = h => h.found.reduce((sum, n, i) => sum + (n ? rare[i] * (1 + n / 10) : 0), 0);
    const asked = topicKey(query), exact = h => (asked && topicKey(h.topic) === asked ? 1 : 0);   // a query that is a topic brings that one
    out.sort((a, b) => exact(b) - exact(a) || score(b) - score(a));
    // asked for one, it comes whole: that is the way to the end of a long one
    return { ok: true, handoffs: out.slice(0, n).map(({ found, ...h }) => (n === 1 || h.text.length <= HANDOFF_SHOWN ? h
      : { ...h, text: h.text.slice(0, HANDOFF_SHOWN), cut: `only the first ${HANDOFF_SHOWN} of ${h.text.length} characters; for all of it, ask again with its topic as query and limit 1` })) };
  }
}

// "painting", "painted" and "paints" all look for "paint"
const root = w => { const cut = w.replace(/(ing|ed|s)$/, ''); return cut.length >= 4 && !/(ss|us|is)$/.test(w) ? cut : w; };
const REPLACED = 'Replaced', HANDOFF_SHOWN = 4000;
const topicKey = t => (String(t || '').toLowerCase().match(WORD) || []).join(' ');   // "Argon: calls" and "argon calls" are one topic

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

function resolveInboxNote(inbox, query) {
  const files = proposals(inbox);
  if (!files.length) return null;
  const q = String(query || '').trim();
  if (!q) return null;
  const cleanName = !/[\\/]|\.\./.test(q) ? q : '';
  if (cleanName) {
    const exact = files.find(f => f === cleanName || f === `${cleanName}.md`);
    if (exact) return exact;
  }
  const lower = q.toLowerCase();
  for (const f of files) {
    let raw; try { raw = readFileSync(join(inbox, f), 'utf8'); } catch { continue; }
    const front = raw.match(FRONT)?.[1] || '';
    const pid = field(front, 'proposal_id');
    const title = field(front, 'title');
    if ((pid && pid === q) || (title && title.toLowerCase() === lower)) return f;
  }
  return null;
}

function moveFileSafe(src, dest) {
  try {
    renameSync(src, dest);
  } catch (e) {
    if (e.code === 'EXDEV') {
      copyFileSync(src, dest);
      unlinkSync(src);
    } else throw e;
  }
}

/**
 * Accept a proposed note from the inbox into an arm of the notes folder,
 * moving any referenced attachments/<file> images with it.
 */
export function acceptInboxNote({ inbox, notesRoot, file, arm, createArm = false }) {
  if (!inbox || !notesRoot) return { ok: false, error: 'Inbox and notes folder are required.' };
  const noteName = String(file || '').trim();
  const armName = String(arm || '').trim();
  if (!noteName || /[\\/]|\.\./.test(noteName) || !/\.md$/i.test(noteName)) {
    return { ok: false, error: 'Invalid inbox note filename.' };
  }
  if (!validArmName(armName)) {
    return { ok: false, error: 'Invalid arm name.' };
  }
  const srcNote = join(resolve(inbox), noteName);
  if (!existsSync(srcNote)) return { ok: false, error: `Inbox note not found: ${noteName}` };

  const armDir = join(resolve(notesRoot), armName);
  if (armName === 'Shared') {
    return { ok: false, error: `No arm named ${armName} in the notes folder.` };
  }
  if (createArm && !existsSync(armDir)) mkdirSync(armDir, { recursive: true });
  // The page offers only existing arms and never the Shared copies.
  if (!existsSync(armDir) || !statSync(armDir).isDirectory()) {
    return { ok: false, error: `No arm named ${armName} in the notes folder.` };
  }
  let destNoteName = noteName;
  if (existsSync(join(armDir, destNoteName))) {
    destNoteName = noteName.replace(/\.md$/i, `-${randomBytes(3).toString('hex')}.md`);
  }
  const destNote = join(armDir, destNoteName);

  let text = readFileSync(srcNote, 'utf8').replace(/\r\n?/g, '\n');
  text = text.replace(/^(---\n[\s\S]*?^status:\s*)proposed(\s*$)/mi, '$1accepted$2');

  const inboxAttDir = join(resolve(inbox), 'attachments');
  const destAttDir = join(armDir, 'attachments');
  const movedAttachments = [];
  const movedFiles = [];
  const renames = new Map();

  const imgRe = /!\[([^\]]*)\]\(\s*(?:<attachments\/([^>]+)>|attachments\/([^\s)]+))(\s+"[^"]*")?\s*\)/g;
  text = text.replace(imgRe, (full, alt, brName, rawName, titlePart = '') => {
    let attName;
    try { attName = decodeURIComponent(brName || rawName || ''); } catch { return full; }
    if (!attName || /[\\/]|\.\./.test(attName)) return full;
    const srcAtt = join(inboxAttDir, attName);
    if (!existsSync(srcAtt)) return full;
    mkdirSync(destAttDir, { recursive: true });
    let destAttName = renames.get(attName);
    if (!destAttName) {
      destAttName = attName;
      if (existsSync(join(destAttDir, destAttName))) {
        const ext = extname(attName);
        const stem = ext ? attName.slice(0, -ext.length) : attName;
        destAttName = `${stem}-${randomBytes(3).toString('hex')}${ext}`;
      }
      const destAtt = join(destAttDir, destAttName);
      movedFiles.push({ src: srcAtt, dest: destAtt });
      moveFileSafe(srcAtt, destAtt);
      renames.set(attName, destAttName);
      movedAttachments.push(`attachments/${destAttName}`);
    }
    return `![${alt}](attachments/${destAttName}${titlePart})`;
  });

  let destFd;
  let destNoteCreated = false;
  try {
    destFd = openSync(destNote, 'wx');
    destNoteCreated = true;
    writeFileSync(destFd, text, 'utf8');
    closeSync(destFd);
    destFd = undefined;
    unlinkSync(srcNote);
  } catch (error) {
    if (destFd !== undefined) { try { closeSync(destFd); } catch {} }
    if (destNoteCreated) { try { unlinkSync(destNote); } catch {} }
    for (const { src, dest } of movedFiles.reverse()) {
      if (!existsSync(dest)) continue;
      try {
        mkdirSync(dirname(src), { recursive: true });
        if (existsSync(src)) unlinkSync(dest);
        else moveFileSafe(dest, src);
      } catch {}
    }
    throw error;
  }

  return {
    ok: true,
    path: relative(resolve(notesRoot), destNote).replace(/\\/g, '/'),
    attachments: movedAttachments,
  };
}
