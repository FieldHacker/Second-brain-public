// The text inside the files a teacher posts (PDF, Word, PowerPoint, Excel, their OpenDocument cousins from LibreOffice
// and Google Docs, RTF, plain text and web pages), split the way a person points into them: a PDF by page, slides by
// slide (with the speaker notes), a workbook by sheet, anything else in parts of a few thousand characters. Office and
// OpenDocument files are zip archives of XML and are read with Node alone, as is RTF; a PDF is read by pdf.js (the
// unpdf build, which has no native parts). Nothing is written anywhere.
//
//   import { fileText } from './file-text.mjs';
//   const t = await fileText('Unit 5 HW.pdf');
//   // { kind: 'pdf', pages: [{ label: 'Page 1', text: '1. A wheel of radius…' }, …], total: 2, text: '…' }
//
// A file it can't read gives pages: [] and a note that says why (an old .xls, a scanned PDF with no text, a password).
// Numbered lists in Word and OpenDocument keep their numbers, so "question 5" is still question 5 in the text. Old
// .doc and .ppt files (Office 97 to 2003) are read by old-office.mjs.
import { readFileSync, statSync } from 'node:fs';
import { extname, posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { pptPages, docLines, realKind } from './old-office.mjs';

export const MAX_FILE_BYTES = 60 * 1048576, MAX_CHARS = 400_000, MAX_PAGES = 400, PART_CHARS = 4_000;
const MAX_ENTRY_BYTES = 64 * 1048576;   // one part of a zip, unpacked (a guard against zip bombs)

export const KINDS = {
  '.pdf': 'pdf', '.docx': 'docx', '.docm': 'docx', '.pptx': 'pptx', '.pptm': 'pptx', '.ppsx': 'pptx', '.xlsx': 'xlsx', '.xlsm': 'xlsx',
  '.odt': 'odt', '.odp': 'odp', '.ods': 'ods', '.rtf': 'rtf',
  '.txt': 'text', '.csv': 'text', '.tsv': 'text', '.html': 'html', '.htm': 'html',
  '.doc': 'doc', '.ppt': 'ppt', '.xls': 'old',
};
export const LABELS = {
  pdf: 'PDF', docx: 'Word document', pptx: 'PowerPoint slides', xlsx: 'Excel spreadsheet',
  odt: 'OpenDocument text', odp: 'OpenDocument slides', ods: 'OpenDocument spreadsheet', rtf: 'Rich Text document',
  text: 'text file', html: 'web page', doc: 'Word document', ppt: 'PowerPoint slides', old: 'old Office file',
};
const UNITS = { pdf: 'pages', pptx: 'slides', ppt: 'slides', odp: 'slides', xlsx: 'sheets', ods: 'sheets' };
export const kindOf = name => KINDS[extname(String(name)).toLowerCase()] || null;

// ---- XML ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m;
});
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name.replace(/[.:]/g, '\\$&')}="([^"]*)"`)); return m ? decode(m[1]) : null; };
// every tag and text run in order: { tag, name, close, self } or { text }
function* tokens(xml) {
  for (const m of String(xml || '').matchAll(/<[^>]*>|[^<]+/g)) {
    const t = m[0];
    if (t[0] !== '<') { yield { text: t }; continue; }
    if (t[1] === '?' || t[1] === '!') continue;
    yield { tag: t, name: (t.match(/^<\/?([\w:.-]+)/) || [])[1] || '', close: t[1] === '/', self: t.endsWith('/>') };
  }
}

// ---- zip (Office and OpenDocument files) ----
// The central directory at the end lists every part; only the parts `want` asks for are unpacked.
export function unzip(buf, want = () => true, { binary = false, maxEntryBytes = MAX_ENTRY_BYTES, maxTotalBytes = Infinity } = {}) {
  const out = new Map();
  let total = 0;
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("it isn't a zip archive");
  let count = buf.readUInt16LE(end + 10), p = buf.readUInt32LE(end + 16);
  // Some programs write every zip the way meant for huge ones (zip64): the real numbers stand in a second record before the end
  const long = at => (at >= 0 && at + 8 <= buf.length ? Number(buf.readBigUInt64LE(at)) : NaN);
  if ((p === 0xffffffff || count === 0xffff) && end >= 20 && buf.readUInt32LE(end - 20) === 0x07064b50) { const big = long(end - 12); if (big + 56 <= buf.length && buf.readUInt32LE(big) === 0x06064b50) { count = long(big + 32); p = long(big + 48); } }
  for (let k = 0; k < count && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10); let size = buf.readUInt32LE(p + 20), full = buf.readUInt32LE(p + 24), local = buf.readUInt32LE(p + 42);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    for (let x = p + 46 + nameLen, stop = Math.min(x + extraLen, buf.length); x + 4 <= stop; x += 4 + buf.readUInt16LE(x + 2)) {
      if (buf.readUInt16LE(x) !== 1) continue;
      let at = x + 4; const next = v => { if (v !== 0xffffffff) return v; at += 8; return long(at - 8); };
      full = next(full); size = next(size); local = next(local); break;
    }
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    const limit = Math.min(maxEntryBytes, maxTotalBytes - total);
    if (!want(name) || limit <= 0 || !(full <= limit) || !(local + 30 <= buf.length) || buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    try {
      const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: limit }) : null;
      if (data && data.length <= limit) { out.set(name, binary ? data : data.toString('utf8')); total += data.length; }
    } catch { /* a damaged part is left out */ }
  }
  return out;
}

