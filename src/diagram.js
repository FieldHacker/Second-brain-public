// Diagrams in notes: a ```mermaid flowchart block (the unit study guides write them) is drawn as an SVG in the reader,
// offline and without Mermaid itself. Only flowcharts are drawn: nodes with labels, arrows with optional labels, top-down
// or left-to-right. Anything else stays a code block. Click a box to light up what it connects to; click it again to clear.
// A list right after the diagram (after its caption, if any) of "- **Box label**: what it is" lines becomes the boxes'
// explanations: clicking a box shows its line, and the list itself moves into the drawing. "Quiz me" hides every label
// so the user can name each box before clicking it to check.

// A flowchart as { dir: 'TD' | 'LR', nodes: Map(id -> label), edges: [{ from, to, label }] }, or null if it isn't one.
export function parseFlowchart(text) {
  const lines = String(text).split(/\r?\n/).map(l => l.replace(/%%.*$/, '').replace(/;\s*$/, '').trim()).filter(Boolean);
  const head = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(lines[0] || '');
  if (!head) return null;
  const g = { dir: /^(LR|RL)$/i.test(head[1]) ? 'LR' : 'TD', nodes: new Map(), edges: [] };
  const CLOSE = { '([': '])', '[[': ']]', '((': '))', '[(': ')]', '[': ']', '(': ')', '{': '}', '>': ']' };
  const tidy = s => s.replace(/^"|"$/g, '').replace(/#quot;/g, '"').replace(/<br\s*\/?>/gi, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  // one node at `s`: [id, label or null, rest of the line] or null
  const node = s => {
    const m = /^([A-Za-z_]\w*)\s*(\(\[|\[\[|\(\(|\[\(|\[|\(|\{|>(?!>))?/.exec(s);
    if (!m || /^(end|subgraph)$/i.test(m[1])) return null;
    let rest = s.slice(m[0].length), label = null;
    if (m[2]) {
      const close = CLOSE[m[2]], quoted = rest.startsWith('"');
      const at = quoted ? rest.indexOf(`"${close}`, 1) + 1 : rest.indexOf(close);
      if (at <= 0) return null;
      label = tidy(rest.slice(0, at)); rest = rest.slice(at + close.length);
    }
    return [m[1], label, rest.trim()];
  };
  const arrow = s => {
    let m;
    if ((m = /^(?:-->|==>|-\.->)\s*\|([^|]*)\|\s*/.exec(s))) return [tidy(m[1]), s.slice(m[0].length)];
    if ((m = /^--\s+([^-][^>]*?)\s+-->\s*/.exec(s))) return [tidy(m[1]), s.slice(m[0].length)];
    if ((m = /^(?:-->|---|==>|-\.->|-\.-|--[ox])\s*/.exec(s))) return ['', s.slice(m[0].length)];
    return null;
  };
  const add = (id, label) => { if (!g.nodes.has(id) || (label && g.nodes.get(id) === id)) g.nodes.set(id, label || g.nodes.get(id) || id); };
  for (const line of lines.slice(1)) {
    if (/^(subgraph|end|classDef|class|style|click|linkStyle|direction)\b/i.test(line)) continue;
    let n = node(line);
    if (!n) continue;
    const found = [[n[0], n[1]]], links = [];
    let rest = n[2];
    while (rest) {
      const a = arrow(rest); if (!a) break;
      const next = node(a[1]); if (!next) break;
      links.push([found[found.length - 1][0], next[0], a[0]]); found.push([next[0], next[1]]); rest = next[2];
    }
    if (rest && !links.length && found.length === 1 && n[1] === null) continue;   // not a node or a link
    for (const [id, label] of found) add(id, label);
    for (const [from, to, label] of links) g.edges.push({ from, to, label });
  }
  return g.nodes.size ? g : null;
}

// Label lines of at most `max` characters, four lines at most.
export function dgWrap(text, max = 22) {
  const out = []; let cur = '';
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    if (cur && cur.length + 1 + w.length > max) { out.push(cur); cur = ''; }
    cur = cur ? `${cur} ${w}` : w.length > max ? `${w.slice(0, max - 1)}…` : w;
  }
  if (cur) out.push(cur);
  return out.length > 4 ? [...out.slice(0, 3), `${out[3].slice(0, max - 1)}…`] : out;
}

// Positions: layers along the flow (longest path, cycles broken), order inside a layer by the neighbours' average place.
export function layoutFlowchart(g) {
  const ids = [...g.nodes.keys()], at = new Map(ids.map((id, k) => [id, k]));
  const edges = g.edges.filter(e => at.has(e.from) && at.has(e.to) && e.from !== e.to);
  const out = new Map(ids.map(id => [id, []]));
  edges.forEach(e => out.get(e.from).push(e.to));
  // drop back edges (found by a depth-first walk) for the layering only
  const state = new Map(), back = new Set();
  const visit = id => { state.set(id, 1); for (const t of out.get(id)) { if (state.get(t) === 1) back.add(`${id}>${t}`); else if (!state.get(t)) visit(t); } state.set(id, 2); };
  ids.forEach(id => { if (!state.get(id)) visit(id); });
  const dag = edges.filter(e => !back.has(`${e.from}>${e.to}`));
  const layer = new Map(ids.map(id => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let moved = false;
    for (const e of dag) if (layer.get(e.to) < layer.get(e.from) + 1) { layer.set(e.to, layer.get(e.from) + 1); moved = true; }
    if (!moved) break;
  }
  const layers = [];
  ids.forEach(id => (layers[layer.get(id)] ||= []).push(id));
  const pos = new Map();
  const place = () => layers.forEach(l => l.forEach((id, k) => pos.set(id, k)));
  place();
  const avg = (id, dir) => {
    const ns = dag.filter(e => (dir ? e.to : e.from) === id).map(e => pos.get(dir ? e.from : e.to));
    return ns.length ? ns.reduce((s, x) => s + x, 0) / ns.length : pos.get(id);
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    const order = down ? layers.slice(1) : layers.slice(0, -1).reverse();
    for (const l of order) { const key = new Map(l.map(id => [id, avg(id, down)])); l.sort((a, b) => key.get(a) - key.get(b) || at.get(a) - at.get(b)); l.forEach((id, k) => pos.set(id, k)); }
  }
  const TD = g.dir !== 'LR', GAP_ALONG = TD ? 46 : 64, GAP_ACROSS = TD ? 22 : 18, PAD = 12;
  const box = new Map(ids.map(id => { const lines = dgWrap(g.nodes.get(id)); return [id, { id, lines, w: Math.max(70, Math.max(...lines.map(l => l.length)) * 6.6 + 24), h: lines.length * 15 + 16 }]; }));
  const along = b => (TD ? b.h : b.w), across = b => (TD ? b.w : b.h);
  const thick = layers.map(l => Math.max(...l.map(id => along(box.get(id)))));
  const spans = layers.map(l => l.reduce((s, id) => s + across(box.get(id)), 0) + GAP_ACROSS * (l.length - 1));
  const wide = Math.max(...spans);
  let a = PAD;
  layers.forEach((l, k) => {
    let c = PAD + (wide - spans[k]) / 2;
    for (const id of l) {
      const b = box.get(id), mid = a + (thick[k] - along(b)) / 2;
      if (TD) { b.x = c; b.y = mid; } else { b.x = mid; b.y = c; }
      c += across(b) + GAP_ACROSS;
    }
    a += thick[k] + GAP_ALONG;
  });
  const width = Math.ceil(TD ? wide + 2 * PAD : a - GAP_ALONG + PAD), height = Math.ceil(TD ? a - GAP_ALONG + PAD : wide + 2 * PAD);
  const lines = edges.map(e => {
    const s = box.get(e.from), t = box.get(e.to);
    const forward = layer.get(e.to) > layer.get(e.from);
    let p0, p3;
    if (TD) { p0 = [s.x + s.w / 2, forward ? s.y + s.h : s.y]; p3 = [t.x + t.w / 2, forward ? t.y : t.y + t.h]; }
    else { p0 = [forward ? s.x + s.w : s.x, s.y + s.h / 2]; p3 = [forward ? t.x : t.x + t.w, t.y + t.h / 2]; }
    const bend = Math.max(24, Math.abs(TD ? p3[1] - p0[1] : p3[0] - p0[0]) / 2) * (forward ? 1 : -1);
    const p1 = TD ? [p0[0], p0[1] + bend] : [p0[0] + bend, p0[1]], p2 = TD ? [p3[0], p3[1] - bend] : [p3[0] - bend, p3[1]];
    const mid = [0, 1].map(k => (p0[k] + 3 * p1[k] + 3 * p2[k] + p3[k]) / 8);
    return { ...e, d: `M${p0.map(Math.round)} C${p1.map(Math.round)} ${p2.map(Math.round)} ${p3.map(Math.round)}`, mid };
  });
  return { width, height, nodes: [...box.values()], edges: lines };
}

// [[label, detail]] lines (from the list after a diagram) as Map(node id -> detail), matched on the label ignoring case.
export function diagramParts(g, lines) {
  const key = t => String(t).toLowerCase().replace(/\s+/g, ' ').trim();
  const ids = new Map([...g.nodes].map(([id, label]) => [key(label), id]));
  const out = new Map();
  for (const [label, detail] of lines) { const id = ids.get(key(label)); if (id && detail && !out.has(id)) out.set(id, String(detail).trim()); }
  return out;
}

const DG_NS = 'http://www.w3.org/2000/svg';
const DG_STYLE = `
.dg { margin: 14px 0; overflow-x: auto; }
.dg svg { display: block; max-width: 100%; height: auto; margin: 0 auto; color: var(--text, #e9eef8); font: 12px/1.2 var(--font, system-ui, sans-serif); }
.dg-node { cursor: pointer; transition: opacity .15s; }
.dg-node rect { fill: color-mix(in srgb, var(--c, #91b7ff) 16%, rgba(9, 12, 24, .9)); stroke: var(--c, #91b7ff); stroke-width: 1.3; }
.dg-node text { fill: currentColor; }
.dg-node:focus { outline: none; } .dg-node:focus-visible rect { stroke-width: 2.5; }
.dg-edge { transition: opacity .15s; }
.dg-edge path { fill: none; stroke: currentColor; stroke-opacity: .5; stroke-width: 1.4; }
.dg-edge rect { fill: rgba(9, 12, 24, .92); }
.dg-edge text { fill: currentColor; fill-opacity: .85; font-size: 11px; }
.dg.focus .dg-node:not(.on), .dg.focus .dg-edge:not(.on) { opacity: .18; }
.dg.focus .dg-edge.on path { stroke-opacity: .95; stroke: var(--c, #91b7ff); }
.dg-q { display: none; font-weight: 700; }
.dg.quiz .dg-node:not(.seen) .dg-label { visibility: hidden; } .dg.quiz .dg-node:not(.seen) .dg-q { display: inline; }
.dg.quiz .dg-node:not(.seen) rect { stroke-dasharray: 4 3; }
.dg-bar { display: flex; gap: 10px; align-items: baseline; justify-content: space-between; margin-top: 6px; font-size: 13px; }
.dg-info { margin: 0; opacity: .9; } .dg-info b { margin-right: 4px; }
.dg-bar button { font: inherit; font-size: 12px; color: inherit; background: rgba(145, 183, 255, .12); border: 1px solid rgba(145, 183, 255, .35);
  border-radius: 7px; padding: 2px 9px; cursor: pointer; white-space: nowrap; }`;

const dgEl = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(DG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
};

function dgSvg(g, L, n, onPick = () => {}) {
  const svg = dgEl('svg', { viewBox: `0 0 ${L.width} ${L.height}`, width: L.width, role: 'img', 'aria-label': `Diagram: ${[...g.nodes.values()].join(', ')}` });
  svg.append(dgEl('defs', {}, dgEl('marker', { id: `dg-arrow-${n}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
    dgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'currentColor', 'fill-opacity': '.7' }))));
  const edgeEls = L.edges.map(e => {
    const el = dgEl('g', { class: 'dg-edge' }, dgEl('path', { d: e.d, 'marker-end': `url(#dg-arrow-${n})` }));
    if (e.label) {
      const w = e.label.length * 6 + 10;
      el.append(dgEl('rect', { x: e.mid[0] - w / 2, y: e.mid[1] - 9, width: w, height: 18, rx: 5 }), dgEl('text', { x: e.mid[0], y: e.mid[1] + 4, 'text-anchor': 'middle' }, e.label));
    }
    svg.append(el);
    return { e, el };
  });
  const nodeEls = L.nodes.map(b => {
    const text = dgEl('text', { class: 'dg-label', x: b.x + b.w / 2, y: b.y + 8 + 12, 'text-anchor': 'middle' });
    b.lines.forEach((line, k) => text.append(dgEl('tspan', { x: b.x + b.w / 2, dy: k ? 15 : 0 }, line)));
    const q = dgEl('text', { class: 'dg-q', x: b.x + b.w / 2, y: b.y + b.h / 2 + 4, 'text-anchor': 'middle' }, '?');
    const el = dgEl('g', { class: 'dg-node', tabindex: 0 }, dgEl('title', {}, g.nodes.get(b.id)), dgEl('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 9 }), text, q);
    svg.append(el);
    return { b, el };
  });
  let lit = null;
  const light = id => {
    lit = lit === id ? null : id;
    svg.parentElement?.classList.toggle('focus', lit !== null);
    const near = new Set([lit]);
    edgeEls.forEach(({ e, el }) => { const on = lit !== null && (e.from === lit || e.to === lit); el.classList.toggle('on', on); if (on) { near.add(e.from); near.add(e.to); } });
    nodeEls.forEach(({ b, el }) => { el.classList.toggle('on', lit !== null && near.has(b.id)); if (b.id === id) el.classList.add('seen'); });
    onPick(lit);
  };
  nodeEls.forEach(({ b, el }) => {
    el.addEventListener('click', ev => { ev.stopPropagation(); light(b.id); });
    el.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); light(b.id); } });
  });
  svg.addEventListener('click', () => { if (lit !== null) light(lit); });
  // quiz on: clear what's been seen and hide the hover titles too (they'd give the labels away)
  svg.dgQuiz = on => {
    if (lit !== null) light(lit);
    nodeEls.forEach(({ b, el }) => { el.classList.remove('seen'); el.querySelector('title').textContent = on ? 'Click to check' : g.nodes.get(b.id); });
  };
  return svg;
}

let dgCount = 0;
// Swaps each flowchart code block under `root` for its drawing. Runs on the reader's already-sanitized note body; the
// SVG is built here from the parsed text (labels as text nodes), never from note HTML.
export function renderDiagrams(root) {
  for (const code of [...root.querySelectorAll('pre > code')]) {
    if (!/^\s*(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)\b/i.test(code.textContent)) continue;
    const g = parseFlowchart(code.textContent);
    if (!g || g.nodes.size < 2 || !g.edges.length || g.nodes.size > 40) continue;
    if (!document.getElementById('dg-style')) document.head.append(Object.assign(document.createElement('style'), { id: 'dg-style', textContent: DG_STYLE }));
    const pre = code.parentElement;
    // the explanations list: right after the diagram, or after its one-line italic caption
    let list = pre.nextElementSibling;
    if (list?.tagName === 'P' && list.children.length === 1 && list.firstElementChild.tagName === 'EM' && list.textContent.trim() === list.firstElementChild.textContent.trim()) list = list.nextElementSibling;
    const lines = list?.tagName === 'UL' ? [...list.children].map(li => {
      const b = li.firstElementChild;
      return b?.tagName === 'STRONG' && li.firstChild === b ? [b.textContent, li.textContent.slice(b.textContent.length).replace(/^\s*[:–—-]\s*/, '')] : null;
    }).filter(Boolean) : [];
    const parts = diagramParts(g, lines);
    if (parts.size < Math.max(1, Math.ceil(lines.length / 2))) parts.clear();   // a list that isn't about the boxes stays as it is
    const L = layoutFlowchart(g), fig = document.createElement('figure');
    fig.className = 'dg';
    const hint = parts.size ? 'Click a box to see what it is.' : 'Click a box to see what it connects to.';
    const info = Object.assign(document.createElement('p'), { className: 'dg-info', textContent: hint });
    const svg = dgSvg(g, L, ++dgCount, id => {
      if (id === null) { info.textContent = fig.classList.contains('quiz') ? 'Name each box, then click it to check.' : hint; return; }
      const b = document.createElement('b');
      b.textContent = `${g.nodes.get(id)}${parts.has(id) ? ':' : ''}`;
      info.replaceChildren(b, parts.get(id) || '');
    });
    svg.style.minWidth = `${Math.min(L.width, Math.round(L.width * 0.75))}px`;
    const quiz = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Quiz me' });
    quiz.title = 'Hide the labels, then click each box to check yourself';
    quiz.addEventListener('click', () => {
      const on = fig.classList.toggle('quiz');
      svg.dgQuiz(on);
      quiz.textContent = on ? 'Show labels' : 'Quiz me';
      info.textContent = on ? 'Name each box, then click it to check.' : hint;
    });
    const bar = document.createElement('div');
    bar.className = 'dg-bar';
    bar.append(info, quiz);
    fig.append(svg, bar);
    pre.replaceWith(fig);
    if (parts.size && parts.size === lines.length) list.remove();
  }
}
