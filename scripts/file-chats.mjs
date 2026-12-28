#!/usr/bin/env node
// Files new chats into the notes folder's existing folders: School/<Subject>/<Year>/<Course>[/<Unit N>] for class
// chats, <Area>/<Group> for the rest. An importer drops a new chat at the top of an area (or in Chats/); this
// moves it into the folder a model picks from the folders that already exist, and writes where it went into the
// front matter (subject, year, course, unit, or area, group). Those lines don't count as an edit (see hashOf in
// import-chatgpt.mjs), so the importer still updates the chat and keeps them.
//
//   node scripts/file-chats.mjs <notes folder> [--limit 50] [--model gpt-5.4-nano] [--ollama http://127.0.0.1:11434]
//        [--dry-run]
//
// With OPENAI_API_KEY set it asks OpenAI; otherwise the model runs in Ollama (default qwen3:14b). A chat the model
// can't place in an existing folder stays where it is. Nothing is deleted.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, renameSync } from 'node:fs';
import { join, resolve, relative, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placementOf } from './import-chatgpt.mjs';

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const field = (front, name) => (front.match(new RegExp(`^${name}:\\s*(.+)$`, 'mi')) || [])[1]?.trim().replace(/^["']|["']$/g, '');
// folders that never receive chats
const SKIP_DIR = /^(?:\.|_to.?delete$|attachments$|files$|canvas$|assets$)/i;
const SCHOOL = 'School';
const READ_CHARS = 2500;

// every folder a chat could go in, as paths with "/" (School's folders only down to a course or unit)
export function folderChoices(notes) {
  const out = [];
  const walk = (dir, rel, depth) => {
    for (const name of readdirSync(dir).sort()) {
      if (SKIP_DIR.test(name)) continue;
      const path = join(dir, name);
      if (!statSync(path).isDirectory()) continue;
      const r = rel ? `${rel}/${name}` : name;
      out.push(r);
      if (depth < 5) walk(path, r, depth + 1);
    }
  };
  walk(notes, '', 0);
  // a chat goes one level below an area at least, so bare areas aren't choices
  return out.filter(f => f.includes('/'));
}

// chats an importer wrote that nobody has filed yet: no placement lines, sitting at the top of an area or in Chats/
export function looseChats(notes) {
  const found = [];
  for (const area of readdirSync(notes)) {
    if (SKIP_DIR.test(area)) continue;
    const dir = join(notes, area);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (!/\.md$/i.test(name)) continue;
      const path = join(dir, name);
      const text = readFileSync(path, 'utf8');
      const fm = text.match(FRONT);
      if (!fm || !field(fm[1], 'conversation_id') || placementOf(text).length) continue;
      found.push({ path, area, text, title: field(fm[1], 'title') || basename(name, '.md'), created: field(fm[1], 'created') || '' });
    }
  }
  return found.sort((a, b) => b.created.localeCompare(a.created));
}

// School year a date falls in: August starts a new one ("2026-09-03" -> "2026-27")
export function schoolYear(date) {
  const m = /^(\d{4})-(\d{2})/.exec(date || '');
  if (!m) return null;
  const y = Number(m[1]) - (Number(m[2]) < 8 ? 1 : 0);
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

// front matter lines for a folder: School/<Subject>/<Year>/<Course>/<Unit> or <Area>/<Group>
export function placementFor(folder) {
  const p = folder.split('/');
  if (p[0] === SCHOOL) {
    const [, subject, year, course, unit] = p;
    return { subject, ...(year ? { year } : {}), ...(course ? { course } : {}), ...(unit ? { unit } : {}) };
  }
  return { area: p[0], ...(p[1] ? { group: p.slice(1).join('/') } : {}) };
}

const yamlValue = v => (/^[\w .()&+-]+$/.test(v) && !/^\d/.test(v) ? v : JSON.stringify(v));

export function addPlacement(text, place) {
  const lines = Object.entries(place).filter(([, v]) => v).map(([k, v]) => `${k}: ${yamlValue(String(v))}`).join('\n');
  return text.replace(/\r?\n---\r?\n/, m => `\n${lines}${m}`);
}

export function prompt(chat, folders) {
  const body = chat.text.replace(FRONT, '').slice(0, READ_CHARS);
  return [
    { role: 'system', content: 'You file notes in a student\'s second brain. Pick the one folder from the list that fits the note best. Class work goes under School/<Subject>/<Year>/<Course> (use the unit folder when the note clearly belongs to that unit); prefer the school year the note was written in. Anything else goes in the matching area and group. Answer with JSON {"folder": "<exact folder from the list>"} or {"folder": null} if none fits.' },
    { role: 'user', content: `Folders:\n${folders.join('\n')}\n\nNote written ${chat.created.slice(0, 10)} (school year ${schoolYear(chat.created) || 'unknown'}), now in ${chat.area}/.\nTitle: ${chat.title}\n\n${body}` },
  ];
}

export function parseFolder(answer, folders) {
  let folder;
  try { folder = JSON.parse(String(answer).replace(/^[^{]*/, '').replace(/[^}]*$/, '')).folder; } catch { return null; }
  if (typeof folder !== 'string') return null;
  folder = folder.trim().replace(/^\/+|\/+$/g, '');
  return folders.find(f => f.toLowerCase() === folder.toLowerCase()) || null;
}

async function askOpenAI(model, messages, key) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ model, messages, response_format: { type: 'json_object' } }),
  });
  if (!r.ok) { let why = ''; try { why = (await r.json()).error?.message || ''; } catch { /* not JSON */ } throw new Error(why || `OpenAI answered ${r.status}`); }
  return (await r.json()).choices?.[0]?.message?.content || '';
}

