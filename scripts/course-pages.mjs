// Course front pages: one generated note per course (School/<Subject>/<Year>/<Course>/<Course>.md) with what's
// coming up, the latest notes and the units, plus School/Courses.md, which lists this year's courses first so
// the year folders never have to be opened. Rewritten by upcoming.mjs every half hour, only when something changed.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ymd, daysUntil, whenLabel } from './upcoming-core.mjs';
import { planCourse, writeUnitPages, unitPath, UNIT_SOURCE } from './unit-pages.mjs';

export const PAGE_SOURCE = 'course-page';
const SKIP_SUBJECTS = /^(other)$/i;
const RECENT = 10, PER_UNIT = 6;

const fmOf = text => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); const fm = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const k = /^(\w+):\s*(.*)$/.exec(line); if (k) fm[k[1]] = k[2].replace(/^"(.*)"$/, '$1'); }
  return fm;
};
const dirs = p => { try { return readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory() && !/^[._]/.test(e.name)).map(e => e.name).sort(); } catch { return []; } };
const link = (rel, label) => `[[${rel.replace(/\.md$/i, '')}${label ? `|${String(label).replace(/[|\[\]]/g, ' ')}` : ''}]]`;

export function schoolYear(now = new Date()) {
  const y = now.getFullYear() - (now.getMonth() < 6 ? 1 : 0);   // a school year starts in July
  return `${y}-${String(y + 1).slice(2)}`;
}

