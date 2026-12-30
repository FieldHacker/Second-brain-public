import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { syncNotion, drawingFile, canonicalCourse, isSchoolItem, schoolYearOf, isClassNotePath, classNoteBlocks, markdownToNotionBlocks, notionBlocksToMarkdown, noteHashOf, myNotesVaultPath } from '../scripts/notion-sync.mjs';
import { run as runUpcoming } from '../scripts/upcoming.mjs';
import { loadStore, saveStore } from '../scripts/upcoming-core.mjs';

process.env.TZ = 'America/New_York';   // a time typed in Notion is read as this computer's own clock
const TOKEN = 'secret-test-token-do-not-log';
const PARENT_PAGE_ID = '11111111-1111-1111-1111-111111111111';
const BOT_USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_USER_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const NOW = new Date(2026, 11, 29, 12, 0);

function makeUuid(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'notion-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vault = join(dir, 'notes');
  const pipeline = join(dir, '.pipeline');
  const configPath = join(pipeline, 'notion-export', 'config.json');
  const statePath = join(pipeline, 'notion-export', 'state.json');
  const upcomingPath = join(pipeline, 'upcoming.json');
  mkdirSync(vault, { recursive: true });
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ token: TOKEN, parentPageId: PARENT_PAGE_ID }));
  return { dir, vault, pipeline, configPath, statePath, upcomingPath };
}

// In-memory fake Notion server simulating databases, pages, blocks, last_edited_by, children ordering with `after`, and queries.
function createFakeNotion({ botUserId = BOT_USER_ID, userUserId = USER_USER_ID, hook } = {}) {
  let seq = 1;
  const databases = new Map(); // dbId -> { id, title, parentPageId, properties }
  const pages = new Map();     // pageId -> { id, dbId, url, properties }
  const blockMap = new Map();  // blockId -> block object (with _parentId)
  const children = new Map();  // parentId -> [blockId, ...]
  const calls = [];

  const nextId = () => makeUuid(seq++);

  function cloneBlock(b, parentId, editorId) {
    const id = nextId();
    const copy = structuredClone(b);
    const typeData = copy[copy.type];
    const nested = Array.isArray(copy.children)
      ? copy.children
      : (typeData && Array.isArray(typeData.children) ? typeData.children : null);
    delete copy.children;
    if (typeData && Array.isArray(typeData.children)) delete typeData.children;
    const stored = {
      ...copy,
      id,
      _parentId: parentId,
      has_children: Boolean(nested && nested.length > 0),
      last_edited_by: { object: 'user', id: editorId },
    };
    blockMap.set(id, stored);
    if (!children.has(id)) children.set(id, []);
    if (nested) {
      for (const kid of nested) {
        const kidObj = cloneBlock(kid, id, editorId);
        children.get(id).push(kidObj.id);
      }
    }
    return stored;
  }

  function addUserBlock(pageOrParentId, block, { editorId = userUserId, index = null } = {}) {
    if (!children.has(pageOrParentId)) children.set(pageOrParentId, []);
    const stored = cloneBlock(block, pageOrParentId, editorId);
    const list = children.get(pageOrParentId);
    if (index === null || index >= list.length) list.push(stored.id);
    else list.splice(index, 0, stored.id);
    const parent = blockMap.get(pageOrParentId);
    if (parent) parent.has_children = true;
    return stored;
  }

  function editBlockByUser(blockId, newContent, editorId = userUserId) {
    const b = blockMap.get(blockId);
    assert.ok(b, `Block ${blockId} not found`);
    b.last_edited_by = { object: 'user', id: editorId };
    if (b.type === 'paragraph') b.paragraph.rich_text = [{ type: 'text', text: { content: newContent }, plain_text: newContent }];
  }

  function plainOfRich(rt = []) {
    return (Array.isArray(rt) ? rt : []).map(x => x?.text?.content ?? x?.plain_text ?? '').join('');
  }

  function pageMatchesFilter(page, filter) {
    if (!filter) return true;
    const prop = page.properties?.[filter.property];
    if (filter.rich_text?.equals !== undefined) {
      return plainOfRich(prop?.rich_text) === filter.rich_text.equals;
    }
    if (filter.checkbox?.equals !== undefined) {
      return Boolean(prop?.checkbox) === filter.checkbox.equals;
    }
    return true;
  }

  function response(status, data, headers = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: k => headers[k.toLowerCase()] ?? headers[k] ?? null },
      json: async () => structuredClone(data),
      text: async () => JSON.stringify(data),
    };
  }

  async function fetchImpl(url, init = {}) {
    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname.replace(/^\/v1/, '');
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body instanceof FormData ? init.body : init.body ? JSON.parse(init.body) : undefined;
    const call = { url, path, method, headers: init.headers || {}, body, query: parsedUrl.searchParams };
    calls.push(call);

    if (hook) {
      const override = await hook(call);
      if (override) return override;
    }

    assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(call.headers['Notion-Version'], '2022-06-28');

    if (path === '/users/me' && method === 'GET') {
      return response(200, { object: 'user', id: botUserId, type: 'bot' });
    }

    if (path === '/file_uploads' && method === 'POST') return response(200, { id: nextId(), status: 'pending' });
    if (/^\/file_uploads\/[^/]+\/send$/.test(path)) return response(200, { status: 'uploaded' });

    if (path === '/databases' && method === 'POST') {
      const id = nextId();
      const title = plainOfRich(body.title);
      databases.set(id, { id, title, parentPageId: body.parent?.page_id, properties: body.properties });
      const dbBlock = {
        object: 'block',
        id,
        type: 'child_database',
        child_database: { title },
        has_children: false,
        last_edited_by: { object: 'user', id: botUserId },
      };
      blockMap.set(id, dbBlock);
      const pId = body.parent?.page_id;
      if (!children.has(pId)) children.set(pId, []);
      children.get(pId).push(id);
      return response(200, { id, object: 'database', title: body.title, properties: body.properties });
    }

    const queryMatch = /^\/databases\/([^/]+)\/query$/.exec(path);
    if (queryMatch && method === 'POST') {
      const dbId = queryMatch[1];
      const matches = [...pages.values()].filter(p => p.dbId === dbId && pageMatchesFilter(p, body?.filter));
      return response(200, { object: 'list', results: matches, has_more: false, next_cursor: null });
    }

    if (path === '/pages' && method === 'POST') {
      const id = nextId();
      const urlStr = `https://www.notion.so/${id.replaceAll('-', '')}`;
      const page = { id, dbId: body.parent?.database_id, url: urlStr, properties: structuredClone(body.properties || {}) };
      pages.set(id, page);
      children.set(id, []);
      return response(200, page);
    }

    const pageMatch = /^\/pages\/([^/]+)$/.exec(path);
    if (pageMatch && method === 'PATCH') {
      const page = pages.get(pageMatch[1]);
      if (!page) return response(404, { message: 'Page not found' });
      Object.assign(page.properties, structuredClone(body.properties || {}));
      return response(200, page);
    }

    const childrenMatch = /^\/blocks\/([^/]+)\/children$/.exec(path);
    if (childrenMatch && method === 'GET') {
      const parentId = childrenMatch[1];
      const list = (children.get(parentId) || []).map(id => blockMap.get(id)).filter(Boolean);
      const pageSize = Number(parsedUrl.searchParams.get('page_size') || 100);
      const start = parsedUrl.searchParams.get('start_cursor') ? Number(parsedUrl.searchParams.get('start_cursor')) : 0;
      const slice = list.slice(start, start + pageSize);
      const hasMore = start + pageSize < list.length;
      return response(200, { object: 'list', results: slice, has_more: hasMore, next_cursor: hasMore ? String(start + pageSize) : null });
    }

    if (childrenMatch && method === 'PATCH') {
      const parentId = childrenMatch[1];
      if (!children.has(parentId)) children.set(parentId, []);
      const list = children.get(parentId);
      const created = (body.children || []).map(b => cloneBlock(b, parentId, botUserId));
      const newIds = created.map(b => b.id);
      if (body.after) {
        const idx = list.indexOf(body.after);
        if (idx >= 0) list.splice(idx + 1, 0, ...newIds);
        else list.push(...newIds);
      } else {
        list.push(...newIds);
      }
      return response(200, { object: 'list', results: created });
    }

    const blockDelMatch = /^\/blocks\/([^/]+)$/.exec(path);
    if (blockDelMatch && method === 'DELETE') {
      const id = blockDelMatch[1];
      const b = blockMap.get(id);
      if (!b) return response(404, { message: 'Block not found' });
      const list = children.get(b._parentId) || [];
      const idx = list.indexOf(id);
      if (idx >= 0) list.splice(idx, 1);
      blockMap.delete(id);
      return response(200, { ...b, archived: true });
    }

    return response(404, { message: `Unhandled ${method} ${path}` });
  }

  return {
    fetchImpl,
    databases,
    pages,
    blockMap,
    children,
    calls,
    addUserBlock,
    editBlockByUser,
    pageBlocks: pageId => (children.get(pageId) || []).map(id => blockMap.get(id)).filter(Boolean),
    blockText: b => plainOfRich(b?.[b.type]?.rich_text || []),
  };
}

