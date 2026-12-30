// The text inside old binary Office files (.ppt and .doc, PowerPoint and Word 97 to 2003), read with Node alone.
// file-text.mjs calls this; the new formats (.pptx, .docx) stay there. Nothing is written and nothing in a file is run.
//
//   import { pptPages, docLines, realKind } from './old-office.mjs';
//   pptPages(buf)    // [{ label: 'Slide 1', text: 'Torque\nτ = r × F\n\nSpeaker notes:\n…' }, …]
//   docLines(buf)    // ['1. Find the torque.', 'Quantity | Units', …], list numbers written in like the .docx reader
//
// Both formats are a small file system in one file (a "compound file") holding named streams. The layouts come from
// Microsoft's open specifications: MS-CFB (the container), MS-PPT and MS-DOC. Section names from those are in the
// comments, so a strange number here can be looked up there.
//
// The bytes come from someone else's file, so every offset is checked and every chain has a limit: a damaged file gives
// an error or less text, never a hang.

// ---- which reader a file really needs ----
// Programs often save something else under an old name ("notes.doc" that is really a .docx, RTF or a web page), and Word
// opens it anyway. The first bytes tell. Returns a file-text.mjs kind: 'doc' or 'ppt' when it really is an old file.
export function realKind(buf, kind) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0 && buf.readUInt32BE(4) === 0xa1b11ae1) return kind;
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return kind === 'ppt' ? 'pptx' : 'docx';
  const head = buf.toString('latin1', 0, 512).replace(/^\xef\xbb\xbf/, '').trimStart();
  if (head.startsWith('{\\rtf')) return 'rtf';
  if (/^(<!doctype html|<html)/i.test(head)) return 'html';
  return kind;
}

// ---- the container (MS-CFB) ----
// The file is cut into sectors. A table (the FAT) says which sector follows each one; streams under 4 KB live in
// 64-byte pieces inside one bigger stream, with a table of their own (the mini FAT).
const LAST_REAL = 0xfffffff9;   // sector numbers above this are markers: free, end of chain, part of the FAT
export function openCompound(buf) {
  if (buf.length < 512 || buf.readUInt32BE(0) !== 0xd0cf11e0) throw new Error("it isn't an old Office file");
  const shift = buf.readUInt16LE(30), size = 1 << shift;
  if (shift !== 9 && shift !== 12) throw new Error('the file is damaged');
  const max = Math.ceil(buf.length / size);   // no chain can be longer than the file
  const sector = n => buf.subarray((n + 1) * size, (n + 2) * size);
  // the FAT's own sectors: the first 109 are listed in the header, the rest in a chain of their own (the DIFAT)
  const fatSectors = [];
  for (let i = 0; i < 109; i++) fatSectors.push(buf.readUInt32LE(76 + i * 4));
  for (let next = buf.readUInt32LE(68), k = 0; next <= LAST_REAL && k < max; k++) {
    const s = sector(next);
    if (s.length < size) break;
    for (let i = 0; i < size - 4; i += 4) fatSectors.push(s.readUInt32LE(i));
    next = s.readUInt32LE(size - 4);
  }
  const fat = [];
  for (const n of fatSectors) {
    if (n > LAST_REAL || fat.length >= max) continue;
    const s = sector(n);
    for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readUInt32LE(i));
  }
  const chain = first => {
    const out = [];
    for (let n = first; n <= LAST_REAL && n < max && out.length < max; n = fat[n] ?? 0xffffffff) out.push(sector(n));
    return Buffer.concat(out);
  };
  // the directory: 128 bytes per stream or folder, linked as trees (left and right are siblings, child is inside)
  const dir = chain(buf.readUInt32LE(48));
  const entry = i => {
    const at = i * 128;
    if (i > LAST_REAL || at + 128 > dir.length) return null;
    const len = Math.min(64, dir.readUInt16LE(at + 64));
    return { name: dir.toString('utf16le', at, at + Math.max(0, len - 2)), type: dir[at + 66], left: dir.readUInt32LE(at + 68), right: dir.readUInt32LE(at + 72),
      child: dir.readUInt32LE(at + 76), start: dir.readUInt32LE(at + 116), size: dir.readUInt32LE(at + 120) };
  };
  const root = entry(0);
  if (!root) throw new Error('the file is damaged');
  const streams = new Map(), seen = new Set([0]), todo = [[root.child, '']];
  while (todo.length) {
    const [i, path] = todo.pop();
    if (seen.has(i)) continue;
    seen.add(i);
    const e = entry(i);
    if (!e) continue;
    todo.push([e.left, path], [e.right, path]);
    if (e.type === 1) todo.push([e.child, `${path}${e.name}/`]);
    else if (e.type === 2) streams.set((path + e.name).toLowerCase(), e);   // names ignore case
  }
  const miniFat = chain(buf.readUInt32LE(60)), small = chain(root.start), limit = buf.readUInt32LE(56);
  const read = name => {
    const e = streams.get(name.toLowerCase());
    if (!e) return null;
    if (e.size >= limit) return chain(e.start).subarray(0, e.size);
    const out = [];
    for (let n = e.start; n * 4 + 4 <= miniFat.length && out.length * 64 < e.size; n = miniFat.readUInt32LE(n * 4)) out.push(small.subarray(n * 64, n * 64 + 64));
    return Buffer.concat(out).subarray(0, e.size);
  };
  return { has: name => streams.has(name.toLowerCase()), read };
}

