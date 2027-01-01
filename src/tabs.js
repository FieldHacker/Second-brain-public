// The tabs beside the galaxy: Today (what's due, tests coming up, new notes) and Schoolwork (this year's courses, each
// course's units as the teacher has them, and a page per unit). Plain functions over the page's notes and the upcoming
// list, so they run in tests without a browser. The list comes from scripts/upcoming.mjs: built into the page, asked
// of the launcher, or handed in by the Mac app. The unit pages come from scripts/unit-pages.mjs on the PC.

export const TAB_VIEWS = ['galaxy', 'today', 'schoolwork'];
const TAB_DAY = 864e5;
const TAB_KINDS = ['test', 'due', 'task', 'event'];

// Dates in the upcoming list are local days, YYYY-MM-DD.
export const ymdOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayDate = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export function daysFromToday(date, now = new Date()) {
  const d = dayDate(date);
  return d ? Math.round((d - dayDate(ymdOf(now))) / TAB_DAY) : NaN;
}
const clockText = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
export function whenText(date, time = '', now = new Date()) {
  const n = daysFromToday(date, now), d = dayDate(date);
  if (!d) return '';
  const day = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : n < -1 ? `${-n} days ago`
    : n < 7 ? d.toLocaleDateString('en-US', { weekday: 'long' }) : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return time ? `${day} at ${clockText(time)}` : day;
}
// "just now", "5 min ago", "3 h ago", then days
export function sinceText(t, now = Date.now()) {
  const min = Math.max(0, Math.round((now - t) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 36 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

// Any writer's list, cleaned: only the fields the tabs show, links only to web pages.
export function upcomingItems(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
  return list.filter(i => i && typeof i.title === 'string' && i.title.trim() && dayDate(i.date)).map(i => ({
    id: String(i.id || ''), title: i.title.replace(/\s+/g, ' ').trim().slice(0, 200), kind: TAB_KINDS.includes(i.kind) ? i.kind : 'task',
    date: String(i.date).slice(0, 10), time: /^\d{2}:\d{2}$/.test(String(i.time || '')) ? i.time : '',
    course: String(i.course || '').slice(0, 80), source: String(i.source || '').slice(0, 300),
    url: /^https?:\/\//i.test(String(i.url || '')) ? String(i.url).slice(0, 500) : '', done: Boolean(i.done),
  }));
}
// What the page builder keeps: a few days back to a few months ahead of the build.
export function upcomingForPage(store, now = new Date()) {
  return upcomingItems(store).filter(i => { const n = daysFromToday(i.date, now); return n >= -14 && n <= 120; });
}

// How long past its day an open item still shows: as scripts/upcoming-core.mjs does.
const lateBy = i => (i.kind === 'test' || i.kind === 'event' ? 0 : i.kind === 'task' && i.time ? -1 : -3);
// Today's list: open items from three days back to two weeks ahead, in the groups the Upcoming note uses.
export function todayGroups(items, now = new Date(), days = 14) {
  const open = items.filter(i => !i.done).map(i => ({ ...i, n: daysFromToday(i.date, now) })).filter(i => i.n >= lateBy(i) && i.n <= days)
    .sort((a, b) => a.n - b.n || (a.time || '99').localeCompare(b.time || '99') || a.title.localeCompare(b.title));
  const rules = [['overdue', 'Overdue', i => i.n < 0], ['today', 'Today', i => i.n === 0], ['tomorrow', 'Tomorrow', i => i.n === 1],
    ['week', 'This week', i => i.n < 7], ['later', 'Later', () => true]];
  const taken = new Set(), out = [];
  for (const [key, name, test] of rules) {
    const items_ = open.filter(i => !taken.has(i) && test(i));
    items_.forEach(i => taken.add(i));
    if (items_.length) out.push({ key, name, items: items_ });
  }
  return out;
}

// Where a note sits in School/<Subject>/<Year>/<Course>/...
export function schoolPlace(path) {
  const parts = String(path || '').split('/');
  if (parts[0] !== 'School' || parts.length < 5 || !/^\d{4}-\d{2}$/.test(parts[2])) return null;
  return { subject: parts[1], year: parts[2], course: parts[3] };
}
export function sourceLabel(source, path = '') {
  const s = String(source || '').toLowerCase();
  if (s.startsWith('apple-notes')) return 'Apple Notes';
  if (s.startsWith('text') || /(^|\/)From texts\.md$/i.test(path)) return 'Texts';
  if (s.startsWith('chatgpt')) return 'ChatGPT';
  if (s.startsWith('claude')) return 'Claude';
  if (s.startsWith('canvas')) return 'Canvas';
  return '';
}
// Pages the tools write about other notes (hubs, the Upcoming list, course pages, summaries) aren't news.
const MADE = /(^|-)hub$|^(upcoming|course-page|unit-page|ai-summary|chatgpt-topics|claude-topics)$/i;
export const toolPage = n => MADE.test(n.meta?.source || '');
export function recentNotes(nodes, now = Date.now(), { days = 3, max = 15 } = {}) {
  const since = now - days * TAB_DAY, at = n => Math.max(n.updated || 0, n.created || 0);
  return nodes.map((_, i) => i).filter(i => {
    const n = nodes[i], s = n.meta?.source || '';
    return at(n) >= since && at(n) <= now + TAB_DAY && !MADE.test(s) && !/^canvas/i.test(s) && !/^(Upcoming|Canvas Due Soon)\.md$/i.test(n.path);
  }).sort((a, b) => at(nodes[b]) - at(nodes[a])).slice(0, max);
}

export function currentSchoolYear(now = new Date()) {
  const y = now.getFullYear() - (now.getMonth() < 6 ? 1 : 0);   // a school year starts in July, as in course-pages.mjs
  return `${y}-${String(y + 1).slice(2)}`;
}
const squash = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const sameCourse = (a, b) => !!a && !!b && (a === b || (a.length > 3 && b.includes(a)) || (b.length > 3 && a.includes(b)));
export function subjectHue(subject) {
  let h = 0;
  for (const c of String(subject || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return [212, 152, 32, 340, 268, 186, 96, 8][h % 8];
}

// One card per course (School/<Subject>/<Year>/<Course>/...): its front page (the course page, or a note of the same
// name), its unit pages in the teacher's order with the study guide for each, how many of the user's own notes it holds
// and how many are new this week, and the next thing due for it.
const testOf = s => { const m = /^(\d{4}-\d{2}-\d{2}) (.+)$/.exec(String(s || '')); return m ? { date: m[1], title: m[2] } : null; };
export function courseCards(nodes, items, now = new Date()) {
  const week = now.getTime() - 7 * TAB_DAY, byFolder = new Map();
  nodes.forEach((n, i) => {
    const place = schoolPlace(n.path);
    if (!place) return;
    const folder = `School/${place.subject}/${place.year}/${place.course}/`, rest = n.path.slice(folder.length), src = n.meta?.source || '';
    let c = byFolder.get(folder);
    if (!c) byFolder.set(folder, c = { i: null, name: place.course, folder, key: squash(place.course), subject: place.subject, year: place.year,
      notes: 0, fresh: 0, units: [], guides: [], next: null, soon: 0 });
    if (rest === `${place.course}.md`) c.i = i;
    else if (src === 'unit-page') c.units.push({ i, name: n.meta.unit || n.title, title: String(n.title).replace(/^[^:]*:\s*/, ''), order: Number(n.meta.order) || 0,
      gist: n.meta.gist || '', test: testOf(n.meta.test), latest: n.meta.latest || '', counts: n.meta.counts || '', guide: null });
    else if (src === 'unit-guide') c.guides.push({ i, unit: n.meta.unit || '' });
    else if (!rest.startsWith('Canvas/') && !MADE.test(src)) {
      c.notes++;
      if (Math.max(n.updated || 0, n.created || 0) >= week) c.fresh++;
    }
  });
  const cards = [...byFolder.values()];
  for (const c of cards) {
    c.units.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    for (const u of c.units) u.guide = c.guides.find(g => g.unit === u.name)?.i ?? null;
    const mine = courseItems(items, c, now);
    c.next = mine.find(i => i.n >= 0) || null;
    c.soon = mine.filter(i => i.n >= 0 && i.n < 7).length;
  }
  return cards;
}
// What's open for one course, from a few days late (tests and events only ahead) to `days` ahead, soonest first
export function courseItems(items, card, now = new Date(), days = 60) {
  return items.filter(i => !i.done && (sameCourse(squash(i.course), card.key) || sameCourse(squash(i.course), squash(card.name))))
    .map(i => ({ ...i, n: daysFromToday(i.date, now) })).filter(i => i.n >= lateBy(i) && i.n <= days)
    .sort((a, b) => a.n - b.n || (a.time || '99').localeCompare(b.time || '99'));
}
// The unit being taught now: the one with the newest notes in the last three weeks
export function currentUnit(card, now = new Date()) {
  let pick = null;
  for (const u of card.units) if (u.latest && daysFromToday(u.latest, now) >= -21 && (!pick || u.latest > pick.latest)) pick = u;
  return pick;
}
// This school year first, then the others, newest first; inside a year by subject, then name.
export function courseYears(cards, now = new Date()) {
  const current = currentSchoolYear(now), years = new Map();
  for (const c of cards) { const y = c.year || 'Other'; if (!years.has(y)) years.set(y, []); years.get(y).push(c); }
  return [...years].map(([year, list]) => ({ year, current: year === current,
    cards: list.sort((a, b) => a.subject.localeCompare(b.subject) || a.name.localeCompare(b.name)) }))
    .sort((a, b) => (b.current - a.current) || (a.year === 'Other') - (b.year === 'Other') || b.year.localeCompare(a.year));
}
