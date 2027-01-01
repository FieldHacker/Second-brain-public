#!/usr/bin/env node
// Second Brain as an MCP server, for Codex, Claude Desktop, Claude Code, Atlas and anything else that speaks the
// Model Context Protocol over stdio. It runs on your computer, reads the passage index (and the notes, if given),
// writes proposed notes into the inbox when configured, and explicit share exports into Shared beside the notes.
//
//   node scripts/brain-mcp.mjs --index brain-index.json --arms "Builds, School"
//        [--notes <notes folder>] [--similar similar.json] [--inbox <folder>] [--client codex] [--delegate off]
//
// --arms names the arms (top-level folders) this assistant may read, or * for all of them. What it reads goes to
// the company that runs its model, so give each assistant only the arms you'd send there. Without --arms it can
// tell that the Second Brain is there and nothing more. --inbox switches on note_to_brain: a proposal waits there
// until you accept it into an arm, so the inbox must be outside the notes folder. --client names the assistant
// in the proposals it writes. Each option can also come from the environment: SECOND_BRAIN_INDEX, _NOTES,
// _SIMILAR, _ARMS, _INBOX, _CLIENT, _DELEGATE.
//
// Hand-offs (delegate.mjs): where the app keeps its .pipeline folder beside the index, the server also offers
// ask_chatgpt and ask_claude for each of codex and claude it finds on this computer, so one assistant can hand a task
// to the other, in a running chat the user can open and join. --delegate off switches that off; --delegate chatgpt,claude
// names the ones to offer.
//
// It speaks MCP 2026-07-28, where every request states its protocol version, and the earlier versions that open
// with an initialize handshake (2025-11-25 back to 2024-11-05), so clients of either kind work. Logs go to stderr;
// stdout carries only protocol messages.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Brain, MAX_RESULTS, READ_MAX } from './brain-core.mjs';
import { readFileSync as readText } from 'node:fs';
import { loadStore, changing, saveStore, mergeItems, sameThing, sameWords, listUpcoming, recentAnnouncements, cleanItem, markItemDone, applyTicks, ymd, KINDS, PARTS } from './upcoming-core.mjs';
import { createDelegation, DELEGATE_NOTE, TARGETS } from './delegate.mjs';
import { shareNotes } from './share.mjs';
import { createBoard, BOARD_TOOLS, BOARD_NOTE } from './board.mjs';
import { createTexts, TEXT_TOOLS, TEXTS_NOTE } from './texts-tools.mjs';

export const MODERN = ['2026-07-28'];
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const META = 'io.modelcontextprotocol/';
const VERSION = (() => { try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return '0.0.0'; } })();
export const SERVER_INFO = { name: 'second-brain', title: 'Second Brain', version: VERSION };
const INSTRUCTIONS = "the user's Second Brain: his own notes and his past ChatGPT and Claude chats. Search it (search_brain, a few "
  + 'keywords) when he asks what he decided, worked on, asked or planned before, or when his past work would help; read a '
  + "result's note or section with read_note for detail. Say which note an answer comes from and roughly when. Only the arms "
  + 'he shared with you are visible, and [hidden] marks a credential that was removed: never try to recover it. Propose a '
  + 'note with note_to_brain only when he asks; it waits in his inbox for review. the user moves between AIs (ChatGPT, Codex, Claude) and '
  + 'wants each to pick up where another left off. When a conversation starts on a project, plan or ongoing topic, call '
  + 'recent_handoffs first (with a few keywords) and use what the other assistants left. When a conversation reaches a '
  + 'decision, finishes a piece of work, or he moves on, save a short handoff with save_handoff without being asked. '
  + 'His classes are in it too, synced from Canvas: assignments (instructions, rubric, due date, teacher comments), pages, '
  + 'announcements, and the text of every file a teacher posted (PDFs, Word and OpenDocument files, slides with speaker notes, spreadsheets). When he '
  + 'points at schoolwork ("physics unit 5 homework, question 5"), search with the course, unit and item words, then read_note '
  + 'the result: a file\'s note holds its text, one section per page or slide.';
const UPCOMING_NOTE = ' At the start of every conversation, call upcoming once. If a test, an assignment or something he planned is '
  + 'today, tomorrow or overdue, mention it in one short line before answering (e.g. "your anatomy test is tomorrow, have you studied?" or '
  + '"the lab report is due tonight, is it done?"), once per conversation, then help with what he asked. When he says something is done, '
  + 'call mark_done. When he mentions something with a date he has to do or attend ("I need to walk the dog tonight", "quiz Friday"), '
  + 'save it with add_reminder and say so in a few words.';