function guideMarkdown({ title = 'Unit 2 study guide', course = 'AP Physics', unit = 'Unit 2', body }) {
  return [
    '---',
    `title: ${JSON.stringify(title)}`,
    'source: unit-guide',
    'type: study-guide',
    `course: ${JSON.stringify(course)}`,
    `unit: ${JSON.stringify(unit)}`,
    'updated: 2026-12-29',
    '---',
    body,
  ].join('\n');
}

function writeGuide(vault, rel, md) {
  const full = join(vault, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, md, 'utf8');
  return full;
}

test('missing config, absent token and blank token skip with no network and no vault reads', async t => {
  const f = fixture(t);
  const fetchImpl = () => { assert.fail('must not call fetch when no token'); };
  for (const cfg of [null, {}, { token: '' }, { token: '   ', parentPageId: PARENT_PAGE_ID }]) {
    if (cfg === null) rmSync(f.configPath, { force: true });
    else writeFileSync(f.configPath, JSON.stringify(cfg));
    const res = await syncNotion({ configPath: f.configPath, vault: join(f.dir, 'nonexistent-vault'), fetchImpl, minIntervalMs: 0 });
    assert.equal(res.disabled, true);
  }
  assert.equal(existsSync(f.statePath), false);
});

test('creates Study guides and Due databases once, remembers IDs, and rediscovers if state is lost', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  writeGuide(f.vault, 'School/Science/2026-27/AP Physics/Study guides/Unit 2 - Study guide.md', guideMarkdown({ body: '# Unit 2\n\nHello.\n' }));
  writeGuide(f.vault, 'ordinary.md', '# Not a guide\nsource: unit-guide\n');
  writeGuide(f.vault, 'canvas.md', '---\nsource: canvas-file\n---\nTeacher file.\n');

  const res1 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res1.guidesCreated, 1);
  assert.equal(notion.databases.size, 3);
  const dbTitles = [...notion.databases.values()].map(d => d.title).sort();
  assert.deepEqual(dbTitles, ['Class notes', 'Due', 'Study guides']);

  const guidesDb = [...notion.databases.values()].find(d => d.title === 'Study guides');
  const dueDb = [...notion.databases.values()].find(d => d.title === 'Due');
  const classNotesDb = [...notion.databases.values()].find(d => d.title === 'Class notes');
  assert.deepEqual(Object.keys(guidesDb.properties).sort(), ['Course', 'Name', 'Sync key', 'Unit', 'Updated']);
  assert.deepEqual(Object.keys(dueDb.properties).sort(), ['Course', 'Done', 'Due date', 'Name', 'Sync key']);
  assert.deepEqual(Object.keys(classNotesDb.properties).sort(), ['Course', 'Kind', 'Name', 'Sync key', 'Unit', 'Updated']);
  assert.deepEqual(classNotesDb.properties.Kind.select.options.map(o => o.name), ['Notes', 'Lecture']);

  const saved = JSON.parse(readFileSync(f.statePath, 'utf8'));
  assert.equal(saved.guidesDbId, guidesDb.id);
  assert.equal(saved.dueDbId, dueDb.id);
  assert.equal(saved.classNotesDbId, classNotesDb.id);
  assert.ok(!readFileSync(f.statePath, 'utf8').includes(TOKEN));

  // Second run reuses stored DB IDs and skips unchanged guide (no second page, no duplicate DB).
  const res2 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res2.guidesCreated, 0);
  assert.equal(res2.guidesSkipped, 1);
  assert.equal(notion.databases.size, 3);
  assert.equal(notion.pages.size, 1);

  // Losing state.json rediscovers all three databases and the existing guide page via Sync key.
  rmSync(f.statePath);
  const res3 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(notion.databases.size, 3);
  assert.equal(notion.pages.size, 1, 'must never create a second page when state is lost');
  assert.equal(res3.guidesCreated, 0);
  assert.equal(res3.guidesUpdated, 1);
});

test('renders guide markdown natively: callout, lists, table, mermaid, equations, Answer/flashcard/quiz toggles, study-site links', () => {
  const md = [
    '# Unit 2 study guide',
    '',
    '## Big picture',
    '',
    'Newton linked net force to acceleration via $F = ma$.',
    '',
    '## Core ideas',
    '',
    '- First bullet',
    '- Second bullet',
    '',
    '1. Step one',
    '2. Step two',
    '',
    '$$',
    'a = \\frac{F_{\\text{net}}}{m}',
    '$$',
    '',
    '```mermaid',
    'flowchart TD',
    '  n1["Force"] --> n2["Acceleration"]',
    '```',
    '',
    '> **Watch out:** Mass is not weight.',
    '',
    '![Free body diagram](images/fbd.png)',
    '',
    '| Quantity | Unit |',
    '| --- | --- |',
    '| Force | N |',
    '| Mass | kg |',
    '',
    '### Forces section',
    '',
    '#### Explore: Newton second law',
    '',
    '*Formula:* `a = F / m`',
    '',
    '- **F** = 10 N (from 0 to 50, step 1): net force',
    '',
    '#### Check yourself',
    '',
    '1. What is the unit of force?',
    '   - [ ] Joule',
    '   - [x] Newton',
    '',
    '   *Why:* Force is measured in newtons (N).',
    '',
    '## Step through: Action potential',
    '',
    '*Measure: mV*',
    '',
    '1. **Rest** (-70): Resting potential.',
    '2. **Spike** (30): Depolarization.',
    '',
    '## Practice questions',
    '',
    '1. Define inertia.',
    '   *Answer:* Resistance to a change in velocity.',
    '',
    '## Flashcards',
    '',
    'Force::A push or pull on an object.',
    'Mass::Measure of inertia.',
    '',
    '## Quiz yourself',
    '',
    'Click an answer: it shows whether you were right and why, and keeps score.',
    '',
    '1. If mass doubles and force stays constant, acceleration is:',
    '   - [ ] Doubled',
    '   - [x] Halved',
    '',
    '   *Why:* Because a = F / m.',
  ].join('\n');

  const blocks = markdownToNotionBlocks(md, { studySiteUrl: 'https://study.example/brain' });
  const types = blocks.map(b => b.type);

  assert.ok(types.includes('heading_1'));
  assert.ok(types.includes('heading_2'));
  assert.ok(types.includes('heading_3'));
  assert.ok(types.includes('bulleted_list_item'));
  assert.ok(types.includes('numbered_list_item'));

  // Overview callout with inline equation
  const callout = blocks.find(b => b.type === 'callout' && b.callout.color === 'blue_background');
  assert.ok(callout, 'Big picture should be a callout');
  assert.ok(callout.callout.rich_text.some(r => r.type === 'equation' && r.equation.expression === 'F = ma'));

  // Watch out callout
  const warnCallout = blocks.find(b => b.type === 'callout' && b.callout.color === 'yellow_background');
  assert.ok(warnCallout, 'Watch out blockquote should be a callout');

  // Display equation block
  const eq = blocks.find(b => b.type === 'equation');
  assert.equal(eq?.equation.expression, 'a = \\frac{F_{\\text{net}}}{m}');

  // Mermaid code block
  const mermaid = blocks.find(b => b.type === 'code' && b.code.language === 'mermaid');
  assert.ok(mermaid);
  assert.match(mermaid.code.rich_text[0].text.content, /flowchart TD/);

  // Table block
  const table = blocks.find(b => b.type === 'table');
  assert.equal(table?.table.table_width, 2);
  assert.equal(table?.table.children.length, 3);

  // Study site short lines for interactive parts & local image
  const allParagraphText = blocks.filter(b => b.type === 'paragraph').map(b => b.paragraph.rich_text.map(r => r.text?.content || '').join('')).join('\n');
  assert.match(allParagraphText, /Interactive formula explorer "Newton second law"/);
  assert.match(allParagraphText, /Picture "Free body diagram"/);
  assert.match(allParagraphText, /https:\/\/study\.example\/brain/);
  assert.match(allParagraphText, /Scored quiz/);
  // The explorer's body is replaced by the link; a step-through keeps its steps, so it reads without the study site.
  assert.doesNotMatch(allParagraphText, /Formula:/);
  assert.ok(blocks.some(b => b.type === 'numbered_list_item' && /Rest \(-70\): Resting potential/.test(b.numbered_list_item.rich_text.map(r => r.text?.content || '').join(''))));

  // Toggles: Practice *Answer:*, 2 flashcards, 2 quiz Show answer toggles.
  const toggles = blocks.filter(b => b.type === 'toggle');
  assert.ok(toggles.length >= 5, `expected at least 5 toggles, got ${toggles.length}`);

  const inertiaToggle = toggles.find(t => t.toggle.rich_text.map(r => r.text?.content || '').join('').includes('Define inertia'));
  assert.ok(inertiaToggle, '*Answer:* question should become a toggle');
  assert.match(inertiaToggle.toggle.children[0].paragraph.rich_text.map(r => r.text?.content || '').join(''), /Resistance to a change in velocity/);

  const forceCard = toggles.find(t => t.toggle.rich_text.map(r => r.text?.content || '').join('') === 'Force');
  assert.ok(forceCard, 'flashcard should become a toggle');
  assert.match(forceCard.toggle.children[0].paragraph.rich_text.map(r => r.text?.content || '').join(''), /push or pull/);

  const quizToggles = toggles.filter(t => t.toggle.rich_text.map(r => r.text?.content || '').join('') === 'Show answer');
  assert.equal(quizToggles.length, 2, 'both Check yourself and Quiz yourself should have Show answer toggles');
  assert.match(quizToggles[0].toggle.children[0].paragraph.rich_text.map(r => r.text?.content || '').join(''), /Newton/);
  assert.match(quizToggles[1].toggle.children[0].paragraph.rich_text.map(r => r.text?.content || '').join(''), /Halved/);

  // Quiz choices outside the toggle must NOT leak [x] or the answer marker.
  const quizBullets = blocks.filter(b => b.type === 'bulleted_list_item').map(b => b.bulleted_list_item.rich_text.map(r => r.text?.content || '').join(''));
  assert.ok(quizBullets.some(t => t === 'B. Newton'));
  assert.ok(quizBullets.some(t => t === 'B. Halved'));
  assert.ok(quizBullets.every(t => !/\[x\]/i.test(t)));
});

