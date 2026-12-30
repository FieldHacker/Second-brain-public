// Saving and reading the small files the Second Brain keeps its lists in. The page, the jobs and the assistants all use them
// at once, so nobody may see half a file, and a file that can't be read must never turn into an empty list.
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Windows refuses to replace or read a file while another program holds it (antivirus, a backup, a reader), mostly for a moment.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const nap = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function patiently(step, ms = 2000) {
  for (const end = Date.now() + ms; ; nap(40)) {
    try { return step(); } catch (e) { if (!BUSY.has(e.code) || Date.now() >= end) throw e; }
  }
}

// Takes one file away; one that is already gone is fine. Not rmSync: on Windows, Node 24 ends the whole program with
// 0xC0000409 and not a word when rmSync fails (the file is in use) on a name with a letter Windows' own code page lacks, such
// as an emoji or a Chinese one. try/catch doesn't help there. Use this for anything named after a note or an upload.
export function removeFile(path) {
  try { unlinkSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// Written beside the file and then swapped in: the old one stays until the new one is whole and on the disk.
export function saveWhole(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    const f = openSync(tmp, 'w');
    try { writeFileSync(f, data); fsyncSync(f); } finally { closeSync(f); }
    patiently(() => renameSync(tmp, path));
  } catch (e) { removeFile(tmp); throw e; }
}

// Reads, changes and saves a list as one step. The page, the jobs and every assistant are separate programs, so without this
// two of them saving at the same moment each start from the old list, and one new item is lost. A lock left by a program that
// was cut off counts for ten seconds, and after five seconds of waiting the change goes ahead anyway.
const held = new Set();
export function inTurn(path, step, { wait = 5000, stale = 10000 } = {}) {
  if (!path || held.has(path)) return step();
  const lock = `${path}.saving.lock`;
  let mine = false;
  for (const end = Date.now() + wait; !mine; nap(15)) {
    try { closeSync(openSync(lock, 'wx')); mine = true; break; }
    catch (e) { if (e.code !== 'EEXIST' && !BUSY.has(e.code)) break; }   // no lock possible here; the save itself says why
    try { if (Date.now() - statSync(lock).mtimeMs > stale) removeFile(lock); } catch { /* just let go, or still busy */ }
    if (Date.now() >= end) break;
  }
  held.add(path);
  try { return step(); }
  finally { held.delete(path); if (mine) try { patiently(() => removeFile(lock)); } catch { /* goes stale by itself */ } }
}

// What is saved there, or null when nothing is. A file that stays locked throws, so an empty list isn't saved over a good one.
// A damaged one is kept beside it as "<name>.damaged" before anybody writes over it.
export function readSaved(path) {
  if (!path || !existsSync(path)) return null;
  const text = patiently(() => readFileSync(path, 'utf8'));
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch {
    const kept = `${path}.damaged`;
    try { if (!existsSync(kept) || statSync(kept).mtimeMs < statSync(path).mtimeMs) copyFileSync(path, kept); } catch { /* the list still has to start again */ }
    return null;
  }
}
