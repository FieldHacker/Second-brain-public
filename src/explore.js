// Formula explorers: "## Explore: <title>" sections in a study guide become sliders that change a formula's inputs
// and show the result live, with a graph of the result against one input (like ChatGPT's interactive explainers).
// The Markdown stays readable anywhere else:
//
//   ## Explore: Newton's second law
//
//   *Formula:* `a = F / m`
//
//   *Result:* acceleration, m/s²
//
//   - **F** = 10 N (from 0 to 50, step 1): net force
//   - **m** = 5 kg (from 1 to 20, step 0.5): mass
//
//   *Try:* Double the mass and watch the acceleration halve.
//
// The guide writer (scripts/unit-guides.mjs) and the page both use this file: the writer drops any explorer whose
// formula doesn't parse or evaluate, and the page evaluates it. Formulas are never run as JavaScript: a small parser
// below only knows numbers, the explorer's own variables, + - * / ^, parentheses and the functions in EX_FUNCS.
// Top-level names start with "ex" because scripts/assemble.mjs joins every src module into one scope.

const exRad = Math.PI / 180;
// The only functions a formula may call. Degree versions exist because physics angles are usually given in degrees.
const EX_FUNCS = {
  sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log: Math.log10,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sind: x => Math.sin(x * exRad), cosd: x => Math.cos(x * exRad), tand: x => Math.tan(x * exRad),
  asind: x => Math.asin(x) / exRad, acosd: x => Math.acos(x) / exRad, atand: x => Math.atan(x) / exRad,
};
const EX_CONSTS = { pi: Math.PI, e: Math.E };
const EX_MAX_LEN = 240, EX_MAX_TOKENS = 160;
const EX_HAS = (o, k) => Object.prototype.hasOwnProperty.call(o, k);   // never reach Object.prototype names like "constructor"

// "2.5", "F", "*", ... ; typographic signs (−, ×, ·, ÷) count as the plain ones. Throws on anything else.
function exTokens(src) {
  const s = String(src).replace(/[−–]/g, '-').replace(/[×·]/g, '*').replace(/÷/g, '/');
  if (s.length > EX_MAX_LEN) throw new Error('formula too long');
  const out = [], re = /\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|([-+*/^(),]))/y;
  let at = 0;
  while (at < s.length) {
    if (/^\s*$/.test(s.slice(at))) break;
    re.lastIndex = at;
    const m = re.exec(s);
    if (!m) throw new Error(`unexpected "${s.slice(at).trim()[0]}"`);
    out.push(m[1] !== undefined ? { num: Number(m[1]) } : m[2] !== undefined ? { id: m[2] } : { op: m[3] });
    at = re.lastIndex;
    if (out.length > EX_MAX_TOKENS) throw new Error('formula too long');
  }
  return out;
}

// Parse an expression into a function of a { name: number } scope, plus the variable names it reads.
// Grammar: expr = term (+|- term)* ; term = unary (*|/ unary)* ; unary = (+|-) unary | power ;
// power = primary (^ unary)? (so -x^2 is -(x^2) and 2^-1 works) ; primary = number | name | name(args) | (expr).
export function exCompile(src) {
  const t = exTokens(src), vars = new Set();
  let i = 0;
  const peek = () => t[i], isOp = o => t[i]?.op === o;
  const need = o => { if (!isOp(o)) throw new Error(`expected "${o}"`); i++; };
  const primary = () => {
    const tok = t[i++];
    if (!tok) throw new Error('formula ends too soon');
    if (tok.num !== undefined) { const v = tok.num; return () => v; }
    if (tok.op === '(') { const e = expr(); need(')'); return e; }
    if (tok.id !== undefined) {
      const name = tok.id;
      if (isOp('(')) {
        if (!EX_HAS(EX_FUNCS, name)) throw new Error(`unknown function ${name}`);
        i++; const arg = expr(); need(')');
        const f = EX_FUNCS[name];
        return s => f(arg(s));
      }
      if (EX_HAS(EX_FUNCS, name)) throw new Error(`${name} needs parentheses`);
      if (EX_HAS(EX_CONSTS, name)) { const v = EX_CONSTS[name]; return () => v; }
      vars.add(name);
      return s => (EX_HAS(s, name) ? Number(s[name]) : NaN);
    }
    throw new Error(`unexpected "${tok.op}"`);
  };
  const power = () => { const b = primary(); if (!isOp('^')) return b; i++; const p = unary(); return s => Math.pow(b(s), p(s)); };
  const unary = () => {
    if (isOp('-')) { i++; const u = unary(); return s => -u(s); }
    if (isOp('+')) { i++; return unary(); }
    return power();
  };
  const term = () => {
    let a = unary();
    while (isOp('*') || isOp('/')) { const o = t[i++].op, b = unary(), l = a; a = o === '*' ? s => l(s) * b(s) : s => l(s) / b(s); }
    return a;
  };
  const expr = () => {
    let a = term();
    while (isOp('+') || isOp('-')) { const o = t[i++].op, b = term(), l = a; a = o === '+' ? s => l(s) + b(s) : s => l(s) - b(s); }
    return a;
  };
  if (!t.length) throw new Error('empty formula');
  const fn = expr();
  if (peek()) throw new Error(`unexpected "${peek().op ?? peek().id ?? peek().num}"`);
  return { fn, vars: [...vars] };
}