// ---- characters ----
// 8-bit text in Word is Windows-1252. (In PowerPoint it's the low half of Unicode, so latin1 is right there.)
const cp1252 = new TextDecoder('windows-1252');
// The Symbol font has its own alphabet: "q" drawn in Symbol is θ. Files mark those characters as U+F000 plus the code,
// or as an ordinary letter with the font set to Symbol. Greek and the common math signs are written as what they show.
const SYMBOL = new Map([
  ...[...'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ'].map((c, i) => [0x41 + i, c]),
  ...[...'αβχδεφγηιϕκλμνοπθρστυϖωξψζ'].map((c, i) => [0x61 + i, c]),
  ...Object.entries({ 22: '∀', 24: '∃', 27: '∋', '2a': '∗', '2d': '−', 40: '≅', '5c': '∴', '5e': '⊥', '7e': '∼', a2: '′', a3: '≤', a4: '⁄', a5: '∞', ab: '↔', ac: '←', ad: '↑',
    ae: '→', af: '↓', b0: '°', b1: '±', b2: '″', b3: '≥', b4: '×', b5: '∝', b6: '∂', b7: '•', b8: '÷', b9: '≠', ba: '≡', bb: '≈', bc: '…', c5: '⊕', c6: '∅', c7: '∩', c8: '∪',
    ce: '∈', cf: '∉', d0: '∠', d1: '∇', d5: '∏', d6: '√', d7: '⋅', db: '⇔', dc: '⇐', dd: '⇑', de: '⇒', df: '⇓', e5: '∑', f2: '∫' }).map(([k, c]) => [parseInt(k, 16), c]),
]);
// Wingdings is pictures. PowerPoint turns a typed "-->" into its arrow, which is stored as the letter "à".
const WINGDINGS = new Map([[0xdf, '←'], [0xe0, '→'], [0xe1, '↑'], [0xe2, '↓'], [0xe7, '←'], [0xe8, '→'], [0xe9, '↑'], [0xea, '↓'], [0xf0, '⇨'], [0xf3, '⇔'], [0xfb, '✗'], [0xfc, '✓'],
  [0x6c, '•'], [0x6e, '■'], [0x6f, '□'], [0xa7, '▪'], [0xa8, '□'], [0xfd, '☒'], [0xfe, '☑'], [0x4a, '☺'], [0x4c, '☹']]);
// One character as its font shows it. `font` is the font's name, or '' when it isn't known.
function shown(code, font = '') {
  const special = code >= 0xf020 && code <= 0xf0ff, low = special ? code - 0xf000 : code;
  if (/^wingdings$/i.test(font) && (special || code < 0x100)) return WINGDINGS.get(low) ?? (special ? '' : String.fromCharCode(code));
  if (special || (/^symbol$/i.test(font) && code < 0x100)) return SYMBOL.get(low) ?? (low < 0x7f ? String.fromCharCode(low) : '');
  return String.fromCharCode(code);
}

// ================================================================ PowerPoint (MS-PPT)
// The "PowerPoint Document" stream is a list of records: 8 bytes of header (version and instance, type, length), then
// data, or more records when the version is 15. Saving appends: the newest "user edit" says where the live parts are.
const P = { Document: 0x3e8, Slide: 0x3ee, SlideAtom: 0x3ef, Notes: 0x3f0, NotesAtom: 0x3f1, SlidePersist: 0x3f3, FontEntity: 0xfb7, OutlineRef: 0xf9e, TextHeader: 0xf9f,
  Chars: 0xfa0, Style: 0xfa1, Bytes: 0xfa8, SlideList: 0xff0, UserEdit: 0xff5, PersistDir: 0x1772,
  SlideNumber: 0xfd8, DateTime: 0xff7, GenericDate: 0xff8, Header: 0xff9, Footer: 0xffa, RtfDate: 0x1015, Options: 0xf00b };
