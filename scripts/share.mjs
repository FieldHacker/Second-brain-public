#!/usr/bin/env node
// Explicit, local exports. Never follow links to expand a selection.
import { readdirSync, readFileSync, lstatSync, realpathSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve, dirname, join, relative, isAbsolute, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';
import { buildGroups } from '../src/groups.js';
import { redact } from './brain-core.mjs';

const normalize = s => String(s).replace(/\\/g, '/').replace(/\/$/, '');
const key = s => normalize(s).replace(/\.(md|markdown)$/i, '').toLowerCase();
const inside = (root, file) => { const r = relative(root, file); return r !== '..' && !r.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && !isAbsolute(r); };
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const scalar = s => {
  const quoted = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*')(?:\s+#.*)?$/.exec(s);
  if (quoted) s = quoted[1];
  else s = s.replace(/\s+#.*$/, '');
  try { return JSON.parse(s); } catch { return s.replace(/^'(.*)'$/, (_, v) => v.replace(/''/g, "'")); }
};
function parse(text, path) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text), meta = {};
  if (match) {
    let multiline = null;
    for (const line of match[1].split('\n')) {
      const m = /^(?:"(\w+)"|'(\w+)'|(\w+)):[ \t]*(.*)$/.exec(line);
      if (m) {
        const field = m[1] || m[2] || m[3], value = m[4];
        multiline = /^[>|]/.test(value) || !value ? field : null;
        meta[field] = multiline ? '' : String(scalar(value));
      } else if (multiline && /^[ \t]+\S/.test(line)) meta[multiline] += ' ' + line.trim().replace(/^-\s*/, '');
    }
    for (const field of Object.keys(meta)) meta[field] = meta[field].trim();
    text = text.slice(match[0].length);
  } else if (text.startsWith('---\n')) throw new Error('Unclosed frontmatter; fix the note before sharing.');
  return { path, meta, body: text, title: meta.title || /^# +(.+)$/m.exec(text)?.[1] || path.split('/').pop().replace(/\.(md|markdown)$/i, '') };
}

// These records cannot be exported even by an explicit --note. Topic hubs are ordinary group pages,
// but imported conversations, private teacher feedback, and their summary records are not shareable.
export function shareable(n) {
  const source = n.meta.source || '';
  return !/(^|\/)(handoffs?|texts?|messages?|imessages?|sms|chats?|chatgpt|claude|conversations?|shared)(\/|$)/i.test(n.path)
    && !/(teacher[ -]?comments?|submission[ -]?(comments?|feedback)|grades?)(?:\b|_)/i.test(`${n.title} ${n.path} ${source} ${n.meta.tags || ''}`)
    && (!/chatgpt|claude/i.test(source) || /^(chatgpt|claude)-topics$/i.test(source))
    && !/handoff|imessage|sms|(^|-)texts?($|-)|messages?|ai-summary|chat-summary/i.test(source)
    && !/^(handoff|chat|conversation|text|message|grade|teacher-comment)s?$/i.test(n.meta.type || '')
    && !n.meta.chatgpt_id && !n.meta.claude_id && !n.meta.conversation_id;
}

function readNotes(root, allowed) {
  const notes = [], skipped = new Map();
  const walk = dir => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (/^[._]/.test(e.name) || /^(node_modules|dist|Shared)$/i.test(e.name) || e.isSymbolicLink()) continue;
      const file = join(dir, e.name), path = normalize(relative(root, file));
      // Do not even read arms this MCP caller cannot access.
      if (allowed && !allowed(path.includes('/') || e.isDirectory() ? path.split('/')[0] : 'Notes')) continue;
      if (e.isDirectory()) walk(file);
      else if (/\.(md|markdown)$/i.test(e.name)) {
        // a note too big to share, or with broken frontmatter, is left out (and named if picked) instead of stopping every share
        if (lstatSync(file).size > 4_000_000) { skipped.set(path, 'That note is over the 4 MB sharing limit.'); continue; }
        try { notes.push(parse(readFileSync(file, 'utf8'), path)); } catch (err) { skipped.set(path, err.message); }
      }
    }
  };
  walk(root);
  notes.skipped = skipped;
  return notes;
}

