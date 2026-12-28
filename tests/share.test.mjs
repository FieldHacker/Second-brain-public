import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { shareNotes, renderShare } from '../scripts/share.mjs';
import { Brain } from '../scripts/brain-core.mjs';
import { createServer, toolList } from '../scripts/brain-mcp.mjs';

const today = new Date(2026, 11, 10, 12), course = 'School/Science/2026-27/Anatomy';
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'brain-share-')), root = join(dir, 'Notes');
  mkdirSync(root);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path, body, meta = {}) => {
    const file = join(root, path); mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '---\n' + Object.entries(meta).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') + '\n---\n' + body);
    return path;
  };
  put(`${course}/Anatomy.md`, '# Course\n[[School/Courses|Courses]]', { source: 'course-page', title: 'Anatomy' });
  put(`${course}/Units/Bones.md`, `# Bones\n[[${course}/Lecture|Lecture]]\n[[${course}/Chat|private conversation]]\n[[Builds/Unrelated|another project]]`, { title: 'Anatomy: Bones', source: 'unit-page', unit: 'Bones', course: 'Anatomy' });
  put(`${course}/Lecture.md`, '# Bone lecture\nBONE_CONTENT\n[[Builds/Unrelated|the other project]]', { source: 'apple-notes', unit: 'Bones' });
  put(`${course}/Canvas/Bones/Worksheet.md`, '# Worksheet\nWORKSHEET_CONTENT', { source: 'canvas', unit: 'Bones' });
  put(`${course}/Units/Muscles.md`, '# Muscles\nMUSCLES_PAGE', { source: 'unit-page', unit: 'Muscles' });
  put(`${course}/Muscles/Notes.md`, '# Muscle lecture\nMUSCLE_CONTENT', { unit: 'Muscles' });
  put(`${course}/Chat.md`, 'PRIVATE_CHAT', { source: 'chatgpt' });
  put(`${course}/Claude.md`, 'PRIVATE_CLAUDE', { source: 'claude' });
  put(`${course}/Texts.md`, 'PRIVATE_TEXT', { source: 'imessage' });
  put(`${course}/Handoff.md`, 'PRIVATE_HANDOFF', { source: 'handoff' });
  put(`${course}/Moved record.md`, 'PRIVATE_MOVED_HANDOFF', { source: 'codex', type: 'handoff' });
  put(`${course}/Teacher comments.md`, 'PRIVATE_TEACHER', { source: 'apple-notes-teacher-comments' });
  put(`${course}/Grades.md`, 'PRIVATE_GRADE', {});
  // YAML scalar variants must not bypass record filtering.
  for (const [name, front] of [['Quoted chat', '"source": "chatgpt" # imported'], ['Folded chat', "source: >\n  claude"], ['Quoted text', "source: 'imessage' # imported"]]) {
    writeFileSync(join(root, course, name + '.md'), `---\n${front}\n---\nPRIVATE_YAML_RECORD`);
  }
  put('Builds/Unrelated.md', '# Unrelated\nUNRELATED_CONTENT');
  put('Handoffs/Record.md', 'HANDOFF_RECORD');
  put('Texts/Record.md', 'TEXT_RECORD');
  return { dir, root, put, run: opts => shareNotes({ root, now: today, ...opts }) };
}
const contents = out => [readFileSync(out.path, 'utf8'), readFileSync(out.markdown_path, 'utf8')].map(s => s.replaceAll('\\_', '_'));

test('whole subject includes its notes and unit pages, with no private records or linked extras', t => {
  const f = fixture(t), out = f.run({ subjects: ['Anatomy'] });
  assert.equal(out.count, 6);
  assert.match(out.path, /Shared[\\/]Anatomy \(shared 2026-12-10\)\.html$/);
  assert.equal(dirname(dirname(out.path)), f.dir);
  for (const text of contents(out)) {
    for (const wanted of ['BONE_CONTENT', 'WORKSHEET_CONTENT', 'MUSCLE_CONTENT', 'MUSCLES_PAGE']) assert.ok(text.includes(wanted));
    assert.doesNotMatch(text, /PRIVATE_|UNRELATED_CONTENT|HANDOFF_RECORD|TEXT_RECORD|Builds\/Unrelated|School\/Courses|Chat\|/);
    assert.match(text, /the other project/);
  }
  assert.match(contents(out)[0], /href="#note-\d+"/);
  assert.doesNotMatch(contents(out)[0], /<script|<iframe|<img|<form|contenteditable|<link|src=/i);
  assert.match(contents(out)[0], /name="viewport"/);
  assert.match(contents(out)[0], /default-src 'none'/);
});

