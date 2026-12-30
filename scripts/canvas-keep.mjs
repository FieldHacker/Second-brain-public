// The last good look at Canvas. The Canvas sync (upstream, not in this repo) writes canvas-index.json on every run, also when
// it got nowhere: a PC that just woke up without a network leaves an index without courses, a course that broke off halfway
// one without its assignments, and a lapsed sign-in only the due dates of the calendar feed. Read as they are, units would
// lose their order and their teacher's files until the next good run. So what a failed run is missing is filled in from the
// one before, and only a run that says it went well can take something away.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readSaved, saveWhole } from './save-file.mjs';

// { ok, at } of the run that wrote this index, or ok: null when the status is missing or about another run.
export function canvasRun(indexPath, index) {
  let line = ''; try { line = readFileSync(join(dirname(indexPath), 'canvas-status.txt'), 'utf8').split(/\r?\n/)[0]; } catch { /* none */ }
  const m = /^(\S+) ok=(true|false)\b/.exec(line);
  return m && (!index || m[1] === index.synced) ? { ok: m[2] === 'true', at: m[1] } : { ok: null, at: index?.synced || null };
}
export const lastGoodPath = pipeline => join(pipeline, 'canvas-last-good.json');

// The number Canvas gives an assignment. The calendar feed has it only inside the address.
export const assignmentNumber = a => String(a?.id || '').match(/^\d+$/)?.[0] || /(?:[#/]assignment_|\/assignments\/)(\d+)/.exec(String(a?.url || ''))?.[1] || '';
const nameOf = a => String(a?.name || '').toLowerCase();
const size = c => (c?.assignments?.length || 0) + Object.values(c?.units || {}).reduce((n, u) => n + (u?.pages?.length || 0) + (u?.files?.length || 0), 0);

function fillIn(was, now) {
  const assignments = [...(was.assignments || [])];
  for (const a of now.assignments || []) {
    const n = assignmentNumber(a), at = assignments.findIndex(b => (n && assignmentNumber(b) === n) || (!n && nameOf(b) === nameOf(a)));
    if (at < 0) assignments.push(a);
    else if (now.fromFeed) assignments[at] = { ...assignments[at], due: a.due };   // the feed knows nothing of what was handed in
    else assignments[at] = a;
  }
  return { ...was, ...(now.fromFeed ? {} : now), units: !now.fromFeed && size(now) >= size(was) ? now.units : was.units, assignments };
}

// The index to work with: { index, whole }. whole: this run saw everything, so what it doesn't list is gone from Canvas.
export function steadyCanvas(index, { indexPath, keep }) {
  const { ok, at } = canvasRun(indexPath, index), was = readSaved(keep), before = was?.courses && typeof was.courses === 'object' ? was.courses : {};
  const seen = index?.courses && typeof index.courses === 'object' ? index.courses : {};
  let courses = seen;
  if (ok !== true) {
    courses = { ...before };
    for (const [key, c] of Object.entries(seen)) {
      if (!c || typeof c !== 'object') continue;
      const same = courses[key] ? key : c.fromFeed ? Object.keys(courses).find(k => courses[k]?.course === c.course) : null;
      courses[same || key] = same ? fillIn(courses[same], c) : c;
    }
  }
  const next = { good: ok === true ? at : was?.good || null, courses };
  if (JSON.stringify(next) !== JSON.stringify({ good: was?.good || null, courses: before })) saveWhole(keep, JSON.stringify(next));
  return { index: { ...index, courses }, whole: ok === true && Object.keys(seen).length > 0 };
}
