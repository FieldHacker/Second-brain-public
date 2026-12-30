#!/usr/bin/env node
// One-home Notion sync: feeds Second Brain unit study guides and school due dates to Notion,
// reads back Due "Done" ticks (never unticks), and saves the user's "My notes" blocks back to the vault.
// No API calls and no vault reads without a configured token.
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, join, dirname, basename, posix, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import { parseFlashcards, parseChoice } from '../src/study.js';
import { API, DEFAULT_CONFIG, NOTION_VERSION, digest, readJson, saveState, uuid, splitChunks, generatedGuides } from './notion-export.mjs';
import { loadStore, changing, saveStore, markItemDone, cleanItem, sameThing, daysUntil, ymd } from './upcoming-core.mjs';
import { recordings, packTitle, handwritingOf, findPack } from './study-packs.mjs';

const MAX_RICH_TEXT_LEN = 1900;   // Notion limit is 2000; 1900 leaves safety room.
const MAX_RICH_TEXT_ITEMS = 100;  // Notion limit per block.
const MAX_BLOCKS_PER_REQ = 100;   // Notion limit per append request.
const MAX_PAYLOAD_BYTES = 450_000;
const MAX_BLOCK_ELEMENTS = 1000;    // Notion limit per request, nested blocks included.
const MAX_EQUATION_LEN = 1000;
const DEFAULT_MIN_INTERVAL_MS = 350; // Stay strictly under 3 requests/second.
const DEFAULT_MAX_RETRIES = 5;
const MAX_CHILDREN_DEPTH = 4;

const GUIDES_DB_TITLE = 'Study guides';
const DUE_DB_TITLE = 'Due';
const CLASS_NOTES_DB_TITLE = 'Class notes';
const MY_NOTES_TITLE = 'My notes';
const MAX_TOGGLE_PAYLOAD_BYTES = 150_000;

const NOTION_CODE_LANGS = new Set([
  'abap', 'abc', 'agda', 'arduino', 'ascii art', 'assembly', 'bash', 'basic', 'bnf', 'c', 'c#', 'c++',
  'clojure', 'coffeescript', 'coq', 'css', 'dart', 'dhall', 'diff', 'docker', 'ebnf', 'elixir', 'elm',
  'erlang', 'f#', 'flow', 'fortran', 'gherkin', 'glsl', 'go', 'graphql', 'groovy', 'haskell', 'hcl',
  'html', 'idris', 'java', 'javascript', 'json', 'julia', 'kotlin', 'latex', 'less', 'lisp', 'livescript',
  'llvm ir', 'lua', 'makefile', 'markdown', 'markup', 'matlab', 'mathematica', 'mermaid', 'nix', 'notion formula',
  'objective-c', 'ocaml', 'pascal', 'perl', 'php', 'plain text', 'powershell', 'prolog', 'protobuf', 'purescript',
  'python', 'r', 'racket', 'reason', 'ruby', 'rust', 'sass', 'scala', 'scheme', 'scss', 'shell', 'smalltalk',
  'solidity', 'sql', 'swift', 'toml', 'typescript', 'vb.net', 'verilog', 'vhdl', 'visual basic', 'webassembly',
  'xml', 'yaml', 'java/c/c++/c#',
]);

const CODE_LANG_ALIASES = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', py: 'python',
  sh: 'shell', zsh: 'shell', ps1: 'powershell', yml: 'yaml', tex: 'latex', md: 'markdown',
  text: 'plain text', txt: 'plain text', cpp: 'c++', cs: 'c#', fs: 'f#', rb: 'ruby', rs: 'rust',
  kt: 'kotlin', dockerfile: 'docker',
};

const FREE_BLOCK_LIMIT_RE = /used all of its free blocks|free blocks|block limit/i;
const FREE_BLOCK_LIMIT_MSG = 'Notion Free plan block limit reached (your workspace has used all of its free blocks). Remove unused pages or upgrade your Notion plan, then retry.';

// Privacy filter for due dates: only school work (via "canvas" or a non-empty course).
// Never send items from texts, health, family, personal, check-in, or Canvas sign-in reminders.
const PRIVATE_VIA = /^(?:texts?|sms|imessage|messages?|health|family|personal|check-?in|canvas-?sign-?in)$/i;
const PRIVATE_SOURCE = /(?:^|\/|\[\[)(?:texts?|sms|imessage|messages?|health|family|personal)(?:\/|\||\]\]|$)/i;
const PRIVATE_ID = /^(?:canvas-signin|checkin-)/i;

// import_hash pattern (matches scripts/canvas-files.mjs and scripts/import-chatgpt.mjs).
const HASH_LINE = /^import_hash: .*\n/m;
export const noteHashOf = t => createHash('sha256').update(String(t ?? '').replace(/\r\n?/g, '\n').replace(HASH_LINE, '')).digest('hex').slice(0, 16);
const withImportHash = t => t.replace(/\n---\n/, `\nimport_hash: ${noteHashOf(t)}\n---\n`);

const md = new MarkdownIt({ html: false, linkify: false });

export function isSchoolItem(item) {
  if (!item || typeof item !== 'object' || !item.id || !item.title || !item.date) return false;
  const via = String(item.via || '').trim().toLowerCase();
  const course = String(item.course || '').trim();
  const source = String(item.source || '').trim();
  if (PRIVATE_VIA.test(via)) return false;
  if (PRIVATE_ID.test(String(item.id))) return false;
  if (via !== 'canvas' && source && PRIVATE_SOURCE.test(source)) return false;
  return via === 'canvas' || course.length > 0;
}

export function hasNotionToken(configPath = DEFAULT_CONFIG) {
  try {
    const config = readJson(resolve(configPath), {}, 'Notion config');
    return Boolean(config && typeof config === 'object' && !Array.isArray(config) && typeof config.token === 'string' && config.token.trim());
  } catch {
    return false;
  }
}

