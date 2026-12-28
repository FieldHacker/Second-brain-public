#!/usr/bin/env node
// Turns a ChatGPT data export into Markdown notes for Second Brain: one note per chat, the thread
// you actually ended up with (edits and regenerations are stored as branches), and each of your
// prompts as a section, so in the galaxy every prompt becomes a planet.
//
//   node scripts/import-chatgpt.mjs <export .zip, folder or conversations.json> --out <notes folder>
//        [--owner "Your name"] [--topics topics.json] [--tz America/New_York] [--no-related] [--dry-run]
//
// The export zip can be read as it is; there's no need to extract it. --tz is the time zone that decides
// which day each prompt counts toward in a note's activity line (default: this computer's).
//
// --topics is a JSON object from chat ID to a folder name; new notes go in that folder (each
// top-level folder becomes an arm of the galaxy), everything else in Chats/.
//
// Rerunning it on a newer export updates the same notes by chat ID. It never deletes a note, and it
// leaves alone any note you have edited since it was written.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, openSync, readSync, closeSync } from 'node:fs';
import { join, resolve, relative, sep, isAbsolute, basename, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync, constants as zlibConstants } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const DEFAULT_FOLDER = 'Chats';

// ---- reading the export ----

// ---- the export zip, read in place ----
// Only the zip's directory is read up front; each file is read when it's needed, so an export full of
// photos doesn't have to fit in memory. Handles ZIP64, which exports over 4 GB use.
export function openZip(path) {
  const fd = openSync(path, 'r');
  const size = statSync(path).size;
  const read = (pos, len) => {
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) { const n = readSync(fd, buf, got, len - got, pos + got); if (!n) break; got += n; }
    return buf.subarray(0, got);
  };
  const fail = why => { closeSync(fd); throw new Error(`${path}: ${why}`); };
  const tail = read(size - Math.min(size, 65_557), Math.min(size, 65_557));
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) fail("isn't a zip file");
  let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) fail("can't find this zip's directory");
    const rec = read(Number(tail.readBigUInt64LE(loc + 8)), 56);
    if (rec.length < 56 || rec.readUInt32LE(0) !== 0x06064b50) fail("can't read this zip's directory");
    count = Number(rec.readBigUInt64LE(32)); cdSize = Number(rec.readBigUInt64LE(40)); cdOffset = Number(rec.readBigUInt64LE(48));
  }
  if (cdOffset + cdSize > size) fail('the file is cut short (did the download finish?)');
  const cd = read(cdOffset, cdSize), entries = new Map();
  for (let p = 0, k = 0; k < count && p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50; k++) {
    const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    const entry = { method: cd.readUInt16LE(p + 10), encrypted: cd.readUInt16LE(p + 8) & 1, comp: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), local: cd.readUInt32LE(p + 42) };
    // ZIP64 keeps the sizes and offset that didn't fit in extra field 1, in this order
    for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end; e += 4 + cd.readUInt16LE(e + 2)) {
      if (cd.readUInt16LE(e) !== 1) continue;
      let q = e + 4;
      for (const key of ['size', 'comp', 'local']) if (entry[key] === 0xffffffff && q + 8 <= end) { entry[key] = Number(cd.readBigUInt64LE(q)); q += 8; }
    }
    if (!name.endsWith('/')) entries.set(name, entry);
    p += 46 + nameLen + extraLen + cd.readUInt16LE(p + 32);
  }
  let byBase = null;
  return {
    path, entries,
    // an export sometimes sits one folder down inside the zip, so files are also found by their bare name
    find(base) {
      if (entries.has(base)) return base;
      if (!byBase) { byBase = new Map(); for (const name of entries.keys()) { const b = name.split('/').pop(); if (!byBase.has(b)) byBase.set(b, name); } }
      return byBase.get(base) ?? null;
    },
    read(name, max = 0x1fffffe8) {
      const e = entries.get(name);
      if (!e || e.encrypted || e.size > max) return null;
      const head = read(e.local, 30);
      if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) return null;
      const data = read(e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.comp);
      if (e.method === 0) return data;
      return e.method === 8 ? inflateRawSync(data, { maxOutputLength: Math.max(1, e.size) }) : null;
    },
    // the first bytes of a file, without reading or inflating the rest (a conversations.json can be gigabytes)
    peek(name, bytes = 65_536) {
      const e = entries.get(name);
      if (!e || e.encrypted) return null;
      const head = read(e.local, 30);
      if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) return null;
      // compressed data never inflates to less than itself, so this many compressed bytes give at least `bytes`
      const data = read(e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), Math.min(e.comp, bytes));
      if (e.method === 0) return data;
      if (e.method !== 8) return null;
      try { return inflateRawSync(data, { finishFlush: zlibConstants.Z_SYNC_FLUSH, maxOutputLength: 64 * bytes }).subarray(0, bytes); } catch { return null; }
    },
    close() { closeSync(fd); },
  };
}

// A folder holds conversations.json (older exports) or conversations-000.json, -001.json, ...
export function conversationFiles(input) {
  const path = resolve(input);
  if (!existsSync(path)) throw new Error(`${path} doesn't exist`);
  if (statSync(path).isFile()) return [path];
  const pick = dir => readdirSync(dir).filter(f => /^conversations(-\d+)?\.json$/i.test(f)).sort().map(f => join(dir, f));
  let files = pick(path);
  // the zip often extracts into one more folder level
  if (!files.length) for (const d of readdirSync(path)) {
    const sub = join(path, d);
    if (!d.startsWith('.') && statSync(sub).isDirectory()) files = files.concat(pick(sub));
  }
  if (!files.length) throw new Error(`no conversations.json or conversations-NNN.json in ${path}. Extract the export zip and point at the extracted folder.`);
  return files;
}

