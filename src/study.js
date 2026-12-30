// Study interactivity in the reader, made from plain Markdown that stays readable anywhere else (the brain connector,
// a text editor, a shared file): practice questions whose "*Answer:*" line is hidden behind a button, and a
// "## Flashcards" section of Front::Back lines that becomes a deck to flip through. The unit study guides and the
// lecture study packs write both. The unit guides also write a "## Quiz yourself" list of multiple-choice questions
// ("- [ ] wrong" / "- [x] right" choices and a "*Why:*" line) that becomes a scored quiz, and "## Step through: <process>"
// numbered steps ("1. **Step** (value): what happens") that become a slider with a chart of the value, a short "#### Check yourself"
// quiz after each section, and "## Explore: <formula>" sections whose inputs become sliders (see explore.js). Runs on the reader's already-sanitized note body; text is moved as nodes, never as HTML.

import { exCheck, exParseInput, exFormat, exSweep } from './explore.js';

// Front::Back lines as [{ front, back }]; lines without "::" are skipped.
export function parseFlashcards(text) {
  return String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l.includes('::'))
    .map(l => { const k = l.indexOf('::'); return { front: l.slice(0, k).trim(), back: l.slice(k + 2).trim() }; })
    .filter(c => c.front && c.back);
}

const ST_STYLE = `
.qa-btn, .fc-bar button { font: inherit; font-size: 13px; color: inherit; background: var(--accent-soft, rgba(145, 183, 255, .12)); border: 1px solid var(--accent-border, rgba(145, 183, 255, .35));
  border-radius: 10px; min-height: 44px; padding: 6px 14px; margin: 6px 0 4px; cursor: pointer; }
.qa-btn:hover, .fc-bar button:hover { background: var(--accent-hover, rgba(145, 183, 255, .22)); }
.qa-a { display: block; margin-top: 6px; }
.qa-a[hidden] { display: none; }
.fc { margin: 14px 0 20px; }
.fc-card { position: relative; min-height: 148px; display: flex; align-items: center; justify-content: center; text-align: center; padding: 24px 26px;
  border-radius: 14px; border: 1px solid var(--accent-border, rgba(145, 183, 255, .4)); background: var(--accent-soft, rgba(145, 183, 255, .08)); cursor: pointer; user-select: none; font-size: 16px; color: var(--text, inherit); }
.fc-card.back { background: var(--good-bg, rgba(120, 220, 170, .1)); border-color: var(--good-border, rgba(120, 220, 170, .45)); }
.fc-card:focus-visible { outline: 3px solid var(--focus-ring, var(--accent, #1d4ed8)); outline-offset: 3px; }
.fc-side { position: absolute; top: 9px; left: 13px; font-size: 11px; opacity: .65; }
.fc-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: center; margin-top: 10px; font-size: 13px; }
.fc-bar .fc-n { opacity: .75; min-width: 60px; text-align: center; }`;

