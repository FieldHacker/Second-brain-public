// Has the Canvas sync lost its sign-in? The sync itself is an upstream service (not in this repo); when a school's
// sign-in runs out it keeps going on the calendar feed and says so in its status file (canvas-status.txt) and in the
// "Sync problem" line of the Canvas Due Soon hub note. Nothing here can sign in again (that takes the user, once), but
// nobody should have to find that line: the PC health panel turns red, every assistant's upcoming call says so, and a
// "renew the Canvas sign-in" item sits on the upcoming list (Today tab, calendar feed) until the sync is signed in again.
//
// Only a school's short label and a fixed sentence ever leave this file: the status text itself is never echoed, so
// nothing that might sit in it (an address with a token, a cookie) reaches a log, a page or an assistant.
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ymd } from './upcoming-core.mjs';

const HOUR = 3600_000;
export const SIGN_IN_ITEM_ID = 'canvas-sign-in';
export const SIGN_IN_HELPER = 'Sign In to Canvas.cmd';
export const HUB_NOTE = join('School', 'Canvas Due Soon.md');

// The words the sync (or Canvas behind it) uses when a sign-in no longer works.
const EXPIRED = /sign[- ]?in\b[^.;\n]{0,40}\b(expired|ran out|needed|required|again)|\b(re-?link|re-?authori[sz]e|log ?in again|sign in again)\b|\bsession (has )?expired\b|\b(token|cookie)s?\b[^.;\n]{0,20}\b(expired|revoked|invalid)\b|\binvalid access token\b|\bunauthori[sz]ed\b|\b401\b/i;
const LABEL = /^\s*([A-Za-z][\w .&-]{0,29}?)\s*:\s+/;

function stat(path) { try { return statSync(path); } catch { return null; } }
function read(path) { try { return readFileSync(path, 'utf8'); } catch { return null; } }

// The school a status line is about ("college: Canvas sign-in expired" -> "college"), or '' when it names none.
function labelOf(line) {
  const m = LABEL.exec(line);
  if (!m) return '';
  const label = m[1].trim();
  return /^(sync problem|error|warning|status|problem|note|details?)$/i.test(label) ? '' : label;
}

// Every sign-in problem a piece of status text reports, as school labels ('' for one that names no school).
export function signInProblems(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    // the hub note's "**Sync problem:** college: ..." and a plain "college: ..." line read the same once the lead is gone
    const line = raw.replace(/\*\*/g, '').replace(/^.*?\bsync problems?\s*:\s*/i, '');
    for (const part of line.split(/;|\s\|\s/)) if (EXPIRED.test(part)) out.push(labelOf(part));
  }
  return out;
}

// Problems an index might carry itself ({ errors: [...] }, { problems: { college: '...' } }, { status: '...' }).
function indexProblems(index) {
  const out = [];
  for (const key of ['errors', 'problems', 'sync_problems', 'status', 'error']) {
    const v = index?.[key];
    if (typeof v === 'string') out.push(...signInProblems(v));
    else if (Array.isArray(v)) for (const s of v) { if (typeof s === 'string') out.push(...signInProblems(s)); }
    else if (v && typeof v === 'object') {
      for (const [school, s] of Object.entries(v)) if (typeof s === 'string' && EXPIRED.test(s)) out.push(/^[A-Za-z][\w .&-]{0,29}$/.test(school) ? school : '');
    }
  }
  return out;
}

// Where the sync's own status might be: beside its index, or in the pipeline folder.
function statusFiles(pipeline, index) {
  const dirs = [...new Set([index && dirname(index), pipeline && join(pipeline, 'canvas'), pipeline].filter(Boolean))];
  return dirs.flatMap(d => [join(d, 'canvas-status.txt'), join(d, 'canvas-status.json')]);
}

// { schools: ['college'], since, message } when the Canvas sync says a sign-in has run out, else null.
// A status older than maxAgeMs, or one the sync has clearly run past (an index written more than two hours after it,
// with the index itself reporting nothing), is old news and doesn't count.
export function canvasSignIn({ pipeline = null, index = null, notes = null, now = Date.now(), maxAgeMs = 24 * HOUR } = {}) {
  const indexPath = index || (pipeline ? join(pipeline, 'canvas', 'canvas-index.json') : null);
  const indexStat = indexPath ? stat(indexPath) : null;
  const found = [];
  let since = null;
  const take = (schools, mtimeMs) => {
    if (!schools.length) return;
    found.push(...schools);
    if (since === null || mtimeMs < since) since = mtimeMs;
  };
  const current = mtimeMs => now - mtimeMs <= maxAgeMs && !(indexStat && indexStat.mtimeMs - mtimeMs > 2 * HOUR);

  if (indexStat && now - indexStat.mtimeMs <= maxAgeMs) {
    try { take(indexProblems(JSON.parse(read(indexPath) || 'null')), indexStat.mtimeMs); } catch {}
  }
  for (const file of statusFiles(pipeline, indexPath)) {
    const st = stat(file);
    if (!st || !st.isFile() || st.size > 256 * 1024 || !current(st.mtimeMs)) continue;
    take(signInProblems(read(file)), st.mtimeMs);
  }
  if (notes) {
    const hub = join(notes, HUB_NOTE), st = stat(hub);
    if (st && st.isFile() && current(st.mtimeMs)) {
      // only the note's opening (the status line sits above its lists), so an assignment titled "Sign in again" can't count
      const top = (read(hub) || '').split(/\n##\s/)[0];
      take(signInProblems(top.split(/\r?\n/).filter(l => /sync problem/i.test(l)).join('\n')), st.mtimeMs);
    }
  }
  if (!found.length) return null;
  const named = [...new Set(found.filter(Boolean))].sort();
  const schools = named.length ? named : ['Canvas'];
  const who = named.length ? `for ${named.join(' and ')} ` : '';
  return {
    schools, since,
    message: `The Canvas sign-in ${who}has expired, so Canvas items stop updating. Double-click ${SIGN_IN_HELPER} on the PC to sign in again.`,
  };
}

// Keep the "renew the Canvas sign-in" reminder on the upcoming list in step with the sync: dated today while the sign-in
// is out (so it never slides into "3 days ago" and drops off), gone once the sync is signed in again. One he marked done
// stays done for that outage: it keeps today's date too, or it would be forgotten as old after a week and asked for again.
// Returns true when the store changed.
export function syncSignInReminder(store, problem, now = new Date()) {
  const at = store.items.findIndex(i => i.id === SIGN_IN_ITEM_ID);
  if (!problem) {
    if (at < 0) return false;
    store.items.splice(at, 1);
    return true;
  }
  const who = problem.schools.filter(s => s !== 'Canvas');
  const title = `Renew the ${who.length ? `${who.join(' and ')} ` : ''}Canvas sign-in (double-click ${SIGN_IN_HELPER} on the PC)`;
  const today = ymd(now);
  if (at >= 0) {
    const it = store.items[at];
    if (it.date === today && it.title === title) return false;
    it.date = today; it.title = title;
    return true;
  }
  store.items.push({ id: SIGN_IN_ITEM_ID, title, kind: 'task', date: today, time: '', course: '', source: 'Canvas sync status',
    via: 'canvas-sync', note: 'Canvas items stop updating until the sync is signed in again.',
    added: now.toISOString(), done: false });
  return true;
}