async function askOllama(base, model, messages) {
  const r = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(300_000),
    // num_ctx matches the other Ollama callers so the model isn't reloaded between them
    body: JSON.stringify({ model, messages, stream: false, format: 'json', keep_alive: '10m', options: { num_ctx: 8192, temperature: 0 }, ...(/qwen3/i.test(model) ? { think: false } : {}) }),
  });
  if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
  return (await r.json()).message?.content || '';
}

export async function fileChats({ notes, limit = 50, model, ollama = 'http://127.0.0.1:11434', dryRun = false, ask, log = console.log }) {
  const root = resolve(notes);
  const key = process.env.OPENAI_API_KEY;
  model ||= key ? 'gpt-5.4-nano' : 'qwen3:14b';
  ask ||= messages => (key ? askOpenAI(model, messages, key) : askOllama(ollama, model, messages));
  const folders = folderChoices(root);
  const stats = { loose: 0, filed: 0, left: 0, failed: 0, moves: [] };
  if (!folders.length) return stats;
  const chats = looseChats(root);
  stats.loose = chats.length;
  for (const chat of chats.slice(0, limit || chats.length)) {
    let folder = null;
    try { folder = parseFolder(await ask(prompt(chat, folders)), folders); } catch (e) { stats.failed++; log(`couldn't file ${chat.title}: ${e.message}`); continue; }
    if (!folder) { stats.left++; continue; }
    const dest = join(root, ...folder.split('/'));
    let target = join(dest, basename(chat.path));
    if (existsSync(target)) target = target.replace(/\.md$/i, ` (${Date.now().toString(36)}).md`);
    stats.moves.push({ from: relative(root, chat.path).split(sep).join('/'), to: relative(root, target).split(sep).join('/') });
    stats.filed++;
    if (dryRun) continue;
    writeFileSync(chat.path, addPlacement(chat.text, placementFor(folder)));
    renameSync(chat.path, target);
  }
  return stats;
}

async function main(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--limit', '--model', '--ollama'].includes(a)) opts[a.slice(2)] = argv[++i];
    else if (a === '--dry-run') opts.dryRun = true;
    else opts._.push(a);
  }
  if (!opts._[0] || !existsSync(opts._[0])) {
    console.log('Usage: node scripts/file-chats.mjs <notes folder> [--limit 50] [--model gpt-5.4-nano] [--ollama http://127.0.0.1:11434] [--dry-run]');
    process.exit(1);
  }
  const s = await fileChats({ notes: opts._[0], limit: Number(opts.limit) || 50, model: opts.model, ollama: opts.ollama, dryRun: opts.dryRun });
  for (const m of s.moves) console.log(`${opts.dryRun ? 'would move' : 'moved'} ${m.from} -> ${m.to}`);
  console.log(`${s.loose} loose chats: ${s.filed} filed, ${s.left} left where they are, ${s.failed} failed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(e => { console.error(`Error: ${e.message}`); process.exit(1); });