test('one unit shares its page, notes and Canvas material, never another unit', t => {
  const f = fixture(t), out = f.run({ subjects: ['Anatomy / Bones'] });
  assert.equal(out.count, 3);
  for (const text of contents(out)) {
    assert.match(text, /BONE_CONTENT/); assert.match(text, /WORKSHEET_CONTENT/);
    assert.doesNotMatch(text, /MUSCLE_CONTENT|MUSCLES_PAGE|PRIVATE_|UNRELATED_CONTENT/);
  }
  assert.equal(f.run({ subjects: [`${course}/Units/Bones.md`] }).count, 3);
});

test('repeatable explicit selections form one deduplicated share without following links', t => {
  const f = fixture(t);
  const out = f.run({ subjects: ['Anatomy / Bones'], notes: [`${course}/Lecture.md`, 'Builds/Unrelated.md'] });
  assert.equal(out.count, 4);
  const single = f.run({ notes: [`${course}/Lecture.md`] });
  assert.equal(single.count, 1);
  assert.doesNotMatch(contents(single).join(''), /WORKSHEET_CONTENT|UNRELATED_CONTENT|href=.*Unrelated/);
  const again = f.run({ notes: [`${course}/Lecture.md`] });
  assert.notEqual(again.path, single.path);
  assert.equal(readdirSync(dirname(single.path)).length, 6);
});

test('empty, ambiguous, unknown, traversal and private selections fail without creating exports', t => {
  const f = fixture(t);
  for (const opts of [{}, { subjects: ['Anat'] }, { notes: ['../outside.md'] }, { notes: ['/etc/passwd'] },
    { notes: [`${course}/Chat.md`] }, { notes: [`${course}/Teacher comments.md`] }, { notes: ['Handoffs/Record.md'] }, { notes: ['Texts/Record.md'] }, { notes: 'not-an-array' }]) {
    assert.throws(() => f.run(opts));
  }
  f.put('School/Science/2025-26/Anatomy/Lecture.md', 'OLD_YEAR');
  assert.throws(() => f.run({ subjects: ['Anatomy'] }), /ambiguous/);
  assert.equal(f.run({ subjects: [course] }).count, 6);
});

test('a broken or oversized note elsewhere leaves other shares working, and says why when picked', t => {
  const { root, run } = fixture(t);
  writeFileSync(join(root, 'Builds', 'Broken.md'), '---\ntitle: never closed\nBROKEN');
  writeFileSync(join(root, 'Builds', 'Huge.md'), 'x'.repeat(4_000_001));
  assert.equal(run({ subjects: ['Anatomy / Bones'] }).ok, true);
  assert.throws(() => run({ notes: ['Builds/Broken.md'] }), /Unclosed frontmatter/);
  assert.throws(() => run({ notes: ['Builds/Huge.md'] }), /4 MB/);
});

test('legacy groups and their folder units match the map, and topic hubs exclude linked chats', t => {
  const f = fixture(t);
  f.put('School/HONORS PHYSICS-Smith/Unit 1/A.md', 'PHYSICS_A');
  f.put('School/HONORS PHYSICS-Smith/Unit 2/B.md', 'PHYSICS_B');
  assert.equal(f.run({ subjects: ['Honors Physics'] }).count, 2);
  const unit = f.run({ subjects: ['Honors Physics / Unit 1'] });
  assert.equal(unit.count, 1); assert.doesNotMatch(contents(unit).join(''), /PHYSICS_B/);
  f.put('Builds/Garden (topic).md', '[[Builds/Plant]]\n[[Builds/Water]]\n[[Builds/Garden chat]]', { title: 'Garden (topic)', source: 'chatgpt-topics' });
  f.put('Builds/Plant.md', 'PLANT_CONTENT'); f.put('Builds/Water.md', 'WATER_CONTENT');
  f.put('Builds/Garden chat.md', 'PRIVATE_GARDEN_CHAT', { source: 'chatgpt' });
  const topic = f.run({ subjects: ['Garden'] });
  assert.equal(topic.count, 3); assert.doesNotMatch(contents(topic).join(''), /PRIVATE_GARDEN_CHAT|UNRELATED_CONTENT/);
});

