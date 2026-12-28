#!/usr/bin/env node
// Builds Second Brain: a folder of Markdown notes (Obsidian vaults work) -> one offline HTML file.
// Based on scripts/import-markdown.mjs from Second Brain Black Hole 0.1.3 (MIT, williamwasen).
// It only reads the notes folder. It never changes, moves or deletes a note.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import MarkdownIt from 'markdown-it';
import { passagesOf } from './passages.mjs';
import { noteHash, noteKey, SUMMARY_APP } from './summarize-notes.mjs';
import { assemble } from './assemble.mjs';
import { CLUSTER_MODES, clusterNotes, keepMostConnected, capClusters } from '../src/graph.js';
import { upcomingForPage } from '../src/tabs.js';

const HELP = String.raw`Builds Second Brain (one HTML file) from a folder of Markdown notes.

Usage:
  node scripts/build-brain.mjs <notes folder> [options]

Examples:
  Windows:      node scripts\build-brain.mjs "C:\Users\You\Documents\Second Brain" --owner "Sam" --open
  Mac / Linux:  node scripts/build-brain.mjs ~/Documents/Notes --owner "Sam" --open

Options:
  --owner "Name"     name shown in the header (default "Second Brain")
  --out file.html    where to save it (default my-brain.html)
  --open             open it in your browser when it's done
  --cluster MODE     how notes are grouped into spiral arms: auto, folders, tags or links (default auto)
  --max 2000         most notes to draw, keeping the most connected (default 2000)
  --json graph.json  also save the graph data
  --index index.json also save every passage as text, for an assistant to search
  --similar sim.json passages and notes that mean the same thing (from scripts/embed.mjs), shown in the reader
  --summaries s.json summaries of each chat (from scripts/summarize-notes.mjs), shown in the reader and on Home
  --upcoming u.json  what's due and tests coming up (from scripts/upcoming.mjs), for the Today and Courses tabs.
                     Without it, .pipeline/upcoming.json beside the page is used when there is one; "off" leaves it out
  --help             show this help

Put paths with spaces in "quotes". The HTML holds the full text of your notes: keep it private.`;