const ST_MORE = `
#r-body img { display: block; max-width: 100%; max-height: 420px; margin: 10px auto 4px; border-radius: 8px; background: #fff; }
.note-img-box, .guide-figure { margin: 12px 0; }
.note-img-frame { position: relative; width: 100%; max-width: 680px; aspect-ratio: 16 / 10; margin: 0 auto; border-radius: 8px; overflow: hidden; background: rgba(255, 255, 255, .04); display: flex; align-items: center; justify-content: center; }
#r-body .note-img-frame img, .note-img-frame img { width: 100%; height: 100%; max-height: none; margin: 0; object-fit: contain; background: #fff; border-radius: 8px; }
.qz-score { display: flex; gap: 10px; align-items: center; font-size: 14px; margin: 6px 0 12px; }
.qz-score b { font-size: 16px; }
.qz-q { margin-bottom: 16px; }
.qz-choices { display: grid; gap: 8px; margin: 8px 0; padding: 0; list-style: none; }
.qz-choices button { width: 100%; min-height: 44px; text-align: left; font: inherit; color: var(--text, inherit); padding: 10px 14px; border-radius: 10px; cursor: pointer;
  background: var(--accent-soft, rgba(145, 183, 255, .07)); border: 1px solid var(--accent-border, rgba(145, 183, 255, .3)); }
.qz-choices button:hover:not(:disabled) { background: var(--accent-hover, rgba(145, 183, 255, .18)); }
.qz-choices button:disabled { cursor: default; }
.qz-choices button.right { background: var(--good-bg, rgba(120, 220, 170, .18)); border-color: var(--good-border, rgba(120, 220, 170, .7)); }
.qz-choices button.wrong { background: var(--bad-bg, rgba(255, 120, 120, .16)); border-color: var(--bad-border, rgba(255, 120, 120, .7)); }
.qz-why[hidden] { display: none; }
.sp { margin: 12px 0 22px; padding: 14px 16px; border-radius: 14px; border: 1px solid var(--accent-border, rgba(145, 183, 255, .35)); background: var(--accent-soft, rgba(145, 183, 255, .05)); }
.sp svg { display: block; width: 100%; height: auto; margin-bottom: 8px; }
.sp-line { fill: none; stroke: var(--accent, rgba(145, 183, 255, .9)); stroke-width: 2.5; stroke-linejoin: round; }
.sp-dot { fill: var(--warn-ink, #ffd27a); stroke: var(--bg, #fff); stroke-width: 1.5; transition: cx .35s, cy .35s; }
.sp-axis { stroke: var(--line-strong, rgba(255, 255, 255, .18)); stroke-width: 1; }
.sp-tick { fill: currentColor; opacity: .65; font-size: 10px; }
.sp-name { font-weight: 650; font-size: 15.5px; color: var(--text, inherit); }
.sp-text { margin: 4px 0 10px; min-height: 2.6em; }
.sp-bar { display: flex; gap: 10px; align-items: center; font-size: 13px; }
.sp-bar input { flex: 1; min-height: 44px; accent-color: var(--warn-ink, #ffd27a); }
.sp-bar button { font: inherit; font-size: 13px; color: inherit; background: var(--accent-soft, rgba(145, 183, 255, .12)); border: 1px solid var(--accent-border, rgba(145, 183, 255, .35)); border-radius: 9px; min-height: 44px; padding: 4px 14px; cursor: pointer; }
.sp-steps { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.sp-steps button { font: inherit; font-size: 12px; color: inherit; background: none; border: 1px solid var(--line-strong, rgba(255, 255, 255, .15)); border-radius: 20px; min-height: 44px; padding: 3px 11px; cursor: pointer; opacity: .78; }
.sp-steps button.on { opacity: 1; border-color: var(--accent, #ffd27a); color: var(--accent, #ffd27a); font-weight: 600; }
.qz-check { font-size: 13px; margin: 2px 0 8px; } .qz-check b { font-size: 14px; }
.ex { margin: 12px 0 22px; padding: 14px 16px; border-radius: 14px; border: 1px solid var(--accent-border, rgba(145, 183, 255, .35)); background: var(--accent-soft, rgba(145, 183, 255, .05)); }
.ex-formula { font-family: var(--mono, ui-monospace, Consolas, monospace); font-size: 13px; opacity: .8; }
.ex-result { font-size: 20px; font-weight: 650; color: var(--text, inherit); margin: 4px 0 8px; }
.ex svg { display: block; width: 100%; height: auto; margin: 4px 0 8px; }
.ex-line { fill: none; stroke: var(--accent, rgba(145, 183, 255, .9)); stroke-width: 2.5; stroke-linejoin: round; }
.ex-dot { fill: var(--warn-ink, #ffd27a); stroke: var(--bg, #fff); stroke-width: 1.5; }
.ex-row { display: grid; grid-template-columns: minmax(90px, 30%) 1fr minmax(64px, auto); gap: 10px; align-items: center; font-size: 13.5px; }
.ex-row input { width: 100%; min-height: 44px; accent-color: var(--warn-ink, #ffd27a); }
.ex-row .ex-v { text-align: right; font-variant-numeric: tabular-nums; }
.ex-against { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; margin-bottom: 6px; }
.ex-against button, .ex-bar button { font: inherit; font-size: 12px; color: inherit; background: none; border: 1px solid var(--line-strong, rgba(255, 255, 255, .15)); border-radius: 20px; min-height: 44px; padding: 3px 12px; cursor: pointer; }
.ex-against button.on { border-color: var(--accent, #ffd27a); color: var(--accent, #ffd27a); font-weight: 600; }
.ex-bar { display: flex; justify-content: flex-end; margin-top: 6px; }
.gp-bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; font-size: 14px; margin: 6px 0 10px; }
.gp-bar b { font-size: 15px; }
.gp-tick { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; margin: -10px 2px -10px -12px; vertical-align: middle; cursor: pointer; }
.gp-tick input { width: 20px; height: 20px; margin: 0; cursor: pointer; accent-color: var(--good-border, #78dcaa); }
.guide-priorities li.gp-done > :first-child strong, .guide-priorities li.gp-done > strong:first-of-type { text-decoration: line-through; opacity: .7; }`;
const stEl = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// Each list item with an "Answer:" in italics gets its answer folded away behind "Show answer".
function practice(root) {
  for (const em of [...root.querySelectorAll('li > em')]) {
    if (!/^answer:?$/i.test(em.textContent.trim())) continue;
    const li = em.parentElement, ans = stEl('span', { className: 'qa-a', hidden: true });
    // the line break before "Answer:" (a soft break in the Markdown) is a text node; drop its trailing whitespace
    const prev = em.previousSibling;
    if (prev?.nodeType === 3) prev.textContent = prev.textContent.replace(/\s+$/, '');
    let n = em;
    while (n) { const next = n.nextSibling; ans.append(n); n = next; }
    const btn = stEl('button', { type: 'button', className: 'qa-btn', textContent: 'Show answer' });
    btn.addEventListener('click', () => { ans.hidden = !ans.hidden; btn.textContent = ans.hidden ? 'Show answer' : 'Hide answer'; });
    li.append(stEl('br'), btn, ans);
  }
}

// A "Flashcards" heading followed by Front::Back lines becomes a deck: click or Space flips, arrows move, Shuffle mixes.
function flashcards(root) {
  for (const h of [...root.querySelectorAll('h2, h3')]) {
    if (!/^flashcards\b/i.test(h.textContent.trim())) continue;
    const p = h.nextElementSibling;
    if (p?.tagName !== 'P') continue;
    let cards = parseFlashcards(p.textContent);
    if (cards.length < 2) continue;
    let at = 0, flipped = false;
    const side = stEl('span', { className: 'fc-side' }), face = stEl('span');
    const card = stEl('div', { className: 'fc-card', tabIndex: 0, role: 'button', title: 'Click or press Space or Enter to flip', 'aria-pressed': 'false' }, side, face);
    const n = stEl('span', { className: 'fc-n' });
    const show = () => {
      const c = cards[at];
      card.classList.toggle('back', flipped);
      side.textContent = flipped ? 'Answer' : 'Term';
      face.textContent = flipped ? c.back : c.front;
      card.setAttribute('aria-label', `${flipped ? 'Answer' : 'Term'}: ${flipped ? c.back : c.front}`);
      card.setAttribute('aria-pressed', String(flipped));
      n.textContent = `${at + 1} / ${cards.length}`;
    };
    const go = d => { at = (at + d + cards.length) % cards.length; flipped = false; show(); };
    const flip = () => { flipped = !flipped; show(); };
    const btn = (text, fn) => { const b = stEl('button', { type: 'button', textContent: text }); b.addEventListener('click', fn); return b; };
    card.addEventListener('click', flip);
    card.addEventListener('keydown', ev => {
      if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); flip(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); go(1); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); go(-1); }
    });
    const shuffle = () => {
      cards = cards.map(c => [Math.random(), c]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
      at = 0; flipped = false; show();
    };
    const deck = stEl('div', { className: 'fc' }, card, stEl('div', { className: 'fc-bar' }, btn('‹ Back', () => go(-1)), btn('Flip', flip), n, btn('Next ›', () => go(1)), btn('Shuffle', shuffle)));
    show();
    p.replaceWith(deck);
  }
}

