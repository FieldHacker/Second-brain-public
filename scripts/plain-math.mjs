// Formulas in the school notes are plain text: x², ½, √(x − 1), ∫₀² x² dx, e^(−bt/m), F_N. The page draws no LaTeX, so
// a formula that a model wrote as LaTeX, with ^2, or with a lost backslash would show up raw. plainMath() turns those into
// the plain form and leaves everything it can't be sure about ("m2" may be a mass, "C6" is a vertebra). It works on
// Markdown: code, links, file names, addresses and the lines at the top stay as they are, and a second run changes nothing.
// parseModelJson() reads a model's JSON answer whose LaTeX has single backslashes ("\frac" is a form feed + "rac" there).

// What to tell a model that writes notes, so there is little left to repair.
export const FORMULA_STYLE = 'Write formulas as plain text, never as LaTeX: no backslashes, no $ signs, no ^2. '
  + 'Use x², x³, xⁿ, eˣ, v₀, aₓ, ½, √(x − 1), ∫₀² x² dx, lim(x→0), Σ, Δ, θ, π, μ, ω, →, ≤, ≥, ≠, ·, ×, −. '
  + 'Where no raised or lowered letter exists, write e^(−bt/m), x^(2/3), F_N, v_y. Never use * as a times sign.';

const pairs = s => Object.fromEntries([...s.matchAll(/(.)(.)/gu)].map(m => [m[1], m[2]]));
const SUP = pairs('0⁰1¹2²3³4⁴5⁵6⁶7⁷8⁸9⁹+⁺-⁻−⁻aᵃbᵇcᶜdᵈeᵉfᶠgᵍhʰiⁱjʲkᵏlˡmᵐnⁿoᵒpᵖrʳsˢtᵗuᵘvᵛwʷxˣyʸzᶻ');
const SUB = pairs('0₀1₁2₂3₃4₄5₅6₆7₇8₈9₉+₊-₋−₋aₐeₑhₕiᵢjⱼkₖlₗmₘnₙoₒpₚrᵣsₛtₜuᵤvᵥxₓ');
const names = s => Object.fromEntries(s.trim().split(/\s+/).map(x => { const k = x.indexOf(':'); return [x.slice(0, k), x.slice(k + 1)]; }));
const GREEK = names(`alpha:α beta:β gamma:γ delta:δ epsilon:ε varepsilon:ε zeta:ζ eta:η theta:θ vartheta:θ iota:ι kappa:κ
  lambda:λ mu:μ nu:ν xi:ξ pi:π rho:ρ varrho:ρ sigma:σ varsigma:ς tau:τ upsilon:υ phi:φ varphi:φ chi:χ psi:ψ omega:ω
  Gamma:Γ Delta:Δ Theta:Θ Lambda:Λ Xi:Ξ Pi:Π Sigma:Σ Upsilon:Υ Phi:Φ Psi:Ψ Omega:Ω`);
const SYMBOL = names(`infty:∞ partial:∂ nabla:∇ hbar:ℏ ell:ℓ emptyset:∅ varnothing:∅ degree:° prime:′ angle:∠ triangle:△
  ldots:… dots:… cdots:⋯ vdots:⋮ dotsc:… dotsb:⋯ forall:∀ exists:∃ therefore:∴ because:∵ checkmark:✓ square:□ star:⋆
  bullet:• imath:i jmath:j Re:Re Im:Im`);
const RELATION = names(`le:≤ leq:≤ leqslant:≤ ge:≥ geq:≥ geqslant:≥ ne:≠ neq:≠ approx:≈ sim:~ simeq:≃ cong:≅ equiv:≡
  propto:∝ ll:≪ gg:≫ to:→ rightarrow:→ longrightarrow:→ gets:← leftarrow:← longleftarrow:← Rightarrow:⇒ Longrightarrow:⇒
  implies:⇒ Leftarrow:⇐ impliedby:⇐ iff:⇔ Leftrightarrow:⇔ Longleftrightarrow:⇔ leftrightarrow:↔ mapsto:↦ uparrow:↑
  downarrow:↓ nearrow:↗ searrow:↘ rightleftharpoons:⇌ in:∈ notin:∉ ni:∋ subset:⊂ subseteq:⊆ supset:⊃ supseteq:⊇
  nexists:∄ parallel:∥ perp:⊥ mid:| lt:< gt:> nleq:≰ ngeq:≱ nmid:∤`);
const OPERATOR = names('cdot:· times:× div:÷ pm:± mp:∓ ast:· circ:∘ cup:∪ cap:∩ setminus:∖ land:∧ wedge:∧ lor:∨ vee:∨ oplus:⊕ otimes:⊗ bmod:mod');
const BIG = names('int:∫ iint:∬ iiint:∭ oint:∮ sum:Σ prod:Π bigcup:∪ bigcap:∩');
const OPEN = names('langle:⟨ lfloor:⌊ lceil:⌈ lvert:| lVert:‖ lbrace:{ lbrack:[');
const CLOSE = names('rangle:⟩ rfloor:⌋ rceil:⌉ rvert:| rVert:‖ rbrace:} rbrack:]');
const FUNCTIONS = new Set(`sin cos tan sec csc cot arcsin arccos arctan sinh cosh tanh ln log lg exp lim limsup liminf max
  min sup inf det dim ker gcd arg`.split(/\s+/));
const LIMITS = new Set(['lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf']);
const ACCENTS = { vec: '\u20d7', overrightarrow: '\u20d7', hat: '\u0302', widehat: '\u0302', bar: '\u0304', overline: '\u0304', dot: '\u0307', ddot: '\u0308', tilde: '\u0303', widetilde: '\u0303' };
const NEGATED = { '=': '≠', '∈': '∉', '<': '≮', '>': '≯', '≡': '≢', '⊂': '⊄', '∥': '∦', '≤': '≰', '≥': '≱' };
const DOUBLE = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ' };
// Greek letters and signs written as words where a formula has lost its backslashes.
const BARE = { theta: 'θ', infty: '∞', infinity: '∞', alpha: 'α', beta: 'β', gamma: 'γ', lambda: 'λ', sigma: 'σ', omega: 'ω', phi: 'φ', Delta: 'Δ', Omega: 'Ω', pi: 'π', rho: 'ρ' };
const BARE_SIGN = { cdot: ['o', '·'], times: ['o', '×'], leq: ['r', '≤'], geq: ['r', '≥'], neq: ['r', '≠'], approx: ['r', '≈'] };
const RELATIONS = /[=<>≤≥≠≈~≡∝≪≫→←⇒⇐⇔↔↦∈∉⊂⊆⊥∥≅≃]/u, OPERATORS = /[+\-−*·×÷±∓∘∪∩]/u;

// ---- raised and lowered text ----
// One letter, a number with a sign, or n + 1 as small characters, "" for the rest: e^(−x) and x^(2/3) are easier to read.
const small = (s, map, shape) => (([...s].length === 1 || shape.test(s)) && [...s].every(c => map[c]) ? [...s].map(c => map[c]).join('') : '');
const raise = s => small(s, SUP, /^(?:[+\-−]?\d+|[a-z]|[nk][+\-−]\d+)$/);
const lower = s => small(s, SUB, /^[+\-−]?(?:\d*[nik]?(?:[+\-−]\d+)?|[a-z])$/);
const up = s => (!s ? '' : /^[′″°*]+$/.test(s) ? s : /^(?:th|st|nd|rd)$/.test(s) ? s : raise(s) || ([...s].length === 1 ? `^${s}` : `^(${s})`));
const down = s => (!s ? '' : lower(s) || (/^[\p{L}\d]+$/u.test(s) ? `_${s}` : `_(${s})`));
const between = (lo, hi) => { const a = lower(lo), b = raise(hi); return a && (b || hi) ? a + (b || up(hi)) : ''; };