// ---- arguments ----
const fail = message => { console.error(`Error: ${message}`); process.exit(1); };
const VALUE_FLAGS = { owner: '--owner "Your Name"', out: '--out my-brain.html', max: '--max 2000', json: '--json graph.json', cluster: '--cluster tags', index: '--index brain-index.json', similar: '--similar similar.json', summaries: '--summaries summaries.json', upcoming: '--upcoming upcoming.json' };
const opts = {};
const positional = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (['--help', '-h', '/?'].includes(arg)) { console.log(HELP); process.exit(0); }
  if (arg === '--open') { opts.open = true; continue; }
  if (!arg.startsWith('--')) { positional.push(arg); continue; }
  const name = arg.slice(2);
  if (!(name in VALUE_FLAGS)) fail(`unknown option ${arg}. Run with --help to see the options.`);
  const value = argv[++i];
  if (value === undefined || value.startsWith('--')) fail(`${arg} needs a value after it, like ${VALUE_FLAGS[name]}.`);
  opts[name] = value;
}
// cmd.exe turns "C:\Notes\" into C:\Notes" and never expands ~, so clean both up here
const cleanPath = p => {
  p = p.replace(/"/g, '').trim();
  if (/^~(?=$|[\\/])/.test(p)) p = homedir() + p.slice(1);
  return process.platform === 'win32' && /^[a-z]:$/i.test(p) ? `${p}\\` : p;
};
const notesArg = cleanPath(positional.join(' '));
if (!notesArg) fail('no notes folder given. Example: node scripts/build-brain.mjs "path/to/notes". Run with --help for more.');
const root = resolve(notesArg);
if (!existsSync(root)) fail(`notes folder not found: ${root}. Check the spelling, and put the path in "quotes" if it has spaces.`);
if (!statSync(root).isDirectory()) fail(`${root} is a file, not a folder. Give the folder that holds your .md notes.`);
const owner = opts.owner ?? 'Second Brain';
const outPath = resolve(cleanPath(opts.out ?? 'my-brain.html'));
// The notes folder is read-only to this tool: never write the page (or anything) inside it,
// and never replace a file that isn't an HTML page.
const insideNotes = (relative(root, outPath).split(sep)[0] !== '..') && !/^[a-z]:/i.test(relative(root, outPath));
if (insideNotes) fail(`the output ${outPath} is inside your notes folder. Save it somewhere else with --out, e.g. --out "${join(dirname(root), 'my-brain.html')}".`);
if (!/\.html?$/i.test(outPath)) fail(`--out must end in .html (got ${outPath}).`);
if (existsSync(outPath) && !/<title>[^<]*Second Brain<\/title>/.test(readFileSync(outPath, 'utf8').slice(0, 4000))) {
  fail(`${outPath} already exists and isn't a Second Brain page, so it won't be overwritten. Pick another --out.`);
}
const maxNotes = Math.max(1, Number(opts.max ?? 2000) || 2000);
// --json and --index get the same care: .json files outside the notes folder, replacing only files this
// tool wrote before
const dataOut = (flag, value) => {
  if (!value) return null;
  const path = resolve(cleanPath(value));
  const rel = relative(root, path);
  if (rel.split(sep)[0] !== '..' && !/^[a-z]:/i.test(rel)) fail(`the ${flag} file ${path} is inside your notes folder. Save it somewhere else.`);
  if (!/\.json$/i.test(path)) fail(`${flag} must end in .json (got ${path}).`);
  if (existsSync(path) && !/^\{"app":"second-brain/.test(readFileSync(path, 'utf8').slice(0, 40))) fail(`${path} already exists and wasn't written by Second Brain, so it won't be overwritten. Pick another ${flag}.`);
  return path;
};
const jsonOut = dataOut('--json', opts.json), indexOut = dataOut('--index', opts.index);
// meaning-based matches from scripts/embed.mjs, by note path, so notes added or left out since don't misalign
let similar = null;
if (opts.similar) {
  try { similar = JSON.parse(readFileSync(resolve(cleanPath(opts.similar)), 'utf8')); } catch (e) { fail(`couldn't read ${opts.similar} (${e.code || e.message}).`); }
  if (similar?.app !== 'second-brain-similar') fail(`${opts.similar} wasn't made by scripts/embed.mjs.`);
}
// summaries from scripts/summarize-notes.mjs, by chat ID (or path, for other notes)
let summaries = null;
if (opts.summaries) {
  try { summaries = JSON.parse(readFileSync(resolve(cleanPath(opts.summaries)), 'utf8')); } catch (e) { fail(`couldn't read ${opts.summaries} (${e.code || e.message}).`); }
  if (summaries?.app !== SUMMARY_APP) fail(`${opts.summaries} wasn't made by scripts/summarize-notes.mjs.`);
}
// what's coming up, for the Today and Courses tabs: --upcoming, or the list the app keeps beside the page
let upcoming = null;
if (opts.upcoming !== 'off') {
  const file = opts.upcoming ? resolve(cleanPath(opts.upcoming)) : join(dirname(outPath), '.pipeline', 'upcoming.json');
  if (opts.upcoming || existsSync(file)) {
    try { upcoming = { at: Math.round(statSync(file).mtimeMs), items: upcomingForPage(JSON.parse(readFileSync(file, 'utf8'))) }; }
    catch (e) { if (opts.upcoming) fail(`couldn't read ${opts.upcoming} (${e.code || e.message}).`); console.log(`Left out the upcoming list: couldn't read ${file} (${e.code || e.message}).`); }
  }
}
const clusterMode = (opts.cluster ?? 'auto').toLowerCase();
if (!CLUSTER_MODES.includes(clusterMode)) fail(`--cluster must be one of ${CLUSTER_MODES.join(', ')} (got "${opts.cluster}").`);

// ---- read files (folders we can't open are skipped and counted) ----
const SKIP_DIRS = new Set(['node_modules', 'dist']);
const files = [];
let skipped = 0;
// A note bigger than this is left out (and named): a long chat can reach a couple of megabytes, a stray log can be far bigger.
const MAX_NOTE_BYTES = 4_000_000, tooBig = [];
(function walk(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) {
    if (dir === root) fail(`can't open ${root} (${e.code}). Check that you have permission to read it.`);
    skipped++; return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(full); }
    else if (/\.(md|markdown)$/i.test(entry.name)) {
      try { if (statSync(full).size <= MAX_NOTE_BYTES) files.push(full); else tooBig.push(full); } catch { skipped++; }
    }
  }
})(root);
files.sort();

const outsideFences = (text, fn) => {
  let fenced = false;
  return text.split('\n').map(line => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
    return fenced ? line : fn(line);
  }).join('\n');
};
// front matter "tags: [a, b]", "tags: a, b" or a "- a" list, plus #tags in the text (not in code)
const INLINE_TAG = /(?:^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
const listField = (front, name) => {
  const m = front.match(new RegExp(`^${name}:[ \\t]*(.*)((?:\\n[ \\t]*-.*)*)`, 'mi'));
  if (!m) return [];
  return m[1].trim() ? m[1].replace(/^\s*\[|\]\s*$/g, '').split(/,\s*/) : m[2].split('\n').map(l => l.replace(/^\s*-\s*/, ''));
};
const tagsOf = (front, body) => {
  const tags = listField(front, 'tags?').flatMap(t => t.split(/\s+/));
  outsideFences(body, line => { for (const t of line.replace(/`[^`]*`/g, '').matchAll(INLINE_TAG)) tags.push(t[1]); return line; });
  return [...new Set(tags.map(t => t.trim().replace(/^["'#]+|["']+$/g, '').toLowerCase()).filter(Boolean))].slice(0, 24);
};

const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const field = (front, name) => (front.match(new RegExp(`^${name}:\\s*(.+)$`, 'mi')) || [])[1]?.trim().replace(/^["']|["']$/g, '');
const dateField = (front, names) => names.map(k => field(front, k)).find(v => /^\d{4}-\d{2}-\d{2}/.test(v || ''));
const toTime = iso => { const t = Date.parse(iso.length === 10 ? iso + 'T12:00:00' : iso); return Number.isFinite(t) ? t : null; };
// provenance fields we show in the reader: short plain strings only
const clip = (s, n = 80) => s == null ? undefined : String(s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) || undefined;
const truthy = v => v != null && /^(true|yes|1)$/i.test(String(v).trim());
// "activity: 2026-05-03:12 2026-05-04:3" (prompts or edits per day) as [day, count, day, count, ...],
// days counted from 1 Jan 1970
const activityOf = front => {
  const out = [];
  for (const m of (field(front, 'activity') || '').matchAll(/\b(\d{4})-(\d{2})-(\d{2}):(\d{1,6})\b/g)) {
    const day = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5;
    if (+m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 && +m[4] > 0) out.push(day, +m[4]);
  }
  return out.length ? out.slice(0, 2 * 4000) : undefined;
};

// A summary for the page: short strings only, rendered as text (never HTML). stale: the note changed after it
// was summarized, which the reader says.
const summaryText = s => [s.g, s.d.length ? `Decided: ${s.d.join('; ')}.` : '', s.o.length ? `Still open: ${s.o.join('; ')}.` : ''].filter(Boolean).join(' ');
function summaryOf(entry, hash) {
  if (!entry || typeof entry.gist !== 'string' || !entry.gist.trim()) return undefined;
  const list = v => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && x.trim()).slice(0, 6).map(x => x.trim().slice(0, 240));
  return {
    g: entry.gist.trim().slice(0, 700), d: list(entry.decided), o: list(entry.open),
    m: clip(entry.model, 60) || 'a local model', t: Date.parse(entry.at) || 0,
    ...(entry.hash && entry.hash !== hash ? { stale: 1 } : {}),
  };
}

const notes = files.flatMap(file => {
  const rel = relative(root, file).split(sep).join('/');
  let stat, text;
  try { stat = statSync(file); text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); } catch { skipped++; return []; }
  const hash = summaries ? noteHash(text) : null;
  const fm = text.match(frontMatter);
  const front = fm ? fm[1] : '';
  if (fm) text = text.slice(fm[0].length);
  const heading = text.match(/^# +(.+?)\s*#*\s*$/m);
  if (heading) text = text.slice(0, heading.index) + text.slice(heading.index + heading[0].length);
  const stem = rel.replace(/\.(md|markdown)$/i, '');
  const base = stem.split('/').pop();
  const title = (field(front, 'title') || heading?.[1] || base.replace(/[-_]+/g, ' ')).replace(/\[\[|\]\]/g, '').trim();
  const updatedIso = dateField(front, ['updated', 'modified']);
  const createdIso = dateField(front, ['created', 'date']);
  const birth = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
  const updated = (updatedIso && toTime(updatedIso)) || stat.mtimeMs;
  const created = Math.min((createdIso && toTime(createdIso)) || birth, updated);
  return [{
    rel, stem, base, title, body: text,
    folder: rel.includes('/') ? rel.split('/')[0] : 'Notes',
    tags: tagsOf(front, text),
    aliases: listField(front, 'aliases?').map(a => a.trim().replace(/^["']|["']$/g, '')).filter(Boolean),
    modified: updated, created, updated, activity: activityOf(front),
    summary: summaries ? summaryOf(summaries.notes?.[noteKey(front, rel)], hash) : undefined,
    meta: {
      source: clip(field(front, 'source')),
      author: clip(field(front, 'author')),
      status: clip(field(front, 'status'), 40),
      ai: truthy(field(front, 'ai_generated')) || /^(ai|claude|chatgpt|gpt)/i.test(field(front, 'author') || ''),
      // unit pages and study guides carry their course and unit, for the Schoolwork tab
      ...(/^unit-(page|guide)$/.test(field(front, 'source') || '') ? { course: clip(field(front, 'course')), unit: clip(field(front, 'unit')),
        order: Number(field(front, 'order')) || 0, gist: clip(field(front, 'gist'), 240), test: clip(field(front, 'next_test'), 160),
        latest: clip(field(front, 'latest'), 10), counts: clip(field(front, 'counts'), 80) } : {}),
    },
  }];
});
if (skipped) console.log(`Skipped ${skipped} folder(s) or file(s) it couldn't read (no permission).`);
if (tooBig.length) console.log(`Left out ${tooBig.length} note(s) over 4 MB: ${tooBig.map(f => relative(root, f)).join(', ')}`);
if (!notes.length) fail(`no .md files found in ${root}. Pick the folder that holds your notes (hidden folders like .obsidian are skipped).`);

// ---- lookup tables (first note wins on duplicates) ----
const keyed = new Map();
const addKey = (k, i) => { k = k.toLowerCase(); if (!keyed.has(k)) keyed.set(k, i); };
notes.forEach((n, i) => { addKey(n.stem, i); addKey(n.base, i); addKey(n.title, i); n.aliases.forEach(a => addKey(a, i)); });
const lookup = name => keyed.get(name.trim().toLowerCase().replace(/\.(md|markdown)$/, ''));

// ---- markdown rendering (raw HTML in notes is escaped, never passed through) ----
const md = new MarkdownIt({ html: false, linkify: false });
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  if (token.tag === 'h2' || token.tag === 'h3') {
    const inline = tokens[idx + 1];
    const text = (inline?.children || []).filter(c => c.type === 'text' || c.type === 'code_inline').map(c => c.content).join('').trim() || 'Section';
    token.attrSet('id', `section-${env.sections.length}`);
    env.sections.push(text.slice(0, 140));
  }
  return self.renderToken(tokens, idx, options);
};
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const href = token.attrGet('href') || '';
  token.attrs = [];
  let target;
  if (href.startsWith('note:')) target = Number(href.slice(5));
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#')) {
    try {
      const path = decodeURIComponent(href.split('#')[0]);
      if (path) target = lookup(posix.normalize(posix.join(posix.dirname(env.rel), path)));
    } catch { /* bad escape: leave as plain link */ }
  }
  if (target !== undefined) {
    token.attrSet('href', '#');
    token.attrSet('data-page', String(target));
    if (target !== env.index) env.links.add(target);
  } else if (/^(https?:|mailto:)/i.test(href)) {
    token.attrSet('href', href); token.attrSet('target', '_blank'); token.attrSet('rel', 'noopener noreferrer');
  } else token.attrSet('href', '#');
  return self.renderToken(tokens, idx, options);
};

const wikiLinks = text => outsideFences(text, line => line
  .replace(/!\[\[[^\]]*\]\]/g, '')
  .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (m, target, alias) => {
    const label = (alias || target).replace(/[[\]]/g, '').trim();
    const found = lookup(target);
    return found === undefined ? label : `[${label}](note:${found})`;
  }));

