import { deflateRawSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importClaudeExport, renderClaudeChat, claudeThread, loadExport } from '../scripts/import-claude.mjs';
import { importExport, exportKind } from '../scripts/import-chatgpt.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const graphOf = html => JSON.parse(html.match(/<script type="application\/json" id="graph">([\s\S]*?)<\/script>/)[1]);
const tempDir = () => mkdtempSync(join(tmpdir(), 'sb-claude-'));

// A synthetic export in the shape claude.ai produces: conversations.json holds each chat with its messages in
// order (sender "human" or "assistant"), the text in typed content blocks; projects.json, memories.json and
// users.json sit beside it.
let clock = Date.UTC(2026, 9, 1, 14, 0, 0);
const at = () => new Date(clock += 60_000).toISOString();
const text = t => ({ type: 'text', text: t, citations: [], start_timestamp: at(), stop_timestamp: at() });
const human = (t, extra = {}) => ({ uuid: `m${clock}`, sender: 'human', text: t, content: t ? [text(t)] : [], created_at: at(), updated_at: at(), attachments: [], files: [], ...extra });
const claude = (blocks, extra = {}) => ({ uuid: `m${clock}`, sender: 'assistant', text: '', content: blocks, created_at: at(), updated_at: at(), attachments: [], files: [], ...extra });
const tool = (name, input) => ({ type: 'tool_use', id: null, name, input, message: '' });
const result = name => ({ type: 'tool_result', tool_use_id: null, name, content: [{ type: 'text', text: 'SECRET TOOL OUTPUT' }], is_error: false });
function chat(uuid, name, messages, extra = {}) {
  return { uuid, name, summary: '', created_at: messages[0]?.created_at ?? at(), updated_at: at(), account: { uuid: 'acct-1' }, chat_messages: messages, ...extra };
}

function sampleExport() {
  const glovebox = chat('c-glovebox', 'Glovebox purge plan', [
    human('How many purge cycles before I open the gloves?'),
    claude([
      { type: 'thinking', thinking: 'private reasoning', summaries: [], cut_off: false },
      tool('web_search', { query: 'glovebox purge cycles' }),
      result('web_search'),
      text('## Short answer\nThree cycles is the usual rule.\nDetails\n---\nPump down, refill, repeat.'),
      { type: 'token_budget' },
    ]),
    human('And the oxygen reading to aim for?'),
    claude([text('Below 10 ppm before you open anything.')]),
  ], { summary: 'the user planned how to purge the HE-493 glovebox with argon.' });
  const artifact = chat('c-artifact', 'Sensor logger script', [
    human('Write a logger for the oxygen sensor'),
    claude([text('Here is a first version.'), tool('artifacts', { command: 'create', id: 'logger', type: 'application/vnd.ant.code', language: 'python', title: 'O2 logger', content: 'import serial\nRATE = 1\nprint("start")' })]),
    human('Log every 5 seconds instead'),
    claude([tool('artifacts', { command: 'update', id: 'logger', old_str: 'RATE = 1', new_str: 'RATE = 5' }), text('Done: it logs every 5 seconds now.')]),
    human('Now write the README'),
    claude([tool('artifacts', { command: 'create', id: 'readme', type: 'text/markdown', title: 'Logger README', content: '# Logger\nRun it with Python.\n## Wiring\nTX to RX.' }), text('Added a README.')]),
  ]);
  const files = chat('c-files', 'Plot the log', [
    human('Plot this', { attachments: [{ file_name: 'o2.csv', file_type: 'csv', file_size: 40, extracted_content: 'time,ppm\n0,12\n5,8\n10,4' }], files: [{ file_name: 'photo.jpg' }] }),
    claude([tool('repl', { code: 'const rows = 3;\nconsole.log(rows)' }), result('repl'), tool('create_file', { path: '/mnt/user-data/outputs/plot.py', file_text: 'import matplotlib\nY = [12, 8, 4]' }),
      tool('str_replace', { path: '/mnt/user-data/outputs/plot.py', old_str: 'Y = [12, 8, 4]', new_str: 'Y = [12, 8, 4, 2]' }), tool('bash_tool', { command: 'ls -la' }), text('The plot is in plot.py.')]),
    human('', { attachments: [{ file_name: '', file_type: 'txt', file_size: 900, extracted_content: 'A long pasted lab note that the next answer reads. '.repeat(4) }] }),
    claude([text('That note says the readings fell steadily, which is what a good purge looks like.')]),
    human('', { files: [{ file_name: 'scope.png' }] }),
    claude([text('The scope trace shows clean square waves with no ringing on the edges.')]),
  ]);
  const unnamed = chat('c-unnamed', '', [human('what is the schwarzschild radius of the sun'), claude([text('About 2.95 kilometres, from r = 2GM/c^2 with the mass of the sun.')])]);
  const greeting = chat('c-hi', 'Hi', [human('hi'), claude([text('Hi! How can I help?')])]);
  const inline = chat('c-inline', 'Old artifact style', [
    human('Make me a tiny web page'),
    claude([text('Here it is:\n<antThinking>should be an artifact</antThinking>\n<antArtifact identifier="page" type="text/html" title="Tiny page">\n<h1>Hi</h1>\n</antArtifact>\nOpen it in a browser.')]),
  ]);
  return { glovebox, artifact, files, unnamed, greeting, inline };
}

