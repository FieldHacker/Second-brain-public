// Which passages of the notes answer a search best. The assistants' search_brain (scripts/brain-core.mjs) and the page's
// search box both rank with this, so the same words find the same note in both.
//
// BM25 over passages, with a note's title and folders counting as words of each of its passages. On top of the words as
// typed it looks for: other forms (calibrating, calibration), words written together or apart (wake word, wakeword, wi-fi),
// a few everyday synonyms, and, for a word no readable note has, the closest spelling that one does. Each counts less than
// the word itself. scripts/search-check.mjs measures all of it on a fixed set of questions: run it before changing a number.
export const RANK = { title: 2, folder: 1, form: 0.75, synonym: 0.55, typo: 0.85, missing: 0.6, soft: 0.2, recent: 0.9, newer: 0.1, meaning: 0.2, steady: 15, alone: 2.5, pinned: 0.25 };

const RANK_STOP = new Set('a an and are as at be but by can do does for from how i if in is it its me my of on or so that the this to was what when where which who why with you your'.split(' '));
// words about the asking, not the note ("find the note where I decided…"): they count a little, and missing them costs nothing
const RANK_SOFT = new Set(('about after again all also am any before been being could did didn done dont ever figure figured find found get getting give go going gonna got had has have here im into just kind know last like '
  + 'look looking lot make made maybe mean mentioned much many more most need needed no not now one ones out over please put really remember remind said saved say see should show some something stuff stick supposed sure take tell than their them '
  + 'then there these they thing things think thought those too told up us use used very want wanted was we well went were will would write written wrote whether while yes '
  + 'note notes noted decide decided decision latest newest recent recently currently upcoming coming').split(' '));