// "rId2" -> "ppt/slides/slide1.xml", from a part's .rels file (targets are relative to the part's folder)
function rels(xml, dir) {
  const out = new Map();
  for (const m of String(xml || '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id'), target = attr(m[0], 'Target'), mode = attr(m[0], 'TargetMode');
    if (!id || !target || mode === 'External') continue;
    out.set(id, { target: target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(dir, target)), type: attr(m[0], 'Type') || '' });
  }
  return out;
}
const byNumber = (a, b) => a.localeCompare(b, undefined, { numeric: true });

// ---- Word ----
const ALPHA = n => { let s = ''; for (n = Math.max(1, n); n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + ((n - 1) % 26)) + s; return s; };
const ROMAN = n => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  .reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');
function formatNumber(n, fmt) {
  switch (fmt) {
    case 'lowerLetter': return ALPHA(n);
    case 'upperLetter': return ALPHA(n).toUpperCase();
    case 'lowerRoman': return ROMAN(n);
    case 'upperRoman': return ROMAN(n).toUpperCase();
    case 'decimalZero': return String(n).padStart(2, '0');
    default: return String(n);
  }
}
// Word stores "1." of a numbered list as a rule in numbering.xml, not as text: count the paragraphs of each list
// the way Word does (a deeper level restarts when a shallower one goes on) and write the number back in.
export function wordNumbering(numberingXml, stylesXml = '') {
  const abstracts = new Map(), nums = new Map(), counters = new Map(), styles = new Map();
  let abs = null, lvl = null, num = null, override = null, style = null;
  for (const t of tokens(numberingXml)) {
    if (!t.tag) continue;
    if (t.name === 'w:abstractNum') { if (t.close) abs = null; else if (!t.self) abstracts.set(attr(t.tag, 'w:abstractNumId'), abs = []); }
    else if (t.name === 'w:num') { if (t.close) num = null; else if (!t.self) nums.set(attr(t.tag, 'w:numId'), num = { abs: null, starts: {} }); }
    else if (t.name === 'w:lvl' && abs && !t.close) abs[Number(attr(t.tag, 'w:ilvl')) || 0] = lvl = { fmt: 'decimal', text: null, start: 1 };
    else if (t.name === 'w:lvl' && t.close) lvl = null;
    else if (t.name === 'w:start' && lvl) lvl.start = Number(attr(t.tag, 'w:val')) || 0;
    else if (t.name === 'w:numFmt' && lvl) lvl.fmt = attr(t.tag, 'w:val') || 'decimal';
    else if (t.name === 'w:lvlText' && lvl) lvl.text = attr(t.tag, 'w:val');
    else if (t.name === 'w:abstractNumId' && num) num.abs = attr(t.tag, 'w:val');
    else if (t.name === 'w:lvlOverride' && num) override = t.close ? null : Number(attr(t.tag, 'w:ilvl')) || 0;
    else if (t.name === 'w:startOverride' && num && override != null) num.starts[override] = Number(attr(t.tag, 'w:val')) || 0;
  }
  // list styles: a paragraph style can carry the numbering instead of the paragraph
  for (const t of tokens(stylesXml)) {
    if (!t.tag) continue;
    if (t.name === 'w:style') { if (t.close) style = null; else if (!t.self) styles.set(attr(t.tag, 'w:styleId'), style = { numId: null, ilvl: 0 }); }
    else if (t.name === 'w:numId' && style) style.numId = attr(t.tag, 'w:val');
    else if (t.name === 'w:ilvl' && style) style.ilvl = Number(attr(t.tag, 'w:val')) || 0;
  }
  const label = (numId, ilvl = 0) => {
    const n = nums.get(numId);
    if (!n || numId === '0') return '';
    const levels = abstracts.get(n.abs) || [];
    const start = k => n.starts[k] ?? levels[k]?.start ?? 1;
    let c = counters.get(numId);
    if (!c) counters.set(numId, c = []);
    c[ilvl] = c[ilvl] == null ? start(ilvl) : c[ilvl] + 1;
    c.length = ilvl + 1;
    const l = levels[ilvl] || { fmt: 'decimal', text: `%${ilvl + 1}.` };
    if (l.fmt === 'bullet') return '-';
    if (l.fmt === 'none') return '';
    return String(l.text ?? `%${ilvl + 1}.`).replace(/%(\d)/g, (_, d) => { const k = Number(d) - 1; return formatNumber(c[k] ?? start(k), levels[k]?.fmt || 'decimal'); }).trim();
  };
  return { label, style: id => styles.get(id) || null };
}