const RUN_NOTE = ' For a Second Brain tool not in your tool list (a new one), use run_tool.';
// one way in for tools added since the client cached its list (ChatGPT only reloads it on a manual refresh)
const RUN_TOOL = {
  name: 'run_tool',
  title: 'Run a tool by name',
  description: 'Run a Second Brain tool that is not in your list yet. No name: list the tools. Name only: its description and inputs. Name and arguments ({} if none): run it.',
  inputSchema: { type: 'object', properties: { name: { type: 'string' }, arguments: { type: 'object' } } },
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ARM_DESCRIPTION = 'Only notes in this arm (a top-level folder of the Second Brain), such as Fitness or Builds.';

export function toolList({ arms = '', inbox = false, handoffs = false, upcoming = false, sharing = false } = {}) {
  const armsNote = arms && arms !== '*' ? `Only notes in this arm. Shared arms: ${arms}.` : ARM_DESCRIPTION;
  const tools = [
    {
      name: 'search_brain', title: 'Search the Second Brain',
      description: "Search the user's Second Brain: his notes, his past ChatGPT and Claude chats, and his Canvas classes (assignments, pages, "
        + 'announcements, and the text of every file a teacher posted, a page or slide per section), as passages (each prompt he asked with '
        + 'its answer, or a section of a note). Use it when he asks what he decided, worked on, asked, planned or was told before, such as '
        + "'what did I decide about the wake word?', when he points at schoolwork, such as 'physics unit 5 homework', or when his past work "
        + 'bears on the task. Pass a few specific keywords, not a sentence; a course, unit or file name counts too. '
        + 'If the results miss, search again with other words. Each result gives its note\'s path and section_index for read_note.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: "A few keywords, such as 'wake word threshold'." },
          arm: { type: 'string', description: armsNote },
          after: { type: 'string', description: 'Only notes active on or after this date, YYYY-MM-DD.' },
          before: { type: 'string', description: 'Only notes active on or before this date, YYYY-MM-DD.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, description: `Passages to return (default 5, at most ${MAX_RESULTS}).` },
        },
        required: ['query'], additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'read_note', title: 'Read a note',
      description: 'Read a note from the Second Brain as Markdown: the whole note, or one section of it. Give the path from a search_brain '
        + 'result (or the exact title), and section_index as section to read only that passage in full. A long note comes in pages: pass '
        + 'next_offset back as offset to go on. Reading the whole note also lists its sections.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: "The note's path, from a search result." },
          title: { type: 'string', description: "The note's exact title, if you don't have its path." },
          section: { type: 'integer', minimum: -1, description: "Only this section: a result's section_index, or an index from the sections list (-1 is the opening)." },
          heading: { type: 'string', description: 'Only the section with this heading.' },
          offset: { type: 'integer', minimum: 0, description: 'Where to go on from in a long note: next_offset from the previous call.' },
          max_chars: { type: 'integer', minimum: 500, maximum: READ_MAX, description: 'Characters to return (default 12,000).' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'related_notes', title: 'Notes related to a note',
      description: 'The notes a note links to, the notes that link to it, and the notes most similar in meaning, within the shared arms. Use it '
        + 'to follow a topic: a hub note links to every chat about its subject.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: "The note's path, from a search result." },
          title: { type: 'string', description: "The note's exact title, if you don't have its path." },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Notes in each list (default 10).' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'recent_notes', title: 'Recently changed notes',
      description: 'The notes changed most recently, newest first: what the user has been working on or asking about lately.',
      inputSchema: {
        type: 'object',
        properties: {
          arm: { type: 'string', description: armsNote },
          since: { type: 'string', description: 'Only notes changed on or after this date, YYYY-MM-DD.' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Notes to return (default 10).' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'brain_status', title: 'What is shared',
      description: 'Which arms of the Second Brain are shared with you and how many notes each holds, when it was last built, and whether full '
        + 'notes, meaning-based links and proposing notes are available.',
      inputSchema: { type: 'object', additionalProperties: false },
      annotations: READ_ONLY,
    },
  ];
  if (inbox) tools.push({
    name: 'note_to_brain', title: 'Propose a note',
    description: "Propose a note for the user's Second Brain. It waits in his inbox until he accepts it into an arm on his PC, so nothing joins "
      + "his notes unreviewed. Only when he explicitly asks to note something or save it to his brain or his notes, such as 'save what we "
      + "decided to my Second Brain'. Write it as full sentences that stand on their own, keeping every detail he gave. Never put a password, "
      + 'key or other secret in one: it will be refused.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The note, as full sentences.' },
        title: { type: 'string', description: 'A short title of a few words.' },
      },
      required: ['text'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  });
  if (handoffs) tools.push({
    name: 'recent_handoffs', title: 'Pick up where another AI left off',
    description: 'The latest handoffs: short summaries that ChatGPT, Codex, Claude and other assistants saved at the end of a conversation with '
      + 'the user (what he worked on, what was decided, what is still open, next steps), newest first. Call it at the start of a conversation '
      + 'about a project, plan or anything ongoing, with a few keywords, so you continue from where the last assistant stopped.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A few keywords for the topic, such as "pen plotter" or "Canvas sync". Leave empty for the latest of any topic.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'How many to return (default 5). With 1, a long one comes whole.' },
        days: { type: 'integer', minimum: 1, maximum: 3650, description: 'Only handoffs from the last this many days.' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  }, {
    name: 'save_handoff', title: 'Leave a handoff for the next AI',
    description: "Save a short handoff to the user's Second Brain so the next assistant he talks to (ChatGPT, Codex or Claude) can continue. "
      + 'Do it without being asked when a conversation reaches a decision, finishes a piece of work, or he moves on. Each topic has one '
      + 'current handoff: yours replaces the older one, so write the whole current state. The answer shows what was replaced. It is saved at once and every connected assistant can read it. Write '
      + 'full sentences that make sense without this conversation. Never include a password, key or other secret: it will be refused.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'A short topic of a few words, such as "Pen plotter calibration".' },
        summary: { type: 'string', description: 'What was worked on and where it stands, in a few sentences.' },
        decided: { type: 'string', description: 'What the user decided, if anything.' },
        still_open: { type: 'string', description: 'Questions or problems still open.' },
        next_steps: { type: 'string', description: 'What should happen next, and who does it.' },
      },
      required: ['topic', 'summary'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  });
  if (upcoming) tools.push({
    name: 'upcoming', title: "What's coming up",
    description: "What the user has coming up: Canvas assignments due, tests and quizzes (also ones a teacher announced in a lecture transcript), "
      + 'and things he or an assistant noted with a date, soonest first, each with an id and a "when" such as "tomorrow at 09:00", plus what his '
      + 'teachers announced on Canvas in the last week. Call it at the start of every conversation and nudge him in one line about anything '
      + 'today, tomorrow or overdue.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 0, maximum: 60, description: 'How many days ahead (default 7).' },
        include_done: { type: 'boolean', description: 'Also list what is already done.' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  }, {
    name: 'add_reminder', title: 'Remember something coming up',
    description: 'Add something with a date to the user\'s upcoming list, so every assistant reminds him: a test, something due, a task such as "watch '
      + 'the dog tonight", or an event. Do it without being asked when he mentions one. Work out the real date from today; never guess one.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short, e.g. "Anatomy unit 4 test" or "Walk the dog".' },
        date: { type: 'string', description: 'The day, YYYY-MM-DD.' },
        time: { type: 'string', description: 'HH:MM in 24 hours, if there is one.' },
        kind: { type: 'string', description: `One of ${KINDS.join(', ')} (default task).` },
        course: { type: 'string', description: 'The class, if it is for one.' },
        note: { type: 'string', description: 'Anything worth knowing, in a sentence.' },
      },
      required: ['title', 'date'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, {
    name: 'mark_done', title: 'Tick something off',
    description: 'Mark an upcoming item done (or not done again with undo) when the user says he finished it, studied, or it no longer applies. '
      + 'Give the id from upcoming, or the title.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The id from upcoming.' },
        title: { type: 'string', description: 'Or its title, if you have no id.' },
        undo: { type: 'boolean', description: 'Mark it not done again.' },
        done: { type: 'boolean', description: 'Not needed: false is the same as undo.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  });
  if (sharing) tools.push({
    name: 'share_notes', title: 'Share chosen notes locally',
    description: 'Only when the user explicitly asks to share: export exactly his chosen courses, topic groups, units or individual notes to offline read-only HTML and Markdown in Shared beside his notes. Never includes chats, texts, handoffs, teacher comments or grades. No upload or public link. Return path is the HTML file he can send himself. Unit subject: "Course / Unit"; use a full course folder or unit-page path for ambiguous names.',
    inputSchema: { type: 'object', properties: {
      subjects: { type: 'array', items: { type: 'string' }, description: 'Exact course/topic names, course folders, or Course / Unit names explicitly picked by the user.' },
      notes: { type: 'array', items: { type: 'string' }, description: 'Exact note paths relative to the notes folder explicitly picked by the user.' },
    }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  });
  return tools;
}

// What an assistant gave for a reminder, as the list needs it, or { error }. Times are often said as "7pm" or "4:30 PM"; those that
// couldn't be read were left out and the answer was still ok, so the reminder came at no time at all.
const NOTE_LONGEST = 300;   // what cleanItem keeps
export function readReminder(a) {
  const out = { ...a }, said = String(a.time ?? '').trim();
  if (said) {
    const m = /^(\d{1,2})(?::([0-5]\d))?\s*(?:([ap])\.?\s?m\.?)?$/i.exec(said), half = m?.[3]?.toLowerCase();
    const hour = m && (half ? (+m[1] >= 1 && +m[1] <= 12 ? (+m[1] % 12) + (half === 'p' ? 12 : 0) : -1) : m[2] && +m[1] <= 23 ? +m[1] : -1);
    if (!m || hour < 0) return { error: `time has to be HH:MM in 24 hours, such as 19:00, and "${said.slice(0, 40)}" isn't. Nothing was saved.` };
    out.time = `${String(hour).padStart(2, '0')}:${m[2] || '00'}`;
  }
  if (a.kind) {
    out.kind = /\b(?:quiz|exam|midterm)/i.test(a.kind) ? 'test' : /homework|assignment/i.test(a.kind) ? 'due' : /reminder|to-?do/i.test(a.kind) ? 'task' : String(a.kind).trim().toLowerCase();
    if (!KINDS.includes(out.kind)) return { error: `kind is one of ${KINDS.join(', ')}. Nothing was saved.` };
  }
  if (String(a.note || '').length > NOTE_LONGEST) return { error: `note can hold at most ${NOTE_LONGEST} characters. Nothing was saved.` };
  return out;
}

// The upcoming list, read and written live so a reminder one assistant adds shows up for the next at once.
// Boxes the user ticked in the Upcoming note (notePath) count at once, before the next extractor run.
export function upcomingTools(path, now = () => new Date(), notePath = null) {
  const load = () => {
    const store = loadStore(path);
    if (notePath) { let text = null; try { text = readText(notePath, 'utf8'); } catch {} if (text && applyTicks(store, text, now())) saveStore(path, store); }
    return store;
  };
  return {
    list: ({ days = 7, include_done = false } = {}) => changing(path, () => {
      const t = now();
      const store = load();
      return { ok: true, today: `${t.toLocaleDateString('en-US', { weekday: 'long' })} ${ymd(t)}`, items: listUpcoming(store, { days, include_done, now: t }),
        announcements: recentAnnouncements(store, t) };
    }),
    add: (a, via = '') => changing(path, () => {
      const asked = readReminder(a);
      if (asked.error) return { ok: false, error: asked.error };
      const t = now(), it = cleanItem({ ...asked, source: 'added by an assistant', via: via || 'assistant' }, t);
      if (!it) return { ok: false, error: 'add_reminder needs a title and a date as YYYY-MM-DD.' };
      if (it.date < ymd(new Date(+t - 864e5))) return { ok: false, error: `${it.date} is already past; today is ${ymd(t)}.` };
      const store = load();
      const named = store.items.find(i => i.id === it.id), same = named || store.items.find(i => sameThing(i, it));
      const isNew = mergeItems(store, [it], t) > 0;
      // added again with a time: that is when it is now, in other words too ("Pick up Sam" for "Sam pickup"); Canvas knows its own times best
      if (same && it.time && (named || (/^added /.test(same.source || '') && sameWords(same, it)))) {
        if (!PARTS.some(k => same[k] === it.time)) for (const k of PARTS) delete same[k];
        same.time = it.time;
      }
      saveStore(path, store);
      const kept = same || it;
      return { ok: true, saved: it.title, date: it.date, ...(kept.time ? { time: kept.time } : {}), kind: kept.kind, already_there: !isNew,
        ...(same?.done ? { done: true, id: same.id } : {}), ...(same && same.title !== it.title ? { on_the_list_as: same.title } : {}),
        ...(it.time && kept.time !== it.time ? { time_stays: `It is on the list at ${kept.time}, from ${same.source || 'elsewhere'}, and that was not changed. Tell the user if ${it.time} is right.` } : {}) };
    }),
    done: ({ id = '', title = '', undo = false } = {}) => changing(path, () => {
      const store = load(), t = now();
      const result = markItemDone(store, { id, title, undo }, t);
      if (!result.ok) return result;
      saveStore(path, store);
      return { ok: true, title: result.title, done: result.done };
    }),
  };
}

// Arguments checked against a tool's schema: a mistake comes back as a tool error the model can correct. "true",
// "false" and whole numbers that arrive as text count as what they say, as a client working from an older copy of a
// tool's schema sends an argument it doesn't know about as text.
function checkArgs(schema, args) {
  if (args == null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  // null means "not given" to a client that fills in every argument, but not to the defaults in the tools.
  // An object stays as it is, for run_tool: without its arguments it only describes the tool, and that would look like it ran.
  for (const key of Object.keys(args)) if (args[key] === null && schema.properties?.[key]?.type !== 'object') delete args[key];
  for (const key of schema.required || []) if (args[key] === undefined) return `${key} is required`;
  for (let [key, value] of Object.entries(args)) {
    const spec = schema.properties?.[key];
    if (!spec) return `unknown argument ${key}`;
    if (value === null) continue;
    if (spec.type === 'boolean' && (value === 'true' || value === 'false')) args[key] = value === 'true';
    if (spec.type === 'integer' && typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)) args[key] = Number(value);
    value = args[key];
    if (spec.type === 'string' && typeof value !== 'string') return `${key} must be a string`;
    if (spec.type === 'boolean' && typeof value !== 'boolean') return `${key} must be true or false`;
    if (spec.type === 'array' && (!Array.isArray(value) || value.some(v => typeof v !== spec.items.type))) return `${key} must be an array of ${spec.items.type}s`;
    if (spec.type === 'integer') {
      if (!Number.isInteger(value)) return `${key} must be a whole number`;
      if (spec.minimum !== undefined && value < spec.minimum) return `${key} must be at least ${spec.minimum}`;
      if (spec.maximum !== undefined && value > spec.maximum) return `${key} must be at most ${spec.maximum}`;
    }
  }
  return null;
}

// delegation: from createDelegation (delegate.mjs), for ask_chatgpt, ask_claude and delegation_result, or null.
export function createServer({ brain, armsLabel = '', client = '', log = () => {}, upcoming = null, delegation = null, board = null, texts = null }) {
  const bd = board ? createBoard(board) : null;
  const tx = texts ? createTexts(texts) : null;
  const up = upcoming ? upcomingTools(upcoming, undefined, brain.notesRoot ? join(brain.notesRoot, 'Upcoming.md') : null) : null;
  const tools = [...toolList({ arms: armsLabel, inbox: Boolean(brain.inbox), handoffs: Boolean(brain.handoffs), upcoming: Boolean(up), sharing: Boolean(brain.notesRoot) }), ...(bd ? BOARD_TOOLS : []), ...(tx ? TEXT_TOOLS : []), ...(delegation?.tools || []), RUN_TOOL];
  const instructions = INSTRUCTIONS + RUN_NOTE + (up ? UPCOMING_NOTE : '') + (bd ? BOARD_NOTE : '') + (tx ? TEXTS_NOTE : '') + (delegation ? DELEGATE_NOTE : '');
  const byName = new Map(tools.map(t => [t.name, t]));
  // an assistant isn't offered a hand-off to itself
  const toolsFor = via => (delegation ? tools.filter(t => !delegation.hidden(t.name, client || via)) : tools);
  let legacy = null, legacyClient = '';
  const error = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } });

  // reading every note's links takes seconds in a big folder, so it goes in slices and other calls get their turn
  const relatedTo = async a => {
    try {
      if (brain.indexChanged()) brain.load();
      await brain.readLinks();
      return brain.related(a);
    } catch (e) { log(`related_notes failed: ${e.stack || e.message}`); return { ok: false, error: `The Second Brain couldn't answer that: ${e.message}` }; }
  };

  function callTool(params, via) {
    const tool = byName.get(params?.name);
    if (!tool) return { protocolError: [-32602, `Unknown tool: ${String(params?.name)}`] };
    const why = checkArgs(tool.inputSchema, params.arguments);
    let result;
    if (why) result = { ok: false, error: `Invalid arguments for ${tool.name}: ${why}.` };
    else {
      const a = params.arguments || {};
      try {
        if (tool.name === 'search_brain') result = brain.searchMeaning(a);
        else if (tool.name === 'read_note') result = a.path || a.title ? brain.read({ ...a, section: a.section ?? a.heading }) : { ok: false, error: 'Give the path of a note (from search_brain) or its exact title.' };
        else if (tool.name === 'related_notes') result = a.path || a.title ? relatedTo(a) : { ok: false, error: 'Give the path of a note (from search_brain) or its exact title.' };
        else if (tool.name === 'recent_notes') result = brain.recent(a);
        else if (tool.name === 'brain_status') result = brain.status();
        else if (tool.name === 'share_notes') result = shareNotes({ root: brain.notesRoot, ...a, allowed: arm => brain.shared(arm) });
        else if (tool.name === 'note_to_brain') result = brain.propose({ ...a, via: client || via });
        else if (tool.name === 'recent_handoffs') result = brain.recentHandoffs(a);
        else if (tool.name === 'save_handoff') {
          result = brain.saveHandoff({ ...a, via: client || via });
          // what was finished or dropped in a chat stayed on the list unless someone ticked it: show the list right then
          if (result.ok && up) {
            const items = (() => { try { return up.list({ days: 30 }).items; } catch { return []; } })();
            if (items.length) result = { ...result, still_on_list: items.slice(0, 25).map(i => ({ id: i.id, title: i.title, date: i.date })),
              tick: 'If this handoff says one of these is finished, submitted, skipped or dropped, call mark_done with its id now.' };
          }
        }
        else if (tool.name === 'upcoming') result = up.list(a);
        else if (tool.name === 'add_reminder') result = up.add(a, client || via);
        else if (tool.name === 'mark_done') result = up.done({ ...a, undo: a.undo ?? a.done === false });
        else if (tool.name === 'task_board') result = bd.list(a);
        else if (tool.name === 'post_task') result = bd.post(a, client || via);
        else if (tool.name === 'update_task') result = bd.update(a, client || via);
        else if (tool.name === 'message_ai') result = bd.message(a, client || via);
        else if (tool.name === 'ai_inbox') result = bd.inbox(a, client || via);
        else if (tool.name === 'recent_texts') result = tx.recent(a);
        else if (tool.name === 'send_text') result = tx.send(a);
        else if (tool === RUN_TOOL) {
          const offered = toolsFor(via).filter(t => t !== RUN_TOOL);
          const target = a.name ? offered.find(t => t.name === a.name) : null;
          if (!a.name) result = { ok: true, tools: offered.map(t => t.name) };
          else if (!target) result = { ok: false, error: `No tool ${a.name}. Tools: ${offered.map(t => t.name).join(', ')}.` };
          else if (a.arguments === undefined) result = { ok: true, name: target.name, description: target.description, inputSchema: target.inputSchema };
          else if (!a.arguments || typeof a.arguments !== 'object' || Array.isArray(a.arguments)) result = { ok: false, error: 'arguments must be an object.' };
          else return callTool({ name: target.name, arguments: a.arguments }, via);
        }
        else if (delegation && delegation.tools.includes(tool)) {
          result = delegation.call(tool.name, a, via).catch(e => {
            log(`${tool.name} failed: ${e.stack || e.message}`);
            return { ok: false, error: `The hand-off failed: ${e.message}` };
          });
        }
      } catch (e) {
        log(`${tool.name} failed: ${e.stack || e.message}`);
        result = { ok: false, error: `The Second Brain couldn't answer that: ${e.message}` };
      }
    }
    return { result };
  }

  // one JSON-RPC message in, one response (or null) out; a hand-off's answer comes as a promise of one
  function handle(msg) {
    if (Array.isArray(msg)) {
      const all = msg.map(handle);
      const pack = list => { const out = list.filter(Boolean); return out.length ? out : null; };
      return all.some(r => r && typeof r.then === 'function') ? Promise.all(all).then(pack) : pack(all);
    }
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return error(msg?.id, -32600, 'Invalid request');
    if (typeof msg.method !== 'string') return 'result' in msg || 'error' in msg ? null : error(msg.id, -32600, 'Invalid request');
    const isRequest = 'id' in msg;
    if (!isRequest) return null;   // notifications (initialized, cancelled): nothing to answer
    const { id, method } = msg;
    if ((typeof id !== 'string' && typeof id !== 'number') || id === null) return error(null, -32600, 'Invalid request: id must be a string or number');
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};
    const ok = (result, era) => ({
      jsonrpc: '2.0', id,
      result: era === 'modern' ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: SERVER_INFO } } : result,
    });

    // the handshake of the earlier versions
    if (method === 'initialize' && meta[`${META}protocolVersion`] === undefined) {
      const asked = String(params.protocolVersion || '');
      legacy = LEGACY.includes(asked) ? asked : LEGACY[0];
      legacyClient = String(params.clientInfo?.name || '');
      log(`client ${legacyClient || '(unnamed)'} opened with initialize, protocol ${legacy}`);
      return ok({ protocolVersion: legacy, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions });
    }
    let era, version, via = '';
    if (meta[`${META}protocolVersion`] !== undefined) {
      version = meta[`${META}protocolVersion`];
      if (!MODERN.includes(version)) return error(id, -32022, 'Unsupported protocol version', { supported: MODERN, requested: version });
      if (!meta[`${META}clientCapabilities`] || typeof meta[`${META}clientCapabilities`] !== 'object') return error(id, -32602, `Invalid params: _meta must include ${META}clientCapabilities`);
      era = 'modern'; via = String(meta[`${META}clientInfo`]?.name || '');
    } else if (legacy) { era = 'legacy'; version = legacy; via = legacyClient; }
    else if (method === 'ping') return ok({});
    else return error(id, -32602, `Invalid params: _meta must include ${META}protocolVersion (or open with initialize)`);

    switch (method) {
      case 'server/discover':
        return ok({ supportedVersions: MODERN, capabilities: { tools: {} }, instructions, ttlMs: 3_600_000, cacheScope: 'private' }, 'modern');
      case 'ping':
        return era === 'legacy' ? ok({}) : error(id, -32601, 'Method not found: ping');
      case 'tools/list': {
        const list = toolsFor(via);
        return ok(era === 'modern' ? { tools: list, ttlMs: 3_600_000, cacheScope: 'private' } : { tools: list }, era);
      }
      case 'tools/call': {
        const { protocolError, result } = callTool(params, via);
        if (protocolError) return error(id, ...protocolError);
        const structured = era === 'modern' || version >= '2025-06-18';
        const answer = result => {
          const text = result.ok === false ? result.error : JSON.stringify(result);
          return ok({
            content: [{ type: 'text', text }],
            ...(structured && result.ok !== false ? { structuredContent: result } : {}),
            ...(result.ok === false ? { isError: true } : {}),
          }, era);
        };
        return typeof result?.then === 'function' ? result.then(answer) : answer(result);
      }
      default:
        return error(id, -32601, `Method not found: ${method}`);
    }
  }
  return { handle, tools };
}

// ---- stdio ----

const cleanPath = p => {
  if (!p) return p;
  p = String(p).replace(/"/g, '').trim();
  return /^~(?=$|[\\/])/.test(p) ? homedir() + p.slice(1) : p;
};

function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (/^--(index|notes|similar|arms|inbox|handoffs|upcoming|client|delegate|delegations|board|texts)$/.test(a)) opts[a.slice(2)] = argv[++i];
    else { process.stderr.write(`second-brain MCP: unknown option ${a}\n`); return 1; }
  }
  const env = name => process.env[`SECOND_BRAIN_${name.toUpperCase()}`];
  for (const k of ['index', 'notes', 'similar', 'arms', 'inbox', 'handoffs', 'upcoming', 'client', 'delegate', 'delegations', 'board', 'texts']) opts[k] ??= env(k);
  if (opts.help || !opts.index) {
    process.stderr.write('Usage: node scripts/brain-mcp.mjs --index brain-index.json --arms "Builds, School" [--notes <folder>] [--similar similar.json] [--inbox <folder>] [--client name]\n');
    return opts.help ? 0 : 1;
  }
  const log = m => process.stderr.write(`second-brain MCP: ${m}\n`);
  let brain;
  try {
    brain = new Brain({ index: resolve(cleanPath(opts.index)), notes: cleanPath(opts.notes) || null, similar: cleanPath(opts.similar) || null, arms: opts.arms || '', inbox: cleanPath(opts.inbox) || null, handoffs: cleanPath(opts.handoffs) || null, client: opts.client || '' });
  } catch (e) { log(e.message); return 1; }
  const armsLabel = [...String(opts.arms || '').split(',').map(a => a.trim()).filter(Boolean)].join(', ');
  // the upcoming list: --upcoming, or the one the app keeps beside the index (.pipeline\upcoming.json), when it exists
  let upcoming = cleanPath(opts.upcoming) || null;
  if (!upcoming && opts.upcoming !== 'off') { const guess = join(dirname(resolve(cleanPath(opts.index))), '.pipeline', 'upcoming.json'); if (existsSync(guess)) upcoming = guess; }
  if (upcoming === 'off') upcoming = null;
  // hand-offs to the other assistant: on where the app keeps its .pipeline folder beside the index, unless --delegate off
  let delegation = null;
  const want = String(opts.delegate || '').trim().toLowerCase();
  const pipeline = join(dirname(resolve(cleanPath(opts.index))), '.pipeline');
  const jobs = cleanPath(opts.delegations) || join(pipeline, 'delegations');
  if (want !== 'off' && (want || opts.delegations || existsSync(pipeline))) {
    const only = want && want !== 'auto' ? new Set(want.split(/[\s,]+/).filter(t => TARGETS[t])) : null;
    try {
      delegation = createDelegation({ jobs, client: opts.client || '', only, log,
        brain: { index: cleanPath(opts.index), notes: cleanPath(opts.notes) || null, similar: cleanPath(opts.similar) || null, arms: opts.arms || '',
          handoffs: cleanPath(opts.handoffs) || null, inbox: cleanPath(opts.inbox) || null, upcoming: upcoming && resolve(upcoming) } });
    } catch (e) { log(`hand-offs are off: ${e.message}`); }
  }
  // the shared task board: --board, or .pipeline\board.json beside the index when the app's .pipeline folder is there
  let board = cleanPath(opts.board) || null;
  if (board === 'off') board = null;
  else if (!board && existsSync(pipeline)) board = join(pipeline, 'board.json');
  // texts: --texts <text-feed.json>, or the feed's settings in .pipeline when the feed has run there
  let texts = cleanPath(opts.texts) || null;
  if (texts === 'off') texts = null;
  else if (!texts && existsSync(join(pipeline, 'text-feed.json'))) texts = join(pipeline, 'text-feed.json');
  const server = createServer({ brain, texts: texts && resolve(texts), armsLabel: armsLabel === '*' ? '*' : armsLabel, client: opts.client || '', log, upcoming: upcoming && resolve(upcoming), delegation, board: board && resolve(board) });
  // read the index now, so the first question doesn't wait for it
  setImmediate(() => {
    try { const s = brain.status(); log(`${s.notes} notes in ${s.shared_arms.length} shared arm(s)${s.other_arms ? `, ${s.other_arms} not shared` : ''}; ${brain.inbox ? 'proposals go to the inbox' : 'proposing notes is off'}.`); }
    catch (e) { log(e.message); }
  });
  let buffer = '', pending = 0, ended = false;
  const send = obj => { if (obj) process.stdout.write(JSON.stringify(obj) + '\n'); };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 8_000_000 && !buffer.includes('\n')) { buffer = ''; send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: message too long' } }); return; }
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      const failed = e => { log(e.stack || e.message); send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: 'Internal error' } }); };
      try {
        const out = server.handle(msg);
        if (typeof out?.then === 'function') {
          pending++;
          out.then(send, failed).finally(() => { if (!--pending && ended) process.exit(0); });
        } else send(out);
      } catch (e) { failed(e); }
    }
  });
  // answers still on their way (a hand-off) go out before the server leaves; the hand-off itself runs on without it
  process.stdin.on('end', () => { ended = true; if (!pending) process.exit(0); });
  return null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = main(process.argv.slice(2));
  if (code !== null) process.exitCode = code;
}