// the export's conversation lists, from a folder, one file, or an open zip
function conversationSources(input) {
  if (typeof input !== 'string') {
    const names = [...input.entries.keys()].filter(n => /(^|\/)conversations(-\d+)?\.json$/i.test(n)).sort();
    if (!names.length) throw new Error(`no conversations.json or conversations-NNN.json in ${input.path}. Is this a ChatGPT data export?`);
    return names.map(name => ({ label: `${basename(input.path)}: ${name}`, text: () => {
      const buf = input.read(name);
      if (!buf) throw new Error(`can't read ${name} in ${input.path}`);
      return buf.toString('utf8');
    } }));
  }
  return conversationFiles(input).map(file => ({ label: file, text: () => readFileSync(file, 'utf8') }));
}

// Which service an export came from: 'chatgpt', 'claude', or null when it isn't a chat export. Both keep the
// chats in conversations.json, so the other files tell them apart: ChatGPT's export has chat.html, user.json and
// the attached files as file-….dat; Claude's has users.json, projects.json and memories.json. If those don't
// settle it, the start of conversations.json does: Claude's chats hold chat_messages, ChatGPT's a mapping.
// Takes a zip, an extracted folder (or the folder one level up), a conversations.json, or an open zip.
export function exportKind(input) {
  let zip = typeof input === 'string' ? null : input, names = [], head = () => '';
  try {
    if (!zip) {
      const path = resolve(input);
      if (!existsSync(path)) return null;
      if (statSync(path).isFile()) {
        if (!/\.zip$/i.test(path)) return kindOf(readHead(path, 65_536));
        try { zip = openZip(path); } catch { return null; }
      } else {
        const list = dir => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
        for (const f of list(path)) {
          names.push(f.name);
          if (!f.name.startsWith('.') && f.isDirectory()) names.push(...list(join(path, f.name)).map(g => `${f.name}/${g.name}`));
        }
        head = name => readHead(join(path, name), 65_536);
      }
    }
    if (zip) { names = [...zip.entries.keys()]; head = name => zip.peek(name)?.toString('utf8') || ''; }
    const convs = names.filter(n => /(^|\/)conversations(-\d+)?\.json$/i.test(n)).sort();
    if (!convs.length) return null;
    const base = new Set(names.map(n => n.split('/').pop().toLowerCase()));
    const claude = ['users.json', 'projects.json', 'memories.json'].some(f => base.has(f));
    const chatgpt = ['chat.html', 'user.json', 'message_feedback.json', 'shared_conversations.json'].some(f => base.has(f))
      || [...base].some(b => /^file[-_][a-z0-9]+\.dat$/.test(b) || /^conversations-\d+\.json$/.test(b));
    if (claude !== chatgpt) return claude ? 'claude' : 'chatgpt';
    return kindOf(head(convs[0]));
  } finally { if (zip && zip !== input) zip.close(); }
}
const kindOf = text => (/"chat_messages"\s*:/.test(text) ? 'claude' : /"mapping"\s*:/.test(text) ? 'chatgpt' : null);

export function loadConversations(input) {
  if (typeof input === 'string' && /\.zip$/i.test(input) && existsSync(input) && statSync(input).isFile()) {
    const zip = openZip(resolve(input));
    try { return loadConversations(zip); } finally { zip.close(); }
  }
  const byId = new Map();
  let malformed = 0;
  for (const source of conversationSources(input)) {
    const file = source.label;
    let data;
    try { data = JSON.parse(source.text().replace(/^\uFEFF/, '')); } catch (e) { throw new Error(`${file} isn't valid JSON (${e.message})`); }
    const list = Array.isArray(data) ? data : Array.isArray(data?.conversations) ? data.conversations : null;
    if (!list) throw new Error(`${file} doesn't hold a list of conversations`);
    for (const conv of list) {
      const id = conv?.conversation_id || conv?.id;
      if (!id || !conv.mapping || typeof conv.mapping !== 'object') { malformed++; continue; }
      const prev = byId.get(id);
      if (!prev || (conv.update_time || 0) >= (prev.update_time || 0)) byId.set(id, conv);
    }
  }
  return { conversations: [...byId.values()], malformed };
}

// The visible thread: walk from the active leaf back to the root, then reverse.
export function linearize(conv) {
  const mapping = conv.mapping || {};
  let node = conv.current_node && mapping[conv.current_node] ? conv.current_node : null;
  if (!node) {
    // no pointer: take the newest leaf
    let best = -Infinity;
    for (const [id, n] of Object.entries(mapping)) {
      if (n?.children?.length) continue;
      const t = n?.message?.create_time ?? 0;
      if (t >= best) { best = t; node = id; }
    }
  }
  const path = [], seen = new Set();
  while (node && !seen.has(node) && mapping[node]) {
    seen.add(node);
    if (mapping[node].message) path.push(mapping[node].message);
    node = mapping[node].parent;
  }
  return path.reverse();
}

