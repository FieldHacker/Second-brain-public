// Every file a teacher posted on Canvas gets a note beside it holding the file's text, so any assistant searching the
// brain finds "physics unit 5 homework" and can read question 5, and the page shows the files with their course.
// The Canvas sync saves files under <course>/Canvas/<unit>/Files/ (or <course>/Canvas/Files/ when no module has
// them); "Unit 5 HW.pdf" gets "Unit 5 HW.pdf.md", with one section per page (## Page 3), slide (## Slide 2, speaker
// notes included), sheet or part. Which files can be read is file-text.mjs's KINDS (PDF, Office, OpenDocument, RTF,
// text, web pages). upcoming.mjs runs this every 15 minutes.
//
// A file whose size and time haven't changed is skipped, unless its note is from before its kind of file could be read
// (an old .ppt, noted as "old"). A note someone edited (its import_hash no longer matches) is
// kept as it is, a note this didn't write is never touched, and nothing is deleted.
//
//   import { writeCanvasFileNotes } from './canvas-files.mjs';
//   const r = await writeCanvasFileNotes('ChatGPT notes');   // { written: [rel paths], same, kept, failed, left }
import { readdirSync, readFileSync, writeFileSync, renameSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { fileText, kindOf, LABELS } from './file-text.mjs';

export const SOURCE = 'canvas-file';
export const TEXT_VERSION = 1;   // raise it when the text comes out better, and every note is written again

// The files in the vault's Canvas folders, with the course (the folder holding Canvas) and the unit (the module
// folder right under Canvas, exactly as the Canvas sync named it; '' for Canvas/Files).
export function canvasFiles(vault) {
  const out = [];
  const list = dir => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
  const skip = e => e.name.startsWith('.') || e.name.startsWith('_') || e.isSymbolicLink();
  const inCanvas = (dir, course, unit) => {
    for (const e of list(dir)) {
      if (skip(e)) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) inCanvas(path, course, unit ?? (e.name === 'Files' ? '' : e.name));
      else if (e.isFile() && !/\.(md|markdown|tmp)$/i.test(e.name) && kindOf(e.name)) {
        out.push({ path, rel: relative(vault, path).split(sep).join('/'), name: e.name, course, unit: unit ?? '' });
      }
    }
  };
  const walk = dir => {
    for (const e of list(dir)) {
      if (skip(e) || !e.isDirectory()) continue;
      if (e.name === 'Canvas') inCanvas(join(dir, e.name), basename(dir), null);
      else walk(join(dir, e.name));
    }
  };
  walk(vault);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

// the same edit check as the Canvas sync: a hash of the note without its own import_hash line
const HASH_LINE = /^import_hash: .*\n/m;
export const hashOf = t => createHash('sha256').update(t.replace(/\r\n?/g, '\n').replace(HASH_LINE, '')).digest('hex').slice(0, 16);
const withHash = t => t.replace(/\n---\n/, `\nimport_hash: ${hashOf(t)}\n---\n`);
const frontOf = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text), fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].replace(/^"(.*)"$/, '$1'); }
  return fm;
};

// what a file's name says it is, in words a search would use
const NAME_WORDS = [[/\bhw\b/i, 'homework'], [/\bws\b/i, 'worksheet'], [/\bfrq'?s?\b/i, 'free response questions'], [/\bmcq?\b/i, 'multiple choice'], [/\bch\.?\s?\d/i, 'chapter'], [/\bppt\b/i, 'slides']];
const nameWords = name => NAME_WORDS.filter(([re, w]) => re.test(name) && !name.toLowerCase().includes(w)).map(([, w]) => w);
const COUNT_WORD = { pdf: 'page', pptx: 'slide', ppt: 'slide', odp: 'slide', xlsx: 'sheet', ods: 'sheet' };
const yaml = s => JSON.stringify(String(s ?? ''));

export function renderFileNote({ name, course, unit, size, modified, result }) {
  const kind = result.kind || kindOf(name) || 'file';
  const count = COUNT_WORD[kind] && result.total ? `${result.total} ${COUNT_WORD[kind]}${result.total === 1 ? '' : 's'}` : '';
  const about = [LABELS[kind] || 'file', count, ...nameWords(name).filter(w => !LABELS[kind]?.includes(w))].filter(Boolean).join(', ');
  const L = [
    '---', `title: ${yaml(name)}`, `source: ${SOURCE}`, 'type: file', `course: ${yaml(course)}`, `unit: ${yaml(unit)}`, `file: ${yaml(name)}`,
    `file_kind: ${kind}`, `file_size: ${size}`, `file_modified: ${modified}`, `pages: ${result.total || 0}`, `text_version: ${TEXT_VERSION}`,
    'tags: [canvas, canvas-file]', '---',
    `# ${name}`, '',
    `The text of ${name} (${about}), a file from Canvas for ${[course, unit].filter(Boolean).join(', ')}. [Open the file](<${name}>) · [[${course} Canvas]]`,
  ];
  if (result.note) L.push('', `_${result.note[0].toUpperCase()}${result.note.slice(1)}._`);
  for (const p of result.pages || []) {
    if (!p.text) continue;
    // in a fence, so the file's own "#" lines, numbered lists and tables stay exactly as they are
    const text = p.text.replace(/^(\s*)(```|~~~)/gm, "$1'''");
    L.push('', `## ${p.label}`, '', '~~~text', text, '~~~');
  }
  return L.join('\n') + '\n';
}

// Write the notes that are missing or out of date. Stops starting new files after budgetMs; the rest wait for the
// next run (left). Returns the vault-relative paths of the notes written.
export async function writeCanvasFileNotes(vault, { log = () => {}, budgetMs = 5 * 60_000, clock = Date.now, read = fileText } = {}) {
  const started = clock(), r = { written: [], same: 0, kept: 0, failed: 0, left: 0 };
  for (const f of canvasFiles(vault)) {
    const notePath = `${f.path}.md`;
    let st;
    try { st = statSync(f.path); } catch { continue; }
    const modified = new Date(st.mtimeMs).toISOString();
    let current = null;
    if (existsSync(notePath)) {
      try { current = readFileSync(notePath, 'utf8'); } catch (e) { r.failed++; log(`${f.rel}.md: ${e.message}`); continue; }
      const fm = frontOf(current);
      if (fm.source !== SOURCE) continue;   // someone else's note with that name
      if (fm.import_hash !== hashOf(current)) { r.kept++; continue; }   // edited by hand: kept
      // file_kind differs when a reader for this kind of file was added since: read the file now, and leave the others alone
      if (fm.file_size === String(st.size) && fm.file_modified === modified && fm.text_version === String(TEXT_VERSION) && fm.file_kind === kindOf(f.name)) { r.same++; continue; }
    }
    if (clock() - started > budgetMs) { r.left++; continue; }
    let result;
    // a file that can't be read gets a note saying why; a failure that isn't the file's (no PDF reader) is tried next run
    try { result = await read(f.path); }
    catch (e) { r.failed++; log(`${f.rel}: ${e.message}`); continue; }
    const text = withHash(renderFileNote({ ...f, size: st.size, modified, result }));
    if (text === current) { r.same++; continue; }
    try {
      writeFileSync(`${notePath}.tmp`, text);
      renameSync(`${notePath}.tmp`, notePath);
      r.written.push(`${f.rel}.md`);
    } catch (e) { r.failed++; log(`${f.rel}.md: ${e.message}`); }
  }
  return r;
}
