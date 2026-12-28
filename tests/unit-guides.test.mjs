import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { courseUnits, makeUnitGuides, toMermaid, unitKey, displayName, GUIDE_SCHEMA } from '../scripts/unit-guides.mjs';
import { openaiKey, keyFromCredentialOutput, costOf } from '../scripts/openai.mjs';
import { parseFlowchart } from '../src/diagram.js';
import { run, readNote } from '../scripts/upcoming.mjs';

const NOW = new Date(2029, 11, 10, 15, 0);   // school year 2029-30
const COURSE = 'School/Science/2029-30/Anatomy';
const KEY = 'sk-test-abcdefghijklmnopqrstuvwxyz123456';
const say = (words, n) => Array.from({ length: n }, (_, i) => `${words} point ${i}.`).join(' ');
const NERVES = 'neuron axon dendrite myelin synapse action potential sodium potassium depolarization repolarization neurotransmitter';
const MUSCLES = 'sarcomere actin myosin troponin tropomyosin calcium crossbridge contraction fascicle tendon';

function vault() {
  const v = mkdtempSync(join(tmpdir(), 'guides-'));
  const put = (rel, text) => { mkdirSync(dirname(join(v, rel)), { recursive: true }); writeFileSync(join(v, rel), text); };
  const file = (unit, name, body, modified = '2029-12-01') => put(`${COURSE}/Canvas/${unit}/Files/${name}.md`,
    `---\nsource: canvas-file\ntype: file\ncourse: "Anatomy"\nunit: "${unit}"\nfile: "${name}"\nfile_modified: ${modified}T12:00:00.000Z\n---\n# ${name}\n\nText of the file.\n\n## Slide 1\n\n~~~text\n${body}\n~~~\n`);
  file('Nervous System 1 & 2 Copy', 'Nervous System 1.pptx', say(NERVES, 40));
  file('Nervous System 1 & 2 Copy', 'Nervous System Terminology quiz study guide.docx', `Know these 30 terms: ${NERVES}. Label the neuron diagram.`);
  file('Muscular System', 'Muscles.pdf', say(MUSCLES, 40), '2029-11-01');
  file('First week business', 'Syllabus.pdf', say('grading late work policy', 80));
  put(`${COURSE}/Canvas/Anatomy Canvas.md`, '---\nsource: canvas-hub\ntags: [hub, canvas]\n---\n# Anatomy Canvas\n');
  put(`${COURSE}/Canvas/Announcements/2029-12-01 Hi.md`, '---\ntype: announcement\n---\n# Hi\n');
  put(`${COURSE}/Anatomy.md`, '---\nsource: apple-notes-hub\ntags: [hub, apple-notes]\n---\n# Anatomy\n\n- [[Nervous System Day 1.m4a]]\n');
  put(`${COURSE}/Nervous System Day 1.m4a.md`, `---\ncreated: 2029-12-07\nsource: apple-notes\n---\n# Nervous System Day 1.m4a\n\n`
    + `> [!recording] Nervous System Day 1.m4a, 38 min recording\n\n### Transcript of Nervous System Day 1.m4a\n\n${say(`so the ${NERVES} is on the quiz`, 30)}\n\n`
    + `> [!recording] Nervous System Day 2.m4a, 45 min recording\n\n### Transcript of Nervous System Day 2.m4a\n\n${say(`today the ${NERVES} again`, 30)}\n`);
  put(`${COURSE}/Nervous System Day 1 - Study pack.md`, `---\nsource: study-pack\n---\n# pack\n\n${say(NERVES, 20)}\n`);
  put(`${COURSE}/The Muscular System.md`, `---\ncreated: 2029-11-12\nsource: apple-notes\n---\n# The Muscular System\n\n[!handwriting] ${say(MUSCLES, 15)}\n`);
  put(`${COURSE}/v=6-x.md`, '---\nsource: apple-notes\n---\n# v=6-x\n\n[!handwriting] (2x+1)/(x-3) price units 125% product. Part of [[Anatomy]].\n');
  return v;
}
const upcoming = { items: [{ id: 'quiz1', kind: 'test', title: 'Anatomy Nervous System Terminology Quiz', date: '2029-12-11', course: 'Anatomy', done: false, note: '"all 30 terms"' }] };

