import { deflateRawSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importExport, renderChat, linearize, headingFor, flattenHeadings, liftHeadings, closeFences, safeName } from '../scripts/import-chatgpt.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const graphOf = html => JSON.parse(html.match(/<script type="application\/json" id="graph">([\s\S]*?)<\/script>/)[1]);

// A synthetic export in the shape ChatGPT produces: a tree of message nodes per chat, with
// current_node pointing at the end of the thread that was on screen.
let clock = 1_750_000_000;
const msg = (role, content, extra = {}) => ({ author: { role }, create_time: clock++, content, metadata: {}, recipient: 'all', weight: 1, ...extra });
const text = (...parts) => ({ content_type: 'text', parts });
function chat(id, title, chain, { current, extraNodes = [], ...rest } = {}) {
  const mapping = { root: { id: 'root', message: null, parent: null, children: [] } };
  let parent = 'root';
  chain.forEach((m, k) => {
    const nid = `${id}-${k}`;
    mapping[nid] = { id: nid, message: m, parent, children: [] };
    mapping[parent].children.push(nid);
    parent = nid;
  });
  for (const [nid, par, m] of extraNodes) { mapping[nid] = { id: nid, message: m, parent: par, children: [] }; mapping[par].children.push(nid); }
  return { id, conversation_id: id, title, create_time: chain[0]?.create_time ?? clock, update_time: clock, mapping, current_node: current ?? parent, ...rest };
}

function sampleExport() {
  const branchy = chat('c-branch', 'Glovebox / purge: "argon" plan', [
    msg('system', text(''), { metadata: { is_visually_hidden_from_conversation: true } }),
    msg('user', { content_type: 'user_editable_context', user_profile: 'secret profile', user_instructions: 'secret instructions' }),
    msg('user', text('How many purge cycles?')),
    msg('assistant', text('Old answer that was regenerated.')),
  ], { current: 'c-branch-edit-a' , extraNodes: [
    ['c-branch-edit-u', 'c-branch-1', msg('user', text('How many purge cycles before I open the gloves?'))],
    ['c-branch-edit-a', 'c-branch-edit-u', msg('assistant', text('## Short answer\nThree cycles \ue200cite\ue202turn0search1\ue201 is the usual rule【4†source】.\nDetails\n---\nPump down, refill, repeat.'), { metadata: { model_slug: 'gpt-5' } })],
  ] });
  const tools = chat('c-tools', 'Plot the sensor log', [
    msg('user', { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://x' }, 'Plot this log for me'] }),
    msg('assistant', { content_type: 'code', language: 'unknown', text: 'import pandas as pd\nprint(1)' }, { recipient: 'python' }),
    msg('tool', { content_type: 'execution_output', text: '1' }),
    msg('assistant', text('search query'), { recipient: 'web.run' }),
    msg('assistant', { content_type: 'thoughts', thoughts: [{ summary: 'private reasoning' }] }),
    msg('assistant', text('Here is the plot.')),
    msg('user', { content_type: 'multimodal_text', parts: [{ content_type: 'audio_transcription', text: 'can you draw it as a poster' }] }),
    msg('assistant', { content_type: 'text', parts: [JSON.stringify({ name: 'Poster', type: 'document', content: '# Sensor log\nAll readings below 1 ppm.' })] }, { recipient: 'canmore.create_textdoc' }),
    msg('tool', { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'sediment://y' }] }),
  ]);
  const empty = chat('c-empty', 'Nothing typed', [msg('assistant', text('Hi! How can I help?'))]);
  const reply = text('Here is a full answer, long enough to count as a real exchange.');
  const same1 = chat('c-same-1', 'Untitled', [msg('user', text('first')), msg('assistant', reply)], { create_time: 1_750_100_000 });
  const same2 = chat('c-same-2', 'Untitled', [msg('user', text('second')), msg('assistant', reply)], { create_time: 1_750_100_100 });
  return { branchy, tools, empty, same1, same2 };
}

const tempDir = () => mkdtempSync(join(tmpdir(), 'sb-import-'));
const writeExport = (dir, convs, file = 'conversations.json') => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), JSON.stringify(convs)); };
const notesIn = dir => readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.md')).map(f => f.split('\\').join('/')).sort();

