// Study interactivity in the reader, made from plain Markdown that stays readable anywhere else (the brain connector,
// a text editor, a shared file): practice questions whose "*Answer:*" line is hidden behind a button, and a
// "## Flashcards" section of Front::Back lines that becomes a deck to flip through. The unit study guides and the
// lecture study packs write both. Runs on the reader's already-sanitized note body; text is moved as nodes, never as HTML.

// Front::Back lines as [{ front, back }]; lines without "::" are skipped.
export function parseFlashcards(text) {
  return String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l.includes('::'))
    .map(l => { const k = l.indexOf('::'); return { front: l.slice(0, k).trim(), back: l.slice(k + 2).trim() }; })
    .filter(c => c.front && c.back);
}

const ST_STYLE = `
.qa-btn, .fc-bar button { font: inherit; font-size: 12px; color: inherit; background: rgba(145, 183, 255, .12); border: 1px solid rgba(145, 183, 255, .35);
  border-radius: 7px; padding: 2px 9px; margin: 4px 0 2px; cursor: pointer; }
.qa-btn:hover, .fc-bar button:hover { background: rgba(145, 183, 255, .22); }
.qa-a { display: block; margin-top: 3px; }
.qa-a[hidden] { display: none; }
.fc { margin: 12px 0 18px; }
.fc-card { position: relative; min-height: 120px; display: flex; align-items: center; justify-content: center; text-align: center; padding: 20px 24px;
  border-radius: 12px; border: 1px solid rgba(145, 183, 255, .4); background: rgba(145, 183, 255, .08); cursor: pointer; user-select: none; font-size: 15px; }
.fc-card.back { background: rgba(120, 220, 170, .1); border-color: rgba(120, 220, 170, .45); }
.fc-card:focus-visible { outline: 2px solid rgba(145, 183, 255, .8); }
.fc-side { position: absolute; top: 7px; left: 11px; font-size: 11px; opacity: .6; }
.fc-bar { display: flex; gap: 8px; align-items: center; justify-content: center; margin-top: 8px; font-size: 12px; }
.fc-bar .fc-n { opacity: .7; min-width: 60px; text-align: center; }`;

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
    const card = stEl('div', { className: 'fc-card', tabIndex: 0, role: 'button', title: 'Click or press Space to flip' }, side, face);
    const n = stEl('span', { className: 'fc-n' });
    const show = () => {
      const c = cards[at];
      card.classList.toggle('back', flipped);
      side.textContent = flipped ? 'Answer' : 'Term';
      face.textContent = flipped ? c.back : c.front;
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

export function renderStudy(root) {
  if (!root.querySelector('li > em, h2, h3')) return;
  if (!document.getElementById('st-style')) document.head.append(Object.assign(document.createElement('style'), { id: 'st-style', textContent: ST_STYLE }));
  practice(root);
  flashcards(root);
}
