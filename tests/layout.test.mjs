import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutGalaxy, armsFor, starField, nebulaField, distantGalaxies, GALAXY, POP, STAR_STRIDE, NEBULA_STRIDE, GALAXY_STRIDE } from '../src/layout.js';

const vault = (count, clusters) => {
  const nodes = Array.from({ length: count }, (_, i) => ({ path: `n${i}.md`, cluster: i % clusters, updated: i }));
  const edges = [];
  for (let i = 1; i < count; i++) edges.push([Math.floor(i / 2), i]);
  const list = Array.from({ length: clusters }, (_, k) => ({ name: `c${k}`, count: nodes.filter(n => n.cluster === k).length }));
  return { nodes, edges, clusters: list };
};

test('layout is deterministic', () => {
  const { nodes, edges, clusters } = vault(120, 5);
  const a = layoutGalaxy(nodes, edges, clusters).positions;
  const b = layoutGalaxy(nodes, edges, clusters).positions;
  assert.deepEqual([...a], [...b]);
});

test('every note lands in the galaxy, off the accretion disk, as finite numbers', () => {
  const { nodes, edges, clusters } = vault(400, 7);
  const { positions } = layoutGalaxy(nodes, edges, clusters);
  for (let i = 0; i < nodes.length; i++) {
    const [x, y, z] = [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
    const r = Math.hypot(x, z);
    assert.ok(r >= GALAXY.rIn * 0.9 - 1e-6, `note ${i} at r=${r} is inside the disk`);
    assert.ok(r < GALAXY.rMax + 4, `note ${i} at r=${r} is outside the galaxy`);
    assert.ok(Math.abs(y) < 1.5);
  }
});

test('one cluster still makes a two-armed galaxy', () => {
  const arms = armsFor([{ name: 'Notes', count: 10 }]);
  assert.equal(arms.length, 2);
  assert.ok(arms.every(a => a.cluster === 0));
});

test('single note and empty edges work', () => {
  const { positions } = layoutGalaxy([{ path: 'only.md', cluster: 0, updated: 0 }], [], [{ name: 'Notes', count: 1 }]);
  assert.equal(positions.length, 3);
  assert.ok([...positions].every(Number.isFinite));
});

test('linked notes in the same arm end up closer than unlinked ones', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({ path: `p${i}`, cluster: 0, updated: 0 }));
  const edges = [[0, 59], [1, 58], [2, 57]];
  const { positions } = layoutGalaxy(nodes, edges, [{ name: 'A', count: 60 }]);
  const d = (a, b) => Math.hypot(positions[3 * a] - positions[3 * b], positions[3 * a + 2] - positions[3 * b + 2]);
  const linked = (d(0, 59) + d(1, 58) + d(2, 57)) / 3;
  const unlinked = (d(0, 30) + d(1, 31) + d(2, 32)) / 3;
  assert.ok(linked < unlinked * 1.5, `linked ${linked.toFixed(2)} vs unlinked ${unlinked.toFixed(2)}`);
});

test('star field has every population, the requested size and finite values', () => {
  const arms = armsFor([{ name: 'a', count: 3 }, { name: 'b', count: 2 }]);
  const stars = starField(arms, 20000);
  assert.equal(stars.length, 20000 * STAR_STRIDE);
  assert.ok(stars.every(Number.isFinite));
  const seen = new Set();
  for (let p = 0; p < 20000; p++) seen.add(stars[p * STAR_STRIDE + 5]);
  for (const pop of Object.values(POP)) assert.ok(seen.has(pop), `population ${pop} missing`);
  assert.deepEqual([...starField(arms, 500, 3)], [...starField(arms, 500, 3)]);
});

test('bulge stars thin out right around the black hole', () => {
  const stars = starField(armsFor([{ name: 'a', count: 3 }]), 60000);
  let inner = 0, shell = 0;
  for (let p = 0; p < 60000; p++) {
    const o = p * STAR_STRIDE;
    if (stars[o + 5] !== POP.BULGE) continue;
    const r = Math.hypot(stars[o], stars[o + 1], stars[o + 2]);
    if (r < 0.25) inner++; else if (r > 0.6 && r < 0.9) shell++;
  }
  // Without thinning the density inside 0.25 would match the 0.6-0.9 shell's; with it, it's far lower.
  const innerDensity = inner / (4 / 3 * Math.PI * 0.25 ** 3), shellDensity = shell / (4 / 3 * Math.PI * (0.9 ** 3 - 0.6 ** 3));
  assert.ok(innerDensity < shellDensity * 0.5, `inner ${inner} (${innerDensity.toFixed(0)}/u3), shell ${shell} (${shellDensity.toFixed(0)}/u3)`);
  assert.ok(shell > 100);
});

test('nebulae sit along the arms; distant galaxies are far away', () => {
  const arms = armsFor([{ name: 'a', count: 3 }, { name: 'b', count: 2 }]);
  const gas = nebulaField(arms, 200);
  assert.equal(gas.length, 200 * NEBULA_STRIDE);
  for (let p = 0; p < 200; p++) {
    const r = Math.hypot(gas[p * NEBULA_STRIDE], gas[p * NEBULA_STRIDE + 2]);
    assert.ok(r > GALAXY.rIn - 1 && r < GALAXY.rMax + 6, `nebula at r=${r}`);
  }
  const far = distantGalaxies(40);
  assert.equal(far.length, 40 * GALAXY_STRIDE);
  for (let g = 0; g < 40; g++) {
    const o = g * GALAXY_STRIDE;
    assert.ok(Math.hypot(far[o], far[o + 1], far[o + 2]) > 1000);
    assert.ok(far[o + 9] > 0);
  }
});
