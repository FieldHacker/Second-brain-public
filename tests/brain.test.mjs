import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, cpSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Brain, redact, parseArms, snippet, sectionsOf } from '../scripts/brain-core.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const build = (notes, dir) => {
  const index = join(dir, 'index.json');
  execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', join(dir, 'page.html'), '--index', index, '--owner', 'Test'], { encoding: 'utf8' });
  return index;
};
// the sample vault, plus a long note with sections, one holding a credential, and one in an arm nobody shares
function vault() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-brain-'));
  const notes = join(dir, 'notes');
  cpSync(join(root, 'examples/sample-vault'), notes, { recursive: true });
  mkdirSync(join(notes, 'Money'));
  writeFileSync(join(notes, 'Money', 'Bank Notes.md'), '---\ntitle: Bank Notes\ncreated: 2026-03-01\n---\nThe glovebox fund lives in savings.\n');
  writeFileSync(join(notes, 'Lab', 'Purge Log.md'), [
    '---', 'title: Purge Log', 'created: 2026-10-01', 'updated: 2026-11-20', 'source: claude', 'tags: [lab, claude]', '---', '',
    'Notes from purging the glovebox. Links to [[Glovebox]] and [[Argon Purge|the purge]].', '',
    '## First purge', '', 'Three cycles, oxygen at 40 ppm. The router api key: sk-live1234567890abcdefghij was pasted here by mistake.', '',
    '```python', '# not a heading', 'cycles = 3', '```', '',
    '## Second purge', '', 'Five cycles brought oxygen under 10 ppm.', '',
    '### Lessons', '', 'Purging longer is cheaper than opening twice. '.repeat(40), '',
  ].join('\n'));
  return { dir, notes, index: build(notes, dir) };
}