// Quiz items: [{ choices: [{ text, right }], el }] from list items holding a "[ ]"/"[x]" sub-list
export function parseChoice(text) {
  const m = /^\[( |x|X)\]\s*(.*)$/s.exec(String(text).trim());
  return m ? { text: m[2].trim(), right: m[1] !== ' ' } : null;
}

// "## Quiz yourself", and the short "#### Check yourself" after each section of a unit guide: each question's choices
// become buttons; a pick is marked right or wrong, the right one lights up, the "Why:" line shows, and the score at the
// top counts up. "Try missed again" clears only the ones he got wrong; "Start over" clears them all.
function quiz(root) {
  let asked = 0;   // the question's place in the note, as quizQuestions counts them
  for (const h of [...root.querySelectorAll('h2, h3, h4')]) {
    const check = /^check yourself\b/i.test(h.textContent.trim());
    if (!check && !/^quiz yourself\b/i.test(h.textContent.trim())) continue;
    let ol = h.nextElementSibling;
    if (ol?.tagName === 'P') ol = ol.nextElementSibling;   // the "Click an answer" line
    if (ol?.tagName !== 'OL') continue;
    const qs = [];
    for (const li of ol.children) {
      const ul = [...li.children].find(c => c.tagName === 'UL');
      const choices = ul ? [...ul.children].map(c => ({ li: c, ...parseChoice(c.textContent) })).filter(c => c.text !== undefined) : [];
      if (choices.length < 2 || choices.filter(c => c.right).length !== 1) continue;
      const why = [...li.querySelectorAll('em')].find(em => /^why:?$/i.test(em.textContent.trim()))?.closest('p');
      if (why) why.classList.add('qz-why'), why.hidden = true;
      const box = stEl('ul', { className: 'qz-choices' });
      const q = { k: asked++, done: false, right: false, buttons: [], why };
      for (const c of choices) {
        const b = stEl('button', { type: 'button', textContent: c.text });
        b.addEventListener('click', () => {
          if (q.done) return;
          q.done = true; q.right = c.right;
          q.buttons.forEach((x, k) => { x.disabled = true; if (choices[k].right) x.classList.add('right'); });
          if (!c.right) b.classList.add('wrong');
          if (why) why.hidden = false;
          b.dispatchEvent(new CustomEvent('qz-answer', { bubbles: true, detail: { k: q.k, right: c.right } }));
          score();
        });
        q.buttons.push(b); box.append(stEl('li', {}, b));
      }
      ul.replaceWith(box); li.classList.add('qz-q'); qs.push(q);
    }
    if (!qs.length) continue;
    const n = stEl('b'), info = stEl('span');
    const reset = stEl('button', { type: 'button', className: 'qa-btn', textContent: 'Start over' });
    const retry = stEl('button', { type: 'button', className: 'qa-btn', textContent: 'Try missed again', hidden: true });
    const score = () => {
      const done = qs.filter(q => q.done).length, right = qs.filter(q => q.right).length;
      n.textContent = `${right} / ${qs.length}`;
      info.textContent = done === qs.length ? (right === qs.length ? 'All right!' : `${Math.round(100 * right / qs.length)}%`) : `${done} answered`;
      retry.hidden = !qs.some(q => q.done && !q.right);   // only offered once something was missed
    };
    const clear = q => { q.done = q.right = false; q.buttons.forEach(b => { b.disabled = false; b.classList.remove('right', 'wrong'); }); if (q.why) q.why.hidden = true; };
    reset.addEventListener('click', () => { qs.forEach(clear); score(); });
    retry.addEventListener('click', () => {
      const missed = qs.filter(q => q.done && !q.right);
      missed.forEach(clear); score();
      missed[0]?.buttons[0]?.focus();   // back to the first one he missed
    });
    score();
    // a section check is one or two questions, so it gets a slimmer bar than the end-of-guide quiz
    h.after(stEl('div', { className: `qz-score${check ? ' qz-check' : ''}` }, stEl('span', { textContent: check ? 'Check' : 'Score' }), n, info, retry, ...(check ? [] : [reset])));
  }
}

// A numbered step "**Name** (value): what happens" as { name, value (number or null), text }
export function parseStep(li) {
  const strong = li.querySelector('strong');
  const name = (strong?.textContent || '').trim();
  let rest = strong ? li.textContent.slice(li.textContent.indexOf(name) + name.length) : li.textContent;
  const m = /^\s*\(\s*([-+−]?\d+(?:\.\d+)?)[^)]*\)/.exec(rest);
  const value = m ? Number(m[1].replace('−', '-')) : null;
  if (m) rest = rest.slice(m[0].length);
  return { name: name || rest.trim().slice(0, 40), value, text: rest.replace(/^\s*[:\-–]\s*/, '').trim() };
}

