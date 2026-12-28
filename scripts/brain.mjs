#!/usr/bin/env node
// Second Brain from the command line, for scripts and for assistants that run commands (Codex, Claude Code) when
// the MCP server isn't connected. The same search, reading and sharing rules as the MCP server.
//
//   node scripts/brain.mjs search "wake word threshold" [--arm Builds] [--after 2026-11-01] [--before ...] [--limit 5]
//   node scripts/brain.mjs read "Atlas/Wake Word.md" [--section 2 | --heading "Threshold"] [--offset 0] [--max 12000]
//   node scripts/brain.mjs related "Atlas/Wake Word.md"
//   node scripts/brain.mjs recent [--arm Builds] [--since 2026-11-01] [--limit 10]
//   node scripts/brain.mjs status
//   node scripts/brain.mjs note "The printer needs a new nozzle." [--title "Printer nozzle"]
//
// Every command needs --index brain-index.json and --arms "Builds, School" (or * for all); --notes, --similar,
// --inbox and --client work as in brain-mcp.mjs, and each can come from SECOND_BRAIN_INDEX, _ARMS and so on.
// --json prints the result as JSON.
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Brain } from './brain-core.mjs';

const USAGE = 'Usage: node scripts/brain.mjs <search|read|related|recent|status|note> [text or path] --index brain-index.json --arms "Builds, School" [--notes folder] [--similar similar.json] [--inbox folder] [--json]';
const VALUE = new Set(['index', 'notes', 'similar', 'arms', 'inbox', 'client', 'arm', 'after', 'before', 'since', 'limit', 'section', 'heading', 'offset', 'max', 'title']);
const cleanPath = p => (p ? (/^~(?=$|[\\/])/.test(p.trim()) ? homedir() + p.trim().slice(1) : p.trim()) : p);

export function run(argv, out = s => process.stdout.write(s + '\n')) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--') && VALUE.has(a.slice(2))) opts[a.slice(2)] = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts._.push(a);
  }
  for (const k of ['index', 'notes', 'similar', 'arms', 'inbox', 'client']) opts[k] ??= process.env[`SECOND_BRAIN_${k.toUpperCase()}`];
  const [command, ...rest] = opts._;
  if (opts.help || !command) { out(USAGE); return opts.help ? 0 : 1; }
  if (!opts.index) throw new Error('give the passage index with --index (brain-index.json, from build-brain.mjs --index)');
  const brain = new Brain({ index: cleanPath(opts.index), notes: cleanPath(opts.notes) || null, similar: cleanPath(opts.similar) || null, arms: opts.arms || '', inbox: cleanPath(opts.inbox) || null, client: opts.client || 'cli' });
  const int = v => (v === undefined ? undefined : Number.parseInt(v, 10));
  const target = rest.join(' ');
  const isPath = /\.(md|markdown)$/i.test(target);
  let result;
  switch (command) {
    case 'search': result = brain.search({ query: target, arm: opts.arm, after: opts.after, before: opts.before, limit: int(opts.limit) }); break;
    case 'read': result = brain.read({ ...(isPath ? { path: target } : { title: target }), section: opts.section !== undefined ? int(opts.section) : opts.heading, offset: int(opts.offset), max_chars: int(opts.max) }); break;
    case 'related': result = brain.related({ ...(isPath ? { path: target } : { title: target }), limit: int(opts.limit) }); break;
    case 'recent': result = brain.recent({ arm: opts.arm, since: opts.since, limit: int(opts.limit) }); break;
    case 'status': result = brain.status(); break;
    case 'note': result = brain.propose({ text: target, title: opts.title }); break;
    default: throw new Error(`unknown command ${command}. ${USAGE}`);
  }
  if (opts.json) { out(JSON.stringify(result, null, 1)); return result.ok === false ? 2 : 0; }
  if (result.ok === false) { out(`Error: ${result.error}`); return 2; }
  out(format(command, result));
  return 0;
}

const where = n => `${n.arm}${n.last_changed ? `, ${n.last_changed}` : ''}`;
function format(command, r) {
  if (command === 'search') {
    if (!r.results.length) return r.note;
    return [`${r.results.length} of ${r.matches} matching passages for "${r.query}":`, '',
      ...r.results.map((x, k) => `${k + 1}. ${x.note} (${where(x)}) · ${x.section}\n   ${x.path} · section ${x.section_index}\n   ${x.text}\n`)].join('\n').trimEnd();
  }
  if (command === 'read') {
    const head = `${r.note.title} (${where(r.note)})${r.section ? ` · ${r.section.heading}` : ''}`;
    const more = r.next_offset !== undefined ? `\n\n[${r.total_chars - r.next_offset} more characters: --offset ${r.next_offset}]` : '';
    return `${head}\n${'-'.repeat(Math.min(head.length, 80))}\n${r.text}${more}`;
  }
  if (command === 'related') {
    const list = (name, items) => (items ? [`${name}:`, ...(items.length ? items.map(x => `  ${x.title} (${where(x)})  ${x.path}${x.score !== undefined ? `  ${x.score}` : ''}`) : ['  none'])] : []);
    return [`${r.note.title} (${where(r.note)})`, ...list('Links to', r.links_to), ...list('Linked from', r.linked_from), ...list('Similar in meaning', r.similar), ...(r.hint ? [r.hint] : [])].join('\n');
  }
  if (command === 'recent') return r.notes.length ? r.notes.map(x => `${x.last_changed}  ${x.title} (${x.arm})  ${x.path}`).join('\n') : 'No notes.';
  if (command === 'status') {
    return [`Second Brain of ${r.owner || 'its owner'}, built ${r.built || 'at an unknown time'}.`,
      r.shared_arms.length ? `Shared: ${r.shared_arms.map(a => `${a.arm} (${a.notes})`).join(', ')}${r.other_arms ? `; ${r.other_arms} other arm(s) not shared` : ''}.` : r.note,
      `Full notes: ${r.full_text ? 'yes' : 'no'}. Links by meaning: ${r.by_meaning ? 'yes' : 'no'}. Proposing notes: ${r.inbox ? 'yes' : 'no'}.`].join('\n');
  }
  if (command === 'note') return `Proposed "${r.saved.title}" (${r.saved.time}). ${r.where}`;
  return JSON.stringify(r);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(process.argv.slice(2)); } catch (e) { console.error(`Error: ${e.message}`); process.exitCode = 1; }
}
