#!/usr/bin/env node
// Finds passages and notes that mean the same thing in different words, with an embedding model running in
// Ollama on this computer. Reads the passage index the builder writes (--index) and writes similar.json,
// which the builder takes with --similar. Nothing leaves the computer.
//
//   node scripts/embed.mjs brain-index.json --out similar.json [--model nomic-embed-text]
//        [--ollama http://127.0.0.1:11434] [--cache embed-cache.json] [--pull]
//
// --pull downloads the model into Ollama if it isn't there yet (nomic-embed-text is about 274 MB).
// The cache keeps each passage's vector, so a later run only embeds new and changed passages.
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { cpus } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { fillMeaning, hasMeaningModel, meaningFile } from './meaning.mjs';

const TEXT_MAX = 2000;   // characters of each passage that are embedded: its question and the start of the answer
const MIN_TEXT = 120;    // shorter passages ("ok do that") say too little to match on
const PER_PASSAGE = 3, PER_NOTE = 5;
// How many get links: the best match has to be among the strongest quarter of all passages' best matches
// (half, for notes), and clearly above what unrelated text scores. Shares rather than fixed scores, because
// every model scores on its own scale.
const PASSAGE_SHARE = 0.25, NOTE_SHARE = 0.5;
const quantileOf = (values, q) => { const v = [...values].sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : Infinity; };

// ---- the neighbour search, split across threads ----
// Rows of unit vectors; for each row, the best few rows in other notes.
function topNeighbours(vecs, dims, owner, from, to, keep) {
  const n = owner.length, out = [];
  for (let i = from; i < to; i++) {
    const best = [];   // [score, j] kept sorted, best first
    const a = i * dims;
    for (let j = 0; j < n; j++) {
      if (owner[j] === owner[i]) continue;
      const b = j * dims;
      let dot = 0;
      for (let d = 0; d < dims; d++) dot += vecs[a + d] * vecs[b + d];
      if (best.length < keep || dot > best[best.length - 1][0]) {
        let k = best.length < keep ? best.length : keep - 1;
        if (best.length < keep) best.push(null);
        while (k > 0 && best[k - 1][0] < dot) { best[k] = best[k - 1]; k--; }
        best[k] = [dot, j];
      }
    }
    out.push(best);
  }
  return out;
}

if (!isMainThread) {
  const { buffer, dims, owner, from, to, keep } = workerData;
  parentPort.postMessage(topNeighbours(new Float32Array(buffer), dims, owner, from, to, keep));
}

async function neighbours(vecs, dims, owner, keep, threadCount = null) {
  const n = owner.length;
  const threads = threadCount ?? Math.max(1, Math.min(cpus().length - 1, 12, Math.ceil(n / 400)));
  if (threads === 1) return topNeighbours(vecs, dims, owner, 0, n, keep);
  const shared = new Float32Array(new SharedArrayBuffer(vecs.length * 4));
  shared.set(vecs);
  const step = Math.ceil(n / threads), parts = [];
  for (let from = 0; from < n; from += step) {
    parts.push(new Promise((done, fail) => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { buffer: shared.buffer, dims, owner, from, to: Math.min(n, from + step), keep } });
      w.once('message', done);
      w.once('error', fail);
    }));
  }
  return (await Promise.all(parts)).flat();
}

// How similar unrelated text usually is with this model: the mean of random pairs plus z standard deviations.
// (A mean and spread, not a high percentile: in a small vault the random sample is full of the real matches.)
function baseline(vecs, dims, owner, z, samples = 20000) {
  const n = owner.length, scores = [];
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let s = 0; s < samples * 3 && scores.length < samples; s++) {
    const i = Math.floor(rand() * n), j = Math.floor(rand() * n);
    if (owner[i] === owner[j]) continue;
    let dot = 0;
    for (let d = 0; d < dims; d++) dot += vecs[i * dims + d] * vecs[j * dims + d];
    scores.push(dot);
  }
  if (!scores.length) return 1;
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length);
  return mean + z * sd;
}