// asking for the newest one
const RANK_NEWEST = /\b(?:latest|newest|most recent|up to date|currently|coming up|right now|this year|this year's|(?:my|the|our) current|^current)\b|^(?:current|recent)\b|\bnow$/i;
const RANK_SHORT = { homework: ['hw'], chapter: ['ch'], worksheet: ['ws'], question: ['q'], problem: ['prob'] };
const RANK_LONG = Object.fromEntries(Object.entries(RANK_SHORT).flatMap(([long, shorts]) => shorts.map(s => [s, long])));
const RANK_NUMBERED = new Set(('unit chapter ch question q problem prob hw homework lesson section sec page pg slide day week part lab quiz test exam module '
  + 'topic period exercise ex figure fig table step worksheet ws activity assignment project packet set practice review frq mcq number no item example version bell').split(' '));
// everyday words for the same thing. Only pairs that hold in nearly every note: a wrong one costs more than a missing one.
const RANK_SAME = ['car vehicle automobile', 'price cost', 'fix repair', 'buy purchase', 'bike bicycle', 'phone cellphone smartphone', 'movie film', 'doctor physician', 'job employment', 'pay wage salary earnings',
  'internet wifi router', 'trip travel vacation', 'sofa couch', 'store shop', 'photo picture image', 'dinner supper', 'error bug fault', 'fast quick speed', 'begin start', 'exam test', 'quiz test', 'solution answer', 'college university',
  'workout exercise gym', 'food meal', 'teacher instructor professor', 'essay paper', 'schedule timetable', 'swap replace change', 'cheap budget affordable', 'leak drip', 'tire puncture', 'sink basin', 'pipe plumbing',
  'scholarship grant award', 'interview conversation', 'nervous anxious worried', 'instructions steps', 'broken damaged', 'garbage trash', 'laptop computer notebook', 'rain precipitation', 'present gift', 'kid child', 'pool swimming',
  'recipe cooking', 'medicine medication', 'apartment flat', 'house home', 'noise sound', 'delete remove', 'weight mass', 'cat pet', 'dog pet', 'plan plans', 'sleep rest', 'clean wash', 'money cash', 'savings fund', 'maintenance upkeep', 'water watering', 'noodles ramen pasta']
  .reduce((map, line) => { const words = line.split(' '); for (const w of words) map.set(w, [...(map.get(w) || []), ...words.filter(x => x !== w)]); return map; }, new Map());
const RANK_IRREGULAR = Object.fromEntries('ran:run running:run went:go bought:buy built:build made:make wrote:write written:write taught:teach thought:think spent:spend paid:pay broke:break broken:break chose:choose chosen:choose kept:keep slept:sleep ate:eat eaten:eat drove:drive driven:drive swam:swim swum:swim threw:throw thrown:throw grew:grow grown:grow knew:know held:hold lost:lose found:find sold:sell sent:send met:meet led:lead drew:draw drawn:draw children:child people:person mice:mouse feet:foot teeth:tooth'
  .split(' ').map(p => p.split(':')));

// lowercase, without accents (taken apart only where there are any: doing it to every text took most of the loading time)
export const rankFlat = s => { const t = String(s || ''); return (/[\u00c0-\u024f\u0300-\u036f\u1e00-\u1eff]/.test(t) ? t.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : t).toLowerCase(); };
const rankNumber = t => /^\p{N}+(?:\.\p{N}+)*$/u.test(t || '');
const rankTokens = query => rankFlat(query).replace(/(\p{L})['’](?=\p{L})/gu, '$1').match(/(?<![\p{L}\p{N}])\p{L}(?:&\p{L})+(?![\p{L}\p{N}])|[\p{L}\p{N}]+(?:\.\p{N}+)*/gu) || [];   // d&d is a word
// a plural s comes off ("slides" finds slide and slides), as matching at word starts already finds the longer form
const rankStem = w => (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w);
// an abbreviation matches only as a whole word (hw, never hwy); a long word also matches its abbreviation
const rankSpellings = w => (RANK_LONG[w] ? [{ s: w, end: 'letter' }, { s: RANK_LONG[w], end: '' }]
  : [{ s: rankStem(w), end: '' }, ...(RANK_SHORT[w] || []).filter(s => s.length > 1).map(s => ({ s, end: 'letter' }))]);

// Each search word is a term with its spellings ({ s, end }): s is matched where a word starts, and end stops "unit 5"
// matching "unit 50" (no digit may follow) or "hw" matching "hwy" (no letter may follow).
export function queryTerms(query) {
  const tokens = rankTokens(query), terms = [], seen = new Set();
  const add = (label, alts, more = {}) => {
    if (seen.has(label)) return;
    seen.add(label);
    terms.push({ label, alts: alts.filter((a, i) => alts.findIndex(x => x.s === a.s) === i), ...more });
  };
  const phrase = (word, num) => [word, ...(RANK_SHORT[word] || []), ...(RANK_LONG[word] ? [RANK_LONG[word]] : [])]
    .flatMap(f => [{ s: `${f} ${num}`, end: 'digit' }, ...(f.length <= 2 ? [{ s: `${f}${num}`, end: 'digit' }] : [])]);
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k], next = tokens[k + 1];
    if (t === 'u' && rankNumber(next)) { add(`unit ${next}`, [...phrase('unit', next), { s: `u${next}`, end: 'digit' }]); k++; continue; }
    if (rankNumber(t)) { if (t.length > 1) add(t, [{ s: t, end: 'digit' }]); continue; }   // 2026 or 5.3; a lone digit says too little
    const glued = t.match(/^(\p{L}+)(\p{N}+(?:\.\p{N}+)*)$/u);   // unit5, hw3, q5, u5
    if (glued) {
      const word = glued[1] === 'u' ? 'unit' : rankStem(glued[1]);
      add(RANK_NUMBERED.has(word) ? `${glued[1] === 'u' ? 'unit' : glued[1]} ${glued[2]}` : t, [{ s: t, end: 'digit' }, ...(RANK_NUMBERED.has(word) ? phrase(word, glued[2]) : [])]);
      continue;
    }
    if (RANK_STOP.has(t)) continue;
    if (rankNumber(next) && RANK_NUMBERED.has(rankStem(t))) { add(`${t} ${next}`, phrase(rankStem(t), next)); k++; continue; }   // unit 5, question 3
    if (t.includes('&')) { add(t, [{ s: t, end: 'letter' }]); continue; }
    if (t.length > 1) add(t, rankSpellings(t), { word: t });
  }
  return terms;
}
// "nervous system 3": a lone digit after any other word is no search word of its own, but a note whose title or folders
// have it there ("Nervous System 3 & 4", or 4 for the same note) comes before its neighbors ("Nervous System 1 & 2")
const RANK_NAMED = 1.5;
export function numberedNames(query) {
  const tokens = rankTokens(query);
  return tokens.flatMap((t, k) => (/^\p{L}{2,}$/u.test(t) && !RANK_STOP.has(t) && !RANK_NUMBERED.has(rankStem(t)) && /^\p{N}$/u.test(tokens[k + 1] || '')
    ? [new RegExp(`(?<![\\p{L}\\p{N}])${rankStem(t)}s? (?:\\p{N}{1,2} ?(?:&|,|\\+|-|–|and|to) ?){0,4}${tokens[k + 1]}(?![\\p{N}])`, 'u')] : []));
}

// ---- other ways a word may be written ----
// the part every form of a word shares: calibrating, calibrated and calibration are all calibrat…
export function rankForms(word) {
  const w = RANK_IRREGULAR[word] || word, out = w !== word ? [{ s: w, end: '' }] : [];
  for (const [end, put] of [['ations', 'at'], ['ation', 'at'], ['ators', 'at'], ['ator', 'at'], ['ating', 'at'], ['ated', 'at'], ['ates', 'at'], ['ate', 'at'], ['ies', 'y'], ['ied', 'y'], ['ying', 'y'], ['y', 'i'], ['ings', ''], ['ing', ''], ['ed', ''], ['es', ''], ['er', ''], ['ers', ''], ['e', '']]) {
    if (!w.endsWith(end)) continue;
    let base = w.slice(0, -end.length) + put;
    if (/([bdgklmnprt])\1$/.test(base) && !/(ll|ss)$/.test(base)) base = base.slice(0, -1);   // running, run
    if (base.length < 3) continue;
    // a short part would start too many other words (run, rune), so only its own forms count
    if (base.length >= 5) out.push({ s: base, end: '' });
    else for (const e of ['', 's', 'e', 'es', 'ed', 'er', 'ing', `${base.at(-1)}ing`, `${base.at(-1)}ed`]) out.push({ s: base + e, end: 'letter' });
    if (put === 'y') out.push({ s: `${w.slice(0, -end.length)}i`, end: '' });
    break;
  }
  return out.filter(a => a.s !== word);
}
// one slip apart: a letter too many, missing, wrong, or two swapped (two slips in a long word)
export function rankSlips(a, b, most) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let two = null, last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], two[j - 2] + 1);
    }
    if (Math.min(...row) > most) return most + 1;
    two = last; last = row;
  }
  return last[b.length];
}