function resolver(notes) {
  const paths = new Map(), bases = new Map();
  for (const n of notes) {
    const path = key(n.path), base = key(n.path.split('/').pop());
    paths.set(path, [...(paths.get(path) || []), n]);
    bases.set(base, [...(bases.get(base) || []), n]);
  }
  return (href, from) => {
    try { href = decodeURIComponent(href); } catch { return null; }
    const name = normalize(href).split('#')[0].replace(/^<|>$/g, '');
    if (!name) return from;
    const candidates = [...new Set([key(name), key(posix.normalize(posix.join(posix.dirname(from.path), name)))])];
    let hits = [...new Set(candidates.flatMap(k => paths.get(k) || []))];
    if (!hits.length && !name.includes('/')) hits = bases.get(key(name)) || [];
    return hits.length === 1 ? hits[0] : null;
  };
}

export function selectNotes(all, { subjects = [], notes = [] } = {}) {
  if (!Array.isArray(subjects) || !Array.isArray(notes) || [...subjects, ...notes].some(s => typeof s !== 'string' || !s.trim())) throw new Error('subjects and notes must be lists of nonempty strings.');
  if (!subjects.length && !notes.length) throw new Error('Explicitly choose --subject or --note.');
  const safe = all.filter(shareable), chosen = new Set(), lookup = resolver(safe), labels = [];
  for (const path of notes) {
    const n = safe.find(n => normalize(n.path) === normalize(path));
    if (!n) throw new Error(all.skipped?.get(normalize(path)) || 'The chosen note is missing, restricted, or is a private record that cannot be shared.');
    chosen.add(n);
  }
  if (!subjects.length) return { selected: [...chosen].sort((a, b) => a.path.localeCompare(b.path)), title: [...chosen].map(n => n.title).join(', ') };
  const choices = [];
  const add = (name, paths, members) => choices.push({ name, paths, members });
  // Modern Schoolwork courses, including unit pages and notes filed in the course.
  const courses = new Map();
  for (const n of safe) {
    const m = /^(School\/[^/]+\/\d{4}-\d{2}\/([^/]+))\//.exec(n.path);
    if (m) { if (!courses.has(m[1])) courses.set(m[1], []); courses.get(m[1]).push(n); }
  }
  for (const [folder, members] of courses) {
    const name = folder.split('/').pop();
    add(name, [folder], members);
    for (const page of members.filter(n => n.meta.source === 'unit-page')) {
      const unit = page.meta.unit || page.title.replace(/^[^:]+:\s*/, '');
      // Unit pages explicitly list the notes matched by Schoolwork. Only their direct links inside
      // this same course qualify; a linked chat or a note elsewhere can never join the export.
      const linked = new Set([...page.body.matchAll(/\[\[([^\]|#]+)(?:[^\]]*)\]\]/g)].map(m => lookup(m[1], page)));
      const unitMembers = members.filter(n => n === page || n.meta.unit === unit
        || n.path.startsWith(`${folder}/${unit}/`) || n.path.startsWith(`${folder}/Canvas/${unit}/`) || linked.has(n));
      add(`${name} / ${unit}`, [page.path, `${folder} / ${unit}`], unitMembers.filter(n => n.meta.source !== 'course-page' && (n === page || n.meta.source !== 'unit-page') && (!n.meta.unit || n.meta.unit === unit)));
    }
  }
  // Legacy course folders and topic groups use precisely the map's grouping rules.
  const arms = [...new Set(all.map(n => n.path.split('/')[0]))];
  const nodes = all.map(n => ({ ...n, cluster: arms.indexOf(n.path.split('/')[0]) }));
  const groupLookup = resolver(all);
  const edges = [];
  all.forEach((n, i) => { for (const m of n.body.matchAll(/\[\[([^\]|#]+)/g)) { const j = all.indexOf(groupLookup(m[1], n)); if (j >= 0 && j !== i) edges.push([i, j]); } });
  for (const g of buildGroups(nodes, edges, arms.map(name => ({ name }))).groups) {
    if (g.kind === 'other') continue;
    const members = g.members.map(i => all[i]).filter(shareable);
    if (!members.length) continue;
    if (members.some(n => /^School\/[^/]+\/\d{4}-\d{2}\//.test(n.path))) continue;
    const folder = g.kind === 'folder' ? members[0].path.split('/').slice(0, 2).join('/') : null;
    add(g.name, folder ? [folder] : [all[g.anchor]?.path].filter(Boolean), members);
    for (const u of g.units) add(`${g.name} / ${u.name}`, folder ? [`${folder} / ${u.name}`] : [], u.members.map(i => all[i]).filter(shareable));
  }
  for (const subject of subjects) {
    const hits = choices.filter(c => [c.name, ...c.paths].some(s => key(s) === key(subject)));
    if (hits.length !== 1) {
      // name some that do exist (the closest first), so the next try can hit one
      const names = [...new Set(choices.map(c => c.name))], k = key(subject);
      const near = names.filter(n => key(n).includes(k) || k.includes(key(n)) || key(n).split(/[\s/]+/).some(w => w.length > 3 && k.includes(w)));
      const some = (near.length ? near : names).slice(0, 8).map(n => `"${n}"`).join(', ');
      throw new Error(hits.length ? 'Subject is ambiguous; use its full course folder or unit-page path.'
        : `No shareable subject matches "${subject}". Use its exact course or topic name (unit: "Course / Unit")${some ? `, such as ${some}` : ''}.`);
    }
    hits[0].members.forEach(n => chosen.add(n));
    labels.push(hits[0].name);
  }
  const selected = [...chosen].sort((a, b) => a.path.localeCompare(b.path));
  return { selected, title: [...new Set([...labels, ...notes.map(path => safe.find(n => normalize(n.path) === normalize(path)).title)])].join(', ') };
}

function privateText(s) {
  return redact(s).replace(/\[hidden\]/gi, '')
    .replace(/file:\/\/\/?(?:[^\s<>"']+|"[^"]*")/gi, '')
    .replace(/(?:(?<!\w)[A-Za-z]:[\\/]|\\\\[^\\\s]+\\)[^\n<>"'`|]*/g, '')
    .replace(/(?:~\/|\.\.?[\\/]|(?<![:/\w])\/(?!\/)[\p{L}_.-])[^\n<>"'`|]*/gu, '');
}
const privateHeading = s => /^(?:(?:teacher(?:'s)?|instructor(?:'s)?|submission|student)\s+)?(?:comments?|feedback|grades?|scores?|grading)(?:\b|:)/i.test(s.replace(/[*_]/g, '').trim());
function cleanBody(body) {
  let skip = 0;
  return body.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split('\n').filter(line => {
    const h = /^\s{0,3}(#{1,6})\s+(.+)$/.exec(line.replace(/^(?:\s*>\s*)+/, ''));
    if (h) { if (skip && h[1].length <= skip) skip = 0; if (privateHeading(h[2])) skip = h[1].length; }
    return !skip && !/^\s*(?:[-*>]\s*)?(?:\*\*)?(?:(?:teacher|instructor|submission)\s+)?(?:comments?|feedback|grades?|scores?)(?:\*\*)?\s*:/i.test(line);
  }).join('\n');
}

// Serialize parsed tokens rather than copying raw Markdown: this also drops unused reference-link
// definitions and image URLs, where private paths can otherwise hide. Raw HTML stays escaped.
function markdown(tokens) {
  let out = '', lists = [], row = [], columns = 0, quotes = [];
  const inline = ts => {
    let s = '';
    for (const t of ts || []) {
      if (t.type === 'text') s += t.content.replace(/([\\`*_[\]<>])/g, '\\$1');
      else if (t.type === 'code_inline') { const fence = '`'.repeat(Math.max(0, ...[...t.content.matchAll(/`+/g)].map(m => m[0].length)) + 1); s += `${fence} ${t.content} ${fence}`; }
      else if (t.type === 'softbreak' || t.type === 'hardbreak') s += '\n';
      else if (t.type === 'link_open') s += '[';
      else if (t.type === 'link_close') s += `](${t.meta})`;
      else if (/^(strong|em|s)_/.test(t.type)) s += t.type.startsWith('strong') ? '**' : t.type.startsWith('em') ? '*' : '~~';
    }
    return s;
  };
  for (const t of tokens) {
    if (t.type === 'inline') { const text = inline(t.children); if (row.length) row.push(text); else out += text; }
    else if (t.type === 'heading_open') out += '\n' + '#'.repeat(+t.tag.slice(1)) + ' ';
    else if (t.type === 'heading_close' || t.type === 'paragraph_close') out += '\n\n';
    else if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') lists.push(t.type === 'ordered_list_open' ? Number(t.attrGet('start') || 1) : null);
    else if (t.type.endsWith('list_close')) { lists.pop(); out += '\n'; }
    else if (t.type === 'list_item_open') { const k = lists.length - 1; out += '  '.repeat(k) + (lists[k] === null ? '- ' : `${lists[k]++}. `); }
    else if (t.type === 'fence' || t.type === 'code_block') { const fence = '~'.repeat(Math.max(2, ...[...t.content.matchAll(/~+/g)].map(m => m[0].length)) + 1); out += `\n${fence}${t.info || ''}\n${t.content}\n${fence}\n\n`; }
    else if (t.type === 'hr') out += '\n---\n\n';
    else if (t.type === 'blockquote_open') quotes.push(out.length);
    else if (t.type === 'blockquote_close') { const start = quotes.pop(); out = out.slice(0, start) + out.slice(start).trim().split('\n').map(s => '> ' + s).join('\n') + '\n\n'; }
    else if (t.type === 'tr_open') row = [''];
    else if (t.type === 'tr_close') { columns = row.length - 1; out += '| ' + row.slice(1).map(s => s.replace(/\|/g, '\\|')).join(' | ') + ' |\n'; row = []; }
    else if (t.type === 'thead_close') out += '| ' + Array(columns).fill('---').join(' | ') + ' |\n';
  }
  return out.trim();
}

export function renderShare(selected, { title, date }) {
  const lookup = resolver(selected), ids = new Map(selected.map((n, i) => [n, `note-${i + 1}`]));
  const md = new MarkdownIt({ html: false, linkify: false });
  // Parse even local/unsafe schemes so their destinations and titles can be removed entirely.
  md.validateLink = () => true;
  const sections = selected.map(n => {
    const target = href => {
      let decoded; try { decoded = decodeURIComponent(href); } catch { return null; }
      if (privateText(decoded) !== decoded) return null;
      if ([...ids.values()].some(id => href === '#' + id)) return href;
      if (/^https?:\/\//i.test(href) && !/^https?:\/\/(localhost|127\.|\[::1\])/i.test(href)) return href;
      const found = lookup(href, n);
      return found ? '#' + ids.get(found) : null;
    };
    let body = cleanBody(n.body).replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, href, label) => {
      const url = target(href), text = label || href.split('#')[0].split('/').pop();
      return url ? `[${text.replace(/[\[\]]/g, '')}](${url})` : text;
    });
    // Reference definitions can appear immediately after prose in imported notes. Parse them in a
    // separate block so destinations and optional titles never fall through as visible paragraph text.
    const definitions = [];
    body = body.replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*(?:\n[ \t]+[^\n]+)*/gm, s => { definitions.push(s); return ''; });
    const parsed = md.parse(definitions.join('\n') + '\n\n' + body, {}), tokens = [];
    let omittedHeading = 0;
    for (let i = 0; i < parsed.length; i++) {
      const t = parsed[i];
      if (t.type === 'heading_open') {
        const level = Number(t.tag.slice(1));
        if (omittedHeading && level <= omittedHeading) omittedHeading = 0;
        if (privateHeading(parsed[i + 1]?.content || '')) omittedHeading = level;
      }
      if (omittedHeading) continue;
      if (t.type === 'table_open') {
        const end = parsed.findIndex((p, k) => k > i && p.type === 'table_close');
        if (end >= 0 && parsed.slice(i, end).some(p => p.type === 'inline' && privateHeading(p.content))) { i = end; continue; }
      }
      tokens.push(t);
    }
    for (const block of tokens) {
      if (block.type === 'html_block') block.content = '';
      if (block.type === 'fence' || block.type === 'code_block') { block.content = privateText(block.content); block.info = privateText(block.info || ''); }
      if (!block.children) continue;
      const stack = [];
      for (const t of block.children) {
        if (t.type === 'link_open') { const href = target(t.attrGet('href') || ''); stack.push(href); if (href) t.attrs = [['href', href]]; else t.type = 'share_removed'; }
        else if (t.type === 'link_close') { const href = stack.pop(); if (href) t.meta = href; else t.type = 'share_removed'; }
        else if (t.type === 'image') { t.type = 'text'; t.content = privateText(t.content || ''); t.children = null; t.attrs = null; }
        else if (t.type === 'text' || t.type === 'code_inline') t.content = privateText(t.content);
      }
      block.children = block.children.filter(t => t.type !== 'share_removed');
    }
    const plain = s => privateText(s).replace(/[\r\n\t]+/g, ' ').trim();
    const meta = Object.fromEntries(['title', 'date', 'source'].filter(k => n.meta[k]).map(k => [k, plain(n.meta[k])]));
    const name = plain(n.title) || 'Note';
    return { id: ids.get(n), name, meta, html: md.renderer.render(tokens, md.options, {}), md: markdown(tokens) };
  });
  const toc = sections.map(s => `<li><a href="#${s.id}">${escape(s.name)}</a></li>`).join('');
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escape(title)}</title><style>body{font:17px/1.65 system-ui,sans-serif;color:#17212b;background:#faf9f6;margin:0 auto;padding:24px;max-width:820px;overflow-wrap:anywhere}h1,h2,h3{line-height:1.25}nav,article{background:white;border:1px solid #ddd;border-radius:12px;padding:20px;margin:20px 0}a{color:#075b9b}pre{white-space:pre-wrap;background:#f2f3f5;padding:12px;border-radius:6px}table{display:block;overflow:auto;border-collapse:collapse}td,th{border:1px solid #ddd;padding:8px}dt{font-weight:600}dd{margin:0 0 8px}article{scroll-margin-top:16px}@media(max-width:500px){body{padding:12px}nav,article{padding:14px}}@media print{body{max-width:none}article{break-before:page}}</style></head><body><header><h1>${escape(title)}</h1><p>Shared ${escape(date)} · Read-only copy · ${sections.length} notes</p></header><nav aria-label="Contents"><h2>Contents</h2><ol>${toc}</ol></nav>${sections.map(s => `<article id="${s.id}"><h2>${escape(s.name)}</h2>${Object.keys(s.meta).length ? '<dl>' + Object.entries(s.meta).map(([k, v]) => `<dt>${k}</dt><dd>${escape(v)}</dd>`).join('') + '</dl>' : ''}${s.html}</article>`).join('\n')}</body></html>\n`;
  const literal = s => String(s).replace(/([\\`*_[\]<>!#|])/g, '\\$1');
  const copy = `# ${literal(title)}\n\nShared ${date} · Read-only copy\n\n${sections.map(s => `<a id="${s.id}"></a>\n\n## ${literal(s.name)}\n\n${Object.entries(s.meta).map(([k, v]) => `**${k}:** ${literal(v)}`).join('\n\n')}\n\n${s.md}`).join('\n\n---\n\n')}\n`;
  return { html, markdown: copy };
}

export function shareNotes({ root, subjects = [], notes = [], allowed, now = new Date() } = {}) {
  if (!root) throw new Error('A notes folder is required (--notes or SECOND_BRAIN_NOTES).');
  root = realpathSync(resolve(root));
  const selection = selectNotes(readNotes(root, allowed), { subjects, notes }), selected = selection.selected;
  if (!selected.length) throw new Error('No shareable notes in this selection.');
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const title = privateText(selection.title) || 'Notes';
  const stem = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120).replace(/[. ]+$/, '') || 'Notes';
  const folder = join(dirname(root), 'Shared');
  try { if (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory()) throw new Error('Shared must be a regular folder.'); } catch (e) { if (e.code !== 'ENOENT') throw e; mkdirSync(folder); }
  if (inside(root, realpathSync(folder))) throw new Error('Shared must be beside the notes folder.');
  const output = renderShare(selected, { title, date });
  // Exclusive creation prevents silently replacing an earlier hand-picked share.
  for (let i = 1; ; i++) {
    const base = `${stem} (shared ${date})${i === 1 ? '' : ` (${i})`}`;
    const html = join(folder, base + '.html'), md = join(folder, base + '.md');
    try { writeFileSync(html, output.html, { flag: 'wx' }); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    try { writeFileSync(md, output.markdown, { flag: 'wx' }); } catch (e) { unlinkSync(html); if (e.code === 'EEXIST') continue; throw e; }
    return { ok: true, path: html, markdown_path: md, count: selected.length, title };
  }
}

export function main(argv = process.argv.slice(2)) {
  const opts = { subjects: [], notes: [] };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') { console.log('Usage: node scripts/share.mjs --notes <folder> [--subject "Course / Unit"] [--note "Arm/note.md"]\n--subject and --note are repeatable and can be combined. SECOND_BRAIN_NOTES supplies the notes folder.'); return; }
    if (!['--notes', '--subject', '--note'].includes(flag) || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Unknown option or missing value: ${flag}`);
    const value = argv[++i];
    if (flag === '--notes') opts.root = value;
    else opts[flag === '--subject' ? 'subjects' : 'notes'].push(value);
  }
  opts.root ||= process.env.SECOND_BRAIN_NOTES;
  console.log(JSON.stringify(shareNotes(opts), null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (e) { console.error(`Share: ${e.message}`); process.exitCode = 1; }
}
