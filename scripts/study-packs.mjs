// Study packs: every lecture recording in the notes (an Apple Notes recording with its transcript) gets a study pack
// beside it, made by the local model through Ollama, so it is free and stays on the PC: a summary, what the teacher
// stressed, key terms, likely quiz questions with answers, and flashcards (Front::Back lines). One note can hold several
// recordings ("Nervous System Day 1.m4a" and "Day 2"); each gets its own pack, newest first. A pack is remade when its
// transcript changes, unless the user edited the pack (pack_hash). upcoming.mjs runs this after reading new notes.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { plainMath, parseModelJson, FORMULA_STYLE } from './plain-math.mjs';

const CHUNK = 12_000, MIN_TRANSCRIPT = 1_500, NUM_CTX = 8192;
const hash = s => createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const yaml = s => JSON.stringify(String(s ?? ''));
const bodyOf = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const frontmatter = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); const fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].replace(/^"(.*)"$/, '$1'); }
  return fm;
};

// Extract [!handwriting] blocks and typed lines outside transcripts from a note body.
export function handwritingOf(text) {
  const lines = bodyOf(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*>\s*)?\[!handwriting\]\s*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const isQuote = Boolean(m[1]);
    const buf = [];
    if (m[2].trim()) buf.push(m[2].trim());
    while (i + 1 < lines.length) {
      const next = lines[i + 1];
      if (isQuote) {
        if (!/^\s*>/.test(next)) break;
        if (/^\s*>\s*\[!(?:recording|handwriting)\]/i.test(next)) break;
        const inner = next.replace(/^\s*>\s?/, '').trim();
        if (inner) buf.push(inner);
        i++;
      } else {
        if (!next.trim() || /^#{1,6}\s/.test(next) || /^\s*>?\s*\[!(?:recording|handwriting)\]/i.test(next) || /^Part of \[\[[^\]]*\]\]\.\s*$/.test(next.trim())) break;
        buf.push(next.trim());
        i++;
      }
    }
    if (buf.length) out.push(buf.join('\n'));
  }
  return out;
}

// The user's own marks outside the transcript: [!handwriting] text and typed lines.
export function scribblesOf(text) {
  const lines = bodyOf(text).replace(/\r\n?/g, '\n').split('\n');
  const handwriting = [];
  const typed = [];
  let inTranscript = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^> \[!recording\]/i.test(line)) { inTranscript = false; continue; }
    const hw = /^(\s*>\s*)?\[!handwriting\]\s*(.*)$/i.exec(line);
    if (hw) {
      inTranscript = false;
      const isQuote = Boolean(hw[1]);
      const buf = [];
      if (hw[2].trim()) buf.push(hw[2].trim());
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (isQuote) {
          if (!/^\s*>/.test(next) || /^\s*>\s*\[!(?:recording|handwriting)\]/i.test(next)) break;
          const inner = next.replace(/^\s*>\s?/, '').trim();
          if (inner) buf.push(inner);
          i++;
        } else {
          if (!next.trim() || /^#{1,6}\s/.test(next) || /^\s*>?\s*\[!(?:recording|handwriting)\]/i.test(next) || /^Part of \[\[[^\]]*\]\]\.\s*$/.test(next.trim())) break;
          buf.push(next.trim());
          i++;
        }
      }
      if (buf.length) handwriting.push(buf.join('\n'));
      continue;
    }
    if (/^#{2,4} Transcript(?: of .*)?$/i.test(line)) { inTranscript = true; continue; }
    if (inTranscript) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^# /.test(trimmed)) continue;
    if (/^Part of \[\[[^\]]*\]\]\.\s*$/.test(trimmed)) continue;
    if (/^> (?:No transcript yet\.?|\[!drawing\].*)$/.test(trimmed)) continue;   // the Notes sync's own words
    typed.push(trimmed);
  }
  const all = [...handwriting, ...typed].join('\n').trim();
  return { handwriting, typed, all };
}

// The recordings in one note: [{ name, minutes, transcript }], in the order they appear.
export function recordings(text) {
  const body = bodyOf(text), out = [];
  const marks = [...body.matchAll(/^> \[!recording\] (.+?)(?:, (\d+) min recording)?\s*$/gm)];
  marks.forEach((m, i) => {
    const part = body.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : body.length);
    const t = /^#{2,4} Transcript of .*$/m.exec(part);
    const transcript = (t ? part.slice(t.index + t[0].length) : part).trim();
    out.push({ name: m[1].trim(), minutes: m[2] ? +m[2] : null, transcript });
  });
  return out;
}