const GUIDE = {
  topic: 'Neurons and how they signal', overview: 'Neurons carry impulses.',
  sections: [{ heading: 'Neuron parts', points: ['Dendrites receive.', 'Axons send.'] }], stressed: ['Know the neuron diagram'],
  terms: [{ term: 'Axon', definition: 'Carries impulses away from the cell body.' }, { term: 'Synapse', definition: 'Junction between neurons.' }],
  diagrams: [{ title: 'Action potential', direction: 'TD', caption: 'In order.', nodes: [{ id: 'a', label: 'Stimulus [threshold]', detail: 'A  push past -55 mV.' }, { id: 'b', label: 'Na+ rushes in', detail: 'Depolarizes the cell.' }, { id: 'c', label: 'K+ leaves "fast"', detail: '' }],
    edges: [{ from: 'a', to: 'b', label: 'opens | channels' }, { from: 'Na+ rushes in', to: 'c', label: '' }, { from: 'a', to: 'zzz', label: '' }] }],
  tables: [{ title: 'Sympathetic vs parasympathetic', columns: ['Part', 'Does'], rows: [['Sympathetic', 'Fight | flight'], ['Parasympathetic']] }],
  test: { name: 'Terminology quiz', covers: ['All 30 terms'], practice: [{ question: 'What is an axon?', answer: 'It sends impulses.' }] },
  questions: [{ question: 'What does a dendrite do?', answer: 'Receives impulses.' }], gaps: [],
};
function fakeOpenAI(calls, { status = 200, finish = 'stop' } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body, auth: init.headers.authorization });
    if (status !== 200) return { ok: false, status, json: async () => ({ error: { message: 'Incorrect API key provided' } }) };
    return { ok: true, json: async () => ({ choices: [{ finish_reason: finish, message: { content: finish === 'stop' ? JSON.stringify(GUIDE) : '{"topic": "Neu' } }],
      usage: { prompt_tokens: 40_000, completion_tokens: 6_000, prompt_tokens_details: { cached_tokens: 2_000 } } }) };
  };
}
const opts = (v, calls, extra = {}) => ({ storePath: join(v, '.unit-guides.json'), upcoming, now: NOW, key: KEY, route: null, fetchImpl: fakeOpenAI(calls), ...extra });

test('units follow the Canvas modules; loose notes go to the unit they share words with', () => {
  const v = vault();
  const { units, loose } = courseUnits(v, { course: 'Anatomy', rel: COURSE });
  assert.deepEqual(units.map(u => u.name), ['Muscular System', 'Nervous System 1 & 2 Copy']);   // "First week business" isn't a unit
  const nerves = units[1], muscles = units[0];
  assert.equal(nerves.display, 'Nervous System 1 & 2');
  assert.deepEqual(nerves.items.filter(i => i.kind === 'lecture').map(i => i.title), ['Nervous System Day 1', 'Nervous System Day 2']);
  assert.ok(nerves.items.some(i => i.kind === 'guide' && /quiz study guide/.test(i.title)), "the teacher's study guide is marked");
  assert.deepEqual(muscles.items.filter(i => i.kind === 'note').map(i => i.title), ['The Muscular System']);
  assert.deepEqual(loose.map(i => i.title), ['v=6-x']);   // the math note fits no unit; hubs and packs are never material
  assert.ok(![...units.flatMap(u => u.items), ...loose].some(i => /Study pack|Anatomy$/.test(i.title)));
  assert.equal(unitKey('Unit 3: Forces'), unitKey('Unit 3'));
  assert.equal(unitKey('Chap 7 - Skeletal System'), 'chapter 7');
  assert.equal(displayName('Nervous System 1 & 2 Copy'), 'Nervous System 1 & 2');
});

