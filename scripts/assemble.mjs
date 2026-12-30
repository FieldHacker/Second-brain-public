// Graph object in, one self-contained HTML file out.
// The src/ modules are joined into one classic script by dropping their import/export lines instead of
// bundling, so building needs no tools beyond Node. This works while modules only use
// `import {..} from './x.js'` and `export function/const/class`, and top-level names don't collide.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(`${root}/src/${f}`, 'utf8');

export const MODULES = ['graph.js', 'groups.js', 'layout.js', 'math.js', 'shaders.js', 'renderer.js', 'universe.js', 'ask.js', 'tabs.js', 'diagram.js', 'explore.js', 'study.js', 'app.js'];

export function inlineModules() {
  const body = MODULES.map(file => `// ---- ${file} ----\n` + read(file)
    .replace(/^import [^;]*;\n/gm, '')
    .replace(/^export \{[^}]*\};\n/gm, '')
    .replace(/^export (?=function|const|let|class|async)/gm, '')).join('\n');
  if (/<\/script/i.test(body)) throw new Error('a module contains "</script", which would end the inline script early');
  return `(() => {\n'use strict';\n${body}\n})();`;
}

export function assemble(graph) {
  for (const key of ['nodes', 'edges', 'clusters']) {
    if (!graph[key]) throw new Error(`graph is missing "${key}"`);
  }
  const escapeHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  // JSON inside <script type="application/json">: escape "<" so note text can never close the tag.
  const data = JSON.stringify(graph).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => c === '\u2028' ? '\\u2028' : '\\u2029');
  return read('shell.html')
    .replace('@@STYLE@@', () => read('style.css'))
    .replace('@@SCRIPT@@', () => inlineModules())
    .replace('@@GRAPH@@', () => data)
    .replaceAll('@@OWNER@@', () => escapeHtml(graph.owner ?? 'Second Brain'));
}