export const packTitle = name => name.replace(/\.(m4a|mp3|wav|aac|caf|mp4|mov)$/i, '').replace(/[\\/:*?"<>|]+/g, ' ').trim();

// Notes with recordings changed in the last `days` days, newest first.
export function lectureNotes(vault, { now = new Date(), days = 30 } = {}) {
  const out = [], cutoff = +now - days * 864e5;
  const walk = dir => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'Canvas') walk(p); continue; }
      if (!/\.md$/i.test(e.name) || / - Study pack\.md$/i.test(e.name)) continue;
      let st; try { st = statSync(p); } catch { continue; }
      if (st.mtimeMs < cutoff) continue;
      let text; try { text = readFileSync(p, 'utf8'); } catch { continue; }
      if (!/^> \[!recording\]/m.test(text)) continue;
      out.push({ path: p, rel: relative(vault, p).split(sep).join('/'), mtimeMs: st.mtimeMs, text });
    }
  };
  walk(vault);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// Split a transcript into pieces of about `size` characters, at paragraph ends.
export function chunks(text, size = CHUNK) {
  const out = []; let cur = '';
  for (const para of text.split(/\n\s*\n/)) {
    if (cur && cur.length + para.length > size) { out.push(cur); cur = ''; }
    cur += (cur ? '\n\n' : '') + para;
    while (cur.length > size * 1.5) { out.push(cur.slice(0, size)); cur = cur.slice(size); }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const STRINGS = { type: 'array', items: { type: 'string' } };
const PAIR = (a, b) => ({ type: 'array', items: { type: 'object', properties: { [a]: { type: 'string' }, [b]: { type: 'string' } }, required: [a, b] } });
const MAP_SCHEMA = { type: 'object', properties: { points: STRINGS, terms: PAIR('term', 'definition'), stressed: STRINGS }, required: ['points', 'terms', 'stressed'] };
const REDUCE_SCHEMA = { type: 'object', properties: { summary: STRINGS, questions: PAIR('question', 'answer') }, required: ['summary', 'questions'] };
const REDUCE_SCHEMA_WITH_SHEET = { type: 'object', properties: { lastMinute: STRINGS, summary: STRINGS, questions: PAIR('question', 'answer') }, required: ['lastMinute', 'summary', 'questions'] };

async function ask({ ollama, model, fetchImpl, content, schema }) {
  const res = await fetchImpl(`${ollama.replace(/\/$/, '')}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(300_000),
    body: JSON.stringify({ model, stream: false, think: false, format: schema, options: { temperature: 0, num_ctx: NUM_CTX }, messages: [{ role: 'user', content }] }),
  });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  const data = await res.json();
  try { return parseModelJson(data?.message?.content || '{}'); } catch { return {}; }
}

const clean = s => plainMath(s || '').replace(/\s+/g, ' ').trim();
export function mapPrompt({ course, title, part, i, n, marks = '' }) {
  return [
    `Below is part ${i} of ${n} of the transcript of a lecture recording from the user's ${course || 'class'} ("${title}").`,
    'The transcript is automatic and noisy, with student chatter: ignore anything off topic.',
    ...(marks ? ['', 'the user\'s own notes and scribbles from this class (his marks of what matters — weigh these topics first):', marks, ''] : []),
    'Return "points": the key ideas taught in this part, each one clear sentence a student could study from (up to 10);',
    '"terms": important terms, each with a short, accurate definition as the teacher explained it (up to 12);',
    'and "stressed": what the teacher stressed, or said would be on a quiz or test, in a few words each (empty if nothing).',
    FORMULA_STYLE,
    '', '---', part,
  ].join('\n');
}
export function reducePrompt({ course, title, points, terms, stressed, marks = '' }) {
  return [
    `These notes come from a lecture recording in the user's ${course || 'class'} ("${title}").`,
    ...(marks ? ['', 'the user\'s own notes and scribbles from this class (his marks of what matters — weigh these topics first):', marks] : []),
    '', 'Key ideas:', ...points.map(p => `- ${p}`),
    '', 'Terms:', ...terms.map(t => `- ${t.term}: ${t.definition}`),
    '', 'The teacher stressed:', ...(stressed.length ? stressed.map(s => `- ${s}`) : ['- (nothing in particular)']),
    ...(marks ? ['', 'Write "lastMinute": 3 to 6 short bullets for a last-minute review sheet focusing first on what the user scribbled or marked;'] : ['']),
    'Write "summary": 6 to 10 points that cover the lecture in order, one or two sentences each; and "questions": 8 to 12 likely quiz',
    `questions mixing recall and understanding, each with a short correct "answer" taken from these notes. Favor ${marks ? 'what the user marked and ' : ''}what the teacher stressed.`,
    FORMULA_STYLE,
  ].join('\n');
}

// Read one recording's transcript in pieces, then pull it together. Null when it's too short to be a lecture.
export async function makePack({ transcript, title, course, marks = '', ollama, model, fetchImpl = fetch }) {
  if (transcript.length < MIN_TRANSCRIPT) return null;
  const parts = chunks(transcript), points = [], terms = new Map(), stressed = new Map();
  for (const [i, part] of parts.entries()) {
    const r = await ask({ ollama, model, fetchImpl, schema: MAP_SCHEMA, content: mapPrompt({ course, title, part, i: i + 1, n: parts.length, marks }) });
    for (const p of r.points || []) if (clean(p)) points.push(clean(p));
    for (const t of r.terms || []) { const k = clean(t?.term).toLowerCase(); if (k && clean(t.definition) && !terms.has(k)) terms.set(k, { term: clean(t.term), definition: clean(t.definition) }); }
    for (const s of r.stressed || []) { const k = clean(s).toLowerCase(); if (k && !stressed.has(k)) stressed.set(k, clean(s)); }
  }
  const pack = { points: points.slice(0, 80), terms: [...terms.values()].slice(0, 60), stressed: [...stressed.values()].slice(0, 30) };
  const r = await ask({ ollama, model, fetchImpl, schema: marks ? REDUCE_SCHEMA_WITH_SHEET : REDUCE_SCHEMA, content: reducePrompt({ course, title, ...pack, marks }) });
  return {
    ...(marks ? { lastMinute: (r.lastMinute || []).map(clean).filter(Boolean) } : {}),
    summary: (r.summary || []).map(clean).filter(Boolean),
    questions: (r.questions || []).filter(q => clean(q?.question) && clean(q?.answer)).map(q => ({ question: clean(q.question), answer: clean(q.answer) })),
    stressed: pack.stressed, terms: pack.terms,
  };
}

export function renderPack({ pack, title, recording, minutes, sourceRel, course, model, coming = [], today }) {
  const link = `[[${sourceRel.split('/').pop().replace(/\.md$/, '')}]]`;
  const body = [
    `# ${title}: study pack`, '',
    `From the recording "${recording}"${minutes ? ` (${minutes} min)` : ''} in ${link}. Made on your PC by ${model}, so check the recording if something looks off.`, '',
    ...(pack.lastMinute?.length ? ['## Last-minute sheet', '', ...pack.lastMinute.map(s => `- ${s}`), ''] : []),
    ...(coming.length ? ['## Coming up', '', ...coming.map(i => `- **${i.when}**: ${i.title}`), ''] : []),
    '## Summary', '', ...pack.summary.map(s => `- ${s}`), '',
    ...(pack.stressed.length ? ['## What the teacher stressed', '', ...pack.stressed.map(s => `- ${s}`), ''] : []),
    '## Key terms', '', ...pack.terms.map(t => `- **${t.term}**: ${t.definition}`), '',
    '## Likely quiz questions', '', ...pack.questions.flatMap((q, i) => [`${i + 1}. ${q.question}`, `   *Answer:* ${q.answer}`]), '',
    '## Flashcards', '', ...pack.terms.map(t => `${t.term.replace(/::/g, ':')}::${t.definition.replace(/::/g, ':')}`), '',
  ].join('\n');
  const fm = ['---', 'source: study-pack', 'type: study-pack', `course: ${yaml(course)}`, `recording: ${yaml(recording)}`, `from: ${yaml(link)}`,
    `created: ${today}`, 'tags: [study-pack]', `pack_hash: ${hash(body)}`, '---'].join('\n');
  return `${fm}\n${body}`;
}

// Where a recording's pack goes: beside the note, under the recording's name. Apple calls many of them "New Recording",
// so when that name holds another note's pack, this one adds its note's name; a second of one name in a note gets "(2)".
function packPath(note, rec, title, nth) {
  const dir = dirname(note.path), stem = note.rel.split('/').pop().replace(/\.md$/i, '');
  const base = nth > 1 ? `${title} (${nth})` : title;
  const paths = [base, `${base} (${stem})`].map(n => join(dir, `${n} - Study pack.md`));
  const quoted = s => yaml(s).slice(1, -1);   // as frontmatter() reads it back
  const owner = path => {
    if (!existsSync(path)) return 'free';
    const fm = frontmatter(readFileSync(path, 'utf8')), from = /^\[\[(.+)\]\]$/.exec(fm.from || '')?.[1];
    if (fm.source !== 'study-pack' || !from) return 'ours';   // not a pack to move aside for: the edit check decides
    if (from === quoted(stem)) return fm.recording === quoted(rec.name) ? 'ours' : 'theirs';
    return existsSync(join(dir, `${from}.md`)) ? 'theirs' : 'ours';   // left by a note since renamed
  };
  const owners = paths.map(owner);
  // the one already made under the longer name stays there, even if the shorter name has come free
  return owners[1] === 'ours' && owners[0] !== 'ours' ? paths[1] : paths[owners[0] === 'theirs' ? 1 : 0];
}

// The pack already made for this note's recording, or null: never another note's, though many share a name.
export function findPack(notePath, noteRel, rec, nth) {
  const path = packPath({ path: notePath, rel: noteRel }, rec, packTitle(rec.name), nth);
  if (!existsSync(path)) return null;
  const fm = frontmatter(readFileSync(path, 'utf8')), quoted = s => yaml(s).slice(1, -1);
  const stem = noteRel.split('/').pop().replace(/\.md$/i, '');
  return fm.source === 'study-pack' && fm.from === `[[${quoted(stem)}]]` && fm.recording === quoted(rec.name) ? path : null;
}

// Make packs for recordings that have none or whose transcript changed, newest first, at most `max` per run.
// store.packs remembers each recording's transcript hash. Returns the paths written.
export async function makeStudyPacks(vault, store, { ollama, model, now = new Date(), fetchImpl = fetch, log = () => {}, max = 3, days = 30, comingUp = () => [] } = {}) {
  store.packs ||= {};
  const written = [];
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  for (const note of lectureNotes(vault, { now, days })) {
    const fm = frontmatter(note.text);
    if (/study-pack|hub/.test(fm.source || '') || /\bhub\b/.test(fm.tags || '')) continue;
    const course = fm.course || note.rel.split('/').slice(-2, -1)[0] || '';
    const marks = scribblesOf(note.text).all;
    const count = {};
    const recs = recordings(note.text).map(r => ({ ...r, nth: count[r.name] = (count[r.name] || 0) + 1 }));
    for (const rec of recs.reverse()) {
      if (written.length >= max) return written;
      const key = `${note.rel}#${rec.name}${rec.nth > 1 ? `#${rec.nth}` : ''}`, h = hash(marks ? `${rec.transcript}\n---MARKS---\n${marks}` : rec.transcript);
      if (store.packs[key] === h) continue;
      const title = packTitle(rec.name), out = packPath(note, rec, title, rec.nth);
      const keptEdit = () => {   // never overwrite a note of the user's, or a pack he edited
        if (!existsSync(out)) return false;
        const cur = readFileSync(out, 'utf8'), cfm = frontmatter(cur);
        if (cfm.source === 'study-pack' && cfm.pack_hash === hash(bodyOf(cur))) return false;
        log(`kept your edited ${relative(vault, out)}`); store.packs[key] = h;
        return true;
      };
      if (keptEdit()) continue;
      const pack = await makePack({ transcript: rec.transcript, title, course, marks, ollama, model, fetchImpl });
      store.packs[key] = h;
      if (!pack || !pack.summary.length) continue;
      if (keptEdit()) continue;   // again: he may have written in it while the model worked
      writeFileSync(out, renderPack({ pack, title, recording: rec.name, minutes: rec.minutes, sourceRel: note.rel, course, model, coming: comingUp(note.rel), today: ymd(now) }));
      written.push(out);
      log(`study pack: ${relative(vault, out).split(sep).join('/')}`);
    }
  }
  return written;
}