const MAX_DEPTH = 40;

function* records(buf, start = 0, end = buf.length) {
  for (let p = start; p + 8 <= end;) {
    const head = buf.readUInt16LE(p), type = buf.readUInt16LE(p + 2), len = buf.readUInt32LE(p + 4), at = p + 8;
    const stop = Math.min(end, at + len);
    yield { type, instance: head >> 4, group: (head & 15) === 15, at, end: stop, len: stop - at };
    p = stop;
  }
}
const inside = (buf, r) => records(buf, r.at, r.end);
function* deep(buf, r, depth = 0) {   // every record under r, in file order
  for (const c of inside(buf, r)) { yield c; if (c.group && depth < MAX_DEPTH) yield* deep(buf, c, depth + 1); }
}

// Where each live part is: id -> offset. The newest edit is read first and wins.
function pptParts(cur, doc) {
  if (cur.length < 20) throw new Error('the file is damaged');
  if (cur.readUInt32LE(12) === 0xf3d1c4df) throw new Error('the file has a password');
  const offsets = new Map();
  let documentId = null;
  for (let at = cur.readUInt32LE(16), seen = new Set(); at + 28 <= doc.length && !seen.has(at);) {
    seen.add(at);
    if (doc.readUInt16LE(at + 2) !== P.UserEdit) break;
    if (doc.readUInt32LE(at + 4) >= 32 && at + 40 <= doc.length && doc.readUInt32LE(at + 36)) throw new Error('the file has a password');   // encryptSessionPersistIdRef
    documentId ??= doc.readUInt32LE(at + 24);
    const dir = doc.readUInt32LE(at + 20);
    if (dir + 8 <= doc.length && doc.readUInt16LE(dir + 2) === P.PersistDir) {
      const end = Math.min(doc.length, dir + 8 + doc.readUInt32LE(dir + 4));
      for (let p = dir + 8; p + 4 <= end;) {
        const v = doc.readUInt32LE(p), first = v & 0xfffff, count = v >>> 20;   // a run of ids, then an offset for each
        p += 4;
        for (let k = 0; k < count && p + 4 <= end; k++, p += 4) if (!offsets.has(first + k)) offsets.set(first + k, doc.readUInt32LE(p));
      }
    }
    const before = doc.readUInt32LE(at + 16);
    if (!before) break;
    at = before;
  }
  const part = id => { const at = offsets.get(id); return at == null || at + 8 > doc.length ? null : records(doc, at).next().value || null; };
  return { part, document: part(documentId) };
}

// The font of each stretch of a text (StyleTextPropAtom), needed only to read Symbol and Wingdings characters right.
// Paragraph formats come first, then character formats. A mask says which fields follow, so all of them are stepped over.
function fontRuns(buf, r, length) {
  const runs = [];
  let p = r.at;
  const u16 = () => { p += 2; if (p > r.end) throw new RangeError('short'); return buf.readUInt16LE(p - 2); };
  const u32 = () => { p += 4; if (p > r.end) throw new RangeError('short'); return buf.readUInt32LE(p - 4); };
  try {
    for (let done = 0; done < length + 1;) {   // the count includes one paragraph end the text itself leaves out
      const n = u32(); if (!n) break; done += n;
      u16();   // indent level
      const m = u32();
      if (m & 0xf) u16();                                                 // bullet flags
      for (const bit of [0x80, 0x10, 0x40]) if (m & bit) u16();           // bullet character, font, size
      if (m & 0x20) u32();                                                // bullet color
      for (const bit of [0x800, 0x1000, 0x2000, 0x4000, 0x100, 0x400, 0x8000]) if (m & bit) u16();   // alignment, spacing, indents
      if (m & 0x100000) p += u16() * 4;                                   // tab stops
      if (m & 0x10000) u16();                                             // font alignment
      if (m & 0xe0000) u16();                                             // wrapping
      if (m & 0x200000) u16();                                            // text direction
    }
    for (let done = 0; done < length + 1;) {
      const n = u32(); if (!n) break;
      const m = u32(), run = { from: done, to: done += n, font: null, symbol: null };
      if (m & 0xffff) u16();                                              // bold, italic and the like
      if (m & 0x10000) run.font = u16();                                  // typeface
      if (m & 0x200000) u16();                                            // old East Asian typeface
      if (m & 0x400000) u16();                                            // ANSI typeface
      if (m & 0x800000) run.symbol = u16();                               // symbol typeface
      if (m & 0x20000) u16();                                             // size
      if (m & 0x40000) u32();                                             // color
      if (m & 0x80000) u16();                                             // position (super- and subscript)
      runs.push(run);
    }
  } catch { /* a short or odd style record: the fonts read so far are used */ }
  return runs;
}

