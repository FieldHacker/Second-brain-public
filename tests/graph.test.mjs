import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capClusters, shortestPath, adjacency, keepMostConnected, clusterNotes } from '../src/graph.js';

test('capClusters keeps the biggest groups and folds the rest into Other', () => {
  const groups = ['a', 'a', 'a', 'b', 'b', 'c', 'd', 'e'];
  const { clusters, clusterOf } = capClusters(groups, 3);
  assert.deepEqual(clusters.map(c => c.name), ['a', 'b', 'Other']);
  assert.deepEqual(clusters.map(c => c.count), [3, 2, 3]);
  assert.equal(clusterOf.length, groups.length);
  assert.equal(clusters[clusterOf[6]].name, 'Other');
});

test('capClusters leaves small sets alone', () => {
  const { clusters, clusterOf } = capClusters(['x', 'y', 'x'], 8);
  assert.deepEqual(clusters, [{ name: 'x', count: 2 }, { name: 'y', count: 1 }]);
  assert.deepEqual(clusterOf, [0, 1, 0]);
});

test('shortestPath finds the fewest hops and reports disconnection', () => {
  const near = adjacency(6, [[0, 1], [1, 2], [2, 3], [0, 4], [4, 3]]);
  assert.deepEqual(shortestPath(near, 0, 3), [0, 4, 3]);
  assert.deepEqual(shortestPath(near, 2, 2), [2]);
  assert.equal(shortestPath(near, 0, 5), null);
});

test('keepMostConnected renumbers edges to the kept notes', () => {
  const notes = Array.from({ length: 5 }, (_, i) => ({ modified: i }));
  const edges = [[0, 1], [0, 2], [0, 3], [3, 4]];
  const kept = keepMostConnected(notes, edges, 3);
  assert.equal(kept.keep.length, 3);
  for (const [a, b] of kept.edges) { assert.ok(a < 3 && b < 3); }
  assert.ok(kept.keep.includes(0));
});

test('clusterNotes picks folders when there are several', () => {
  const notes = [{ folder: 'A', tags: [] }, { folder: 'B', tags: [] }, { folder: 'A', tags: [] }];
  const { groups, method } = clusterNotes(notes, [], 'auto');
  assert.equal(method, 'folders');
  assert.deepEqual(groups, ['A', 'B', 'A']);
});