test('on update, deletes only untouched sync-created blocks; the user edits, additions and My notes survive', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const rel = 'School/Science/2026-27/AP Physics/Study guides/Unit 2 - Study guide.md';
  writeGuide(f.vault, rel, guideMarkdown({ body: '# Unit 2\n\nParagraph A.\n\nParagraph B.\n' }));

  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  const pageId = [...notion.pages.keys()][0];
  const initial = notion.pageBlocks(pageId);
  assert.equal(initial.at(-1).type, 'heading_2');
  assert.equal(notion.blockText(initial.at(-1)), 'My notes');

  const paraA = initial.find(b => notion.blockText(b) === 'Paragraph A.');
  const paraB = initial.find(b => notion.blockText(b) === 'Paragraph B.');
  const myNotesHeading = initial.at(-1);

  // The user edits Paragraph B (last_edited_by becomes USER_USER_ID).
  notion.editBlockByUser(paraB.id, 'Paragraph B (edited by the user)');
  // The user adds a block BEFORE "My notes" (not created by sync).
  const userTop = notion.addUserBlock(pageId, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'the user reminder above' } }] } }, { index: initial.length - 1 });
  // The user adds notes AFTER "My notes".
  const userNote = notion.addUserBlock(pageId, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'My study takeaway' } }] } });

  // Update the guide in Second Brain.
  writeGuide(f.vault, rel, guideMarkdown({ body: '# Unit 2\n\nParagraph C (new).\n' }));
  const res2 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res2.guidesUpdated, 1);

  const after = notion.pageBlocks(pageId);
  const texts = after.map(b => notion.blockText(b));
  assert.ok(!texts.includes('Paragraph A.'), 'untouched sync-created block must be deleted');
  assert.ok(texts.includes('Paragraph B (edited by the user)'), 'sync block edited by the user must survive');
  assert.ok(texts.includes('the user reminder above'), 'block added by the user above My notes must survive');
  assert.ok(texts.includes('Paragraph C (new).'), 'new guide content must be inserted');
  assert.ok(texts.includes('My notes'), 'My notes heading must survive');
  assert.ok(texts.includes('My study takeaway'), 'the user note under My notes must survive');

  // Verify ordering: My notes heading and the user's note remain at the end, after the new guide content.
  const newIdx = texts.indexOf('Paragraph C (new).');
  const myIdx = after.findIndex(b => b.id === myNotesHeading.id);
  const noteIdx = after.findIndex(b => b.id === userNote.id);
  assert.ok(newIdx < myIdx, 'new content must be placed before My notes');
  assert.ok(myIdx < noteIdx, 'the user notes must remain under My notes');
  assert.ok(after.some(b => b.id === userTop.id));
});

test('a synced toggle with something the user typed inside it survives an update', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const rel = 'School/Science/2026-27/AP Physics/Study guides/Unit 3 - Study guide.md';
  writeGuide(f.vault, rel, guideMarkdown({ body: '# Unit 3\n\n- What is work? *Answer:* Force times distance.\n' }));
  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  const pageId = [...notion.pages.keys()][0];
  const toggle = notion.pageBlocks(pageId).find(b => b.type === 'toggle');
  notion.addUserBlock(toggle.id, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'my own answer' } }] } });

  writeGuide(f.vault, rel, guideMarkdown({ body: '# Unit 3\n\nNew text.\n' }));
  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.ok(notion.pageBlocks(pageId).some(b => b.id === toggle.id), 'toggle holding the user writing must survive');
});

test('Due dates privacy filter allows only school work and never sends texts, health, family or personal items', () => {
  // Allowed
  assert.equal(isSchoolItem({ id: 'canvas-1', title: 'Lab 1', date: '2026-12-30', via: 'canvas', course: 'Intro Anatomy' }), true);
  assert.equal(isSchoolItem({ id: 'canvas-2', title: 'Personal Narrative Essay', date: '2026-12-30', via: 'canvas', course: '' }), true);
  assert.equal(isSchoolItem({ id: 'note-1', title: 'Calc quiz', date: '2026-12-30', via: 'notes', course: 'AP Calculus BC', source: '[[School/Math/2026-27/AP Calculus BC/Lecture]]' }), true);
  assert.equal(isSchoolItem({ id: 'gpt-1', title: 'Read ch 4', date: '2026-12-30', via: 'chatgpt', course: 'AP Physics' }), true);

  // Blocked: no course and not canvas
  assert.equal(isSchoolItem({ id: 'p-1', title: 'Buy groceries', date: '2026-12-30', via: 'chatgpt', course: '' }), false);
  assert.equal(isSchoolItem({ id: 'p-2', title: 'Call grandma', date: '2026-12-30', via: 'notes', course: '' }), false);

  // Blocked: private via even if course is accidentally set
  for (const via of ['texts', 'text', 'sms', 'imessage', 'messages', 'health', 'family', 'personal', 'checkin', 'check-in', 'canvas-signin']) {
    assert.equal(isSchoolItem({ id: `x-${via}`, title: 'Private thing', date: '2026-12-30', via, course: 'Some Course' }), false, `via=${via} must be blocked`);
  }

  // Blocked: private source folder even if course is set
  for (const source of ['[[Health/Check-in 2026-12-28]]', '[[Family/Dinner]]', '[[Personal/Dentist]]', '[[Texts/Mom]]', '[[Messages/Dad]]']) {
    assert.equal(isSchoolItem({ id: `src-${source}`, title: 'Item', date: '2026-12-30', via: 'notes', course: 'Health', source }), false, `source=${source} must be blocked`);
  }

  // Blocked: signin/checkin reminder IDs
  assert.equal(isSchoolItem({ id: 'canvas-signin-1', title: 'Sign in', date: '2026-12-30', via: 'canvas', course: 'Anatomy' }), false);
  assert.equal(isSchoolItem({ id: 'checkin-2026-12-28', title: 'Check-in', date: '2026-12-30', via: 'health', course: 'Health' }), false);
});

