#!/usr/bin/env node
// Turns a Claude data export into Markdown notes for Second Brain, in the same shape as the ChatGPT import: one
// note per chat holding the thread you ended up with, each of your prompts a section (a planet in the galaxy).
// Projects and what Claude remembers about you become notes of their own.
//
//   node scripts/import-claude.mjs <export .zip, folder or conversations.json> --out <notes folder>
//        [--owner "Your name"] [--topics topics.json] [--tz America/New_York]
//        [--no-projects] [--no-memory] [--no-related] [--dry-run]
//
// Request the export on claude.ai (Settings, Privacy, Export data); the zip can be read as it is. --topics is a
// JSON object from a chat's ID, "project:<project ID>" or "memory" to a folder name (each top-level folder becomes
// an arm of the galaxy). A chat with no topic goes where its project went, everything else in Claude/.
//
// Rerunning it on a newer export updates the same notes by ID. It never deletes a note, and it leaves alone any
// note you have edited since it was written.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve, relative, sep, isAbsolute, basename, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  openZip, exportKind, clean, flattenHeadings, liftHeadings, closeFences, headingFor, quote, escapeInline, yamlString,
  fileBlock, withHash, hashOf, safeName, safeFolder, placementOf, keepPlacement, readHead, localDay, relatedChats, CODE_LANG, looksLikeCode, SOLO_MIN, TEXT_MIN,
} from './import-chatgpt.mjs';

export const DEFAULT_FOLDER = 'Claude';
// An artifact or file Claude wrote is kept in full up to this many characters. Attachments follow the ChatGPT
// importer's 20,000 (FILE_MAX).
export const DOC_MAX = 40_000;
// A call to a tool this importer doesn't know is kept when its input holds a document at least this long.
const UNKNOWN_DOC_MIN = 200;
// Front matter keys that identify an imported note, so a rerun finds it wherever you moved it.
const KEYS = ['conversation_id', 'claude_project', 'claude_memory'];

// ---- reading the export ----