// ---- Ollama ----
async function ollama(base, path, body) {
  const r = await fetch(`${base}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { let why = ''; try { why = (await r.json()).error; } catch { /* not JSON */ } throw new Error(why || `Ollama answered ${r.status} to ${path}`); }
  return r;
}
const hasModel = (tags, model) => (tags.models || []).some(m => [m.name, m.model].some(n => n === model || n === `${model}:latest`));
async function pull(base, model, log) {
  log(`Downloading ${model} into Ollama (once)…`);
  const r = await ollama(base, '/api/pull', { model, stream: true });
  const utf8 = new TextDecoder();
  let rest = '', shown = -1;
  for await (const chunk of r.body) {
    rest += utf8.decode(chunk, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (m.error) throw new Error(m.error);
      const pct = m.total ? Math.floor(m.completed / m.total * 10) * 10 : -1;
      if (pct > shown) { shown = pct; log(`  ${pct}%`); }
    }
  }
}

// ---- vectors: int8 with a scale, as base64, about a kilobyte each ----
const pack = v => {
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  const scale = max / 127 || 1, buf = Buffer.alloc(4 + v.length);
  buf.writeFloatLE(scale, 0);
  v.forEach((x, k) => buf.writeInt8(Math.round(x / scale), 4 + k));
  return buf.toString('base64');
};
const unpack = s => { const buf = Buffer.from(s, 'base64'), scale = buf.readFloatLE(0), v = new Float32Array(buf.length - 4); for (let k = 0; k < v.length; k++) v[k] = buf.readInt8(4 + k) * scale; return v; };

export async function embedIndex({ index, model = 'nomic-embed-text', base = 'http://127.0.0.1:11434', cachePath = null, allowPull = false, log = console.log, threads = null }) {
  const tags = await (await ollama(base, '/api/tags')).json().catch(() => ({}));
  if (!hasModel(tags, model)) {
    if (!allowPull) throw new Error(`${model} isn't in Ollama. Run: ollama pull ${model}`);
    await pull(base, model, log);
  }
  // nomic's models are trained with a task prefix; "clustering" is the one for finding similar text
  const prefix = /nomic-embed/i.test(model) ? 'clustering: ' : '';
  const cache = cachePath && existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  const vectors = cache.model === model ? cache.vectors || {} : {};
  const items = [];
  index.passages.forEach((p, k) => {
    const text = `${p.heading ? p.heading + '\n' : ''}${p.text || ''}`.trim();
    if (text.length < MIN_TEXT) return;
    const input = prefix + text.slice(0, TEXT_MAX);
    items.push({ k, note: p.note, input, key: createHash('sha1').update(`${model}\n${input}`).digest('hex').slice(0, 20) });
  });
  const missing = items.filter(it => !vectors[it.key]);
  if (missing.length) log(`Embedding ${missing.length} of ${items.length} passages with ${model}…`);
  for (let at = 0, last = Date.now(); at < missing.length; at += 32) {
    const batch = missing.slice(at, at + 32);
    const { embeddings } = await (await ollama(base, '/api/embed', { model, input: batch.map(b => b.input), truncate: true })).json();
    batch.forEach((b, k) => { vectors[b.key] = pack(embeddings[k]); });
    if (Date.now() - last > 5000) { last = Date.now(); log(`  ${Math.min(missing.length, at + 32)} of ${missing.length}`); }
  }
  if (cachePath) {
    const kept = Object.fromEntries(items.map(it => [it.key, vectors[it.key]]));   // passages that no longer exist drop out
    writeFileSync(cachePath + '.tmp', JSON.stringify({ model, vectors: kept }));
    renameSync(cachePath + '.tmp', cachePath);
  }
  // unit vectors in one block
  const dims = unpack(vectors[items[0]?.key] || pack([0])).length;
  const vecs = new Float32Array(items.length * dims), owner = new Int32Array(items.length);
  items.forEach((it, r) => {
    const v = unpack(vectors[it.key]);
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dims; d++) vecs[r * dims + d] = v[d] / norm;
    owner[r] = it.note;
  });
  // passages: the best few in other notes, for the passages whose best match is among the strongest
  const near = await neighbours(vecs, dims, owner, PER_PASSAGE, threads);
  const cut = Math.max(baseline(vecs, dims, owner, 3), quantileOf(near.filter(b => b.length).map(b => b[0][0]), 1 - PASSAGE_SHARE));
  const passages = {};
  const pathOf = i => index.notes[i]?.path;
  items.forEach((it, r) => {
    const keep = near[r].filter(([s]) => s >= cut).map(([s, j]) => [pathOf(items[j].note), index.passages[items[j].k].section, Math.round(s * 100) / 100]);
    if (keep.length) passages[`${pathOf(it.note)}#${index.passages[it.k].section}`] = keep;
  });
  // notes: the mean of their passages
  const noteIds = [...new Set(items.map(it => it.note))];
  const nv = new Float32Array(noteIds.length * dims), slot = new Map(noteIds.map((n, k) => [n, k]));
  items.forEach((it, r) => { const o = slot.get(it.note) * dims; for (let d = 0; d < dims; d++) nv[o + d] += vecs[r * dims + d]; });
  for (let k = 0; k < noteIds.length; k++) {
    let norm = 0;
    for (let d = 0; d < dims; d++) norm += nv[k * dims + d] ** 2;
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dims; d++) nv[k * dims + d] /= norm;
  }
  const nOwner = Int32Array.from(noteIds.keys());
  const noteNear = await neighbours(nv, dims, nOwner, PER_NOTE, threads);
  const noteCut = Math.max(baseline(nv, dims, nOwner, 2.5), quantileOf(noteNear.filter(b => b.length).map(b => b[0][0]), 1 - NOTE_SHARE));
  const notes = {};
  noteIds.forEach((n, k) => {
    const keep = noteNear[k].filter(([s]) => s >= noteCut).map(([s, j]) => [pathOf(noteIds[j]), Math.round(s * 100) / 100]);
    if (keep.length) notes[pathOf(n)] = keep;
  });
  return { app: 'second-brain-similar', version: 1, model, built: Date.now(), dims, cutoff: Math.round(cut * 1000) / 1000, notes, passages };
}