// "## Step through: X": the steps become a slider (drag, arrows, Play). When the steps carry values, a chart of them
// is drawn above with a dot that moves to the current step, so a process plays out like an animation.
function stepThrough(root) {
  for (const h of [...root.querySelectorAll('h2, h3')]) {
    if (!/^step through\b/i.test(h.textContent.trim())) continue;
    let measureP = h.nextElementSibling, ol = measureP;
    let measure = '';
    if (measureP?.tagName === 'P' && /^measure:/i.test(measureP.textContent.trim())) { measure = measureP.textContent.trim().replace(/^measure:\s*/i, ''); ol = measureP.nextElementSibling; }
    else measureP = null;
    if (ol?.tagName !== 'OL') continue;
    const steps = [...ol.children].map(parseStep).filter(s => s.name || s.text);
    if (steps.length < 2) continue;
    const box = stEl('div', { className: 'sp' });
    const vals = steps.map(s => s.value).filter(v => v !== null);
    let dot = null, pts = [];
    if (vals.length >= 2) {
      const W = 560, H = 170, L = 42, R = 12, T = 12, B = 22;
      let lo = Math.min(...vals), hi = Math.max(...vals);
      if (lo === hi) { lo -= 1; hi += 1; }
      const pad = (hi - lo) * .1; lo -= pad; hi += pad;
      const x = k => L + (W - L - R) * (steps.length === 1 ? 0 : k / (steps.length - 1));
      const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
      // steps without a value sit at the previous step's level
      let last = vals[0];
      pts = steps.map((s, k) => { if (s.value !== null) last = s.value; return [x(k), y(last)]; });
      const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
      const sv = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); if (text !== undefined) e.textContent = text; svg.append(e); return e; };
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', measure || 'chart of the steps');
      sv('line', { class: 'sp-axis', x1: L, y1: T, x2: L, y2: H - B });
      sv('line', { class: 'sp-axis', x1: L, y1: H - B, x2: W - R, y2: H - B });
      if (lo < 0 && hi > 0) sv('line', { class: 'sp-axis', x1: L, y1: y(0), x2: W - R, y2: y(0), 'stroke-dasharray': '3 4' });
      const fmt = v => Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
      for (const v of [hi - pad, lo + pad]) sv('text', { class: 'sp-tick', x: L - 6, y: y(v) + 3, 'text-anchor': 'end' }, fmt(v));
      steps.forEach((s, k) => sv('text', { class: 'sp-tick', x: x(k), y: H - 7, 'text-anchor': 'middle' }, k + 1));
      sv('polyline', { class: 'sp-line', points: pts.map(p => p.join(',')).join(' ') });
      if (measure) sv('text', { class: 'sp-tick', x: L + 6, y: T + 10 }, measure);
      dot = sv('circle', { class: 'sp-dot', r: 7, cx: pts[0][0], cy: pts[0][1] });
      box.append(svg);
    } else if (measure) box.append(stEl('div', { className: 'sp-tick', textContent: measure }));
    const name = stEl('div', { className: 'sp-name' }), text = stEl('div', { className: 'sp-text' });
    const range = stEl('input', { type: 'range', min: 0, max: steps.length - 1, step: 1, value: 0 });
    range.setAttribute('aria-label', 'Step');
    const n = stEl('span'), chips = stEl('div', { className: 'sp-steps' });
    let at = 0, timer = null;
    const show = k => {
      at = Math.max(0, Math.min(steps.length - 1, k)); range.value = at;
      const s = steps[at];
      name.textContent = `${at + 1}. ${s.name}${s.value !== null ? `  (${s.value})` : ''}`; text.textContent = s.text;
      n.textContent = `${at + 1} / ${steps.length}`;
      if (dot) { dot.setAttribute('cx', pts[at][0]); dot.setAttribute('cy', pts[at][1]); }
      [...chips.children].forEach((c, j) => c.classList.toggle('on', j === at));
    };
    const play = stEl('button', { type: 'button', textContent: '▶ Play' });
    const stop = () => { clearInterval(timer); timer = null; play.textContent = '▶ Play'; };
    play.addEventListener('click', () => {
      if (timer) return stop();
      if (at === steps.length - 1) show(0);
      play.textContent = '❚❚ Pause';
      timer = setInterval(() => { if (at >= steps.length - 1 || !box.isConnected) stop(); else show(at + 1); }, 1800);
    });
    range.addEventListener('input', () => { stop(); show(Number(range.value)); });
    steps.forEach((s, j) => { const c = stEl('button', { type: 'button', textContent: s.name.slice(0, 28) }); c.addEventListener('click', () => { stop(); show(j); }); chips.append(c); });
    box.append(name, text, stEl('div', { className: 'sp-bar' }, play, range, n), chips);
    show(0);
    measureP?.remove();
    ol.replaceWith(box);
  }
}

