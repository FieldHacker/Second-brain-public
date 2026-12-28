import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseFlowchart, layoutFlowchart, dgWrap, diagramParts } from '../src/diagram.js';
import { parseFlashcards } from '../src/study.js';
import { inlineModules } from '../scripts/assemble.mjs';

test('flowcharts parse: labels in any bracket, chains, labelled and text arrows; other diagrams do not', () => {
  const g = parseFlowchart([
    'flowchart LR', '%% a comment', '  a["Stimulus (threshold)"] --> b(Na+ in) -->|then| c{K+ out}', '  c -- resets --> a', 'subgraph S', '  d([Pump])', 'end',
    '  classDef hot fill:#f00', '  style a fill:#fff', '  b -.-> d;',
  ].join('\n'));
  assert.equal(g.dir, 'LR');
  assert.deepEqual([...g.nodes], [['a', 'Stimulus (threshold)'], ['b', 'Na+ in'], ['c', 'K+ out'], ['d', 'Pump']]);
  assert.deepEqual(g.edges, [{ from: 'a', to: 'b', label: '' }, { from: 'b', to: 'c', label: 'then' }, { from: 'c', to: 'a', label: 'resets' }, { from: 'b', to: 'd', label: '' }]);
  assert.equal(parseFlowchart('sequenceDiagram\n  A->>B: hi'), null);
  assert.equal(parseFlowchart('graph TD\n  A-->B').edges.length, 1);
  assert.deepEqual(dgWrap('the sodium potassium pump moves three sodium ions out', 16), ['the sodium', 'potassium pump', 'moves three', 'sodium ions out']);
});

test('layout: layers follow the arrows, cycles end, everything fits inside the drawing', () => {
  const td = layoutFlowchart(parseFlowchart('flowchart TD\n a[Nervous system] --> b[CNS]\n a --> c[PNS]\n c --> d[Somatic]\n c --> e[Autonomic]\n e --> a'));
  const at = Object.fromEntries(td.nodes.map(n => [n.id, n]));
  assert.ok(at.a.y < at.b.y && at.b.y === at.c.y && at.c.y < at.d.y && at.d.y === at.e.y);
  for (const n of td.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= td.width && n.y + n.h <= td.height, n.id);
  assert.equal(td.edges.length, 5);
  assert.ok(td.edges.every(e => /^M[\d.-]+,[\d.-]+ C/.test(e.d)));
  const lr = layoutFlowchart(parseFlowchart('flowchart LR\n a --> b --> c'));
  const [a, b, c] = lr.nodes;
  assert.ok(a.x < b.x && b.x < c.x && a.y === b.y);
});

test('the page draws diagrams in the reader, after sanitizing', () => {
  assert.match(inlineModules(), /function renderDiagrams\(root\)/);
  assert.match(readFileSync(new URL('../src/app.js', import.meta.url), 'utf8'), /alsoIn\(i, body\);\n {2}renderDiagrams\(body\);/);
});

test('diagram explanations match boxes by label; flashcards read Front::Back lines', () => {
  const g = parseFlowchart('flowchart TD\n  n1["Na+ rushes in"] --> n2["K+  leaves"]');
  const parts = diagramParts(g, [['na+ rushes in', 'Depolarizes. '], ['K+ leaves', 'Repolarizes.'], ['Not a box', 'x'], ['K+ leaves', 'dupe']]);
  assert.deepEqual([...parts], [['n1', 'Depolarizes.'], ['n2', 'Repolarizes.']]);
  assert.deepEqual(parseFlashcards('Axon::Sends impulses\nno card here\n Synapse :: Junction: between neurons \n::empty'),
    [{ front: 'Axon', back: 'Sends impulses' }, { front: 'Synapse', back: 'Junction: between neurons' }]);
});
