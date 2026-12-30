// Snap to Notion: the user adds a page to the "Class notes" database with a photo of the whiteboard or his paper, and clean
// notes appear under it. The photo is read by a vision model on this PC (Ollama), never by an outside service. Only pages he
// made himself are looked at (the sync's own pages have a "Sync key"). His photo and words are never changed or removed.
import { resolve } from 'node:path';
import { pickVisionModel } from './vision-model.mjs';
import { detectImageType } from './image-attach.mjs';
import { readJson, saveState, uuid } from './notion-export.mjs';
import { createNotionClient, markdownToNotionBlocks } from './notion-sync.mjs';

const MAX_BYTES = 20 * 1024 * 1024, MAX_PHOTOS = 5;   // photos per run; the job comes round every 15 minutes

const PREFERRED = 'qwen3-vl:8b-instruct';
async function installed(name, ollama, fetchImpl) {
  const res = await fetchImpl(`${ollama}/api/tags`, { signal: AbortSignal.timeout(8000) });
  return res.ok && (await res.json()).models?.some(m => m.name === name) ? name : '';
}

const prompt = courses => [
  'This is a photo of class notes: a whiteboard, a projected slide or a sheet of paper.',
  'Write what it says as clean, organized Markdown notes: short headings, lists, and $...$ for math.',
  'Use only what is written or drawn there. Add no facts. Put [unclear] where you cannot read. Ignore people and the room.',
  `Pick the class it belongs to from this list, or "" if you are not sure: ${JSON.stringify(courses)}`,
  'Answer with JSON only: {"title":"a few words","course":"","notes":"the Markdown"}. If there is nothing written to read, make notes "".',
].join('\n');

function answerOf(raw) {
  const text = String(raw || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  const a = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  return { title: String(a.title || '').trim().slice(0, 100), course: String(a.course || ''), notes: String(a.notes || '').trim() };
}

const plain = prop => (prop?.title || prop?.rich_text || []).map(r => r.plain_text ?? r.text?.content ?? '').join('').trim();

export async function snapNotes({ configPath, statePath, fetchImpl = fetch, ollama = 'http://127.0.0.1:11434', model = '', now = new Date(), minIntervalMs, log = () => {} }) {
  const out = { read: 0, failed: 0 };
  const config = readJson(resolve(configPath), {}, 'Notion config');
  const token = String(config?.token || '').trim();
  // the sync makes the database and remembers its id
  const dbId = readJson(resolve(statePath || resolve(configPath, '..', 'state.json')), {}, 'Notion sync state').classNotesDbId;
  if (!token || !uuid(dbId)) return out;
  const donePath = resolve(configPath, '..', 'snap-state.json');
  const done = readJson(donePath, {}, 'Notion snap state');
  const client = createNotionClient({ token, fetchImpl, ...(minIntervalMs === undefined ? {} : { minIntervalMs }) });

  const pages = await client.queryDatabase(dbId, { property: 'Sync key', rich_text: { is_empty: true } });
  let courses = null, vision = null;
  for (const page of pages) {
    // an untouched page is not opened again
    if (done[page.id]?.edited === page.last_edited_time) continue;
    try {
      const seen = new Set(done[page.id]?.blocks || []);
      const photos = (await client.listChildren(page.id)).filter(b => b.type === 'image' && !seen.has(b.id));
      let left = false;
      for (const block of photos) {
        if (out.read + out.failed >= MAX_PHOTOS) { left = true; break; }
        // the 8b instruct model read a test whiteboard fully right on his PC (Dec 29); any other vision model will do
        vision ||= await pickVisionModel({ ollama, model: model || await installed(PREFERRED, ollama, fetchImpl), fetchImpl });
        if (!vision) { log('Snap to Notion: no vision model in Ollama on this PC.'); return out; }
        courses ||= ((await client.request(`/databases/${dbId}`)).properties?.Course?.select?.options || []).map(o => o.name);

        const url = block.image?.file?.url || block.image?.external?.url;
        const got = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
        if (!got.ok) throw new Error(`the photo didn't download (${got.status})`);
        const bytes = Buffer.from(await got.arrayBuffer());
        const readable = bytes.length <= MAX_BYTES && ['png', 'jpg', 'webp'].includes(detectImageType(bytes));
        let answer = { notes: '' };
        if (readable) {
          const res = await fetchImpl(`${ollama}/api/chat`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(600_000),
            body: JSON.stringify({ model: vision, stream: false, format: 'json', keep_alive: '10m', options: { num_ctx: 8192, temperature: 0 }, ...(/qwen3/i.test(vision) ? { think: false } : {}),
              messages: [{ role: 'user', content: prompt(courses), images: [bytes.toString('base64')] }] }),
          });
          if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
          answer = answerOf((await res.json()).message?.content);
        }
        const notes = answer.notes || (readable ? "I couldn't find any writing in this photo." : "I can't read this kind of picture. A JPEG or PNG under 20 MB works.");
        const children = markdownToNotionBlocks(`## Clean notes\n\n${notes}`).slice(0, 100);
        await client.request(`/blocks/${page.id}/children`, 'PATCH', { children });
        seen.add(block.id);
        done[page.id] = { blocks: [...seen] };
        saveState(donePath, done);
        out.read++;

        // fill in only what he left empty
        const props = {};
        const titleName = Object.keys(page.properties || {}).find(k => page.properties[k].type === 'title') || 'Name';
        if (answer.title && !plain(page.properties?.[titleName])) props[titleName] = { title: [{ text: { content: answer.title } }] };
        if (courses.includes(answer.course) && !page.properties?.Course?.select) props.Course = { select: { name: answer.course } };
        if (answer.notes && !page.properties?.Updated?.date) props.Updated = { date: { start: now.toLocaleDateString('en-CA') } };
        if (Object.keys(props).length) {
          page.properties = { ...page.properties, ...props };
          await client.request(`/pages/${page.id}`, 'PATCH', { properties: props });
        }
      }
      if (!left) {
        // our own writing moves the edit time on; the next look finds no new photo and records it
        done[page.id] = { blocks: [...seen], ...(photos.length ? {} : { edited: page.last_edited_time }) };
        saveState(donePath, done);
      }
    } catch (e) {
      out.failed++;
      log(`Snap to Notion: one page failed (${e.message}); it is tried again next time.`);
    }
  }
  return out;
}