test('both formats strip private metadata, feedback, paths, outside links and remote images', t => {
  const f = fixture(t);
  const path = f.put('Builds/Safe.md', String.raw`# Safe
PUBLIC_CONTENT [hidden]
[[Builds/Unrelated|outside wiki]] and [outside Markdown](Unrelated.md)
[reference outside][private]
[web](https://example.org/public)
![diagram](https://example.org/tracker.png)
![local image](file:///C:/Users/Sam/private.png)
<script>alert('bad')</script>
<!-- HIDDEN_COMMENT -->
Windows path: C:\Users\Sam\secret.txt
Unix path: /home/sam/secret.txt
Other path: /opt/project/private.txt
[local](file:///C:/Users/Sam/secret.md)
## Teacher comments
PRIVATE_FEEDBACK
### Details
PRIVATE_DETAILS
## Grades
PRIVATE_SCORE
## Study
PUBLIC_STUDY
**Grade:** PRIVATE_INLINE_SCORE
Teacher comments: PRIVATE_INLINE_COMMENT
[private]: ../Other.md "PRIVATE_REFERENCE_TITLE"
`, { title: 'Safe', date: '2026-12-10', source: 'apple-notes', author: 'PRIVATE_AUTHOR', grade: 'PRIVATE_METADATA_GRADE', secret: 'PRIVATE_META' });
  const out = f.run({ notes: [path] });
  for (const text of contents(out)) {
    assert.match(text, /PUBLIC_CONTENT/); assert.match(text, /PUBLIC_STUDY/);
    assert.match(text, /outside wiki/); assert.match(text, /outside Markdown/); assert.match(text, /reference outside/);
    assert.match(text, /https:\/\/example.org\/public/);
    assert.doesNotMatch(text, /PRIVATE_|HIDDEN_COMMENT|\[hidden\]|C:\\|file:\/|\/home\/|\/opt\/|Unrelated\.md|Other\.md|tracker\.png|private\.png/);
    assert.doesNotMatch(text, /href="(?!#|https?:)/);
  }
  assert.doesNotMatch(contents(out)[0], /<script|<img/i);
  assert.match(contents(out)[1], /\*\*date:\*\* 2026-12-10/);
});

test('HTML and Markdown internal links point only at included note anchors; code and tables survive', () => {
  const a = { path: 'School/A.md', title: 'A', meta: {}, body: '[B](B.md) and [off](Missing.md)\n\n| Cell | Value |\n| --- | --- |\n| A | B |\n\n```js\nconst x = 1;\n```' };
  const b = { path: 'School/B.md', title: 'B', meta: {}, body: 'SECOND' };
  const out = renderShare([a, b], { title: 'Two', date: '2026-12-10' });
  assert.match(out.html, /href="#note-2"/); assert.match(out.markdown, /\[B\]\(#note-2\)/);
  assert.doesNotMatch(out.html + out.markdown, /Missing\.md/);
  assert.match(out.markdown, /\| --- \| --- \|/); assert.match(out.html, /<table>/);
  assert.match(out.markdown, /const x = 1/);
});

test('CLI accepts repeated subjects and notes and writes both files without a server', t => {
  const f = fixture(t);
  const out = JSON.parse(execFileSync(process.execPath, ['scripts/share.mjs', '--notes', f.root, '--subject', 'Anatomy / Bones', '--subject', 'Anatomy / Bones', '--note', 'Builds/Unrelated.md', '--note', `${course}/Lecture.md`], { encoding: 'utf8' }));
  assert.equal(out.count, 4); assert.equal(contents(out).length, 2);
  assert.throws(() => execFileSync(process.execPath, ['scripts/share.mjs', '--notes', f.root], { encoding: 'utf8', stdio: 'pipe' }));
});

test('MCP share_notes exposes a local write tool, validates arguments and enforces arm restrictions', t => {
  const f = fixture(t), index = join(f.dir, 'index.json');
  writeFileSync(index, JSON.stringify({ app: 'second-brain-index', version: 1, notes: [], passages: [] }));
  const server = createServer({ brain: new Brain({ index, notes: f.root, arms: 'School' }) });
  const call = args => server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'share_notes', arguments: args } });
  server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  const tool = server.tools.find(t => t.name === 'share_notes');
  assert.ok(tool); assert.equal(tool.annotations.readOnlyHint, false); assert.equal(tool.annotations.openWorldHint, false);
  const out = call({ subjects: ['Anatomy / Bones'] });
  assert.equal(out.result.structuredContent.ok, true); assert.equal(out.result.structuredContent.count, 3);
  assert.match(out.result.structuredContent.path, /\.html$/);
  for (const args of [{}, { subjects: 'Anatomy' }, { subjects: [3] }, { notes: null }, { notes: ['Builds/Unrelated.md'] }, { notes: [`${course}/Chat.md`] }, { destination: '/tmp' }]) {
    assert.equal(call(args).result.isError, true, JSON.stringify(args));
  }
  assert.equal(toolList().some(t => t.name === 'share_notes'), false);
  const none = createServer({ brain: new Brain({ index, notes: f.root }) });
  none.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  assert.equal(none.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'share_notes', arguments: { subjects: ['Anatomy'] } } }).result.isError, true);
});

