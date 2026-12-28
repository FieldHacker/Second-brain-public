import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroups, courseName, subjectOf } from '../src/groups.js';
import { layoutGalaxy } from '../src/layout.js';

// a synthetic vault: School with topic hubs and a course folder, Life with loose chats
function vault() {
  const nodes = [], edges = [];
  const add = (path, cluster, extra = {}) => { nodes.push({ path, title: path.split('/').pop().replace('.md', ''), cluster, updated: 0, created: Date.UTC(2025, 0, 1), ...extra }); return nodes.length - 1; };
  const hub = (name, chats, cluster = 0) => {
    const h = add(`School/${name}.md`, cluster, { meta: { source: 'chatgpt-topics' } });
    chats.forEach(c => edges.push([h, add(`School/${c}.md`, cluster)]));
  };
  hub('Calculus', ['Limits', 'Derivatives', 'Integrals']);
  hub('English', ['Essay', 'Commas', 'Poems']);
  hub('Physics', ['Kinematics', 'Energy', 'Torque']);
  hub('Tiny', ['One']);
  ['Chapter 6', 'Chapter 8'].forEach(u => [1, 2].forEach(k => add(`School/AP CALCULUS BC-Rivera/Canvas/${u}/Files/Page ${k}.md`, 0)));
  ['Weekend', 'Haircut'].forEach(t => add(`Life/${t}.md`, 1));
  return { nodes, edges: edges.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]), clusters: [{ name: 'School', count: 0 }, { name: 'Life', count: 0 }] };
}

test('course folders read as names, and subjects come from them', () => {
  assert.deepEqual(courseName('COLLEGE ANAT PHYSIOLOGY I-Morgan'), { name: 'College Anat Physiology I', detail: 'Morgan' });
  assert.deepEqual(courseName('AP CALCULUS BC-Rivera'), { name: 'AP Calculus BC', detail: 'Rivera' });
  assert.deepEqual(courseName('School Library'), { name: 'School Library', detail: '' });
  assert.equal(subjectOf('AP Calculus BC'), 'Math');
  assert.equal(subjectOf('College Anat Physiology I'), 'Science');
  assert.equal(subjectOf('School Library'), 'School life');
  assert.equal(subjectOf('Gifts'), null);
});

test('notes gather into folders, topics and one Other per arm', () => {
  const { nodes, edges, clusters } = vault();
  const { groups, groupOf, subjects } = buildGroups(nodes, edges, clusters);
  const byName = name => groups.find(g => g.name === name);
  assert.equal(byName('AP Calculus BC').kind, 'folder');
  assert.deepEqual(byName('AP Calculus BC').units.map(u => [u.name, u.members.length]), [['Chapter 6', 2], ['Chapter 8', 2]]);
  assert.equal(byName('Calculus').members.length, 4);
  assert.equal(byName('Calculus').kind, 'topic');
  // a hub with too few chats merges into Other, and Other comes last in its arm
  assert.equal(byName('Tiny'), undefined);
  const school = groups.filter(g => g.cluster === 0);
  assert.equal(school[school.length - 1].name, 'Other');
  assert.equal(school[school.length - 1].members.length, 2);
  assert.deepEqual(groups.filter(g => g.cluster === 1).map(g => g.name), ['Other']);
  // every note is in exactly one group
  assert.equal(groups.reduce((s, g) => s + g.members.length, 0), nodes.length);
  nodes.forEach((_, i) => assert.ok(groups[groupOf[i]].members.includes(i)));
  // School names Math, Science and English, so it gets subjects; Life doesn't
  assert.deepEqual(subjects.filter(s => s.cluster === 0).map(s => s.name), ['English', 'Math', 'Science', 'Other']);
  assert.deepEqual(subjects.find(s => s.name === 'Math').groups.map(id => groups[id].name).sort(), ['AP Calculus BC', 'Calculus']);
  assert.equal(subjects.filter(s => s.cluster === 1).length, 0);
});

test('grouping and the grouped layout are deterministic', () => {
  const { nodes, edges, clusters } = vault();
  const a = buildGroups(nodes, edges, clusters), b = buildGroups(nodes, edges, clusters);
  assert.deepEqual([...a.groupOf], [...b.groupOf]);
  const p = layoutGalaxy(nodes, edges, clusters, { groupOf: a.groupOf }).positions;
  const q = layoutGalaxy(nodes, edges, clusters, { groupOf: a.groupOf }).positions;
  assert.deepEqual([...p], [...q]);
  assert.ok([...p].every(Number.isFinite));
});
