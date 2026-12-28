#!/usr/bin/env node
// A short summary of each chat, written through the local-first model router: what the chat was about and
// where it ended, what you decided, and what was still open. The builder shows them at the top of each note and
// in the page's home panel, Ask uses them as sources, and the --index file carries them for assistants.
//
//   node scripts/summarize-notes.mjs <notes folder> --out summaries.json [--model qwen3:14b] [--owner "Your name"]
//        [--ollama http://127.0.0.1:11434] [--index brain-index.json] [--jobs .pipeline/delegations]
//        [--settings settings.json] [--pause-flag gaming.flag] [--minutes 20] [--limit 50] [--all] [--redo]
//
// Only chats (notes an importer wrote, with a conversation_id) are summarized, unless --all adds every other note
// long enough to need one. A summary is kept until its note changes, so a rerun only does new and changed chats,
// newest first; --minutes and --limit stop it early (progress is saved after each one), and --redo does every
// chat again. It only reads the notes folder; summaries.json goes wherever --out says, outside it.
import { readFileSync, writeFileSync, renameSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative, sep, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { redact } from './brain-core.mjs';
import { createRouter } from './llm-router.mjs';

export const SUMMARY_APP = 'second-brain-summaries';
const MIN_CHARS = 600;          // shorter notes say what they say; nothing to summarize
const DIGEST_MAX = 14_000;      // characters of a chat the model reads: its prompts, its start and how it ended
const ITEM_MAX = 220, GIST_MAX = 600, ITEMS = 5;

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const field = (front, name) => (front.match(new RegExp(`^${name}:\\s*(.+)$`, 'mi')) || [])[1]?.trim().replace(/^["']|["']$/g, '');
// the lines an importer writes to point at other chats; they change as other chats come and go
const NAV = /^\*(?:Related|Branched from|In the Claude project)\b.*$/gm;

// A summary is redone when its note's hash changes. The hash covers the title and the text, not the front matter
// (new topic rules retag notes) or the lines pointing at other chats, so only a changed conversation counts.
export function noteHash(raw) {
  const text = String(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const fm = text.match(FRONT);
  const body = (fm ? text.slice(fm[0].length) : text).replace(NAV, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return createHash('sha256').update(`${field(fm ? fm[1] : '', 'title') || ''}\n${body}`).digest('hex').slice(0, 16);
}

// A note's key in summaries.json: its chat ID when an importer wrote it (stable when you move or rename the file),
// otherwise its path in the notes folder.
export function noteKey(front, rel) {
  const id = field(front, 'conversation_id');
  return id ? id.replace(/[^\w.-]/g, '') : rel;
}

export function readNotes(root, { all = false } = {}) {
  const out = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!/\.(md|markdown)$/i.test(entry.name)) continue;
      let raw;
      try { if (statSync(full).size > 4_000_000) continue; raw = readFileSync(full, 'utf8'); } catch { continue; }
      const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const fm = text.match(FRONT), front = fm ? fm[1] : '', body = fm ? text.slice(fm[0].length) : text;
      const rel = relative(root, full).split(sep).join('/');
      const chat = Boolean(field(front, 'conversation_id'));
      if (!chat && !all) continue;
      if (body.replace(/\s+/g, ' ').length < MIN_CHARS) continue;
      const updated = Date.parse(field(front, 'updated') || field(front, 'created') || '') || statSync(full).mtimeMs;
      out.push({
        key: noteKey(front, rel), rel, hash: noteHash(raw), chat, body, updated,
        title: field(front, 'title') || rel.split('/').pop().replace(/\.(md|markdown)$/i, ''),
        created: field(front, 'created') || '', arm: rel.includes('/') ? rel.split('/')[0] : '',
      });
    }
  };
  walk(root);
  return out.sort((a, b) => b.updated - a.updated || (a.rel < b.rel ? -1 : 1));
}

// What the model reads: for a chat, your prompts (the section headings) and its start and end, code left out.
export function digestOf(note) {
  const body = note.body
    .replace(NAV, '')
    .replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1[ \t]*$/gm, '[code]')
    .replace(/\n{3,}/g, '\n\n').trim();
  const prompts = note.chat ? [...body.matchAll(/^##\s+(.+)$/gm)].map(m => m[1].trim().slice(0, 150)) : [];
  const listed = prompts.length > 40 ? [...prompts.slice(0, 10), `… ${prompts.length - 40} more …`, ...prompts.slice(-30)] : prompts;
  const head = [`Title: ${note.title}`, note.created ? `Started: ${note.created.slice(0, 10)}` : '', `Last active: ${new Date(note.updated).toISOString().slice(0, 10)}`,
    note.arm ? `Topic area: ${note.arm}` : '', listed.length ? `Prompts, in order (${prompts.length}):\n${listed.map(p => `- ${p}`).join('\n')}` : ''].filter(Boolean).join('\n');
  const room = Math.max(4_000, DIGEST_MAX - head.length);
  const text = body.length <= room ? body : `${body.slice(0, Math.round(room * 0.25))}\n\n[… middle left out …]\n\n${body.slice(-Math.round(room * 0.75))}`;
  // a key pasted into a chat stays out of what the model reads, so it can't land in a summary
  return redact(`${head}\n\n${note.chat ? 'The chat' : 'The note'}:\n${text}`);
}

export function summaryMessages(note, owner = 'the user') {
  const who = owner && owner !== 'Me' ? owner : 'the user';
  return [
    { role: 'system', content: `You summarize one of ${who}'s past ${note.chat ? 'chats with an AI assistant' : 'notes'} for ${who}'s own reference. ` +
      'In a chat, the "## " headings are what he asked and the text under each is the assistant\'s answer. Reply in exactly this format and nothing else:\n' +
      'GIST: one or two sentences on what it was about and where it ended up.\n' +
      `DECIDED:\n- each thing ${who} decided, chose, concluded or did (${who}'s own choices, not ideas the assistant only suggested)\n` +
      'OPEN:\n- each question, task or next step still open at the end\n' +
      `Write "- none" under a heading with nothing in it. At most ${ITEMS - 1} items per list, each under 20 words. Plain text, no other headings, no preamble.` },
    { role: 'user', content: digestOf(note) },
  ];
}

const strip = text => String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
// The model's reply as { gist, decided, open }, or null when it isn't in the asked-for shape.
export function parseSummary(text) {
  const t = strip(text).replace(/\*\*/g, '');
  const gist = t.match(/(?:^|\n)\s*GIST\s*:\s*([\s\S]*?)(?=\n\s*(?:DECIDED|OPEN)\s*:|$)/i)?.[1];
  const list = name => {
    const block = t.match(new RegExp(`(?:^|\\n)\\s*${name}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*(?:GIST|DECIDED|OPEN)\\s*:|$)`, 'i'))?.[1];
    if (block === undefined) return null;
    return redact(block).split('\n').map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(l => l && !/^(none|nothing|n\/a)\.?$/i.test(l))
      .map(l => (l.length > ITEM_MAX ? l.slice(0, ITEM_MAX - 1).replace(/\s+\S*$/, '') + '…' : l)).slice(0, ITEMS);
  };
  const decided = list('DECIDED'), open = list('OPEN');
  const g = redact(gist || '').replace(/\s+/g, ' ').trim();
  if (!g || decided === null || open === null) return null;
  return { gist: g.length > GIST_MAX ? g.slice(0, GIST_MAX - 1).replace(/\s+\S*$/, '') + '…' : g, decided, open };
}

function save(out, data) {
  writeFileSync(out + '.tmp', JSON.stringify(data));
  renameSync(out + '.tmp', out);
}

export async function summarizeNotes({ notes, out, model, ollama, owner = '', minutes = 0, limit = 0, all = false, redo = false, timeoutMs, index, jobs, settingsPath, pauseFlag, route, log = console.log }) {
  const root = resolve(notes), outPath = resolve(out);
  const r = relative(root, outPath);
  if (r === '' || (!r.startsWith('..') && !isAbsolute(r))) throw new Error('summaries.json must be outside the notes folder');
  let data = { app: SUMMARY_APP, version: 1, notes: {} };
  if (existsSync(outPath)) {
    try { const old = JSON.parse(readFileSync(outPath, 'utf8')); if (old?.app === SUMMARY_APP) data = old; else throw new Error(); }
    catch { throw new Error(`${outPath} already exists and wasn't written by this script, so it won't be replaced`); }
  }
  data.notes ||= {};
  route ||= createRouter({ model, ollama, timeoutMs, jobs, settingsPath,
    pauseFlag,
    ...(index ? { brain: { index, notes: root, arms: process.env.SECOND_BRAIN_ARMS || '' } } : {}) });
  const all_ = readNotes(root, { all });
  const todo = all_.filter(n => redo || data.notes[n.key]?.hash !== n.hash);
  const stats = { notes: all_.length, done: 0, failed: 0, left: todo.length, model: model || 'router' };
  if (!todo.length) { log(`All ${all_.length} summaries are up to date.`); return stats; }
  const started = Date.now(), deadline = minutes > 0 ? started + minutes * 60_000 : Infinity;
  log(`${todo.length} of ${all_.length} ${all ? 'notes' : 'chats'} need a summary; ${stats.model} writes them, newest first.`);
  for (const note of todo) {
    if (Date.now() >= deadline || (limit > 0 && stats.done + stats.failed >= limit)) break;
    let summary = null, result;
    const messages = summaryMessages(note, owner);
    try {
      result = await route(messages, { kind: 'summary' });
      summary = parseSummary(result.answer);
      // one more try, reminded of the format, before giving up on this one for now
      if (!summary) {
        result = await route([...messages, { role: 'user', content: 'Use exactly the GIST:, DECIDED: and OPEN: format.' }], { kind: 'summary' });
        summary = parseSummary(result.answer);
      }
    } catch (e) {
      log(`  couldn't summarize "${note.title}": ${e.message}`);
    }
    stats.left--;
    if (!summary) { stats.failed++; continue; }
    data.notes[note.key] = { hash: note.hash, model: result.model, provider: result.provider, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), title: note.title, ...summary };
    data.built = Date.now();
    save(outPath, data);
    stats.done++;
    if (stats.done % 10 === 0) {
      const per = (Date.now() - started) / (stats.done + stats.failed);
      log(`  ${stats.done} written, ${stats.left} to go (about ${Math.max(1, Math.round(per * stats.left / 60_000))} min left)`);
    }
  }
  return stats;
}

// ---- command line ----

async function main(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--out', '--model', '--ollama', '--owner', '--minutes', '--limit', '--index', '--jobs', '--settings', '--pause-flag'].includes(a)) opts[a.slice(2)] = argv[++i];
    else if (a === '--all' || a === '--redo') opts[a.slice(2)] = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else opts._.push(a);
  }
  if (opts.help || !opts._[0] || !opts.out) {
    console.log('Usage: node scripts/summarize-notes.mjs <notes folder> --out summaries.json [--model qwen3:14b] [--owner "Your name"] [--ollama http://127.0.0.1:11434] [--index brain-index.json] [--jobs .pipeline/delegations] [--settings settings.json] [--pause-flag gaming.flag] [--minutes 20] [--limit 50] [--all] [--redo]');
    return opts.help ? 0 : 1;
  }
  try {
    const s = await summarizeNotes({ notes: opts._[0], out: opts.out, model: opts.model, ollama: opts.ollama,
      index: opts.index, jobs: opts.jobs, settingsPath: opts.settings, pauseFlag: opts['pause-flag'],
      owner: opts.owner || '', minutes: Number(opts.minutes) || 0, limit: Number(opts.limit) || 0, all: opts.all, redo: opts.redo });
    if (s.done || s.failed) console.log(`Wrote ${s.done} summaries with ${s.model}${s.failed ? `; ${s.failed} came back in the wrong shape and will be tried again next time` : ''}.${s.left ? ` ${s.left} still to do: run this again to go on.` : ''}`);
    return 0;
  } catch (e) {
    console.error(`Error: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(code => { process.exitCode = code; });