// "Explore: X" (any heading level): the formula, its result line and its input list become a live calculator. Each input
// gets a slider; the result updates as he drags, and a graph shows the result across one input's range (he picks which)
// with a dot at the current value, so he sees how the result depends on it. If anything doesn't parse, the Markdown is
// left as it is (still readable). The "*Try:*" line under it stays where it is.
function explore(root) {
  for (const h of [...root.querySelectorAll('h2, h3, h4')]) {
    const title = /^explore:\s*(.*)$/i.exec(h.textContent.trim());
    if (!title) continue;
    const labeled = (el, word) => el?.tagName === 'P' && new RegExp(`^${word}:?$`, 'i').test(el.querySelector('em')?.textContent.trim() || '');
    const formulaP = h.nextElementSibling;
    if (!labeled(formulaP, 'formula') || !formulaP.querySelector('code')) continue;
    let resultP = formulaP.nextElementSibling, list = resultP;
    if (labeled(resultP, 'result')) list = resultP.nextElementSibling; else resultP = null;
    if (list?.tagName !== 'UL') continue;
    // "acceleration, m/s²": the last comma separates the unit, if there is one
    const resultText = resultP ? resultP.textContent.trim().replace(/^result:\s*/i, '') : '';
    const cut = resultText.lastIndexOf(',');
    const x = exCheck({ title: title[1], formula: formulaP.querySelector('code').textContent,
      output: { name: cut > 0 ? resultText.slice(0, cut) : resultText, unit: cut > 0 ? resultText.slice(cut + 1) : '' },
      inputs: [...list.children].map(li => exParseInput(li.textContent)).filter(Boolean) });
    if (!x) continue;
    const values = Object.fromEntries(x.inputs.map(p => [p.symbol, p.value]));
    let against = x.inputs[0].symbol;
    const box = stEl('div', { className: 'ex' });
    const result = stEl('div', { className: 'ex-result', role: 'status' });
    result.setAttribute('aria-live', 'polite');
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    const W = 560, H = 190, L = 54, R = 14, T = 12, B = 34;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('role', 'img');
    const sv = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); if (text !== undefined) e.textContent = text; svg.append(e); return e; };
    const withUnit = (sym, unit) => (unit ? `${sym} (${unit})` : sym);
    // redrawn on every change: holding the other inputs at their new values changes the curve's shape too
    const draw = () => {
      svg.replaceChildren();
      const p = x.inputs.find(q => q.symbol === against), runs = exSweep(x, against, values);
      const ys = runs.flat().map(pt => pt[1]);
      if (!ys.length) { svg.style.display = 'none'; return; }
      svg.style.display = '';
      let lo = Math.min(...ys), hi = Math.max(...ys);
      if (lo === hi) { lo -= Math.abs(lo) * .1 || 1; hi += Math.abs(hi) * .1 || 1; }
      const px = v => L + (W - L - R) * (v - p.min) / (p.max - p.min), py = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
      sv('line', { class: 'sp-axis', x1: L, y1: T, x2: L, y2: H - B });
      sv('line', { class: 'sp-axis', x1: L, y1: H - B, x2: W - R, y2: H - B });
      if (lo < 0 && hi > 0) sv('line', { class: 'sp-axis', x1: L, y1: py(0), x2: W - R, y2: py(0), 'stroke-dasharray': '3 4' });
      sv('text', { class: 'sp-tick', x: L - 6, y: T + 8, 'text-anchor': 'end' }, exFormat(hi));
      sv('text', { class: 'sp-tick', x: L - 6, y: H - B, 'text-anchor': 'end' }, exFormat(lo));
      sv('text', { class: 'sp-tick', x: L, y: H - B + 14, 'text-anchor': 'start' }, exFormat(p.min));
      sv('text', { class: 'sp-tick', x: W - R, y: H - B + 14, 'text-anchor': 'end' }, exFormat(p.max));
      sv('text', { class: 'sp-tick', x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, withUnit(p.symbol, p.unit));
      sv('text', { class: 'sp-tick', x: L + 6, y: T + 8 }, withUnit(x.output, x.outputUnit));
      for (const run of runs) sv('polyline', { class: 'ex-line', points: run.map(([a, b]) => `${px(a).toFixed(1)},${py(b).toFixed(1)}`).join(' ') });
      const y = x.fn(values);
      if (Number.isFinite(y)) sv('circle', { class: 'ex-dot', r: 7, cx: px(values[against]), cy: py(y) });
      svg.setAttribute('aria-label', `Graph of ${withUnit(x.output, x.outputUnit)} as ${p.symbol} goes from ${exFormat(p.min)} to ${exFormat(p.max)}`);
    };
    const showResult = () => {
      const y = x.fn(values);
      result.textContent = `${x.output} = ${exFormat(y)}${Number.isFinite(y) && x.outputUnit ? ` ${x.outputUnit}` : ''}${x.outputName ? `  (${x.outputName})` : ''}`;
    };
    const update = () => { showResult(); draw(); };
    const chips = stEl('div', { className: 'ex-against' });
    if (x.inputs.length > 1) {
      chips.append(stEl('span', { textContent: 'Graph against' }));
      for (const p of x.inputs) {
        const c = stEl('button', { type: 'button', textContent: p.symbol, title: p.name || p.symbol });
        c.addEventListener('click', () => { against = p.symbol; [...chips.querySelectorAll('button')].forEach(b => b.classList.toggle('on', b === c)); draw(); });
        c.classList.toggle('on', p.symbol === against);
        chips.append(c);
      }
    }
    const rows = x.inputs.map(p => {
      const range = stEl('input', { type: 'range', min: p.min, max: p.max, step: p.step, value: p.value });
      range.setAttribute('aria-label', `${p.name || p.symbol}${p.unit ? `, ${p.unit}` : ''}`);
      const v = stEl('span', { className: 'ex-v' });
      const show = () => { v.textContent = `${exFormat(values[p.symbol])}${p.unit ? ` ${p.unit}` : ''}`; };
      range.addEventListener('input', () => { values[p.symbol] = Number(range.value); show(); update(); });
      show();
      return { p, range, show, row: stEl('label', { className: 'ex-row' }, stEl('span', {}, stEl('b', { textContent: p.symbol }), p.name ? ` ${p.name}` : ''), range, v) };
    });
    const reset = stEl('button', { type: 'button', textContent: 'Reset' });
    reset.addEventListener('click', () => { for (const r of rows) { values[r.p.symbol] = r.p.value; r.range.value = r.p.value; r.show(); } update(); });
    box.append(stEl('div', { className: 'ex-formula', textContent: x.formula }), result, svg, chips, ...rows.map(r => r.row), stEl('div', { className: 'ex-bar' }, reset));
    update();
    resultP?.remove(); list.remove();
    formulaP.replaceWith(box);
  }
}

export function renderStudy(root) {
  if (!root.querySelector('li > em, h2, h3')) return;
  if (!document.getElementById('st-style')) document.head.append(Object.assign(document.createElement('style'), { id: 'st-style', textContent: ST_STYLE + ST_MORE }));
  practice(root);
  flashcards(root);
  quiz(root);
  stepThrough(root);
  explore(root);
}