// The texts among some records: a header, the characters, then what belongs to them. A box that only holds the slide
// number, the date or a footer is stored as "*" with a mark after it: that mark is dropped, real words are kept.
function pptTexts(buf, list, fonts) {
  const out = [];
  let cur = null;
  for (const r of list) {
    if (r.type === P.TextHeader) out.push(cur = { text: '', codes: '' });
    else if (r.type === P.Chars || r.type === P.Bytes) {
      if (!cur || cur.codes) out.push(cur = { text: '', codes: '' });
      cur.codes = r.type === P.Chars ? buf.toString('utf16le', r.at, r.end - (r.len % 2)) : buf.toString('latin1', r.at, r.end);
      cur.text = Array.from({ length: cur.codes.length }, (_, i) => shown(cur.codes.charCodeAt(i))).join('');
    } else if (r.type === P.Style && cur?.codes) {
      const runs = fontRuns(buf, r, cur.codes.length);
      if (!runs.some(x => x.font != null || x.symbol != null)) continue;
      let k = 0, text = '';
      for (let i = 0; i < cur.codes.length; i++) {
        while (k < runs.length && runs[k].to <= i) k++;
        // A stretch can have a symbol font beside its ordinary one. It draws the U+F0xx characters, and the arrows
        // PowerPoint makes from "-->": a stretch of its own holding only "à", with Wingdings beside. Other letters stay
        // in the ordinary font, so a French "à la carte" isn't turned into arrows.
        const run = runs[k], code = cur.codes.charCodeAt(i), font = fonts[run?.font], beside = fonts[run?.symbol];
        const arrow = /^wingdings$/i.test(beside) && /^\s*[ßàçèáâéê]\s*$/.test(cur.codes.slice(run.from, run.to));
        text += shown(code, beside && (code >= 0xf000 || arrow) ? beside : font);
      }
      cur.text = text;
    } else if (cur && [P.SlideNumber, P.DateTime, P.GenericDate, P.Header, P.Footer, P.RtfDate].includes(r.type) && r.len >= 4) {
      const at = buf.readInt32LE(r.at);
      if (cur.text[at] === '*') cur.text = `${cur.text.slice(0, at)}\0${cur.text.slice(at + 1)}`;   // same length, so the next mark still fits
    }
  }
  return out.map(t => t.text.replaceAll('\0', ''));
}

// WordArt keeps its words in the shape's options (property 192), not in a text box.
function wordArt(buf, r) {
  let data = r.at + r.instance * 6;
  for (let i = 0; i < r.instance && r.at + i * 6 + 6 <= r.end; i++) {
    const id = buf.readUInt16LE(r.at + i * 6), value = buf.readUInt32LE(r.at + i * 6 + 2);
    if (!(id & 0x8000)) continue;   // the value itself, with no data after the list
    if ((id & 0x3fff) === 192) return buf.toString('utf16le', data, Math.min(r.end, data + value - (value % 2))).replace(/\0+$/, '');
    data += value;
  }
  return '';
}

const pptLines = texts => texts.flatMap(t => t.split(/[\r\n]/)).map(l => l.replace(/\x0b/g, '\n').trim()).filter(Boolean);

