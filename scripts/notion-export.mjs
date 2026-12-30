#!/usr/bin/env node
// Explicit, opt-in export of generated guides. No API calls without a configured token.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, renameSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const API = 'https://api.notion.com/v1';
export const DEFAULT_CONFIG = '.pipeline/notion-export/config.json';
export const NOTION_VERSION = '2022-06-28';
export const digest = s => createHash('sha256').update(s).digest('hex');
export const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{4}-?[a-f0-9]{12}$/i.test(s);

export function readJson(path, fallback, label) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`Cannot read ${label}; check its JSON and file permissions.`);
  }
}

export function saveState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${path}.tmp`, path);
}

// Split a string into chunks of at most maxLen UTF-16 code units without breaking surrogate pairs.
export function splitChunks(text, maxLen = 1900) {
  const s = String(text ?? '');
  if (!s) return [];
  const out = [];
  for (let start = 0; start < s.length;) {
    let end = Math.min(start + maxLen, s.length);
    if (end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1])) end--;
    out.push(s.slice(start, end));
    start = end;
  }
  return out;
}

// Keep every character, including Markdown tables, source links and Mermaid code.
// Paragraphs show Markdown as text; interactive study-site features stay on the study site.
export function guideBlocks(body) {
  return splitChunks(body, 1900).map(content => ({
    object: 'block',
    type: 'paragraph',
    paragraph: { rich_text: [{ type: 'text', text: { content } }] },
  }));
}

function unquoteYaml(val) {
  const s = String(val ?? '').trim();
  if (s.startsWith('"')) { try { return JSON.parse(s); } catch { return s; } }
  return s.replace(/^'(.*)'$/, '$1');
}

export function generatedGuides(vault) {
  const guides = [];
  function walk(rel = '') {
    for (const entry of readdirSync(join(vault, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name === '_to_delete') continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const text = readFileSync(join(vault, path), 'utf8');
        const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
        if (!fm || !/^source:\s*(?:unit-guide|"unit-guide"|'unit-guide')\s*$/m.test(fm[1])) continue;
        const rawTitle = /^title:\s*(.+)$/m.exec(fm[1])?.[1];
        const title = rawTitle ? unquoteYaml(rawTitle) : basename(path, '.md');
        const rawCourse = /^course:\s*(.+)$/m.exec(fm[1])?.[1];
        const rawUnit = /^unit:\s*(.+)$/m.exec(fm[1])?.[1];
        const rawUpdated = /^updated:\s*(.+)$/m.exec(fm[1])?.[1];
        const course = rawCourse ? unquoteYaml(rawCourse) : '';
        const unit = rawUnit ? unquoteYaml(rawUnit) : '';
        const updated = rawUpdated ? unquoteYaml(rawUpdated) : '';
        guides.push({ path, title, course, unit, updated, body: text.slice(fm[0].length), hash: digest(text) });
      }
    }
  }
  walk();
  return guides;
}

export async function exportGuides({ vault, configPath = DEFAULT_CONFIG, statePath, fetchImpl = fetch } = {}) {
  configPath = resolve(configPath);
  const config = readJson(configPath, {}, 'Notion config');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Notion config must be an object.');
  const token = typeof config.token === 'string' ? config.token.trim() : '';
  if (!token) return { exported: 0, skipped: 0, disabled: true };
  if (!uuid(config.databaseId)) throw new Error('Notion config needs a valid databaseId.');
  const titleProperty = config.titleProperty ?? 'Name';
  if (typeof titleProperty !== 'string' || !titleProperty.trim()) throw new Error('Notion titleProperty must be a nonempty string.');
  if (!vault) throw new Error('Provide --vault <notes folder>.');
  vault = resolve(vault);
  statePath = resolve(statePath || join(dirname(configPath), 'state.json'));
  if (statePath === configPath) throw new Error('Notion state and config must be different files.');
  const state = readJson(statePath, { guides: {} }, 'Notion export state');
  if (!state?.guides || typeof state.guides !== 'object' || Array.isArray(state.guides)) throw new Error('Invalid Notion export state.');

  async function request(path, method, body) {
    let response;
    try {
      response = await fetchImpl(`${API}${path}`, { method,
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    } catch { throw new Error('Notion request failed; check connectivity and retry.'); }
    // Never surface server bodies or transport errors: they may contain credentials or guide text.
    if (!response.ok) throw new Error(`Notion request failed (HTTP ${Number(response.status) || 'unknown'}); check integration access, database schema or retry later.`);
    try { return await response.json(); }
    catch { throw new Error('Notion returned an invalid response.'); }
  }

  let exported = 0, skipped = 0;
  for (const guide of generatedGuides(vault)) {
    const key = digest([vault, config.databaseId.replaceAll('-', '').toLowerCase(), titleProperty, guide.path].join('\0'));
    let record = state.guides[key];
    const blocks = guideBlocks(guide.body);
    if (record?.hash === guide.hash && record.complete) { skipped++; continue; }
    if (record?.hash !== guide.hash) {
      const page = await request('/pages', 'POST', {
        parent: { database_id: config.databaseId },
        properties: { [titleProperty]: { title: [{ type: 'text', text: { content: guide.title.slice(0, 1900) } }] } },
      });
      if (!uuid(page?.id)) throw new Error('Notion returned no valid page ID.');
      record = state.guides[key] = { hash: guide.hash, pageId: page.id, nextBlock: 0, complete: false };
      saveState(statePath, state);
    }
    if (!uuid(record.pageId) || !Number.isInteger(record.nextBlock) || record.nextBlock < 0 || record.nextBlock > blocks.length)
      throw new Error('Invalid Notion export checkpoint.');
    while (record.nextBlock < blocks.length) {
      const batch = blocks.slice(record.nextBlock, record.nextBlock + 100);
      // The API also limits total payload bytes; non-ASCII text needs more bytes per character.
      while (Buffer.byteLength(JSON.stringify({ children: batch }), 'utf8') > 450_000) batch.pop();
      await request(`/blocks/${record.pageId}/children`, 'PATCH', { children: batch });
      record.nextBlock += batch.length;
      saveState(statePath, state);
    }
    record.complete = true;
    saveState(statePath, state);
    exported++;
  }
  return { exported, skipped, disabled: false };
}

async function main(argv) {
  const options = {}, flags = { '--vault': 'vault', '--config': 'configPath', '--state': 'statePath' };
  for (let i = 0; i < argv.length; i++) {
    if (!flags[argv[i]] || !argv[i + 1] || argv[i + 1].startsWith('--'))
      throw new Error('Usage: node scripts/notion-export.mjs --vault <notes> [--config <config.json>] [--state <state.json>]');
    options[flags[argv[i]]] = argv[++i];
  }
  const result = await exportGuides(options);
  console.log(result.disabled ? 'Notion export skipped: no token configured.' : `Notion export: ${result.exported} exported, ${result.skipped} unchanged.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch(e => { console.error(`notion-export: ${e.message}`); process.exitCode = 1; });