// Branches: ChatGPT copies the messages before the branch point into the new chat, IDs included. A chat's
// parent is the older chat that shares the longest run of opening messages with it.
export function branchParents(conversations) {
  const threads = new Map(), byFirst = new Map();
  for (const c of conversations) {
    const id = String(c.conversation_id || c.id);
    const ids = linearize(c).map(m => m?.id).filter(Boolean);
    threads.set(id, { ids, t: c.create_time || 0 });
    if (ids.length) { if (!byFirst.has(ids[0])) byFirst.set(ids[0], []); byFirst.get(ids[0]).push(id); }
  }
  const parents = new Map();
  for (const [id, { ids, t }] of threads) {
    let best = null;
    for (const other of byFirst.get(ids[0]) || []) {
      const o = threads.get(other);
      if (other === id || o.t > t || (o.t === t && other > id)) continue;
      let k = 0;
      while (k < ids.length && k < o.ids.length && ids[k] === o.ids[k]) k++;
      // on a tie (siblings branched at the same point) the oldest, the chat they all came from, wins
      if (k && (!best || k > best.shared || (k === best.shared && o.t < threads.get(best.parent).t))) best = { parent: other, shared: k };
    }
    if (best) parents.set(id, best);
  }
  return parents;
}

// ---- turning messages into text ----

const HIDDEN_TYPES = new Set([
  'user_editable_context', 'model_editable_context', 'thoughts', 'reasoning_recap', 'tether_browsing_display',
  'tether_quote', 'system_error', 'sonic_webpage', 'computer_output', 'execution_output', 'app_pairing_content',
]);

const partText = part => {
  if (typeof part === 'string') return part;
  if (!part || typeof part !== 'object') return '';
  if (part.content_type === 'image_asset_pointer') return '[image]';
  if (part.content_type === 'audio_asset_pointer') return '[audio]';
  if (typeof part.text === 'string') return part.text;   // e.g. voice-mode transcriptions
  return '';
};

// Citation markers, both the newer private-use ones and the older 【12†source】 kind.
export const clean = s => String(s)
  .replace(/[ \t]*\ue200[^\ue201]*\ue201/g, '')
  .replace(/[\ue200-\ue2ff]/g, '')
  .replace(/[ \t]*【[^】\n]{0,80}】/g, '')
  .replace(/\r\n?/g, '\n')
  .replace(/[ \t]+$/gm, '')
  .trim();

// Headings inside a chat would become extra sections (planets), so they turn into bold lines, and a
// "---" right under a line of text (which Markdown reads as a heading) gets a blank line first.
export function flattenHeadings(text) {
  let fence = null;
  const out = [];
  for (const line of text.split('\n')) {
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(line.indexOf(f[1]) + f[1].length).trim()) fence = null;
      out.push(line);
      continue;
    }
    if (fence) { out.push(line); continue; }
    const h = line.match(/^\s{0,3}#{1,6}(?:\s+(.*?))?\s*#*\s*$/);
    if (h) { out.push(h[1] ? `**${h[1]}**` : ''); continue; }
    if (/^\s{0,3}(-{2,}|=+)\s*$/.test(line) && out.length && out[out.length - 1].trim()) out.push('');
    out.push(line);
  }
  return out.join('\n');
}

export const quote = text => text.split('\n').map(l => (l ? `> ${l}` : '>')).join('\n');
export const escapeInline = text => text.replace(/[\\`*_[\]<>|#!~]/g, '\\$&');

export function headingFor(prompt, n) {
  const first = prompt.split('\n')
    .map(l => l.replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[*+-]\s+|\d+[.)]\s+)?/, '').trim())
    .find(l => l && l !== '[image]' && l !== '[audio]') || '';
  let h = first.replace(/\s+/g, ' ').trim();
  if (h.length > 72) h = h.slice(0, 70).replace(/\s+\S*$/, '') + '…';
  if (!h) return prompt.includes('[image]') ? 'Image' : prompt.includes('[audio]') ? 'Audio' : `Prompt ${n}`;
  return h.replace(/[\\`*_[\]<>|#!~]/g, '\\$&');
}

// Chats with nothing typed in them (a summary of a recording, a scheduled task's run) are kept when the
// answers add up to at least this many characters; a lone greeting is not.
export const SOLO_MIN = 280;
// Any other chat needs at least this much text beyond its short prompts (which are only headings), so a
// greeting or a chat whose answers never came through is skipped rather than becoming an empty star.
export const TEXT_MIN = 50;

// Headings kept as sections, for chats with no prompts to supply them: # becomes ##, code is left alone.
export function liftHeadings(text) {
  let fence = null;
  return text.split('\n').map(line => {
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(line.indexOf(f[1]) + f[1].length).trim()) fence = null;
      return line;
    }
    return !fence && /^\s{0,3}#\s/.test(line) ? line.replace(/^\s{0,3}#\s+/, '## ') : line;
  }).join('\n');
}

// A message that leaves a code block open (a cut-off answer) would swallow everything after it once the
// messages are joined into one note, so the block is closed at the end of its message.
export function closeFences(text) {
  let fence = null;
  for (const line of text.split('\n')) {
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (!f) continue;
    if (!fence) fence = f[1];
    else if (f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(line.indexOf(f[1]) + f[1].length).trim()) fence = null;
  }
  return fence ? `${text}\n${fence}` : text;
}