export function pptPages(buf) {
  const file = openCompound(buf);
  // a file saved for both PowerPoint 95 and 97 holds the 97 version in a folder of its own
  const at = file.has('PP97_DUALSTORAGE/PowerPoint Document') ? 'PP97_DUALSTORAGE/' : '';
  if (file.has('EncryptedSummary') || file.has('EncryptedPackage')) throw new Error('the file has a password');
  const doc = file.read(`${at}PowerPoint Document`), cur = file.read(`${at}Current User`);
  if (!doc || !cur) throw new Error(file.has('PP40') ? 'it was saved by PowerPoint 95 or older' : 'it has no slides in it');
  const { part, document } = pptParts(cur, doc);
  if (!document || document.type !== P.Document) throw new Error('it was saved by PowerPoint 95 or older, or is damaged');

  const fonts = [], lists = [];
  for (const r of deep(doc, document)) {
    if (r.type === P.FontEntity) fonts[r.instance] = doc.toString('utf16le', r.at, Math.min(r.end, r.at + 64)).split('\0')[0];
    else if (r.type === P.SlideList) lists.push(r);
  }
  // A slide list (instance 0 the slides, 2 their notes) has one persist record per slide, in the order shown, followed
  // by the title and body text; the slide's own part holds every other box, and points back here for those two.
  const slidesOf = instance => {
    const out = [];
    for (const l of lists.filter(x => x.instance === instance)) {
      for (const r of inside(doc, l)) {
        if (r.type === P.SlidePersist && r.len >= 16) out.push({ ref: doc.readUInt32LE(r.at), id: doc.readUInt32LE(r.at + 12), records: [] });
        else out.at(-1)?.records.push(r);
      }
    }
    return out;
  };
  // the text of a slide or notes part, box by box
  const textsOf = (s, container) => {
    const outline = pptTexts(doc, s.records, fonts), used = new Set(), texts = [];
    const box = [];
    const flush = () => { if (box.length) texts.push(...pptTexts(doc, box.splice(0), fonts)); };
    for (const r of container ? deep(doc, container) : []) {
      if (r.type === P.OutlineRef && r.len >= 4) { flush(); const i = doc.readInt32LE(r.at); if (outline[i] != null && !used.has(i)) { used.add(i); texts.push(outline[i]); } }
      else if (r.type === P.Options && (r.instance > 0)) { flush(); const w = wordArt(doc, r); if (w) texts.push(w); }
      else if (r.group || r.type === P.TextHeader) { flush(); if (!r.group) box.push(r); }
      else box.push(r);
    }
    flush();
    // text no box points at (older files keep the title and body only in the list) goes first
    return [...outline.filter((_, i) => !used.has(i)), ...texts];
  };
  const notes = new Map(slidesOf(2).map(n => [n.id, n]));
  return slidesOf(0).map((s, i) => {
    const slide = part(s.ref), ok = slide?.type === P.Slide ? slide : null;
    const text = pptLines(textsOf(s, ok));
    const atom = ok && [...inside(doc, ok)].find(r => r.type === P.SlideAtom && r.len >= 20);
    const n = atom && notes.get(doc.readUInt32LE(atom.at + 16)), page = n && part(n.ref);
    // the notes page can also hold the slide's number: keep only real words, as the .pptx reader does
    const said = n ? pptLines(textsOf(n, page?.type === P.Notes ? page : null)).filter(l => !/^\d+$/.test(l)) : [];
    return { label: `Slide ${i + 1}`, text: [...text, ...(said.length ? ['', 'Speaker notes:', ...said] : [])].join('\n').trim() };
  });
}

// ================================================================ Word (MS-DOC)
// The text is in "pieces" of the WordDocument stream (the piece table, in the 0Table or 1Table stream, says where and
// whether a piece is 8 or 16 bits a character). Formats sit in 512-byte pages (FKPs) found by position in the stream.
const u16 = (b, p) => p >= 0 && p + 2 <= b.length ? b.readUInt16LE(p) : 0;
const u32 = (b, p) => p >= 0 && p + 4 <= b.length ? b.readUInt32LE(p) : 0;
const i32 = (b, p) => u32(b, p) | 0;

// A list of format changes ("sprms"): each has a 2-byte code whose top 3 bits give the size of its value.
function sprms(buf, at, end) {
  const out = new Map();
  end = Math.min(end, buf.length);
  for (let p = at; p + 2 < end;) {
    const op = buf.readUInt16LE(p);
    p += 2;
    let size = [1, 1, 2, 4, 2, 2, 0, 3][op >> 13];
    if (op >> 13 === 6) {
      if (op === 0xd608) { size = u16(buf, p) + 1; }   // a table's columns: a 2-byte size
      else if (op === 0xc615 && buf[p] === 255) { const del = buf[p + 1]; size = 3 + del * 4 + (buf[p + 2 + del * 4] || 0) * 3; }   // many tab stops
      else { size = buf[p] + 1; }
    }
    if (p + size > end) break;
    out.set(op, p);   // where the value is; the last one wins
    p += size;
  }
  return out;
}
const S = { ilvl: 0x260a, ilfo: 0x460b, inTable: 0x2416, rowEnd: 0x2417, innerRow: 0x244c, depth: 0x6649, deleted: 0x0800, font: 0x4a4f, symbol: 0x6a09 };