// The export's JSON files by name, from the zip (read in place), the folder, the folder one level down, or a bare
// conversations.json.
function exportSource(input) {
  if (typeof input !== 'string') {
    const zip = input;
    return { label: basename(zip.path), list: () => [...zip.entries.keys()], read: name => zip.read(name)?.toString('utf8') ?? null, find: base => zip.find(base) };
  }
  const path = resolve(input);
  if (!existsSync(path)) throw new Error(`${path} doesn't exist`);
  if (statSync(path).isFile()) {
    return { label: path, list: () => ['conversations.json'], read: name => (name === 'conversations.json' ? readFileSync(path, 'utf8') : null), find: base => (base === 'conversations.json' ? base : null) };
  }
  const names = [];
  const add = (dir, prefix) => { try { for (const f of readdirSync(dir, { withFileTypes: true })) if (f.isFile()) names.push(prefix + f.name); } catch { /* unreadable: skipped */ } };
  add(path, '');
  for (const d of readdirSync(path, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) add(join(path, d.name), `${d.name}/`);
  return {
    label: path, list: () => names,
    read: name => readFileSync(join(path, ...name.split('/')), 'utf8'),
    find: base => names.find(n => n === base) || names.find(n => n.split('/').pop() === base) || null,
  };
}

function parseJson(source, name) {
  const text = source.read(name);
  if (text == null) throw new Error(`can't read ${name} in ${source.label}`);
  try { return JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw new Error(`${name} in ${source.label} isn't valid JSON (${e.message})`); }
}

const when = v => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? t : 0; };
export const isoOf = v => { const t = when(v); return t ? new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z') : null; };

// { conversations, projects, memory: { text, projects: {id: text} } | null, malformed }
export function loadExport(input) {
  if (typeof input === 'string' && /\.zip$/i.test(input) && existsSync(input) && statSync(input).isFile()) {
    const zip = openZip(resolve(input));
    try { return loadExport(zip); } finally { zip.close(); }
  }
  const source = exportSource(input);
  const lists = source.list().filter(n => /(^|\/)conversations(-\d+)?\.json$/i.test(n)).sort();
  if (!lists.length) throw new Error(`no conversations.json in ${source.label}. Is this a Claude data export?`);
  const byId = new Map();
  let malformed = 0;
  for (const name of lists) {
    const data = parseJson(source, name);
    const list = Array.isArray(data) ? data : Array.isArray(data?.conversations) ? data.conversations : null;
    if (!list) throw new Error(`${name} in ${source.label} doesn't hold a list of conversations`);
    for (const conv of list) {
      const id = conv?.uuid ? String(conv.uuid) : '';
      if (!id || !Array.isArray(conv.chat_messages)) { malformed++; continue; }
      const prev = byId.get(id);
      if (!prev || when(conv.updated_at) >= when(prev.updated_at)) byId.set(id, conv);
    }
  }
  const optional = base => { const name = source.find(base); try { return name ? parseJson(source, name) : null; } catch { return null; } };
  // the starter project every account gets is Anthropic's sample, not yours
  const listed = optional('projects.json');
  const projects = (Array.isArray(listed) ? listed : []).filter(p => p?.uuid && !p.is_starter_project);
  let memory = null;
  const mem = optional('memories.json');
  for (const m of Array.isArray(mem) ? mem : mem ? [mem] : []) {
    if (!m || typeof m !== 'object') continue;
    memory ??= { text: '', projects: {} };
    if (typeof m.conversations_memory === 'string' && m.conversations_memory.trim()) memory.text = [memory.text, m.conversations_memory.trim()].filter(Boolean).join('\n\n');
    for (const [id, text] of Object.entries(m.project_memories || {})) if (typeof text === 'string' && text.trim()) memory.projects[id] = text.trim();
  }
  return { conversations: [...byId.values()], projects, memory, malformed };
}

// The thread you saw. Exports so far list a chat's messages in order. If they carry parent_message_uuid, an
// edited prompt or a retried answer left a branch: follow the chat's current leaf (or its newest one) back
// to the start.
export function claudeThread(conv) {
  const msgs = (conv.chat_messages || []).filter(m => m && typeof m === 'object');
  if (!msgs.some(m => m.parent_message_uuid)) {
    return msgs.every(m => Number.isInteger(m.index)) ? [...msgs].sort((a, b) => a.index - b.index) : msgs;
  }
  const byId = new Map(msgs.filter(m => m.uuid).map(m => [m.uuid, m]));
  const parents = new Set(msgs.map(m => m.parent_message_uuid).filter(Boolean));
  let leaf = byId.get(conv.current_leaf_message_uuid);
  if (!leaf) for (const m of msgs) if (!parents.has(m.uuid) && (!leaf || when(m.created_at) >= when(leaf.created_at))) leaf = m;
  const path = [], seen = new Set();
  for (let m = leaf; m && !seen.has(m); m = byId.get(m.parent_message_uuid)) { seen.add(m); path.push(m); }
  return path.reverse();
}

// ---- documents Claude wrote: artifacts and files ----
// An artifact is created, then edited (old_str -> new_str) or rewritten; a file is created, then edited with
// str_replace. The note keeps each one's final version once, where it last changed, and names it where it began.

const ARTIFACT_TYPES = {
  'text/markdown': { prose: true }, 'text/plain': { prose: true }, 'text/html': { lang: 'html' }, 'image/svg+xml': { lang: 'svg' },
  'application/vnd.ant.react': { lang: 'jsx' }, 'application/vnd.ant.mermaid': { lang: 'mermaid' },
};
const kindOfType = (type, language) => ARTIFACT_TYPES[type] || { lang: String(language || '').replace(/[^\w+#-]/g, '') };
const kindOfPath = path => {
  const ext = (String(path).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (/^(md|markdown|txt)$/.test(ext)) return { prose: true };
  return { lang: CODE_LANG[ext] ?? (ext === 'jsx' || ext === 'tsx' ? ext : ext === 'svg' ? 'svg' : ext.replace(/[^\w]/g, '')) };
};

// pieces of one assistant message: { text } | { code, lang } | { doc: key }, with each document's state updated.
// leftOut counts the tool calls that aren't kept, by tool name.
function assistantPieces(msg, docs, leftOut = new Map()) {
  const pieces = [];
  const docEvent = (key, update) => {
    const d = docs.get(key) || { key, title: '', content: '', kind: { lang: '' }, file: false, events: 0, broken: false };
    update(d);
    d.events++;
    docs.set(key, d);
    pieces.push({ doc: key, event: d.events });
  };
  const text = raw => {
    // artifacts written inline (older exports) and hidden reasoning tags
    const rest = String(raw).replace(/<antThinking>[\s\S]*?(<\/antThinking>|$)/g, '');
    let last = 0;
    for (const m of rest.matchAll(/<antArtifact\b([^>]*)>([\s\S]*?)(?:<\/antArtifact>|$)/g)) {
      pieces.push({ text: rest.slice(last, m.index) });
      const attr = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map(a => [a[1], a[2]]));
      docEvent(`artifact:${attr.identifier || attr.title || 'untitled'}`, d => {
        d.title = attr.title || d.title || 'Artifact'; d.kind = kindOfType(attr.type, attr.language); d.content = m[2].replace(/^\n|\n$/g, '');
      });
      last = m.index + m[0].length;
    }
    pieces.push({ text: rest.slice(last) });
  };
  for (const b of blocksOf(msg)) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text') { text(b.text ?? ''); continue; }
    if (b.type !== 'tool_use') {
      // thinking, tool results, token budgets and anything unknown without text of its own are left out
      if (!['thinking', 'redacted_thinking', 'tool_result', 'token_budget'].includes(b.type) && typeof b.text === 'string') text(b.text);
      continue;
    }
    const input = b.input && typeof b.input === 'object' ? b.input : {};
    const name = String(b.name || '');
    if (name === 'artifacts') {
      const key = `artifact:${input.id || input.title || 'untitled'}`;
      const command = String(input.command || 'create');
      if (command === 'update') {
        if (!docs.has(key)) continue;
        docEvent(key, d => {
          const from = String(input.old_str ?? ''), to = String(input.new_str ?? '');
          if (from && d.content.includes(from)) d.content = d.content.replace(from, () => to); else d.broken = true;
        });
      } else if (typeof input.content === 'string') {
        docEvent(key, d => {
          d.title = clean(input.title || '') || d.title || 'Artifact';
          if (input.type || input.language || !d.events) d.kind = kindOfType(input.type, input.language);
          d.content = input.content; d.broken = false;
        });
      }
    } else if (name === 'create_file' && typeof input.file_text === 'string' && input.path) {
      docEvent(`file:${input.path}`, d => { d.title = basename(String(input.path)); d.kind = kindOfPath(input.path); d.file = true; d.content = input.file_text; d.broken = false; });
    } else if ((name === 'str_replace' || name === 'str_replace_editor') && input.path && docs.has(`file:${input.path}`) && input.old_str != null) {
      docEvent(`file:${input.path}`, d => {
        const from = String(input.old_str), to = String(input.new_str ?? '');
        if (from && d.content.includes(from)) d.content = d.content.replace(from, () => to); else d.broken = true;
      });
    } else if (name === 'repl' && typeof input.code === 'string' && input.code.trim()) {
      // the analysis tool: code Claude ran, kept like the Python ChatGPT ran
      pieces.push({ code: input.code.trim(), lang: 'javascript' });
    } else if (typeof input.content === 'string' && input.content.trim().length >= UNKNOWN_DOC_MIN) {
      // a tool this importer doesn't know that wrote a document (newer artifact kinds, a doc in a connected app):
      // kept like an artifact, under the tool's name
      docEvent(`tool:${name}:${input.id || input.path || input.title || input.name || 'untitled'}`, d => {
        d.title = clean(String(input.title || input.name || (input.path ? basename(String(input.path)) : '') || '')) || d.title || 'Untitled';
        d.kind = input.path ? kindOfPath(input.path) : kindOfType(input.type, input.language);
        d.label = name || 'Document'; d.content = input.content; d.broken = false;
      });
    } else {
      // searches, fetches, past-chat lookups, memory, commands and everything else: left out, but counted
      const key = name || 'unnamed';
      leftOut.set(key, (leftOut.get(key) || 0) + 1);
    }
  }
  return pieces;
}

const blocksOf = m => (Array.isArray(m.content) && m.content.length ? m.content : typeof m.text === 'string' ? [{ type: 'text', text: m.text }] : []);

const fenced = (text, lang = '') => {
  const run = Math.max(0, ...(text.match(/^[ \t]*(`{3,}|~{3,})/gm) || []).map(f => f.trim().length));
  const fence = '`'.repeat(Math.max(3, run + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
};

function docBlock(d, { flatten = true } = {}) {
  let shown = d.content.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
  if (shown.length > DOC_MAX) shown = shown.slice(0, DOC_MAX).replace(/\n[^\n]*$/, '');
  const rest = d.content.trim().length - shown.length;
  const body = d.kind.prose ? closeFences(flatten ? flattenHeadings(shown) : shown) : fenced(shown, d.kind.lang);
  return [
    `**${escapeInline(d.file ? 'File' : d.label || 'Artifact')}: ${escapeInline(d.title)}**`,
    body,
    rest > 0 ? `*… ${rest.toLocaleString('en-US')} more characters not included*` : '',
    d.broken ? '*Some of the edits Claude made to it could not be applied, so this version may be missing them.*' : '',
  ].filter(Boolean).join('\n\n');
}

// ---- your messages: text, pasted text and attached files ----

function humanMessage(msg) {
  const parts = blocksOf(msg).filter(b => b && b.type !== 'tool_result' && typeof b.text === 'string').map(b => b.text);
  const text = closeFences(flattenHeadings(clean(parts.join('\n\n'))));
  const attached = [], files = [];
  for (const a of Array.isArray(msg.attachments) ? msg.attachments : []) {
    if (!a || typeof a !== 'object') continue;
    const name = String(a.file_name || '').replace(/\s+/g, ' ').trim() || 'Pasted text';
    attached.push(name);
    const content = typeof a.extracted_content === 'string' ? a.extracted_content.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '') : '';
    if (content) {
      const ext = name.split('.').pop().toLowerCase();
      const code = ext in CODE_LANG && ext !== 'log' ? true : looksLikeCode(content);
      files.push({ id: `att-${createHash('sha256').update(name + '\0' + content).digest('hex').slice(0, 16)}`, name, text: content, code, lang: code ? CODE_LANG[ext] || '' : '' });
    }
  }
  for (const f of [...(Array.isArray(msg.files) ? msg.files : []), ...(Array.isArray(msg.files_v2) ? msg.files_v2 : [])]) {
    const name = String(f?.file_name || '').replace(/\s+/g, ' ').trim();
    if (name && !attached.includes(name)) attached.push(name);
  }
  if (!text && !attached.length) return null;
  return { role: 'user', text, attached, files, at: when(msg.created_at) / 1000 };
}

// ---- one chat as a note ----

export function renderClaudeChat(conv, { owner = 'Me', related = [], project = null, tz } = {}) {
  const id = String(conv.uuid);
  const thread = claudeThread(conv);
  const docs = new Map(), leftOut = new Map();
  const items = [];
  for (const m of thread) {
    if (m.sender === 'human') { const h = humanMessage(m); if (h) items.push(h); }
    else if (m.sender === 'assistant') items.push({ role: 'assistant', pieces: assistantPieces(m, docs, leftOut) });
  }
  const render = pieces => pieces.map(p => {
    if (p.text !== undefined) return closeFences(flattenHeadings(clean(p.text)));
    if (p.code) return fenced(p.code, p.lang);
    const d = docs.get(p.doc);
    if (p.event === d.events) return docBlock(d);
    if (p.event === 1) return `*${escapeInline(d.file ? 'File' : d.label || 'Artifact')}: ${escapeInline(d.title)}. Its latest version is further down.*`;
    return '';
  }).filter(s => s.trim()).join('\n\n');

  const turns = [], intro = [];
  for (const m of items) {
    const last = turns[turns.length - 1];
    if (m.role === 'user' && last && !last.answer.length) {
      last.prompt = [last.prompt, m.text].filter(Boolean).join('\n\n');
      last.attached.push(...m.attached);
      last.files.push(...m.files);
    } else if (m.role === 'user') turns.push({ prompt: m.text, attached: [...m.attached], files: [...m.files], answer: [], at: m.at });
    else { const text = render(m.pieces); if (text) (last ? last.answer : intro).push(text); }
  }
  if (!turns.length) {
    // nothing typed: kept only if the answers hold something, with their own headings as sections
    const piece = p => (p.text !== undefined ? closeFences(clean(p.text)) : p.code ? fenced(p.code, p.lang)
      : p.event === docs.get(p.doc).events ? docBlock(docs.get(p.doc), { flatten: false }) : '');
    const solo = items.filter(m => m.role === 'assistant').map(m => liftHeadings(m.pieces.map(piece).filter(s => s.trim()).join('\n\n'))).filter(Boolean);
    if (solo.join('').length < SOLO_MIN) return null;
    intro.splice(0, intro.length, ...solo);
  } else {
    const longPrompt = p => (p.includes('\n') || p.length > 72 ? p.length : 0);
    const size = intro.join('').length + turns.reduce((n, t) => n + t.answer.join('').length + longPrompt(t.prompt) + t.files.reduce((f, x) => f + x.text.length, 0), 0);
    if (size < TEXT_MIN) return null;
  }

  // a chat Claude never named takes its name from the first thing you asked
  let title = clean(conv.name || '');
  if ((!title || /^(new chat|new conversation|untitled)$/i.test(title)) && turns.length) {
    const typed = turns.find(t => t.prompt);
    const first = (typed?.prompt || (turns[0].attached.length ? `Attached: ${turns[0].attached.join(', ')}` : ''))
      .split('\n').map(l => l.replace(/^[\s>#*+-]+/, '').replace(/[*_`\\]/g, '').trim()).find(Boolean) || '';
    if (first) {
      const cut = first.length > 60 ? first.slice(0, 60).replace(/\s+\S*$/, '') + '…' : first;
      title = cut.charAt(0).toUpperCase() + cut.slice(1);
    }
  }
  title ||= 'Untitled chat';

  const linkTo = ({ stem, title: t }) => `[[${stem}|${String(t).replace(/[[\]|#^]/g, '').trim() || stem}]]`;
  const summary = typeof conv.summary === 'string' ? conv.summary.trim() : '';
  if (summary) intro.unshift(`**Summary, written by Claude**\n\n${quote(closeFences(flattenHeadings(clean(summary))))}`);
  if (related.length) intro.unshift(`*Related: ${related.map(linkTo).join(' · ')}*`);
  if (project?.stem) intro.unshift(`*In the Claude project ${linkTo(project)}.*`);

  const created = isoOf(conv.created_at) || isoOf(thread.find(m => m.created_at)?.created_at) || '1970-01-01T00:00:00Z';
  const updated = isoOf(conv.updated_at) || created;
  const perDay = new Map();
  for (const t of turns) if (t.at > 0) { const day = localDay(t.at, tz); perDay.set(day, (perDay.get(day) || 0) + 1); }
  const activity = [...perDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, n]) => `${day}:${n}`).join(' ');
  const model = String(conv.model || '').replace(/[^\w.:-]/g, '');
  const front = [
    '---',
    `title: ${yamlString(title)}`,
    `created: ${created}`,
    `updated: ${updated}`,
    'source: claude',
    `author: ${yamlString(`${owner} and Claude`)}`,
    `conversation_id: ${id.replace(/[^\w.-]/g, '')}`,
    ...(model ? [`model: ${model}`] : []),
    ...(project ? [`project: ${yamlString(project.name)}`, `project_id: ${String(project.id).replace(/[^\w.-]/g, '')}`] : []),
    `tags: [claude${conv.is_starred ? ', starred' : ''}]`,
    ...(activity ? [`activity: ${activity}`] : []),
    '---',
  ];
  const body = [];
  if (intro.length) body.push(intro.join('\n\n'), '');
  const shown = new Set();
  turns.forEach((t, k) => {
    const label = t.attached.length ? `Attached: ${t.attached.join(', ')}` : '';
    body.push(`## ${headingFor(t.prompt || label, k + 1)}`, '');
    if (t.prompt.includes('\n') || t.prompt.length > 72) body.push(quote(t.prompt), '');
    if (label && t.prompt) body.push(`*${escapeInline(label)}*`, '');
    for (const f of t.files) if (!shown.has(f.id)) { shown.add(f.id); body.push(fileBlock(f), ''); }
    if (t.answer.length) body.push(t.answer.join('\n\n'), '');
  });
  const markdown = front.join('\n') + '\n\n' + body.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  const signal = [title, title, title, turns.map(t => [t.prompt, ...t.attached].join(' ')).join('\n').slice(0, 8_000),
    [...intro, ...turns.flatMap(t => t.answer)].join('\n').slice(0, 12_000)].join('\n');
  return { id, title, created, updated, turns: turns.length, markdown, signal, leftOut };
}

// ---- projects and memory ----

export const projectTitle = p => `${clean(p.name || '') || 'Untitled'} (Claude project)`;

export function renderProject(p, { owner = 'Me', chats = [], memory = '' } = {}) {
  const linkTo = ({ stem, title }) => `[[${stem}|${String(title).replace(/[[\]|#^]/g, '').trim() || stem}]]`;
  const description = clean(p.description || '');
  const instructions = clean(p.prompt_template || '');
  const docs = (Array.isArray(p.docs) ? p.docs : []).filter(d => d && (d.filename || d.file_name));
  const body = [];
  if (description) body.push(closeFences(flattenHeadings(description)), '');
  if (instructions) body.push('## Instructions', '', quote(closeFences(flattenHeadings(instructions))), '');
  if (docs.length) {
    body.push('## Knowledge files', '');
    for (const d of docs) {
      const name = String(d.filename || d.file_name).replace(/\s+/g, ' ').trim();
      const text = typeof d.content === 'string' ? d.content.replace(/\r\n?/g, '\n').trim() : '';
      if (!text) { body.push(`- ${escapeInline(name)}`); continue; }
      const ext = name.split('.').pop().toLowerCase();
      const code = ext in CODE_LANG && ext !== 'log' ? true : looksLikeCode(text);
      body.push('', fileBlock({ name, text, code, lang: code ? CODE_LANG[ext] || '' : '' }), '');
    }
    body.push('');
  }
  if (memory) body.push('## What Claude remembers about it', '', closeFences(flattenHeadings(clean(memory))), '');
  if (chats.length) body.push('## Chats', '', ...chats.map(c => `- ${c.created.slice(0, 10)} ${linkTo(c)}`), '');
  if (!body.join('').trim()) return null;
  const created = isoOf(p.created_at) || '1970-01-01T00:00:00Z';
  const updated = isoOf(p.updated_at) || created;
  const front = [
    '---', `title: ${yamlString(projectTitle(p))}`, `created: ${created}`, `updated: ${updated}`, 'source: claude',
    `author: ${yamlString(`${owner} and Claude`)}`, `claude_project: ${String(p.uuid).replace(/[^\w.-]/g, '')}`, 'tags: [claude, claude-project]', '---',
  ];
  return front.join('\n') + '\n\n' + body.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function renderMemory(text, { updated } = {}) {
  const at = updated || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const front = ['---', 'title: "What Claude remembers"', `created: ${at}`, `updated: ${at}`, 'source: claude', 'author: "Claude"',
    'ai_generated: true', 'claude_memory: account', 'tags: [claude, memory]', '---'];
  // its own headings are its sections
  return front.join('\n') + '\n\n' + closeFences(liftHeadings(clean(text))).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ---- writing notes, updating by ID ----

// key -> path for every note an import wrote: "conversation_id:<id>", "claude_project:<id>", "claude_memory:account".
// Also each chat note's title and what it's about, for finding related chats across both services.
function vaultNotes(out) {
  const found = new Map(), chats = [];
  if (!existsSync(out)) return { found, chats };
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!/\.md$/i.test(entry.name)) continue;
      const head = readHead(path, 65_536);
      if (!/^---\r?\n/.test(head)) continue;
      const cut = head.search(/\r?\n---\r?\n/), front = cut > 0 ? head.slice(0, cut) : head;
      for (const key of KEYS) {
        const v = front.match(new RegExp(`^${key}:\\s*(\\S+)\\s*$`, 'm'))?.[1];
        if (v) found.set(`${key}:${v}`, path);
      }
      const id = front.match(/^conversation_id:\s*(\S+)\s*$/m)?.[1];
      if (id && !/^source:\s*claude\s*$/m.test(front)) {
        let title = front.match(/^title:\s*(.*)$/m)?.[1]?.trim() || basename(path, '.md');
        if (/^["']/.test(title)) title = title.slice(1, -1);
        const body = cut > 0 ? head.slice(cut).replace(/^\r?\n---\r?\n/, '') : '';
        const heads = [...body.matchAll(/^##\s+(.*)$/gm)].map(m => m[1]).join('\n');
        chats.push({ id, path, title, text: [title, title, title, heads.slice(0, 8_000), body.replace(/^##.*$/gm, '').slice(0, 12_000)].join('\n') });
      }
    }
  };
  walk(out);
  return { found, chats };
}

export function importClaudeExport(options) {
  const inputPath = resolve(options.input);
  if (!existsSync(inputPath)) throw new Error(`${inputPath} doesn't exist`);
  const zip = statSync(inputPath).isFile() && /\.zip$/i.test(inputPath) ? openZip(inputPath) : null;
  try { return importInto(options, inputPath, zip); } finally { zip?.close(); }
}

function importInto({ out, topics = {}, owner = 'Me', dryRun = false, related = true, projects: withProjects = true, memory: withMemory = true, tz }, inputPath, zip) {
  const outPath = resolve(out);
  const inside = (child, parent) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  if (statSync(inputPath).isDirectory() && inside(outPath, inputPath)) throw new Error('the notes folder must not be inside the export folder');
  if (exportKind(zip || inputPath) === 'chatgpt') throw new Error(`${inputPath} is a ChatGPT export. Import it with scripts/import-chatgpt.mjs.`);
  const data = loadExport(zip || inputPath);
  const { found, chats: others } = vaultNotes(outPath);
  const stats = { conversations: data.conversations.length, malformed: data.malformed, empty: 0, projects: 0, memory: false, created: 0, updated: 0, unchanged: 0, keptEdits: 0, written: [], leftOut: {} };
  const taken = new Set([...found.values()].map(p => p.toLowerCase()));
  const place = (key, folder, stem, idTail) => {
    let path = found.get(key);
    if (path) return path;
    path = join(outPath, safeFolder(folder), `${stem}.md`);
    if (existsSync(path) || taken.has(path.toLowerCase())) path = join(outPath, safeFolder(folder), `${stem} (${idTail}).md`);
    taken.add(path.toLowerCase());
    return path;
  };
  const stemOf = path => basename(path).replace(/\.md$/i, '');

  // projects first, so chats can link to theirs and go where they went
  const projectOf = c => String(c.project_uuid || c.project?.uuid || '');
  const projects = new Map(withProjects ? data.projects.map(p => [String(p.uuid), p]) : []);
  const projectPath = new Map();
  for (const [pid, p] of projects) projectPath.set(pid, place(`claude_project:${pid.replace(/[^\w.-]/g, '')}`, topics[`project:${pid}`] || DEFAULT_FOLDER, safeName(projectTitle(p)), pid.slice(0, 8)));

  const sorted = data.conversations.sort((a, b) => when(a.created_at) - when(b.created_at));
  const where = new Map(), titles = new Map(), docs = [];
  for (const conv of sorted) {
    const chat = renderClaudeChat(conv, { owner, tz });
    if (!chat) continue;
    const pid = projectOf(conv);
    const folder = topics[chat.id] || (projectPath.has(pid) ? (topics[`project:${pid}`] || DEFAULT_FOLDER) : DEFAULT_FOLDER);
    where.set(chat.id, place(`conversation_id:${chat.id.replace(/[^\w.-]/g, '')}`, folder, `${chat.created.slice(0, 10)} ${safeName(chat.title)}`, chat.id.slice(0, 8)));
    titles.set(chat.id, chat.title);
    docs.push({ id: chat.id, text: chat.signal });
  }
  // related chats, ChatGPT's included: the other service's notes are read from the notes folder
  const otherById = new Map(others.filter(o => !where.has(o.id)).map(o => [`other:${o.id}`, o]));
  const similar = related ? relatedChats([...docs, ...[...otherById].map(([id, o]) => ({ id, text: o.text }))]) : new Map();

  // a note this import wrote before is updated only if you haven't edited it since
  const existing = new Set(found.values());
  const write = (path, note) => {
    if (existing.has(path)) {
      const current = readFileSync(path, 'utf8');
      const recorded = current.match(/^import_hash: (\w+)\s*$/m)?.[1];
      if (recorded !== hashOf(current)) { stats.keptEdits++; return; }
      note = keepPlacement(note, placementOf(current));
      if (current.replace(/\r\n?/g, '\n') === note) { stats.unchanged++; return; }
      stats.updated++;
    } else stats.created++;
    stats.written.push(relative(outPath, path).split(sep).join('/'));
    if (!dryRun) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, note); }
  };

  const byProject = new Map();
  for (const conv of sorted) {
    const id = String(conv.uuid);
    if (!where.has(id)) { stats.empty++; continue; }
    const pid = projectOf(conv);
    const project = projectPath.has(pid) ? { id: pid, name: clean(projects.get(pid).name || '') || 'Untitled', title: projectTitle(projects.get(pid)), stem: stemOf(projectPath.get(pid)) } : null;
    const rel = (similar.get(id) || []).map(r => (where.has(r.id) ? { stem: stemOf(where.get(r.id)), title: titles.get(r.id) } : otherById.has(r.id) ? { stem: stemOf(otherById.get(r.id).path), title: otherById.get(r.id).title } : null)).filter(Boolean);
    const chat = renderClaudeChat(conv, { owner, tz, related: rel, project });
    for (const [tool, n] of chat.leftOut) stats.leftOut[tool] = (stats.leftOut[tool] || 0) + n;
    if (project) { if (!byProject.has(pid)) byProject.set(pid, []); byProject.get(pid).push({ stem: stemOf(where.get(id)), title: chat.title, created: chat.created }); }
    write(where.get(id), withHash(chat.markdown));
  }
  for (const [pid, p] of projects) {
    const note = renderProject(p, { owner, chats: byProject.get(pid) || [], memory: withMemory ? data.memory?.projects?.[pid] || '' : '' });
    if (!note) continue;
    stats.projects++;
    write(projectPath.get(pid), withHash(note));
  }
  if (withMemory && data.memory?.text) {
    const newest = sorted.reduce((t, c) => Math.max(t, when(c.updated_at)), 0);
    const path = place('claude_memory:account', topics.memory || DEFAULT_FOLDER, 'What Claude remembers', 'memory');
    stats.memory = true;
    const render = updated => withHash(renderMemory(data.memory.text, { updated }));
    let note = render(newest ? isoOf(newest) : undefined);
    // the same memory in a newer export isn't a change: the note keeps the date it was first seen
    if (existing.has(path)) {
      const current = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
      const same = render(current.match(/^updated: (\S+)$/m)?.[1]);
      if (hashOf(same) === hashOf(current)) note = same;
    }
    write(path, note);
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
    else if (a === '--no-projects') args.noProjects = true;
    else if (a === '--no-memory') args.noMemory = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else args._.push(a);
  }
  if (args.help || !args._[0] || !args.out) {
    console.log('Usage: node scripts/import-claude.mjs <export .zip, folder or conversations.json> --out <notes folder> [--owner "Your name"] [--topics topics.json] [--tz Area/City] [--no-projects] [--no-memory] [--no-related] [--dry-run]');
    return args.help ? 0 : 1;
  }
  try {
    if (args.tz) try { new Intl.DateTimeFormat('en-US', { timeZone: args.tz }); } catch { throw new Error(`"${args.tz}" isn't a time zone (try a name like America/New_York)`); }
    const topics = args.topics ? JSON.parse(readFileSync(args.topics, 'utf8')) : {};
    const s = importClaudeExport({ input: args._[0], out: args.out, topics, owner: args.owner || 'Me', dryRun: args.dryRun, related: !args.noRelated, projects: !args.noProjects, memory: !args.noMemory, tz: args.tz });
    console.log(`${s.conversations} chats in the export${s.malformed ? `, ${s.malformed} unreadable` : ''}${s.empty ? `, ${s.empty} skipped as empty` : ''}; ${s.projects} project(s)${s.memory ? ' and what Claude remembers' : ''}.`);
    console.log(`${args.dryRun ? 'Would write' : 'Wrote'} ${s.created} new and ${s.updated} updated notes; ${s.unchanged} unchanged; ${s.keptEdits} left alone because you edited them.`);
    const left = Object.entries(s.leftOut).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    if (left.length) console.log(`Tool calls not kept in the notes: ${left.slice(0, 12).map(([t, n]) => `${t} ${n}`).join(', ')}${left.length > 12 ? `, and ${left.length - 12} more kinds` : ''}. If one of these wrote something worth keeping, the importer has to learn that tool.`);
    return 0;
  } catch (e) {
    console.error(`Error: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