// Presentation only: retain the heading text so the study activity recognizers keep working.
export function decorateGuide(root) {
  for (const h of root.querySelectorAll('h2, h3')) {
    const next = h.nextElementSibling;
    if (/^what to study first\b/i.test(h.textContent) && next?.tagName === 'OL') next.classList.add('guide-priorities');
    if (/^(big picture|key idea|what the teacher stressed)/i.test(h.textContent) && next) next.classList.add('guide-callout');
    if (!/^key terms\b/i.test(h.textContent) || next?.tagName !== 'UL') continue;
    if ([...next.children].some(li => !li.querySelector('strong'))) continue;
    const table = stEl('table'), tbody = stEl('tbody');
    table.append(stEl('thead', {}, stEl('tr', {}, stEl('th', { textContent: 'Term', scope: 'col' }), stEl('th', { textContent: 'Meaning', scope: 'col' }))), tbody);
    for (const li of [...next.children]) {
      const term = li.querySelector('strong');
      if (!term) continue;
      const th = stEl('th', { scope: 'row', textContent: term.textContent });
      term.remove();
      if (li.firstChild?.nodeType === 3) li.firstChild.textContent = li.firstChild.textContent.replace(/^\s*:\s*/, '');
      const td = stEl('td'); td.append(...li.childNodes); tbody.append(stEl('tr', {}, th, td));
    }
    if (tbody.children.length) next.replaceWith(table);
  }
  for (const quote of root.querySelectorAll('blockquote')) {
    const label = quote.querySelector('strong')?.textContent || '';
    if (/^worked example:/i.test(label)) quote.classList.add('guide-example');
    if (/^watch out:/i.test(label)) quote.classList.add('guide-pitfall');
  }
  for (const img of root.querySelectorAll('p > img:only-child')) {
    const p = img.parentElement;
    if (p.textContent.trim()) continue;
    const caption = p.nextElementSibling;
    const fig = stEl('figure', { className: 'guide-figure' });
    const frame = stEl('div', { className: 'note-img-frame' });
    img.loading = 'lazy'; img.decoding = 'async';
    frame.append(img);
    fig.append(frame);
    if (caption?.tagName === 'P' && caption.firstElementChild?.tagName === 'EM') {
      const text = stEl('figcaption'); text.append(...caption.childNodes); fig.append(text); caption.remove();
    }
    p.replaceWith(fig);
  }
}