const projects = [
  { uuid: 'p-atlas', name: 'Atlas', description: 'My room assistant.', prompt_template: '# Rules\nBe brief.', is_private: true, is_starter_project: false,
    created_at: '2026-09-01T12:00:00Z', updated_at: '2026-10-01T12:00:00Z', docs: [{ uuid: 'd1', filename: 'wiring.md', content: '', created_at: '2026-09-01T12:00:00Z' }] },
  { uuid: 'p-starter', name: 'How to use Claude', description: 'An example project.', is_starter_project: true, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', docs: [] },
];
const memories = [{ conversations_memory: '# Work context\nthe user builds Atlas.\n# Personal\nHe swims.', project_memories: { 'p-atlas': 'Purpose: a room assistant on a Pi.' }, account_uuid: 'acct-1' }];

function writeExport(dir, convs, { withProjects = true } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'conversations.json'), JSON.stringify(convs));
  writeFileSync(join(dir, 'users.json'), JSON.stringify([{ uuid: 'acct-1', full_name: 'Test', email_address: 'test@example.com' }]));
  if (withProjects) {
    writeFileSync(join(dir, 'projects.json'), JSON.stringify(projects));
    writeFileSync(join(dir, 'memories.json'), JSON.stringify(memories));
  }
}
const notesIn = dir => {
  const out = [];
  const walk = (d, rel) => { for (const f of readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(join(d, f.name), `${rel}${f.name}/`) : out.push(rel + f.name); };
  walk(dir, '');
  return out.sort();
};

test('one note per chat: prompts are sections, answers kept, reasoning, searches and tool output left out', () => {
  const s = sampleExport();
  const note = renderClaudeChat(s.glovebox, { owner: 'the user' }).markdown;
  assert.match(note, /^source: claude$/m);
  assert.match(note, /^author: "the user and Claude"$/m);
  assert.match(note, /^conversation_id: c-glovebox$/m);
  assert.match(note, /^tags: \[claude\]$/m);
  assert.deepEqual(note.match(/^## .*$/gm), ['## How many purge cycles before I open the gloves?', '## And the oxygen reading to aim for?']);
  // the answer's own heading is flattened so it can't add a planet; a --- under text can't make one either
  assert.match(note, /^\*\*Short answer\*\*$/m);
  assert.match(note, /Details\n\n---/);
  assert.match(note, /Below 10 ppm/);
  assert.doesNotMatch(note, /private reasoning|SECRET TOOL OUTPUT|glovebox purge cycles"/);
  // Claude's own summary of the chat opens the note, marked as Claude's
  assert.match(note, /\*\*Summary, written by Claude\*\*\n\n> the user planned how to purge/);
});

test('artifacts and files Claude wrote: the final version once, where it last changed, named where it began', () => {
  const s = sampleExport();
  const note = renderClaudeChat(s.artifact).markdown;
  const sections = note.split(/^## /m);
  assert.match(sections[1], /Artifact: O2 logger\. Its latest version is further down\./);
  assert.doesNotMatch(sections[1], /import serial/);
  assert.match(sections[2], /\*\*Artifact: O2 logger\*\*\n\n```python\nimport serial\nRATE = 5\nprint\("start"\)\n```/);
  assert.doesNotMatch(note, /RATE = 1/);
  // a Markdown artifact is prose: its headings flattened, so the note's sections stay your prompts
  assert.match(sections[3], /\*\*Artifact: Logger README\*\*\n\n\*\*Logger\*\*\nRun it with Python\.\n\*\*Wiring\*\*/);
  assert.equal(note.match(/^## /gm).length, 3);

  const files = renderClaudeChat(s.files).markdown;
  assert.match(files, /```javascript\nconst rows = 3;\nconsole\.log\(rows\)\n```/, 'code Claude ran is kept');
  assert.match(files, /\*\*File: plot\.py\*\*\n\n```python\nimport matplotlib\nY = \[12, 8, 4, 2\]\n```/);
  assert.doesNotMatch(files, /ls -la|SECRET TOOL OUTPUT/);

  const inline = renderClaudeChat(s.inline).markdown;
  assert.match(inline, /\*\*Artifact: Tiny page\*\*\n\n```html\n<h1>Hi<\/h1>\n```/);
  assert.doesNotMatch(inline, /antThinking|should be an artifact|antArtifact/);
});

test('attachments: pasted text and text files go into the prompt; a message that is only a file is a prompt', () => {
  const note = renderClaudeChat(sampleExport().files).markdown;
  assert.deepEqual(note.match(/^## .*$/gm), ['## Plot this', '## Attached: Pasted text', '## Attached: scope.png']);
  assert.match(note, /^\*Attached: o2\.csv, photo\.jpg\*$/m);
  assert.match(note, /\*\*o2\.csv\*\*\n\n```csv\ntime,ppm\n0,12/);
  assert.match(note, /\*\*Pasted text\*\*\n\n> A long pasted lab note/);
  // the answer to a file-only message stays under it, not under the prompt before
  assert.match(note.split(/^## /m)[3], /square waves/);
});

test('unnamed chats take their first prompt as a title; greetings are skipped', () => {
  const s = sampleExport();
  assert.equal(renderClaudeChat(s.unnamed).title, 'What is the schwarzschild radius of the sun');
  assert.equal(renderClaudeChat(s.greeting), null);
});

test('branches: with parent links, the current leaf is followed, or the newest one', () => {
  const base = Date.UTC(2026, 10, 1);
  const m = (uuid, sender, t, parent, minutes) => ({ uuid, sender, text: t, content: [{ type: 'text', text: t }], parent_message_uuid: parent, created_at: new Date(base + minutes * 60_000).toISOString() });
  const conv = chat('c-branch', 'Branchy', [
    m('a', 'human', 'First question', '00000000-0000-4000-8000-000000000000', 0),
    m('b', 'assistant', 'Old answer that was retried.', 'a', 1),
    m('c', 'assistant', 'New answer after a retry.', 'a', 2),
    m('d', 'human', 'Follow-up on the new answer', 'c', 3),
    m('e', 'assistant', 'The follow-up answer, long enough to keep.', 'd', 4),
  ]);
  assert.deepEqual(claudeThread(conv).map(x => x.uuid), ['a', 'c', 'd', 'e']);
  assert.deepEqual(claudeThread({ ...conv, current_leaf_message_uuid: 'b' }).map(x => x.uuid), ['a', 'b']);
  const note = renderClaudeChat(conv).markdown;
  assert.doesNotMatch(note, /Old answer/);
  // and a reply that is only tool results never splits an answer into a new prompt
  const toolTurn = chat('c-toolturn', 'Tool turn', [human('Check the logs please'), claude([text('Looking.')]), { ...human(''), content: [result('web_fetch')] }, claude([text('All clear in every log I checked, from the first line to the last.')])]);
  assert.deepEqual(renderClaudeChat(toolTurn).markdown.match(/^## .*$/gm), ['## Check the logs please']);
});

test('a full import: projects, memory and chats build into a galaxy', () => {
  const dir = tempDir();
  const exp = join(dir, 'export'), out = join(dir, 'notes');
  const s = sampleExport();
  s.glovebox.project_uuid = 'p-atlas';
  writeExport(exp, Object.values(s));
  const stats = importClaudeExport({ input: exp, out, owner: 'the user', topics: { 'project:p-atlas': 'Builds', 'c-unnamed': 'Physics', memory: 'Life' } });
  assert.equal(stats.conversations, 6);
  assert.equal(stats.empty, 1);
  assert.equal(stats.projects, 1, 'the starter project is left out');
  assert.equal(stats.memory, true);
  assert.equal(stats.created, 7);
  const files = notesIn(out);
  assert.deepEqual(files.filter(f => !f.startsWith('Claude/')), [
    'Builds/2026-10-01 Glovebox purge plan.md', 'Builds/Atlas (Claude project).md', 'Life/What Claude remembers.md',
    'Physics/2026-10-01 What is the schwarzschild radius of the sun.md',
  ]);
  const glovebox = readFileSync(join(out, 'Builds/2026-10-01 Glovebox purge plan.md'), 'utf8');
  assert.match(glovebox, /^project: "Atlas"$/m);
  assert.match(glovebox, /^\*In the Claude project \[\[Atlas \(Claude project\)\|Atlas \(Claude project\)\]\]\.\*$/m);
  const project = readFileSync(join(out, 'Builds/Atlas (Claude project).md'), 'utf8');
  assert.match(project, /^claude_project: p-atlas$/m);
  assert.match(project, /^## Instructions\n\n> \*\*Rules\*\*\n> Be brief\.$/m);
  assert.match(project, /^- wiring\.md$/m);
  assert.match(project, /^## What Claude remembers about it\n\nPurpose: a room assistant on a Pi\.$/m);
  assert.match(project, /^- 2026-10-01 \[\[2026-10-01 Glovebox purge plan\|Glovebox purge plan\]\]$/m);
  const memory = readFileSync(join(out, 'Life/What Claude remembers.md'), 'utf8');
  assert.match(memory, /^ai_generated: true$/m);
  assert.deepEqual(memory.match(/^## .*$/gm), ['## Work context', '## Personal']);

  const html = join(dir, 'brain.html'), index = join(dir, 'index.json');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), out, '--out', html, '--owner', 'Test', '--index', index], { encoding: 'utf8' });
  const graph = graphOf(readFileSync(html, 'utf8'));
  const plan = graph.nodes.find(n => n.title === 'Glovebox purge plan');
  assert.deepEqual(plan.sections, ['How many purge cycles before I open the gloves?', 'And the oxygen reading to aim for?']);
  assert.equal(plan.meta.source, 'claude');
  assert.ok(graph.edges.some(([a, b]) => [graph.nodes[a].title, graph.nodes[b].title].sort().join('|') === 'Atlas (Claude project)|Glovebox purge plan'));
  assert.ok(graph.nodes.find(n => n.title === 'What Claude remembers').meta.ai);
  // the project line is a link, not something the passage is about
  const opening = JSON.parse(readFileSync(index, 'utf8')).passages.find(p => p.section === -1 && /purge/.test(p.text));
  assert.doesNotMatch(opening.text, /In the Claude project/);
});

test('rerunning updates notes in place, keeps your edits and never deletes', () => {
  const dir = tempDir();
  const exp = join(dir, 'export'), out = join(dir, 'notes');
  const s = sampleExport();
  writeExport(exp, [s.glovebox, s.artifact, s.unnamed]);
  importClaudeExport({ input: exp, out });
  const again = importClaudeExport({ input: exp, out });
  assert.deepEqual([again.created, again.updated, again.unchanged], [0, 0, 5]);
  const files = notesIn(out);
  // dated from the export, not the clock: on the clock, a rerun a second later rewrote the note
  const remembers = join(out, files.find(f => /remembers/.test(f)));
  assert.match(readFileSync(remembers, 'utf8'), /^updated: 2026-10-01T/m);
  const logger = files.find(f => /Sensor logger/.test(f)), plan = files.find(f => /Glovebox/.test(f));
  mkdirSync(join(out, 'Builds'));
  renameSync(join(out, logger), join(out, 'Builds', logger.split('/').pop()));
  appendFileSync(join(out, plan), '\nMy own note: use the blue gloves.\n');
  const artifact2 = structuredClone(s.artifact);
  artifact2.chat_messages.push(human('Thanks, one more question'), claude([text('Sure, ask away and I will answer it fully.')]));
  artifact2.updated_at = at();
  const glovebox2 = { ...structuredClone(s.glovebox), name: 'Renamed purge chat' };
  writeExport(exp, [glovebox2, artifact2]);
  const third = importClaudeExport({ input: exp, out });
  assert.deepEqual([third.created, third.updated, third.keptEdits], [0, 1, 1]);
  const after = notesIn(out);
  assert.equal(after.length, 5, 'chats missing from the new export keep their notes');
  assert.match(readFileSync(join(out, 'Builds', logger.split('/').pop()), 'utf8'), /^## Thanks, one more question$/m);
  assert.match(readFileSync(join(out, plan), 'utf8'), /use the blue gloves/);
  // memory that really changed is written again
  writeFileSync(join(exp, 'memories.json'), JSON.stringify([{ ...memories[0], conversations_memory: 'the user builds Atlas and Argon.' }]));
  assert.equal(importClaudeExport({ input: exp, out }).updated, 1);
  assert.match(readFileSync(remembers, 'utf8'), /Atlas and Argon/);
  // a dry run writes nothing
  const dry = importClaudeExport({ input: exp, out: join(dir, 'other'), dryRun: true });
  assert.equal(dry.created, 4);
  assert.throws(() => readdirSync(join(dir, 'other')));
});

function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name), body = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, body); centrals.push(central, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('the zip is read as it is, and each importer knows the other service\'s export', () => {
  const dir = tempDir();
  const s = sampleExport();
  const claudeZip = join(dir, 'data-2026-12-05.zip');
  writeFileSync(claudeZip, makeZip([
    { name: 'export/conversations.json', data: Buffer.from(JSON.stringify([s.glovebox, s.unnamed])) },
    { name: 'export/users.json', data: Buffer.from('[]') },
    { name: 'export/projects.json', data: Buffer.from(JSON.stringify(projects)) },
  ]));
  const stats = importClaudeExport({ input: claudeZip, out: join(dir, 'notes') });
  assert.equal(stats.created, 3);
  // ChatGPT's export, and one that only its conversations.json gives away
  const chatgptConv = { id: 'g1', conversation_id: 'g1', title: 'A ChatGPT chat', create_time: 1_750_000_000, update_time: 1_750_000_100, current_node: 'n1',
    mapping: { root: { id: 'root', message: null, parent: null, children: ['n0'] }, n0: { id: 'n0', parent: 'root', children: ['n1'], message: { author: { role: 'user' }, create_time: 1_750_000_000, content: { content_type: 'text', parts: ['What is argon used for in a glovebox purge?'] }, metadata: {}, recipient: 'all' } },
      n1: { id: 'n1', parent: 'n0', children: [], message: { author: { role: 'assistant' }, create_time: 1_750_000_050, content: { content_type: 'text', parts: ['Argon is denser than air and inert, so it pushes out oxygen and moisture.'] }, metadata: {}, recipient: 'all' } } } };
  const chatgptZip = join(dir, 'chatgpt.zip');
  writeFileSync(chatgptZip, makeZip([{ name: 'conversations.json', data: Buffer.from(JSON.stringify([chatgptConv])) }, { name: 'chat.html', data: Buffer.from('<html></html>') }]));
  const bare = join(dir, 'bare.zip');
  writeFileSync(bare, makeZip([{ name: 'conversations.json', data: Buffer.from(JSON.stringify([s.unnamed])) }]));
  assert.equal(exportKind(claudeZip), 'claude');
  assert.equal(exportKind(chatgptZip), 'chatgpt');
  assert.equal(exportKind(bare), 'claude');
  assert.equal(exportKind(join(dir, 'notes')), null);
  assert.throws(() => importClaudeExport({ input: chatgptZip, out: join(dir, 'x') }), /is a ChatGPT export/);
  const cli = (script, input) => {
    try { execFileSync(process.execPath, [join(root, 'scripts', script), input, '--out', join(dir, 'cli')], { encoding: 'utf8', stdio: 'pipe' }); return ''; } catch (e) { return e.stderr; }
  };
  assert.match(cli('import-chatgpt.mjs', claudeZip), /is a Claude export\. Import it with scripts\/import-claude\.mjs/);
  assert.match(cli('import-claude.mjs', chatgptZip), /is a ChatGPT export/);
  assert.deepEqual(loadExport(claudeZip).projects.map(p => p.uuid), ['p-atlas']);
});

test('related chats link across both services, by the words they share', () => {
  const dir = tempDir();
  const out = join(dir, 'notes');
  // a ChatGPT chat already in the notes, about the same glovebox
  const g = { id: 'g-purge', conversation_id: 'g-purge', title: 'Argon purge for the glovebox', create_time: 1_750_000_000, update_time: 1_750_000_100, current_node: 'n1',
    mapping: { root: { id: 'root', message: null, parent: null, children: ['n0'] },
      n0: { id: 'n0', parent: 'root', children: ['n1'], message: { author: { role: 'user' }, create_time: 1_750_000_000, content: { content_type: 'text', parts: ['How long should each argon purge cycle of the glovebox take?'] }, metadata: {}, recipient: 'all' } },
      n1: { id: 'n1', parent: 'n0', children: [], message: { author: { role: 'assistant' }, create_time: 1_750_000_050, content: { content_type: 'text', parts: ['Each glovebox purge cycle: pump the antechamber down, refill with argon, watch the oxygen ppm.'] }, metadata: {}, recipient: 'all' } } } };
  const filler = k => ({ ...structuredClone(g), id: `g-${k}`, conversation_id: `g-${k}`, title: `Recipe ${k}`, mapping: { root: { id: 'root', message: null, parent: null, children: ['n0'] },
    n0: { id: 'n0', parent: 'root', children: ['n1'], message: { author: { role: 'user' }, create_time: 1_750_000_000, content: { content_type: 'text', parts: [`Pasta recipe number ${k} with tomatoes and basil`] }, metadata: {}, recipient: 'all' } },
    n1: { id: 'n1', parent: 'n0', children: [], message: { author: { role: 'assistant' }, create_time: 1_750_000_050, content: { content_type: 'text', parts: [`Boil the pasta, simmer tomatoes ${k} times, add basil.`] }, metadata: {}, recipient: 'all' } } } });
  const gdir = join(dir, 'gexport');
  mkdirSync(gdir);
  writeFileSync(join(gdir, 'conversations.json'), JSON.stringify([g, filler(1), filler(2), filler(3), filler(4)]));
  importExport({ input: gdir, out, related: false });
  const exp = join(dir, 'export');
  const s = sampleExport();
  writeExport(exp, [s.glovebox, s.unnamed, s.artifact], { withProjects: false });
  importClaudeExport({ input: exp, out });
  const note = readFileSync(join(out, notesIn(out).find(f => /Claude\/.*Glovebox/.test(f))), 'utf8');
  assert.match(note, /^\*Related: \[\[[^\]]*Argon purge for the glovebox\|Argon purge for the glovebox\]\]/m);
  assert.doesNotMatch(note, /Recipe/);
});

test('each note counts the prompts sent each day, by the day in your time zone', () => {
  const late = chat('c-late', 'Late night', [
    { ...human('First question late on the 3rd'), created_at: '2026-11-04T03:30:00Z' },
    claude([text('An answer long enough to keep this chat as a note.')]),
    { ...human('Second question the next afternoon'), created_at: '2026-11-04T18:00:00Z' },
    claude([text('Another answer.')]),
  ]);
  assert.match(renderClaudeChat(late, { tz: 'America/New_York' }).markdown, /^activity: 2026-11-03:1 2026-11-04:1$/m);
  assert.match(renderClaudeChat(late, { tz: 'UTC' }).markdown, /^activity: 2026-11-04:2$/m);
});

test('a tool the importer doesn\'t know is kept when it wrote a document, and everything left out is counted', () => {
  const doc = '# Lab plan\nWeek one: rebuild the pump. '.repeat(8);
  const conv = chat('c-newtool', 'Lab plan doc', [
    human('Write the lab plan as a doc'),
    claude([tool('create_document', { id: 'd1', title: 'Lab plan', type: 'text/markdown', content: doc }), tool('web_search', { query: 'pump rebuild' }), result('web_search'),
      tool('bash_tool', { command: 'ls' }), tool('web_search', { query: 'gaskets' }), tool('tiny_tool', { content: 'too short to be a document' }), text('The plan is in the doc.')]),
  ]);
  const r = renderClaudeChat(conv);
  assert.match(r.markdown, /\*\*create\\_document: Lab plan\*\*\n\n\*\*Lab plan\*\*\nWeek one: rebuild the pump\./);
  assert.deepEqual(Object.fromEntries(r.leftOut), { web_search: 2, bash_tool: 1, tiny_tool: 1 });
  const dir = tempDir(), exp = join(dir, 'export');
  const s = sampleExport();
  writeExport(exp, [conv, s.glovebox, s.files], { withProjects: false });
  const stats = importClaudeExport({ input: exp, out: join(dir, 'notes') });
  assert.deepEqual(stats.leftOut, { web_search: 3, bash_tool: 2, tiny_tool: 1 });
  const out = execFileSync(process.execPath, [join(root, 'scripts/import-claude.mjs'), exp, '--out', join(dir, 'cli')], { encoding: 'utf8' });
  assert.match(out, /^Tool calls not kept in the notes: web_search 3, bash_tool 2, tiny_tool 1\. If one of these/m);
});