test('a guide per unit: the unit with a test first, its material in the prompt, rendered with diagrams and flashcards', async () => {
  const v = vault(), calls = [];
  const written = await makeUnitGuides(v, opts(v, calls));
  assert.equal(written.length, 2);
  const [first, second] = calls;
  assert.equal(first.auth, `Bearer ${KEY}`);
  assert.equal(first.body.model, 'gpt-5.4-mini');
  assert.equal(first.body.response_format.json_schema.strict, true);
  assert.deepEqual(first.body.response_format.json_schema.schema, GUIDE_SCHEMA);
  const prompt = first.body.messages[1].content;
  assert.match(prompt, /Unit: Nervous System 1 & 2 \(Canvas module "Nervous System 1 & 2 Copy"\)/);
  assert.match(prompt, /- Test: Anatomy Nervous System Terminology Quiz, tomorrow \(2029-12-11\)/);
  assert.ok(prompt.indexOf("Teacher's study guide: Nervous System Terminology quiz study guide.docx") < prompt.indexOf("Teacher's file: Nervous System 1.pptx"));
  assert.ok(prompt.indexOf('Lecture recording: Nervous System Day 1 (38 min, 2029-12-07)') < prompt.indexOf('Lecture recording: Nervous System Day 2'));
  assert.doesNotMatch(prompt, /sarcomere|Syllabus|v=6-x|~~~/);
  assert.match(second.body.messages[1].content, /Unit: Muscular System[\s\S]*No test or quiz listed[\s\S]*the user's note: The Muscular System/);

  const path = join(v, COURSE, 'Study guides', 'Nervous System 1 & 2 - Study guide.md');
  assert.equal(written[0], path);
  const text = readFileSync(path, 'utf8');
  assert.match(text, /^---\ntitle: "Nervous System 1 & 2 study guide"\nsource: unit-guide\ntype: study-guide\ncourse: "Anatomy"\nunit: "Nervous System 1 & 2 Copy"\nupdated: 2029-12-10\n/);
  assert.match(text, /## Test prep: Terminology quiz \(tomorrow, 2029-12-11\)/);
  assert.match(text, /```mermaid\nflowchart TD\n  n1\["Stimulus threshold"\]\n  n2\["Na\+ rushes in"\]\n  n3\["K\+ leaves 'fast'"\]\n  n1 -->\|opens channels\| n2\n  n2 --> n3\n```/);
  assert.match(text, /\| Sympathetic \| Fight \/ flight \|\n\| Parasympathetic \|  \|/);
  assert.match(text, /## Flashcards\n\nAxon::Carries impulses away from the cell body\./);
  assert.match(text, /## Made from\n\n- \[\[School\/Science\/2029-30\/Anatomy\/Canvas\/Nervous System 1 & 2 Copy\/Files\/Nervous System 1\.pptx\|Nervous System 1\.pptx\]\]/);
  assert.match(text, /\[\[School\/Science\/2029-30\/Anatomy\/Nervous System Day 1\.m4a\|Nervous System Day 1\.m4a\]\]/);
  // the page can draw what the guide wrote
  const g = parseFlowchart(/```mermaid\n([\s\S]*?)```/.exec(text)[1]);
  assert.deepEqual([...g.nodes.values()], ['Stimulus threshold', 'Na+ rushes in', "K+ leaves 'fast'"]);
  assert.deepEqual(g.edges.map(e => [e.from, e.to, e.label]), [['n1', 'n2', 'opens channels'], ['n2', 'n3', '']]);
  // each box's explanation sits under the diagram as a plain list the page reads back
  assert.match(text, /```\n\n\*In order\.\*\n\n- \*\*Stimulus threshold\*\*: A push past -55 mV\.\n- \*\*Na\+ rushes in\*\*: Depolarizes the cell\.\n\n/);

  const store = JSON.parse(readFileSync(join(v, '.unit-guides.json'), 'utf8'));
  const each = costOf('gpt-5.4-mini', { prompt_tokens: 40_000, completion_tokens: 6_000, prompt_tokens_details: { cached_tokens: 2_000 } });
  assert.ok(Math.abs(store.spend['2029-12'] - 2 * each) < 2e-4, `${store.spend['2029-12']} spent`);
  assert.deepEqual(store.last, { at: NOW.toISOString(), made: 2, waiting: 0, error: '' });
});

test('a guide is remade when its material changes, at most every 12 hours, at once for a new test, never after an edit', async () => {
  const v = vault(), calls = [];
  await makeUnitGuides(v, opts(v, calls));
  assert.equal(calls.length, 2);
  await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 864e5) }));
  assert.equal(calls.length, 2, 'nothing changed');
  const lecture = join(v, COURSE, 'Nervous System Day 1.m4a.md');
  writeFileSync(lecture, `${readFileSync(lecture, 'utf8')}\n> [!recording] New Recording.m4a, 13 min recording\n\n### Transcript of New Recording.m4a\n\n${say(`action potential ${NERVES}`, 20)}\n`);
  await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 5 * 36e5) }));
  assert.equal(calls.length, 2, 'made 5 hours ago: waits');
  await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 13 * 36e5) }));
  assert.equal(calls.length, 3);
  assert.match(calls[2].body.messages[1].content, /Lecture recording: New Recording \(13 min/);
  // a new test for the muscles unit: remade at once
  const tests = { items: [...upcoming.items, { id: 'quiz2', kind: 'test', title: 'Muscular system sarcomere test', date: '2029-12-14', course: 'Anatomy', done: false }] };
  await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 14 * 36e5), upcoming: tests }));
  assert.equal(calls.length, 4);
  assert.match(calls[3].body.messages[1].content, /Unit: Muscular System[\s\S]*- Test: Muscular system sarcomere test/);
  // the user edits the muscles guide; new material later doesn't overwrite it, and no model call is spent on it
  const guide = join(v, COURSE, 'Study guides', 'Muscular System - Study guide.md');
  writeFileSync(guide, readFileSync(guide, 'utf8').replace('Neurons carry impulses.', 'My own words.'));
  writeFileSync(join(v, COURSE, 'Canvas', 'Muscular System', 'Files', 'More.pdf.md'), `---\nsource: canvas-file\nunit: "Muscular System"\nfile: "More.pdf"\n---\n${say(MUSCLES, 30)}\n`);
  await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 3 * 864e5), upcoming: tests }));
  assert.equal(calls.length, 4);
  assert.match(readFileSync(guide, 'utf8'), /My own words\./);
});