test('only the thread you saw: edits and regenerations on other branches are left out', () => {
  const { branchy } = sampleExport();
  const ids = linearize(branchy).map(m => m.content?.parts?.[0]).filter(Boolean);
  assert.ok(ids.includes('How many purge cycles before I open the gloves?'));
  assert.ok(!ids.includes('Old answer that was regenerated.'));
  const note = renderChat(branchy, { owner: 'the user' }).markdown;
  assert.match(note, /^## How many purge cycles before I open the gloves\?$/m);
  assert.doesNotMatch(note, /Old answer|secret profile|secret instructions/);
  // citation markers gone, the reply's own heading flattened, and "---" under text kept from becoming a heading
  assert.match(note, /\*\*Short answer\*\*/);
  assert.match(note, /Three cycles {1,2}is the usual rule\./);
  assert.doesNotMatch(note, /[\ue200-\ue2ff]|【/);
  assert.match(note, /Details\n\n---/);
  assert.match(note, /^author: "the user and ChatGPT"$/m);
  assert.match(note, /^model: gpt-5$/m);
});

test('tools: code it ran and Canvas documents are kept; searches, outputs and reasoning are not', () => {
  const note = renderChat(sampleExport().tools).markdown;
  assert.match(note, /^## Plot this log for me$/m);
  assert.match(note, /> \[image\]/);
  assert.match(note, /```python\nimport pandas as pd/);
  assert.doesNotMatch(note, /search query|private reasoning|^1$/m);
  assert.match(note, /^## can you draw it as a poster$/m);   // a voice-mode prompt
  assert.match(note, /\*\*Canvas: Poster\*\*\n\n\*\*Sensor log\*\*/);
  assert.match(note, /\[generated image\]/);
  assert.equal(note.match(/^## /gm).length, 2);
});

test('headings are short, escaped and never empty; flattening leaves code alone', () => {
  assert.equal(headingFor('# Big *idea* [x]\nmore', 1), 'Big \\*idea\\* \\[x\\]');
  assert.equal(headingFor('   \n[image]', 3), 'Image');
  assert.equal(headingFor('', 4), 'Prompt 4');
  assert.ok(headingFor('word '.repeat(40), 1).length <= 74);
  assert.equal(flattenHeadings('```\n# comment\n```\n# Title'), '```\n# comment\n```\n**Title**');
  assert.equal(safeName('a/b:c*d?"e"<f>|g#h^[i]'), 'a b c d e f g h i');
});

test('a full import builds into a galaxy with one section per prompt and real dates', () => {
  const dir = tempDir();
  const exp = join(dir, 'export'), out = join(dir, 'notes');
  const { branchy, tools, empty, same1, same2 } = sampleExport();
  // the newer export layout: numbered files
  writeExport(exp, [branchy, tools], 'conversations-000.json');
  writeExport(exp, [empty, same1, same2], 'conversations-001.json');
  const stats = importExport({ input: exp, out, owner: 'the user' });
  assert.equal(stats.conversations, 5);
  assert.equal(stats.empty, 1);
  assert.equal(stats.created, 4);
  const files = notesIn(out);
  assert.equal(files.length, 4);
  assert.ok(files.every(f => f.startsWith('Chats/')));
  // same title on the same day gets the chat ID, and unsafe characters never reach the file name
  assert.equal(files.filter(f => /Untitled/.test(f)).length, 2);
  assert.ok(files.some(f => /Untitled \(c-same-2\)\.md$/.test(f)));
  assert.ok(files.every(f => !/[<>:"\\|?*]/.test(f.slice(6))));

  const html = join(dir, 'chats.html');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), out, '--out', html, '--owner', 'Test'], { encoding: 'utf8' });
  const graph = graphOf(readFileSync(html, 'utf8'));
  const purge = graph.nodes.find(n => n.title === 'Glovebox / purge: "argon" plan');
  assert.ok(purge, graph.nodes.map(n => n.title).join(' | '));
  assert.deepEqual(purge.sections, ['How many purge cycles before I open the gloves?']);
  assert.equal(purge.meta.source, 'chatgpt');
  assert.equal(new Date(purge.created).toISOString().slice(0, 4), '2025');
  const plot = graph.nodes.find(n => n.title === 'Plot the sensor log');
  assert.deepEqual(plot.sections, ['Plot this log for me', 'can you draw it as a poster']);
  assert.equal((plot.html.match(/<h2[ >]/g) || []).length, 2);
  assert.doesNotMatch(plot.html, /<h1[ >]/);
});

test('rerunning updates notes in place, keeps your edits and never deletes', () => {
  const dir = tempDir();
  const exp = join(dir, 'export'), out = join(dir, 'notes');
  const s = sampleExport();
  writeExport(exp, [s.branchy, s.tools, s.same1]);
  importExport({ input: exp, out });
  // the same export again: nothing to do
  const again = importExport({ input: exp, out });
  assert.deepEqual([again.created, again.updated, again.unchanged], [0, 0, 3]);
  // you move one note into its own folder and edit another
  const files = notesIn(out);
  const plot = files.find(f => /Plot the sensor log/.test(f)), purge = files.find(f => /purge/.test(f));
  mkdirSync(join(out, 'Lab'));
  renameSync(join(out, plot), join(out, 'Lab', plot.split('/').pop()));
  appendFileSync(join(out, purge), '\nMy own note: use the blue gloves.\n');
  // a newer export: the plot chat continued, the purge chat changed too, one chat was deleted
  const tools2 = structuredClone(s.tools);
  const last = tools2.current_node;
  tools2.mapping.more = { id: 'more', message: msg('user', text('Thanks, one more question')), parent: last, children: [] };
  tools2.mapping[last].children.push('more');
  tools2.current_node = 'more';
  tools2.update_time += 1000;
  const branchy2 = structuredClone(s.branchy);
  branchy2.title = 'Renamed purge chat';
  writeExport(exp, [branchy2, tools2]);
  const third = importExport({ input: exp, out });
  assert.deepEqual([third.created, third.updated, third.keptEdits], [0, 1, 1]);
  const after = notesIn(out);
  assert.equal(after.length, 3, 'deleted chats keep their notes');
  assert.ok(after.includes(`Lab/${plot.split('/').pop()}`), 'updated where you moved it');
  assert.match(readFileSync(join(out, 'Lab', plot.split('/').pop()), 'utf8'), /^## Thanks, one more question$/m);
  assert.match(readFileSync(join(out, purge), 'utf8'), /use the blue gloves/);
});

test('topic folders, dry runs and refusing to write inside the export', () => {
  const dir = tempDir();
  const exp = join(dir, 'export'), out = join(dir, 'notes');
  const s = sampleExport();
  writeExport(exp, [s.branchy, s.tools]);
  const dry = importExport({ input: exp, out, dryRun: true, topics: { 'c-branch': 'Lab' } });
  assert.equal(dry.created, 2);
  assert.throws(() => notesIn(out));   // nothing written
  importExport({ input: exp, out, topics: { 'c-branch': 'Lab: glovebox' } });
  assert.ok(notesIn(out).some(f => f.startsWith('Lab glovebox/')));
  assert.throws(() => importExport({ input: exp, out: join(exp, 'notes') }), /must not be inside/);
  assert.throws(() => importExport({ input: join(dir, 'nope'), out }), /doesn't exist/);
  writeFileSync(join(dir, 'bad.json'), '{"not": "a list"}');
  assert.throws(() => importExport({ input: join(dir, 'bad.json'), out }), /list of conversations/);
});

test('attachment-only messages become prompts, recordings become notes, projects are read', () => {
  const homework = chat('c-att', 'Worksheet help', [
    msg('user', text('Check my answers')),
    msg('assistant', text('Looks right.')),
    msg('user', { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://w' }, ''] },
      { metadata: { attachments: [{ id: 'file-1', name: 'worksheet  page 2.jpg', mime_type: 'image/jpeg' }] } }),
    msg('assistant', text('Question 4 is off by a sign.')),
    msg('user', text(''), { metadata: { attachments: [{ id: 'file-2', name: 'lab report.pdf' }] } }),
    msg('assistant', text('The report reads well.')),
    msg('user', { content_type: 'multimodal_text', parts: ['', { content_type: 'audio_asset_pointer', asset_pointer: 'sediment://a' }] }),
    msg('assistant', text('I can hear two voices.')),
  ], { conversation_template_id: 'g-p-abc123', is_archived: true });
  const r = renderChat(homework, { owner: 'Me' });
  assert.equal(r.turns, 4);
  const at = s => r.markdown.indexOf(s);
  assert.ok(at('## Attached: worksheet page 2.jpg') > at('Looks right.'));
  assert.ok(at('Question 4 is off by a sign.') > at('## Attached: worksheet page 2.jpg'));
  assert.ok(at('## Attached: lab report.pdf') > at('Question 4 is off by a sign.'));
  assert.ok(at('## Audio') > at('The report reads well.') && at('I can hear two voices.') > at('## Audio'));
  assert.doesNotMatch(r.markdown, /\[image\]/);

  // a file and then the question, with no answer between: one prompt named by the question
  const pair = renderChat(chat('c-pair', 'Pair', [
    msg('user', text(''), { metadata: { attachments: [{ name: 'notes.txt' }] } }),
    msg('user', text('What do you think of this plan?')),
    msg('assistant', text('The plan works if the pump holds vacuum overnight.')),
  ]), { owner: 'Me' });
  assert.equal(pair.turns, 1);
  assert.match(pair.markdown, /^## What do you think of this plan\?$/m);
  assert.match(pair.markdown, /^\*Attached: notes\.txt\*$/m);
  assert.doesNotMatch(pair.markdown, /^> /m);
  assert.match(r.markdown, /^project: g-p-abc123$/m);
  assert.match(r.markdown, /^tags: \[chatgpt, archived\]$/m);

  const lecture = chat('c-lecture', 'Lecture on redox', [
    msg('assistant', text('# Redox\nOxidation is loss of electrons.\n## Key ideas\n' + 'Electrons move from the reducing agent to the oxidising agent. '.repeat(5) + '\n## Example\nZinc in copper sulfate.\n```bash\n# not a heading\n```')),
  ], { conversation_template_id: 'g-kZ0eTutor' });
  const l = renderChat(lecture, { owner: 'Me' });
  assert.equal(l.turns, 0);
  assert.match(l.markdown, /^## Redox$/m);
  assert.match(l.markdown, /^## Key ideas$/m);
  assert.match(l.markdown, /^# not a heading$/m);
  assert.match(l.markdown, /^gpt: g-kZ0eTutor$/m);
  assert.doesNotMatch(l.markdown, /^project:/m);
  assert.equal(liftHeadings('# A\n~~~\n# b\n~~~\n### C'), '## A\n~~~\n# b\n~~~\n### C');
  assert.equal(renderChat(chat('c-hi', 'Hi', [msg('assistant', text('Hi! How can I help?'))])), null);
  assert.equal(renderChat(chat('c-hello', 'Hello', [msg('user', text('hello')), msg('assistant', text('Hi! How can I help?'))])), null);
  assert.ok(renderChat(chat('c-long', 'Long', [msg('user', text('A long question. '.repeat(5))), msg('assistant', text('Yes.'))])));

  // the recording builds into a note whose headings are its planets
  const dir = tempDir(), notes = join(dir, 'notes');
  writeExport(join(dir, 'export'), [lecture]);
  importExport({ input: join(dir, 'export'), out: notes });
  const page = join(dir, 'page.html');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', page], { stdio: 'pipe' });
  const node = graphOf(readFileSync(page, 'utf8')).nodes.find(n => n.title === 'Lecture on redox');
  assert.deepEqual(node.sections, ['Redox', 'Key ideas', 'Example']);
});

test('a branch keeps only what is new and links to the chat it branched from', () => {
  const m = (id, role, body) => msg(role, text(body), { id });
  const start = [m('s0', 'system', ''), m('p1', 'user', 'Plan the purge schedule'),
    m('p2', 'assistant', 'Purge three times, then check the oxygen sensor before opening anything.'),
    m('p3', 'user', 'And the regeneration?'), m('p4', 'assistant', 'Regenerate the catalyst monthly with forming gas, then log the dew point.')];
  const t0 = 1_760_000_000;
  const parent = chat('c-parent', 'Purge plan', start, { create_time: t0 });
  const branch = chat('c-branch', 'Branch · Purge plan', [...start.slice(0, 3), m('b3', 'user', 'What if the sensor reads high?'),
    m('b4', 'assistant', 'Stop, purge twice more and recheck; a high reading after that means a leak.')], { create_time: t0 + 50 });
  const regen = chat('c-regen', 'Branch · Branch · Purge plan', [...start.slice(0, 3), m('b3', 'user', 'What if the sensor reads high?'),
    m('r4', 'assistant', 'Recheck the sensor against a known gas first; sensors drift more often than gloves leak.')], { create_time: t0 + 60 });
  const same = chat('c-same', 'Branch · Purge plan again', start.slice(0, 3), { create_time: t0 + 70 });
  const child = chat('c-child', 'Branch of the copy', [...start.slice(0, 3), m('c3', 'user', 'Write it up as a checklist'),
    m('c4', 'assistant', 'Checklist: purge, purge, purge; read the oxygen sensor; open only below 1 ppm.')], { create_time: t0 + 80 });

  const dir = tempDir(), notes = join(dir, 'notes');
  writeExport(join(dir, 'export'), [parent, branch, regen, same, child]);
  const stats = importExport({ input: join(dir, 'export'), out: notes, related: false });   // branch links only
  assert.equal(stats.created, 4);
  assert.equal(stats.branchOnly, 1);
  // notes are named "YYYY-MM-DD Title.md"
  const read = title => readFileSync(join(notes, 'Chats', notesIn(join(notes, 'Chats')).find(f => f.slice(11) === `${title}.md`)), 'utf8');
  const b = read('Branch · Purge plan');
  assert.match(b, /^\*Branched from \[\[\d{4}-\d\d-\d\d Purge plan\]\], which holds the start of this conversation\.\*$/m);
  assert.match(b, /^## What if the sensor reads high\?$/m);
  assert.doesNotMatch(b, /Purge three times|## Plan the purge schedule/);
  const r = read('Branch · Branch · Purge plan');
  assert.match(r, /\[\[\d{4}-\d\d-\d\d Branch · Purge plan\]\]/);
  assert.match(r, /^## What if the sensor reads high\?$/m);           // the prompt the new answer replies to
  assert.match(r, /sensors drift more often/);
  assert.doesNotMatch(r, /a high reading after that means a leak/);
  assert.ok(!notesIn(notes).some(f => f.includes('again')));        // nothing new: no note
  const c = read('Branch of the copy');
  assert.match(c, /\[\[\d{4}-\d\d-\d\d (Purge plan|Branch · Purge plan)\]\]/);   // the copy had no note, so its own parent

  // every branch link resolves to a note, so the galaxy draws them as links
  const page = join(dir, 'page.html');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', page], { stdio: 'pipe' });
  const graph = graphOf(readFileSync(page, 'utf8'));
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.edges.length, 3);
});

test('a long chat over 1 MB still builds; a note over 4 MB is named and left out', () => {
  const dir = tempDir(), notes = join(dir, 'notes');
  mkdirSync(notes);
  writeFileSync(join(notes, 'Long chat.md'), '## Start\n\n' + 'A long answer line.\n'.repeat(80_000));
  writeFileSync(join(notes, 'Huge log.md'), 'x'.repeat(4_200_000));
  const out = execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', join(dir, 'page.html')], { encoding: 'utf8' });
  assert.match(out, /Left out 1 note\(s\) over 4 MB: Huge log\.md/);
  assert.deepEqual(graphOf(readFileSync(join(dir, 'page.html'), 'utf8')).nodes.map(n => n.title), ['Long chat']);
});

test('a code block an answer leaves open is closed before the next prompt', () => {
  assert.equal(closeFences('a\n```text\n## Summary'), 'a\n```text\n## Summary\n```');
  assert.equal(closeFences('````md\n```python\n````'), '````md\n```python\n````');      // already closed
  assert.equal(closeFences('```\n```python\nx'), '```\n```python\nx\n```');             // a fence with an info string never closes one
  const cut = chat('c-cut', 'Cut off', [
    msg('user', text('Write the bug report template')),
    msg('assistant', text('Here it is:\n```text\nReport format:\n# Bug report\n## Summary\n## Severity')),
    msg('user', text('Now the sanitizer rules')),
    msg('assistant', text('Redact keys, tokens and email addresses before anything leaves the machine.')),
  ]);
  const dir = tempDir(), notes = join(dir, 'notes');
  writeExport(join(dir, 'export'), [cut]);
  importExport({ input: join(dir, 'export'), out: notes });
  const page = join(dir, 'page.html');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', page], { stdio: 'pipe' });
  assert.deepEqual(graphOf(readFileSync(page, 'utf8')).nodes[0].sections, ['Write the bug report template', 'Now the sanitizer rules']);
});

// A minimal zip writer, enough to make a .docx for the reader to open.
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const n = Buffer.from(name), body = deflate ? deflateRawSync(data) : data, method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, body); centrals.push(central, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('the text of pasted text, code files and Word documents goes into the prompt', () => {
  const att = (id, name, extra = {}) => ({ metadata: { attachments: [{ id, name, ...extra }] } });
  const essay = 'My essay starts with the summer I rebuilt a glovebox.\n## A heading inside the paste\nIt ends with what I learned.';
  const docXml = '<w:document><w:body><w:p><w:r><w:t>Hello from Word &amp; friends</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r><w:r><w:tab/><w:t>paragraph</w:t></w:r></w:p></w:body></w:document>';
  const conv = chat('c-files', 'Files', [
    msg('user', text(''), att('file_paste1', 'Pasted text.txt', { is_big_paste: true })),
    msg('user', text('Review this essay')),
    msg('assistant', text('The opening works; the ending needs a concrete example.')),
    msg('user', text('And this script?'), att('file_code1', 'pump.py')),
    msg('assistant', text('The loop never checks the gauge before venting.')),
    msg('user', text('My application draft'), att('file_doc1', 'Draft.docx')),
    msg('assistant', text('Lead with the glovebox; cut the first paragraph.')),
    msg('user', text('Here is the long log'), att('file_long1', 'run.log')),
    msg('assistant', text('The pump trips at minute four, every run.')),
    msg('user', text('Same essay again'), att('file_paste1', 'Pasted text.txt', { is_big_paste: true })),
    msg('assistant', text('Already reviewed above; the advice stands.')),
    msg('user', text('A file that did not come with the export'), att('file_gone1', 'missing.txt')),
    msg('assistant', text('I only see the name of that one, so I cannot read it.')),
    msg('user', text('Sneaky'), att('file_../../escape', 'escape.txt')),
    msg('assistant', text('That one is ignored by the reader, as it should be.')),
  ]);
  const dir = tempDir(), exp = join(dir, 'export'), notes = join(dir, 'notes');
  writeExport(exp, [conv]);
  writeFileSync(join(exp, 'file_paste1.dat'), essay);
  writeFileSync(join(exp, 'file_code1.dat'), 'def vent():\n    open_valve()\n    ```\n    return True\n');
  writeFileSync(join(exp, 'file_doc1.dat'), makeZip([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'word/document.xml', data: Buffer.from(docXml), deflate: true }]));
  writeFileSync(join(exp, 'file_long1.dat'), 'line of the log\n'.repeat(3000));
  writeFileSync(join(dir, 'escape.dat'), 'secret');
  importExport({ input: exp, out: notes });
  const md = readFileSync(join(notes, 'Chats', notesIn(join(notes, 'Chats'))[0]), 'utf8');
  assert.match(md, /^## Review this essay$/m);
  assert.match(md, /^\*Attached: Pasted text\.txt\*$/m);
  assert.match(md, /^\*\*Pasted text\.txt\*\*$/m);
  assert.match(md, /^> My essay starts with the summer I rebuilt a glovebox\.$/m);
  assert.match(md, /^> \*\*A heading inside the paste\*\*$/m);          // flattened, so not a planet
  assert.equal(md.match(/My essay starts/g).length, 1);                  // the second attachment is just named
  assert.match(md, /^````python\ndef vent\(\):\n/m);                     // fence longer than the one inside
  assert.match(md, /^> Hello from Word & friends$/m);
  assert.match(md, /^> Second\tparagraph$/m);
  assert.match(md, /more characters not included\*$/m);
  assert.ok(md.length < 40_000);
  assert.match(md, /^## A file that did not come with the export$/m);
  assert.doesNotMatch(md, /secret/);
  const page = join(dir, 'page.html');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', page], { stdio: 'pipe' });
  assert.deepEqual(graphOf(readFileSync(page, 'utf8')).nodes[0].sections.slice(0, 2), ['Review this essay', 'And this script?']);
  assert.equal(graphOf(readFileSync(page, 'utf8')).nodes[0].sections.length, 7);
});

test('a chat ChatGPT never named is named after its first prompt', () => {
  const r = renderChat(chat('c-new', 'New chat', [
    msg('user', text('how do I calibrate the oxygen sensor on the glovebox before a regeneration cycle?')),
    msg('assistant', text('Zero it in pure argon, then span it against room air before the cycle starts.')),
  ]), { owner: 'Me' });
  assert.equal(r.title, 'How do I calibrate the oxygen sensor on the glovebox before…');
  assert.match(r.markdown, /^title: "How do I calibrate the oxygen sensor on the glovebox before…"$/m);
  const named = renderChat(chat('c-named', 'Sensor calibration', [msg('user', text('hi there')), msg('assistant', text('A long enough answer about sensors and their calibration.'))]));
  assert.equal(named.title, 'Sensor calibration');
});

test('chats about the same thing link to each other; unrelated ones do not', () => {
  const ask = (id, title, q, a, t) => chat(id, title, [msg('user', text(q)), msg('assistant', text(a))], { create_time: t });
  const convs = [
    ask('c-g1', 'Glovebox purge', 'How many argon purge cycles does the glovebox antechamber need?', 'Three argon purge cycles on the antechamber, then check oxygen and moisture readings on the glovebox sensor.', 1_700_000_000),
    ask('c-g2', 'Glovebox regeneration', 'When should I regenerate the glovebox catalyst?', 'Regenerate the glovebox catalyst when oxygen and moisture readings climb; purge with argon afterwards.', 1_700_000_100),
    ask('c-g3', 'Antechamber leak', 'The antechamber loses vacuum between argon purge cycles', 'A leaking antechamber door seal lets air in; check the seal, then rerun the argon purge and watch the oxygen sensor.', 1_700_000_200),
    ask('c-c1', 'Derivative rules', 'What is the derivative of x squared times sine x?', 'Use the product rule: the derivative is two x sine x plus x squared cosine x.', 1_700_000_300),
    ask('c-c2', 'Bench press plateau', 'My bench press has been stuck for weeks', 'Add a heavy triple day, eat a little more, and sleep eight hours to break the bench plateau.', 1_700_000_400),
  ];
  const dir = tempDir(), notes = join(dir, 'notes');
  writeExport(join(dir, 'export'), convs);
  importExport({ input: join(dir, 'export'), out: notes });
  const read = title => readFileSync(join(notes, 'Chats', notesIn(join(notes, 'Chats')).find(f => f.slice(11) === `${title}.md`)), 'utf8');
  assert.match(read('Glovebox purge'), /^\*Related: \[\[\d{4}-\d\d-\d\d (Antechamber leak|Glovebox regeneration)\|(Antechamber leak|Glovebox regeneration)\]\]/m);
  assert.doesNotMatch(read('Derivative rules'), /Related:/);
  assert.doesNotMatch(read('Glovebox purge'), /Derivative|Bench/);
  const page = join(dir, 'page.html');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', page], { stdio: 'pipe' });
  const g = graphOf(readFileSync(page, 'utf8'));
  const titleOf = i => g.nodes[i].title;
  const pairs = g.edges.map(([a, b]) => [titleOf(a), titleOf(b)].sort().join(' ~ '));
  assert.ok(pairs.length >= 2 && pairs.every(p => !/Derivative|Bench/.test(p)), pairs.join(', '));
  // and --no-related leaves them out
  const plain = join(dir, 'plain');
  importExport({ input: join(dir, 'export'), out: plain, related: false });
  assert.ok(notesIn(join(plain, 'Chats')).every(f => !readFileSync(join(plain, 'Chats', f), 'utf8').includes('Related:')));
});

// The same zip in ZIP64 form, as exports over 4 GB are written: every size and offset in the central
// directory is 0xFFFFFFFF with the real value in extra field 1, and the end record points to a ZIP64 one.
function makeZip64(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const n = Buffer.from(name), body = deflate ? deflateRawSync(data) : data, method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(45, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const extra = Buffer.alloc(28);
    extra.writeUInt16LE(1, 0); extra.writeUInt16LE(24, 2);
    extra.writeBigUInt64LE(BigInt(data.length), 4); extra.writeBigUInt64LE(BigInt(body.length), 12); extra.writeBigUInt64LE(BigInt(offset), 20);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(45, 4); central.writeUInt16LE(45, 6); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0xffffffff, 20); central.writeUInt32LE(0xffffffff, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt16LE(extra.length, 30); central.writeUInt32LE(0xffffffff, 42);
    locals.push(local, n, body); centrals.push(central, n, extra);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const rec = Buffer.alloc(56);
  rec.writeUInt32LE(0x06064b50, 0); rec.writeBigUInt64LE(44n, 4); rec.writeUInt16LE(45, 12); rec.writeUInt16LE(45, 14);
  rec.writeBigUInt64LE(BigInt(entries.length), 24); rec.writeBigUInt64LE(BigInt(entries.length), 32);
  rec.writeBigUInt64LE(BigInt(cd.length), 40); rec.writeBigUInt64LE(BigInt(offset), 48);
  const loc = Buffer.alloc(20);
  loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(offset + cd.length), 8); loc.writeUInt32LE(1, 16);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([...locals, cd, rec, loc, end]);
}

test('the export zip is read as it is, one folder down or not, ZIP64 included', () => {
  const conv = chat('c-zip', 'Zipped chat', [
    msg('user', text('Read my notes'), { metadata: { attachments: [{ id: 'file_zipnote', name: 'notes.txt' }] } }),
    msg('assistant', text('Your notes say the pump needs new oil.')),
  ]);
  const entries = [
    { name: 'Export/conversations.json', data: Buffer.from(JSON.stringify([conv])), deflate: true },
    { name: 'Export/file_zipnote.dat', data: Buffer.from('Change the pump oil every 300 hours.') },
    { name: 'Export/photo.png', data: Buffer.alloc(64, 7) },
  ];
  const dir = tempDir();
  writeFileSync(join(dir, 'export.zip'), makeZip(entries));
  writeFileSync(join(dir, 'export64.zip'), makeZip64(entries));
  const s = importExport({ input: join(dir, 'export.zip'), out: join(dir, 'a') });
  assert.equal(s.created, 1);
  importExport({ input: join(dir, 'export64.zip'), out: join(dir, 'b') });
  const [note] = notesIn(join(dir, 'a'));
  const md = readFileSync(join(dir, 'a', note), 'utf8');
  assert.match(md, /^> Change the pump oil every 300 hours\.$/m);
  assert.equal(readFileSync(join(dir, 'b', note), 'utf8'), md);
  // a download that stopped early, and a zip that isn't an export, say so
  const whole = readFileSync(join(dir, 'export.zip'));
  writeFileSync(join(dir, 'cut.zip'), whole.subarray(0, whole.length - 30));
  assert.throws(() => importExport({ input: join(dir, 'cut.zip'), out: join(dir, 'c') }), /isn't a zip file|cut short/);
  writeFileSync(join(dir, 'other.zip'), makeZip([{ name: 'readme.txt', data: Buffer.from('hi') }]));
  assert.throws(() => importExport({ input: join(dir, 'other.zip'), out: join(dir, 'd') }), /ChatGPT data export/);
});

test('each note counts the prompts sent each day, by the day in your time zone', () => {
  const at = iso => Date.parse(iso) / 1000;
  const conv = chat('c-days', 'Late night', [
    msg('user', text('Still up working on the glovebox'), { create_time: at('2026-05-04T03:30:00Z') }),
    msg('assistant', text('Then keep it short.'), { create_time: at('2026-05-04T03:31:00Z') }),
    msg('user', text('Morning: which valve first?'), { create_time: at('2026-05-04T15:00:00Z') }),
    msg('user', text('(the one by the pump)'), { create_time: at('2026-05-04T15:01:00Z') }),
    msg('assistant', text('The one by the pump.'), { create_time: at('2026-05-04T15:02:00Z') }),
  ]);
  assert.match(renderChat(conv, { tz: 'America/New_York' }).markdown, /^activity: 2026-05-03:1 2026-05-04:1$/m);
  assert.match(renderChat(conv, { tz: 'UTC' }).markdown, /^activity: 2026-05-04:2$/m);
  const dir = tempDir(), exp = join(dir, 'export'), notes = join(dir, 'notes'), page = join(dir, 'page.html');
  writeExport(exp, [conv]);
  importExport({ input: exp, out: notes, tz: 'America/New_York' });
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', page], { stdio: 'pipe' });
  const day = iso => Date.parse(iso) / 864e5;
  assert.deepEqual(graphOf(readFileSync(page, 'utf8')).nodes[0].act, [day('2026-05-03'), 1, day('2026-05-04'), 1]);
  assert.throws(() => execFileSync(process.execPath, [join(root, 'scripts/import-chatgpt.mjs'), exp, '--out', join(dir, 'x'), '--tz', 'Mars/Olympus'], { stdio: 'pipe' }),
    e => /isn't a time zone/.test(String(e.stderr)));
});

test('where the organizer filed a chat survives a re-import and nested topic folders are kept', () => {
  const dir = tempDir();
  const exp = join(dir, 'export'), out = join(dir, 'notes');
  const s = sampleExport();
  writeExport(exp, [s.branchy, s.tools]);
  importExport({ input: exp, out, topics: { 'c-branch': 'School/Science/2026-27/Anatomy' } });
  const purge = notesIn(out).find(f => /purge/.test(f));
  assert.match(purge, /^School\/Science\/2026-27\/Anatomy\//);
  // the organizer files the other chat and writes where it went, without touching import_hash
  const plot = notesIn(out).find(f => /Plot the sensor log/.test(f));
  mkdirSync(join(out, 'Builds', 'Sensors'), { recursive: true });
  const moved = join(out, 'Builds', 'Sensors', plot.split('/').pop());
  renameSync(join(out, plot), moved);
  writeFileSync(moved, readFileSync(moved, 'utf8').replace(/\n---\n/, '\narea: Builds\ngroup: Sensors\n---\n'));
  // a newer export changes that chat
  const tools2 = structuredClone(s.tools);
  const last = tools2.current_node;
  tools2.mapping.more = { id: 'more', message: msg('user', text('And a legend?')), parent: last, children: [] };
  tools2.mapping[last].children.push('more');
  tools2.current_node = 'more';
  writeExport(exp, [s.branchy, tools2]);
  const again = importExport({ input: exp, out });
  assert.deepEqual([again.updated, again.keptEdits], [1, 0], 'placement lines are not an edit');
  const note = readFileSync(moved, 'utf8');
  assert.match(note, /^## And a legend\?$/m);
  assert.match(note, /^area: Builds$/m);
  assert.match(note, /^group: Sensors$/m);
  // and a third run with nothing new leaves it alone
  assert.equal(importExport({ input: exp, out }).unchanged, 2);
});