test('share_notes runs over real stdio with modern metadata and the legacy handshake', t => {
  const f = fixture(t), index = join(f.dir, 'index.json');
  writeFileSync(index, JSON.stringify({ app: 'second-brain-index', version: 1, notes: [], passages: [] }));
  for (const modern of [false, true]) {
    const params = { name: 'share_notes', arguments: { subjects: ['Anatomy / Bones'] } };
    const messages = modern ? [] : [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }];
    if (modern) params._meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    messages.push({ jsonrpc: '2.0', id: 2, method: 'tools/call', params });
    const output = execFileSync(process.execPath, ['scripts/brain-mcp.mjs', '--index', index, '--notes', f.root, '--arms', 'School', '--delegate', 'off'], {
      input: messages.map(m => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 10000,
    }).trim().split('\n').map(s => JSON.parse(s));
    const result = output.find(r => r.id === 2).result;
    assert.equal(result.structuredContent.ok, true); assert.equal(result.structuredContent.count, 3);
    assert.equal(result.resultType, modern ? 'complete' : undefined);
    assert.doesNotMatch(contents(result.structuredContent).join(''), /PRIVATE_|UNRELATED_CONTENT/);
  }
});

test('private material in parsed headings, tables, metadata and encoded links is removed', t => {
  const f = fixture(t);
  const path = f.put('Builds/Structured.md', `# Study\nPUBLIC\n\n| Assignment | Grade |\n| --- | --- |\n| Lab | PRIVATE_TABLE_GRADE |\n\nGrades\n------\nPRIVATE_SETEXT\n\n# More\n\n[web secret](https://example.org/%5Bhidden%5D)\n\nRoot path: /private.md\nRelative: ../private.md\n`, { title: 'Structured', source: 'apple-notes' });
  const out = f.run({ notes: [path] });
  for (const text of contents(out)) assert.doesNotMatch(text, /PRIVATE_|%5Bhidden%5D|private\.md/);
  const byFolder = f.run({ subjects: [course] });
  assert.equal(byFolder.title, 'Anatomy');
  assert.doesNotMatch(contents(byFolder).join(''), /School\/Science\/2026-27/);
  // Group size is measured before private records are removed, just as in the map.
  f.put('Builds/Small (topic).md', '[[Builds/Only note]]\n[[Builds/Small chat]]', { title: 'Small (topic)', source: 'chatgpt-topics' });
  f.put('Builds/Only note.md', 'ONE_NOTE'); f.put('Builds/Small chat.md', 'PRIVATE_SMALL_CHAT', { source: 'claude' });
  assert.equal(f.run({ subjects: ['Small'] }).count, 2);
});

test('symbolic links cannot pull outside notes into a share or redirect Shared', t => {
  const f = fixture(t), outside = join(f.dir, 'Outside'); mkdirSync(outside);
  writeFileSync(join(outside, 'Private.md'), 'PRIVATE_SYMLINK');
  symlinkSync(outside, join(f.root, 'Builds', 'Linked'), 'junction');
  assert.throws(() => f.run({ notes: ['Builds/Linked/Private.md'] }));
  symlinkSync(outside, join(f.dir, 'Shared'), 'junction');
  assert.throws(() => f.run({ subjects: ['Anatomy'] }), /regular folder/);
  assert.deepEqual(readdirSync(outside), ['Private.md']);
});
