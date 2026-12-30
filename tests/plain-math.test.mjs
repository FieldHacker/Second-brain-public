import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainMath, parseModelJson } from '../scripts/plain-math.mjs';
import { unitPrompt, summarizeUnits } from '../scripts/unit-pages.mjs';
import { mapPrompt, reducePrompt, makePack } from '../scripts/study-packs.mjs';

const R = String.raw;
// each line is changed as shown, and a second run changes nothing
const becomes = pairs => { for (const [from, to] of pairs) { assert.equal(plainMath(from), to); assert.equal(plainMath(to), to, `twice: ${from}`); } };
const stays = lines => { for (const l of lines) assert.equal(plainMath(l), l); };

test('LaTeX and lost backslashes become plain signs', () => becomes([
  ['using the formula $ S = rac{a}{1 - r} $, where $ a $ is the first term', 'using the formula S = a/(1 − r), where a is the first term'],
  ['S = \u000crac{a}{1 - r}', 'S = a/(1 − r)'],
  ['with p \neq 1 and sin \theta', 'with p ≠ 1 and sin θ'],
  ['convergence if $ p > 1 $ and divergence if $ p eq 1 $.', 'convergence if p > 1 and divergence if p ≤ 1.'],
  [R`From the solutions: \(\lim_{x\to 1} \frac{x^2+3x-4}{x-1}\).`, 'From the solutions: lim(x→1) (x² + 3x − 4)/(x − 1).'],
  [R`expressions such as \((\sin x)^{\tan x}\)`, 'expressions such as (sin x)^(tan x)'],
  [R`**\(k_\text{parallel}\approx112\text{ N/m}\)**`, '**k_parallel ≈ 112 N/m**'],
  [R`\boxed{\frac{dy}{dx}=f(y)}`, 'dy/dx = f(y)'],
]));

test('carets, units and v0 become raised and lowered signs', () => becomes([
  ['(tan x)\'=sec^2 x and x^n', '(tan x)\'=sec² x and xⁿ'],
  ['a = -9.8 m/s2, or 9.8 m/s^2.', 'a = -9.8 m/s², or 9.8 m/s².'],
  ['v^2 = v_0^2 + 2ad, x = x0 + v0 t', 'v² = v₀² + 2ad, x = x₀ + v₀ t'],
  ['x = 2.60 x 10^3 m, theta = tan^-1(8/6)', 'x = 2.60 × 10³ m, θ = tan⁻¹(8/6)'],
  ['P = M / (1 + Ae^(-kt))', 'P = M / (1 + Ae^(−kt))'],
  ['1/2mv0^2 = 1/2kx_max^2', '½mv₀² = ½kx_max²'],
  ['F(x)=∫[a to x] f(t) dt and ∫₀^2π r^2 dθ', 'F(x)=∫ₐˣ f(t) dt and ∫₀^(2π) r² dθ'],
  ['d = 100 + [(20 + 45)/2](4)', 'd = 100 + [(20 + 45)/2]·(4)'],
]));

test('what is plain already, or can not be known, stays', () => stays([
  'e^(−bt/m), x^(2/3), e^(−x), 2^(5x), F_N, v_y, v_i, k_h', '∫₀^π x sin x dx = ∫₀^(2π) dx',
  'H2O, CO2, Na+, Ca2+ and K+', 'The nerves C6 and T4 leave the spine; L5 is below.', 'It costs $5 and $10, or $1,200 a year.',
  'm1 = 2 kg and m2 = 5 kg', '![x](images/unit_1^2.png) and [the key](Files/v0_m2.pdf)', '[[Unit 5 - x^2|the note]]',
  'See https://example.com/a_1^2?x=m/s2 for more', 'HW_unit_2.odt and file_name_2', 'use `x^2` in code', '```mermaid\nflowchart LR\n  A["v0^2"] --> B\n```',
  '---\ntitle: "x^2 and v0"\n---\n', '*Formula:* `v = v0 + a * t^2`', '**theta**: an angle', 'theta::an angle', 'Theta waves are slow.', 'A plain sentence.', '',
]));

test('a model\'s JSON keeps its LaTeX, and real line breaks and tabs', () => {
  const words = ['frac{1}{2}', 'neq 1', 'theta', 'times 2', 'beta', 'right)', 'rho', 'nu'];
  assert.deepEqual(parseModelJson(`{"a":[${words.map(w => `"p \\${w}"`).join(',')}]}`).a, words.map(w => `p \\${w}`));
  assert.deepEqual(parseModelJson(R`{"a":"one\ntwo\tthree \"q\" \u00e9 \\frac","b":"x\nu = 2x\nu is new\nnext\rreturn"}`),
    { a: 'one\ntwo\tthree "q" é \\frac', b: 'x\nu = 2x\nu is new\nnext\rreturn' });
  assert.throws(() => parseModelJson('not json'));
});

test('unit summaries and study packs ask for plain formulas and repair what comes back', async () => {
  const plan = { course: 'Calc', rel: 'School/Calc', year: '2029-30' }, unit = { name: 'Ch 9', title: 'Ch 9', notes: [], files: ['x'.repeat(500)], pages: [], assignments: [], tests: [], latest: 1 };
  const pack = { course: 'Calc', title: 't', points: [], terms: [], stressed: [], part: 'x', i: 1, n: 1 };
  for (const p of [unitPrompt(plan, unit, 'd'), mapPrompt(pack), reducePrompt(pack)]) assert.match(p, /plain text, never as LaTeX/);
  const answer = content => async () => ({ ok: true, json: async () => ({ message: { content } }) });
  const store = {};
  await summarizeUnits('/nowhere', [{ ...plan, units: [unit] }], store, { ollama: 'http://x', model: 'm', fetchImpl: answer(R`{"learned":["S = \frac{a}{1 - r} when r \neq 1"],"focus":["sin \theta"]}`) });
  assert.deepEqual([store.units['School/Calc#Ch 9'].learned, store.units['School/Calc#Ch 9'].focus], [['S = a/(1 − r) when r ≠ 1'], ['sin θ']]);
  const made = await makePack({ transcript: 'word '.repeat(400), title: 't', course: 'Calc', ollama: 'http://x', model: 'm',
    fetchImpl: answer(R`{"points":[],"stressed":[],"terms":[{"term":"Alternator","definition":"(-1)^n"}],"summary":["a = \frac{F}{m}"],"questions":[{"question":"x^2?","answer":"$2x$"}]}`) });
  assert.deepEqual(made, { summary: ['a = F/m'], questions: [{ question: 'x²?', answer: '2x' }], stressed: [], terms: [{ term: 'Alternator', definition: '(-1)ⁿ' }] });
});