// ---- the text of files you attached ----
// A full export keeps every attached file next to conversations.json as <file id>.dat. Long pastes, text and
// code files and Word documents are text you wrote or chose, so their text goes into the prompt.
export const TEXT_FILE = /\.(txt|md|markdown|py|js|mjs|ts|json|csv|html?|css|c|cpp|h|hpp|java|ino|ya?ml|toml|ini|log|sh|bat|ps1|sql)$/i;
export const CODE_LANG = { py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript', json: 'json', csv: 'csv', html: 'html', htm: 'html', css: 'css', c: 'c', cpp: 'cpp', h: 'c', hpp: 'cpp', java: 'java', ino: 'cpp', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', log: '', sh: 'bash', bat: 'bat', ps1: 'powershell', sql: 'sql' };
export const FILE_MAX = 20_000;

// One entry of a zip file (a .docx is one), or null. Sizes are capped, so a malformed or hostile file can't
// blow up memory.
export function zipEntry(buf, wanted) {
  try {
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    let p = buf.readUInt32LE(eocd + 16);
    for (let k = buf.readUInt16LE(eocd + 10); k > 0; k--) {
      if (buf.readUInt32LE(p) !== 0x02014b50) return null;
      const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
      const skip = 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
      if (buf.toString('utf8', p + 46, p + 46 + nameLen) === wanted) {
        if (buf.readUInt32LE(local) !== 0x04034b50) return null;
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + size);
        return method === 0 ? data : method === 8 ? inflateRawSync(data, { maxOutputLength: 50_000_000 }) : null;
      }
      p += skip;
    }
  } catch { /* not a zip we can read */ }
  return null;
}