function cleanSelectName(val) {
  // Notion select options cannot contain commas and max out at 100 chars.
  return String(val ?? '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function safeUrl(url) {
  const s = String(url ?? '').trim();
  return /^(?:https?:\/\/|mailto:)/i.test(s) ? s : null;
}

function mapCodeLang(raw) {
  const l = String(raw ?? '').trim().toLowerCase();
  if (!l) return 'plain text';
  if (NOTION_CODE_LANGS.has(l)) return l;
  return CODE_LANG_ALIASES[l] || 'plain text';
}

function defaultStudySiteLine(label, studySiteUrl) {
  const site = safeUrl(studySiteUrl);
  return site ? `${label} — open this guide on the Second Brain study site (${site}).` : `${label} — open this guide on the Second Brain study site.`;
}

// Replace Obsidian [[path|Label]] or [[path]] wiki links with readable text outside code spans.
function cleanWikiLinks(text) {
  return String(text ?? '').replace(/\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g, (_, target, label) => {
    const t = String(label || '').trim();
    if (t) return t;
    const base = String(target || '').split('/').pop() || target;
    return base.replace(/\.md$/i, '').trim();
  });
}

function sameAnnotations(a = {}, b = {}) {
  return Boolean(a.bold) === Boolean(b.bold)
    && Boolean(a.italic) === Boolean(b.italic)
    && Boolean(a.strikethrough) === Boolean(b.strikethrough)
    && Boolean(a.underline) === Boolean(b.underline)
    && Boolean(a.code) === Boolean(b.code)
    && (a.color || 'default') === (b.color || 'default');
}

function pushTextRich(out, text, annotations = {}, link = null) {
  const s = String(text ?? '');
  if (!s) return;
  const hasAnno = Boolean(annotations.bold || annotations.italic || annotations.strikethrough || annotations.underline || annotations.code || (annotations.color && annotations.color !== 'default'));
  for (const chunk of splitChunks(s, MAX_RICH_TEXT_LEN)) {
    const prev = out[out.length - 1];
    if (prev && prev.type === 'text' && !prev.text.link && !link && sameAnnotations(prev.annotations, annotations)
      && prev.text.content.length + chunk.length <= MAX_RICH_TEXT_LEN) {
      prev.text.content += chunk;
      continue;
    }
    const item = { type: 'text', text: { content: chunk } };
    if (link) item.text.link = { url: link };
    if (hasAnno) item.annotations = { ...annotations };
    out.push(item);
  }
}

function pushRichWithMath(out, text, annotations = {}, link = null) {
  // Split inline $...$ math without matching currency like "$5 and $10".
  const s = cleanWikiLinks(text);
  const re = /\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;
  let last = 0, m;
  while ((m = re.exec(s)) !== null) {
    const expr = m[1];
    // Skip pure numbers like "$5$" or money spans that contain prose with no math markers
    if (/^\d+(?:[.,]\d+)?$/.test(expr)) continue;
    if (m.index > last) pushTextRich(out, s.slice(last, m.index), annotations, link);
    if (expr.length <= MAX_EQUATION_LEN && !annotations.code) {
      const item = { type: 'equation', equation: { expression: expr } };
      if (annotations.bold || annotations.italic || annotations.strikethrough) item.annotations = { ...annotations };
      out.push(item);
    } else {
      pushTextRich(out, `$${expr}$`, annotations, link);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) pushTextRich(out, s.slice(last), annotations, link);
}

function richTextFromPlain(text, annotations = {}) {
  const out = [];
  pushTextRich(out, text, annotations);
  return out.slice(0, MAX_RICH_TEXT_ITEMS);
}

function richTextPlain(richText = []) {
  return (Array.isArray(richText) ? richText : []).map(r => r?.plain_text ?? r?.text?.content ?? r?.equation?.expression ?? '').join('');
}

function inlineTokensToRichText(inlineToken, { studySiteUrl } = {}) {
  const out = [];
  const children = inlineToken?.children || [];
  const anno = { bold: false, italic: false, strikethrough: false, code: false };
  const linkStack = [];
  const curAnno = () => ({ ...(anno.bold ? { bold: true } : {}), ...(anno.italic ? { italic: true } : {}), ...(anno.strikethrough ? { strikethrough: true } : {}), ...(anno.code ? { code: true } : {}) });
  const curLink = () => linkStack.at(-1) || null;

  for (const tok of children) {
    switch (tok.type) {
      case 'text': pushRichWithMath(out, tok.content, curAnno(), curLink()); break;
      case 'code_inline': pushTextRich(out, tok.content, { ...curAnno(), code: true }, curLink()); break;
      case 'softbreak':
      case 'hardbreak': pushTextRich(out, '\n', curAnno(), curLink()); break;
      case 'strong_open': anno.bold = true; break;
      case 'strong_close': anno.bold = false; break;
      case 'em_open': anno.italic = true; break;
      case 'em_close': anno.italic = false; break;
      case 's_open': anno.strikethrough = true; break;
      case 's_close': anno.strikethrough = false; break;
      case 'link_open': linkStack.push(safeUrl(tok.attrGet?.('href'))); break;
      case 'link_close': linkStack.pop(); break;
      case 'image': {
        const src = tok.attrGet?.('src') || '';
        const alt = tok.content || basename(src) || 'diagram';
        const ext = safeUrl(src);
        if (ext) pushTextRich(out, `${alt} (${ext})`, curAnno(), ext);
        else pushTextRich(out, defaultStudySiteLine(`Picture "${alt}"`, studySiteUrl), { italic: true });
        break;
      }
      default:
        if (tok.content) pushRichWithMath(out, tok.content, curAnno(), curLink());
        break;
    }
  }
  return out;
}

function splitRichTextChunks(richText, maxItems = MAX_RICH_TEXT_ITEMS) {
  if (!richText.length) return [[]];
  const chunks = [];
  for (let i = 0; i < richText.length; i += maxItems) chunks.push(richText.slice(i, i + maxItems));
  return chunks;
}

function blockOf(type, data) {
  return { object: 'block', type, [type]: data };
}

function paragraphBlocks(richText) {
  if (!richText.length) return [];
  return splitRichTextChunks(richText).map(chunk => blockOf('paragraph', { rich_text: chunk }));
}

function calloutBlock(richText, emoji = '💡', color = 'blue_background', children = []) {
  const chunks = splitRichTextChunks(richText);
  const data = { rich_text: chunks[0] || [], icon: { type: 'emoji', emoji }, color };
  const extra = chunks.slice(1).map(c => blockOf('paragraph', { rich_text: c }));
  const allKids = [...extra, ...children];
  if (allKids.length) data.children = allKids.slice(0, MAX_BLOCKS_PER_REQ);
  return blockOf('callout', data);
}

function toggleBlock(summaryRich, children = []) {
  const chunks = splitRichTextChunks(summaryRich);
  const head = chunks[0] || richTextFromPlain('Details');
  const kids = [...chunks.slice(1).map(c => blockOf('paragraph', { rich_text: c })), ...children];
  const data = { rich_text: head };
  if (kids.length) data.children = kids.slice(0, MAX_BLOCKS_PER_REQ);
  return blockOf('toggle', data);
}

function codeBlocks(code, lang) {
  const notionLang = mapCodeLang(lang);
  const rt = splitChunks(String(code ?? '').replace(/\n$/, ''), MAX_RICH_TEXT_LEN).map(content => ({ type: 'text', text: { content } }));
  if (!rt.length) return [blockOf('code', { language: notionLang, rich_text: [{ type: 'text', text: { content: '' } }] })];
  return splitRichTextChunks(rt).map(chunk => blockOf('code', { language: notionLang, rich_text: chunk }));
}

// A drawing travels as its SVG until it is sent; then it becomes an uploaded picture. The drawings are light lines for the
// study page's dark background, so the picture brings that background along.
const drawingBlock = svg => ({ object: 'block', type: 'drawing', drawing: { svg: svg.trim() } });
export function drawingFile(svg) {
  const withNs = /^<svg\b[^>]*\sxmlns=/.test(svg) ? svg : svg.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  const [, , w, h] = (/^<svg\b[^>]*\sviewBox="([^"]+)"/.exec(withNs)?.[1] || '').trim().split(/[\s,]+/).map(Number);
  const sized = w > 0 && h > 0 && !/^<svg\b[^>]*\swidth=/.test(withNs) ? withNs.replace(/^<svg\b/, `<svg width="${w}" height="${h}"`) : withNs;
  return sized.replace(/^<svg\b[^>]*>/, m => `${m}<rect x="-5000" y="-5000" width="20000" height="20000" fill="#0b0e1c"/>`);
}

function equationBlock(expr) {
  const e = String(expr ?? '').trim();
  if (!e) return [];
  if (e.length <= MAX_EQUATION_LEN) return [blockOf('equation', { expression: e })];
  return codeBlocks(e, 'latex');
}

// Replace standalone $$...$$ blocks with unique placeholder lines outside code fences so markdown-it doesn't mangle them.
function extractDisplayMath(markdown) {
  const equations = [];
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inFence = false, fenceChar = '', fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (inFence) {
      out.push(line);
      if (fence && fence[0] === fenceChar && fence.length >= fenceLen) inFence = false;
      continue;
    }
    if (fence) {
      inFence = true; fenceChar = fence[0]; fenceLen = fence.length;
      out.push(line);
      continue;
    }
    const single = /^\s*\$\$(.+?)\$\$\s*$/.exec(line);
    if (single) {
      const id = equations.length;
      equations.push(single[1].trim());
      out.push('', `${/^\s*/.exec(line)[0]}SBNSEQUAL${id}END`, '');
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      const buf = [];
      let j = i + 1, found = false;
      while (j < lines.length) {
        if (/^\s*\$\$\s*$/.test(lines[j])) { found = true; break; }
        buf.push(lines[j]);
        j++;
      }
      if (found) {
        const id = equations.length;
        equations.push(buf.join('\n').trim());
        out.push('', `${/^\s*/.exec(line)[0]}SBNSEQUAL${id}END`, '');
        i = j;
        continue;
      }
    }
    out.push(line);
  }
  return { text: out.join('\n'), equations };
}

function findMatchingClose(tokens, startIdx, openType, closeType) {
  let depth = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    if (tokens[i].type === openType) depth++;
    else if (tokens[i].type === closeType) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

// Split an inline token's children on "*Answer:*" / "<em>Answer:?</em>".
function splitAnswerInline(inlineToken) {
  const kids = inlineToken?.children || [];
  for (let i = 0; i < kids.length - 2; i++) {
    if (kids[i].type === 'em_open' && kids[i + 1].type === 'text' && /^answer:?$/i.test(kids[i + 1].content.trim()) && kids[i + 2].type === 'em_close') {
      const before = kids.slice(0, i);
      while (before.length && (before.at(-1).type === 'softbreak' || before.at(-1).type === 'hardbreak' || (before.at(-1).type === 'text' && !before.at(-1).content.trim()))) {
        before.pop();
      }
      const after = kids.slice(i + 3);
      while (after.length && after[0].type === 'text' && !after[0].content.trim()) after.shift();
      if (after.length && after[0].type === 'text') after[0] = { ...after[0], content: after[0].content.replace(/^\s+/, '') };
      return { question: { children: before }, answer: { children: after } };
    }
  }
  return null;
}

// Split an inline token's children on "*Why:*" / "<em>Why:?</em>".
function splitWhyInline(inlineToken) {
  const kids = inlineToken?.children || [];
  for (let i = 0; i < kids.length - 2; i++) {
    if (kids[i].type === 'em_open' && kids[i + 1].type === 'text' && /^why:?$/i.test(kids[i + 1].content.trim()) && kids[i + 2].type === 'em_close') {
      const after = kids.slice(i + 3);
      while (after.length && after[0].type === 'text' && !after[0].content.trim()) after.shift();
      if (after.length && after[0].type === 'text') after[0] = { ...after[0], content: after[0].content.replace(/^\s+/, '') };
      return { children: after };
    }
  }
  return null;
}

function inlinePlainText(inlineToken) {
  return (inlineToken?.children || []).map(t => (t.type === 'softbreak' || t.type === 'hardbreak' ? '\n' : t.content || '')).join('');
}

function parseListItems(tokens, openIdx, closeIdx) {
  const items = [];
  let i = openIdx + 1;
  while (i < closeIdx) {
    if (tokens[i].type === 'list_item_open') {
      const end = findMatchingClose(tokens, i, 'list_item_open', 'list_item_close');
      items.push(tokens.slice(i + 1, end));
      i = end + 1;
    } else i++;
  }
  return items;
}

// A $$...$$ line that sits inside a list item stays part of that item.
function listEquation(inline, { equations = [] }) {
  const m = /^SBNSEQUAL(\d+)END$/.exec(inlinePlainText(inline).trim());
  const expression = m && equations[Number(m[1])];
  if (!expression) return null;
  return expression.length <= MAX_EQUATION_LEN
    ? { type: 'equation', equation: { expression } }
    : { type: 'text', text: { content: expression.slice(0, MAX_RICH_TEXT_LEN) } };
}

// Render a quiz ordered list (questions with [ ]/[x] choice sublists and optional *Why:* line).
function renderQuizList(tokens, openIdx, closeIdx, opts) {
  const out = [];
  const items = parseListItems(tokens, openIdx, closeIdx);
  let num = 1;
  for (const itemTokens of items) {
    const qRich = [];
    const choices = [];
    let whyRich = [];
    let i = 0;
    while (i < itemTokens.length) {
      const t = itemTokens[i];
      if (t.type === 'paragraph_open') {
        const pEnd = findMatchingClose(itemTokens, i, 'paragraph_open', 'paragraph_close');
        const inline = itemTokens[i + 1];
        if (inline?.type === 'inline') {
          const equation = listEquation(inline, opts);
          const why = splitWhyInline(inline);
          if (equation) qRich.push(equation);
          else if (why) whyRich = inlineTokensToRichText(why, opts);
          else qRich.push(...inlineTokensToRichText(inline, opts));
        }
        i = pEnd + 1;
      } else if (t.type === 'bullet_list_open') {
        const ulEnd = findMatchingClose(itemTokens, i, 'bullet_list_open', 'bullet_list_close');
        for (const cTokens of parseListItems(itemTokens, i, ulEnd)) {
          const cInline = cTokens.find(x => x.type === 'inline');
          const parsed = cInline ? parseChoice(inlinePlainText(cInline)) : null;
          if (parsed) choices.push(parsed);
        }
        i = ulEnd + 1;
      } else i++;
    }
    if (choices.length >= 2 && choices.filter(c => c.right).length === 1) {
      const qHeader = [...richTextFromPlain(`${num}. `, { bold: true }), ...qRich];
      out.push(...paragraphBlocks(qHeader));
      let rightLabel = '', rightText = '';
      choices.forEach((c, idx) => {
        const letter = String.fromCharCode(65 + idx);
        if (c.right) { rightLabel = letter; rightText = c.text; }
        const choiceRich = [];
        pushRichWithMath(choiceRich, `${letter}. ${c.text}`);
        out.push(blockOf('bulleted_list_item', { rich_text: choiceRich.slice(0, MAX_RICH_TEXT_ITEMS) }));
      });
      const ansChildren = [];
      const ansRich = [...richTextFromPlain('Answer: ', { bold: true })];
      pushRichWithMath(ansRich, `${rightLabel}. ${rightText}`);
      ansChildren.push(...paragraphBlocks(ansRich));
      if (whyRich.length) ansChildren.push(...paragraphBlocks([...richTextFromPlain('Why: ', { bold: true }), ...whyRich]));
      out.push(toggleBlock(richTextFromPlain('Show answer'), ansChildren));
      num++;
    } else if (qRich.length) {
      out.push(blockOf('numbered_list_item', { rich_text: qRich.slice(0, MAX_RICH_TEXT_ITEMS) }));
      num++;
    }
  }
  return out;
}

// Convert a single table token slice into one or more Notion table blocks.
function renderTable(tokens, openIdx, closeIdx, opts) {
  const rows = [];
  let i = openIdx + 1;
  while (i < closeIdx) {
    if (tokens[i].type === 'tr_open') {
      const trEnd = findMatchingClose(tokens, i, 'tr_open', 'tr_close');
      const cells = [];
      for (let j = i + 1; j < trEnd; j++) {
        if (tokens[j].type === 'th_open' || tokens[j].type === 'td_open') {
          const inline = tokens[j + 1]?.type === 'inline' ? tokens[j + 1] : null;
          cells.push(inline ? inlineTokensToRichText(inline, opts).slice(0, MAX_RICH_TEXT_ITEMS) : []);
        }
      }
      if (cells.length) rows.push(cells);
      i = trEnd + 1;
    } else i++;
  }
  if (!rows.length) return [];
  const width = Math.max(...rows.map(r => r.length));
  const rowBlocks = rows.map(cells => {
    const padded = Array.from({ length: width }, (_, k) => cells[k] || []);
    return blockOf('table_row', { cells: padded });
  });
  const header = rowBlocks[0];
  const body = rowBlocks.slice(1);
  if (!body.length) return [blockOf('table', { table_width: width, has_column_header: true, children: [header] })];
  const tables = [];
  for (let start = 0; start < body.length; start += 99) {
    tables.push(blockOf('table', {
      table_width: width,
      has_column_header: true,
      children: [header, ...body.slice(start, start + 99)],
    }));
  }
  return tables;
}

function renderList(tokens, openIdx, closeIdx, ordered, opts, depth = 0) {
  const listType = ordered ? 'numbered_list_item' : 'bulleted_list_item';
  const out = [];
  for (const itemTokens of parseListItems(tokens, openIdx, closeIdx)) {
    let primaryRich = [];
    const extraChildren = [];
    let qaAnswer = null;
    let firstParagraph = true;
    let i = 0;
    while (i < itemTokens.length) {
      const t = itemTokens[i];
      if (t.type === 'paragraph_open') {
        const pEnd = findMatchingClose(itemTokens, i, 'paragraph_open', 'paragraph_close');
        const inline = itemTokens[i + 1];
        if (inline?.type === 'inline') {
          const equation = listEquation(inline, opts);
          const split = splitAnswerInline(inline);
          if (equation && !qaAnswer) {
            primaryRich.push(equation);
          } else if (firstParagraph && split) {
            primaryRich = inlineTokensToRichText(split.question, opts);
            qaAnswer = split.answer;
          } else if (!firstParagraph && split) {
            qaAnswer = split.answer;
          } else if (firstParagraph) {
            primaryRich = inlineTokensToRichText(inline, opts);
          } else {
            extraChildren.push(...paragraphBlocks(inlineTokensToRichText(inline, opts)));
          }
          firstParagraph = false;
        }
        i = pEnd + 1;
      } else if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') {
        const isOrd = t.type === 'ordered_list_open';
        const lEnd = findMatchingClose(itemTokens, i, t.type, isOrd ? 'ordered_list_close' : 'bullet_list_close');
        const nested = renderList(itemTokens, i, lEnd, isOrd, opts, depth + 1);
        extraChildren.push(...nested);
        i = lEnd + 1;
      } else i++;
    }

    if (qaAnswer) {
      const ansRich = [...richTextFromPlain('Answer: ', { bold: true }), ...inlineTokensToRichText(qaAnswer, opts)];
      const ansKids = [...paragraphBlocks(ansRich), ...extraChildren];
      out.push(toggleBlock(primaryRich.length ? primaryRich : richTextFromPlain('Question'), ansKids));
      continue;
    }

    // Notion allows nesting up to 2 levels in a single append request; flatten deeper items as siblings.
    const richChunks = splitRichTextChunks(primaryRich);
    const data = { rich_text: richChunks[0] || [] };
    if (depth < 2) {
      const kids = [...richChunks.slice(1).map(c => blockOf('paragraph', { rich_text: c })), ...extraChildren];
      if (kids.length) data.children = kids.slice(0, MAX_BLOCKS_PER_REQ);
      out.push(blockOf(listType, data));
    } else {
      out.push(blockOf(listType, data));
      for (const c of richChunks.slice(1)) out.push(blockOf('paragraph', { rich_text: c }));
      out.push(...extraChildren);
    }
  }
  return out;
}

