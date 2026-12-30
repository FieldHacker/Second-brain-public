#!/usr/bin/env node
// Search by meaning: "dripping pipe beneath the basin" finds the note about the leak under the sink, though they share no
// word. A small embedding model in Ollama on this computer turns each passage into a vector, kept in a file; a search turns
// the question into one too and compares. Both run on the processor, never the graphics card, and Ollama drops the model
// again a few minutes after the last question. Nothing leaves this computer: only a local Ollama is ever asked.
//
//   node scripts/meaning.mjs brain-index.json --out meaning.json [--pull] [--minutes 30] [--threads 4]
//
// Only new and changed passages are done, so a later run takes seconds. scripts/embed.mjs also tops the file up after each
// sync. Without the model, the file or Ollama, search goes by words alone. Measure it with scripts/search-check.mjs --meaning.
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MEANING_MODEL = 'hf.co/CompendiumLabs/bge-base-en-v1.5-gguf:Q8_0';   // 118 MB, MIT license
const OLLAMA = 'http://127.0.0.1:11434', TEXT_MAX = 2000, ENOUGH = 0.95, QUESTION = 'Represent this sentence for searching relevant passages: ';
export const meaningFile = similar => join(dirname(resolve(similar)), 'meaning.json');

function localOnly(base) {
  const host = new URL(base).hostname;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new Error('search by meaning only asks an Ollama on this computer');
  return base.replace(/\/$/, '');
}
async function post(base, path, body, { fetchImpl = fetch, ms = 120_000 } = {}) {
  const r = await fetchImpl(`${localOnly(base)}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms), redirect: 'error' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Ollama answered ${r.status}`);
  return r.json();
}
const embed = async (input, { base = OLLAMA, model = MEANING_MODEL, keep = '10m', threads = 4, ...more } = {}) =>
  (await post(base, '/api/embed', { model, input, truncate: true, keep_alive: keep, options: { num_gpu: 0, num_thread: threads } }, more)).embeddings;

// a passage as the model reads it: its note's title and heading say what it is about
export const passageInput = (index, p) => `${index.notes[p.note]?.title || ''}\n${p.heading || ''}\n${p.text || ''}`.slice(0, TEXT_MAX);
const keyOf = text => createHash('sha1').update(text).digest('base64url').slice(0, 16);
// a unit vector in one byte a number
const pack = v => { const size = Math.hypot(...v) || 1; let max = 0; for (const x of v) max = Math.max(max, Math.abs(x)); const buf = Buffer.alloc(4 + v.length); buf.writeFloatLE(max / size / 127, 0); v.forEach((x, k) => buf.writeInt8(Math.round(x / (max || 1) * 127), 4 + k)); return buf.toString('base64'); };
const readVectors = (file, model) => { try { const d = JSON.parse(readFileSync(file, 'utf8')); return d?.app === 'second-brain-meaning' && d.model === model ? d.vectors : {}; } catch { return {}; } };