test('search matches Atlas: words at the start of a word, two passages a note, only shared arms', () => {
  const v = vault();
  const brain = new Brain({ index: v.index, notes: v.notes, arms: 'Lab, Atlas' });
  const r = brain.search({ query: 'oxygen purge cycles' });
  assert.equal(r.ok, true);
  assert.equal(r.query, 'oxygen purge cycles');
  assert.ok(r.results.length > 2);
  for (const x of r.results) {
    assert.deepEqual(Object.keys(x), ['note', 'arm', 'last_changed', 'section', 'text', 'path', 'section_index']);
    assert.ok(['Lab', 'Atlas'].includes(x.arm));
  }
  const perNote = new Map();
  for (const x of r.results) perNote.set(x.path, (perNote.get(x.path) || 0) + 1);
  assert.ok([...perNote.values()].every(n => n <= 2));
  // "purg" starts words; "urge" never matches inside "purge"
  assert.ok(brain.search({ query: 'purg' }).matches > 0);
  assert.equal(brain.search({ query: 'urge' }).matches, 0);
  // stopwords and single letters don't count as search words
  assert.match(brain.search({ query: 'what is a' }).error, /keywords/);
  // the limit stays between 1 and 8
  assert.equal(brain.search({ query: 'the glovebox', limit: 99 }).results.length <= 8, true);
  // an arm that isn't shared can't be asked for, and is never in the results
  assert.match(brain.search({ query: 'glovebox', arm: 'Money' }).error, /isn't shared/);
  assert.ok(!brain.search({ query: 'glovebox savings fund' }).results.some(x => x.arm === 'Money'));
  // dates: notes active in the window
  const late = brain.search({ query: 'purge', after: '2026-11-01' });
  assert.ok(late.results.every(x => x.last_changed >= '2026-11-01'));
  assert.match(brain.search({ query: 'purge', after: '2026-13-40' }).error, /date like/);
  // nothing shared: nothing read
  assert.match(new Brain({ index: v.index }).search({ query: 'glovebox' }).error, /No part of the Second Brain is shared/);
  assert.deepEqual([...parseArms(' Lab , ATLAS ')], ['lab', 'atlas']);
  assert.deepEqual([...parseArms('*')], ['*']);
});

test('credentials are hidden in everything returned', () => {
  const v = vault();
  const brain = new Brain({ index: v.index, notes: v.notes, arms: '*' });
  const hit = brain.search({ query: 'router pasted' }).results[0];
  assert.match(hit.text, /\[hidden\]/);
  assert.doesNotMatch(hit.text, /sk-live/);
  assert.doesNotMatch(JSON.stringify(brain.read({ path: 'Lab/Purge Log.md' })), /sk-live/);
  assert.equal(redact('token ghp_abcdefghijklmnopqrstuvwxyz0123'), 'token [hidden]');
  assert.equal(redact('see C:/Users/Sam/Downloads/Second Brain/notes/file.md'), 'see C:/Users/Sam/Downloads/Second Brain/notes/file.md');
  assert.equal(redact('card 4111 1111 1111 1111'), 'card [hidden]');
  assert.equal(snippet('alpha beta gamma', ['gam']), 'alpha beta gamma');
});

test('read_note: the Markdown, one section by index or heading, in pages, within shared arms', () => {
  const v = vault();
  const brain = new Brain({ index: v.index, notes: v.notes, arms: 'Lab' });
  const whole = brain.read({ path: 'Lab/Purge Log.md' });
  assert.equal(whole.ok, true);
  assert.equal(whole.note.title, 'Purge Log');
  assert.equal(whole.note.source, 'claude');
  assert.deepEqual(whole.note.tags, ['lab', 'claude']);
  assert.deepEqual(whole.sections.map(s => s.heading), ['First purge', 'Second purge', 'Lessons']);
  assert.match(whole.text, /^Notes from purging/);
  assert.match(whole.text, /```python\n# not a heading\ncycles = 3\n```/, 'code keeps its lines');
  // sections are numbered the way the builder numbers them, so a search result's section_index reads that passage
  const hit = brain.search({ query: 'five cycles' }).results.find(x => x.path === 'Lab/Purge Log.md');
  const second = brain.read({ path: hit.path, section: hit.section_index });
  assert.equal(second.section.heading, 'Second purge');
  assert.match(second.text, /^## Second purge\n\nFive cycles/);
  assert.doesNotMatch(second.text, /Lessons/);
  assert.equal(brain.read({ path: hit.path, section: 'lessons' }).section.index, 2);
  assert.match(brain.read({ path: hit.path, section: 9 }).error, /has no section 9/);
  // pages
  const page = brain.read({ path: 'Lab/Purge Log.md', max_chars: 600 });
  assert.ok(page.text.length <= 600 && page.next_offset > 0);
  const next = brain.read({ path: 'Lab/Purge Log.md', max_chars: 600, offset: page.next_offset });
  assert.equal(next.offset, page.next_offset);
  assert.ok(!next.text.startsWith(page.text.slice(0, 50)));
  // by title; other arms and made-up paths are refused
  assert.equal(brain.read({ title: 'purge log' }).note.path, 'Lab/Purge Log.md');
  assert.match(brain.read({ path: 'Money/Bank Notes.md' }).error, /isn't shared/);
  assert.match(brain.read({ path: '../../etc/passwd' }).error, /no note at/);
  // without the notes folder, the index's plain text is read
  const plain = new Brain({ index: v.index, arms: '*' }).read({ path: 'Lab/Purge Log.md', section: 1 });
  assert.match(plain.text, /^Second purge\n\nFive cycles/);
  // the sections split agrees with the builder even with a code comment that looks like a heading
  assert.deepEqual(sectionsOf('Intro\n## A\n```\n## not\n```\n### B\ntext').map(s => s.section), [-1, 0, 1]);
});

test('related notes: links both ways and by meaning, within shared arms', () => {
  const v = vault();
  const similar = join(v.dir, 'similar.json');
  writeFileSync(similar, JSON.stringify({ app: 'second-brain-similar', version: 1, notes: { 'Lab/Purge Log.md': [['Lab/Vacuum Pump.md', 0.81], ['Money/Bank Notes.md', 0.7]] }, passages: {} }));
  const brain = new Brain({ index: v.index, notes: v.notes, similar, arms: 'Lab' });
  const r = brain.related({ path: 'Lab/Purge Log.md' });
  assert.deepEqual(r.links_to.map(x => x.title).sort(), ['Argon Purge', 'Glovebox']);
  assert.deepEqual(r.similar.map(x => [x.title, x.score]), [['Vacuum Pump', 0.81]], 'a note in an unshared arm is left out');
  const back = brain.related({ path: 'Lab/Glovebox.md' });
  assert.ok(back.linked_from.some(x => x.title === 'Purge Log'));
  assert.ok(back.linked_from.every(x => x.arm === 'Lab'));
  assert.match(new Brain({ index: v.index, arms: '*' }).related({ path: 'Lab/Glovebox.md' }).hint, /neither was given/);
});

test('recent notes and status', () => {
  const v = vault();
  const brain = new Brain({ index: v.index, notes: v.notes, arms: 'Lab, Atlas' });
  const recent = brain.recent({ limit: 3 });
  assert.equal(recent.notes.length, 3);
  assert.ok(recent.notes[0].last_changed >= recent.notes[1].last_changed);
  assert.ok(brain.recent({ since: '2026-11-01' }).notes.every(n => n.last_changed >= '2026-11-01'));
  const s = brain.status();
  assert.deepEqual(s.shared_arms.map(a => a.arm), ['Atlas', 'Lab']);
  assert.equal(s.other_arms, 6);
  assert.equal(s.full_text, true);
  assert.equal(s.inbox, false);
  const none = new Brain({ index: v.index }).status();
  assert.deepEqual([none.shared_arms.length, none.notes], [0, 0]);
  assert.match(none.note, /No part/);
});

test('proposed notes wait in the inbox, never in the notes; secrets are refused', () => {
  const v = vault();
  const inbox = join(v.dir, 'Inbox');
  assert.throws(() => new Brain({ index: v.index, notes: v.notes, inbox: join(v.notes, 'Inbox') }), /outside the notes folder/);
  const brain = new Brain({ index: v.index, notes: v.notes, arms: 'Lab', inbox, client: 'codex' });
  const ok = brain.propose({ text: 'The glovebox needs new gloves before the next purge.', title: 'Glovebox gloves' }, new Date(2026, 11, 4, 21, 30));
  assert.equal(ok.ok, true);
  const files = readdirSync(inbox);
  assert.deepEqual(files, ['2026-12-04 Glovebox gloves.md']);
  const note = readFileSync(join(inbox, files[0]), 'utf8');
  assert.match(note, /^title: "Glovebox gloves"$/m);
  assert.match(note, /^created: 2026-12-04T21:30:00[+-]\d{2}:\d{2}$/m);
  assert.match(note, /^source: codex$/m);
  assert.match(note, /^status: proposed$/m);
  assert.match(note, /^proposal_id: [0-9a-f]{32}$/m);
  assert.match(note, /\n---\n\nThe glovebox needs new gloves/);
  // the same title again gets its own file
  brain.propose({ text: 'Second note, same title.', title: 'Glovebox gloves' }, new Date(2026, 11, 4, 22, 0));
  assert.equal(readdirSync(inbox).length, 2);
  assert.match(brain.propose({ text: 'The wifi password: hunter2' }).error, /secrets/);
  assert.match(brain.propose({ text: 'key sk-abcdefghijklmnopqrstuvwxyz' }).error, /secrets/);
  assert.match(brain.propose({ text: '   ' }).error, /nothing to note/);
  assert.match(brain.propose({ text: 'x'.repeat(20_001) }).error, /too long/);
  assert.match(new Brain({ index: v.index, arms: '*' }).propose({ text: 'hello' }).error, /switched off/);
  assert.equal(readdirSync(v.notes).includes('Inbox'), false);
});

test('a rebuilt index is picked up without restarting', () => {
  const v = vault();
  const brain = new Brain({ index: v.index, notes: v.notes, arms: '*' });
  assert.equal(brain.search({ query: 'zeppelin' }).matches, 0);
  writeFileSync(join(v.notes, 'Ideas', 'Airship.md'), '# Airship\nA zeppelin moored over the lab.\n');
  build(v.notes, v.dir);
  const later = new Date(Date.now() + 5000);
  utimesSync(v.index, later, later);
  assert.equal(brain.search({ query: 'zeppelin' }).results[0].note, 'Airship');
});

test('the command line: text for people, JSON for scripts, and the same sharing rules', () => {
  const v = vault();
  const cli = (...args) => spawnSync(process.execPath, [join(root, 'scripts/brain.mjs'), ...args, '--index', v.index, '--notes', v.notes], { encoding: 'utf8' });
  const text = cli('search', 'five cycles', '--arms', 'Lab');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^\d+ of \d+ matching passages for "five cycles":/);
  assert.match(text.stdout, /Lab\/Purge Log\.md · section 1/);
  const json = JSON.parse(cli('read', 'Lab/Purge Log.md', '--section', '0', '--arms', 'Lab', '--json').stdout);
  assert.equal(json.section.heading, 'First purge');
  const refused = cli('search', 'savings', '--arm', 'Money', '--arms', 'Lab');
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /isn't shared/);
  const status = cli('status', '--arms', 'Lab');
  assert.match(status.stdout, /Shared: Lab \(8\); 7 other arm\(s\) not shared\./);
});

test('the skills are valid Agent Skills: a name that matches the folder, a short description', () => {
  for (const dir of [join(root, 'skills/second-brain')]) {
    const text = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const front = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
    assert.ok(front, `${dir} has front matter`);
    const name = front.match(/^name: (.+)$/m)?.[1], description = front.match(/^description: (.+)$/m)?.[1];
    assert.equal(name, dir.split(/[\\/]/).pop());
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64);
    assert.ok(description && description.length <= 1024, `${name}: description of ${description?.length} characters`);
    assert.doesNotMatch(description, /[<>]/);
    assert.ok(text.split('\n').length < 500);
  }
});
