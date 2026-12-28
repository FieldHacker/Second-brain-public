// Study packs: every lecture recording in the notes (an Apple Notes recording with its transcript) gets a study pack
// beside it, made by the local model through Ollama, so it is free and stays on the PC: a summary, what the teacher
// stressed, key terms, likely quiz questions with answers, and flashcards (Front::Back lines). One note can hold several
// recordings ("Nervous System Day 1.m4a" and "Day 2"); each gets its own pack, newest first. A pack is remade when its
// transcript changes, unless the user edited the pack (pack_hash). upcoming.mjs runs this after reading new notes.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const CHUNK = 12_000, MIN_TRANSCRIPT = 1_500, NUM_CTX = 8192;
const hash = s => createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const yaml = s => JSON.stringify(String(s ?? ''));
const bodyOf = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const frontmatter = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); const fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].replace(/^"(.*)"$/, '$1'); }
  return fm;
};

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

async function ask({ ollama, model, fetchImpl, content, schema }) {
  const res = await fetchImpl(`${ollama.replace(/\/$/, '')}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(300_000),
    body: JSON.stringify({ model, stream: false, think: false, format: schema, options: { temperature: 0, num_ctx: NUM_CTX }, messages: [{ role: 'user', content }] }),
  });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  const data = await res.json();
  try { return JSON.parse(data?.message?.content || '{}'); } catch { return {}; }
}

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
export function mapPrompt({ course, title, part, i, n }) {
  return [
    `Below is part ${i} of ${n} of the transcript of a lecture recording from the user's ${course || 'class'} ("${title}").`,
    'The transcript is automatic and noisy, with student chatter: ignore anything off topic.',
    'Return "points": the key ideas taught in this part, each one clear sentence a student could study from (up to 10);',
    '"terms": important terms, each with a short, accurate definition as the teacher explained it (up to 12);',
    'and "stressed": what the teacher stressed, or said would be on a quiz or test, in a few words each (empty if nothing).',
    '', '---', part,
  ].join('\n');
}
export function reducePrompt({ course, title, points, terms, stressed }) {
  return [
    `These notes come from a lecture recording in the user's ${course || 'class'} ("${title}").`,
    '', 'Key ideas:', ...points.map(p => `- ${p}`),
    '', 'Terms:', ...terms.map(t => `- ${t.term}: ${t.definition}`),
    '', 'The teacher stressed:', ...(stressed.length ? stressed.map(s => `- ${s}`) : ['- (nothing in particular)']),
    '', 'Write "summary": 6 to 10 points that cover the lecture in order, one or two sentences each; and "questions": 8 to 12 likely quiz',
    'questions mixing recall and understanding, each with a short correct "answer" taken from these notes. Favor what the teacher stressed.',
  ].join('\n');
}

// Read one recording's transcript in pieces, then pull it together. Null when it's too short to be a lecture.
export async function makePack({ transcript, title, course, ollama, model, fetchImpl = fetch }) {
  if (transcript.length < MIN_TRANSCRIPT) return null;
  const parts = chunks(transcript), points = [], terms = new Map(), stressed = new Map();
  for (const [i, part] of parts.entries()) {
    const r = await ask({ ollama, model, fetchImpl, schema: MAP_SCHEMA, content: mapPrompt({ course, title, part, i: i + 1, n: parts.length }) });
    for (const p of r.points || []) if (clean(p)) points.push(clean(p));
    for (const t of r.terms || []) { const k = clean(t?.term).toLowerCase(); if (k && clean(t.definition) && !terms.has(k)) terms.set(k, { term: clean(t.term), definition: clean(t.definition) }); }
    for (const s of r.stressed || []) { const k = clean(s).toLowerCase(); if (k && !stressed.has(k)) stressed.set(k, clean(s)); }
  }
  const pack = { points: points.slice(0, 80), terms: [...terms.values()].slice(0, 60), stressed: [...stressed.values()].slice(0, 30) };
  const r = await ask({ ollama, model, fetchImpl, schema: REDUCE_SCHEMA, content: reducePrompt({ course, title, ...pack }) });
  return { summary: (r.summary || []).map(clean).filter(Boolean), questions: (r.questions || []).filter(q => clean(q?.question) && clean(q?.answer)).map(q => ({ question: clean(q.question), answer: clean(q.answer) })),
    stressed: pack.stressed, terms: pack.terms };
}

export function renderPack({ pack, title, recording, minutes, sourceRel, course, model, coming = [], today }) {
  const link = `[[${sourceRel.split('/').pop().replace(/\.md$/, '')}]]`;
  const body = [
    `# ${title}: study pack`, '',
    `From the recording "${recording}"${minutes ? ` (${minutes} min)` : ''} in ${link}. Made on your PC by ${model}, so check the recording if something looks off.`, '',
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
    for (const rec of recordings(note.text).reverse()) {
      if (written.length >= max) return written;
      const key = `${note.rel}#${rec.name}`, h = hash(rec.transcript);
      if (store.packs[key] === h) continue;
      const title = packTitle(rec.name), out = join(dirname(note.path), `${title} - Study pack.md`);
      if (existsSync(out)) {   // never overwrite a note of the user's, or a pack he edited
        const cur = readFileSync(out, 'utf8'), cfm = frontmatter(cur);
        if (cfm.source !== 'study-pack' || cfm.pack_hash !== hash(bodyOf(cur))) { log(`kept your edited ${relative(vault, out)}`); store.packs[key] = h; continue; }
      }
      const pack = await makePack({ transcript: rec.transcript, title, course, ollama, model, fetchImpl });
      store.packs[key] = h;
      if (!pack || !pack.summary.length) continue;
      writeFileSync(out, renderPack({ pack, title, recording: rec.name, minutes: rec.minutes, sourceRel: note.rel, course, model, coming: comingUp(note.rel), today: ymd(now) }));
      written.push(out);
      log(`study pack: ${relative(vault, out).split(sep).join('/')}`);
    }
  }
  return written;
}