// The formats of paragraphs (papx) or characters (chpx) by position: a finder for "what holds at this byte".
function formats(main, table, fc, lcb, papx) {
  const n = Math.max(0, Math.floor((Math.min(lcb, table.length - fc) - 4) / 8)), pages = new Map();
  const starts = Array.from({ length: n + 1 }, (_, i) => u32(table, fc + i * 4));
  const load = i => {
    const base = (u32(table, fc + (n + 1) * 4 + i * 4) & 0x3fffff) * 512, runs = [];
    if (base + 512 > main.length) return runs;
    const count = main[base + 511], slot = papx ? 13 : 1;
    if ((count + 1) * 4 + count * slot > 511) return runs;
    for (let k = 0; k < count; k++) {
      let p = main[base + (count + 1) * 4 + k * slot] * 2;
      const run = { from: u32(main, base + k * 4), to: u32(main, base + k * 4 + 4), style: 0, sprms: null };
      if (p) {
        p += base;
        const cb = main[p];
        // papx: a size in 2-byte units (0 means the next byte has it), a style number, then the changes
        const at = papx ? (cb ? p + 1 : p + 2) : p + 1, end = papx ? (cb ? at + cb * 2 - 1 : at + main[p + 1] * 2) : at + cb;
        if (papx) run.style = u16(main, at);
        run.sprms = sprms(main, papx ? at + 2 : at, Math.min(end, base + 511));
      }
      runs.push(run);
    }
    return runs;
  };
  const upper = (list, at, get) => { let lo = 0, hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (get(list[mid]) <= at) lo = mid + 1; else hi = mid; } return lo - 1; };
  return pos => {
    const i = upper(starts, pos, x => x);
    if (i < 0 || i >= n) return null;
    if (!pages.has(i)) pages.set(i, load(i));
    const runs = pages.get(i), r = runs[upper(runs, pos, x => x.from)];
    return r && pos < r.to ? r : null;
  };
}

// Paragraph styles that carry list numbering ("Heading 1" numbered I, II, III): style -> { ilfo, ilvl }
function docStyles(table, fc, lcb) {
  const end = Math.min(table.length, fc + lcb), styles = [];
  if (lcb < 6) return () => ({});
  const size = u16(table, fc + 4);   // of the fixed part of each style
  for (let p = fc + 2 + u16(table, fc), i = 0; p + 2 <= end && i < 4096; i++) {
    const len = u16(table, p), at = p + 2, stop = Math.min(end, at + len);
    p = at + len;
    if (!len || (u16(table, at + 2) & 15) !== 1) continue;   // empty, or not a paragraph style
    let x = at + size;
    x += 2 + u16(table, x) * 2 + 2;                          // its name
    const cb = u16(table, x), found = sprms(table, x + 4, Math.min(stop, x + 2 + cb));
    styles[i] = { base: u16(table, at + 2) >> 4, ilfo: found.has(S.ilfo) ? u16(table, found.get(S.ilfo)) : null, ilvl: found.has(S.ilvl) ? table[found.get(S.ilvl)] : null };
  }
  return id => {
    let ilfo = null, ilvl = null;
    for (let k = 0; styles[id] && k < 20; k++, id = styles[id].base) { ilfo ??= styles[id].ilfo; ilvl ??= styles[id].ilvl; }
    return { ilfo, ilvl };
  };
}