// A Word document's lines: paragraphs in order, table rows as "cell | cell", list numbers written in.
export function wordLines(documentXml, numbering = wordNumbering('')) {
  const lines = [], paras = [], rows = [], cells = [];
  let inText = false, runs = 0, props = 0, fallback = 0;
  const put = s => { if (cells.length) cells.at(-1).push(s); else lines.push(s); };
  for (const t of tokens(documentXml)) {
    if (t.text != null) { if (inText && !fallback && paras.length) paras.at(-1).text += decode(t.text); continue; }
    if (t.name === 'mc:Fallback') { if (!t.self) fallback += t.close ? -1 : 1; continue; }   // the same text box again, for old Word
    if (fallback) continue;
    const p = paras.at(-1);
    switch (t.name) {
      case 'w:p':
        if (t.self) put('');
        else if (!t.close) paras.push({ text: '', numId: null, ilvl: null, style: null });
        else if (paras.length) {
          const done = paras.pop();
          const st = done.numId == null && done.style ? numbering.style(done.style) : null;
          const numId = done.numId ?? st?.numId, ilvl = done.ilvl ?? st?.ilvl ?? 0;
          const n = numId != null && done.text.trim() ? numbering.label(numId, ilvl) : '';
          put((n ? `${'  '.repeat(Math.min(ilvl, 4))}${n} ` : '') + done.text.replace(/[ \t]+$/, ''));
        }
        break;
      case 'w:t': inText = !t.close && !t.self; break;
      case 'w:r': if (!t.self) runs += t.close ? -1 : 1; break;
      case 'w:pPr': if (!t.self) props += t.close ? -1 : 1; break;
      case 'w:tab': if (runs > 0 && !props && p) p.text += '\t'; break;   // in a paragraph's properties, w:tab is a tab stop, not a tab
      case 'w:br': case 'w:cr': if (runs > 0 && p) p.text += '\n'; break;
      case 'w:noBreakHyphen': if (p) p.text += '-'; break;
      case 'w:numId': if (p && !t.close) p.numId = attr(t.tag, 'w:val'); break;
      case 'w:ilvl': if (p && !t.close) p.ilvl = Number(attr(t.tag, 'w:val')) || 0; break;
      case 'w:pStyle': if (p && !t.close) p.style = attr(t.tag, 'w:val'); break;
      case 'w:tr': if (t.close) { const r = rows.pop() || []; put(r.filter(Boolean).join(' | ')); } else if (!t.self) rows.push([]); break;
      case 'w:tc': if (t.close) { const c = cells.pop() || []; rows.at(-1)?.push(c.map(s => s.trim()).filter(Boolean).join(' ')); } else if (!t.self) cells.push([]); break;
    }
  }
  return lines;
}

// ---- PowerPoint and drawings ----
// The text of DrawingML (a slide, its notes): one line per a:p, a:br as a line break.
export function drawingLines(xml) {
  const lines = [];
  let cur = null, inText = false, fallback = 0;
  for (const t of tokens(xml)) {
    if (t.text != null) { if (inText && !fallback && cur != null) cur += decode(t.text); continue; }
    if (t.name === 'mc:Fallback') { if (!t.self) fallback += t.close ? -1 : 1; continue; }
    if (fallback) continue;
    if (t.name === 'a:p') { if (t.self) continue; if (!t.close) cur = ''; else { if (cur != null) lines.push(cur); cur = null; } }
    else if (t.name === 'a:t') inText = !t.close && !t.self;
    else if (t.name === 'a:br' && cur != null) cur += '\n';
  }
  return lines;
}

function pptxPages(parts) {
  const presRels = rels(parts.get('ppt/_rels/presentation.xml.rels'), 'ppt');
  let slides = [...String(parts.get('ppt/presentation.xml') || '').matchAll(/<p:sldId\b[^>]*>/g)]
    .map(m => presRels.get(attr(m[0], 'r:id'))?.target).filter(t => t && parts.has(t));
  if (!slides.length) slides = [...parts.keys()].filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort(byNumber);
  return slides.map((path, i) => {
    const text = drawingLines(parts.get(path)).map(l => l.trim()).filter(Boolean);
    const slideRels = rels(parts.get(path.replace(/([^/]+)$/, '_rels/$1.rels')), posix.dirname(path));
    const notesPath = [...slideRels.values()].find(r => /\/notesSlide$/.test(r.type))?.target;
    // the notes page also holds the slide's number and the date: keep only real words
    const notes = notesPath ? drawingLines(parts.get(notesPath)).map(l => l.trim()).filter(l => l && !/^\d+$/.test(l)) : [];
    return { label: `Slide ${i + 1}`, text: [...text, ...(notes.length ? ['', 'Speaker notes:', ...notes] : [])].join('\n').trim() };
  });
}