test('Due dates sync one row per id, pull Done ticks back to Second Brain, and never untick', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  saveStore(f.upcomingPath, {
    version: 1,
    items: [
      { id: 'canvas-10', title: 'Problem Set 4', kind: 'due', date: '2026-12-30', course: 'AP Physics', via: 'canvas', done: false },
      { id: 'canvas-11', title: 'Submitted Lab', kind: 'due', date: '2026-12-29', course: 'AP Physics', via: 'canvas', done: true },
      { id: 'note-calc', title: 'Calc HW 8', kind: 'due', date: '2026-12-31', course: 'AP Calculus BC', via: 'notes', done: false },
      { id: 'txt-1', title: 'Dentist from texts', kind: 'event', date: '2026-12-30', course: '', via: 'texts', done: false },
      { id: 'fam-1', title: 'Family dinner', kind: 'event', date: '2026-12-30', course: 'Family', via: 'family', done: false },
      { id: 'hlth-1', title: 'Doctor appt', kind: 'event', date: '2026-12-30', course: 'Health', via: 'health', done: false },
      { id: 'pers-1', title: 'Haircut', kind: 'task', date: '2026-12-30', course: '', via: 'chatgpt', done: false },
    ],
  });

  const res1 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res1.dueCreated, 3);
  assert.equal(res1.dueFilteredOut, 4);

  const dueDb = [...notion.databases.values()].find(d => d.title === 'Due');
  const duePages = [...notion.pages.values()].filter(p => p.dbId === dueDb.id);
  const titles = duePages.map(p => p.properties.Name.title[0].text.content).sort();
  assert.deepEqual(titles, ['Calc HW 8', 'Problem Set 4', 'Submitted Lab']);

  // The user ticks "Problem Set 4" Done in Notion, and unticks "Submitted Lab" in Notion.
  const ps4 = duePages.find(p => p.properties['Sync key'].rich_text[0].text.content === 'canvas-10');
  const lab = duePages.find(p => p.properties['Sync key'].rich_text[0].text.content === 'canvas-11');
  ps4.properties.Done.checkbox = true;
  lab.properties.Done.checkbox = false;

  const res2 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res2.dueMarkedDone, 1);

  const store = loadStore(f.upcomingPath);
  assert.equal(store.items.find(i => i.id === 'canvas-10').done, true, 'Notion Done tick must mark Second Brain done');
  assert.ok(store.items.find(i => i.id === 'canvas-10').ticked_at, 'uses markItemDone path');
  assert.equal(store.items.find(i => i.id === 'canvas-11').done, true, 'must never untick Second Brain');

  // Also ensure Done in Second Brain isn't left false if we force a date update in Second Brain.
  const store2 = loadStore(f.upcomingPath);
  store2.items.find(i => i.id === 'canvas-11').date = '2027-01-02';
  saveStore(f.upcomingPath, store2);
  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(lab.properties.Done.checkbox, true, 'Second Brain done=true overwrites false in Notion');
  assert.equal(duePages.length, 3, 'updated in place, no duplicate rows');
});

test('My notes under heading save to course Notion notes folder with source: notion, url, and import_hash protection', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const rel = 'School/Science/2026-27/Intro Anatomy/Study guides/Unit 4 - Study guide.md';
  writeGuide(f.vault, rel, guideMarkdown({ title: 'Unit 4 study guide', course: 'Intro Anatomy', unit: 'Unit 4', body: '# Unit 4\n\nOverview.\n' }));

  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  const pageId = [...notion.pages.keys()][0];
  const pageUrl = notion.pages.get(pageId).url;

  const myHeading = notion.pageBlocks(pageId).at(-1);
  assert.equal(notion.blockText(myHeading), 'My notes');
  notion.addUserBlock(pageId, { type: 'bulleted_list_item', bulleted_list_item: { rich_text: [{ type: 'text', text: { content: 'Review cranial nerves' } }], children: [
    { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Especially Vagus (X)' } }] } },
  ] } });

  const res2 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res2.notesSaved, 1);

  const { rel: noteRel, full: noteFull } = myNotesVaultPath(f.vault, rel);
  assert.equal(noteRel, 'School/Science/2026-27/Intro Anatomy/Notion notes/Unit 4 - Study guide - My notes.md');
  const noteText = readFileSync(noteFull, 'utf8');
  assert.match(noteText, /^source: notion$/m);
  assert.ok(noteText.includes(pageUrl));
  assert.match(noteText, /^import_hash: [0-9a-f]{16}$/m);
  assert.match(noteText, /- Review cranial nerves/);
  assert.match(noteText, /Especially Vagus \(X\)/);
  assert.equal(noteHashOf(noteText), /^import_hash: (\w+)$/m.exec(noteText)[1]);

  // Re-running unchanged skips rewriting.
  const res3 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res3.notesSaved, 0);
  assert.equal(res3.notesKept, 0);

  // Updating in Notion updates the PC copy while import_hash still matches.
  notion.addUserBlock(pageId, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Added in Notion later' } }] } });
  const res4 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res4.notesSaved, 1);
  assert.match(readFileSync(noteFull, 'utf8'), /Added in Notion later/);

  // The user edits the PC copy -> import_hash no longer matches -> kept, never overwritten!
  writeFileSync(noteFull, `${readFileSync(noteFull, 'utf8')}\nMy PC edit.\n`, 'utf8');
  notion.addUserBlock(pageId, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Another Notion edit' } }] } });
  const res5 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res5.notesSaved, 0);
  assert.equal(res5.notesKept, 1);
  const kept = readFileSync(noteFull, 'utf8');
  assert.match(kept, /My PC edit\./);
  assert.doesNotMatch(kept, /Another Notion edit/);
});

test('notionBlocksToMarkdown converts common block types cleanly', () => {
  const md = notionBlocksToMarkdown([
    { type: 'heading_2', heading_2: { rich_text: [{ type: 'text', text: { content: 'Summary' } }] } },
    { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Key' }, annotations: { bold: true } }, { type: 'text', text: { content: ' point ' } }, { type: 'equation', equation: { expression: 'x^2' } }] } },
    { type: 'to_do', to_do: { checked: true, rich_text: [{ type: 'text', text: { content: 'Practice' } }] } },
    { type: 'code', code: { language: 'mermaid', rich_text: [{ type: 'text', text: { content: 'flowchart LR\n  a --> b' } }] } },
    { type: 'equation', equation: { expression: 'E=mc^2' } },
  ]);
  assert.match(md, /## Summary/);
  assert.match(md, /\*\*Key\*\* point \$x\^2\$/);
  assert.match(md, /- \[x\] Practice/);
  assert.match(md, /```mermaid/);
  assert.match(md, /\$\$\nE=mc\^2\n\$\$/);
});

test('rate limits under 3 req/s and honors Retry-After on HTTP 429', async t => {
  const f = fixture(t);
  let clock = 0;
  const sleeps = [];
  let saw429 = false;

  const notion = createFakeNotion({
    hook: call => {
      if (call.method === 'POST' && call.path === '/databases' && !saw429) {
        saw429 = true;
        return {
          ok: false,
          status: 429,
          headers: { get: k => (k.toLowerCase() === 'retry-after' ? '2' : null) },
          text: async () => JSON.stringify({ message: 'rate_limited' }),
        };
      }
      return null;
    },
  });

  await syncNotion({
    ...f,
    fetchImpl: notion.fetchImpl,
    now: NOW,
    minIntervalMs: 350,
    nowFn: () => clock,
    sleepFn: async ms => { sleeps.push(ms); clock += ms; },
  });

  assert.equal(saw429, true);
  assert.ok(sleeps.includes(2000), 'must honor Retry-After: 2 seconds');
  assert.ok(sleeps.every(ms => ms >= 350), 'must space requests to stay under 3 req/s');
});

test('respects 2000-char rich text, 100-block batch and 450KB payload limits with surrogate safety', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const longPara = `${'a'.repeat(1899)}😀${'b'.repeat(2500)}`;
  const manyLines = Array.from({ length: 110 }, (_, i) => `Line ${i + 1}`).join('\n\n');
  writeGuide(f.vault, 'Study guides/Large.md', guideMarkdown({ body: `${longPara}\n\n${manyLines}\n` }));

  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  const appends = notion.calls.filter(c => c.method === 'PATCH' && /^\/blocks\/[^/]+\/children$/.test(c.path));
  assert.ok(appends.length >= 3, '110+ blocks plus My notes must split across multiple batches');
  for (const call of appends) {
    assert.ok(call.body.children.length <= 100);
    assert.ok(Buffer.byteLength(JSON.stringify(call.body), 'utf8') <= 450_000);
    for (const block of call.body.children) {
      const rt = block[block.type]?.rich_text || [];
      for (const item of rt) {
        if (item.type === 'text') {
          assert.ok(item.text.content.length <= 1900);
          assert.ok(!/[\uD800-\uDBFF]$/.test(item.text.content), 'must not split surrogate pair');
        }
      }
    }
  }
});

test('Free-plan block limit returns one clear message and never leaks tokens, server bodies or note text', async t => {
  const f = fixture(t);
  const secretNote = 'SUPER_SECRET_NOTE_TEXT_123';
  writeGuide(f.vault, 'Study guides/Unit 1.md', guideMarkdown({ body: `# Unit 1\n\n${secretNote}\n` }));
  const notion = createFakeNotion({
    hook: call => {
      if (call.method === 'POST' && call.path === '/pages') {
        return {
          ok: false,
          status: 400,
          headers: { get: () => null },
          text: async () => `This workspace has used all of its free blocks. ${TOKEN} ${secretNote} RAW_SERVER_BODY_MARKER`,
        };
      }
      return null;
    },
  });

  await assert.rejects(
    syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 }),
    err => {
      assert.equal(err.code, 'FREE_BLOCK_LIMIT');
      assert.match(err.message, /free plan block limit/i);
      assert.ok(!err.message.includes(TOKEN));
      assert.ok(!err.message.includes(secretNote));
      assert.ok(!err.message.includes('RAW_SERVER_BODY_MARKER'));
      return true;
    },
  );
  // Must stop immediately after the Free-plan error rather than retrying.
  assert.equal(notion.calls.filter(c => c.method === 'POST' && c.path === '/pages').length, 1);

  // Generic transport errors also never leak token/message.
  await assert.rejects(
    syncNotion({ ...f, fetchImpl: async () => { throw new Error(`net fail ${TOKEN} ${secretNote}`); }, now: NOW, minIntervalMs: 0 }),
    err => !err.message.includes(TOKEN) && !err.message.includes(secretNote),
  );
});

test('CLI skips with exit 0 when no token and rejects bad arguments', t => {
  const f = fixture(t);
  writeFileSync(f.configPath, '{}');
  const out = execFileSync(process.execPath, ['scripts/notion-sync.mjs', '--config', f.configPath], { encoding: 'utf8' });
  assert.match(out, /skipped: no token/);
  assert.throws(() => execFileSync(process.execPath, ['scripts/notion-sync.mjs', '--config'], { encoding: 'utf8', stdio: 'pipe' }), /Usage:/);
});

test('upcoming.mjs runs Notion sync when token configured, honors --no-notion, and survives Notion failure', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const logs = [];
  saveStore(f.upcomingPath, {
    version: 1,
    items: [{ id: 'canvas-99', title: 'Lab Due', kind: 'due', date: '2026-12-30', course: 'AP Physics', via: 'canvas', done: false }],
  });

  // Runs when token is configured.
  const r1 = await runUpcoming(
    { vault: f.vault, store: f.upcomingPath, note: 'Upcoming.md', noAi: true, notionConfig: f.configPath },
    { now: NOW, log: m => logs.push(m), notion: { fetchImpl: notion.fetchImpl, minIntervalMs: 0 } },
  );
  assert.equal(r1.notion?.dueCreated, 1);

  // --no-notion skips Notion completely.
  let called = false;
  const r2 = await runUpcoming(
    { vault: f.vault, store: f.upcomingPath, note: 'Upcoming.md', noAi: true, noNotion: true, notionConfig: f.configPath },
    { now: NOW, log: m => logs.push(m), notion: { fetchImpl: () => { called = true; }, minIntervalMs: 0 } },
  );
  assert.equal(called, false);
  assert.equal(r2.notion, null);

  // Notion failure is logged and does NOT break upcoming.mjs.
  const failLogs = [];
  const r3 = await runUpcoming(
    { vault: f.vault, store: f.upcomingPath, note: 'Upcoming.md', noAi: true, notionConfig: f.configPath },
    { now: NOW, log: m => failLogs.push(m), notion: { fetchImpl: async () => ({ ok: false, status: 500, headers: { get: () => null }, text: async () => 'boom' }), minIntervalMs: 0 } },
  );
  assert.equal(r3.notion, null);
  assert.ok(failLogs.some(m => /Notion sync:.*HTTP 500/i.test(m)));
});