// notes under dir, newest first; the course page itself is left out
function notesIn(vault, rel, { skipCanvas = false } = {}) {
  const out = [];
  const walk = r => {
    let entries; try { entries = readdirSync(join(vault, r), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (/^[._]/.test(e.name)) continue;
      const er = `${r}/${e.name}`;
      if (e.isDirectory()) { if (!(skipCanvas && e.name === 'Canvas')) walk(er); continue; }
      if (!/\.md$/i.test(e.name)) continue;
      let text = '', st;
      try { st = statSync(join(vault, er)); text = readFileSync(join(vault, er), 'utf8').slice(0, 1500); } catch { continue; }
      const fm = fmOf(text);
      if (fm.source === PAGE_SOURCE || fm.source === UNIT_SOURCE) continue;
      const day = String(fm.updated || fm.created || '');   // a bare day is that day here, not midnight in London (the evening before)
      const when = Date.parse(/^\d{4}-\d\d-\d\d$/.test(day) ? `${day}T12:00:00` : day) || st.mtimeMs;
      out.push({ rel: er, title: fm.title || e.name.replace(/\.md$/i, ''), when });
    }
  };
  walk(rel);
  return out.sort((a, b) => b.when - a.when || a.title.localeCompare(b.title));
}

// School/<Subject>/<Year>/<Course>: a folder with units in it, or a Canvas course
export function findCourses(vault, known = []) {
  const out = [];
  for (const subject of dirs(join(vault, 'School'))) {
    if (SKIP_SUBJECTS.test(subject)) continue;
    for (const year of dirs(join(vault, 'School', subject))) {
      if (!/^\d{4}-\d{2}$/.test(year)) continue;
      for (const course of dirs(join(vault, 'School', subject, year))) {
        const rel = `School/${subject}/${year}/${course}`;
        if (dirs(join(vault, rel)).length || known.includes(course)) out.push({ subject, year, course, rel });
      }
    }
  }
  return out;
}

export function renderCoursePage(vault, c, store, now = new Date(), plan = null) {
  const items = (store?.items || []).filter(i => i.course === c.course && !i.done && daysUntil(i.date, now) >= -7 && daysUntil(i.date, now) <= 30)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')));
  const L = ['---', `title: "${c.course}"`, `source: ${PAGE_SOURCE}`, `subject: ${c.subject}`, `year: ${c.year}`, `course: "${c.course}"`, '---', '',
    `# ${c.course}`, '', `${c.subject} · ${c.year} · [[School/Courses|All courses]] · [[Upcoming]]`, '', '## Coming up', ''];
  if (!items.length) L.push('Nothing due in the next 30 days.');
  for (const i of items) {
    const late = daysUntil(i.date, now) < 0 ? ' **(late)**' : '';
    const src = /^\[\[/.test(i.source || '') ? ` · ${i.source}` : '';
    L.push(`- ${i.kind === 'test' ? '**Test:** ' : ''}${i.title} — ${whenLabel(i.date, now)}${i.time ? ` at ${i.time}` : ''}${late}${src}${i.url ? ` · [Canvas](${i.url})` : ''}`);
  }
  const recent = notesIn(vault, c.rel, { skipCanvas: true }).slice(0, RECENT);
  L.push('', '## Recent notes', '');
  if (!recent.length) L.push('No notes of your own yet.');
  for (const n of recent) L.push(`- ${link(n.rel, n.title)} · ${ymd(new Date(n.when))}`);
  if (plan?.units.length) {   // the teacher's units, each with its own page
    L.push('', '## Units', '');
    plan.units.forEach((u, k) => {
      const test = u.tests.find(i => daysUntil(i.date, now) >= 0);
      L.push(`${k + 1}. ${link(unitPath(plan, u), u.title)} · ${u.notes.length} note${u.notes.length === 1 ? '' : 's'}${test ? ` · **Test:** ${test.title}, ${whenLabel(test.date, now)}` : ''}`);
    });
    if (plan.unmatched.length) {
      L.push('', '### Not matched to a unit', '');
      for (const n of plan.unmatched.slice(0, 15)) L.push(`- ${link(n.rel, n.title)}`);
      if (plan.unmatched.length > 15) L.push(`- …and ${plan.unmatched.length - 15} more`);
    }
    return L.join('\n') + '\n';
  }
  const units = dirs(join(vault, c.rel)).filter(d => !/^(Canvas|Units|Study guides|Notion notes)$/i.test(d));
  if (units.length) L.push('', '## Units');
  for (const u of units) {
    const notes = notesIn(vault, `${c.rel}/${u}`).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    L.push('', `### ${u}`, '');
    for (const n of notes.slice(0, PER_UNIT)) L.push(`- ${link(n.rel, n.title)}`);
    if (notes.length > PER_UNIT) L.push(`- …and ${notes.length - PER_UNIT} more in ${c.rel}/${u}`);
  }
  const modules = dirs(join(vault, c.rel, 'Canvas'));
  if (modules.length) {
    L.push('', '## Canvas modules', '');
    for (const m of modules) {
      const notes = notesIn(vault, `${c.rel}/Canvas/${m}`).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
      L.push(`- ${notes.length ? link(notes[0].rel, m) : m} (${notes.length} page${notes.length === 1 ? '' : 's'})`);
    }
  }
  return L.join('\n') + '\n';
}

export function renderCoursesIndex(courses, now = new Date()) {
  const cur = schoolYear(now);
  const L = ['---', 'title: "Courses"', `source: ${PAGE_SOURCE}`, '---', '', '# Courses', '', `## This year (${cur})`, ''];
  const line = c => `- ${link(`${c.rel}/${c.course}`, c.course)} · ${c.subject}`;
  const now_ = courses.filter(c => c.year === cur);
  if (!now_.length) L.push('No courses filed under this year yet.');
  now_.forEach(c => L.push(line(c)));
  const years = [...new Set(courses.filter(c => c.year !== cur).map(c => c.year))].sort().reverse();
  for (const y of years) { L.push('', `## ${y}`, ''); courses.filter(c => c.year === y).forEach(c => L.push(line(c))); }
  return L.join('\n') + '\n';
}

const writeIfChanged = (path, text) => {
  try { if (existsSync(path) && readFileSync(path, 'utf8') === text) return false; } catch {}
  writeFileSync(path, text); return true;
};

// This school year's courses, each with its units as the teacher has them (see unit-pages.mjs)
const canvasCourseFor = (index, c) => Object.values(index?.courses || {}).find(x => x && (x.course === c.course || String(x.course || '').replace(/\\/g, '/').endsWith(`/${c.course}`))) || null;
export function coursePlans(vault, store, { known = [], now = new Date(), canvasIndex = null, courses = null } = {}) {
  const year = schoolYear(now);
  return (courses || findCourses(vault, known)).filter(c => c.year === year).map(c => planCourse(vault, c, { canvasCourse: canvasCourseFor(canvasIndex, c), store, now }));
}

// writes every course page, this year's unit pages and the index; returns how many files changed
export function writeCoursePages(vault, store, { known = [], now = new Date(), canvasIndex = null } = {}) {
  if (!existsSync(join(vault, 'School'))) return 0;
  const courses = findCourses(vault, known);
  const plans = coursePlans(vault, store, { now, canvasIndex, courses });
  let n = writeUnitPages(vault, plans, store, now);
  for (const c of courses) {
    const path = join(vault, c.rel, `${c.course}.md`);
    if (existsSync(path)) { try { if (fmOf(readFileSync(path, 'utf8').slice(0, 800)).source !== PAGE_SOURCE) continue; } catch { continue; } }   // never overwrite a real note
    n += writeIfChanged(path, renderCoursePage(vault, c, store, now, plans.find(p => p.rel === c.rel)));
  }
  const idx = join(vault, 'School', 'Courses.md');
  if (!existsSync(idx) || fmOf(readFileSync(idx, 'utf8').slice(0, 800)).source === PAGE_SOURCE) n += writeIfChanged(idx, renderCoursesIndex(courses, now));
  return n;
}
