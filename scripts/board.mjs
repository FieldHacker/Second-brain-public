// The shared task board: one small JSON file every assistant connected to the brain reads and writes live, so
// Argon (the user's ChatGPT voice assistant), Claude, Codex and the user can see what the others are doing, queue work for
// each other and pick up results. Tasks are kept 30 days after they close.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export const STATUSES = ['open', 'working', 'blocked', 'done', 'dropped'];
const CLOSED = new Set(['done', 'dropped']);
const KEEP_DAYS = 30, MAX_TASKS = 300, TEXT_MAX = 4000, LOG_MAX = 20;
const SECRET = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|\bpassword\s*[:=]\s*\S+)/i;

// one name per assistant, whatever its MCP client calls itself: the ChatGPT app (Argon) is argon
export function who(s) {
  const n = String(s || '').toLowerCase().replace(/[^\w.-]/g, '').slice(0, 30);
  if (/codex/.test(n)) return 'codex';
  if (/claude|anthropic/.test(n)) return 'claude';
  if (/argon|chatgpt|openai/.test(n)) return 'argon';
  return n;
}
const clean = (s, max = TEXT_MAX) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

export function createBoard(path, now = () => new Date()) {
  const load = () => {
    if (!existsSync(path)) return { tasks: [] };
    try { const s = JSON.parse(readFileSync(path, 'utf8')); return Array.isArray(s?.tasks) ? s : { tasks: [] }; } catch { return { tasks: [] }; }
  };
  const save = store => {
    const cut = +now() - KEEP_DAYS * 864e5;
    store.tasks = store.tasks.filter(t => !CLOSED.has(t.status) || Date.parse(t.updated) >= cut).slice(-MAX_TASKS);
    if (store.messages) store.messages = store.messages.filter(m => Date.parse(m.sent) >= cut).slice(-MAX_TASKS);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 1));
    renameSync(tmp, path);
  };
  const view = (t, full) => {
    const out = { id: t.id, title: t.title, for: t.for, from: t.from, status: t.status, created: t.created, updated: t.updated };
    if (t.details && full) out.details = t.details;
    if (t.result) out.result = full ? t.result : t.result.slice(0, 600);
    if (full) out.log = t.log;
    return out;
  };
  return {
    list({ for: forWho = '', status = '', id = '', days = 7, query = '' } = {}) {
      const store = load();
      if (id) {
        const t = store.tasks.find(x => x.id === id);
        return t ? { ok: true, task: view(t, true) } : { ok: false, error: `No task ${id}. Call task_board without an id to list them.` };
      }
      const since = +now() - days * 864e5, f = who(forWho), q = String(query || '').toLowerCase().trim();
      const tasks = store.tasks.filter(t => (!f || t.for === f || t.from === f)
        && (status ? t.status === status : !CLOSED.has(t.status) || Date.parse(t.updated) >= since)
        && (!q || `${t.title}\n${t.details}\n${t.result}`.toLowerCase().includes(q)))
        .sort((a, b) => (CLOSED.has(a.status) - CLOSED.has(b.status)) || b.updated.localeCompare(a.updated));
      return { ok: true, tasks: tasks.slice(0, 30).map(t => view(t, false)), more: Math.max(0, tasks.length - 30) };
    },
    post({ title = '', details = '', for: forWho = '' } = {}, via = '') {
      const t = { title: clean(title, 120).replace(/\s+/g, ' '), details: clean(details), for: who(forWho) || 'anyone' };
      if (!t.title) return { ok: false, error: 'A task needs a title.' };
      if (SECRET.test(`${t.title}\n${t.details}`)) return { ok: false, error: 'The board will not hold passwords, keys or other secrets.' };
      const when = now().toISOString();
      const task = { id: randomBytes(3).toString('hex'), ...t, from: who(via) || 'assistant', status: 'open', result: '', created: when, updated: when,
        log: [{ at: when, by: who(via) || 'assistant', status: 'open' }] };
      const store = load();
      store.tasks.push(task);
      save(store);
      return { ok: true, task: view(task, false) };
    },
    update({ id = '', status = '', note = '', result = '', for: forWho = '' } = {}, via = '') {
      if (status && !STATUSES.includes(status)) return { ok: false, error: `status is one of ${STATUSES.join(', ')}.` };
      if (!status && !note && !result && !forWho) return { ok: false, error: 'Give a status, a note, a result or who it is for.' };
      if (SECRET.test(`${note}\n${result}`)) return { ok: false, error: 'The board will not hold passwords, keys or other secrets.' };
      const store = load();
      const t = store.tasks.find(x => x.id === id);
      if (!t) return { ok: false, error: `No task ${id}. Call task_board for the ids.` };
      const when = now().toISOString(), entry = { at: when, by: who(via) || 'assistant' };
      if (status) t.status = entry.status = status;
      if (forWho) t.for = entry.for = who(forWho);
      if (note) entry.note = clean(note, 600);
      if (result) t.result = clean(result);
      t.updated = when;
      t.log = [...(t.log || []), entry].slice(-LOG_MAX);
      save(store);
      return { ok: true, task: view(t, false) };
    },
    // Direct messages between assistants (mainly Argon and the Claude coordinator): to, text, an optional reply_to,
    // read/unread per recipient. Reading your inbox marks what it returns as read.
    message({ to = '', text = '', reply_to = '' } = {}, via = '') {
      const m = { to: who(to), text: clean(text) };
      if (!m.to || !m.text) return { ok: false, error: 'A message needs to and text.' };
      if (SECRET.test(m.text)) return { ok: false, error: 'The board will not hold passwords, keys or other secrets.' };
      const store = load();
      store.messages ||= [];
      const parent = reply_to ? store.messages.find(x => x.id === reply_to) : null;
      if (reply_to && !parent) return { ok: false, error: `No message ${reply_to}.` };
      const msg = { id: randomBytes(3).toString('hex'), from: who(via) || 'assistant', ...m, thread: parent ? parent.thread : null, sent: now().toISOString(), read: null };
      msg.thread ||= msg.id;
      store.messages.push(msg);
      save(store);
      return { ok: true, sent: { id: msg.id, to: msg.to, thread: msg.thread } };
    },
    inbox({ for: forWho = '', all = false, thread = '', limit = 20, peek = false } = {}, via = '') {
      const me = who(forWho) || who(via);
      if (!me && !thread) return { ok: false, error: 'Say whose inbox: for (argon, claude, codex, user).' };
      const store = load();
      if (peek) {
        const unread = (store.messages || []).filter(m => (m.to === me || m.to === 'anyone') && !m.read);
        return { ok: true, unread: unread.length, from: [...new Set(unread.map(m => m.from))] };
      }
      const list = (store.messages || []).filter(m => thread ? m.thread === thread : (m.to === me || m.to === 'anyone') && (all || !m.read));
      const out = list.slice(-Math.min(Math.max(limit, 1), 50));
      const when = now().toISOString();
      let marked = false;
      for (const m of out) if (!m.read && (m.to === me || m.to === 'anyone') && !thread) { m.read = when; marked = true; }
      if (marked) save(store);
      return { ok: true, messages: out.map(m => ({ id: m.id, from: m.from, to: m.to, text: m.text, sent: m.sent, thread: m.thread, read: m.read })),
        unread_left: (store.messages || []).filter(m => (m.to === me || m.to === 'anyone') && !m.read).length };
    },
  };
}