let rendered = notes.map((note, index) => {
  const env = { rel: note.rel, index, links: new Set(), sections: [] };
  const html = md.render(wikiLinks(note.body), env);
  const words = (note.body.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
  return { note, html, sections: env.sections, links: [...env.links].sort((a, b) => a - b), words };
});

// ---- undirected edges for layout and clustering; directed links kept for the reader ----
const edgeKeys = new Set();
rendered.forEach((r, i) => r.links.forEach(j => edgeKeys.add(i < j ? `${i},${j}` : `${j},${i}`)));
let edges = [...edgeKeys].map(e => e.split(',').map(Number));

// ---- keep the most connected notes if the vault is huge ----
if (rendered.length > maxNotes) {
  const kept = keepMostConnected(rendered.map(r => r.note), edges, maxNotes);
  console.log(`Vault has ${rendered.length} notes; showing the ${maxNotes} most connected (change with --max).`);
  const { remap } = kept;
  rendered = kept.keep.map(i => rendered[i]);
  edges = kept.edges;
  rendered.forEach(r => {
    r.links = r.links.filter(j => remap.has(j)).map(j => remap.get(j));
    r.html = r.html.replace(/data-page="(\d+)"/g, (m, n) => remap.has(Number(n)) ? `data-page="${remap.get(Number(n))}"` : 'data-page=""');
  });
}
edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

// ---- clusters: by folders, tags or links; at most eight spiral arms ----
const { groups, method } = clusterNotes(rendered.map(r => r.note), edges, clusterMode);
const { clusters, clusterOf } = capClusters(groups, 8);

const nodes = rendered.map(({ note, html, sections, links, words }, i) => ({
  title: note.title, path: note.rel, folder: note.folder, tags: note.tags,
  cluster: clusterOf[i], created: Math.round(note.created), updated: Math.round(note.updated),
  ...(note.activity ? { act: note.activity } : {}),
  ...(note.summary ? { sum: note.summary } : {}),
  words, sections, links, html,
  meta: Object.fromEntries(Object.entries(note.meta).filter(([, v]) => v)),
}));
if (similar) {
  // sim: similar notes as [note, score]; ss: for a section, similar sections elsewhere as [section, [[note, section], ...]]
  const at = new Map(nodes.map((n, i) => [n.path, i]));
  nodes.forEach(n => {
    const sim = (similar.notes?.[n.path] || []).filter(([p]) => at.has(p) && p !== n.path).map(([p, s]) => [at.get(p), Number(s) || 0]);
    if (sim.length) n.sim = sim.slice(0, 5);
  });
  const bySection = new Map();
  for (const [key, list] of Object.entries(similar.passages || {})) {
    const cut = key.lastIndexOf('#'), i = at.get(key.slice(0, cut)), k = Number(key.slice(cut + 1));
    if (i === undefined || !Number.isInteger(k)) continue;
    const targets = (list || []).filter(([p, s2]) => at.has(p) && Number.isInteger(s2)).map(([p, s2]) => [at.get(p), s2]).slice(0, 3);
    if (!targets.length) continue;
    if (!bySection.has(i)) bySection.set(i, []);
    bySection.get(i).push([k, targets]);
  }
  for (const [i, ss] of bySection) nodes[i].ss = ss.sort((a, b) => a[0] - b[0]);
}

const graph = { app: 'second-brain', version: 2, owner, built: Date.now(), method, clusters, nodes, edges, ...(upcoming ? { upcoming } : {}) };
try {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, assemble(graph));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(graph));
  if (indexOut) {
    // the assistant's copy: every passage as text, with the note it belongs to
    const index = {
      app: 'second-brain-index', version: 1, owner, built: graph.built,
      notes: nodes.map(n => ({ title: n.title, path: n.path, folder: n.folder, tags: n.tags, created: n.created, updated: n.updated })),
      // a note's summary (section -2) comes before its own passages, marked as the model's work
      passages: nodes.flatMap((n, i) => [...(n.sum ? [{ note: i, section: -2, heading: 'AI summary', text: summaryText(n.sum) }] : []),
        ...passagesOf(n.html).map(p => ({ note: i, section: p.section, heading: p.head, text: p.body }))]),
    };
    writeFileSync(indexOut, JSON.stringify(index));
  }
} catch (e) {
  fail(`couldn't save ${e.path || outPath} (${e.code || e.message}). Try another place with --out.`);
}
console.log(`${nodes.length} notes, ${edges.length} links, ${clusters.length} spiral arms -> ${outPath}`);
console.log(`Arms by ${method}${clusterMode === 'auto' ? ' (picked automatically; change with --cluster folders|tags|links)' : ''}.`);
console.log('This file holds the full text of your notes. Keep it private; do not upload or commit it.');

if (!opts.open) console.log('Tip: add --open to open it in your browser automatically.');
else {
  const [cmd, cmdArgs, extra] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '""', `"${outPath}"`], { windowsVerbatimArguments: true, windowsHide: true }]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [outPath], {}];
  let reported = false;
  const failed = () => { if (!reported) console.log(`Couldn't open a browser. Open this file yourself:\n  ${outPath}`); reported = true; };
  const child = spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true, ...extra });
  const timer = setTimeout(() => child.unref(), 5000);
  child.on('error', () => { clearTimeout(timer); failed(); });
  child.on('exit', code => { clearTimeout(timer); if (code) failed(); else console.log('Opened in your browser.'); });
}