function classNoteMarkdown({ appleId, course = 'AP Physics', unit = '', source = 'apple-notes', tags = ['apple-notes'], updated = '2026-12-29', title = 'Kinematics', body = 'Velocity is dx/dt.' }) {
  return [
    '---',
    'created: 2026-12-28',
    `updated: ${updated}`,
    `source: ${source}`,
    ...(appleId !== undefined ? [`apple_id: ${JSON.stringify(appleId)}`] : []),
    `course: ${JSON.stringify(course)}`,
    ...(unit ? [`unit: ${JSON.stringify(unit)}`] : []),
    `tags: [${tags.join(', ')}]`,
    '---',
    `# ${title}`,
    '',
    body,
    '',
  ].join('\n');
}

test('Class notes scope filter allows only current-year School apple-notes and excludes other folders, past years, hubs and packs', async t => {
  assert.equal(schoolYearOf(new Date(2026, 6, 31)), '2025-26');
  assert.equal(schoolYearOf(new Date(2026, 7, 1)), '2026-27');
  assert.equal(schoolYearOf(NOW), '2026-27');
  assert.equal(isClassNotePath('School/Science/2026-27/AP Physics/Unit 2/Force.md', NOW), true);
  assert.equal(isClassNotePath('School/Science/2026-27/AP Physics/Overview.md', NOW), true);
  assert.equal(isClassNotePath('School/Science/2025-26/AP Biology/Old.md', NOW), false);
  assert.equal(isClassNotePath('Personal/Journal.md', NOW), false);
  assert.equal(isClassNotePath('School/Science/2026-27/NoteAtYearLevel.md', NOW), false);
  assert.equal(isClassNotePath('School/Science/2026-27/AP Physics/Notion notes/Force - My notes.md', NOW), false);

  const f = fixture(t);
  const notion = createFakeNotion();

  // Allowed
  writeGuide(f.vault, 'School/Science/2026-27/AP Physics/Unit 2/Force.md', classNoteMarkdown({ appleId: 'id-force', unit: 'Unit 2', title: 'Force' }));
  writeGuide(f.vault, 'School/Math/2026-27/AP Calculus BC/Taylor.md', classNoteMarkdown({ appleId: 'id-taylor', course: 'AP Calculus BC', title: 'Taylor Series' }));

  // Excluded: past year, other folders, hub notes, study packs, missing apple_id, wrong source
  writeGuide(f.vault, 'School/Science/2025-26/AP Biology/Cells.md', classNoteMarkdown({ appleId: 'id-old-year', course: 'AP Biology', title: 'Cells' }));
  writeGuide(f.vault, 'Personal/Private.md', classNoteMarkdown({ appleId: 'id-personal', course: '', title: 'Private' }));
  writeGuide(f.vault, 'Health/Check-in.md', classNoteMarkdown({ appleId: 'id-health', course: 'Health', title: 'Check-in' }));
  writeGuide(f.vault, 'Apple Notes/Misc.md', classNoteMarkdown({ appleId: 'id-misc', course: 'Misc', title: 'Misc' }));
  writeGuide(f.vault, 'School/Science/2026-27/AP Physics/AP Physics.md', classNoteMarkdown({ appleId: 'id-hub-src', source: 'apple-notes-hub', tags: ['hub', 'apple-notes'], title: 'AP Physics' }));
  writeGuide(f.vault, 'School/Science/2026-27/AP Physics/Unit 2/Unit 2 Hub.md', classNoteMarkdown({ appleId: 'id-hub-tag', source: 'apple-notes', tags: ['apple-notes', 'hub'], title: 'Unit 2 Hub' }));
  writeGuide(f.vault, 'School/Science/2026-27/AP Physics/Unit 2/Day 1 - Study pack.md', classNoteMarkdown({ appleId: 'id-pack', source: 'study-pack', tags: ['study-pack'], title: 'Study pack' }));
  writeGuide(f.vault, 'School/Science/2026-27/AP Physics/Unit 2/NoId.md', classNoteMarkdown({ appleId: undefined, title: 'No ID' }));

  const res = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res.classNotesCreated, 2);

  const classDb = [...notion.databases.values()].find(d => d.title === 'Class notes');
  const pages = [...notion.pages.values()].filter(p => p.dbId === classDb.id);
  assert.equal(pages.length, 2);
  const titles = pages.map(p => p.properties.Name.title[0].text.content).sort();
  assert.deepEqual(titles, ['Force', 'Taylor Series']);
  assert.ok(pages.every(p => p.properties.Kind.select.name === 'Notes'));

  // Disappearing or moving out of scope leaves the Notion page alone.
  rmSync(join(f.vault, 'School/Math/2026-27/AP Calculus BC/Taylor.md'));
  writeGuide(f.vault, 'Personal/MovedOut.md', classNoteMarkdown({ appleId: 'id-force', title: 'Moved Force' }));
  rmSync(join(f.vault, 'School/Science/2026-27/AP Physics/Unit 2/Force.md'));
  const res2 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res2.classNotesCreated, 0);
  assert.equal(res2.classNotesUpdated, 0);
  const afterPages = [...notion.pages.values()].filter(p => p.dbId === classDb.id);
  assert.equal(afterPages.length, 2, 'pages for removed or out-of-scope notes must be left alone');
});

