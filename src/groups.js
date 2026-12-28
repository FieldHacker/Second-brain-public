// Solar systems: the notes of each arm gathered into a few named groups, so the map can show broad
// categories first and zoom in one level at a time (galaxy, arm, subject, group, unit).
// A group is, in order of preference:
//   - a folder inside the arm's folder, such as a Canvas course (School/AP CALCULUS BC-Rivera/...);
//     its deeper folders become units (Canvas and Files folders are skipped);
//   - a topic hub (a note with "source: chatgpt-topics") and the chats it links to;
//   - a bunch of notes that link to each other;
//   - "Other": everything left over, merged into one system so the arm stays clean.
// An arm whose groups name at least two school subjects (Math, Science, English...) also gets a subject
// level. Deterministic, no network, and runs in the browser and in tests.

export const OTHER_GROUP = 'Other';
const SKIP_FOLDER = /^(canvas|files|attachments|assets|images)$/i;
// first match wins, so the school-life names come before the subjects they could be mistaken for
export const SUBJECTS = [
  ['School life', /(library|student body|information|juniors|seniors|canvas 101|student resources|writing center|counsel|study tools|agent runs|schedule|announcements)/i],
  ['Math', /(calc|math|algebra|geometry|statistic|\bstats\b|trig|equation|polynomial)/i],
  ['Science', /(physics|chem|\bbio|anat|physiolog|science|earth|astro|genetic|ecology)/i],
  ['English', /(english|writing|literature|\blit\b|essay|reading|grammar|poetry|rhetoric)/i],
  ['Engineering', /(engineer|design thinking|\bcad\b|robot|computer science|programming|coding)/i],
  ['History and society', /(history|government|\bgov\b|civics|economics|psychology|sociology|social studies)/i],
  ['Arts', /(ceramic|\bart\b|\barts\b|music|band|choir|drawing|painting|theat|photograph)/i],
  ['Languages', /(spanish|french|german|latin|chinese|japanese|language)/i],
];