// ---- Excel ----
function xlsxPages(parts) {
  const shared = [];
  let si = null, inT = false, phonetic = 0;
  for (const t of tokens(parts.get('xl/sharedStrings.xml'))) {
    if (t.text != null) { if (si != null && inT && !phonetic) si += decode(t.text); continue; }
    if (t.name === 'si') { if (t.self) shared.push(''); else if (!t.close) si = ''; else { shared.push(si ?? ''); si = null; } }
    else if (t.name === 'rPh') { if (!t.self) phonetic += t.close ? -1 : 1; }
    else if (t.name === 't') inT = !t.close && !t.self;
  }
  const bookRels = rels(parts.get('xl/_rels/workbook.xml.rels'), 'xl');
  const sheets = [...String(parts.get('xl/workbook.xml') || '').matchAll(/<sheet\b[^>]*>/g)]
    .map(m => ({ name: attr(m[0], 'name') || 'Sheet', path: bookRels.get(attr(m[0], 'r:id'))?.target })).filter(s => s.path && parts.has(s.path));
  return sheets.map(({ name, path }) => {
    const lines = [];
    let row = null, cell = null, inV = false, inT2 = false;
    for (const t of tokens(parts.get(path))) {
      if (t.text != null) { if (cell && (inV || inT2)) cell.v += decode(t.text); continue; }
      if (t.name === 'row') { if (t.close) { if (row?.some(Boolean)) lines.push(row.join(' | ').replace(/( \| )+$/, '')); row = null; } else if (!t.self) row = []; }
      else if (t.name === 'c') {
        if (t.self) continue;
        if (!t.close) cell = { type: attr(t.tag, 't'), v: '' };
        else if (cell && row) {
          const v = cell.type === 's' ? shared[Number(cell.v)] ?? '' : cell.type === 'b' ? (cell.v === '1' ? 'TRUE' : 'FALSE') : cell.v;
          row.push(v.replace(/\s+/g, ' ').trim()); cell = null;
        }
      }
      else if (t.name === 'v') inV = !t.close && !t.self;
      else if (t.name === 't') inT2 = !t.close && !t.self;
      if (lines.length >= 5000) break;
    }
    return { label: `Sheet: ${name}`, text: lines.join('\n') };
  });
}

// ---- OpenDocument (LibreOffice, and downloads from Google Docs): .odt, .odp, .ods ----
// All three keep the body in content.xml, with the styles it uses; styles.xml holds the named styles. A list's
// numbers are rules on its list style, so they're counted here the way LibreOffice does: the first paragraph of each
// list item takes the next number at its level, a deeper level starts over when a shallower one goes on, a list
// header isn't counted, and a list can carry on from an earlier one (continue-list, continue-numbering).
const ODF_FORMATS = { 1: 'decimal', a: 'lowerLetter', A: 'upperLetter', i: 'lowerRoman', I: 'upperRoman' };
const numAttr = (tag, name, d) => { const v = attr(tag, name); return v == null || v.trim() === '' || !Number.isFinite(Number(v)) ? d : Number(v); };

export function odfStyles(...xmls) {
  const lists = new Map(), paras = new Map();
  for (const xml of xmls) {
    let list = null;
    for (const t of tokens(xml)) {
      if (!t.tag) continue;
      if (t.name === 'text:list-style') {
        if (t.close) list = null;
        else if (!t.self) { const name = attr(t.tag, 'style:name'); list = name ? [] : null; if (name) lists.set(name, list); }
      } else if (list && !t.close && /^text:list-level-style-(number|bullet|image)$/.test(t.name)) {
        list[numAttr(t.tag, 'text:level', 1)] = t.name.endsWith('number')
          ? { fmt: attr(t.tag, 'style:num-format') ?? '1', prefix: attr(t.tag, 'style:num-prefix') || '', suffix: attr(t.tag, 'style:num-suffix') || '',
            start: numAttr(t.tag, 'text:start-value', 1), display: numAttr(t.tag, 'text:display-levels', 1), format: attr(t.tag, 'loext:num-list-format') }
          : { bullet: true };
      } else if (t.name === 'style:style' && !t.close) {
        const name = attr(t.tag, 'style:name');
        if (name) paras.set(name, { list: attr(t.tag, 'style:list-style-name'), parent: attr(t.tag, 'style:parent-style-name') });
      }
    }
  }
  // a list with no style of its own takes it from its paragraphs' style (or the style that one is based on)
  const listOf = name => { for (let k = 0; name && k < 20; k++) { const s = paras.get(name); if (!s) return null; if (s.list != null) return s.list || null; name = s.parent; } return null; };
  return { lists, listOf };
}

// Text that isn't read as the document: comments, deleted changes, picture titles, footnote marks, index templates,
// page numbers (and, on slides, the slide number, date and footer boxes).
const ODF_SKIP = /^(office:(annotation|binary-data|forms|scripts|event-listeners)|text:(tracked-changes|note-citation|ruby-text|[\w-]+-source|sequence-decls|variable-decls|user-field-decls|page-number|page-count)|svg:(title|desc)|draw:object|table:(named-expressions|database-ranges|dde-links))$/;
const SHEET_LINES = 5000, REPEATS = 50;