test('Class notes rename or move keeps the same Notion page via apple_id, preserves the user edits and saves My notes', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const oldRel = 'School/Science/2026-27/AP Physics/Unit 1/Kinematics.md';
  writeGuide(f.vault, oldRel, classNoteMarkdown({ appleId: 'apple-id-42', unit: 'Unit 1', title: 'Kinematics', body: 'Old body text.' }));

  const res1 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res1.classNotesCreated, 1);
  const classDb = [...notion.databases.values()].find(d => d.title === 'Class notes');
  const pageId = [...notion.pages.values()].find(p => p.dbId === classDb.id).id;

  // The user edits a synced block and writes under My notes.
  const initial = notion.pageBlocks(pageId);
  const oldBlock = initial.find(b => notion.blockText(b) === 'Old body text.');
  notion.editBlockByUser(oldBlock.id, 'Old body text (the user edit)');
  notion.addUserBlock(pageId, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'My class question' } }] } });

  // Rename and move the note to a new unit and course while keeping the same apple_id.
  rmSync(join(f.vault, oldRel));
  const newRel = 'School/Science/2026-27/AP Physics/Unit 2/Kinematics Review.md';
  writeGuide(f.vault, newRel, classNoteMarkdown({ appleId: 'apple-id-42', unit: 'Unit 2', title: 'Kinematics Review', body: 'Updated body text.' }));

  const res2 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res2.classNotesCreated, 0);
  assert.equal(res2.classNotesUpdated, 1);
  assert.equal(res2.notesSaved, 1);

  const pages = [...notion.pages.values()].filter(p => p.dbId === classDb.id);
  assert.equal(pages.length, 1, 'rename/move must update the same page and never duplicate');
  assert.equal(pages[0].properties.Name.title[0].text.content, 'Kinematics Review');
  assert.equal(pages[0].properties.Unit.rich_text[0].text.content, 'Unit 2');

  const texts = notion.pageBlocks(pageId).map(b => notion.blockText(b));
  assert.ok(texts.includes('Old body text (the user edit)'), 'the user edit must survive');
  assert.ok(texts.includes('Updated body text.'), 'new content must appear');
  assert.ok(texts.includes('My class question'), 'My notes must survive');

  const { full: noteFull } = myNotesVaultPath(f.vault, newRel);
  const savedMyNotes = readFileSync(noteFull, 'utf8');
  assert.match(savedMyNotes, /^source: notion$/m);
  assert.match(savedMyNotes, /^import_hash: [0-9a-f]{16}$/m);
  assert.match(savedMyNotes, /My class question/);

  // Losing state.json still finds the existing page by apple_id Sync key.
  rmSync(f.statePath);
  const res3 = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res3.classNotesCreated, 0);
  assert.equal([...notion.pages.values()].filter(p => p.dbId === classDb.id).length, 1);
});

test('Lecture class note orders study pack first, What I scribbled next, and transcript in closed toggles respecting Notion limits', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const dir = 'School/Science/2026-27/Intro Anatomy/Unit 3';
  const longParas = Array.from({ length: 105 }, (_, i) => `Transcript paragraph ${i + 1}: ${'x'.repeat(200)}`).join('\n\n');
  const noteBody = [
    '[!handwriting] Remember vagus nerve (CN X) slows heart rate.',
    '',
    '> [!recording] Cranial Nerves.m4a, 32 min recording',
    '',
    '### Transcript of Cranial Nerves.m4a',
    '',
    longParas,
  ].join('\n');
  writeGuide(f.vault, `${dir}/Cranial Nerves.m4a.md`, classNoteMarkdown({
    appleId: 'lecture-cn-1',
    course: 'Intro Anatomy',
    unit: 'Unit 3',
    tags: ['apple-notes', 'lecture-recording', 'handwritten'],
    title: 'Cranial Nerves',
    body: noteBody,
  }));
  writeGuide(f.vault, `${dir}/Cranial Nerves - Study pack.md`, [
    '---',
    'source: study-pack',
    'type: study-pack',
    'recording: "Cranial Nerves.m4a"',
    'from: "[[Cranial Nerves.m4a]]"',
    '---',
    '## Last-minute sheet',
    '',
    '- Vagus nerve (CN X) is parasympathetic.',
    '',
    '## Summary',
    '',
    '- Covered all twelve cranial nerves.',
    '',
  ].join('\n'));

  const res = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res.classNotesCreated, 1);

  const classDb = [...notion.databases.values()].find(d => d.title === 'Class notes');
  const page = [...notion.pages.values()].find(p => p.dbId === classDb.id);
  assert.equal(page.properties.Kind.select.name, 'Lecture');

  const blocks = notion.pageBlocks(page.id);
  const texts = blocks.map(b => notion.blockText(b));
  const packIdx = texts.findIndex(x => x.includes('Last-minute sheet'));
  const scribbledIdx = texts.findIndex(x => x === 'What I scribbled');
  const toggleBlocks = blocks.filter(b => b.type === 'toggle');
  const firstToggleIdx = blocks.findIndex(b => b.type === 'toggle');

  assert.ok(packIdx >= 0, 'study pack must be present');
  assert.ok(scribbledIdx > packIdx, 'What I scribbled must follow study pack');
  assert.ok(firstToggleIdx > scribbledIdx, 'transcript toggles must follow What I scribbled');
  assert.ok(texts.some(x => x.includes('vagus nerve (CN X) slows heart rate')), 'handwriting text must appear');
  assert.ok(toggleBlocks.length >= 2, '105 paragraphs must split across multiple closed toggles');
  assert.match(notion.blockText(toggleBlocks[0]), /Transcript: Cranial Nerves\.m4a \(part 1 of 2\)/);
  assert.match(notion.blockText(toggleBlocks[1]), /Transcript: Cranial Nerves\.m4a \(part 2 of 2\)/);

  // Verify rich text and children count limits inside the created toggles.
  for (const tg of toggleBlocks) {
    const kids = notion.pageBlocks(tg.id);
    assert.ok(kids.length <= 100);
    for (const k of kids) {
      for (const item of k[k.type]?.rich_text || []) {
        if (item.type === 'text') assert.ok(item.text.content.length <= 1900);
      }
    }
  }

  // Verify direct classNoteBlocks handles an oversized single paragraph safely.
  const huge = classNoteBlocks({
    kind: 'Lecture',
    packs: [],
    body: '',
    recordings: [{ name: 'Huge.m4a', transcript: 'z'.repeat(4200) }],
  });
  assert.equal(huge.length, 1);
  assert.equal(huge[0].type, 'toggle');
  assert.ok(huge[0].toggle.children.every(c => c.paragraph.rich_text[0].text.content.length <= 1900));
});

test('a "New Recording" note only gets its own study pack, not another note\'s with the same name', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const dir = 'School/Science/2026-27/Intro Anatomy';
  for (const day of ['Monday', 'Tuesday']) {
    writeGuide(f.vault, `${dir}/${day}.md`, classNoteMarkdown({
      appleId: `id-${day}`, course: 'Intro Anatomy', unit: '', tags: ['apple-notes'], title: day,
      body: `> [!recording] New Recording.m4a, 40 min recording\n\n### Transcript of New Recording.m4a\n\n${day} talk.`,
    }));
  }
  const pack = (from, line) => ['---', 'source: study-pack', 'recording: "New Recording.m4a"', `from: "[[${from}]]"`, '---', '## Summary', '', `- ${line}`, ''].join('\n');
  writeGuide(f.vault, `${dir}/New Recording - Study pack.md`, pack('Monday', 'About neurons.'));
  writeGuide(f.vault, `${dir}/New Recording (Tuesday) - Study pack.md`, pack('Tuesday', 'About glia.'));

  await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  const textOf = name => {
    const page = [...notion.pages.values()].find(p => JSON.stringify(p.properties).includes(`id-${name}`));
    return notion.pageBlocks(page.id).map(b => notion.blockText(b)).join('\n');
  };
  assert.match(textOf('Monday'), /About neurons/);
  assert.doesNotMatch(textOf('Monday'), /About glia/);
  assert.match(textOf('Tuesday'), /About glia/);
  assert.doesNotMatch(textOf('Tuesday'), /About neurons/);
});

test('guides and class notes in a _to_delete folder are never sent to Notion', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  writeGuide(f.vault, '_to_delete/Ceramics - Study guide.md', '---\nsource: unit-guide\ntitle: Old Ceramics\n---\n## Big picture\n\nOld.\n');
  writeGuide(f.vault, 'School/Science/2026-27/Intro Anatomy/_to_delete/Old.md', classNoteMarkdown({ appleId: 'id-old', course: 'Intro Anatomy', unit: '', tags: ['apple-notes'], title: 'Old', body: 'x' }));
  const res = await syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  assert.equal(res.classNotesCreated, 0);
  assert.doesNotMatch(JSON.stringify([...notion.pages.values()]), /Old Ceramics|id-old/);
});

// ---- Cases found by checking the sync against the Notion API docs ----