test('no key, a spent budget, or a refused key: nothing is made and the store says why', async () => {
  let v = vault(), calls = [];
  assert.deepEqual(await makeUnitGuides(v, opts(v, calls, { key: undefined, keyFn: () => '' })), []);
  assert.equal(JSON.parse(readFileSync(join(v, '.unit-guides.json'), 'utf8')).last.error, 'no OpenAI key');
  writeFileSync(join(v, '.unit-guides.json'), JSON.stringify({ guides: {}, spend: { '2029-12': 5.01 } }));
  assert.deepEqual(await makeUnitGuides(v, opts(v, calls)), []);
  assert.match(JSON.parse(readFileSync(join(v, '.unit-guides.json'), 'utf8')).last.error, /budget of \$5/);
  assert.equal(calls.length, 0);
  v = vault();
  assert.deepEqual(await makeUnitGuides(v, opts(v, calls, { fetchImpl: fakeOpenAI(calls, { status: 401 }) })), []);
  assert.equal(calls.length, 1, 'a refused key stops the run');
  assert.match(JSON.parse(readFileSync(join(v, '.unit-guides.json'), 'utf8')).last.error, /OpenAI refused the key: Incorrect API key/);
  assert.ok(!existsSync(join(v, COURSE, 'Study guides')));
  // an answer cut off is paid for and waits three hours before another try
  v = vault(); calls = [];
  assert.deepEqual(await makeUnitGuides(v, opts(v, calls, { fetchImpl: fakeOpenAI(calls, { finish: 'length' }) })), []);
  assert.equal(calls.length, 2);
  const store = JSON.parse(readFileSync(join(v, '.unit-guides.json'), 'utf8'));
  assert.ok(store.spend['2029-12'] > 0.05);
  assert.match(store.last.error, /cut off/);
  await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 2 * 36e5) }));
  assert.equal(calls.length, 2);
  assert.equal((await makeUnitGuides(v, opts(v, calls, { now: new Date(+NOW + 4 * 36e5) }))).length, 2);
});