export function markdownToNotionBlocks(markdown, { studySiteUrl = '' } = {}) {
  const { text, equations } = extractDisplayMath(markdown);
  const opts = { studySiteUrl, equations };
  const tokens = md.parse(text, {});
  const blocks = [];

  let section = ''; // 'overview' | 'flashcards' | 'quiz' | ''
  let skipUntilLevel = 0;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    if (t.type === 'heading_open') {
      const level = Number(t.tag.slice(1));
      const inline = tokens[i + 1];
      const headingText = inline?.type === 'inline' ? cleanWikiLinks(inlinePlainText(inline)).replace(/\s+/g, ' ').trim() : '';
      i = findMatchingClose(tokens, i, 'heading_open', 'heading_close');

      if (skipUntilLevel && (level <= skipUntilLevel || /^(?:check yourself|quiz yourself|practice questions|flashcards|key terms|made from)\b/i.test(headingText))) skipUntilLevel = 0;
      if (skipUntilLevel) continue;

      const notionType = level === 1 ? 'heading_1' : level === 2 ? 'heading_2' : 'heading_3';
      const rich = inline?.type === 'inline' ? inlineTokensToRichText(inline, opts) : richTextFromPlain(headingText);
      blocks.push(blockOf(notionType, { rich_text: rich.slice(0, MAX_RICH_TEXT_ITEMS) }));

      // "Step through" sections stay whole: their steps are a numbered list, readable without the study site.
      if (/^explore:/i.test(headingText)) {
        blocks.push(...paragraphBlocks(richTextFromPlain(defaultStudySiteLine(`Interactive formula explorer "${headingText.replace(/^explore:\s*/i, '')}"`, studySiteUrl), { italic: true })));
        skipUntilLevel = level;
        section = '';
      } else if (/^big picture\b/i.test(headingText)) {
        section = 'overview';
      } else if (/^flashcards\b/i.test(headingText)) {
        section = 'flashcards';
      } else if (/^(?:quiz yourself|check yourself)\b/i.test(headingText)) {
        section = 'quiz';
      } else if (level <= 2) {
        section = '';
      } else {
        section = '';
      }
      continue;
    }

    if (skipUntilLevel) continue;

    if (t.type === 'hr') {
      blocks.push(blockOf('divider', {}));
      continue;
    }

    if (t.type === 'fence' || t.type === 'code_block') {
      if (/^svg\b/i.test(t.info.trim()) && /^\s*<svg\b[\s\S]*<\/svg>\s*$/.test(t.content)) blocks.push(drawingBlock(t.content));
      else blocks.push(...codeBlocks(t.content, t.info));
      continue;
    }

    if (t.type === 'blockquote_open') {
      const end = findMatchingClose(tokens, i, 'blockquote_open', 'blockquote_close');
      const innerParas = [];
      for (let j = i + 1; j < end; j++) {
        if (tokens[j].type === 'inline') innerParas.push(inlineTokensToRichText(tokens[j], opts));
      }
      const firstPlain = richTextPlain(innerParas[0] || []);
      const extraKids = innerParas.slice(1).flatMap(r => paragraphBlocks(r));
      if (/^worked example:/i.test(firstPlain)) {
        blocks.push(calloutBlock(innerParas[0] || [], '✏️', 'gray_background', extraKids));
      } else if (/^watch out:/i.test(firstPlain)) {
        blocks.push(calloutBlock(innerParas[0] || [], '⚠️', 'yellow_background', extraKids));
      } else {
        const chunks = splitRichTextChunks(innerParas[0] || []);
        const data = { rich_text: chunks[0] || [] };
        const kids = [...chunks.slice(1).map(c => blockOf('paragraph', { rich_text: c })), ...extraKids];
        if (kids.length) data.children = kids.slice(0, MAX_BLOCKS_PER_REQ);
        blocks.push(blockOf('quote', data));
      }
      i = end;
      continue;
    }

    if (t.type === 'table_open') {
      const end = findMatchingClose(tokens, i, 'table_open', 'table_close');
      blocks.push(...renderTable(tokens, i, end, opts));
      i = end;
      continue;
    }

    if (t.type === 'ordered_list_open' || t.type === 'bullet_list_open') {
      const isOrd = t.type === 'ordered_list_open';
      const end = findMatchingClose(tokens, i, t.type, isOrd ? 'ordered_list_close' : 'bullet_list_close');
      if (section === 'quiz' && isOrd) {
        blocks.push(...renderQuizList(tokens, i, end, opts));
      } else {
        blocks.push(...renderList(tokens, i, end, isOrd, opts, 0));
      }
      i = end;
      continue;
    }

    if (t.type === 'paragraph_open') {
      const end = findMatchingClose(tokens, i, 'paragraph_open', 'paragraph_close');
      const inline = tokens[i + 1];
      i = end;
      if (!inline || inline.type !== 'inline') continue;

      const rawPlain = inlinePlainText(inline).trim();
      const eqMatch = /^SBNSEQUAL(\d+)END$/.exec(rawPlain);
      if (eqMatch) {
        blocks.push(...equationBlock(equations[Number(eqMatch[1])]));
        continue;
      }

      // Single standalone local image paragraph -> short study site line.
      if (inline.children?.length === 1 && inline.children[0].type === 'image') {
        const img = inline.children[0];
        const src = img.attrGet?.('src') || '';
        const alt = img.content || basename(src) || 'diagram';
        const ext = safeUrl(src);
        if (ext) {
          blocks.push(blockOf('image', { type: 'external', external: { url: ext }, caption: richTextFromPlain(alt) }));
        } else {
          blocks.push(...paragraphBlocks(richTextFromPlain(defaultStudySiteLine(`Picture "${alt}"`, studySiteUrl), { italic: true })));
        }
        continue;
      }

      if (section === 'flashcards') {
        const cards = parseFlashcards(rawPlain);
        if (cards.length) {
          for (const card of cards) {
            const front = []; pushRichWithMath(front, card.front);
            const back = []; pushRichWithMath(back, card.back);
            blocks.push(toggleBlock(front, paragraphBlocks(back)));
          }
          continue;
        }
      }

      if (section === 'quiz' && /^click an answer:/i.test(rawPlain)) {
        blocks.push(...paragraphBlocks(richTextFromPlain(defaultStudySiteLine('Scored quiz', studySiteUrl), { italic: true })));
        continue;
      }

      const rich = inlineTokensToRichText(inline, opts);
      if (section === 'overview' && rich.length) {
        blocks.push(calloutBlock(rich, '💡', 'blue_background'));
        continue;
      }

      blocks.push(...paragraphBlocks(rich));
    }
  }

  return blocks;
}

