// Formula explorers: the parser only evaluates arithmetic on the explorer's own inputs, the writer drops explorers
// that can't work, and the Markdown it writes reads back into the same explorer on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { exCompile, exFormula, exCheck, exLines, exParseInput, exFormat, exSweep, exNiceStep } from '../src/explore.js';

const newton = { title: "Newton's second law", section: 'Forces', formula: 'a = F / m', output: { name: 'acceleration', unit: 'm/s²' },
  inputs: [{ symbol: 'F', name: 'net force', unit: 'N', min: 0, max: 50, step: 1, value: 10 }, { symbol: 'm', name: 'mass', unit: 'kg', min: 1, max: 20, step: 0.5, value: 5 }],
  caption: 'Double the mass and watch a halve.' };

test('formulas follow the usual order of operations and know only the listed functions', () => {
  const at = (src, scope = {}) => exCompile(src).fn(scope);
  assert.equal(at('2 + 3 * 4'), 14);
  assert.equal(at('-x^2', { x: 3 }), -9);
  assert.equal(at('2^-1'), 0.5);
  assert.equal(at('2^3^2'), 512, '^ groups to the right');
  assert.equal(at('(1 + 2) * 3'), 9);
  assert.ok(Math.abs(at('sind(30)') - 0.5) < 1e-12);
  assert.ok(Math.abs(at('2 * pi * r', { r: 1 }) - 2 * Math.PI) < 1e-12);
  assert.equal(at('1.5e3 / 3'), 500);
  assert.equal(at('6 × 2 − 1 ÷ 1'), 11, 'typographic signs count as the plain ones');
  assert.deepEqual(exCompile('0.5 * m * v^2').vars.sort(), ['m', 'v']);
  for (const bad of ['alert(1)', 'x.constructor', 'x[0]', '2 * (x', 'x x', 'sqrt', '`x`', 'x = 2', '', 'a; b', 'constructor(1)'])
    assert.throws(() => exCompile(bad).fn({ x: 1 }), Error, bad);
  // names like "constructor" or "__proto__" are plain variables: never Object.prototype's members
  assert.ok(Number.isNaN(exCompile('constructor + 1').fn({})));
  assert.ok(Number.isNaN(exCompile('__proto__ * 2').fn({})));
  assert.throws(() => exCompile('x+'.repeat(200) + 'x'), /too long/);
});

test('a formula is "result = expression" with the result only on the left', () => {
  const f = exFormula('a = F / m');
  assert.equal(f.output, 'a'); assert.deepEqual(f.vars, ['F', 'm']); assert.equal(f.fn({ F: 10, m: 5 }), 2);
  for (const bad of ['F / m', 'a = a * 2', 'sin = x', 'a == b', '2 = x']) assert.throws(() => exFormula(bad), Error, bad);
});

test('exCheck keeps a working explorer and drops ones that cannot work', () => {
  const x = exCheck(newton);
  assert.equal(x.formula, 'a = F / m'); assert.equal(x.output, 'a'); assert.equal(x.outputUnit, 'm/s²');
  assert.equal(x.fn({ F: 10, m: 5 }), 2);
  assert.equal(exCheck({ ...newton, formula: 'a = F / k' }), null, 'every variable must be an input');
  assert.equal(exCheck({ ...newton, formula: 'a = F +' }), null, 'formula must parse');
  assert.equal(exCheck({ ...newton, inputs: [newton.inputs[0], { ...newton.inputs[1], value: 0, min: 0 }] }), null, 'start must give a number (no 10 / 0)');
  assert.equal(exCheck({ ...newton, inputs: [newton.inputs[0], { ...newton.inputs[1], min: 5, max: 5 }] }), null, 'min must be below max');
  const fixed = exCheck({ ...newton, inputs: [{ ...newton.inputs[0], step: 0, value: 999 }, { ...newton.inputs[1], step: null, value: null }] });
  assert.equal(fixed.inputs[0].value, 50, 'start is clamped into the range');
  assert.equal(fixed.inputs[0].step, exNiceStep(50));
  assert.equal(fixed.inputs[1].value, 1, 'a missing start uses min');
  assert.equal(exCheck(null), null); assert.equal(exCheck({ formula: 'y = 2' }), null, 'nothing to slide');
});

test('the Markdown an explorer writes reads back into the same explorer', () => {
  const x = exCheck(newton), md = exLines(x).join('\n');
  assert.match(md, /^## Explore: Newton's second law\n\n\*Formula:\* `a = F \/ m`\n\n\*Result:\* acceleration, m\/s²\n\n- \*\*F\*\* = 10 N \(from 0 to 50, step 1\): net force/);
  assert.match(exLines(x, 4)[0], /^#### Explore:/);
  // what the page sees: markdown-it's HTML, read as text, the way study.js reads list items
  const html = new MarkdownIt().render(md);
  assert.match(html, /<h2>Explore: Newton's second law<\/h2>\n<p><em>Formula:<\/em> <code>a = F \/ m<\/code><\/p>\n<p><em>Result:<\/em> acceleration, m\/s²<\/p>\n<ul>/);
  const items = [...html.matchAll(/<li>(.*?)<\/li>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
  const back = exCheck({ title: 'x', formula: 'a = F / m', output: {}, inputs: items.map(exParseInput) });
  assert.deepEqual(back.inputs.map(p => [p.symbol, p.value, p.unit, p.min, p.max, p.step, p.name]), [['F', 10, 'N', 0, 50, 1, 'net force'], ['m', 5, 'kg', 1, 20, 0.5, 'mass']]);
  assert.deepEqual(exParseInput('n = 2 (from 1 to 5): moles'), { symbol: 'n', value: 2, unit: '', min: 1, max: 5, step: undefined, name: 'moles' });
  assert.equal(exParseInput('just words'), null);
});

test('results read like he would write them, and the graph skips points that are not numbers', () => {
  assert.equal(exFormat(2), '2'); assert.equal(exFormat(2.0000001), '2'); assert.equal(exFormat(3.14159), '3.142');
  assert.equal(exFormat(1234567), '1.23 × 10^6'); assert.equal(exFormat(0.000123), '1.23 × 10^-4'); assert.equal(exFormat(NaN), '—');
  const x = exCheck({ title: 'root', formula: 'y = sqrt(t)', output: {}, inputs: [{ symbol: 't', min: -1, max: 1, step: 0.1, value: 0.5 }] });
  const runs = exSweep(x, 't', { t: 0.5 }, 20);
  assert.equal(runs.length, 1); assert.ok(runs[0].every(([t]) => t >= 0), 'negative t gives NaN and is left out');
  assert.deepEqual(exSweep(x, 'nope', {}), []);
});