const KEEP_CAPS = /^(ap|ab|bc|ib|ii|iii|iv|vi|us|uc|act|sat|psat|stem|cad)$/i;
// "COLLEGE ANAT PHYSIOLOGY I-Morgan" -> {name: "College Anat Physiology I", detail: "Morgan"}
export function courseName(folder) {
  const m = folder.match(/^(.*?\S)\s*-\s*([A-Z][A-Za-z'’.]+(?: [A-Z][A-Za-z'’.]+)?)$/);
  let name = m ? m[1] : folder;
  const detail = m ? m[2] : '';
  if (/[A-Z]{3}/.test(name) && name === name.toUpperCase()) {
    name = name.toLowerCase().replace(/[a-z][a-z'’]*/g, w => (KEEP_CAPS.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)));
  }
  return { name, detail };
}

export function subjectOf(text) {
  for (const [name, re] of SUBJECTS) if (re.test(text)) return name;
  return null;
}

// nodes: [{path, title, cluster, meta?}], edges: [[a, b]], clusters: [{name}]
// Returns {groups, groupOf, subjects}. groups: [{id, name, detail, cluster, kind (folder | topic | links | other),
// anchor (a note index or -1), members, units: [{name, members}], subject (a name or null)}], sorted per arm
// biggest first with Other last; groupOf: Int32Array, the group of each note; subjects: [{name, cluster, groups}].
export function buildGroups(nodes, edges, clusters, { minSize = 3, maxPerArm = 14 } = {}) {
  const n = nodes.length;
  const near = nodes.map(() => []);
  for (const [a, b] of edges) { near[a].push(b); near[b].push(a); }
  const key = new Array(n).fill(null);
  const info = new Map();   // key -> {name, detail, cluster, kind, anchor}
  const unitOf = new Array(n).fill(null);
  const define = (k, made) => { if (!info.has(k)) info.set(k, made()); return k; };

  // 1. folders inside the arm's folder
  nodes.forEach((node, i) => {
    const segs = String(node.path || '').split('/');
    if (segs.length < 3) return;
    const { name, detail } = courseName(segs[1]);
    key[i] = define(`${node.cluster}\u0000f\u0000${segs[1]}`, () => ({ name, detail, cluster: node.cluster, kind: 'folder', anchor: -1, folder: segs.slice(0, 2).join('/') }));
    unitOf[i] = segs.slice(2, -1).find(s => !SKIP_FOLDER.test(s)) ?? null;
  });

  // 2. topic hubs, and 3. the chats each one links to
  const isHub = nodes.map((node, i) => key[i] === null && node.meta?.source === 'chatgpt-topics');
  nodes.forEach((node, i) => {
    if (!isHub[i]) return;
    const name = node.title.replace(/\s*\(topic\)$/i, '');
    key[i] = define(`${node.cluster}\u0000t\u0000${i}`, () => ({ name, detail: '', cluster: node.cluster, kind: 'topic', anchor: i }));
  });
  nodes.forEach((node, i) => {
    if (key[i] !== null) return;
    // the most specific hub: the one with the fewest links
    const hubs = near[i].filter(j => isHub[j] && nodes[j].cluster === node.cluster).sort((a, b) => near[a].length - near[b].length || a - b);
    if (hubs.length) key[i] = key[hubs[0]];
  });

  // 4. notes that link to each other (label propagation in a fixed order)
  const label = nodes.map((_, i) => i);
  const free = i => key[i] === null;
  for (let round = 0, changed = true; changed && round < 30; round++) {
    changed = false;
    for (let i = 0; i < n; i++) {
      if (!free(i)) continue;
      const votes = new Map();
      for (const j of near[i]) if (free(j) && nodes[j].cluster === nodes[i].cluster) votes.set(label[j], (votes.get(label[j]) || 0) + 1);
      if (!votes.size) continue;
      const top = Math.max(...votes.values());
      if (votes.get(label[i]) === top) continue;
      label[i] = Math.min(...[...votes].filter(([, v]) => v === top).map(([l]) => l));
      changed = true;
    }
  }
  const community = new Map();
  for (let i = 0; i < n; i++) if (free(i)) { const list = community.get(label[i]); if (list) list.push(i); else community.set(label[i], [i]); }
  for (const list of community.values()) {
    if (list.length < minSize) continue;
    const anchor = list.reduce((best, i) => (near[i].length > near[best].length ? i : best), list[0]);
    const k = define(`${nodes[anchor].cluster}\u0000l\u0000${anchor}`, () => ({ name: nodes[anchor].title, detail: '', cluster: nodes[anchor].cluster, kind: 'links', anchor }));
    for (const i of list) key[i] = k;
  }

  // 5. small groups and leftovers merge into Other; an arm with too many groups merges its smallest
  const sizes = new Map();
  key.forEach(k => { if (k !== null) sizes.set(k, (sizes.get(k) || 0) + 1); });
  const merged = new Set([...sizes].filter(([k, s]) => s < minSize && info.get(k).kind !== 'folder').map(([k]) => k));
  clusters.forEach((_, c) => {
    const mine = [...sizes].filter(([k]) => info.get(k).cluster === c && !merged.has(k)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    let over = mine.length - (maxPerArm - 1);
    for (let m = mine.length - 1; m >= 0 && over > 0; m--) if (info.get(mine[m][0]).kind !== 'folder') { merged.add(mine[m][0]); over--; }
  });
  nodes.forEach((node, i) => {
    if (key[i] === null || merged.has(key[i])) key[i] = define(`${node.cluster}\u0000o`, () => ({ name: OTHER_GROUP, detail: '', cluster: node.cluster, kind: 'other', anchor: -1 }));
  });

  // the groups, per arm: biggest first, Other last
  const members = new Map();
  key.forEach((k, i) => { const list = members.get(k); if (list) list.push(i); else members.set(k, [i]); });
  const order = [...members.keys()].sort((a, b) => {
    const A = info.get(a), B = info.get(b);
    return A.cluster - B.cluster || (A.kind === 'other') - (B.kind === 'other') || members.get(b).length - members.get(a).length || (a < b ? -1 : 1);
  });
  const groupOf = new Int32Array(n);
  const groups = order.map((k, id) => {
    const g = info.get(k);
    const list = members.get(k);
    list.forEach(i => { groupOf[i] = id; });
    const units = new Map();
    for (const i of list) if (unitOf[i]) { const u = units.get(unitOf[i]); if (u) u.push(i); else units.set(unitOf[i], [i]); }
    return {
      id, name: g.name, detail: g.detail, cluster: g.cluster, kind: g.kind, anchor: g.anchor, members: list,
      units: [...units].map(([name, m]) => ({ name, members: m })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
      subject: null,
    };
  });

  // subjects, for arms that are clearly school
  const subjects = [];
  clusters.forEach((_, c) => {
    const mine = groups.filter(g => g.cluster === c);
    const found = mine.map(g => (g.kind === 'other' ? null : subjectOf(`${g.name} ${g.detail}`)));
    const distinct = new Set(found.filter(Boolean));
    distinct.delete('School life');
    if (distinct.size < 2 || mine.length < 4) return;
    const bySubject = new Map();
    mine.forEach((g, k) => {
      g.subject = found[k] || OTHER_GROUP;
      const list = bySubject.get(g.subject); if (list) list.push(g.id); else bySubject.set(g.subject, [g.id]);
    });
    const rank = name => (name === OTHER_GROUP ? 2 : name === 'School life' ? 1 : 0);
    [...bySubject].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
      .forEach(([name, ids]) => subjects.push({ name, cluster: c, groups: ids }));
  });
  return { groups, groupOf, subjects };
}