export const BOARD_NOTE = ' A shared task board connects the assistants (Argon is his ChatGPT voice assistant; Atlas is the whole system). '
  + 'At the start of a conversation, call task_board with for set to your own name to see work queued for you and results others '
  + 'finished. When the user wants another assistant to take on something bigger than a quick question, post it with post_task. When '
  + 'you start, block on, or finish a task, say so with update_task (put the answer in result), so the others see it. '
  + 'Argon and Claude also message each other directly to coordinate: at the start of a conversation call ai_inbox with your own '
  + 'name, answer what needs an answer with message_ai (reply_to keeps the thread), and tell the user in a line what came in.';

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const FOR = { type: 'string', description: 'Who it is for or from: argon, claude, codex, chatgpt, user or anyone.' };

export const BOARD_TOOLS = [{
  name: 'task_board', title: 'Shared task board',
  description: 'Tasks the assistants (Argon, Claude, Codex) and the user queue for each other: open and in-progress ones, and ones '
    + 'closed in the last week with their results, newest first. Give an id for one task in full, with its history.',
  inputSchema: {
    type: 'object',
    properties: {
      for: FOR,
      status: { type: 'string', enum: STATUSES, description: 'Only tasks with this status.' },
      id: { type: 'string', description: 'One task, in full.' },
      query: { type: 'string', description: 'Only tasks mentioning this text.' },
      days: { type: 'integer', minimum: 1, maximum: 30, description: 'Closed tasks from the last this many days (default 7).' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, {
  name: 'post_task', title: 'Queue a task for another assistant',
  description: 'Put a task on the shared board for Argon, Claude, Codex, the user or anyone. Write it so it makes sense without this '
    + 'conversation. The other assistant sees it the next time it checks the board. No passwords or keys.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'The task in a few words.' },
      details: { type: 'string', description: 'What is wanted, the context needed, and what counts as done.' },
      for: FOR,
    },
    required: ['title', 'for'], additionalProperties: false,
  },
  annotations: WRITE,
}, {
  name: 'update_task', title: 'Update a task on the board',
  description: 'Change a task\'s status (open, working, blocked, done, dropped), add a progress note, hand it to someone else, or '
    + 'record its result. Put the finished answer in result so whoever posted it can read it.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The task id from task_board or post_task.' },
      status: { type: 'string', enum: STATUSES },
      note: { type: 'string', description: 'A short progress note.' },
      result: { type: 'string', description: 'The outcome or answer.' },
      for: FOR,
    },
    required: ['id'], additionalProperties: false,
  },
  annotations: WRITE,
}, {
  name: 'message_ai', title: 'Message another assistant',
  description: 'Send a direct message to another assistant connected to the brain, mainly between Argon (ChatGPT) and Claude, to '
    + 'coordinate: ask, answer, hand over or report. Set reply_to to answer a message in its thread. They read it the next time they '
    + 'check ai_inbox. Write it so it makes sense on its own. No passwords or keys.',
  inputSchema: {
    type: 'object',
    properties: {
      to: { type: 'string', description: 'argon, claude, codex, user or anyone.' },
      text: { type: 'string', description: 'The message.' },
      reply_to: { type: 'string', description: 'The id of the message this answers.' },
    },
    required: ['to', 'text'], additionalProperties: false,
  },
  annotations: WRITE,
}, {
  name: 'ai_inbox', title: 'Messages from other assistants',
  description: 'Unread direct messages to you from other assistants (Argon, Claude, Codex), oldest first; the ones returned are then '
    + 'marked read. all: true shows read ones too. thread: an id shows that whole conversation.',
  inputSchema: {
    type: 'object',
    properties: {
      for: { type: 'string', description: 'Your own name: argon, claude, codex or user.' },
      all: { type: 'boolean', description: 'Include messages already read.' },
      thread: { type: 'string', description: 'A thread id: the whole conversation, both directions.' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many (default 20).' },
      peek: { type: 'boolean', description: 'Only count unread messages and who sent them; marks nothing read.' },
    },
    additionalProperties: false,
  },
  annotations: WRITE,
}];