async function main(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--out', '--model', '--ollama', '--cache'].includes(a)) opts[a.slice(2)] = argv[++i];
    else if (a === '--pull') opts.pull = true;
    else opts._.push(a);
  }
  if (!opts._[0] || !opts.out) { console.log('Usage: node scripts/embed.mjs brain-index.json --out similar.json [--model nomic-embed-text] [--ollama http://127.0.0.1:11434] [--cache embed-cache.json] [--pull]'); return 1; }
  try {
    const index = JSON.parse(readFileSync(resolve(opts._[0]), 'utf8'));
    if (index.app !== 'second-brain-index') throw new Error(`${opts._[0]} isn't a Second Brain index (build with --index)`);
    const t = Date.now();
    const result = await embedIndex({ index, model: opts.model || 'nomic-embed-text', base: (opts.ollama || 'http://127.0.0.1:11434').replace(/\/$/, ''), cachePath: opts.cache && resolve(opts.cache), allowPull: !!opts.pull });
    writeFileSync(resolve(opts.out), JSON.stringify(result));
    console.log(`${Object.keys(result.passages).length} passages and ${Object.keys(result.notes).length} notes have close matches elsewhere (${((Date.now() - t) / 1000).toFixed(1)} s) -> ${opts.out}`);
    // the vectors search by meaning needs, a minute's worth at a time (scripts/meaning.mjs); only where its model was set up
    const base = (opts.ollama || 'http://127.0.0.1:11434').replace(/\/$/, '');
    try { if (await hasMeaningModel({ base })) { const m = await fillMeaning({ index, file: meaningFile(opts.out), base }); if (m.made) console.log(`Search by meaning: ${m.made} passages read, ${m.left} left.`); } }
    catch (e) { console.log(`Search by meaning: ${e.message}`); }
    return 0;
  } catch (e) {
    console.error(`Error: ${e.cause?.code === 'ECONNREFUSED' ? 'Ollama isn\'t running. Start it, then run this again.' : e.message}`);
    return 1;
  }
}

if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(code => { process.exitCode = code; });