// Automatic list numbers are rules, not text (as in .docx): read each list's levels, then count the paragraphs.
const ALPHA = n => String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);   // Word goes z, aa, bb
const ROMAN = n => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  .reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');
function numberAs(n, nfc) {
  if (n < 1 || n > 9999) return String(n);
  switch (nfc) {
    case 1: return ROMAN(n).toUpperCase();
    case 2: return ROMAN(n);
    case 3: return ALPHA(n).toUpperCase();
    case 4: return ALPHA(n);
    case 5: return n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    case 22: return String(n).padStart(2, '0');
    default: return String(n);
  }
}
function docNumbering(table, lst, lstLen, lfo, lfoLen) {
  const lists = new Map(), uses = [], counters = new Map(), started = new Set();
  // one level: 28 bytes, two sets of changes, then its text, where a character 0 to 8 stands for that level's number
  const level = p => {
    const x = p + 28 + (table[p + 25] || 0) + (table[p + 24] || 0), n = u16(table, x);
    return { start: i32(table, p), nfc: table[p + 4], text: table.toString('utf16le', x + 2, x + 2 + n * 2), end: x + 2 + n * 2 };
  };
  if (lstLen >= 2) {
    const count = Math.min(u16(table, lst), 4096);
    let p = lst + lstLen;   // the levels of every list follow the list of lists
    for (let i = 0; i < count && p < table.length; i++) {
      const at = lst + 2 + i * 28, levels = [];
      for (let k = 0; k < (table[at + 26] & 1 ? 1 : 9) && p + 28 <= table.length; k++) { const l = level(p); levels.push(l); p = l.end; }
      lists.set(u32(table, at), levels);
    }
  }
  if (lfoLen >= 4) {
    const count = Math.min(u32(table, lfo), 4096);
    let p = lfo + 4 + count * 16;
    for (let i = 0; i < count && lfo + 4 + i * 16 + 16 <= table.length; i++) {
      const at = lfo + 4 + i * 16, use = { list: u32(table, at), starts: {}, levels: {} };
      p += 4;
      for (let k = 0; k < Math.min(table[at + 12], 9) && p + 8 <= table.length; k++) {   // this use starts over, or looks different
        const flags = u32(table, p + 4), lvl = flags & 15;
        if (flags & 16) use.starts[lvl] = i32(table, p);
        p += 8;
        if (flags & 32) { const l = level(p); use.levels[lvl] = l; if (flags & 16) use.starts[lvl] = l.start; p = l.end; }
      }
      uses.push(use);
    }
  }
  return (ilfo, ilvl) => {
    const use = ilfo > 0 && ilfo <= uses.length ? uses[ilfo - 1] : null, base = use && lists.get(use.list);
    if (!base || ilvl > 8) return '';
    const def = k => use.levels[k] || base[k], start = k => use.starts[k] ?? def(k)?.start ?? 1;
    let c = counters.get(use.list);
    if (!c) counters.set(use.list, c = []);
    // a use with its own start number begins again there, once
    for (const k of Object.keys(use.starts)) { const key = `${ilfo} ${k}`; if (Number(k) <= ilvl && !started.has(key)) { started.add(key); c.length = Math.min(c.length, Number(k)); } }
    for (let k = 0; k < ilvl; k++) c[k] ??= start(k);
    c[ilvl] = c[ilvl] == null ? start(ilvl) : c[ilvl] + 1;
    c.length = ilvl + 1;
    const l = def(ilvl);
    if (!l || l.nfc === 255) return '';
    if (l.nfc === 23) return '-';
    return [...l.text].map(ch => { const k = ch.charCodeAt(0); return k <= 8 ? numberAs(c[k] ?? start(k), def(k)?.nfc) : ch; }).join('').trim();
  };
}

// The names of the document's fonts, by number: each has 39 bytes about it, then its name.
function docFonts(table, fc, lcb) {
  const out = [], end = Math.min(table.length, fc + lcb);
  for (let p = fc + 4; p < end; p += table[p] + 1) out.push(table.toString('utf16le', p + 40, Math.max(p + 40, Math.min(end, p + 1 + table[p]))).split('\0')[0]);
  return out;
}