// ---- "What to study first" as a checklist he ticks off as each priority is ready (remembered per guide) ----
// A priority is known by its topic text, so a ticked topic stays ticked when the guide is rebuilt with the same topic,
// and a new or reworded topic starts unticked.
export function priorityId(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 160);
}
export function readyLabel(done, total) {
  return total && done === total ? `All ${total} ready` : `${done} of ${total} ready`;
}
// Keep only ticks for topics still in the guide, in guide order, without duplicates.
export function keptTicks(saved, ids) {
  const have = new Set(Array.isArray(saved) ? saved.map(priorityId) : []);
  return [...new Set(ids)].filter(id => id && have.has(id));
}
const localStore = {
  get(name, fallback) { try { const v = localStorage.getItem(name); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(name, value) { try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* storage blocked: not remembered */ } },
};
// Run on the live guide (after decorateGuide marked the list), not on the copy that is shared or exported.
export function priorityChecklist(root, key, store = localStore) {
  const ol = root.querySelector('ol.guide-priorities');
  if (!ol || !key || ol.dataset.gpReady) return;
  const items = [...ol.children].filter(li => li.tagName === 'LI').map(li => {
    const topic = li.querySelector('strong')?.textContent || li.textContent;
    return { li, id: priorityId(topic), topic: String(topic).replace(/\s+/g, ' ').trim() };
  }).filter(x => x.id);
  if (!items.length) return;
  ol.dataset.gpReady = '1';
  let ticked = new Set(keptTicks(store.get(key, []), items.map(x => x.id)));
  const n = stEl('b'), clear = stEl('button', { type: 'button', className: 'qa-btn', textContent: 'Clear ticks' });
  const boxes = [];
  const sync = () => {
    for (const { li, id } of items) li.classList.toggle('gp-done', ticked.has(id));
    boxes.forEach(({ box, id }) => { box.checked = ticked.has(id); });
    n.textContent = readyLabel(items.filter(x => ticked.has(x.id)).length, items.length);
    clear.hidden = !ticked.size;
  };
  const save = () => store.set(key, items.map(x => x.id).filter(id => ticked.has(id)));
  for (const { li, id, topic } of items) {
    const box = stEl('input', { type: 'checkbox' });
    box.setAttribute('aria-label', `Ready: ${topic}`);
    box.addEventListener('change', () => { if (box.checked) ticked.add(id); else ticked.delete(id); save(); sync(); });
    boxes.push({ box, id });
    const host = li.firstElementChild?.tagName === 'P' ? li.firstElementChild : li;
    host.prepend(stEl('label', { className: 'gp-tick', title: 'Tick when you can do the "Ready when" check without looking' }, box));
  }
  clear.addEventListener('click', () => { ticked = new Set(); save(); sync(); });
  ol.before(stEl('div', { className: 'gp-bar' }, stEl('span', { textContent: 'Your progress' }), n, clear));
  sync();
}

// ---- Spaced-repetition Study Mode helpers (pure, localStorage-backed) ----
const SR_DAY = 86_400_000;
export const STUDY_RATINGS = ['again', 'hard', 'good', 'easy'];

const normCardText = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function cardKey(unitPath, front) {
  return `${String(unitPath || '')}::${normCardText(front)}`;
}

// Extract Front::Back flashcards from "## Flashcards" sections (with optional "## Key terms" fallback for guides/packs).
export function extractFlashcards(markdown, sourceTitle = '', { fallbackKeyTerms = false } = {}) {
  const lines = String(markdown || '').split(/\r?\n/);
  const cards = [];
  let inFence = false, inFlashcards = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^#{2,3}\s+flashcards\b/i.test(line)) { inFlashcards = true; continue; }
    if (/^#{1,6}\s+/.test(line)) { inFlashcards = false; continue; }
    if (!inFlashcards || !line || !line.includes('::')) continue;
    const k = line.indexOf('::');
    const front = line.slice(0, k).trim(), back = line.slice(k + 2).trim();
    if (front && back) cards.push({ front, back, source: sourceTitle });
  }
  if (!cards.length && fallbackKeyTerms) {
    let inTerms = false;
    inFence = false;
    for (const raw of lines) {
      const line = raw.trim();
      if (/^```/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      if (/^#{2,3}\s+key terms\b/i.test(line)) { inTerms = true; continue; }
      if (/^#{1,6}\s+/.test(line)) { inTerms = false; continue; }
      if (!inTerms) continue;
      const m = /^[-*]\s+\*\*(.+?)\*\*\s*(?::|—|-)\s*(.+)$/.exec(line);
      if (m && m[1].trim() && m[2].trim()) cards.push({ front: m[1].trim(), back: m[2].trim(), source: sourceTitle });
    }
  }
  return cards;
}

// Convert rendered note HTML (e.g. study-pack notes without raw markdown) into lines for extractFlashcards.
export function extractFlashcardsFromHtml(html, sourceTitle = '', opts = {}) {
  const decode = s => s.replace(/&(amp|lt|gt|quot|#0*39|#x0*27);/gi, (_, entity) => {
    switch (entity.toLowerCase()) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      default: return "'";
    }
  });
  const text = String(html || '')
    .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, '')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, inner) => `\n${'#'.repeat(Number(lvl))} ${inner}\n`)
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return extractFlashcards(decode(text), sourceTitle, opts);
}

// Build a unit's deduplicated flashcard deck from its study guide and linked study-pack / note pages.
export function unitFlashcards(nodes, unit) {
  if (!unit || !Array.isArray(nodes)) return [];
  const unitPath = nodes[unit.i]?.path || unit.name || '';
  const candidates = [];
  if (unit.guide != null && nodes[unit.guide]) {
    candidates.push({ idx: unit.guide, label: 'Study guide' });
  }
  const sortNewest = list => [...list].sort((a, b) => {
    const ap = nodes[a]?.meta?.source === 'study-pack' ? 1 : 0;
    const bp = nodes[b]?.meta?.source === 'study-pack' ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return Math.max(nodes[b]?.updated || 0, nodes[b]?.created || 0) - Math.max(nodes[a]?.updated || 0, nodes[a]?.created || 0);
  });
  for (const leafKey of ['notes', 'files']) {
    const leaf = unit.leaves?.find(l => l.key === leafKey);
    for (const idx of sortNewest(leaf?.notes || [])) {
      if (nodes[idx]) candidates.push({ idx, label: nodes[idx].title || 'Note' });
    }
  }
  if (unit.i != null && nodes[unit.i]) {
    candidates.push({ idx: unit.i, label: 'Unit page' });
  }

  const seen = new Set();
  const out = [];
  for (const { idx, label } of candidates) {
    const n = nodes[idx];
    const src = n.meta?.source || '';
    const fallbackKeyTerms = src === 'unit-guide' || src === 'study-pack';
    const extracted = n.markdown
      ? extractFlashcards(n.markdown, label, { fallbackKeyTerms })
      : extractFlashcardsFromHtml(n.html, label, { fallbackKeyTerms });
    for (const c of extracted) {
      const norm = normCardText(c.front);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push({ id: cardKey(unitPath, c.front), front: c.front, back: c.back, source: c.source, noteIndex: idx });
    }
  }
  return out;
}

export function defaultCardProgress() {
  return { reps: 0, interval: 0, ease: 2.5, due: 0, lapses: 0, lastRating: '', lastSeen: 0, seen: 0 };
}

export function isWeakCard(state) {
  if (!state || !state.seen) return false;
  if (state.lastRating === 'again' || state.lastRating === 'hard') return true;
  if (state.lapses > 0 && state.reps < 2) return true;
  return (state.ease ?? 2.5) < 2.0;
}

export function isCardDue(state, nowMs = Date.now()) {
  if (!state || !state.seen) return true;
  return (state.due || 0) <= nowMs;
}

export function isCardMastered(state) {
  return Boolean(state && state.seen > 0 && state.reps >= 2 && (state.interval || 0) >= 3 && !isWeakCard(state));
}

export function reviewCard(prev, rating, nowMs = Date.now()) {
  const s = { ...defaultCardProgress(), ...(prev || {}) };
  const r = STUDY_RATINGS.includes(rating) ? rating : 'good';
  s.seen += 1;
  s.lastSeen = nowMs;
  s.lastRating = r;
  if (r === 'again') {
    s.reps = 0;
    s.interval = 0;
    s.lapses += 1;
    s.ease = Math.max(1.3, Number((s.ease - 0.2).toFixed(2)));
    s.due = nowMs;
  } else if (r === 'hard') {
    s.reps = Math.max(1, s.reps);
    s.interval = s.interval > 0 ? Math.max(1, Math.round(s.interval * 1.2)) : 1;
    s.ease = Math.max(1.3, Number((s.ease - 0.15).toFixed(2)));
    s.due = nowMs + s.interval * SR_DAY;
  } else if (r === 'good') {
    s.reps += 1;
    s.interval = s.reps === 1 ? 1 : s.reps === 2 ? 3 : Math.max(1, Math.round((s.interval || 1) * s.ease));
    s.due = nowMs + s.interval * SR_DAY;
  } else {
    s.reps += 1;
    s.interval = s.reps === 1 ? 3 : s.reps === 2 ? 6 : Math.max(2, Math.round((s.interval || 1) * s.ease * 1.3));
    s.ease = Math.min(3.0, Number((s.ease + 0.15).toFixed(2)));
    s.due = nowMs + s.interval * SR_DAY;
  }
  return s;
}

export function previewIntervals(prev, nowMs = Date.now()) {
  const fmt = d => (d <= 0 ? 'Now' : d === 1 ? '1d' : `${d}d`);
  return {
    again: 'Now',
    hard: fmt(reviewCard(prev, 'hard', nowMs).interval),
    good: fmt(reviewCard(prev, 'good', nowMs).interval),
    easy: fmt(reviewCard(prev, 'easy', nowMs).interval),
  };
}

export function buildStudyQueue(cards, progressMap = {}, mode = 'due', nowMs = Date.now()) {
  const list = Array.isArray(cards) ? cards : [];
  const stateOf = c => progressMap[c.id] || null;
  if (mode === 'weak') {
    return list
      .filter(c => isWeakCard(stateOf(c)))
      .sort((a, b) => {
        const sa = stateOf(a), sb = stateOf(b);
        return (sb.lapses - sa.lapses) || (sa.ease - sb.ease) || (sa.due - sb.due);
      });
  }
  if (mode === 'all') {
    return [...list].sort((a, b) => {
      const sa = stateOf(a), sb = stateOf(b);
      const wa = isWeakCard(sa) ? 0 : isCardDue(sa, nowMs) ? 1 : 2;
      const wb = isWeakCard(sb) ? 0 : isCardDue(sb, nowMs) ? 1 : 2;
      return wa - wb || ((sa?.due || 0) - (sb?.due || 0));
    });
  }
  // Default 'due' mode: weak due cards first, then overdue/due reviews, then unseen new cards
  return list
    .filter(c => isCardDue(stateOf(c), nowMs))
    .sort((a, b) => {
      const sa = stateOf(a), sb = stateOf(b);
      const rank = s => (isWeakCard(s) ? 0 : s?.seen ? 1 : 2);
      return rank(sa) - rank(sb) || ((sa?.due || 0) - (sb?.due || 0));
    });
}

export function studyLocalDay(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// The calendar day before, also on the 25-hour day in fall, when 24 hours ago can still be today
const studyDayBefore = nowMs => { const d = new Date(nowMs); d.setDate(d.getDate() - 1); return studyLocalDay(d.getTime()); };

export function effectiveStreak(streak, nowMs = Date.now()) {
  if (!streak || !streak.count || !streak.lastDay) return 0;
  const today = studyLocalDay(nowMs);
  const yesterday = studyDayBefore(nowMs);
  return (streak.lastDay === today || streak.lastDay === yesterday) ? streak.count : 0;
}

export function recordStudyDay(prevStreak, nowMs = Date.now()) {
  const today = studyLocalDay(nowMs);
  const yesterday = studyDayBefore(nowMs);
  const s = prevStreak && typeof prevStreak === 'object' ? prevStreak : { count: 0, lastDay: '', best: 0, todayCards: 0 };
  let count = s.count || 0;
  let todayCards = s.todayCards || 0;
  if (s.lastDay === today) {
    count = Math.max(1, count);
    todayCards += 1;
  } else if (s.lastDay === yesterday) {
    count += 1;
    todayCards = 1;
  } else {
    count = 1;
    todayCards = 1;
  }
  return { count, lastDay: today, best: Math.max(s.best || 0, count), todayCards };
}

export function unitStudyStats(cards, progressMap = {}, nowMs = Date.now()) {
  const total = cards.length;
  let due = 0, weak = 0, mastered = 0;
  for (const c of cards) {
    const st = progressMap[c.id];
    if (isCardDue(st, nowMs)) due += 1;
    if (isWeakCard(st)) weak += 1;
    if (isCardMastered(st)) mastered += 1;
  }
  return { total, due, weak, mastered };
}

// ---- Daily mix: a short session across every course ----
// Cards he is weak on come first, then ones due for review, from any unit. The rest is filled with new cards, only from
// units he is on now or that have a test within three weeks, nearest test first. Courses take turns, so subjects mix.
// units: [{ cards, course, label, now, testIn }]; testIn is days until the unit's next test, or null.
export function dailyMix(units, progressMap = {}, nowMs = Date.now(), size = 15) {
  const near = u => u.testIn !== null && u.testIn !== undefined && u.testIn >= 0 && u.testIn <= 21;
  const tiers = [[], [], []], seen = new Set();
  const ordered = [...units].sort((a, b) => (near(a) ? a.testIn : 99) - (near(b) ? b.testIn : 99) || Number(b.now) - Number(a.now));
  for (const u of ordered) {
    for (const c of u.cards) {
      const state = progressMap[c.id];
      if (seen.has(c.id) || !isCardDue(state, nowMs)) continue;
      const tier = isWeakCard(state) ? 0 : state?.seen ? 1 : near(u) || u.now ? 2 : -1;
      if (tier < 0) continue;
      seen.add(c.id);
      tiers[tier].push({ ...c, course: u.course, source: u.label, due: state?.due || 0 });
    }
  }
  const out = [];
  for (const tier of tiers) {
    const byCourse = new Map();
    for (const c of tier) { if (!byCourse.has(c.course)) byCourse.set(c.course, []); byCourse.get(c.course).push(c); }
    const lanes = [...byCourse.values()].map(lane => lane.sort((a, b) => a.due - b.due));
    while (out.length < size && lanes.some(l => l.length)) for (const lane of lanes) if (lane.length && out.length < size) out.push(lane.shift());
  }
  return out.map(({ due, ...c }) => c);
}

// A deck as the text file Anki imports (File > Import): its "#" lines name the deck, so there is nothing to set up there.
// $...$ math becomes \(...\), which Anki draws.
export function ankiText(cards, deck) {
  const plain = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const field = s => `"${plain(s).replace(/\$\$(.+?)\$\$/g, '\\[$1\\]').replace(/\$([^$\d\s][^$]*?|\d[^$]*?[\\^_=+][^$]*?)\$/g, '\\($1\\)').replace(/"/g, '""')}"`;
  return ['#separator:tab', '#html:false', `#deck:Second Brain::${plain(deck)}`, '#columns:Front\tBack',
    ...cards.map(c => `${field(c.front)}\t${field(c.back)}`)].join('\n') + '\n';
}