// Makes the vectors that are missing, for at most ms, and saves them. The rest wait for the next run.
export async function fillMeaning({ index, file, model = MEANING_MODEL, base = OLLAMA, ms = 60_000, threads = 4, fetchImpl = fetch, log = () => {} }) {
  const had = readVectors(file, model), kept = {}, missing = new Map(), stop = Date.now() + ms;
  for (const p of index.passages) {
    const input = passageInput(index, p), key = keyOf(input);
    if (had[key]) kept[key] = had[key]; else if (input.trim()) missing.set(key, input);
  }
  const todo = [...missing], save = () => { writeFileSync(`${file}.tmp`, JSON.stringify({ app: 'second-brain-meaning', model, vectors: kept })); renameSync(`${file}.tmp`, file); };
  let done = 0, said = Date.now();
  try {
    while (done < todo.length && Date.now() < stop) {
      const batch = todo.slice(done, done + 16), vectors = await embed(batch.map(b => b[1]), { base, model, threads, keep: '1m', fetchImpl });
      batch.forEach(([key], k) => { kept[key] = pack(vectors[k]); });
      done += batch.length;
      if (Date.now() - said > 10_000) { said = Date.now(); log(`  ${done} of ${todo.length}`); }
    }
  } finally { if (done || Object.keys(kept).length !== Object.keys(had).length) save(); }
  return { made: done, left: todo.length - done, all: Object.keys(kept).length };
}
export async function hasMeaningModel({ base = OLLAMA, model = MEANING_MODEL, fetchImpl = fetch } = {}) {
  try {
    const r = await fetchImpl(`${localOnly(base)}/api/tags`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    return ((await r.json()).models || []).some(m => [m.name, m.model].some(n => n?.toLowerCase() === model.toLowerCase()));
  } catch { return false; }
}

// The vectors, lined up with an index's passages, and the questions asked of them.
export class Meaning {
  constructor({ file, base = OLLAMA, model = MEANING_MODEL, fetchImpl = fetch }) { Object.assign(this, { file, base, model, fetchImpl, key: null, rows: null, quietUntil: 0, loading: 0, late: false, asked: new Map() }); }
  // again when the index or the file changed
  line(notes, passages) {
    let st; try { st = statSync(this.file); } catch { this.rows = null; this.key = null; return false; }
    const key = `${st.mtimeMs}:${st.size}`;
    if (key === this.key && passages === this.of) return Boolean(this.rows);
    const vectors = readVectors(this.file, this.model), first = Object.values(vectors)[0], index = { notes };
    this.key = key; this.of = passages; this.rows = null;
    if (!first) return false;
    const dims = Buffer.from(first, 'base64').length - 4, all = new Int8Array(passages.length * dims), scale = new Float32Array(passages.length);
    let have = 0;
    passages.forEach((p, k) => {
      const v = vectors[keyOf(passageInput(index, p))]; if (!v) return;
      const buf = Buffer.from(v, 'base64'); if (buf.length !== dims + 4) return;
      scale[k] = buf.readFloatLE(0); all.set(new Int8Array(buf.buffer, buf.byteOffset + 4, dims), k * dims); have++;
    });
    // half a file is worse than none: the notes without a vector lose to those with one (92 -> 85 of 100 at 57%, Dec 29, 2026)
    if (have < passages.length * ENOUGH) return false;
    this.rows = { all, scale, dims };
    return true;
  }
  // how close each passage is to the question, -2 where there is no vector yet; null when it can't be told in time
  async near(query, { ms = 2500 } = {}) {
    if (!this.rows || Date.now() < this.quietUntil) return null;
    const { all, scale, dims } = this.rows;
    const q = await this.vector(query, ms);
    if (!q || q.length !== dims || this.rows.all !== all) return null;
    const out = new Float32Array(scale.length);
    for (let p = 0, at = 0; p < out.length; p++, at += dims) {
      if (!scale[p]) { out[p] = -2; continue; }
      let dot = 0;
      for (let d = 0; d < dims; d++) dot += q[d] * all[at + d];
      out[p] = dot * scale[p];
    }
    return out;
  }
  // The model may still be loading (mostly a second, once 28 s): whoever asked stops waiting after ms and gets words alone,
  // and so does everyone after them, at once, until the model has answered.
  async vector(query, ms) {
    if (!this.asked.has(query)) {
      if (this.late && this.loading) return null;
      this.loading++;
      if (this.asked.size > 50) this.asked.delete(this.asked.keys().next().value);
      this.asked.set(query, embed([QUESTION + query], { base: this.base, model: this.model, fetchImpl: this.fetchImpl, ms: 90_000 })
        .then(([v]) => { const size = Math.hypot(...v) || 1; this.late = false; return Float32Array.from(v, x => x / size); })
        .catch(() => { this.asked.delete(query); this.quietUntil = Date.now() + 60_000; return null; })   // no Ollama: words alone for a minute
        .finally(() => { this.loading--; }));
    }
    let timer;
    const late = new Promise(done => { timer = setTimeout(() => { this.late = true; done(null); }, this.late ? 0 : ms); });
    try { return await Promise.race([this.asked.get(query), late]); } finally { clearTimeout(timer); }
  }
}

async function main(argv) {
  const o = { _: [] };
  for (let k = 0; k < argv.length; k++) { if (argv[k] === '--pull') o.pull = true; else if (/^--(out|minutes|threads|ollama)$/.test(argv[k])) o[argv[k].slice(2)] = argv[++k]; else o._.push(argv[k]); }
  if (!o._[0] || !o.out) throw new Error('Usage: node scripts/meaning.mjs brain-index.json --out meaning.json [--pull] [--minutes 30] [--threads 4]');
  const base = localOnly(o.ollama || OLLAMA), index = JSON.parse(readFileSync(resolve(o._[0]), 'utf8'));
  if (index.app !== 'second-brain-index') throw new Error(`${o._[0]} isn't a Second Brain index (build with --index)`);
  if (!await hasMeaningModel({ base })) {
    if (!o.pull) throw new Error(`The model isn't in Ollama, or Ollama isn't running. --pull downloads it (118 MB).`);
    console.log('Downloading the model into Ollama (118 MB, once)…');
    await post(base, '/api/pull', { model: MEANING_MODEL, stream: false }, { ms: 20 * 60_000 });
  }
  const t = Date.now(), r = await fillMeaning({ index, file: resolve(o.out), base, ms: (Number(o.minutes) || 30) * 60_000, threads: Number(o.threads) || 4, log: console.log });
  console.log(`${r.made} passages read in ${Math.round((Date.now() - t) / 1000)} s, ${r.left} left, ${r.all} in all -> ${o.out}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch(e => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