// "a = F / m" → { output: 'a', expr: 'F / m', fn, vars }; throws when it isn't "name = expression".
export function exFormula(text) {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^=]+?)\s*$/.exec(String(text || ''));
  if (!m) throw new Error('a formula is "name = expression"');
  if (EX_HAS(EX_FUNCS, m[1]) || EX_HAS(EX_CONSTS, m[1])) throw new Error(`${m[1]} can't be the result's name`);
  const { fn, vars } = exCompile(m[2]);
  if (vars.includes(m[1])) throw new Error('the result appears on both sides');
  return { output: m[1], expr: m[2], fn, vars };
}

const exNum = v => typeof v === 'number' && Number.isFinite(v);
const exText = (s, max = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// A whole explorer checked and tidied, or null when it can't work: the formula must parse, every variable it reads must
// be an input, each input needs min < max, and the starting values must give a finite result. Used by the guide writer
// before anything reaches a note, and by the page on what it reads back.
export function exCheck(x) {
  try {
    const f = exFormula(x?.formula);
    const inputs = [], seen = new Set();
    for (const raw of Array.isArray(x?.inputs) ? x.inputs : []) {
      const symbol = exText(raw?.symbol, 24);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(symbol) || seen.has(symbol) || symbol === f.output || !f.vars.includes(symbol)) continue;
      // a missing number stays missing (NaN), not 0 as Number(null) would make it
      const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
      let [min, max, step, value] = [raw?.min, raw?.max, raw?.step, raw?.value].map(num);
      if (!exNum(min) || !exNum(max) || min >= max) continue;
      if (!exNum(step) || step <= 0 || step > max - min) step = exNiceStep(max - min);
      if (!exNum(value)) value = min;
      value = Math.min(max, Math.max(min, value));
      seen.add(symbol);
      inputs.push({ symbol, name: exText(raw?.name), unit: exText(raw?.unit, 24).replace(/[()*_`[\]]/g, ''), min, max, step, value });
    }
    if (!inputs.length || inputs.length > 6 || f.vars.some(v => !seen.has(v))) return null;
    const result = f.fn(Object.fromEntries(inputs.map(p => [p.symbol, p.value])));
    if (!exNum(result)) return null;
    return { title: exText(x?.title, 90), section: exText(x?.section, 200), formula: `${f.output} = ${exText(f.expr, 200)}`, output: f.output,
      outputName: exText(x?.output?.name ?? x?.outputName), outputUnit: exText(x?.output?.unit ?? x?.outputUnit, 24).replace(/[()*_`[\]]/g, ''),
      inputs, caption: exText(x?.caption, 240), fn: f.fn };
  } catch { return null; }
}

// About 50 slider positions across a range, on a round number (1, 2 or 5 times a power of ten).
export function exNiceStep(span) {
  if (!exNum(span) || span <= 0) return 1;
  const raw = span / 50, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

// A result the way he'd write it: 4 significant figures, powers of ten for very big or very small numbers.
export function exFormat(v) {
  if (!exNum(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e6 || a < 1e-3) return v.toExponential(2).replace(/e\+?(-?)(\d+)$/, (_, s, d) => ` × 10^${s}${d}`);
  return String(Number(v.toPrecision(4)));
}

// The Markdown lines for one checked explorer (heading at the given level).
export function exLines(x, level = 2) {
  const head = `${'#'.repeat(level)} Explore: ${x.title || x.outputName || 'the formula'}`;
  const esc = s => String(s).replace(/[*_`[\]]/g, m => `\\${m}`);
  const result = [x.outputName, x.outputUnit].filter(Boolean).map(esc).join(', ');
  return [head, '', `*Formula:* \`${x.formula.replace(/`/g, '')}\``, '', ...(result ? [`*Result:* ${result}`, ''] : []),
    ...x.inputs.map(p => `- **${p.symbol}** = ${p.value}${p.unit ? ` ${esc(p.unit)}` : ''} (from ${p.min} to ${p.max}, step ${p.step})${p.name ? `: ${esc(p.name)}` : ''}`), '',
    ...(x.caption ? [`*Try:* ${esc(x.caption)}`, ''] : [])];
}

// One input line as the page reads it back ("F = 10 N (from 0 to 50, step 1): net force"), or null.
export function exParseInput(text) {
  const N = '([-+−]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?)';
  const m = new RegExp(`^\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*${N}\\s*([^()]*?)\\s*\\(\\s*from\\s+${N}\\s+to\\s+${N}\\s*(?:,\\s*step\\s+${N})?\\s*\\)\\s*(?::\\s*([\\s\\S]*))?$`, 'i')
    .exec(String(text || '').replace(/\s+/g, ' '));
  if (!m) return null;
  const n = s => (s === undefined ? undefined : Number(s.replace('−', '-')));
  return { symbol: m[1], value: n(m[2]), unit: m[3].trim(), min: n(m[4]), max: n(m[5]), step: n(m[6]), name: (m[7] || '').trim() };
}

// Points of the result as one input sweeps its range (the others held), split where the result isn't a real number.
export function exSweep(x, symbol, values, n = 80) {
  const p = x.inputs.find(q => q.symbol === symbol);
  if (!p) return [];
  const runs = [];
  let run = [];
  for (let k = 0; k <= n; k++) {
    const v = p.min + (p.max - p.min) * k / n, y = x.fn({ ...values, [symbol]: v });
    if (exNum(y)) run.push([v, y]); else if (run.length) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  return runs;
}