const GUIDE_REL = 'School/Science/2026-27/AP Physics/Study guides/Unit 2 - Study guide.md';
const run = (f, notion, extra = {}) => syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0, ...extra });
const writeBody = (f, body) => writeGuide(f.vault, GUIDE_REL, guideMarkdown({ body }));
const textsOf = (notion, pageId) => notion.pageBlocks(pageId).map(b => notion.blockText(b));
const para = content => ({ type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content } }] } });
const failure = status => ({ ok: false, status, headers: { get: () => null }, text: async () => '{}' });
const oneItem = (f, done) => saveStore(f.upcomingPath, { version: 1, items: [{ id: 'canvas-10', title: 'Problem Set 4', kind: 'due', date: '2026-12-30', course: 'AP Physics', via: 'canvas', done }] });

test('unticking done in Second Brain is not undone by the Done box the sync itself checked', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  oneItem(f, true);
  await run(f, notion);
  oneItem(f, false);
  await run(f, notion);
  assert.equal(loadStore(f.upcomingPath).items[0].done, false);
  assert.equal([...notion.pages.values()][0].properties.Done.checkbox, false);
});

test('a Due row Notion rejects does not stop the other rows', async t => {
  const f = fixture(t);
  let reject = false;
  const notion = createFakeNotion({ hook: c => (reject && c.method === 'PATCH' && c.path.startsWith('/pages/') && c.body.properties.Name.title[0].text.content === 'First' ? failure(400) : null) });
  const items = date => ['First', 'Second'].map(title => ({ id: title, title, kind: 'due', date, course: 'AP Physics', via: 'canvas', done: false }));
  saveStore(f.upcomingPath, { version: 1, items: items('2026-12-30') });
  await run(f, notion);
  reject = true;
  saveStore(f.upcomingPath, { version: 1, items: items('2027-01-04') });
  const res = await run(f, notion);
  assert.equal(res.dueUpdated, 1);
  assert.equal(res.dueFailed, 1);
});

test('finishing an interrupted delete keeps a block the user has edited since, and does not stick on one already gone', async t => {
  const f = fixture(t);
  let dropDeletes = false;
  const notion = createFakeNotion({ hook: c => (dropDeletes && c.method === 'DELETE' ? failure(500) : null) });
  writeBody(f, 'Paragraph A.\n\nParagraph B.\n');
  await run(f, notion);
  const pageId = [...notion.pages.keys()][0];
  const [a, b] = notion.pageBlocks(pageId);
  writeBody(f, 'Paragraph C.\n');
  dropDeletes = true;
  await assert.rejects(run(f, notion));
  dropDeletes = false;
  notion.editBlockByUser(b.id, 'Paragraph B, with my note');
  notion.blockMap.delete(a.id);
  notion.children.set(pageId, notion.children.get(pageId).filter(id => id !== a.id));
  const res = await run(f, notion);
  assert.equal(res.guidesUpdated, 1);
  assert.ok(textsOf(notion, pageId).includes('Paragraph B, with my note'));
});

test('a page creation or update cut off half way leaves no duplicated blocks after later updates', async t => {
  const body = tag => `${Array.from({ length: 150 }, (_, i) => `${tag} ${i}`).join('\n\n')}\n`;
  for (const cut of ['creation', 'update']) {
    const f = fixture(t);
    let appendsLeft = Infinity;
    const notion = createFakeNotion({ hook: c => (c.method === 'PATCH' && c.path.endsWith('/children') && appendsLeft-- <= 0 ? failure(500) : null) });
    if (cut === 'update') { writeBody(f, body('zero')); await run(f, notion); }
    writeBody(f, body('one'));
    appendsLeft = 1;
    await assert.rejects(run(f, notion));
    appendsLeft = Infinity;
    if (cut === 'creation') await run(f, notion);
    writeBody(f, body('two'));
    await run(f, notion);
    const texts = textsOf(notion, [...notion.pages.keys()][0]);
    assert.equal(texts.filter(x => x.startsWith('one ')).length, 0, `old blocks left after an interrupted ${cut}`);
    assert.equal(texts.filter(x => x.startsWith('two ')).length, 150);
  }
});

test('a hand-made row whose page starts with My notes gets the guide above it, not inside the notes', async t => {
  const f = fixture(t);
  const notion = createFakeNotion({
    hook: c => {
      // position: {type:'start'} is only understood from API version 2026-03-11.
      if (c.body?.position?.type !== 'start') return null;
      assert.equal(c.headers['Notion-Version'], '2026-03-11');
      const parent = c.path.split('/')[2];
      const list = notion.children.get(parent);
      const made = c.body.children.map(b => notion.addUserBlock(parent, b, { editorId: BOT_USER_ID }));
      const ids = made.map(b => b.id);
      notion.children.set(parent, [...ids, ...list.filter(id => !ids.includes(id))]);
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ results: made }) };
    },
  });
  writeBody(f, 'first\n');
  await run(f, notion);
  const pageId = [...notion.pages.keys()][0];
  notion.children.set(pageId, []);
  notion.addUserBlock(pageId, { type: 'heading_2', heading_2: { rich_text: [{ type: 'text', text: { content: 'My notes' } }] } });
  notion.addUserBlock(pageId, para('mine'));
  rmSync(f.statePath);
  rmSync(myNotesVaultPath(f.vault, GUIDE_REL).full, { force: true });
  await run(f, notion);
  assert.deepEqual(textsOf(notion, pageId), ['first', 'My notes', 'mine']);
  assert.doesNotMatch(readFileSync(myNotesVaultPath(f.vault, GUIDE_REL).full, 'utf8'), /first/);
});

test('one append request never carries more than 1000 block elements', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  writeGuide(f.vault, 'School/Science/2026-27/Intro Anatomy/Unit 3/Long.md', classNoteMarkdown({
    appleId: 'long-1', tags: ['apple-notes'],
    body: `> [!recording] Long.m4a, 90 min recording\n\n### Transcript of Long.m4a\n\n${Array.from({ length: 1500 }, (_, i) => `s${i}`).join('\n\n')}`,
  }));
  await run(f, notion);
  const count = blocks => blocks.reduce((n, b) => n + 1 + count(b[b.type]?.children || []), 0);
  for (const c of notion.calls.filter(c => c.method === 'PATCH' && c.path.endsWith('/children'))) assert.ok(count(c.body.children) <= 1000, `${count(c.body.children)} blocks in one request`);
});

test('HTTP 529 (Notion overloaded) is retried like 429', async t => {
  const f = fixture(t);
  let first = true;
  const notion = createFakeNotion({ hook: () => { if (!first) return null; first = false; return failure(529); } });
  writeBody(f, 'x\n');
  assert.equal((await run(f, notion, { sleepFn: async () => {} })).guidesCreated, 1);
});

test('databases moved into columns or a toggle on the parent page are found, not made again', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  writeBody(f, 'x\n');
  await run(f, notion);
  const dbIds = notion.children.get(PARENT_PAGE_ID);
  notion.children.set(PARENT_PAGE_ID, []);
  const list = notion.addUserBlock(PARENT_PAGE_ID, { type: 'column_list', column_list: { children: [{ type: 'column', column: { children: [para('left')] } }] } });
  notion.children.get(notion.children.get(list.id)[0]).push(...dbIds);
  rmSync(f.statePath);
  await run(f, notion);
  assert.equal(notion.databases.size, 3);
  assert.equal(notion.pages.size, 1);
});

test('display math inside a numbered question keeps the answers hidden', () => {
  const shown = blocks => blocks.filter(b => b.type !== 'toggle').map(b => JSON.stringify(b)).join('');
  const quiz = markdownToNotionBlocks('## Quiz yourself\n\n1. Evaluate:\n   $$x^2$$\n   - [ ] one\n   - [x] two\n\n   *Why:* because.\n');
  assert.doesNotMatch(shown(quiz), /\[x\]|because/);
  assert.match(shown(quiz), /"expression":"x\^2"/);
  const practice = markdownToNotionBlocks('## Practice questions\n\n1. Solve:\n   $$x^2$$\n   *Answer:* seven.\n');
  assert.doesNotMatch(shown(practice), /seven/);
  const toggle = practice.find(b => b.type === 'toggle');
  assert.ok(toggle.toggle.rich_text.some(r => r.equation?.expression === 'x^2'), 'the equation is part of the question');
});

test('tables carry no has_row_footer: Notion refuses the whole request when it is there', () => {
  const blocks = markdownToNotionBlocks('| a | b |\n|---|---|\n| 1 | 2 |\n\n| only | head |\n|---|---|\n');
  const tables = blocks.filter(b => b.type === 'table');
  assert.equal(tables.length, 2);
  for (const b of tables) assert.ok(!('has_row_footer' in b.table));
});