// The words of each text and how often, so a search looks words up instead of reading every note.
function* rankWords(parts) {
  const words = new Map();   // word -> [part, count, part, count, …]
  // letters and digits, by code: a regular expression over every text is several times slower
  const wide = new Map(), isLetter = c => {
    if (c < 128) return (c > 96 && c < 123) || (c > 47 && c < 58);
    let v = wide.get(c);
    if (v === undefined) wide.set(c, v = /[\p{L}\p{N}]/u.test(String.fromCodePoint(c)));
    return v;
  };
  for (let p = 0; p < parts.length; p++) {
    if (p % 200 === 199) yield;
    const part = parts[p];
    const take = w => {
      const list = words.get(w);
      if (!list) words.set(w, [p, 1]);
      else if (list[list.length - 2] === p) list[list.length - 1]++;
      else list.push(p, 1);
    };
    let from = -1;
    for (let k = 0, step = 1; k < part.length; k += step) {
      let c = part.charCodeAt(k); step = 1;
      if (c >= 0xd800 && c < 0xdc00) { c = part.codePointAt(k); if (c > 0xffff) step = 2; }
      if (isLetter(c)) { if (from < 0) from = k; } else if (from >= 0) { take(part.slice(from, k)); from = -1; }
    }
    if (from >= 0) take(part.slice(from));
  }
  yield;
  const sorted = [...words.keys()].sort();
  const stops = (end, next) => next && (end === 'digit' ? /\p{N}/u : end === 'letter' ? /\p{L}/u : null)?.test(next);
  // part -> how often a word starting with s is in it
  function starting(s, end) {
    const out = new Map();
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < s) lo = mid + 1; else hi = mid; }
    for (; lo < sorted.length && sorted[lo].startsWith(s); lo++) {
      if (stops(end, sorted[lo][s.length])) continue;
      const list = words.get(sorted[lo]);
      for (let k = 0; k < list.length; k += 2) out.set(list[k], (out.get(list[k]) || 0) + list[k + 1]);
    }
    return out;
  }
  function times(part, s, end) {
    let n = 0;
    for (let at = part.indexOf(s); at >= 0; at = part.indexOf(s, at + s.length)) if (!(at && isLetter(part.charCodeAt(at - 1))) && !stops(end, part[at + s.length])) n++;
    return n;
  }
  // several words in a row ("unit 5", "5.3"): the parts that have the rarest whole one, then read those
  function phrase(s, end) {
    const own = s.match(/[\p{L}\p{N}]+/gu), whole = own.slice(0, -1).map(w => words.get(w));
    if (whole.some(l => !l)) return new Map();
    const list = whole.reduce((a, b) => (a.length <= b.length ? a : b)), out = new Map(), last = starting(own.at(-1), end);
    for (let k = 0; k < list.length; k += 2) if (last.has(list[k])) { const n = times(parts[list[k]], s, end); if (n) out.set(list[k], n); }
    return out;
  }
  const counts = ({ s, end }) => (/^[\p{L}\p{N}]+$/u.test(s) ? starting(s, end) : phrase(s, end));
  return { parts, words, counts, has: s => counts({ s, end: 'letter' }).size > 0 };
}