export function docLines(buf) {
  const file = openCompound(buf), main = file.read('WordDocument');
  if (!main || main.length < 0x60) throw new Error(file.has('EncryptedPackage') ? 'the file has a password' : 'it has no document in it');
  const version = main.readUInt16LE(2), flags = main.readUInt16LE(10);
  if (flags & 0x100) throw new Error('the file has a password');
  // Word 6 and 95: one plain stretch of 8-bit text, with formats this doesn't read. A "fast saved" one is in pieces whose
  // text came out garbled in tests, so it says it can't be read instead.
  const early = version < 0xc1;
  if (early && flags & 4) throw new Error('it was saved by Word 95 or older');
  const table = early ? Buffer.alloc(0) : file.read(flags & 0x200 ? '1Table' : '0Table') || file.read(flags & 0x200 ? '0Table' : '1Table') || Buffer.alloc(0);
  const count = early ? i32(main, 0x34) : i32(main, 0x4c);   // characters in the body; footnotes, headers and comments follow it
  const spot = i => [u32(main, 0x9a + i * 8), u32(main, 0x9e + i * 8)];   // [where, how long] of a table, by its place in the header

  const pieces = [];   // { cp: first character, end, at: first byte, wide: 2 bytes a character }
  if (early) pieces.push({ cp: 0, end: count, at: u32(main, 0x18), wide: false });
  else {
    const [fc, lcb] = spot(33), end = Math.min(table.length, fc + lcb);
    for (let p = fc; p < end;) {
      if (table[p] === 1) { p += 3 + u16(table, p + 1); continue; }   // changes kept aside by a fast save
      if (table[p] !== 2) break;
      const n = Math.floor((Math.min(u32(table, p + 1), end - p - 5) - 4) / 12), at = p + 5;
      for (let i = 0; i < n; i++) {
        const pos = u32(table, at + (n + 1) * 4 + i * 8 + 2), wide = !(pos & 0x40000000);
        pieces.push({ cp: u32(table, at + i * 4), end: u32(table, at + i * 4 + 4), at: wide ? pos & 0x3fffffff : (pos & 0x3fffffff) >>> 1, wide });
      }
      break;
    }
  }
  if (!pieces.length) throw new Error('the file is damaged');
  const paraAt = early ? () => null : formats(main, table, ...spot(13), true), charAt = early ? () => null : formats(main, table, ...spot(12), false);
  const styleOf = early ? () => ({}) : docStyles(table, ...spot(1)), number = early ? () => '' : docNumbering(table, ...spot(73), ...spot(74));
  const fonts = early ? [] : docFonts(table, ...spot(15));

  // Walk the characters. Marks below 32 are Word's own: 13 ends a paragraph, 7 a table cell or row, 19 to 21 a field.
  const lines = [], fields = [], row = [], cell = [];
  let text = '', left = count;
  const hidden = () => fields.some(f => !f.result);   // a field's code ("PAGE", "HYPERLINK …") isn't text, its result is
  const finish = pos => {   // a paragraph, with its list number
    const f = paraAt(pos), st = styleOf(f?.style ?? 0), v = (op, wide) => { const p = f?.sprms?.get(op); return p == null ? null : wide ? u16(main, p) : main[p]; };
    const ilfo = v(S.ilfo, true) ?? st.ilfo ?? 0, ilvl = v(S.ilvl) ?? st.ilvl ?? 0;
    const n = text.trim() ? number(ilfo, ilvl) : '';
    const line = (n ? `${'  '.repeat(Math.min(ilvl, 4))}${n} ` : '') + text.replace(/[ \t]+$/, '');
    text = '';
    const depth = f?.sprms?.has(S.depth) ? u32(main, f.sprms.get(S.depth)) : v(S.inTable) ? 1 : 0;
    return { line, depth, rowEnd: !!v(S.rowEnd), known: !!f, innerRow: !!v(S.innerRow) };
  };
  const endCell = line => { cell.push(line.trim()); row.push(cell.splice(0).filter(Boolean).join(' ')); };
  const endRow = () => { cell.length = 0; lines.push(row.splice(0).filter(Boolean).join(' | ')); };
  for (const piece of pieces) {
    const n = Math.min(piece.end - piece.cp, left, Math.floor((main.length - piece.at) / (piece.wide ? 2 : 1)));
    if (!(n > 0)) continue;
    left -= n;
    const raw = main.subarray(piece.at, piece.at + n * (piece.wide ? 2 : 1)), chars = piece.wide ? raw.toString('utf16le') : cp1252.decode(raw);
    let run = null;
    for (let i = 0; i < chars.length; i++) {
      const code = chars.charCodeAt(i), pos = piece.at + (piece.wide ? i * 2 : i);
      if (!run || pos >= run.to || pos < run.from) {
        const f = charAt(pos), has = op => f?.sprms?.has(op) && main[f.sprms.get(op)];
        run = f ? { from: f.from, to: f.to, deleted: has(S.deleted) === 1, symbol: f.sprms?.get(S.symbol), font: f.sprms?.has(S.font) ? fonts[u16(main, f.sprms.get(S.font))] : '' } : { from: pos, to: pos + 1 };
      }
      if (code === 19) { fields.push({ result: false }); continue; }
      if (code === 20) { if (fields.length) fields.at(-1).result = true; continue; }
      if (code === 21) { fields.pop(); continue; }
      if (code === 13 || code === 12) {
        if (run.deleted && code === 13) { continue; }   // a deleted paragraph end joins two paragraphs
        const p = finish(pos);
        if (p.depth > 1 && p.innerRow) { if (cell.length) cell.push('/'); }             // a table inside a cell: its rows
        else if (p.depth > 0) { if (p.line.trim()) cell.push(p.line.trim()); }          // one more paragraph in this cell
        else { if (row.length || cell.length) endRow(); lines.push(p.line); }
        continue;
      }
      if (code === 7) {
        const p = finish(pos);
        // without formats, a row ends where a cell mark has nothing at all before it
        if (p.known ? p.rowEnd : !p.line && !cell.length && row.length) endRow();
        else endCell(p.line);
        continue;
      }
      if (hidden() || run.deleted) continue;
      if (run.symbol != null) { text += shown(u16(main, run.symbol + 2), fonts[u16(main, run.symbol)]); continue; }   // Insert > Symbol: the text only holds "("
      if (code >= 32) text += code >= 0xf020 && code <= 0xf0ff ? shown(code, run.font) : code === 0xa0 ? ' ' : chars[i];
      else if (code === 9) text += '\t';
      else if (code === 11 || code === 14) text += '\n';   // a line or column break
      else if (code === 30) text += '-';                    // a hyphen that doesn't break
      // everything else marks a picture, a footnote or a comment
    }
  }
  if (row.length || cell.length) endRow();
  if (text) lines.push(finish(-1).line);
  return lines;
}