// ---- LaTeX ----
// Reads LaTeX into a list of parts { k: kind, s: text, … } and writes them out as plain text. Kinds: v letters, n number,
// w words, f function, b ∫ or Σ, o operator, r relation, ( opening, ) closing, "," "/" "." "!" signs, q fraction, s root,
// g a group.
function readTeX(src, start = 0) {
  let i = start, bar = 0;
  const space = () => { const a = i; while (i < src.length && /\s/.test(src[i])) i++; return i > a; };
  const match = re => { re.lastIndex = i; const m = re.exec(src); if (m) i = re.lastIndex; return m; };
  // The text between the bracket at i and its partner; the end of the text closes what was left open.
  const raw = (open = '{', close = '}') => {
    let depth = 0; const a = i + 1;
    for (; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === open) depth++;
      else if (src[i] === close && !--depth) return src.slice(a, i++);
    }
    return src.slice(a);
  };
  const inside = (open, close) => readTeX(raw(open, close)).list;
  const arg = () => {
    space();
    if (src[i] === '{') return inside('{', '}');
    if (/\d/.test(src[i] || '')) return [{ k: 'n', s: src[i++] }];
    if (/[A-Za-z]/.test(src[i] || '')) return [{ k: 'v', s: src[i++] }];
    const n = atom(); return n ? [scripts(n)] : [];
  };
  const text = () => { space(); return src[i] === '{' ? raw().replace(/\$/g, '').replace(/\\([%$#&_{}])/g, '$1').replace(/\\[,;: ]/g, ' ') : ''; };
  const script = () => {
    space();
    if (src[i] === '{') return showTeX(inside('{', '}'), true);
    if (src[i] === '(') return showTeX(inside('(', ')'), true);
    const sign = match(/[+\-−](?=[\w\\(])/y);
    if (sign) return `${sign[0] === '+' ? '+' : '−'}${script()}`;
    const whole = match(/\d+(?:\.\d+)?|[kr]t(?![A-Za-z])|[A-Za-z]|[+\-−*]/y);
    if (whole) return whole[0].replace('-', '−');
    const n = atom(); return n ? showTeX([n], true) : '';
  };
  function scripts(n) {
    for (;;) {
      const at = i;
      space(); match(/\\(?:no)?limits(?![A-Za-z])\s*/y);
      if (src[i] === "'" || src[i] === '’') { i++; n.prime = `${n.prime || ''}′`; continue; }
      if (src[i] !== '^' && src[i] !== '_') { i = at; return n; }
      const side = src[i++] === '^' ? 'up' : 'lo', s = script();
      if (side === 'up' && /^′+$/.test(s)) n.prime = (n.prime || '') + s;
      else if (side === 'up' && s === '∘') n.sup = '°';
      else n[side === 'up' ? 'sup' : 'sub'] = (n[side === 'up' ? 'sup' : 'sub'] || '') + s;
    }
  }
  const fence = side => { // the bracket after \left, \right or \big
    space();
    const m = match(/\\([A-Za-z]+)|\\?([\s\S])/y), c = m ? (m[1] ? OPEN[m[1]] || CLOSE[m[1]] || '' : m[2]) : '.';
    if (c === '.' || !c) return null;
    return c === '/' ? { k: '/', s: '/' } : { k: side || (/[([{⟨⌊⌈]/.test(c) ? '(' : /[)\]}⟩⌋⌉]/.test(c) ? ')' : bar++ % 2 ? ')' : '('), s: c };
  };
  function table() { // \begin{…} … \end{…}
    const name = text(), end = `\\end{${name}}`, at = src.indexOf(end, i), body = src.slice(i, at < 0 ? src.length : at).replace(/^\{[^{}]*\}/, '');
    i = at < 0 ? src.length : at + end.length;
    const grid = /matrix|array|tabular/.test(name), cases = /cases/.test(name);
    const rows = body.split(/\\\\(?:\[[^\]]*\])?/).map(r => r.split(/(?<!\\)&/).map(c => tex(c)).filter(Boolean).join(grid ? ', ' : cases ? ' ' : '')).filter(Boolean);
    const joined = rows.reduce((a, r) => (a ? a + (!grid && !cases && /^[=≈<>≤≥→⇒]/.test(r) ? ' ' : '; ') + r : r), '');
    return { k: 'w', s: grid && !/array|tabular/.test(name) ? `[${joined}]` : cases ? `{ ${joined} }` : joined };
  }
  function command() {
    const m = match(/\\([A-Za-z]+\*?|[\s\S]|$)/y), name = m[1].replace(/(?<=\w)\*$/, '');
    if (/^[a-z]/i.test(name)) { // the space after a command only ends its name
      if (/^[dtc]?frac$/.test(name)) { const a = arg(); return { k: 'q', a, b: arg() }; }
      if (/^[dt]?binom$/.test(name)) { const a = arg(); return { k: 'v', s: `C(${showTeX(a)}, ${showTeX(arg())})` }; }
      if (name === 'sqrt') { space(); const n = src[i] === '[' ? showTeX(inside('[', ']'), true) : ''; return { k: 's', n, a: arg() }; }
      if (name === 'mathrm' || name === 'text' || /^text(?:rm|bf|it|sf|tt|normal)$|^[mh]box$/.test(name)) { const s = text(); return { k: s === 'd' ? 'v' : 'w', s }; }
      if (name === 'operatorname') return { k: 'f', s: text() };
      if (name === 'mathbb') { const s = showTeX(arg()); return { k: 'v', s: DOUBLE[s] || s }; }
      if (/^(?:math(?:bf|it|cal|sf|frak|scr|op|rel|bin|ord)|boldsymbol|bm|pmb|boxed|fbox|underline|b?cancel|underbrace|overbrace|ensuremath|smash)$/.test(name)) return { k: 'g', a: arg() };
      if (/^(?:overset|underset|stackrel)$/.test(name)) { arg(); return { k: 'g', a: arg() }; }
      if (/^x(?:right|left)arrow$/.test(name)) { arg(); return { k: 'r', s: name === 'xrightarrow' ? '→' : '←' }; }
      if (ACCENTS[name]) { const a = arg(), s = showTeX(a, true); return [...s].length === 1 ? { k: 'v', s: (s + ACCENTS[name]).normalize('NFC') } : { k: 'g', a }; }
      if (/^(?:left|[bB]ig{1,2}l)$/.test(name)) return fence('(');
      if (/^(?:right|[bB]ig{1,2}r)$/.test(name)) return fence(')');
      if (/^(?:middle|[bB]ig{1,2}m?)$/.test(name)) return fence();
      if (name === 'begin') return table();
      if (/^(?:end|label|color|phantom|[hv]phantom|vspace)$/.test(name)) { text(); return null; }
      if (name === 'textcolor') { text(); return { k: 'g', a: arg() }; }
      if (name === 'tag') return { k: 'w', s: ` (${text()})` };
      if (name === 'pmod') return { k: 'w', s: ` (mod ${showTeX(arg())})` };
      if (/^(?:quad|qquad|enspace|thinspace|space|hspace|hfill)$/.test(name)) { if (name === 'hspace') text(); return { k: ' ' }; }
      if (/^(?:displaystyle|textstyle|scriptstyle|scriptscriptstyle|limits|nolimits|nonumber|notag|rm|bf|it|mathstrut|strut)$/.test(name)) return null;
      space();
      if (name === 'not') { const n = atom(); return n && { ...n, s: NEGATED[n.s] || n.s }; }
      if (GREEK[name] || SYMBOL[name]) return { k: 'v', s: GREEK[name] || SYMBOL[name] };
      if (RELATION[name]) return { k: 'r', s: RELATION[name] };
      if (OPERATOR[name]) return { k: 'o', s: OPERATOR[name] };
      if (BIG[name]) return { k: 'b', s: BIG[name] };
      if (OPEN[name]) return { k: '(', s: OPEN[name] };
      if (CLOSE[name]) return { k: ')', s: CLOSE[name] };
      return FUNCTIONS.has(name) ? { k: 'f', s: name } : { k: 'w', s: name };
    }
    if (/^[,;: >]$|^$/.test(name)) return { k: ' ' };
    if (name === '\\') { match(/\[[^\]]*\]/y); return { k: ',', s: ';' }; }
    if (name === '{' || name === '}') return { k: name === '{' ? '(' : ')', s: name };
    if (name === '|') return { k: bar++ % 2 ? ')' : '(', s: '‖' };
    return name === '!' ? null : { k: 'v', s: name };
  }
  function atom() {
    const c = src[i];
    if (c === undefined) return null;
    if (c === '\\') return command();
    if (c === '{') return { k: 'g', a: inside('{', '}') };
    const number = match(/\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+/y);
    if (number) return { k: 'n', s: number[0] };
    const word = match(/[A-Za-z]+/y)?.[0];
    if (word) return FUNCTIONS.has(word) ? { k: 'f', s: word } : BARE_SIGN[word] ? { k: BARE_SIGN[word][0], s: BARE_SIGN[word][1] } : { k: 'v', s: BARE[word] || word };
    const arrow = match(/->|<=|>=|!=/y);
    if (arrow) return { k: 'r', s: { '->': '→', '<=': '≤', '>=': '≥', '!=': '≠' }[arrow[0]] };
    const letter = String.fromCodePoint(src.codePointAt(i));
    i += letter.length;
    if (c === '^' || c === '_') { i--; return { k: 'v', s: '' }; }
    if (c === '&' || c === '$' || c === '}') return null;
    if (c === '~') return { k: ' ' };
    if (c === '√' || c === '∛') { space(); return { k: 's', n: c === '∛' ? '3' : '', a: src[i] === '(' ? inside('(', ')') : arg() }; }
    if (/[∫∬∭∮∑∏]/u.test(c)) return { k: 'b', s: c === '∑' ? 'Σ' : c === '∏' ? 'Π' : c };
    if (c === 'Σ' || c === 'Π') return { k: /^\s*[_^]/.test(src.slice(i)) ? 'b' : 'v', s: c };
    if (RELATIONS.test(c)) return { k: 'r', s: c };
    if (OPERATORS.test(c)) return { k: 'o', s: c === '-' ? '−' : c === '*' ? '·' : c };
    if (/[([⟨⌊⌈]/.test(c)) return { k: '(', s: c };
    if (/[)\]⟩⌋⌉]/.test(c)) return { k: ')', s: c };
    if (c === '|') return { k: bar % 2 || /^\s*[_^]/.test(src.slice(i)) ? (bar++, ')') : (bar++, '('), s: '|' };
    if (c === ',' || c === ';') return { k: ',', s: c };
    if (c === '/' || c === '.' || c === '!' || c === ':') return { k: c, s: c };
    return { k: 'v', s: c === "'" ? '′' : letter };
  }
  const list = [];
  let hard = false;
  for (;;) {
    const sp = space();
    if (i >= src.length) break;
    const n = atom();
    if (!n) continue;
    if (n.k === ' ') { hard = true; continue; }
    list.push(Object.assign(scripts(n), { sp, hard }));
    hard = false;
  }
  return { list };
}

const operand = n => Boolean(n) && /^[vnwqsg)!.]$/.test(n.k);
const plainPart = n => !n.sup && !n.sub && !n.prime;
const differential = (n, next) => n.k === 'v' && (/^d[^\W\d_]$/u.test(n.s) || (n.s === 'd' && next?.k === 'v'));
// The parts outside every bracket.
const outer = list => { let depth = 0; return list.filter(n => { if (n.k === ')') depth = Math.max(0, depth - 1); const top = !depth; if (n.k === '(') depth++; return top; }); };
// sin x, ln x: a function whose argument has no brackets of its own.
const openCall = list => list.some((n, i) => n.k === 'f' && list[i + 1]?.k !== '(');
const sums = list => { const top = outer(list); return top.some((n, i) => n.k === 'r' || n.k === ',' || n.k === 'b' || n.k === '/' || (n.k === 'o' && i > 0)); };
const wrapTop = (list, s) => (list.length > 1 && (sums(list) || openCall(outer(list)) || outer(list).some(n => n.k === 'q')) ? `(${s})` : s);
function wrapBottom(list, s) {
  const top = outer(list).filter(n => n.k !== '!' && n.k !== ')');
  if (sums(list) || top.some(n => n.k === 'q' || (n.k === 'o'))) return `(${s})`;
  if (list.length === 1 && list[0].k === 'g') return wrapBottom(list[0].a, s);
  if (top[0]?.k === 'f') return top.length <= 2 && !(list.length > 2 && top[1]?.k !== '(') ? s : `(${s})`;
  if (top.length === 2 && /^[fghFG]$/.test(top[0].s) && top[1].k === '(') return s; // f(x)
  if (top.length === 2 && top[0].k === 'v' && differential(top[0], top[1]) && top[0].s === 'd') return s; // dθ
  if (top.length > 1) return `(${s})`;
  return top[0]?.k === 'v' && [...top[0].s].length > 1 && !differential(top[0]) && !/^\p{Lu}?\p{Ll}?[\u0300-\u036f\u20d7]$/u.test(top[0].s) ? `(${s})` : s;
}

function showTeX(list, tight = false) {
  const integral = list.some(n => n.k === 'b' && /[∫∬∭∮]/u.test(n.s));
  let out = '';
  const binary = i => list[i].k === 'o' && operand(list[i - 1]) && i < list.length - 1;
  const fraction = (n, prev, next) => {
    const a = showTeX(n.a, tight), b = showTeX(n.b, tight);
    if (/^[d∂][²³ⁿ]?$/.test(a) && /^[d∂]\S[²³ⁿ]?$/u.test(b)) { n.derivative = true; return `${a}/${b}`; }
    if (a === '1' && b === '2' && !tight && plainPart(n)) return operand(prev) ? '·½' : '½';
    const s = `${wrapTop(n.a, a)}/${wrapBottom(n.b, b)}`;
    const after = next && (/^[vnsqgfb(]$/.test(next.k) && !(differential(next, list[list.indexOf(next) + 1]) && !tight));
    if (after || next?.k === '/' || prev?.k === '/' || n.sup || (prev?.k === 'f' && !prev.sub)) return `(${s})`;
    return operand(prev) ? `·${s}` : s;
  };
  const root = n => {
    const s = showTeX(n.a, tight), sign = { '': '√', 2: '√', 3: '∛', 4: '∜' }[n.n];
    if (!sign) return `(${s})^(1/${n.n})`;
    n.single = n.a.length === 1 && plainPart(n.a[0]) && (n.a[0].k === 'n' || (n.a[0].k === 'v' && [...n.a[0].s].length === 1));
    return n.single && !n.sup ? sign + s : n.single ? `(${sign}${s})` : `${sign}(${s})`;
  };
  const body = (n, prev, next) => {
    if (n.k === 'q') return fraction(n, prev, next) + up(n.sup);
    if (n.k === 's') return root(n) + up(n.sup);
    if (n.k === 'g') { const s = showTeX(n.a, tight), one = n.a.length === 1 && plainPart(n.a[0]); return (one || plainPart(n) ? s : `(${s})`) + down(n.sub) + (n.prime || '') + up(n.sup); }
    if (n.k === 'b') {
      if (!n.sub) return n.s + up(n.sup);
      if (!n.sup) return /[∫∬∭∮]/u.test(n.s) ? `${n.s}(${n.sub})` : lower(n.sub) ? n.s + lower(n.sub) : `${n.s}(${n.sub})`;
      return /[∫∬∭∮]/u.test(n.s) && between(n.sub, n.sup) ? n.s + between(n.sub, n.sup) : `${n.s}(${n.sub} to ${n.sup})`;
    }
    if (n.k === 'f' && n.sub && LIMITS.has(n.s)) return `${n.s}(${n.sub})${up(n.sup)}`;
    if (n.k === ')' && n.sub) {
      if (n.sup) return between(n.sub, n.sup) ? n.s + between(n.sub, n.sup) : `${n.s} from ${n.sub} to ${n.sup}`;
      return n.s === '|' ? ` at ${n.sub}` : n.s + down(n.sub);
    }
    let s = n.s;
    if (integral && !tight && n.k === 'v') s = s.replace(/^([A-Za-z]{1,3})(d[a-z])$/, '$1 $2');
    return s + down(n.sub) + (n.prime || '') + up(n.sup);
  };
  const wordy = n => n.k === 'w' || (n.k === 'v' && /^[A-Za-z]{2,}$/.test(n.s));
  const gap = (i, s) => {
    const n = list[i], prev = list[i - 1];
    if (!prev || s.startsWith(' ')) return '';
    if (n.k === 'r' || prev.k === 'r') return tight ? '' : ' ';
    if (n.k === 'o') return binary(i) && !tight ? ' ' : /^[a-z]/.test(n.s) ? ' ' : '';
    if (prev.k === 'o') return binary(i - 1) && !tight ? ' ' : /[a-z]$/.test(prev.s) ? ' ' : '';
    if (/^[),.!/]$/.test(n.k) || prev.k === '(' || prev.k === '/') return '';
    if (prev.k === ',') return tight && !n.sp ? '' : ' ';
    if (prev.k === 'f') return prev.sub && LIMITS.has(prev.s) ? ' ' : n.k === '(' || (n.k === 'q' && s.startsWith('(')) ? '' : ' ';
    if (prev.k === 'b' || n.k === 'f' || prev.derivative) return ' ';
    if (s.startsWith('·')) return '';
    if (n.hard) return ' ';
    if (integral && !tight && differential(n, list[i + 1])) return ' ';
    if (prev.k === 's' && prev.single && !prev.sup && /^[vns(]$/.test(n.k)) return '·';
    if (n.sp && (wordy(prev) || wordy(n) || (!tight && /^[n):]$/.test(prev.k)))) return ' ';
    return '';
  };
  list.forEach((n, i) => { const s = body(n, list[i - 1], list[i + 1]); out += gap(i, s) + s; });
  return out;
}
const tex = (src, tight = false) => showTeX(readTeX(src).list, tight).replace(/ {2,}/g, ' ').trim();

// ---- lost backslashes ----
// JSON reads "\frac" as a form feed + "rac", "\neq" as a line break + "eq", "\theta" as a tab + "heta", "\beta" as a
// backspace + "eta", "\right" as a carriage return + "ight". With the control character still there it is certain.
/* eslint-disable no-control-regex */
const LOST = [
  [/\u000c(?=[a-z])/g, '\\f'], [/\u0008(?=[a-z])/g, '\\b'], [/\u000b(?=(?:ec|arphi|arepsilon|ert|dots|ee)(?![a-z]))/g, '\\v'], [/\u0007(?=(?:lpha|pprox|ngle|rcsin|rccos|rctan)(?![a-z]))/g, '\\a'],
  [/\t(?=(?:heta|imes|riangle|herefore|frac|ext(?:bf|it|rm)?|ilde|au|anh?)(?![a-z]))(?!an\s+[a-z]{2})/g, '\\t'], [/(?<=\S[ ]?)\t(?=o(?![a-z]))/g, '\\t'],
  [/\r(?=(?:ight(?:arrow)?|ho|angle|floor|ceil)(?![a-z]))/g, '\\r'],
  [/\n(?=(?:eq|abla|otin|exists|leq|geq|earrow|ot(?=\s*(?:=|\\in)))(?![a-z]))/g, '\\n'],
];
/* eslint-enable no-control-regex */
// The same with the control character gone, for the words that can't be anything else.
const CERTAIN = [
  [/(?<![A-Za-z\\])(?:[dt]?f)?rac(?=\s?\{)/g, '\\frac'], [/(?<![A-Za-z\\])sqrt(?=\{|\[\d\]\{)/g, '\\sqrt'], [/(?<![A-Za-z\\])t?ext(?=\{)/g, '\\text'],
  [/(?<![A-Za-z\\])heta(?![a-z])/g, '\\theta'], [/(?<![A-Za-z\\])imes(?![a-z])/g, '\\times'], [/(?<![A-Za-z\\])abla(?![a-z])/g, '\\nabla'],
  [/(?<![A-Za-z\\])ightarrow(?![a-z])/g, '\\rightarrow'], [/(?<![A-Za-z\\])ight(?=\s?[)\]|.])/g, '\\right'], [/(?<![A-Za-z\\])oxed(?=\{)/g, '\\boxed'],
];
const fix = (text, rules) => rules.reduce((t, [re, to]) => t.replace(re, to), text);
// Between $ signs or \( \) a few more are certain. "p eq 1": ≠, but beside "p > 1" in the same sentence it must be ≤
// (a model whose answer is held to JSON can't write \leq, only something like it).
function inside(src, around = '') {
  const t = fix(src, CERTAIN).replace(/\\\\(?=(?:frac|sqrt|int|lim|sum|theta|text|left|right|cdot|times)(?![a-z]))/g, '\\')
    .replace(/(?<=[\w)}|]) eq (?=[\w({|\\+-])/g, (m, at, all) => {
      const left = all.slice(0, at).split(/[=<>,;]|\\[a-z]+/).at(-1).trim(), right = all.slice(at + 4).trim();
      const other = left && right ? new RegExp(`${left.replace(/[^\w\s]/g, '\\$&')}\\s*([<>])\\s*${right.replace(/[^\w\s]/g, '\\$&')}(?![\\w.])`).exec(around) : null;
      return other ? (other[1] === '>' ? ' ≤ ' : ' ≥ ') : ' ≠ ';
    })
    .replace(/((?:lim|\\lim)\s*_\s*\{\s*[a-zθ]) o (?=[^}]+\})/g, '$1 → ').replace(/(?<![A-Za-z\\])an(?=\s*(?:\\theta|\^\{?-1))/g, '\\tan');
  return tex(t).replace(/\]\(/g, ']·(');
}

// Is the text between two $ signs (or in \( \)) a formula? "$5 and $10" is money.
const WORDS = /(?<![A-Za-z\\])(?!(?:sin|cos|tan|sec|csc|cot|lim|log|exp|max|min|sinh|cosh|tanh|arcsin|arccos|arctan|frac|rac|sqrt|heta|imes|abla|theta|infty|cdot|times|neq|leq|geq|alpha|beta|gamma|lambda|sigma|omega|phi|rho|ext|text|ight|ightarrow|[A-Zb-df-hj-np-tv-z]{3,4})(?![A-Za-z]))(?:[A-Za-z]{3,}|is|in|of|or|if|on|by|we|it|as|at|to|no|so|be|he|an|and)(?![A-Za-z])/;
const TEX = /\\[A-Za-z]{2,}|\^|_\{|(?<![A-Za-z])(?:f?rac|sqrt)\s?\{|(?<=[\w)}|]) eq (?=[\w({|\\-])/;
const isMath = s => {
  const t = s.trim();
  if (!t || t.length > 600 || /`/.test(t)) return false;
  if (TEX.test(t)) return true;
  return !WORDS.test(t) && (/^[A-Za-zα-ωΑ-Ω](?:'|′|_\w)?$/.test(t) || /^[-−]?\d+(?:\.\d+)?[a-zθπ]{0,2}$/.test(t) || (/[A-Za-z0-9)]/.test(t) && /[=<>+\-−*/|≤≥≠≈→·×_]|\(/.test(t)) || /^[A-Za-z]{2,3}$/.test(t));
};

// \[ … \], \( … \), $$ … $$ and $ … $.
function delimited(text) {
  let t = text;
  // On lines of its own, also inside a quote: the formula gets a paragraph.
  t = t.replace(/(^|\n)([ \t>]*)(?:\\\[|\$\$)[ \t]*((?:(?!\\\]|\$\$)[\s\S])+?)(?:\\\]|\$\$)[ \t]*([.,;]?)[ \t]*(?=\n|$)/g, (m, start, lead, body, end) => {
    const src = body.replace(/\n[ \t]*>[ \t]?/g, '\n');
    if (!isMath(src.replace(/\s+/g, ' ')) && !/^[^A-Za-z]*$/.test(src)) return m;
    const blank = `\n${lead.replace(/\s+$/, '')}`;
    return `${start}${start ? lead.replace(/\s+$/, '') + '\n' : ''}${lead}${inside(src)}${end}${blank}`;
  });
  t = t.replace(/\\\[((?:(?!\\\]|\\\[)[^\n]){1,400})\\\]/g, (m, body) => (isMath(body) && TEX.test(body) ? inside(body, text) : m));
  t = t.replace(/\\\(((?:(?!\\\)|\\\()[\s\S]){1,500}?)\\\)/g, (m, body) => (/\n\s*\n/.test(body) || !isMath(body) ? m : inside(body, lineAt(text, body))));
  if (!t.includes('$')) return t;
  let out = '', from = 0;
  for (let at = t.indexOf('$'); at >= 0; at = t.indexOf('$', from)) {
    const two = t[at + 1] === '$' ? '$$' : '$', a = at + two.length, end = t.indexOf(two, a), body = end < 0 ? '' : t.slice(a, end), after = t[end + two.length] || '';
    const math = body && t[at - 1] !== '\\' && !/\n\s*\n|\n.*\n/.test(body) && !/[\d$]/.test(after) && !/[A-Za-z0-9]$/.test(t.slice(Math.max(0, at - 1), at)) && isMath(body)
      && !(/^\d/.test(body) && !TEX.test(body) && WORDS.test(body)) && !/^[\d.,]+\s*[-–/+]?\s*$/.test(two === '$' && !/^\s/.test(body) && /\s$/.test(body) ? body : 'x');
    out += t.slice(from, at);
    if (math) { out += inside(body, lineAt(t, body)); from = end + two.length; } else { out += two; from = a; }
  }
  return out + t.slice(from);
}
const lineAt = (text, body) => { const at = text.indexOf(body); return at < 0 ? '' : text.slice(text.lastIndexOf('\n', at) + 1, (text.indexOf('\n', at + body.length) + 1 || text.length + 1) - 1); };

// ---- plain text with ^ and _ ----
const ELEMENT = '(?:H|He|Li|C|N|O|F|Na|Mg|Al|Si|P|S|Cl|K|Ca|Fe|Cu|Zn|I)';
const ION = new RegExp(`(?<![A-Za-z])(?:${ELEMENT}|OH|NH[4₄]|HCO[3₃]|PO[4₄]|SO[4₄]|CO[3₃])$`);
const MOLECULE = new RegExp(`(?<![A-Za-z0-9_.])(?=[A-Za-z0-9]*_)(?!CH_)(?:${ELEMENT}(?:_\\{?\\d{1,2}\\}?)?){2,8}(?![A-Za-z0-9_]|\\.\\w)`, 'g');
const PRODUCT = /(?:^|[^A-Za-zα-ωΑ-Ω\d_\\.])\d*(?:[ΔΣδ]?[A-Za-zα-ωΑ-Ω]|mv|kx|mg|mgh|mgy|vt|at|gt|Iω|mω|rω|log|[A-Za-z]′)$/;
const EXTENSION = /^\.\w{2,4}\b/;

// The bracketed text at i as [content, end], or null.
function bracketed(t, i, open, close) {
  if (t[i] !== open) return null;
  let depth = 0;
  for (let k = i; k < t.length && k < i + 90 && t[k] !== '\n'; k++) {
    if (t[k] === open) depth++;
    else if (t[k] === close && !--depth) return [t.slice(i + 1, k), k + 1];
  }
  return null;
}
const range = s => { const m = /^\s*(\S{1,8}|\S+[·/]\S+)\s+to\s+(\S.{0,14}?)\s*$/.exec(s); return m && !/[A-Za-z]{3}/.test(m[1] + m[2]) ? [m[1], m[2]] : null; };

function smallText(t) {
  let out = '', i = 0;
  const bound = k => { // a limit of an integral or of [ … ]
    const g = bracketed(t, k, '{', '}') || bracketed(t, k, '(', ')');
    if (g) return [tex(g[0], true), g[1]];
    const m = /^[+\-−]?(?:\d+(?![\d.]*[A-Za-z])|[A-Za-zα-ω∞](?![A-Za-z]))/.exec(t.slice(k, k + 12));
    return m ? [m[0].replace('-', '−'), k + m[0].length] : null;
  };
  while (i < t.length) {
    const c = t[i];
    const pi = c === '^' && /∫\S{1,6}$/u.test(out) && /^\^(\d+(?:π|pi(?![A-Za-z]))(?:\/\d+)?)/.exec(t.slice(i, i + 12)); // ∫₀^2π ends at 2π
    if (pi) { out += `^(${pi[1].replace('pi', 'π')})${/^[\w(√]/.test(t.slice(i + pi[0].length)) ? ' ' : ''}`; i += pi[0].length; continue; }
    if (c !== '^' && c !== '_' && c !== '∫') { out += c; i++; continue; }
    const rest = t.slice(i + 1, i + 40), last = out.slice(-14);
    if (c === '∫') { // ∫[0 to 2]
      const g = bracketed(t, i + 1, '[', ']'), r = g && range(g[0]), b = r && (between(tex(r[0], true), tex(r[1], true)) || `(${tex(r[0], true)} to ${tex(r[1], true)})`);
      out += b ? `∫${b}` : c; i = b ? g[1] : i + 1; continue;
    }
    if (/[∫∬∮ΣΠ∑\]|]$/u.test(last) && !(c === '^' && /[\]|]$/.test(last))) { // ∫_0^2, Σ_{n=1}^∞, ]_0^1
      const big = last.at(-1), g = bracketed(t, i + 1, '[', ']'), r = g && range(g[0]);
      const lo = c === '_' ? (r ? [tex(r[0], true), i + 1] : bound(i + 1)) : null, hi = r ? [tex(r[1], true), g[1]] : lo && t[lo[1]] === '^' ? bound(lo[1] + 1) : null;
      if (lo && hi) {
        const b = /[ΣΠ∑]/u.test(big) ? '' : between(lo[0], hi[0]);
        out += b || (/[\]|]/.test(big) ? ` from ${lo[0]} to ${hi[0]}` : `(${lo[0]} to ${hi[0]})`); i = hi[1];
        if (/[A-Za-z0-9(√]/.test(t[i] || '')) out += /[\]|]/.test(big) ? '' : ' ';
        continue;
      }
      if (lo && /[ΣΠ∑]/u.test(big)) { out += lower(lo[0]) || `(${lo[0]})`; i = lo[1]; continue; }
      out += c; i++; continue;
    }
    if (c === '^') {
      if (!/[\p{L}\p{N}\p{M})\]}|′'°]$/u.test(last)) { out += c; i++; continue; }
      const brace = bracketed(t, i + 1, '{', '}'), round = bracketed(t, i + 1, '(', ')');
      if (brace) { out += up(tex(brace[0], true)); i = brace[1]; continue; }
      if (round && !/[-*^_\\]|sqrt|^\d+$/.test(round[0])) { out += t.slice(i, round[1]); i = round[1]; continue; } // plain already
      if (round && round[0].trim()) {
        const s = smallText(round[0]).replace(/(^|[^A-Za-z\d²³)\s]|\s)-(?=[\w(√π])|(?<=[\w²³)]) ?- ?(?=[\w(√π])/g, m => m.replace('-', '−'));
        out += raise(s.replace(/\s+/g, '')) || `^(${s})`; i = round[1]; continue;
      }
      let m = /^([+\-−]?)(\d+)/.exec(rest);
      if (m) {
        const next = rest.slice(m[0].length), base = /(?<![A-Za-z])e$/.test(last);
        const charge = !m[1] && ION.test(last) && /^[+\-−](?![\w(])/.exec(next);
        if (charge) { out += raise(m[2]) + SUP[charge[0]]; i += 1 + m[0].length + 1; continue; }
        const unsure = /^\.\d/.test(next) || (/^\//.test(next) && (m[1] || m[2] === '1') && !/m$/.test(last)) || (/^[A-Za-zα-ω(]/.test(next) && (base || (/\d$/.test(last) && !/^\(/.test(next) && !/^x10/.test(next)))) || (/^\^/.test(next));
        if (!unsure) { out += raise(m[0]); i += 1 + m[0].length; continue; }
        out += c; i++; continue;
      }
      if (/^[+\-−](?=[\s,.;:)\]|]|$)/.test(rest) && (/(?:^|[^A-Za-z\d])[a-z\d]$/.test(last) || ION.test(last))) { out += SUP[rest[0]]; i += 2; continue; }
      m = /^([\-−]?)([kr]t|[a-z])(?![A-Za-z\d_^])/.exec(rest);
      if (m && /^o$/.test(m[2]) && /\d$/.test(last)) { out += '°'; i += 2; continue; }
      if (m && !(m[1] && /^\//.test(rest.slice(m[0].length)))) { out += up((m[1] ? '−' : '') + m[2]); i += 1 + m[0].length; continue; }
      if (/^(?:th|st|nd|rd)\b/.test(rest) && /[\dn]$/.test(last)) { i++; continue; }
      out += c; i++; continue;
    }
    // _
    if (/(?:^|[^A-Za-z])lim$/.test(last)) {
      const g = bracketed(t, i + 1, '{', '}') || bracketed(t, i + 1, '(', ')');
      if (g) { out += `(${tex(g[0], true)})`; i = g[1]; if (/[^\s),.;]/.test(t[i] || ' ')) out += ' '; continue; }
    }
    if (!PRODUCT.test(last)) { out += c; i++; continue; }
    const g = bracketed(t, i + 1, '{', '}') || (/^\([^()]{1,12}\)/.test(rest) ? bracketed(t, i + 1, '(', ')') : null);
    if (g) { out += down(tex(g[0], true)); i = g[1]; continue; }
    const m = /^(\d{1,2})(?!\d)/.exec(rest), next = m ? rest.slice(m[0].length) : '';
    const ok = m && !/^(?:_|,(?:max|min|net|avg|tot|top)\b)/.test(next) && !EXTENSION.test(next) && (!/^[A-Za-z]/.test(next) || /^[A-Za-wα-ω](?![A-Za-z])/.test(next) || /^[A-Za-z][_^]/.test(next));
    if (ok && lower(m[0])) { out += lower(m[0]); i += 1 + m[0].length; } else { out += c; i++; }
  }
  return out;
}

const TRIG = '(?:sin|cos|tan|sec|csc|cot)';
const RULES = [
  // [(20 + 45)/2](4) would be drawn as a link to "4"
  [/\](?=\([-−+]?\d[\d.]*(?:\s?[A-Za-z/²³]{1,6})?\))/g, ']·'],
  [/(?<![-<=])<->(?!>)/g, '↔'], [/(?<![-<=])->(?!>)/g, '→'], [/(?<= )=>(?= )/g, '→'], [/(?<![<=>-])<=(?![=>])/g, '≤'], [/(?<![<=>-])>=(?![=>])/g, '≥'], [/(?<= )!=(?= )/g, '≠'], [/\+\/-(?=[\s\d(]|$)/g, '±'],
  [/(\d) ?[xX*] ?(?=10(?:\^|[⁰¹²³⁴-⁹⁻]))/g, '$1 × '],
  [/(?<=(?:^|[^A-Za-z])[A-Za-zα-ωΑ-Ω]|[\d)\]²³₀-₉]) \* (?=[\w(√½α-ωΑ-Ω])|(?<=[\w)\]²³₀-₉]) \* (?=(?:[A-Za-zα-ω](?![A-Za-z])|[\d(√½]))/g, ' · '],
  // units
  [/(?<![A-Za-z])((?:c|m|k)?m|ft|in|rad)\/s([23])(?![\w.]\w|\w)/g, (m, u, n) => `${u}/s${SUP[n]}`],
  [/(?<![A-Za-z])(k?g|N|J|W|people|lb)\/((?:c|m|k)?m)([23])(?!\w)/g, (m, a, u, n) => `${a}/${u}${SUP[n]}`],
  [/(?<![A-Za-z])(kg|N) ?[·*⋅ ]? ?m2(?:\/(s|kg)2)?(?!\w)/g, (m, a, b) => `${a}·m²${b ? `/${b}²` : ''}`],
  [/(?<=\d ?)([cmk]m)([23])(?!\w)/g, (m, u, n) => u + SUP[n]],
  // roots and integrals in words
  [/(?<![A-Za-z.√])sqrt(?=\()/g, '√'], [/(?<![A-Za-z.√])cbrt(?=\()/g, '∛'], [/(?<![A-Za-z.])sqrt ?(\d+|[a-z])(?![\w.(])/g, '√$1'],
  [/(?<![A-Za-z])integral ?(?=\((?:[^()\n]|\([^()\n]*\))*\) ?d[a-zθ]\b)/g, '∫'],
  // v0 = v₀: a letter with a 0 is never a product or a lost power
  [/(?<![A-Za-z_^.\\\d]|\b0)(\d*(?:Δ|m)?[vxytrhθω])0(?![\dA-Zb-df-z_]|e(?!\^)|\.\d)/g, '$1₀'],
  // squares that lost their caret, only in formulas everybody knows
  [/(?<![\d./])(?:1\/2|\(1\/2\)|½) ?(mv|kx|at|gt|Iω)2(?![\w.]\w|\w)/g, '½$1²'],
  [/(?<![A-Za-z\d])v(?:2|²) = v0?_?(?:02|0²|0\^2|₀²|₀2) \+ 2a/g, 'v² = v₀² + 2a'], [/(?<![A-Za-z\d])a2 ?\+ ?b2 ?= ?c2(?!\w)/g, 'a² + b² = c²'],
  [new RegExp(`(?<![A-Za-z])(${TRIG})2 ([a-zθ](?![A-Za-z])|\\([^()\\n]{1,12}\\)) ?([+\\-−]) ?(${TRIG})2 (?=[a-zθ(])`, 'g'), '$1² $2 $3 $4² '],
  [/(?<![\d./])(?:1\/2|\(1\/2\)) (?=[mkgaIρ] )(?=[mkgaIρ] ?[a-zωT][₀-₉ᵢa-z_]{0,4} ?²|[mkgaIρ] ?\()/g, '½ '],
  [/(?<![\d./])(?:1\/2|\(1\/2\)) ?(?=[mkgaIρ]{1,2}[a-zωT][₀-₉ᵢa-z_]{0,4} ?²|[mkgaIρ]\()/g, '½'],
  [/(?<![\d./])1\/2(?=\([-−]?[\d.]+(?: [^()\n]{1,8})?\)\([\d.]+(?: [^()\n]{1,8})?\)²)/g, '½'],
  // Greek letters written out
  [/(?<![A-Za-z])[Dd]elta[ -]?([xytvpr])(?![A-Za-z])/g, 'Δ$1'], [/(?<=\d) ?pi(?![A-Za-z])|(?<=[=/(·*−-] ?)pi(?![A-Za-z(])|(?<![A-Za-z])pi(?=\/\d| radians\b| ?r[²^])/g, 'π'],
  [/(?<=→ ?)infinity(?![a-z])/g, '∞'],
];
const THETA = /(?:[=(+·*/\d]|[a-z]\()\s?d?theta(?![a-z])|(?<![A-Za-z])d?theta\s?[)=+·*/^²]/;

// i^, j^ and k^ are the unit vectors when a line has two of them.
const vectors = t => t.replace(/^.*[ijk]\^.*$/gm, line => ((line.match(/(?<![A-Za-z])[ijk]\^(?![\w{(+\-−])/g) || []).length > 1 ? line.replace(/(?<![A-Za-z])([ijk])\^(?![\w{(+\-−])/g, (m, c) => ({ i: 'î', j: 'ĵ', k: 'k̂' })[c]) : line));

// A raw LaTeX command outside $ $: the command with its arguments, or the sign it stands for.
function commands(t) {
  if (!/\\[A-Za-z]/.test(t)) return t;
  let out = '', i = 0;
  while (i < t.length) {
    const m = t[i] === '\\' ? /^\\([A-Za-z]+)/.exec(t.slice(i, i + 24)) : null;
    if (!m) { if (t[i] === '\\') { out += t.slice(i, i + 2); i += 2; } else out += t[i++]; continue; }
    const name = m[1], known = GREEK[name] || SYMBOL[name] || RELATION[name] || OPERATOR[name];
    if (RELATION[name] && /[\w)]$/.test(out) && t[i + m[0].length] === ' ') out += ' ';
    if (known && !/^(?:Re|Im|in|to|star|square|gets|bullet|dot)$/.test(name)) { out += known; i += m[0].length; if (/^ [\\^_]/.test(t.slice(i, i + 2)) && !RELATION[name] && !OPERATOR[name]) i++; continue; }
    if (name === 'to' || name === 'in') { out += RELATION[name]; i += m[0].length; continue; }
    if (FUNCTIONS.has(name) && !LIMITS.has(name)) { out += (/[\w)]$/.test(out) ? ' ' : '') + name; i += m[0].length; continue; }
    if (/^(?:left|right|displaystyle|quad|qquad)$/.test(name)) { i += m[0].length; if (/quad/.test(name)) out += ' '; continue; }
    if (!/^(?:[dtc]?frac|d?binom|sqrt|text(?:bf|it|rm)?|mathrm|mathbf|mathbb|operatorname|boxed|vec|hat|bar|dot|ddot|overline|int|iint|oint|sum|prod|lim)$/.test(name)) { out += m[0]; i += m[0].length; continue; }
    // the command, its {…} and [..], and its ^ and _
    let end = i + m[0].length;
    for (;;) {
      const g = bracketed(t, end, '{', '}') || (end === i + m[0].length && bracketed(t, end, '[', ']')), s = /^[_^](?=\{)/.exec(t.slice(end, end + 2)) || /^[_^](?:\\[A-Za-z]+|[+\-−]?\w)/.exec(t.slice(end, end + 20));
      if (g) end = g[1]; else if (s) end += s[0].length; else break;
    }
    if (end === i + m[0].length && !BIG[name]) { out += m[0]; i = end; continue; }
    const s = tex(t.slice(i, end)), single = /^(?:[^/]*|½)$/.test(s) || /^\(.*\)$/.test(s), factor = /^ ?[A-Za-z(√\\]/.test(t.slice(end, end + 2)) && !/^ ?d[a-z]\b|^ (?!sin|cos|tan|sec|csc|cot|ln|log)[a-z]{2}/.test(t.slice(end, end + 5));
    out += single || !factor ? s : `(${s})`; i = end;
  }
  return out;
}

// Text between the protected parts.
function prose(t, theta) {
  let s = t;
  if (/<su[bp]>/.test(s)) s = s.replace(/<(su[bp])>([^<\n]{1,20})<\/\1>/g, (m, tag, x) => `${tag === 'sup' ? '^' : '_'}{${x}}`);
  s = commands(fix(s, CERTAIN));
  s = vectors(s).replace(MOLECULE, m => m.replace(/_\{?(\d+)\}?/g, (x, n) => lower(n)));
  s = fix(s, RULES.slice(0, 9));
  if (/[_^∫]/.test(s)) s = smallText(s);
  s = fix(s, RULES.slice(9));
  return theta ? s.replace(/(?<![A-Za-z])(d?)theta(?![A-Za-z]|\*\*|::| (?:wave|rhythm|band|oscillation|activity))/g, '$1θ') : s;
}

// ---- Markdown ----
const KEEP = /\]\((?![-−+]?\d[\d.]*(?:\s?[A-Za-z/²³]{1,6})?\))(?:<[^>\n]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*")?\)|\[\[[^\]\n]*\]\]|\b(?:https?|file|obsidian):\/\/[^\s)>\]]+|\bwww\.[^\s)>\]]+|\b[A-Za-z]:\\[^\s"'`]*|[^\s()[\]"'*`|]+\.(?:pdf|docx?|pptx?|xlsx?|png|jpe?g|gif|svg|webp|txt|md|csv|html?|m4a|mp[34]|mjs|js|py|json|zip|odt|heic)\b/gi;
const SUSPECT = /[\\^$_*∫√\u0007\u0008\u000b\u000c]|\t(?:heta|imes|ext|o |an)|\r[a-z]|\n(?:eq|abla|otin)\b|\]\([-−+]?\d|<su[bp]>|->|<=|>=|=>|!=|\+\/-|\/(?:s|c?m|k?m)[23]|[cmk]m[23]\b|\bm2\b|sqrt|cbrt|integral ?\(|heta|imes\b|\brac\b|abla\b|ight|\bpi\b|\dpi\b|[Dd]elta[ -]?[xytvpr]\b|[vxytrhθω]0|(?:mv|kx|at|gt|Iω)2|\bv2\b|\ba2\b|(?:sin|cos|tan|sec|csc|cot)2|1\/2 ?[mkgaIρ(]|infinity|10\^/; // eslint-disable-line no-control-regex

// Splits Markdown into [text, keep] parts: the lines at the top, code and the sliders' formulas are kept.
function blocks(text) {
  const parts = [], add = (s, keep) => { if (!s) return; const last = parts.at(-1); if (last && last[1] === keep) last[0] += s; else parts.push([s, keep]); };
  const front = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(text)?.[0] || '';
  add(front, true);
  let fence = '';
  for (const line of text.slice(front.length).split(/(?<=\n)/)) {
    const m = /^[ \t>]*(?:[-*+] +|\d+[.)] +)?(`{3,}|~{3,})/.exec(line);
    if (!fence && /^\s*(?:[-*>] *)?\*Formula:?\*/.test(line)) { add(line, true); continue; } // a slider reads it as it is
    if (fence) { add(line, true); if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /[`~]\s*$/.test(line)) fence = ''; continue; }
    if (m && !line.slice(line.indexOf(m[1]) + m[1].length).includes('`')) { fence = m[1]; add(line, true); continue; }
    add(line, false);
  }
  return parts;
}
const splitKeep = (text, re, use) => {
  let out = '', from = 0;
  for (const m of text.matchAll(re)) { out += use(text.slice(from, m.index)) + m[0]; from = m.index + m[0].length; }
  return out + use(text.slice(from));
};

export function plainMath(text) {
  const source = String(text ?? '');
  if (!SUSPECT.test(source) && !THETA.test(source)) return source;
  const theta = THETA.test(source), parts = blocks(source);
  // A flowchart's list is matched to its boxes by the words, and a slider to its formula by the letter: those stay.
  const drawn = parts.filter(p => p[1]).map(p => p[0]).join('\n');
  const label = (m, name) => /^\s*=\s/.test(m.slice(m.lastIndexOf('*') + 1)) || drawn.includes(`"${name}"`) || drawn.includes(`[${name}]`);
  return parts.map(([part, keep]) => {
    if (keep) return part;
    const t = delimitedOutsideCode(fix(part, LOST));
    return splitKeep(t, /(`+)(?!`)(?:(?!\1)[^\n]|(?<=`)`)*?[^`\n]\1(?!`)/g, code => splitKeep(code, KEEP, open => {
      let out = '', from = 0;
      for (const m of open.matchAll(/\*\*([^*\n]+)\*\*(?::|\s*=\s)?/g)) {
        if (!label(m[0], m[1])) continue;
        out += prose(open.slice(from, m.index), theta) + m[0]; from = m.index + m[0].length;
      }
      return out + prose(open.slice(from), theta);
    }));
  }).join('');
}
const delimitedOutsideCode = t => (/\\[[(]|\$/.test(t) ? splitKeep(t, /(`+)(?!`)(?:(?!\1)[^\n]|(?<=`)`)*?[^`\n]\1(?!`)/g, delimited) : t);

// ---- a model's JSON ----
const N_WORDS = 'neq|nabla|notin|not(?=\\s*(?:=|\\\\))|nexists|nleq|ngeq|nmid|nearrow|nwarrow|nolimits|neg|nRightarrow|nonumber|notag';
const T_WORDS = 'theta|times|text(?:bf|it|rm|style)?|tau|tanh?|to|tfrac|therefore|tilde|triangle|top|tag';
const R_WORDS = 'right(?:arrow|leftharpoons)?|rho|rangle|rfloor|rceil|rvert|rbrace|rm';
const LATEX_ESCAPE = new RegExp(`^\\\\(?:[bf](?=[A-Za-z])|(?:${N_WORDS}|${T_WORDS}|${R_WORDS})(?![A-Za-z]))`);

// Doubles the backslashes that belong to LaTeX, so JSON.parse gives "\frac" back. "\n" and "\t" stay a line break and a tab
// unless what follows makes a LaTeX word: "\neq" and "\theta" do, "\nu = x²" (a new line that starts with u) doesn't.
export function repairJsonEscapes(raw) {
  return String(raw ?? '').replace(/"(?:[^"\\]|\\[\s\S])*"/g, lit => {
    if (!/[\\\n\r\t]/.test(lit)) return lit;
    let out = '', i = 0;
    while (i < lit.length) {
      const c = lit[i];
      if (c === '\n') { out += '\\n'; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\t') { out += '\\t'; i++; continue; }
      if (c !== '\\') { out += c; i++; continue; }
      const next = lit[i + 1], rest = lit.slice(i, i + 24);
      if (next === '\\' || next === '"' || next === '/') { out += c + next; i += 2; continue; }
      if (next === 'u' && /^\\u[0-9a-fA-F]{4}/.test(rest)) { out += rest.slice(0, 6); i += 6; continue; }
      if (next === "'") { out += "'"; i += 2; continue; }
      const math = LATEX_ESCAPE.test(rest) && !/^\\tan\s+[a-z]{2}/.test(rest)
        || (/^\\nu(?![A-Za-z]|\s*=|[ -][a-z]{2})/.test(rest)) || (/^\\ne\s+[-\d\\a-z(]/.test(rest) && !/^\\ne\s+[a-z]{2}/.test(rest) && /[\w)}|]\s$/.test(out));
      out += math || !/[bfnrtu]/.test(next || '') || (next === 'u') ? '\\\\' : `\\${next}`;
      i += math || !/[bfnrtu]/.test(next || '') || (next === 'u') ? 1 : 2;
    }
    return out;
  });
}

// JSON.parse for a model's answer, with the LaTeX kept. Throws like JSON.parse when it isn't JSON.
export function parseModelJson(raw) {
  const text = String(raw ?? '');
  try { return JSON.parse(repairJsonEscapes(text)); } catch { return JSON.parse(text); }
}