// notes: [{ title, path, folder, created, updated }]; passages: [{ note, text }], in any order.
// readable(note number) says which notes this caller may see at all: a spelling is only ever taken from those.
export function noteRanker(from) {
  const steps = rankerSteps(from);
  for (;;) { const s = steps.next(); if (s.done) return s.value; }
}
// the same, a few milliseconds at a time, so a page stays smooth and a server keeps answering while it is made
export async function noteRankerInSlices(from, { slice = 12, rest = () => new Promise(done => setTimeout(done)) } = {}) {
  const steps = rankerSteps(from);
  for (;;) {
    const stop = performance.now() + slice;
    do { const s = steps.next(); if (s.done) return s.value; } while (performance.now() < stop);
    await rest();
  }
}
function* rankerSteps({ notes, passages, readable = () => true }) {
  // a hyphen is a space here, so wi-fi is "wi fi" and 3D-printed "3d printed"
  const flat = s => rankFlat(s).replace(/[-\u2010-\u2012]/g, ' ');
  const where = notes.map(n => {
    const title = flat(n.title), path = flat(String(n.path || '').replace(/\.(md|markdown)$/i, '')).replace(/[\/_]+/g, ' ');
    return { title: title.replace(/\s+/g, ' ').trim(), all: `${title} ${path}`.replace(/\s+/g, ' ').trim() };
  });
  const byNote = new Map();
  passages.forEach((p, k) => { if (!byNote.has(p.note)) byNote.set(p.note, []); byNote.get(p.note).push(k); });
  const texts = [];
  for (const p of passages) { texts.push(flat(p.text)); if (texts.length % 200 === 0) yield; }
  const inText = yield* rankWords(texts), inTitle = yield* rankWords(where.map(n => n.title)), inWhere = yield* rankWords(where.map(n => n.all));
  const lengths = inText.parts.map(p => p.length), avg = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 1;
  const changed = n => n.updated || n.created || 0, newest = notes.reduce((m, n) => Math.max(m, changed(n)), 0);

  // where a term is: in passages (count) and in titles and folders (0 to 1), a weaker spelling counting for less
  function find(term) {
    const inside = new Map(), named = new Map();
    const name = (map, w) => { for (const i of map.keys()) if (w > (named.get(i) || 0)) named.set(i, w); };
    for (const a of term.alts) {
      const w = a.w ?? 1;
      for (const [p, c] of inText.counts(a)) inside.set(p, (inside.get(p) || 0) + c * w);
      name(inTitle.counts(a), w * RANK.title); name(inWhere.counts(a), w * RANK.folder);
    }
    return { inside, named };
  }
  let words = null;
  // every word of the notes this caller may read, and how often
  const vocabulary = () => {
    if (words) return words;
    words = new Map();
    const take = (index, noteOf) => { for (const [w, list] of index.words) {
      if (w.length < 4 || w.length > 24 || /\p{N}/u.test(w)) continue;
      let n = 0;
      for (let k = 0; k < list.length; k += 2) if (readable(noteOf(list[k]))) n += list[k + 1];
      if (n) words.set(w, (words.get(w) || 0) + n);
    } };
    take(inText, p => passages[p].note); take(inWhere, i => i);
    return words;
  };
  function respell(word) {
    if (word.length < 4) return [];
    const most = word.length >= 8 ? 2 : 1;
    let best = [], score = Infinity;
    for (const [w, n] of vocabulary()) {
      if (Math.abs(w.length - word.length) > most) continue;
      if (word.length < 6 && w[0] !== word[0]) continue;   // urge is not a slip for purge
      const slips = rankSlips(word, w, most);
      if (slips > most) continue;
      const s = slips + (w[0] === word[0] ? 0 : 0.6) - Math.min(0.3, Math.log10(n) * 0.1);   // the first letter is rarely the wrong one
      if (s < score - 1e-9) { best = [w]; score = s; }
    }
    return best;
  }
  const seen = ({ inside, named }) => { for (const p of inside.keys()) if (readable(passages[p].note)) return true; for (const i of named.keys()) if (readable(i)) return true; return false; };

  // the query's terms with their other spellings
  function widen(query) {
    const terms = queryTerms(query), tokens = rankTokens(query);
    const pairs = tokens.slice(1).map((t, k) => [tokens[k], t]);
    return terms.map(term => {
      const alts = term.alts.map(a => ({ ...a, w: 1 })), w = term.word;
      const add = (list, weight) => { for (const a of list) if (!alts.some(x => x.s === a.s)) alts.push({ ...a, w: weight }); };
      // "my current program" asks for the newest one; an electric current is a word like any other
      const soft = Boolean(w && (RANK_SOFT.has(w) || (w === 'current' && RANK_NEWEST.test(rankFlat(query)))));
      if (w && !soft) {
        add(rankForms(w), RANK.form);
        for (const same of RANK_SAME.get(rankStem(w)) || RANK_SAME.get(w) || []) add([{ s: same, end: same.length < 5 ? 'letter' : '' }], RANK.synonym);
      }
      // "wake word" is also wakeword, and wd-40 is WD40
      for (const [a, b] of pairs) if ((a === w || b === w || a === term.label || b === term.label) && (a + b).length > 3) add([{ s: a + b, end: '' }], 1);
      return { ...term, alts, soft };
    });
  }
  function prepare(query) {
    const terms = widen(query);
    for (const t of terms) {
      t.at = find(t);
      if (t.soft) continue;
      const glued = t.label.match(/^(\p{L}+)(\p{N}+)$/u);
      const apart = t.word && t.word.length >= 4 && t.word.length <= 14 ? Array.from({ length: t.word.length - 3 }, (_, k) => `${t.word.slice(0, k + 2)} ${t.word.slice(k + 2)}`) : glued ? [`${glued[1]} ${glued[2]}`] : [];
      const extra = apart.filter(s => inText.has(s) || inWhere.has(s)).map(s => ({ s, end: 'letter', w: 1 }));   // wifi, wi fi
      if (extra.length) { t.alts.push(...extra); t.at = find(t); }
      if (t.word && !seen(t.at)) {
        const right = respell(t.word);
        if (right.length) { t.alts.push(...right.map(s => ({ s, end: '', w: RANK.typo }))); t.respelled = right[0]; t.at = find(t); }
      }
    }
    return terms;
  }

  // keep(note number): which notes may be in the answer. Best passage first: [{ p, note, score, share }], share being how
  // much of the question the note has.
  function rank(query, keep = () => true) {
    let terms = prepare(query);
    if (!terms.length) return { terms, hits: [] };
    if (terms.every(t => t.soft)) terms = terms.map(t => ({ ...t, soft: false }));
    const ok = new Map(), may = i => { if (!ok.has(i)) ok.set(i, readable(i) && keep(i)); return ok.get(i); };
    const n = passages.length, k1 = 1.2, b = 0.75;
    for (const t of terms) t.idf = Math.log(1 + (n - t.at.inside.size + 0.5) / (t.at.inside.size + 0.5)) * (t.soft ? RANK.soft : 1);
    const names = numberedNames(query), wantNewest = RANK_NEWEST.test(rankFlat(query));
    // which notes have each term anywhere: a word in another section of the same note is only half missing
    const inNote = terms.map(t => { const s = new Set(t.at.named.keys()); for (const p of t.at.inside.keys()) s.add(passages[p].note); return s; });
    const candidates = new Set();
    terms.forEach(t => { if (!t.soft) { for (const p of t.at.inside.keys()) candidates.add(p); for (const i of t.at.named.keys()) if (may(i)) for (const p of byNote.get(i) || []) candidates.add(p); } });
    const hard = terms.filter(t => !t.soft).length, hits = [];
    for (const p of candidates) {
      const note = passages[p].note;
      if (!may(note)) continue;
      let score = 0, lacks = 0, has = 0;
      terms.forEach((t, j) => {
        const f = t.at.inside.get(p) || 0, named = t.at.named.get(note) || 0;
        if (f) score += t.idf * f * (k1 + 1) / (f + k1 * (1 - b + b * lengths[p] / avg));
        if (named) score += t.idf * named;
        if (t.soft) return;
        if (f || named) has++; else if (inNote[j].has(note)) { lacks += 0.6; has++; } else lacks++;
      });
      if (!has) continue;
      score *= RANK.missing ** lacks;
      if (names.length && names.some(re => re.test(where[note].all))) score *= RANK_NAMED;
      const age = Math.max(0, newest - changed(notes[note])) / 86_400_000;
      score *= 1 + (wantNewest ? RANK.recent * Math.exp(-age / 45) : 0) + RANK.newer * Math.exp(-age / 180);
      hits.push({ p, note, score, share: has / hard });
    }
    hits.sort((x, y) => y.score - x.score || x.p - y.p);
    // when the question names a course's unit or asks for the newest, the words and the dates say more than the meaning
    const lean = names.length || wantNewest ? RANK.pinned : 1;
    return { terms, hits, lean };
  }
  // the same passages, with how close each is in meaning to the question (near[p], from scripts/meaning.mjs) counted too. A
  // passage none of whose words were asked for comes in only when it stands well above the rest.
  function blend(hits, near, keep = () => true, lean = 1) {
    const may = passages.map(p => readable(p.note) && keep(p.note)), all = [];
    may.forEach((ok, p) => { if (ok && near[p] > -1) all.push(near[p]); });
    if (all.length < 2) return hits;
    const mean = all.reduce((a, b) => a + b, 0) / all.length, sd = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / all.length) || 1;
    const far = p => (near[p] > -1 ? (near[p] - mean) / sd : 0), top = hits[0]?.score || 0, out = [], had = new Set();
    const sum = (words, z) => words / (top + RANK.steady) + RANK.meaning * lean * z;
    for (const h of hits) { had.add(h.p); out.push({ ...h, score: sum(h.score, far(h.p)) }); }
    may.forEach((ok, p) => { if (ok && !had.has(p) && far(p) >= RANK.alone) out.push({ p, note: passages[p].note, score: sum(0, far(p)), share: 0 }); });
    return out.sort((x, y) => y.score - x.score || x.p - y.p);
  }
  return { rank, blend };
}
// the notes of ranked passages, each once with its best passage, leaving out those that only share a word or two
export function noteList(hits, floor = 0.25) {
  const best = new Map(), least = (hits[0]?.score || 0) * floor;
  for (const h of hits) { if (h.score < least) break; if (!best.has(h.note)) best.set(h.note, h); }
  return [...best.values()];
}
// the words to look for and mark in a result: not those about the asking, unless there are no others
export function rankMarks(terms) {
  const some = terms.filter(t => !t.soft), out = (some.length ? some : terms).flatMap(t => t.alts.map(a => a.s));
  return [...new Set(out)].sort((a, b) => b.length - a.length);
}