test('the 15-minute run makes guides even in game mode, and only when the command line asks', async () => {
  const v = vault(), calls = [], store = join(v, '.pipeline', 'upcoming.json'), flag = join(v, '.pipeline', 'gaming.flag');
  mkdirSync(dirname(store), { recursive: true }); writeFileSync(store, JSON.stringify(upcoming)); writeFileSync(flag, '1');
  const o = { vault: v, store, pauseFlag: flag, note: 'Upcoming.md', sinceDays: 7, maxNotes: 30 };
  let r = await run(o, { now: NOW, log: () => {}, guides: { key: KEY, route: null, fetchImpl: fakeOpenAI(calls) } });
  assert.equal(calls.length, 0);
  assert.deepEqual(r.guides, []);
  r = await run({ ...o, guides: true, maxGuides: 1 }, { now: NOW, log: () => {}, guides: { key: KEY, route: null, fetchImpl: fakeOpenAI(calls) } });
  assert.equal(calls.length, 1);
  assert.equal(r.guides.length, 1);
  assert.ok(existsSync(join(v, '.pipeline', 'unit-guides.json')));
  // the guide's own "Test prep (tomorrow)" isn't read back as a new test
  const guide = readFileSync(r.guides[0], 'utf8');
  assert.deepEqual(await readNote({ ollama: 'http://x', model: 'm', rel: 'g.md', text: guide, now: NOW, fetchImpl: () => { throw new Error('not read'); } }), { items: [], verdict: null });
});

test('toMermaid keeps diagrams valid: safe labels, real edges, nothing for a lone box', () => {
  assert.equal(toMermaid({ nodes: [{ id: 'a', label: 'Only' }], edges: [] }), null);
  assert.equal(toMermaid({ direction: 'LR', nodes: [{ id: '1', label: 'A <b> (voluntary)' }, { id: '2', label: 'B#2' }], edges: [{ from: '1', to: '2', label: '(x)' }, { from: '1', to: '1', label: '' }] }),
    'flowchart LR\n  n1["A b (voluntary)"]\n  n2["B 2"]\n  n1 -->|x| n2');
});

test('the OpenAI key: from the environment, else from Credential Manager on Windows, in either encoding', () => {
  assert.equal(openaiKey({ env: { OPENAI_API_KEY: ` ${KEY} ` }, platform: 'win32', run: () => { throw new Error('not called'); } }), KEY);
  assert.equal(openaiKey({ env: {}, platform: 'linux' }), '');
  const utf16 = Buffer.from(KEY, 'utf16le').toString('base64'), utf8 = Buffer.from(KEY).toString('base64');
  assert.equal(keyFromCredentialOutput(`PlotlineHotline/OPENAI_API_KEY\t${utf16}\r\n`), KEY);
  assert.equal(keyFromCredentialOutput(`PlotlineHotline\t${Buffer.from('not a key', 'utf16le').toString('base64')}\nOPENAI_API_KEY\t${utf8}\n`), KEY);
  let seen;
  const key = openaiKey({ env: { PSModulePath: 'C:\\pwsh7', PATH: 'x' }, platform: 'win32', run: (cmd, args, o) => { seen = { cmd, args, o }; return `PlotlineHotline/OPENAI_API_KEY\t${utf8}\n`; } });
  assert.equal(key, KEY);
  assert.equal(seen.cmd, 'powershell.exe');
  assert.ok(!('PSModulePath' in seen.o.env) && seen.o.env.PATH === 'x');
  assert.match(seen.args.at(-1), /'PlotlineHotline\/OPENAI_API_KEY'/);
  assert.equal(openaiKey({ env: {}, platform: 'win32', run: () => { throw new Error('no powershell'); } }), '');
  assert.equal(costOf('gpt-5.4-mini', { prompt_tokens: 1e6, completion_tokens: 1e6, prompt_tokens_details: { cached_tokens: 0 } }), 5.25);
});

test('guides are written by ChatGPT through the plan router, Claude as backup, and JSON is read from the answer', async () => {
  const { viaPlans } = await import('../scripts/unit-guides.mjs');
  const asked = [];
  const ask = viaPlans({ routers: [
    ['chatgpt', async t => { asked.push('chatgpt'); assert.match(t, /JSON Schema/); throw new Error('ChatGPT is busy'); }],
    ['claude', async (t, o) => { asked.push(o.kind); return { answer: 'Here:\n```json\n{"topic":"x"}\n```' }; }] ] });
  assert.deepEqual(await ask('sys', 'user', { type: 'object' }), { data: { topic: 'x' }, cost: 0, by: 'Claude' });
  assert.deepEqual(asked, ['chatgpt', 'unit-guide']);
  await assert.rejects(viaPlans({ routers: [['chatgpt', async () => { throw new Error('down'); }]] })('s', 'u', {}), /no assistant could write the guide: down/);
});