test('My notes that did not change are not written again the next day, so the note keeps the day it was written', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const rel = 'School/Science/2026-27/AP Physics/Study guides/Unit 2 - Study guide.md';
  writeGuide(f.vault, rel, guideMarkdown({ body: '# Unit 2\n\nText.' }));
  const on = day => syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: new Date(2026, 11, day, 12, 0), minIntervalMs: 0 });
  await on(29);
  const [page] = notion.pages.values(), { full } = myNotesVaultPath(f.vault, rel);
  notion.addUserBlock(page.id, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Quiz Friday' } }] } });
  assert.equal((await on(29)).notesSaved, 1);
  const first = readFileSync(full, 'utf8');
  assert.equal((await on(30)).notesSaved, 0, 'nothing new was written in Notion');
  assert.equal(readFileSync(full, 'utf8'), first);
  notion.addUserBlock(page.id, { type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Bring a calculator' } }] } });
  assert.equal((await on(31)).notesSaved, 1);
  assert.match(readFileSync(full, 'utf8'), /^updated: 2026-12-31$/m);
});

test('notes inside a toggle heading are saved, also when My notes itself was made one', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  const rel = 'School/Science/2026-27/AP Physics/Study guides/Unit 2 - Study guide.md';
  writeGuide(f.vault, rel, guideMarkdown({ body: '# Unit 2\n\nText.' }));
  const sync = () => syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  const say = (type, content, children) => ({ type, [type]: { rich_text: [{ type: 'text', text: { content } }], ...(children ? { children } : {}) } });
  await sync();
  const [page] = notion.pages.values(), { full } = myNotesVaultPath(f.vault, rel);
  notion.addUserBlock(notion.pageBlocks(page.id).at(-1).id, say('paragraph', 'Typed inside My notes'));
  await sync();
  assert.match(readFileSync(full, 'utf8'), /Typed inside My notes/);
  for (const n of [1, 2, 3]) notion.addUserBlock(page.id, say(`heading_${n}`, `Lab ${n}`, [say('paragraph', `Friction was 0.${n}`)]));
  await sync();
  const saved = readFileSync(full, 'utf8');
  for (const n of [1, 2, 3]) assert.match(saved, new RegExp(`#+ Lab ${n}\\n\\n\\s*Friction was 0\\.${n}`));
});

test('a Done tick made while the sync is running is not wiped by the row\'s own update', async t => {
  const f = fixture(t);
  let tick = false;
  const row = title => [...notion.pages.values()].find(p => p.properties.Name.title[0].text.content === title);
  const notion = createFakeNotion({ hook: c => { if (tick && c.method === 'PATCH' && c.path.startsWith('/pages/')) { tick = false; row('Second').properties.Done = { checkbox: true }; } return null; } });
  const items = date => ['First', 'Second'].map(title => ({ id: title, title, kind: 'due', date, course: 'AP Physics', via: 'canvas', done: false }));
  saveStore(f.upcomingPath, { version: 1, items: items('2026-12-30') });
  await run(f, notion);
  saveStore(f.upcomingPath, { version: 1, items: items('2027-01-04') });
  tick = true;
  await run(f, notion);
  assert.equal(row('Second').properties['Due date'].date.start, '2027-01-04');
  await run(f, notion);
  assert.deepEqual(loadStore(f.upcomingPath).items.map(i => i.done), [false, true]);
});

test('a Due row typed into Notion reaches the list once, follows edits, and leaves when deleted', async t => {
  const f = fixture(t);
  const notion = createFakeNotion();
  writeFileSync(f.upcomingPath, JSON.stringify({ items: [{ id: 'canvas-1', title: 'Unit 5 homework', date: '2027-01-08', kind: 'due', via: 'canvas', course: 'AP Physics' }] }));
  const run = () => syncNotion({ ...f, fetchImpl: notion.fetchImpl, now: NOW, minIntervalMs: 0 });
  await run();
  const db = [...notion.databases.values()].find(d => d.title === 'Due');
  const add = (id, name, start, created = '2027-01-01T00:00:00Z') => notion.pages.set(id, { id, dbId: db.id, created_time: created,
    properties: { Name: { title: [{ type: 'text', text: { content: name } }] }, 'Due date': { date: { start } }, Done: { checkbox: false }, 'Sync key': { rich_text: [] } } });
  const typed = '11111111-1111-1111-1111-111111111111', dupe = '22222222-2222-2222-2222-222222222222', old = '33333333-3333-3333-3333-333333333333';
  add(typed, 'Bring lab goggles', '2027-01-06');
  add(dupe, 'Unit 5 homework', '2027-01-08');
  add(old, 'College application', '2027-01-01', '2026-12-29T00:00:00Z');
  const list = () => JSON.parse(readFileSync(f.upcomingPath, 'utf8')).items;

  await run();
  await run();
  assert.deepEqual(list().filter(i => i.via === 'notion').map(i => [i.title, i.date]), [['Bring lab goggles', '2027-01-06']]);
  assert.equal(list().length, 2);
  assert.equal([...notion.pages.values()].filter(p => p.dbId === db.id).length, 4, 'no extra row in Notion');

  notion.pages.get(typed).properties['Due date'] = { date: { start: '2027-01-07T15:30:00-05:00' } };
  await run();
  const item = list().find(i => i.via === 'notion');
  assert.deepEqual([item.date, item.time], ['2027-01-07', '15:30']);

  notion.pages.delete(typed);
  await run();
  assert.equal(list().filter(i => i.via === 'notion').length, 0);
});

test('a short class folder name takes the guide course name only when one course fits', () => {
  const known = ['AP Calc BC', 'AP Physics Mechanics', 'Intro Anatomy'];
  assert.equal(canonicalCourse('Calc bc', known), 'AP Calc BC');
  assert.equal(canonicalCourse('AP', known), 'AP');
  assert.equal(canonicalCourse('Art', known), 'Art');
});

const SVG = '<svg viewBox="0 0 720 420" role="img" xmlns="http://www.w3.org/2000/svg"><title>A cell</title><text fill="#e9eef8">hi</text></svg>';
const drawn = `## Cells\n\n\`\`\`svg\n${SVG}\n\`\`\`\n\n*A cell.*\n`;

test('a drawing arrives as an uploaded picture, never as raw code', async t => {
  const f = fixture(t), notion = createFakeNotion();
  writeBody(f, drawn);
  await run(f, notion);
  const blocks = notion.pageBlocks([...notion.pages.keys()][0]);
  const pic = blocks.find(b => b.type === 'image');
  const sent = notion.calls.find(c => c.path === `/file_uploads/${pic.image.file_upload.id}/send`);
  assert.equal(sent.headers['Content-Type'], undefined, 'the form sets its own boundary');
  const file = sent.body.get('file');
  assert.equal(file.type, 'image/svg+xml');
  assert.equal(await file.text(), drawingFile(SVG));
  assert.match(drawingFile(SVG), /^<svg width="720" height="420"[^>]*><rect [^>]*fill="#0b0e1c"\/><title>/);
  assert.ok(!blocks.some(b => b.type === 'code' || b.type === 'drawing'));
});

test('a drawing Notion refuses becomes a line of text; a busy Notion is tried again next run', async t => {
  let status = 400;
  const f = fixture(t), notion = createFakeNotion({ hook: c => (status && c.path === '/file_uploads'
    ? { ok: false, status, headers: { get: () => null }, text: async () => '{}', json: async () => ({}) } : null) });
  writeBody(f, drawn);
  await run(f, notion);
  const pageId = [...notion.pages.keys()][0];
  assert.ok(textsOf(notion, pageId).some(x => /^Drawing: open this guide/.test(x)));
  status = 500;
  writeBody(f, `${drawn}\nmore\n`);
  await assert.rejects(run(f, notion));
  status = 0;
  await run(f, notion);
  assert.equal(notion.pageBlocks(pageId).filter(b => b.type === 'image').length, 1);
});

test('pages made before drawings worked are made again once, keeping what the user wrote', async t => {
  const f = fixture(t), notion = createFakeNotion();
  writeBody(f, drawn);
  await run(f, notion);
  const pageId = [...notion.pages.keys()][0];
  notion.addUserBlock(pageId, para('mine'));
  const state = JSON.parse(readFileSync(f.statePath, 'utf8'));
  for (const g of Object.values(state.guides)) delete g.look;
  writeFileSync(f.statePath, JSON.stringify(state));
  assert.equal((await run(f, notion)).guidesUpdated, 1);
  const again = await run(f, notion);
  assert.equal(again.guidesUpdated, 0);
  const blocks = notion.pageBlocks(pageId);
  assert.equal(blocks.filter(b => b.type === 'image').length, 1);
  assert.equal(textsOf(notion, pageId).filter(x => x === 'mine').length, 1);
});