// The lines of an OpenDocument body: { lines } for a text document, { pages } for slides (one per draw:page, speaker
// notes after the slide's own text) and for spreadsheets (one per sheet, rows as "cell | cell").
export function odfBody(contentXml, styles = odfStyles(contentXml), kind = 'odt', formulas = new Map()) {
  const lines = [], pages = [], paras = [], rows = [], cells = [], lists = [], items = [];
  const byId = new Map(), byStyle = new Map();
  let depth = 0, skipAt = null, last = null, sink = kind === 'odt' ? lines : null, page = null, tables = 0;
  const put = s => {
    if (cells.length) cells.at(-1).lines.push(s);
    else if (sink && !(kind === 'ods' && sink.length >= SHEET_LINES)) sink.push(s);
  };
  const label = (item, paraStyle) => {
    if (!item.list || item.header) return '';
    const { counters: c, level: L } = item.list;
    const levels = styles.lists.get(item.list.style || styles.listOf(paraStyle)) || [];
    const start = k => levels[k]?.start ?? 1;
    c[L] = item.start ?? (c[L] == null ? start(L) : c[L] + 1);
    c.length = L + 1;
    const def = levels[L];
    if (!def) return '';
    if (def.bullet) return '-';
    const show = k => (levels[k]?.fmt ?? '1') === '' ? '' : formatNumber(c[k] ?? start(k), ODF_FORMATS[levels[k]?.fmt ?? '1'] || 'decimal');
    if (def.format) return def.format.replace(/%(\d+)%/g, (_, k) => show(Number(k))).trim();   // LibreOffice's own "%1%.%2%"
    const shown = [];
    for (let k = Math.max(1, L - def.display + 1); k <= L; k++) shown.push(show(k));
    return (def.prefix + shown.filter(Boolean).join('.') + def.suffix).trim();
  };
  for (const t of tokens(contentXml)) {
    if (t.text != null) {
      const p = paras.at(-1);
      if (skipAt != null || !p) continue;
      let s = decode(t.text).replace(/[ \t\r\n]+/g, ' ');   // in OpenDocument, runs of spaces and line ends are one space
      if (!p.text || p.text.endsWith(' ')) s = s.replace(/^ /, '');
      p.text += s;
      continue;
    }
    if (skipAt != null) { if (t.close) { if (--depth === skipAt) skipAt = null; } else if (!t.self) depth++; continue; }
    if (t.name === 'draw:object' && !t.close) {   // a formula (LibreOffice Math) is its own part: its text goes where it sits
      const f = formulas.get(String(attr(t.tag, 'xlink:href') || '').replace(/^\.\//, '').replace(/\/$/, ''));
      const p = paras.at(-1);
      if (f && p) p.text += `${p.text && !/\s$/.test(p.text) ? ' ' : ''}${f}`;
      else if (f) put(f);
    }
    if (!t.close && !t.self && (ODF_SKIP.test(t.name) || (t.name === 'draw:frame' && /\spresentation:class="(page-number|date-time|header|footer)"/.test(t.tag)))) { skipAt = depth++; continue; }
    if (t.close) depth--; else if (!t.self) depth++;
    const p = paras.at(-1);
    switch (t.name) {
      case 'text:p': case 'text:h': {
        if (t.close) {
          const done = paras.pop();
          if (!done) break;
          const text = done.text.replace(/[ \t]+$/, '');
          put((done.label && text.trim() && !done.numbered ? `${'  '.repeat(Math.min(done.level - 1, 4))}${done.label} ` : '') + text);
          break;
        }
        // the first paragraph right inside a list item carries the item's number; an empty one still counts
        const item = items.at(-1), first = item && !item.done && depth === item.at + (t.self ? 0 : 1);
        if (first) item.done = true;
        const lab = first ? label(item, attr(t.tag, 'text:style-name')) : '';
        if (t.self) put('');
        else paras.push({ text: '', label: lab, level: item?.list?.level || 1, numbered: false });
        break;
      }
      case 'text:s': if (p && !t.close) p.text += ' '.repeat(Math.min(numAttr(t.tag, 'text:c', 1), 100)); break;
      case 'text:tab': if (p && !t.close) p.text += '\t'; break;
      case 'text:line-break': if (p && !t.close) p.text += '\n'; break;
      case 'text:number': if (p && !t.self) { if (t.close) p.text += ' '; else p.numbered = true; } break;   // the number written out already
      case 'text:list':
        if (t.self) break;
        if (t.close) { lists.pop(); break; }
        {
          const parent = lists.at(-1), style = attr(t.tag, 'text:style-name');
          if (parent) { lists.push({ style: style || parent.style, level: parent.level + 1, counters: parent.counters }); break; }
          const go = attr(t.tag, 'text:continue-list'), more = attr(t.tag, 'text:continue-numbering') === 'true';
          const counters = (go && byId.get(go)) || (more && ((style && byStyle.get(style)) || last)) || [];
          const id = attr(t.tag, 'xml:id');
          if (id) byId.set(id, counters);
          if (style) byStyle.set(style, counters);
          last = counters;
          lists.push({ style, level: 1, counters });
        }
        break;
      case 'text:list-item': case 'text:list-header':
        if (t.self) break;
        if (t.close) items.pop();
        else items.push({ at: depth, list: lists.at(-1), start: numAttr(t.tag, 'text:start-value', null), header: t.name === 'text:list-header', done: false });
        break;
      case 'table:table':
        if (t.self) break;
        if (kind === 'ods' && !t.close && tables === 0) { pages.push(page = { label: `Sheet: ${attr(t.tag, 'table:name') || 'Sheet'}`, lines: [] }); sink = page.lines; }
        tables += t.close ? -1 : 1;
        if (kind === 'ods' && t.close && tables === 0) sink = null;
        break;
      case 'table:table-row':
        if (t.self) break;
        if (!t.close) rows.push({ cells: [], repeat: Math.min(numAttr(t.tag, 'table:number-rows-repeated', 1), REPEATS) });
        else { const r = rows.pop(), line = r?.cells.join(' | '); if (line) for (let k = 0; k < r.repeat; k++) put(line); }
        break;
      case 'table:table-cell': case 'table:covered-table-cell': {
        const done = t.self ? { lines: [] } : t.close ? cells.pop() : null;
        if (!t.close) {
          // a spreadsheet cell's value, for one with no text written out
          const value = ['office:string-value', 'office:value', 'office:date-value', 'office:time-value', 'office:boolean-value'].map(a => attr(t.tag, a)).find(v => v != null);
          const cell = { lines: [], value, repeat: Math.min(numAttr(t.tag, 'table:number-columns-repeated', 1), REPEATS) };
          if (t.self) Object.assign(done, cell);
          else { cells.push(cell); lists.push(null); break; }   // a list in a cell is a list of its own
        } else lists.pop();
        const v = (done?.lines.join(' ').replace(/\s+/g, ' ').trim() || done?.value || '').trim();
        if (v && rows.length) for (let k = 0; k < done.repeat; k++) rows.at(-1).cells.push(v);
        break;
      }
      case 'draw:text-box':
        if (!t.self) { if (t.close) lists.pop(); else lists.push(null); }   // and so is one in a text box
        break;
      case 'draw:page':
        if (kind !== 'odp' || t.self) break;
        if (!t.close) { pages.push(page = { label: `Slide ${pages.length + 1}`, lines: [], notes: [] }); sink = page.lines; }
        else { page = null; sink = null; }
        break;
      case 'presentation:notes':
        if (kind === 'odp' && page && !t.self) sink = t.close ? page.lines : page.notes;
        break;
    }
  }
  if (kind === 'odp') {
    return { pages: pages.map(pg => {
      const text = pg.lines.map(l => l.trim()).filter(Boolean);
      const notes = pg.notes.map(l => l.trim()).filter(l => l && !/^\d+$/.test(l));
      return { label: pg.label, text: [...text, ...(notes.length ? ['', 'Speaker notes:', ...notes] : [])].join('\n').trim() };
    }) };
  }
  if (kind === 'ods') return { pages: pages.map(pg => ({ label: pg.label, text: pg.lines.join('\n') })) };
  return { lines };
}

// A formula (MathML, as LibreOffice Math, Word and Google Docs save it) as one line: "v = (Δx)/(Δt)", "x^2", "√(2gh)".
// If that comes out empty, what was typed into LibreOffice Math is used ("v = {%DELTA x} over {%DELTA t}").
const OPS = /^[=+\-−×·÷<>≤≥≈≠→±∝]$/;
export function mathText(xml) {
  const root = { name: '', kids: [] }, open = [root];
  for (const t of tokens(xml)) {
    if (t.text != null) { open.at(-1).kids.push(decode(t.text).trim()); continue; }
    const name = t.name.replace(/^\w+:/, '');
    if (t.close) { if (open.length > 1) open.pop(); continue; }
    const el = { name, tag: t.tag, kids: [] };
    open.at(-1).kids.push(el);
    if (!t.self) open.push(el);
  }
  const atom = s => /^[\p{L}\p{N}.,']+$/u.test(s) ? s : `(${s})`;
  const show = n => {
    if (typeof n === 'string') return n;
    const k = n.kids.filter(c => typeof c !== 'string' || c), r = i => show(k[i] ?? '');
    switch (n.name) {
      case 'annotation': case 'annotation-xml': case 'mphantom': case 'none': case 'mprescripts': return '';
      case 'semantics': return r(0);
      case 'mo': { const o = k.map(show).join(''); return OPS.test(o) ? ` ${o} ` : o === ',' ? ', ' : o; }
      case 'mspace': return ' ';
      case 'mfrac': return `${atom(r(0))}/${atom(r(1))}`;
      case 'msqrt': return `√(${k.map(show).join('')})`;
      case 'mroot': return `${atom(r(1))}√(${r(0)})`;
      case 'msup': return `${r(0)}^${atom(r(1))}`;
      case 'msub': return `${r(0)}_${atom(r(1))}`;
      case 'msubsup': return `${r(0)}_${atom(r(1))}^${atom(r(2))}`;
      case 'munder': return `${r(0)}_${atom(r(1))}`;
      case 'mover': { const o = r(1); return o.length === 1 && !/[\p{L}\p{N}]/u.test(o) ? `${r(0)}${o}` : `${r(0)}^${atom(o)}`; }
      case 'munderover': return `${r(0)}_${atom(r(1))}^${atom(r(2))}`;
      case 'mfenced': return `${attr(n.tag, 'open') ?? '('}${k.map(show).join(attr(n.tag, 'separators') ?? ', ')}${attr(n.tag, 'close') ?? ')'}`;
      case 'mtable': return k.map(show).join('; ');
      case 'mtr': case 'mlabeledtr': return k.map(show).join(', ');
      default: return k.map(show).join('');
    }
  };
  const text = show(root).replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
  if (text) return text;
  const typed = /<(?:\w+:)?annotation\b[^>]*encoding="StarMath[^"]*"[^>]*>([\s\S]*?)<\/(?:\w+:)?annotation>/.exec(xml);
  return typed ? decode(typed[1]).replace(/\s+/g, ' ').trim() : '';
}

function odfPages(buf, kind) {
  const p = unzip(buf, n => n === 'content.xml' || n === 'styles.xml' || n === 'META-INF/manifest.xml' || /^[^/]+\/content\.xml$/.test(n));
  if (/<manifest:encryption-data\b/.test(p.get('META-INF/manifest.xml') || '')) throw new Error('the file has a password');
  if (!p.has('content.xml')) throw new Error('it has no content.xml');
  const formulas = new Map();
  for (const [name, xml] of p) {
    const m = /^([^/]+)\/content\.xml$/.exec(name);
    if (m && /<(\w+:)?math\b/.test(xml)) formulas.set(m[1], mathText(xml));
  }
  const body = odfBody(p.get('content.xml'), odfStyles(p.get('styles.xml'), p.get('content.xml')), kind, formulas);
  return kind === 'odt' ? asParts(body.lines.join('\n')) : body.pages;
}

// ---- RTF ----
// Read as the file's own groups and control words: the text, paragraph and line ends, tabs, table cells, and the
// list numbers Word writes out (\listtext); fonts, colors, pictures, headers, comments and field codes are left out.
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'header', 'headerl', 'headerr', 'headerf',
  'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'annotation', 'atnid', 'atnauthor', 'nonshppict', 'shp', 'shpinst', 'listtable',
  'listoverridetable', 'revtbl', 'rsidtbl', 'xmlnstbl', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'filetbl',
  'fldinst', 'bkmkstart', 'bkmkend', 'generator', 'pn', 'template']);