// Convert Notion rich_text back into Markdown for saving "My notes" to the vault.
function richTextToMarkdown(richText = []) {
  return (Array.isArray(richText) ? richText : []).map(item => {
    if (!item) return '';
    if (item.type === 'equation') return `$${item.equation?.expression || ''}$`;
    let s = item.text?.content ?? item.plain_text ?? '';
    if (!s) return '';
    const a = item.annotations || {};
    if (a.code) s = `\`${s}\``;
    if (a.bold) s = `**${s}**`;
    if (a.italic) s = `*${s}*`;
    if (a.strikethrough) s = `~~${s}~~`;
    const url = item.text?.link?.url || item.href;
    if (url && safeUrl(url)) s = `[${s}](${url})`;
    return s;
  }).join('');
}

export function notionBlocksToMarkdown(blocks, depth = 0) {
  const indent = '  '.repeat(depth);
  const lines = [];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || !b.type) continue;
    const data = b[b.type] || {};
    const kids = Array.isArray(b.children) && b.children.length ? notionBlocksToMarkdown(b.children, depth + 1) : '';
    const insideHeading = kids ? ['', notionBlocksToMarkdown(b.children, depth), ''] : [''];   // a toggle heading
    switch (b.type) {
      case 'paragraph': {
        const t = richTextToMarkdown(data.rich_text).trimEnd();
        lines.push(t ? `${indent}${t}` : '');
        if (kids) lines.push(kids);
        lines.push('');
        break;
      }
      case 'heading_1': lines.push(`${indent}# ${richTextToMarkdown(data.rich_text).trim()}`, ...insideHeading); break;
      case 'heading_2': lines.push(`${indent}## ${richTextToMarkdown(data.rich_text).trim()}`, ...insideHeading); break;
      case 'heading_3': lines.push(`${indent}### ${richTextToMarkdown(data.rich_text).trim()}`, ...insideHeading); break;
      case 'bulleted_list_item':
        lines.push(`${indent}- ${richTextToMarkdown(data.rich_text).trimEnd()}`);
        if (kids) lines.push(kids);
        break;
      case 'numbered_list_item':
        lines.push(`${indent}1. ${richTextToMarkdown(data.rich_text).trimEnd()}`);
        if (kids) lines.push(kids);
        break;
      case 'to_do':
        lines.push(`${indent}- [${data.checked ? 'x' : ' '}] ${richTextToMarkdown(data.rich_text).trimEnd()}`);
        if (kids) lines.push(kids);
        break;
      case 'toggle':
        lines.push(`${indent}- ${richTextToMarkdown(data.rich_text).trimEnd()}`);
        if (kids) lines.push(kids);
        lines.push('');
        break;
      case 'quote':
        lines.push(`${indent}> ${richTextToMarkdown(data.rich_text).trimEnd()}`, '');
        if (kids) lines.push(kids, '');
        break;
      case 'callout':
        lines.push(`${indent}> ${data.icon?.emoji ? `${data.icon.emoji} ` : ''}${richTextToMarkdown(data.rich_text).trimEnd()}`, '');
        if (kids) lines.push(kids, '');
        break;
      case 'code': {
        const lang = data.language && data.language !== 'plain text' ? data.language : '';
        lines.push(`${indent}\`\`\`${lang}`, richTextToMarkdown(data.rich_text), `${indent}\`\`\``, '');
        break;
      }
      case 'equation':
        lines.push(`${indent}$$`, `${indent}${data.expression || ''}`, `${indent}$$`, '');
        break;
      case 'divider':
        lines.push(`${indent}---`, '');
        break;
      case 'table': {
        const rows = (b.children || []).filter(r => r.type === 'table_row');
        if (rows.length) {
          const fmt = r => `| ${(r.table_row?.cells || []).map(c => richTextToMarkdown(c).replace(/\|/g, '/').trim()).join(' | ')} |`;
          lines.push(fmt(rows[0]), `|${' --- |'.repeat((rows[0].table_row?.cells || []).length || 1)}`, ...rows.slice(1).map(fmt), '');
        }
        break;
      }
      default: {
        const fallback = richTextToMarkdown(data.rich_text).trimEnd();
        if (fallback) lines.push(`${indent}${fallback}`, '');
        if (kids) lines.push(kids, '');
        break;
      }
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

function parseRetryAfterMs(headerVal, nowMs) {
  if (headerVal === null || headerVal === undefined || headerVal === '') return 1000;
  const s = String(headerVal).trim();
  const secs = Number(s);
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
  const when = Date.parse(s);
  if (Number.isFinite(when)) return Math.max(0, when - nowMs);
  return 1000;
}

class NotionSyncError extends Error {
  constructor(message, { code = '', status = 0 } = {}) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function createNotionClient({
  token,
  fetchImpl = fetch,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  sleepFn = ms => new Promise(r => setTimeout(r, ms)),
  nowFn = () => Date.now(),
} = {}) {
  let lastRequestAt = -Infinity;

  async function pace() {
    if (minIntervalMs <= 0) return;
    const wait = minIntervalMs - (nowFn() - lastRequestAt);
    if (wait > 0) await sleepFn(wait);
  }

  async function readBodySilentlyForLimitCheck(response) {
    try {
      if (typeof response.text === 'function') {
        const txt = await response.text();
        return FREE_BLOCK_LIMIT_RE.test(txt);
      }
      if (typeof response.json === 'function') {
        const data = await response.json();
        return FREE_BLOCK_LIMIT_RE.test(String(data?.message || ''));
      }
    } catch { /* ignore body read error; never leak body */ }
    return false;
  }

  async function request(path, method = 'GET', body = undefined, version = NOTION_VERSION) {
    const form = body instanceof FormData;
    if (Array.isArray(body?.children) && body.children.some(b => b?.type === 'drawing')) body = { ...body, children: await sendDrawings(body.children) };
    const init = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': version,
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    };

    for (let attempt = 0; ; attempt++) {
      await pace();
      lastRequestAt = nowFn();
      let response;
      try {
        response = await fetchImpl(`${API}${path}`, init);
      } catch {
        // Never surface transport errors: they may contain URLs or tokens.
        throw new NotionSyncError('Notion request failed; check connectivity and retry.');
      }

      if ((response.status === 429 || response.status === 529) && attempt < maxRetries) {
        const retryAfter = response.headers?.get?.('retry-after') ?? response.headers?.get?.('Retry-After') ?? null;
        await sleepFn(parseRetryAfterMs(retryAfter, nowFn()));
        continue;
      }

      if (!response.ok) {
        // Inspect body strictly in memory for the Free-plan block limit phrase; never surface it.
        const isFreeLimit = await readBodySilentlyForLimitCheck(response);
        if (isFreeLimit) {
          throw new NotionSyncError(FREE_BLOCK_LIMIT_MSG, { code: 'FREE_BLOCK_LIMIT', status: Number(response.status) || 0 });
        }
        throw new NotionSyncError(`Notion request failed (HTTP ${Number(response.status) || 'unknown'}); check integration access, database schema or retry later.`, { status: Number(response.status) || 0 });
      }

      try { return await response.json(); }
      catch { throw new NotionSyncError('Notion returned an invalid response.'); }
    }
  }

  // Upload each drawing and put a picture in its place. If Notion refuses one, a line of text says so instead of raw code;
  // when Notion is only busy or away the error goes up, and the next run goes on from here.
  async function sendDrawings(blocks) {
    const out = [];
    for (const b of blocks) {
      if (b?.type !== 'drawing') { out.push(b); continue; }
      try {
        const up = await request('/file_uploads', 'POST', { mode: 'single_part', filename: 'drawing.svg', content_type: 'image/svg+xml' });
        if (!uuid(up?.id)) throw new NotionSyncError('Notion returned no valid upload ID.');
        const form = new FormData();
        form.append('file', new Blob([drawingFile(b.drawing.svg)], { type: 'image/svg+xml' }), 'drawing.svg');
        await request(`/file_uploads/${up.id}/send`, 'POST', form);
        out.push(blockOf('image', { type: 'file_upload', file_upload: { id: up.id } }));
      } catch (e) {
        if (e.code === 'FREE_BLOCK_LIMIT' || ![400, 403, 404, 413, 415].includes(e.status)) throw e;
        out.push(...paragraphBlocks(richTextFromPlain('Drawing: open this guide on the Second Brain study site to see it.', { italic: true })));
      }
    }
    return out;
  }

  async function listChildren(blockId, { recursive = false, depth = 0 } = {}) {
    const out = [];
    let cursor = '';
    do {
      const q = cursor ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}` : '?page_size=100';
      const res = await request(`/blocks/${blockId}/children${q}`, 'GET');
      const items = Array.isArray(res?.results) ? res.results : [];
      for (const b of items) {
        if (recursive && b?.has_children && depth < MAX_CHILDREN_DEPTH) {
          const kids = await listChildren(b.id, { recursive: true, depth: depth + 1 });
          out.push({ ...b, children: kids });
        } else {
          out.push(b);
        }
      }
      cursor = res?.has_more && res?.next_cursor ? res.next_cursor : '';
    } while (cursor);
    return out;
  }

  async function queryDatabase(dbId, filter) {
    const out = [];
    let cursor = '';
    do {
      const body = { page_size: 100, ...(filter ? { filter } : {}), ...(cursor ? { start_cursor: cursor } : {}) };
      const res = await request(`/databases/${dbId}/query`, 'POST', body);
      out.push(...(Array.isArray(res?.results) ? res.results : []));
      cursor = res?.has_more && res?.next_cursor ? res.next_cursor : '';
    } while (cursor);
    return out;
  }

  return { request, listChildren, queryDatabase };
}

function takeBlockBatch(blocks, start) {
  const batch = blocks.slice(start, start + MAX_BLOCKS_PER_REQ);
  const elements = list => list.reduce((n, b) => n + 1 + elements(b[b.type]?.children || []), 0);
  while (batch.length > 1 && (Buffer.byteLength(JSON.stringify({ children: batch }), 'utf8') > MAX_PAYLOAD_BYTES || elements(batch) > MAX_BLOCK_ELEMENTS)) {
    batch.pop();
  }
  return batch;
}

function headingPlainText(block) {
  if (!block || !/^heading_[123]$/.test(block.type || '')) return '';
  return richTextPlain(block[block.type]?.rich_text || []).trim();
}

function findMyNotesIndex(blocks, knownId = null) {
  if (knownId) {
    const byId = blocks.findIndex(b => b?.id === knownId);
    if (byId >= 0) return byId;
  }
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (/^my notes$/i.test(headingPlainText(blocks[i]))) return i;
  }
  return -1;
}

function myNotesHeadingBlock() {
  return blockOf('heading_2', { rich_text: [{ type: 'text', text: { content: MY_NOTES_TITLE } }] });
}

function courseFolderOf(guidePath) {
  const norm = String(guidePath || '').replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/Study guides/');
  if (idx >= 0) return norm.slice(0, idx);
  const dir = posix.dirname(norm);
  return dir === '.' ? '' : dir;
}

export function myNotesVaultPath(vault, guidePath) {
  const norm = String(guidePath || '').replace(/\\/g, '/');
  const folder = courseFolderOf(norm);
  const stem = posix.basename(norm, '.md').replace(/\.md$/i, '');
  const rel = folder ? `${folder}/Notion notes/${stem} - My notes.md` : `Notion notes/${stem} - My notes.md`;
  const full = resolve(vault, rel);
  const check = relative(resolve(vault), full);
  if (check.startsWith('..') || isAbsolute(check)) throw new Error('Invalid guide path for Notion notes.');
  return { rel, full };
}

function yamlStr(s) {
  return JSON.stringify(String(s ?? ''));
}

function parseFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fm = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const k = /^(\w+):\s*(.*)$/.exec(line);
      if (!k) continue;
      const raw = k[2].trim();
      if (raw.startsWith('"')) { try { fm[k[1]] = JSON.parse(raw); continue; } catch { /* keep literal */ } }
      fm[k[1]] = raw.replace(/^'(.*)'$/, '$1');
    }
  }
  return fm;
}

function saveMyNotesToVault({ vault, guide, pageUrl, pageId, markdown, now }) {
  const body = String(markdown ?? '').trim();
  if (!body) return 'empty';
  const { full } = myNotesVaultPath(vault, guide.path);
  const render = updated => withImportHash(`${[
    '---',
    `title: ${yamlStr(`${guide.title} — My notes`)}`,
    'source: notion',
    'type: notion-notes',
    ...(guide.course ? [`course: ${yamlStr(guide.course)}`] : []),
    ...(guide.unit ? [`unit: ${yamlStr(guide.unit)}`] : []),
    ...(pageUrl ? [`notion_url: ${yamlStr(pageUrl)}`] : []),
    ...(pageId ? [`notion_page_id: ${yamlStr(pageId)}`] : []),
    `guide: ${yamlStr(guide.path)}`,
    `updated: ${updated}`,
    '---',
  ].join('\n')}\n\n${body}\n`);

  if (existsSync(full)) {
    const current = readFileSync(full, 'utf8');
    const fm = parseFrontMatter(current);
    if (fm.source !== 'notion') return 'kept';
    if (!fm.import_hash || fm.import_hash !== noteHashOf(current)) return 'kept';
    // the day stays the one it last changed on: a new one every day would make "quiz Friday" a new Friday each week
    if (noteHashOf(render(fm.updated)) === fm.import_hash) return 'unchanged';
  }

  mkdirSync(dirname(full), { recursive: true });
  const tmp = `${full}.${process.pid}.tmp`;
  writeFileSync(tmp, render(ymd(now)), 'utf8');
  renameSync(tmp, full);
  return 'written';
}

function richTextProp(text) {
  return { rich_text: splitChunks(String(text ?? ''), MAX_RICH_TEXT_LEN).slice(0, MAX_RICH_TEXT_ITEMS).map(content => ({ type: 'text', text: { content } })) };
}

function titleProp(text) {
  return { title: splitChunks(String(text ?? ''), MAX_RICH_TEXT_LEN).slice(0, 1).map(content => ({ type: 'text', text: { content } })) };
}

function guideProperties(guide, now) {
  const props = {
    Name: titleProp(guide.title),
    Unit: richTextProp(guide.unit || ''),
    Updated: { date: { start: /^\d{4}-\d{2}-\d{2}/.test(guide.updated || '') ? guide.updated.slice(0, 10) : ymd(now) } },
    'Sync key': richTextProp(guide.path),
  };
  const course = cleanSelectName(guide.course);
  if (course) props.Course = { select: { name: course } };
  return props;
}

function dueProperties(item) {
  const props = {
    Name: titleProp(item.title),
    'Due date': { date: { start: item.date } },
    Done: { checkbox: Boolean(item.done) },
    'Sync key': richTextProp(item.id),
  };
  const course = cleanSelectName(item.course);
  if (course) props.Course = { select: { name: course } };
  return props;
}

function dueSyncKeyOfPage(page) {
  return richTextPlain(page?.properties?.['Sync key']?.rich_text || []).trim();
}

// Due rows the user types into Notion are kept in the list too, so they reach the calendar feed. Notion is their home:
// name, date and Done follow the row, and a deleted row leaves the list. Rows made before this existed stay as they are
// (some were copied from his calendar and would show twice).
export const TYPED_DUE_SINCE = '2026-12-30T04:00:00Z';

function typedDue(page) {
  const p = page?.properties || {}, start = String(p['Due date']?.date?.start || '');
  const title = richTextPlain(p.Name?.title || []).trim();
  if (!title || !start) return null;
  let date = start.slice(0, 10), time = '';
  if (start.length > 10) {
    const at = new Date(start);
    const wall = Object.fromEntries(new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map(x => [x.type, x.value]));
    date = `${wall.year}-${wall.month}-${wall.day}`; time = `${wall.hour}:${wall.minute}`;
  }
  return { title, date, time, course: p.Course?.select?.name || '', done: Boolean(p.Done?.checkbox),
    kind: /\b(test|quiz|exam|midterm)\b/i.test(title) ? 'test' : 'due' };
}

async function syncTypedDue(client, state, upcomingPath, now, save, summary) {
  const rows = await client.queryDatabase(state.dueDbId);
  const toTick = [], toKey = [];
  changing(upcomingPath, () => {
    const store = loadStore(upcomingPath);
    const before = JSON.stringify(store.items);
    const seen = new Set();
    for (const page of rows) {
      let id = dueSyncKeyOfPage(page);
      const fresh = !id && String(page.created_time || '') >= TYPED_DUE_SINCE;
      if (fresh) id = `notion-${String(page.id).replaceAll('-', '')}`;
      if (!id.startsWith('notion-')) continue;
      seen.add(id);
      const row = typedDue(page);
      const at = store.items.findIndex(i => i.id === id);
      const old = store.items[at];
      if (!row) { if (old) store.items.splice(at, 1); continue; }   // the date or name was cleared
      const item = cleanItem({ ...row, id, via: 'notion', source: 'notion', added: old?.added }, now);
      if (!item) continue;
      // already in the list from somewhere else: the calendar has it once, so the row is left alone
      if (!old && (store.items.some(i => sameThing(i, item)) || (item.done && daysUntil(item.date, now) < -7))) continue;
      const rec = state.due[id];
      if (old?.done && !rec?.done && !row.done) { item.done = true; toTick.push(page.id); }   // ticked in Second Brain
      if (item.done) item.done_at = old?.done_at || now.toISOString();
      if (old) store.items[at] = { ...item }; else { store.items.push(item); summary.dueFromNotion++; }
      state.due[id] = { pageId: page.id, done: item.done };
      if (fresh) toKey.push([page.id, id]);
    }
    store.items = store.items.filter(i => i.via !== 'notion' || seen.has(i.id));
    if (JSON.stringify(store.items) !== before) saveStore(upcomingPath, store);
  });
  for (const [pageId, id] of toKey) await client.request(`/pages/${pageId}`, 'PATCH', { properties: { 'Sync key': richTextProp(id) } });
  for (const pageId of toTick) await client.request(`/pages/${pageId}`, 'PATCH', { properties: { Done: { checkbox: true } } });
  save();
}

function classNoteProperties(note, now) {
  const props = {
    Name: titleProp(note.title),
    Unit: richTextProp(note.unit || ''),
    Updated: { date: { start: /^\d{4}-\d{2}-\d{2}/.test(note.updated || '') ? note.updated.slice(0, 10) : ymd(now) } },
    Kind: { select: { name: note.kind === 'Lecture' ? 'Lecture' : 'Notes' } },
    'Sync key': richTextProp(note.appleId),
  };
  const course = cleanSelectName(note.course);
  if (course) props.Course = { select: { name: course } };
  return props;
}

export function schoolYearOf(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const start = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function isClassNotePath(relPath, now = new Date()) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
  const parts = norm.split('/').filter(Boolean);
  if (parts.length < 5) return false;
  if (parts[0] !== 'School') return false;
  if (!parts[1] || !parts[3]) return false;
  if (parts[2] !== schoolYearOf(now)) return false;
  if (!/\.md$/i.test(parts[parts.length - 1])) return false;
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i].startsWith('.') || parts[i] === 'Notion notes') return false;
  }
  return !parts[parts.length - 1].startsWith('.');
}

// A class folder is often named shorter than the class ("Calc bc"): use the guide course name when exactly one holds
// all its words, so class notes land under the same class in Notion.
export function canonicalCourse(name, known) {
  const words = s => String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const mine = words(name);
  if (!mine.length || known.includes(name)) return name;
  const hits = [...new Set(known)].filter(k => { const theirs = words(k); return mine.every(w => theirs.includes(w)); });
  return hits.length === 1 ? hits[0] : name;
}

export function schoolClassNotes(vault, now = new Date()) {
  const year = schoolYearOf(now);
  const schoolDir = join(vault, 'School');
  if (!existsSync(schoolDir)) return [];
  const out = [];
  let subjects;
  try { subjects = readdirSync(schoolDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
  catch { return []; }

  const walkCourse = (relDir, courseName) => {
    let entries;
    try { entries = readdirSync(join(vault, relDir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
    catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '_to_delete') continue;
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === 'Notion notes') continue;
        walkCourse(rel, courseName);
        continue;
      }
      if (!entry.isFile() || !/\.md$/i.test(entry.name) || !isClassNotePath(rel, now)) continue;
      const full = join(vault, rel);
      const text = readFileSync(full, 'utf8');
      const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
      if (!fmMatch) continue;
      const fm = parseFrontMatter(text);
      if (String(fm.source || '').trim() !== 'apple-notes') continue;
      if (/\bhub\b/i.test(String(fm.tags || ''))) continue;
      const appleId = String(fm.apple_id || '').trim();
      if (!appleId) continue;

      const body = text.slice(fmMatch[0].length);
      const h1 = /^#\s+(.+)$/m.exec(body);
      const title = String(fm.title || (h1 ? h1[1].trim() : '') || basename(rel, '.md')).trim();
      const course = String(fm.course || courseName).trim();
      const unit = String(fm.unit || '').trim();
      const updated = String(fm.updated || '').trim();
      const recs = recordings(text);
      const kind = recs.length > 0 ? 'Lecture' : 'Notes';
      const packs = [];
      if (kind === 'Lecture') {
        const count = {};
        for (const rec of recs) {
          const nth = count[rec.name] = (count[rec.name] || 0) + 1;
          const pTitle = nth > 1 ? `${packTitle(rec.name)} (${nth})` : packTitle(rec.name);
          const packPath = findPack(full, rel, rec, nth);
          if (!packPath) continue;
          const packRaw = readFileSync(packPath, 'utf8');
          const packFm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(packRaw);
          packs.push({ name: rec.name, title: pTitle, body: packFm ? packRaw.slice(packFm[0].length) : packRaw });
        }
      }
      const hash = digest(JSON.stringify({ title, course, unit, updated, kind, body, packs }));
      out.push({ path: rel, appleId, title, course, unit, updated, kind, body, recordings: recs, packs, hash });
    }
  };

  for (const subj of subjects) {
    if (!subj.isDirectory() || subj.name.startsWith('.')) continue;
    const yearDir = join(schoolDir, subj.name, year);
    if (!existsSync(yearDir)) continue;
    let courses;
    try { courses = readdirSync(yearDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
    catch { continue; }
    for (const c of courses) {
      if (!c.isDirectory() || c.name.startsWith('.') || c.name === 'Notion notes') continue;
      walkCourse(`School/${subj.name}/${year}/${c.name}`, c.name);
    }
  }
  return out;
}

function transcriptToggleBlocks(rec) {
  const raw = String(rec?.transcript || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return [];
  const paraBlocks = [];
  for (const para of raw.split(/\n{2,}/)) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    for (const chunk of splitChunks(trimmed, MAX_RICH_TEXT_LEN)) {
      paraBlocks.push(blockOf('paragraph', { rich_text: [{ type: 'text', text: { content: chunk } }] }));
    }
  }
  if (!paraBlocks.length) return [];

  const groups = [];
  let cur = [];
  let curBytes = 0;
  for (const blk of paraBlocks) {
    const bytes = Buffer.byteLength(JSON.stringify(blk), 'utf8');
    if (cur.length && (cur.length >= MAX_BLOCKS_PER_REQ || curBytes + bytes > MAX_TOGGLE_PAYLOAD_BYTES)) {
      groups.push(cur);
      cur = [];
      curBytes = 0;
    }
    cur.push(blk);
    curBytes += bytes;
  }
  if (cur.length) groups.push(cur);

  const label = String(rec.name || 'Recording').trim();
  return groups.map((children, idx) => {
    const summary = groups.length === 1
      ? `Transcript: ${label}`
      : `Transcript: ${label} (part ${idx + 1} of ${groups.length})`;
    return toggleBlock(richTextFromPlain(summary), children);
  });
}

export function classNoteBlocks(note, { studySiteUrl = '' } = {}) {
  if (note.kind !== 'Lecture') return markdownToNotionBlocks(note.body, { studySiteUrl });
  const blocks = [];
  for (const pack of note.packs || []) {
    blocks.push(...markdownToNotionBlocks(pack.body, { studySiteUrl }));
  }
  const scribbles = handwritingOf(note.body);
  if (scribbles.length) {
    blocks.push(blockOf('heading_2', { rich_text: richTextFromPlain('What I scribbled') }));
    blocks.push(...markdownToNotionBlocks(scribbles.join('\n\n'), { studySiteUrl }));
  }
  for (const rec of note.recordings || []) {
    blocks.push(...transcriptToggleBlocks(rec));
  }
  return blocks;
}

function emptyState() {
  return { version: 2, guidesDbId: null, dueDbId: null, classNotesDbId: null, botUserId: null, guides: {}, due: {}, classNotes: {} };
}

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    version: 2,
    guidesDbId: uuid(s.guidesDbId) ? s.guidesDbId : null,
    dueDbId: uuid(s.dueDbId) ? s.dueDbId : null,
    classNotesDbId: uuid(s.classNotesDbId) ? s.classNotesDbId : null,
    botUserId: typeof s.botUserId === 'string' && s.botUserId.trim() ? s.botUserId.trim() : null,
    guides: s.guides && typeof s.guides === 'object' && !Array.isArray(s.guides) ? s.guides : {},
    due: s.due && typeof s.due === 'object' && !Array.isArray(s.due) ? s.due : {},
    classNotes: s.classNotes && typeof s.classNotes === 'object' && !Array.isArray(s.classNotes) ? s.classNotes : {},
  };
}

async function ensureDatabases(client, state, statePath, parentPageId) {
  if (state.guidesDbId && state.dueDbId && state.classNotesDbId) return;
  const children = await client.listChildren(parentPageId);
  for (const child of children) { // grows as layout blocks are opened, so top-level databases win
    if (child?.has_children && child.type !== 'child_page' && child.type !== 'child_database') {
      children.push(...await client.listChildren(child.id));
    }
    if (child?.type !== 'child_database' || !uuid(child.id)) continue;
    const title = String(child.child_database?.title || '').trim();
    if (!state.guidesDbId && title === GUIDES_DB_TITLE) state.guidesDbId = child.id;
    if (!state.dueDbId && title === DUE_DB_TITLE) state.dueDbId = child.id;
    if (!state.classNotesDbId && title === CLASS_NOTES_DB_TITLE) state.classNotesDbId = child.id;
  }

  if (!state.guidesDbId) {
    const db = await client.request('/databases', 'POST', {
      parent: { type: 'page_id', page_id: parentPageId },
      title: [{ type: 'text', text: { content: GUIDES_DB_TITLE } }],
      properties: {
        Name: { title: {} },
        Course: { select: { options: [] } },
        Unit: { rich_text: {} },
        Updated: { date: {} },
        'Sync key': { rich_text: {} },
      },
    });
    if (!uuid(db?.id)) throw new NotionSyncError('Notion returned no valid Study guides database ID.');
    state.guidesDbId = db.id;
    saveState(statePath, state);
  }

  if (!state.dueDbId) {
    const db = await client.request('/databases', 'POST', {
      parent: { type: 'page_id', page_id: parentPageId },
      title: [{ type: 'text', text: { content: DUE_DB_TITLE } }],
      properties: {
        Name: { title: {} },
        'Due date': { date: {} },
        Course: { select: { options: [] } },
        Done: { checkbox: {} },
        'Sync key': { rich_text: {} },
      },
    });
    if (!uuid(db?.id)) throw new NotionSyncError('Notion returned no valid Due database ID.');
    state.dueDbId = db.id;
    saveState(statePath, state);
  }

  if (!state.classNotesDbId) {
    const db = await client.request('/databases', 'POST', {
      parent: { type: 'page_id', page_id: parentPageId },
      title: [{ type: 'text', text: { content: CLASS_NOTES_DB_TITLE } }],
      properties: {
        Name: { title: {} },
        Course: { select: { options: [] } },
        Unit: { rich_text: {} },
        Updated: { date: {} },
        Kind: { select: { options: [{ name: 'Notes' }, { name: 'Lecture' }] } },
        'Sync key': { rich_text: {} },
      },
    });
    if (!uuid(db?.id)) throw new NotionSyncError('Notion returned no valid Class notes database ID.');
    state.classNotesDbId = db.id;
    saveState(statePath, state);
  }
}

async function resolveBotUserId(client, state, statePath) {
  try {
    const me = await client.request('/users/me', 'GET');
    if (typeof me?.id === 'string' && me.id.trim()) {
      state.botUserId = me.id.trim();
      saveState(statePath, state);
    }
  } catch (e) {
    if (e.code === 'FREE_BLOCK_LIMIT') throw e;
    // Keep cached botUserId if available; if none, sync will never delete any block (fail-safe).
  }
  return state.botUserId;
}

async function findPageBySyncKey(client, dbId, syncKey) {
  const results = await client.queryDatabase(dbId, {
    property: 'Sync key',
    rich_text: { equals: syncKey },
  });
  return results.find(p => uuid(p?.id)) || null;
}

// Anything inside a synced block (say, an answer typed into a toggle) means the whole block stays.
async function holdsOtherWriting(client, blockId, botUserId, depth = 0) {
  for (const kid of await client.listChildren(blockId)) {
    if (kid?.last_edited_by?.id !== botUserId) return true;
    if (kid.has_children && (depth >= MAX_CHILDREN_DEPTH || await holdsOtherWriting(client, kid.id, botUserId, depth + 1))) return true;
  }
  return false;
}

// Append before "My notes". With no block to go after, ask for the top of the page (API 2026-03-11).
function appendAboveMyNotes(client, record, children) {
  const path = `/blocks/${record.pageId}/children`;
  if (record.anchorId) return client.request(path, 'PATCH', { children, after: record.anchorId });
  if (record.needsMyNotesHeading) return client.request(path, 'PATCH', { children });
  return client.request(path, 'PATCH', { children, position: { type: 'start' } }, '2026-03-11');
}

// The list may be from a run that stopped half way, so look again: a block may be gone or edited since.
async function deletePending(client, record, botUserId, save) {
  if (!record.pendingDeleteIds.length) return;
  const live = new Map((await client.listChildren(record.pageId)).map(b => [b.id, b]));
  for (const id of [...record.pendingDeleteIds]) {
    const b = live.get(id);
    if (b && botUserId && b.last_edited_by?.id === botUserId && !(b.has_children && await holdsOtherWriting(client, id, botUserId))) {
      await client.request(`/blocks/${id}`, 'DELETE');
    }
    record.pendingDeleteIds = record.pendingDeleteIds.filter(x => x !== id);
    save();
  }
}

// The user's notes: what follows the My notes heading, and what is inside it if he made it a toggle heading.
async function notesUnder(client, topBlocks, myIdx) {
  const inside = topBlocks[myIdx].has_children ? await client.listChildren(topBlocks[myIdx].id) : [];
  return [...inside, ...topBlocks.slice(myIdx + 1)];
}

async function expandChildren(client, blocks, depth = 0) {
  if (depth >= MAX_CHILDREN_DEPTH) return blocks;
  const out = [];
  for (const b of blocks) {
    if (b?.has_children && !Array.isArray(b.children)) {
      const kids = await client.listChildren(b.id, { recursive: true, depth: depth + 1 });
      out.push({ ...b, children: kids });
    } else {
      out.push(b);
    }
  }
  return out;
}

// Bump LOOK when markdownToNotionBlocks starts to draw something better, and say in outdatedLook which guides show it. Those
// pages are made again, a few per run because each takes minutes at Notion's speed limit.
const LOOK = 2, MAX_RELOOKS = 3;
const outdatedLook = (record, guide) => record.look !== LOOK && /^```svg\b|^#{2,4} Step through\b/im.test(guide.body);

export async function syncNotion({
  vault,
  upcomingPath,
  configPath = DEFAULT_CONFIG,
  statePath,
  fetchImpl = fetch,
  now = new Date(),
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  sleepFn,
  nowFn,
  log = () => {},
} = {}) {
  configPath = resolve(configPath);
  const config = readJson(configPath, {}, 'Notion config');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Notion config must be an object.');
  const token = typeof config.token === 'string' ? config.token.trim() : '';
  if (!token) {
    return {
      disabled: true,
      guidesCreated: 0,
      guidesUpdated: 0,
      guidesSkipped: 0,
      classNotesCreated: 0,
      classNotesUpdated: 0,
      classNotesSkipped: 0,
      dueCreated: 0,
      dueUpdated: 0,
      dueMarkedDone: 0,
      dueFilteredOut: 0,
      dueFromNotion: 0,
      notesSaved: 0,
      notesKept: 0,
    };
  }
  if (!uuid(config.parentPageId)) throw new Error('Notion config needs a valid parentPageId.');
  if (!vault) throw new Error('Provide --vault <notes folder>.');
  vault = resolve(vault);
  statePath = resolve(statePath || join(dirname(configPath), 'state.json'));
  if (statePath === configPath) throw new Error('Notion state and config must be different files.');
  const studySiteUrl = typeof config.studySiteUrl === 'string' ? config.studySiteUrl.trim() : '';

  const state = normalizeState(readJson(statePath, emptyState(), 'Notion sync state'));
  const client = createNotionClient({
    token,
    fetchImpl,
    minIntervalMs,
    maxRetries,
    ...(sleepFn ? { sleepFn } : {}),
    ...(nowFn ? { nowFn } : {}),
  });

  await ensureDatabases(client, state, statePath, config.parentPageId);
  const botUserId = await resolveBotUserId(client, state, statePath);

  const summary = {
    disabled: false,
    guidesCreated: 0,
    guidesUpdated: 0,
    guidesSkipped: 0,
    classNotesCreated: 0,
    classNotesUpdated: 0,
    classNotesSkipped: 0,
    dueCreated: 0,
    dueUpdated: 0,
    dueMarkedDone: 0,
    dueFilteredOut: 0,
    notesSaved: 0,
    notesKept: 0,
  };

  // ---- 1. Study guides (home: Second Brain) + 3. My notes (home: Notion) ----
  const guides = generatedGuides(vault);
  let relooks = 0;
  for (const guide of guides) {
    try {
    let record = state.guides[guide.path];
    let pageUrl = record?.url || '';
    let existingChildren = null;
    const blocks = markdownToNotionBlocks(guide.body, { studySiteUrl });

    if (!record?.pageId) {
      const found = await findPageBySyncKey(client, state.guidesDbId, guide.path);
      if (found) {
        pageUrl = found.url || '';
        record = state.guides[guide.path] = {
          pageId: found.id,
          url: pageUrl,
          hash: '',
          createdBlockIds: [],
          myNotesHeadingId: null,
          nextBlock: 0,
          complete: false,
          course: guide.course,
          unit: guide.unit,
        };
        saveState(statePath, state);
      }
    }

    if (!record?.pageId) {
      // Create a brand new guide page.
      const page = await client.request('/pages', 'POST', {
        parent: { database_id: state.guidesDbId },
        properties: guideProperties(guide, now),
      });
      if (!uuid(page?.id)) throw new NotionSyncError('Notion returned no valid page ID.');
      pageUrl = page.url || '';
      record = state.guides[guide.path] = {
        pageId: page.id,
        url: pageUrl,
        hash: guide.hash,
        look: LOOK,
        createdBlockIds: [],
        newCreatedBlockIds: [],
        pendingDeleteIds: [],
        anchorId: null,
        myNotesHeadingId: null,
        nextBlock: 0,
        complete: false,
        needsMyNotesHeading: true,
        course: guide.course,
        unit: guide.unit,
      };
      saveState(statePath, state);

      while (record.nextBlock < blocks.length) {
        const batch = takeBlockBatch(blocks, record.nextBlock);
        const res = await client.request(`/blocks/${record.pageId}/children`, 'PATCH', { children: batch });
        const ids = (res?.results || []).map(b => b?.id).filter(uuid);
        record.newCreatedBlockIds.push(...ids);
        record.nextBlock += batch.length;
        saveState(statePath, state);
      }
      const myRes = await client.request(`/blocks/${record.pageId}/children`, 'PATCH', { children: [myNotesHeadingBlock()] });
      const headingId = myRes?.results?.[0]?.id;
      if (uuid(headingId)) record.myNotesHeadingId = headingId;
      record.createdBlockIds = record.newCreatedBlockIds;
      record.newCreatedBlockIds = [];
      record.pendingDeleteIds = [];
      record.needsMyNotesHeading = false;
      record.complete = true;
      saveState(statePath, state);
      summary.guidesCreated++;
      continue;
    }

    const changed = record.hash !== guide.hash, relook = !changed && outdatedLook(record, guide);
    if (!changed && (relook ? relooks >= MAX_RELOOKS : record.complete)) {
      summary.guidesSkipped++;
    } else {
      // Update existing guide page in place, resuming checkpoint if hash matches incomplete record.
      if (relook) relooks++;
      if (changed || relook) {
        const updatedPage = await client.request(`/pages/${record.pageId}`, 'PATCH', { properties: guideProperties(guide, now) });
        if (updatedPage?.url) pageUrl = record.url = updatedPage.url;
        existingChildren = await client.listChildren(record.pageId);
        const myIdx = findMyNotesIndex(existingChildren, record.myNotesHeadingId);
        const beforeMyNotes = myIdx >= 0 ? existingChildren.slice(0, myIdx) : existingChildren;
        // Include blocks written by a creation or update that never finished, so they are not left behind.
        record.createdBlockIds = [...(record.createdBlockIds || []), ...(record.newCreatedBlockIds || [])];
        const oldCreated = new Set(record.createdBlockIds);
        const pendingDeleteIds = [];
        if (botUserId) {
          for (const b of beforeMyNotes) {
            if (!oldCreated.has(b.id) || b.last_edited_by?.id !== botUserId) continue;
            if (b.has_children && await holdsOtherWriting(client, b.id, botUserId)) continue;
            pendingDeleteIds.push(b.id);
          }
        }
        const anchorId = beforeMyNotes.length ? beforeMyNotes.at(-1).id : null;
        if (myIdx >= 0 && uuid(existingChildren[myIdx].id)) record.myNotesHeadingId = existingChildren[myIdx].id;

        record.hash = guide.hash;
        record.look = LOOK;
        record.newCreatedBlockIds = [];
        record.pendingDeleteIds = pendingDeleteIds;
        record.anchorId = anchorId;
        record.nextBlock = 0;
        record.needsMyNotesHeading = myIdx < 0;
        record.complete = false;
        record.course = guide.course;
        record.unit = guide.unit;
        saveState(statePath, state);
      }

      if (!Array.isArray(record.newCreatedBlockIds)) record.newCreatedBlockIds = [];
      if (!Array.isArray(record.pendingDeleteIds)) record.pendingDeleteIds = [];

      while (record.nextBlock < blocks.length) {
        const batch = takeBlockBatch(blocks, record.nextBlock);
        const res = await appendAboveMyNotes(client, record, batch);
        const ids = (res?.results || []).map(b => b?.id).filter(uuid);
        record.newCreatedBlockIds.push(...ids);
        if (ids.length) record.anchorId = ids.at(-1);
        record.nextBlock += batch.length;
        saveState(statePath, state);
      }

      if (record.needsMyNotesHeading) {
        const myRes = await client.request(`/blocks/${record.pageId}/children`, 'PATCH', { children: [myNotesHeadingBlock()] });
        const headingId = myRes?.results?.[0]?.id;
        if (uuid(headingId)) record.myNotesHeadingId = headingId;
        record.needsMyNotesHeading = false;
        saveState(statePath, state);
      }

      // Delete only previously verified untouched sync-created blocks after new content is safely in place.
      await deletePending(client, record, botUserId, () => saveState(statePath, state));

      record.createdBlockIds = record.newCreatedBlockIds;
      record.newCreatedBlockIds = [];
      record.pendingDeleteIds = [];
      record.anchorId = null;
      record.complete = true;
      saveState(statePath, state);
      summary.guidesUpdated++;
      existingChildren = null; // Re-read below only if needed? My notes wasn't touched, so safe to read fresh.
    }

    // Read "My notes" blocks and save to vault (home: Notion).
    const topBlocks = existingChildren || await client.listChildren(record.pageId);
    const myIdx = findMyNotesIndex(topBlocks, record.myNotesHeadingId);
    if (myIdx >= 0) {
      if (uuid(topBlocks[myIdx].id) && topBlocks[myIdx].id !== record.myNotesHeadingId) {
        record.myNotesHeadingId = topBlocks[myIdx].id;
        saveState(statePath, state);
      }
      const rawNotes = await notesUnder(client, topBlocks, myIdx);
      if (rawNotes.length) {
        const expanded = await expandChildren(client, rawNotes);
        const notesMd = notionBlocksToMarkdown(expanded);
        const res = saveMyNotesToVault({ vault, guide, pageUrl: record.url || pageUrl, pageId: record.pageId, markdown: notesMd, now });
        if (res === 'written') summary.notesSaved++;
        else if (res === 'kept') summary.notesKept++;
      }
    }
    } catch (e) {
      // Only a bad page (rejected content or a page that is gone) is skipped; network, sign-in and plan errors stop the run.
      if (e.code === 'FREE_BLOCK_LIMIT' || ![400, 404, 409].includes(e.status)) throw e;
      summary.guidesFailed = (summary.guidesFailed || 0) + 1;
      log(`Notion sync: one guide failed (${e.message}); continuing with the rest.`);
    }
  }


  // ---- 1b. Class notes (home: Apple Notes; Sync key: apple_id) + My notes (home: Notion) ----
  const courses = guides.map(g => g.course).filter(Boolean);
  const classNotes = schoolClassNotes(vault, now).map(n => {
    const course = canonicalCourse(n.course, courses);
    return course === n.course ? n : { ...n, course, hash: `${n.hash}:${course}` };
  });
  for (const note of classNotes) {
    try {
      let record = state.classNotes[note.appleId];
      let pageUrl = record?.url || '';
      let existingChildren = null;
      const blocks = classNoteBlocks(note, { studySiteUrl });

      if (!record?.pageId) {
        const found = await findPageBySyncKey(client, state.classNotesDbId, note.appleId);
        if (found) {
          pageUrl = found.url || '';
          record = state.classNotes[note.appleId] = {
            pageId: found.id,
            url: pageUrl,
            hash: '',
            createdBlockIds: [],
            myNotesHeadingId: null,
            nextBlock: 0,
            complete: false,
            course: note.course,
            unit: note.unit,
          };
          saveState(statePath, state);
        }
      }

      if (!record?.pageId) {
        const page = await client.request('/pages', 'POST', {
          parent: { database_id: state.classNotesDbId },
          properties: classNoteProperties(note, now),
        });
        if (!uuid(page?.id)) throw new NotionSyncError('Notion returned no valid Class notes page ID.');
        pageUrl = page.url || '';
        record = state.classNotes[note.appleId] = {
          pageId: page.id,
          url: pageUrl,
          hash: note.hash,
          createdBlockIds: [],
          newCreatedBlockIds: [],
          pendingDeleteIds: [],
          anchorId: null,
          myNotesHeadingId: null,
          nextBlock: 0,
          complete: false,
          needsMyNotesHeading: true,
          course: note.course,
          unit: note.unit,
        };
        saveState(statePath, state);

        while (record.nextBlock < blocks.length) {
          const batch = takeBlockBatch(blocks, record.nextBlock);
          const res = await client.request(`/blocks/${record.pageId}/children`, 'PATCH', { children: batch });
          const ids = (res?.results || []).map(b => b?.id).filter(uuid);
          record.newCreatedBlockIds.push(...ids);
          record.nextBlock += batch.length;
          saveState(statePath, state);
        }
        const myRes = await client.request(`/blocks/${record.pageId}/children`, 'PATCH', { children: [myNotesHeadingBlock()] });
        const headingId = myRes?.results?.[0]?.id;
        if (uuid(headingId)) record.myNotesHeadingId = headingId;
        record.createdBlockIds = record.newCreatedBlockIds;
        record.newCreatedBlockIds = [];
        record.pendingDeleteIds = [];
        record.needsMyNotesHeading = false;
        record.complete = true;
        saveState(statePath, state);
        summary.classNotesCreated++;
        continue;
      }

      if (record.hash === note.hash && record.complete) {
        summary.classNotesSkipped++;
      } else {
        if (record.hash !== note.hash) {
          const updatedPage = await client.request(`/pages/${record.pageId}`, 'PATCH', { properties: classNoteProperties(note, now) });
          if (updatedPage?.url) pageUrl = record.url = updatedPage.url;
          existingChildren = await client.listChildren(record.pageId);
          const myIdx = findMyNotesIndex(existingChildren, record.myNotesHeadingId);
          const beforeMyNotes = myIdx >= 0 ? existingChildren.slice(0, myIdx) : existingChildren;
          // Include blocks written by a creation or update that never finished, so they are not left behind.
          record.createdBlockIds = [...(record.createdBlockIds || []), ...(record.newCreatedBlockIds || [])];
          const oldCreated = new Set(record.createdBlockIds);
          const pendingDeleteIds = [];
          if (botUserId) {
            for (const b of beforeMyNotes) {
              if (!oldCreated.has(b.id) || b.last_edited_by?.id !== botUserId) continue;
              if (b.has_children && await holdsOtherWriting(client, b.id, botUserId)) continue;
              pendingDeleteIds.push(b.id);
            }
          }
          const anchorId = beforeMyNotes.length ? beforeMyNotes.at(-1).id : null;
          if (myIdx >= 0 && uuid(existingChildren[myIdx].id)) record.myNotesHeadingId = existingChildren[myIdx].id;

          record.hash = note.hash;
          record.newCreatedBlockIds = [];
          record.pendingDeleteIds = pendingDeleteIds;
          record.anchorId = anchorId;
          record.nextBlock = 0;
          record.needsMyNotesHeading = myIdx < 0;
          record.complete = false;
          record.course = note.course;
          record.unit = note.unit;
          saveState(statePath, state);
        }

        if (!Array.isArray(record.newCreatedBlockIds)) record.newCreatedBlockIds = [];
        if (!Array.isArray(record.pendingDeleteIds)) record.pendingDeleteIds = [];

        while (record.nextBlock < blocks.length) {
          const batch = takeBlockBatch(blocks, record.nextBlock);
          const res = await appendAboveMyNotes(client, record, batch);
          const ids = (res?.results || []).map(b => b?.id).filter(uuid);
          record.newCreatedBlockIds.push(...ids);
          if (ids.length) record.anchorId = ids.at(-1);
          record.nextBlock += batch.length;
          saveState(statePath, state);
        }

        if (record.needsMyNotesHeading) {
          const myRes = await client.request(`/blocks/${record.pageId}/children`, 'PATCH', { children: [myNotesHeadingBlock()] });
          const headingId = myRes?.results?.[0]?.id;
          if (uuid(headingId)) record.myNotesHeadingId = headingId;
          record.needsMyNotesHeading = false;
          saveState(statePath, state);
        }

        await deletePending(client, record, botUserId, () => saveState(statePath, state));

        record.createdBlockIds = record.newCreatedBlockIds;
        record.newCreatedBlockIds = [];
        record.pendingDeleteIds = [];
        record.anchorId = null;
        record.complete = true;
        saveState(statePath, state);
        summary.classNotesUpdated++;
        existingChildren = null;
      }

      const topBlocks = existingChildren || await client.listChildren(record.pageId);
      const myIdx = findMyNotesIndex(topBlocks, record.myNotesHeadingId);
      if (myIdx >= 0) {
        if (uuid(topBlocks[myIdx].id) && topBlocks[myIdx].id !== record.myNotesHeadingId) {
          record.myNotesHeadingId = topBlocks[myIdx].id;
          saveState(statePath, state);
        }
        const rawNotes = await notesUnder(client, topBlocks, myIdx);
        if (rawNotes.length) {
          const expanded = await expandChildren(client, rawNotes);
          const notesMd = notionBlocksToMarkdown(expanded);
          const res = saveMyNotesToVault({ vault, guide: note, pageUrl: record.url || pageUrl, pageId: record.pageId, markdown: notesMd, now });
          if (res === 'written') summary.notesSaved++;
          else if (res === 'kept') summary.notesKept++;
        }
      }
    } catch (e) {
      if (e.code === 'FREE_BLOCK_LIMIT' || ![400, 404, 409].includes(e.status)) throw e;
      summary.classNotesFailed = (summary.classNotesFailed || 0) + 1;
      log(`Notion sync: one class note failed (${e.message}); continuing with the rest.`);
    }
  }

  // ---- 2. Due dates (home: Second Brain; Done ticks flow back one-way) ----
  if (upcomingPath) {
    const resolvedUpcoming = resolve(upcomingPath);
    if (existsSync(resolvedUpcoming)) {
      await syncTypedDue(client, state, resolvedUpcoming, now, () => saveState(statePath, state), summary);
      // First read back any rows the user ticked Done in Notion (never untick).
      const checkedRows = await client.queryDatabase(state.dueDbId, {
        property: 'Done',
        checkbox: { equals: true },
      });
      const doneInNotion = new Set();
      for (const page of checkedRows) {
        const id = dueSyncKeyOfPage(page);
        // A row the sync itself wrote as done says nothing new, so an untick in Second Brain holds.
        if (id && !state.due[id]?.done) doneInNotion.add(id);
      }

      if (doneInNotion.size) {
        changing(resolvedUpcoming, () => {
          const store = loadStore(resolvedUpcoming);
          let changed = 0;
          for (const id of doneInNotion) {
            const it = store.items.find(x => x.id === id);
            if (!it || it.done || it.via === 'notion') continue;
            if (!isSchoolItem(it)) continue;
            const res = markItemDone(store, { id }, now);
            if (res.ok && res.done) { changed++; summary.dueMarkedDone++; }
          }
          if (changed) saveStore(resolvedUpcoming, store);
        });
      }

      const store = loadStore(resolvedUpcoming);
      for (const item of store.items) {
        if (item.via === 'notion') continue;   // handled above: Notion is its home
        if (!isSchoolItem(item)) {
          summary.dueFilteredOut++;
          continue;
        }
        const effectiveDone = Boolean(item.done) || doneInNotion.has(item.id);
        const syncItem = { ...item, done: effectiveDone };
        const props = dueProperties(syncItem);
        const rowHash = createHash('sha256').update(JSON.stringify({
          title: syncItem.title,
          date: syncItem.date,
          course: cleanSelectName(syncItem.course),
          done: syncItem.done,
        })).digest('hex').slice(0, 16);

        try {
        let rec = state.due[item.id];
        if (!rec?.pageId) {
          const found = await findPageBySyncKey(client, state.dueDbId, item.id);
          if (found) {
            rec = state.due[item.id] = { pageId: found.id, hash: '' };
            saveState(statePath, state);
          }
        }

        if (!rec?.pageId) {
          const page = await client.request('/pages', 'POST', {
            parent: { database_id: state.dueDbId },
            properties: props,
          });
          if (!uuid(page?.id)) throw new NotionSyncError('Notion returned no valid Due row ID.');
          state.due[item.id] = { pageId: page.id, hash: rowHash, done: effectiveDone };
          saveState(statePath, state);
          summary.dueCreated++;
        } else if (rec.hash !== rowHash) {
          if (rec.done === false && !effectiveDone) delete props.Done;   // he may have ticked it since the ticks were read
          await client.request(`/pages/${rec.pageId}`, 'PATCH', { properties: props });
          rec.hash = rowHash;
          rec.done = effectiveDone;
          saveState(statePath, state);
          summary.dueUpdated++;
        }
        } catch (e) {
          // A row Notion rejects or that was deleted there must not hold up the others.
          if (e.code === 'FREE_BLOCK_LIMIT' || ![400, 404, 409].includes(e.status)) throw e;
          summary.dueFailed = (summary.dueFailed || 0) + 1;
          log(`Notion sync: one due row failed (${e.message}); continuing with the rest.`);
        }
      }
    }
  }

  log(`Notion sync: ${summary.guidesCreated} guides created, ${summary.guidesUpdated} updated, ${summary.guidesSkipped} unchanged; ${summary.classNotesCreated} class notes created, ${summary.classNotesUpdated} updated, ${summary.classNotesSkipped} unchanged; ${summary.dueCreated} due created, ${summary.dueUpdated} updated, ${summary.dueMarkedDone} marked done; ${summary.notesSaved} notes saved, ${summary.notesKept} kept`);
  return summary;
}

async function main(argv) {
  const options = {};
  const flags = { '--vault': 'vault', '--upcoming': 'upcomingPath', '--config': 'configPath', '--state': 'statePath' };
  for (let i = 0; i < argv.length; i++) {
    if (!flags[argv[i]] || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error('Usage: node scripts/notion-sync.mjs --vault <notes> [--upcoming <upcoming.json>] [--config <config.json>] [--state <state.json>]');
    }
    options[flags[argv[i]]] = argv[++i];
  }
  const result = await syncNotion({ ...options, log: m => console.log(m) });
  if (result.disabled) console.log('Notion sync skipped: no token configured.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => { console.error(`notion-sync: ${e.message}`); process.exitCode = 1; });
}