const XML_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export function docxText(buf) {
  const xml = zipEntry(buf, 'word/document.xml')?.toString('utf8');
  if (!xml) return null;
  return xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
    .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => XML_ENTITIES[e.toLowerCase()] ??
      (() => { try { return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)); } catch { return m; } })())
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const looksLikeCode = text => {
  const lines = text.split('\n').filter(l => l.trim());
  if (lines.length < 3) return false;
  const codey = lines.filter(l => /[;{}]\s*$|^\s*(def |class |import |from \S+ import|#include|function |const |let |var |return\b|if \(|for \(|public |private |@\w)/.test(l));
  return codey.length / lines.length > 0.3;
};

// Returns a function: attachment -> { id, name, text, code, lang } or null, reading <dir>/<id>.dat.
export function attachmentReader(source) {
  const cache = new Map();
  // a file's bytes; undefined when there's no such file, null when it's too big to read
  const fetch = typeof source === 'string'
    ? name => { const path = join(source, name); return !existsSync(path) ? undefined : statSync(path).size > 50_000_000 ? null : readFileSync(path); }
    : name => { const full = source.find(name); return full ? source.read(full, 50_000_000) : undefined; };
  return a => {
    const id = String(a?.id || ''), name = String(a?.name || '').replace(/\s+/g, ' ').trim();
    if (!/^file[-_][A-Za-z0-9]+$/.test(id) || !name) return null;
    const docx = /\.docx$/i.test(name);
    if (!docx && !a.is_big_paste && !TEXT_FILE.test(name) && !/^text\//.test(a.mime_type || '')) return null;
    if (cache.has(id)) return cache.get(id);
    let out = null;
    for (const candidate of new Set([id, id.replace(/_/g, '-'), id.replace(/-/g, '_')])) {
      try {
        const buf = fetch(`${candidate}.dat`);
        if (buf === undefined) continue;
        if (!buf) break;
        const raw = docx ? docxText(buf) : buf.includes(0) ? null : buf.toString('utf8').replace(/^\uFEFF/, '');
        const text = raw?.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
        if (text) {
          const ext = name.split('.').pop().toLowerCase();
          const code = !docx && (ext in CODE_LANG && ext !== 'log' ? true : looksLikeCode(text));
          out = { id, name, text, code, lang: code ? CODE_LANG[ext] || '' : '' };
        }
      } catch { /* unreadable: just the name */ }
      break;
    }
    cache.set(id, out);
    return out;
  };
}

// An attached file's text under its name: code in a fence longer than any inside it, prose as a quote with
// its headings flattened, so it can't add sections of its own.
export function fileBlock({ name, text, code, lang }) {
  let shown = text;
  if (text.length > FILE_MAX) shown = text.slice(0, FILE_MAX).replace(/\n[^\n]*$/, '');
  const rest = text.length - shown.length;
  let block;
  if (code) {
    const run = Math.max(0, ...(shown.match(/^[ \t]*(`{3,}|~{3,})/gm) || []).map(f => f.trim().length));
    const fence = '`'.repeat(Math.max(3, run + 1));
    block = `${fence}${lang}\n${shown}\n${fence}`;
  } else block = quote(closeFences(flattenHeadings(shown)));
  return [`**${escapeInline(name)}**`, block, rest > 0 ? `*… ${rest.toLocaleString('en-US')} more characters not included*` : ''].filter(Boolean).join('\n\n');
}

// One message as Markdown, or null when it isn't part of the conversation you saw.
function messageMarkdown(msg, { flatten = true, readFile = null } = {}) {
  const role = msg?.author?.role;
  const c0 = msg?.content || {};
  if (role === 'tool' && Array.isArray(c0.parts) && c0.parts.some(p => p?.content_type === 'image_asset_pointer')) return { role: 'assistant', text: '[generated image]' };
  if (role !== 'user' && role !== 'assistant') return null;
  const meta = msg.metadata || {};
  if (meta.is_visually_hidden_from_conversation || meta.is_user_system_message || msg.weight === 0) return null;
  const c = msg.content || {};
  const type = c.content_type;
  if (HIDDEN_TYPES.has(type)) return null;
  const recipient = msg.recipient || 'all';
  if (role === 'assistant' && recipient !== 'all') {
    // tool calls: keep code it ran and Canvas documents it wrote, drop the rest (searches, memory)
    if (type === 'code' && /python/i.test(recipient) && c.text?.trim()) return { role, text: '```python\n' + c.text.trim() + '\n```' };
    if (/^canmore\.create_textdoc/.test(recipient)) {
      try {
        const doc = JSON.parse(c.text ?? c.parts?.join('') ?? '');
        if (doc?.content) return { role, text: `**Canvas: ${clean(doc.name || 'document')}**\n\n` + closeFences(flattenHeadings(clean(doc.content))) };
      } catch { /* not the shape we know */ }
    }
    return null;
  }
  if (type === 'code') {
    if (!c.text?.trim()) return null;
    const lang = c.language && c.language !== 'unknown' ? c.language.replace(/[^\w+-]/g, '') : '';
    return { role, text: '```' + lang + '\n' + c.text.trim() + '\n```' };
  }
  const parts = Array.isArray(c.parts) ? c.parts.map(partText).filter(s => s && s.trim())
    : typeof c.text === 'string' ? [c.text] : [];
  // Files you attached are listed by name, and the names stand in for bare [image] and [audio] markers.
  // Without this, a message that is only an attachment would vanish and its answer would land under the
  // previous prompt.
  const files = role === 'user' ? (meta.attachments || []).filter(a => String(a?.name || '').trim()) : [];
  const attached = files.map(a => String(a.name).replace(/\s+/g, ' ').trim());
  const kept = attached.length ? parts.filter(p => p !== '[image]' && p !== '[audio]') : parts;
  const cleaned = clean(kept.join('\n\n'));
  const text = closeFences(flatten ? flattenHeadings(cleaned) : liftHeadings(cleaned));
  if (role !== 'user') return text ? { role, text } : null;
  if (!text && !attached.length) return null;
  return { role, text, attached, files: readFile ? files.map(readFile).filter(Boolean) : [] };
}

export const iso = seconds => (Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') : null);

// YAML that both Obsidian and the galaxy builder read the same way.
export const yamlString = s => {
  const v = String(s).replace(/[\r\n\t]+/g, ' ').trim();
  if (!/["\\]/.test(v)) return `"${v}"`;
  if (!v.includes("'")) return `'${v}'`;
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\u201d')}"`;
};

// ---- one chat as a note ----

// the calendar day a moment falls on in a time zone (undefined: this computer's), as YYYY-MM-DD
const dayFormats = new Map();
export function localDay(seconds, tz) {
  let f = dayFormats.get(tz);
  if (!f) dayFormats.set(tz, f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  const part = Object.fromEntries(f.formatToParts(new Date(seconds * 1000)).map(x => [x.type, x.value]));
  return `${part.year}-${part.month}-${part.day}`;
}

export function renderChat(conv, { owner = 'Me', skip = 0, parent = null, readFile = null, related = [], tz } = {}) {
  const id = conv.conversation_id || conv.id;
  let title = clean(conv.title || '') || 'Untitled chat';
  const full = linearize(conv);
  let thread = full;
  if (parent && skip > 0) {
    // a branch: its shared start is in the parent's note. If the branch begins with a new answer, keep the
    // prompt it answers so the answer has a heading.
    let start = Math.min(skip, full.length);
    if (start < full.length && full[start]?.author?.role !== 'user') {
      let k = start - 1;
      while (k >= 0 && full[k]?.author?.role !== 'user') k--;
      if (k >= 0) start = k;
    }
    thread = full.slice(start);
  }
  const items = thread.map(m => { const x = messageMarkdown(m, { readFile }); if (x) x.at = Number(m?.create_time) || 0; return x; }).filter(Boolean);
  const turns = [], intro = [];
  // Your messages in a row with no answer between them (a file, then the question) are one prompt: the
  // typed text names the section and the attachments are listed together.
  for (const m of items) {
    const last = turns[turns.length - 1];
    if (m.role === 'user' && last && !last.answer.length) {
      last.prompt = [last.prompt, m.text].filter(Boolean).join('\n\n');
      last.attached.push(...m.attached);
      last.files.push(...m.files);
    } else if (m.role === 'user') turns.push({ prompt: m.text, attached: [...m.attached], files: [...m.files], answer: [], at: m.at });
    else (last ? last.answer : intro).push(m.text);
  }
  if (!turns.length) {
    // nothing typed: if there is real content, the answers are the note and their own headings its sections
    const solo = thread.map(m => messageMarkdown(m, { flatten: false })).filter(Boolean).map(m => m.text);
    if (solo.join('').length < SOLO_MIN) return null;
    intro.splice(0, intro.length, ...solo);
  } else {
    const longPrompt = p => (p.includes('\n') || p.length > 72 ? p.length : 0);
    const text = intro.join('').length + turns.reduce((n, t) => n + t.answer.join('').length + longPrompt(t.prompt) + t.files.reduce((f, x) => f + x.text.length, 0), 0);
    if (text < TEXT_MIN) return null;
  }
  const linkTo = ({ stem, title: t }) => `[[${stem}|${String(t).replace(/[[\]|#^]/g, '').trim() || stem}]]`;
  if (related.length) intro.unshift(`*Related: ${related.map(linkTo).join(' · ')}*`);
  if (parent) intro.unshift(`*Branched from [[${parent}]], which holds the start of this conversation.*`);
  // a chat ChatGPT never named takes its name from the first thing you asked
  if ((!clean(conv.title || '') || /^(new chat|new conversation)$/i.test(title)) && turns.length) {
    const typed = turns.find(t => t.prompt && !/^\[(image|audio)\]$/.test(t.prompt.trim()));
    const first = (typed?.prompt || (turns[0].attached.length ? `Attached: ${turns[0].attached.join(', ')}` : ''))
      .split('\n').map(l => l.replace(/^[\s>#*+-]+/, '').replace(/[*_`]/g, '').trim()).find(l => l && l !== '[image]' && l !== '[audio]') || '';
    if (first) {
      const cut = first.length > 60 ? first.slice(0, 60).replace(/\s+\S*$/, '') + '…' : first;
      title = cut.charAt(0).toUpperCase() + cut.slice(1);
    }
  }
  const assistantModel = [...full].reverse().find(m => m?.author?.role === 'assistant' && m.metadata?.model_slug)?.metadata.model_slug;
  const created = iso(conv.create_time) || iso(full.find(m => m?.create_time)?.create_time) || '1970-01-01T00:00:00Z';
  const updated = iso(conv.update_time) || created;
  // ChatGPT Projects show up as gizmo_id in older exports and as a g-p- conversation_template_id in newer
  // ones; any other g- template is a custom GPT
  const template = String(conv.conversation_template_id || '');
  const project = String(conv.gizmo_id || (/^g-p-/.test(template) ? template : ''));
  const gpt = !project && /^g-/.test(template) ? template : '';
  // how many prompts you sent on each day, for the activity calendar
  const perDay = new Map();
  for (const t of turns) if (t.at > 0) { const day = localDay(t.at, tz); perDay.set(day, (perDay.get(day) || 0) + 1); }
  const activity = [...perDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, n]) => `${day}:${n}`).join(' ');
  const front = [
    '---',
    `title: ${yamlString(title)}`,
    `created: ${created}`,
    `updated: ${updated}`,
    'source: chatgpt',
    `author: ${yamlString(`${owner} and ChatGPT`)}`,
    `conversation_id: ${String(id).replace(/[^\w.-]/g, '')}`,
    ...(conv.default_model_slug || assistantModel ? [`model: ${String(conv.default_model_slug || assistantModel).replace(/[^\w.:-]/g, '')}`] : []),
    ...(project ? [`project: ${project.replace(/[^\w.-]/g, '')}`] : []),
    ...(gpt ? [`gpt: ${gpt.replace(/[^\w.-]/g, '')}`] : []),
    `tags: [chatgpt${conv.is_archived ? ', archived' : ''}]`,
    ...(activity ? [`activity: ${activity}`] : []),
    '---',
  ];
  const body = [];
  if (intro.length) body.push(intro.join('\n\n'), '');
  const shown = new Set();
  turns.forEach((t, k) => {
    // the typed text names the section; the files you attached get a line of their own
    const label = t.attached.length ? `Attached: ${t.attached.join(', ')}` : '';
    body.push(`## ${headingFor(t.prompt || label, k + 1)}`, '');
    // a short one-line prompt is already the heading; anything longer is quoted in full
    if (t.prompt.includes('\n') || t.prompt.length > 72) body.push(quote(t.prompt), '');
    if (label && t.prompt) body.push(`*${escapeInline(label)}*`, '');
    // each file's text once per note (a file attached again, or carried into a branch, is just named)
    for (const f of t.files) if (!shown.has(f.id)) { shown.add(f.id); body.push(fileBlock(f), ''); }
    if (t.answer.length) body.push(t.answer.join('\n\n'), '');
  });
  const markdown = front.join('\n') + '\n\n' + body.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  // what the chat is about, for finding related chats: the title counts three times, prompts and answers are capped
  const signal = [title, title, title, turns.map(t => [t.prompt, ...t.attached].join(' ')).join('\n').slice(0, 8_000),
    [...intro, ...turns.flatMap(t => t.answer)].join('\n').slice(0, 12_000)].join('\n');
  return { id: String(id), title, created, updated, turns: turns.length, markdown, signal };
}

// ---- related chats ----
// Chats about the same thing share unusual words. Each chat is a TF-IDF vector over its title (weighted up),
// your prompts and the answers (each capped, so one giant chat doesn't drown the rest), and its closest
// matches above a threshold become links.
const STOP = new Set(`the and for are but not you your yours with this that these those from have has had was were will would could
should can cant can't don't dont does did doing done what when where which who whom why how all any both each few more most other
some such only own same than too very just also into over under again further then once here there about above below between
through during before after out off down upon its it's they them their theirs our ours ourselves his her hers him she he i'm i've
i'd i'll we're we've let's let get got gets getting make makes made making use used uses using want wants wanted need needs needed
like likes liked know knows knew think thinks thought see seen look looks way ways thing things something anything everything
nothing one two three first second next last new good great best better well really actually maybe probably still even much
many lot lots kind sort yes yeah okay ok sure right please thanks thank help helps helped chatgpt claude answer answers question
questions also yet etc via per may might must shall say said tell told give gave take took put set try trying tried able here's
that's there's what's it'll you'll you're you've you'd isn't aren't wasn't weren't doesn't didn't won't wouldn't couldn't
shouldn't image png jpeg jpg attached pasted text txt file files www http https com`.split(/\s+/));
const tokens = text => (String(text).toLowerCase().match(/[a-z][a-z0-9']{2,}/g) || []).map(t => t.replace(/'s$/, '')).filter(t => t.length > 2 && !STOP.has(t));

export function relatedChats(docs, { top = 3, min = 0.22 } = {}) {
  const n = docs.length, df = new Map();
  const counts = docs.map(d => { const m = new Map(); for (const t of tokens(d.text)) m.set(t, (m.get(t) || 0) + 1); return m; });
  for (const m of counts) for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);
  const vecs = counts.map(m => {
    const v = [];
    let norm = 0;
    for (const [t, c] of m) {
      const d = df.get(t);
      if (d < 2 || d > n * 0.4) continue;
      const w = (1 + Math.log(c)) * Math.log(n / d);
      v.push([t, w]); norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    return v.map(([t, w]) => [t, w / norm]);
  });
  const postings = new Map();
  vecs.forEach((v, i) => { for (const [t, w] of v) { if (!postings.has(t)) postings.set(t, []); postings.get(t).push([i, w]); } });
  const out = new Map();
  vecs.forEach((v, i) => {
    const score = new Map();
    for (const [t, w] of v) for (const [j, w2] of postings.get(t)) if (j !== i) score.set(j, (score.get(j) || 0) + w * w2);
    const best = [...score].filter(([, x]) => x >= min).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, top);
    if (best.length) out.set(docs[i].id, best.map(([j, x]) => ({ id: docs[j].id, score: x })));
  });
  return out;
}

// ---- writing notes, updating by chat ID ----

export const HASH_LINE = /^import_hash: .*\n/m;
// Where a note is filed (School > subject > year > course > unit, or a topic) is written into its front matter by
// the organizer, not by the importer. Those lines don't count as an edit, and a re-import keeps them.
export const PLACEMENT_KEYS = ['area', 'subject', 'year', 'course', 'unit', 'group', 'topic'];
const PLACEMENT_LINE = new RegExp(`^(?:${PLACEMENT_KEYS.join('|')}):.*\\n`, 'gm');
const splitFront = text => {
  const m = /^---\n[\s\S]*?\n---\n/.exec(text);
  return m ? [m[0], text.slice(m[0].length)] : ['', text];
};
export const placementOf = text => {
  const [front] = splitFront(text.replace(/\r\n?/g, '\n'));
  return front.match(PLACEMENT_LINE) || [];
};
const withoutPlacement = text => { const [front, body] = splitFront(text); return front.replace(PLACEMENT_LINE, '') + body; };
export const hashOf = text => createHash('sha256').update(withoutPlacement(text.replace(/\r\n?/g, '\n')).replace(HASH_LINE, '')).digest('hex').slice(0, 16);
export const withHash = note => note.replace(/\n---\n/, `\nimport_hash: ${hashOf(note)}\n---\n`);
// put an existing note's placement lines back into a freshly rendered note, just before its closing ---
export const keepPlacement = (note, lines) => lines.length ? note.replace(/\n---\n/, `\n${lines.join('').replace(/\n$/, '')}\n---\n`) : note;
// a folder from --topics may be nested ("School/Math/2026-27/AP Calc BC"): each part is made safe on its own
export const safeFolder = s => String(s).split(/[\\/]+/).map(p => p.trim()).filter(p => p && p !== '.' && p !== '..').map(safeName).join(sep) || safeName(s);

export const safeName = s => {
  const n = s.normalize('NFC').replace(/[<>:"/\\|?*#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (n.length > 80 ? n.slice(0, 80) : n).replace(/[. ]+$/, '').trim() || 'chat';
};

export function readHead(path, bytes) {
  const fd = openSync(path, 'r');
  try { const buf = Buffer.alloc(bytes); return buf.toString('utf8', 0, readSync(fd, buf, 0, bytes, 0)); } finally { closeSync(fd); }
}

function existingNotes(out) {
  const found = new Map();
  if (!existsSync(out)) return found;
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.')) continue;
      const path = join(dir, name);
      const st = statSync(path);
      if (st.isDirectory()) walk(path);
      else if (/\.md$/i.test(name)) {
        const head = readHead(path, 4096);
        const id = head.match(/^conversation_id:\s*(\S+)\s*$/m)?.[1];
        if (id && /^---\r?\n/.test(head)) found.set(id, path);
      }
    }
  };
  walk(out);
  return found;
}

export function importExport(options) {
  const inputPath = resolve(options.input);
  if (!existsSync(inputPath)) throw new Error(`${inputPath} doesn't exist`);
  const zip = statSync(inputPath).isFile() && /\.zip$/i.test(inputPath) ? openZip(inputPath) : null;
  try { return importInto(options, inputPath, zip); } finally { zip?.close(); }
}

function importInto({ out, topics = {}, owner = 'Me', dryRun = false, related = true, tz }, inputPath, zip) {
  const outPath = resolve(out);
  const inside = (child, parent) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  if (statSync(inputPath).isDirectory() && inside(outPath, inputPath)) throw new Error('the notes folder must not be inside the export folder');
  const { conversations, malformed } = loadConversations(zip || inputPath);
  const readFile = attachmentReader(zip || (statSync(inputPath).isDirectory() ? inputPath : dirname(inputPath)));
  const existing = existingNotes(outPath);
  const stats = { conversations: conversations.length, malformed, empty: 0, branches: 0, branchOnly: 0, created: 0, updated: 0, unchanged: 0, keptEdits: 0, written: [] };
  const sorted = conversations.sort((a, b) => (a.create_time || 0) - (b.create_time || 0));
  // first pass: where each chat's note lives, so a branch can link to its parent's note
  const taken = new Set(), where = new Map(), docs = [], titles = new Map();
  for (const conv of sorted) {
    const chat = renderChat(conv, { owner, readFile, tz });
    if (!chat) continue;
    docs.push({ id: chat.id, text: chat.signal });
    titles.set(chat.id, chat.title);
    let path = existing.get(chat.id);
    if (!path) {
      const folder = safeFolder(topics[chat.id] || DEFAULT_FOLDER);
      const stem = `${chat.created.slice(0, 10)} ${safeName(chat.title)}`;
      path = join(outPath, folder, `${stem}.md`);
      if (existsSync(path) || taken.has(path.toLowerCase())) path = join(outPath, folder, `${stem} (${chat.id.slice(0, 8)}).md`);
    }
    taken.add(path.toLowerCase());
    where.set(chat.id, path);
  }
  const branches = branchParents(sorted), present = new Set();
  const similar = related ? relatedChats(docs) : new Map();
  const stemOf = path => basename(path).replace(/\.md$/i, '');
  for (const conv of sorted) {
    const id = String(conv.conversation_id || conv.id);
    // link to the nearest ancestor that has a note (a branch with nothing new of its own has none)
    let b = branches.get(id);
    while (b && !present.has(b.parent)) {
      const up = branches.get(b.parent);
      b = up ? { parent: up.parent, shared: Math.min(b.shared, up.shared) } : null;
    }
    const parentPath = b && where.get(b.parent);
    // related chats, minus the one this branched from (already linked)
    const rel = (similar.get(id) || []).filter(r => r.id !== b?.parent && where.has(r.id)).map(r => ({ stem: stemOf(where.get(r.id)), title: titles.get(r.id) }));
    const chat = renderChat(conv, parentPath ? { owner, readFile, tz, related: rel, skip: b.shared, parent: stemOf(parentPath) } : { owner, readFile, tz, related: rel });
    if (!chat) { if (parentPath && where.has(id)) stats.branchOnly++; else stats.empty++; continue; }
    present.add(chat.id);
    if (parentPath) stats.branches++;
    let note = withHash(chat.markdown);
    const path = where.get(chat.id);
    if (existing.get(chat.id)) {
      const current = readFileSync(path, 'utf8');
      const recorded = current.match(/^import_hash: (\w+)\s*$/m)?.[1];
      if (recorded !== hashOf(current)) { stats.keptEdits++; continue; }
      note = keepPlacement(note, placementOf(current));
      if (current.replace(/\r\n?/g, '\n') === note) { stats.unchanged++; continue; }
      stats.updated++;
    } else stats.created++;
    stats.written.push(relative(outPath, path).split(sep).join('/'));
    if (!dryRun) {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, note);
    }
  }
  return stats;
}

// ---- command line ----

function main(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' || a === '--topics' || a === '--owner' || a === '--tz') args[a.slice(2)] = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-related') args.noRelated = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else args._.push(a);
  }
  if (args.help || !args._[0] || !args.out) {
    console.log('Usage: node scripts/import-chatgpt.mjs <export .zip, folder or conversations.json> --out <notes folder> [--owner "Your name"] [--topics topics.json] [--tz Area/City] [--no-related] [--dry-run]');
    return args.help ? 0 : 1;
  }
  try {
    if (args.tz) try { new Intl.DateTimeFormat('en-US', { timeZone: args.tz }); } catch { throw new Error(`"${args.tz}" isn't a time zone (try a name like America/New_York)`); }
    if (exportKind(args._[0]) === 'claude') throw new Error(`${args._[0]} is a Claude export. Import it with scripts/import-claude.mjs.`);
    const topics = args.topics ? JSON.parse(readFileSync(args.topics, 'utf8')) : {};
    const s = importExport({ input: args._[0], out: args.out, topics, owner: args.owner || 'Me', dryRun: args.dryRun, related: !args.noRelated, tz: args.tz });
    console.log(`${s.conversations} chats in the export${s.malformed ? `, ${s.malformed} unreadable` : ''}${s.empty ? `, ${s.empty} skipped as empty` : ''}${s.branchOnly ? `, ${s.branchOnly} branches with nothing new` : ''}.${s.branches ? ` ${s.branches} branches keep only what's new and link to the chat they branched from.` : ''}`);
    console.log(`${args.dryRun ? 'Would write' : 'Wrote'} ${s.created} new and ${s.updated} updated notes; ${s.unchanged} unchanged; ${s.keptEdits} left alone because you edited them.`);
    return 0;
  } catch (e) {
    console.error(`Error: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