const RTF_TEXT = { par: '\n', line: '\n', sect: '\n', page: '\n', row: '\n', nestrow: '\n', tab: '\t', cell: ' | ', nestcell: ' | ',
  emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', emspace: ' ', enspace: ' ', qmspace: ' ' };
export function rtfText(src) {
  const s = String(src);
  if (!/^\s*\{\\rtf/.test(s)) return s;   // not RTF inside: the text as it is
  const stack = [], lines = [];
  let cur = '', skip = false, uc = 1, listAt = null, inList = false, drop = 0, decoder = null, level = 0, label = null;
  const byte = b => b < 0x80 ? String.fromCharCode(b) : decoder ? decoder.decode(Uint8Array.of(b)) : b < 0xa0 ? CP1252[b - 0x80] : String.fromCharCode(b);
  const add = str => {   // text for the current line; a line end starts the next one
    if (skip) return;
    const [first, ...rest] = str.split('\n');
    cur += first;
    for (const r of rest) { lines.push(cur); cur = r; label = null; listAt = null; }
  };
  const emit = ch => { if (drop > 0) drop--; else add(ch); };   // drop: the plain fallback after a \u character
  // a list level indents its number like the Word reader does, whether \ilvl comes before the number or after it
  const indent = () => { if (label != null && level > 0) { cur = cur.slice(0, label) + '  '.repeat(Math.min(level, 4)) + cur.slice(label); label = null; } };
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (ch === '{') { stack.push({ skip, uc, listAt, inList }); listAt = null; i++; continue; }
    if (ch === '}') {
      if (listAt != null && !skip) {   // the number Word wrote out for a list paragraph (\listtext): "1." and a space
        const n = cur.slice(listAt).replace(/\s+/g, ' ').trim();
        cur = cur.slice(0, listAt) + (n ? `${n} ` : '');
        label = n ? listAt : null;
        indent();
      }
      ({ skip, uc, listAt, inList } = stack.pop() || { skip, uc, listAt: null, inList: false }); drop = 0; i++; continue;
    }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (ch !== '\\') { emit(byte(ch.charCodeAt(0) & 0xff)); i++; continue; }
    const next = s[i + 1] ?? '';
    if (/[a-z]/i.test(next)) {
      const m = /^([a-z]{1,32})(-?\d{1,10})? ?/i.exec(s.slice(i + 1, i + 48));
      const word = m[1], arg = m[2] == null ? null : Number(m[2]);
      i += 1 + m[0].length;
      if (word === 'bin') i += Math.max(0, arg || 0);
      else if (word === 'u' && arg != null) { drop = 0; add(String.fromCharCode(arg < 0 ? arg + 65536 : arg)); drop = uc; }
      else if (word === 'uc') uc = Math.max(0, arg ?? 1);
      else if (word === 'ansicpg' && arg && arg !== 1252) { try { decoder = new TextDecoder(`windows-${arg}`); } catch { decoder = null; } }
      else if (word === 'listtext' || word === 'pntext') { if (!skip) listAt = cur.length; inList = true; }
      else if (word === 'pard') { if (!inList) level = 0; }
      else if (word === 'ilvl') { level = Math.max(0, arg || 0); indent(); }
      else if (RTF_SKIP.has(word)) skip = true;
      else if (RTF_TEXT[word] != null) add(RTF_TEXT[word]);
      continue;
    }
    i += 2;
    if (next === "'") { const h = parseInt(s.substr(i, 2), 16); i += 2; if (!Number.isNaN(h)) emit(byte(h)); }
    else if (next === '*') skip = true;   // a part only some programs understand: left out with its group
    else if (next === '\\' || next === '{' || next === '}') emit(next);
    else if (next === '~') emit(' ');
    else if (next === '_') emit('-');
    else if (next === '\n' || next === '\r') add('\n');
  }
  lines.push(cur);
  return lines.map(l => l.replace(/( \| )+$/, '')).join('\n');
}

// ---- PDF ----
// pdf.js gives runs of text with their position; runs on one baseline make a line, with a space where there's a gap.
export function pdfLines(items) {
  const lines = [];
  let cur = '', lastY = null, lastEnd = null;
  const flush = () => { if (cur.trim()) lines.push(cur.replace(/\s+/g, ' ').trim()); cur = ''; lastEnd = null; };
  for (const it of items) {
    if (typeof it?.str !== 'string') continue;
    const [, , c = 0, d = 10, x = 0, y = 0] = it.transform || [];
    const size = Math.hypot(c, d) || it.height || 10;
    if (it.str) {
      if (lastY != null && Math.abs(y - lastY) > size * 0.6) flush();
      if (cur && lastEnd != null && x - lastEnd > size * 0.2 && !/\s$/.test(cur) && !/^\s/.test(it.str)) cur += ' ';
      cur += it.str;
      lastEnd = x + (it.width || 0); lastY = y;
    }
    if (it.hasEOL) flush();
  }
  flush();
  return lines;
}

let pdfjs = null;
async function pdfPages(buf) {
  pdfjs ||= import('unpdf');
  const { getDocumentProxy } = await pdfjs;
  // no fonts are drawn and no code from the file is run; only errors are logged
  const doc = await getDocumentProxy(new Uint8Array(buf), { verbosity: 0, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false });
  try {
    const pages = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      try {
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        pages.push({ label: `Page ${n}`, text: pdfLines(content.items).join('\n') });
        page.cleanup();
      } catch { pages.push({ label: `Page ${n}`, text: '' }); }
    }
    return { pages, total: doc.numPages };
  } finally { try { await (doc.loadingTask?.destroy ? doc.loadingTask.destroy() : doc.destroy?.()); } catch { /* already gone */ } }
}

// ---- plain text and web pages ----
export function htmlToText(html) {
  return decode(String(html)
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol|section|article|blockquote)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, ''))
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').replace(/( \| )+$/, '').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// one long text in parts of about PART_CHARS characters, cut at a blank line or a line end
export function parts(text, size = PART_CHARS) {
  const out = [];
  let rest = text.trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n\n', size);
    if (cut < size / 2) cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
const asParts = text => { const p = parts(text); return p.map((t, i) => ({ label: p.length > 1 ? `Part ${i + 1}` : 'Text', text: t })); };

// ---- the whole file ----
const tidy = s => String(s).replace(/\r\n?/g, '\n').replace(/[ \t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();

export async function fileText(path, { kind = kindOf(path) } = {}) {
  const base = { kind, pages: [], total: 0, text: '' };
  if (!kind) return { ...base, note: "this kind of file isn't read" };
  if (kind === 'old') return { ...base, note: `old ${extname(path).toLowerCase()} files can't be read yet; open the file, or save it as a newer file` };
  let size;
  try { size = statSync(path).size; } catch (e) { return { ...base, note: `the file couldn't be opened (${e.code || e.message})` }; }
  if (size > MAX_FILE_BYTES) return { ...base, note: `the file is too big to read (${Math.round(size / 1048576)} MB)` };
  const buf = readFileSync(path);
  if (kind === 'doc' || kind === 'ppt') {
    // something newer saved under the old name is read as what it is; the kind stays the name's, so callers can compare it
    const real = realKind(buf, kind);
    if (real !== kind) return { ...await fileText(path, { kind: real }), kind };
  }
  let pages = [], total = 0;
  try {
    if (kind === 'pdf') ({ pages, total } = await pdfPages(buf));
    else if (kind === 'docx') {
      const p = unzip(buf, n => /^word\/(document|numbering|styles)\.xml$/.test(n));
      pages = asParts(wordLines(p.get('word/document.xml'), wordNumbering(p.get('word/numbering.xml'), p.get('word/styles.xml'))).join('\n'));
    } else if (kind === 'pptx') pages = pptxPages(unzip(buf, n => /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/|notesSlides\/)/.test(n)));
    else if (kind === 'ppt') pages = pptPages(buf);
    else if (kind === 'doc') pages = asParts(docLines(buf).join('\n'));
    else if (kind === 'xlsx') pages = xlsxPages(unzip(buf, n => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/)/.test(n)));
    else if (kind === 'odt' || kind === 'odp' || kind === 'ods') pages = odfPages(buf, kind);
    else if (kind === 'rtf') pages = asParts(rtfText(buf.toString('latin1')));
    else if (kind === 'html') pages = asParts(htmlToText(buf.toString('utf8')));
    else pages = asParts(buf.toString('utf8').replace(/^﻿/, ''));
  } catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND') throw e;   // the PDF reader isn't installed: not the file's fault, so try again later
    const why = /password/i.test(e.name + e.message) ? 'the file has a password' : `the file couldn't be read (${String(e.message || e).slice(0, 120)})`;
    return { ...base, note: why };
  }
  total ||= pages.length;
  // the whole file stays under MAX_CHARS; the pages past that are left out and the note says so
  let used = 0, cut = false;
  pages = pages.map(p => ({ label: p.label, text: tidy(p.text) })).filter(p => {
    if (cut || used + p.text.length > MAX_CHARS) { cut = true; return false; }
    used += p.text.length; return true;
  });
  const withText = pages.filter(p => p.text);
  const out = { ...base, pages, total, text: withText.map(p => p.text).join('\n\n') };
  if (!withText.length) out.note = kind === 'pdf' ? 'the PDF has no text in it (probably a scan or pictures); open the file to read it' : 'the file has no text in it';
  else if (cut || total > pages.length) out.note = `only the first ${pages.length} of ${total} ${UNITS[kind] || 'parts'} fit`;
  return out;
}
