import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODERN, LEGACY } from '../scripts/brain-mcp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'sb-mcp-'));
const notes = join(root, 'examples/sample-vault'), index = join(dir, 'index.json'), inbox = join(dir, 'Inbox');
execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', join(dir, 'page.html'), '--index', index], { encoding: 'utf8' });

// The server over its real stdio: one JSON message per line each way.
function start(...args) {
  const child = spawn(process.execPath, [join(root, 'scripts/brain-mcp.mjs'), '--index', index, '--notes', notes, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [], waiting = [];
  let buf = '', stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  child.stdout.on('data', d => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      lines.push(line);
      const msg = JSON.parse(line);   // every line on stdout must be one JSON message
      const k = waiting.findIndex(w => w.id === msg.id);
      if (k >= 0) waiting.splice(k, 1)[0].resolve(msg);
    }
  });
  let n = 0;
  const send = obj => child.stdin.write(JSON.stringify(obj) + '\n');
  const request = (method, params, id = ++n) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}; stderr: ${stderr}`)), 5000);
    waiting.push({ id, resolve: m => { clearTimeout(timer); resolve(m); } });
    send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
  });
  const exited = new Promise(r => child.on('exit', code => r(code)));
  return { child, send, request, lines, exited, raw: s => child.stdin.write(s), stderr: () => stderr };
}
const modern = (extra = {}) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1' } }, ...extra });

test('MCP 2026-07-28: discover, list, call, each request standing on its own', async () => {
  const s = start('--arms', 'Lab, Atlas', '--inbox', inbox);
  const d = await s.request('server/discover', modern());
  assert.equal(d.result.resultType, 'complete');
  assert.deepEqual(d.result.supportedVersions, MODERN);
  assert.deepEqual(d.result.capabilities, { tools: {} });
  assert.equal(d.result._meta['io.modelcontextprotocol/serverInfo'].name, 'second-brain');
  assert.equal(typeof d.result.ttlMs, 'number');
  assert.equal(d.result.cacheScope, 'private');
  assert.match(d.result.instructions, /Second Brain/);

  const list = await s.request('tools/list', modern());
  assert.equal(list.result.resultType, 'complete');
  assert.deepEqual(list.result.tools.map(t => t.name), ['search_brain', 'read_note', 'related_notes', 'recent_notes', 'brain_status', 'note_to_brain', 'share_notes', 'run_tool']);
  assert.match(list.result.tools[0].inputSchema.properties.arm.description, /Shared arms: Lab, Atlas\./);
  assert.equal(list.result.tools[0].annotations.readOnlyHint, true);
  assert.deepEqual((await s.request('tools/list', modern())).result.tools, list.result.tools, 'the same order every time');

  const found = await s.request('tools/call', modern({ name: 'search_brain', arguments: { query: 'argon purge', limit: 3 } }));
  assert.equal(found.result.resultType, 'complete');
  assert.equal(found.result.isError, undefined);
  assert.deepEqual(JSON.parse(found.result.content[0].text), found.result.structuredContent);
  assert.ok(found.result.structuredContent.results.length && found.result.structuredContent.results.every(r => ['Lab', 'Atlas'].includes(r.arm)));
  const first = found.result.structuredContent.results[0];
  const read = await s.request('tools/call', modern({ name: 'read_note', arguments: { path: first.path, section: first.section_index } }));
  assert.equal(read.result.structuredContent.ok, true);

  // a mistake in the arguments is a tool error the model can read; an unknown tool is a protocol error
  const bad = await s.request('tools/call', modern({ name: 'search_brain', arguments: { query: 'argon', limit: 99 } }));
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /limit must be at most 8/);
  const refused = await s.request('tools/call', modern({ name: 'search_brain', arguments: { query: 'argon', arm: 'Physics' } }));
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /isn't shared/);
  const unknown = await s.request('tools/call', modern({ name: 'delete_everything', arguments: {} }));
  assert.equal(unknown.error.code, -32602);

  // a proposal lands in the inbox under the client's name
  const note = await s.request('tools/call', modern({ name: 'note_to_brain', arguments: { text: 'Order more argon before the next purge.', title: 'Argon order' } }));
  assert.equal(note.result.structuredContent.ok, true);
  const file = readdirSync(inbox).find(f => /Argon order/.test(f));
  assert.match(readFileSync(join(inbox, file), 'utf8'), /^source: test-client$/m);

  // the protocol version and capabilities belong on every request
  const versionless = await s.request('tools/list', { _meta: {} });
  assert.equal(versionless.error.code, -32602);
  const old = await s.request('tools/list', modern({ _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01', 'io.modelcontextprotocol/clientCapabilities': {} } }));
  assert.equal(old.error.code, -32022);
  assert.deepEqual(old.error.data, { supported: MODERN, requested: '1900-01-01' });
  const nocaps = await s.request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } });
  assert.equal(nocaps.error.code, -32602);
  assert.equal((await s.request('ping', modern())).error.code, -32601, 'ping is gone in this version');
  s.child.stdin.end();
  assert.equal(await s.exited, 0);
  assert.ok(s.lines.every(l => JSON.parse(l).jsonrpc === '2.0'));
});

test('earlier versions: the initialize handshake, results without resultType', async () => {
  const s = start('--arms', '*');
  const init = await s.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old-client', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.equal(init.result.serverInfo.name, 'second-brain');
  assert.equal(init.result.resultType, undefined);
  s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.deepEqual((await s.request('ping')).result, {});
  const list = await s.request('tools/list', {});
  assert.equal(list.result.resultType, undefined);
  assert.deepEqual(list.result.tools.map(t => t.name), ['search_brain', 'read_note', 'related_notes', 'recent_notes', 'brain_status', 'share_notes', 'run_tool'], 'no note_to_brain without an inbox');
  const call = await s.request('tools/call', { name: 'brain_status', arguments: {} });
  assert.equal(call.result.structuredContent.ok, true);
  assert.equal(call.result.structuredContent.shared_arms.length, 7);
  // a version it doesn't know gets its newest earlier one; 2024-11-05 gets no structuredContent
  const s2 = start('--arms', 'Lab');
  assert.equal((await s2.request('initialize', { protocolVersion: '2023-01-01', capabilities: {}, clientInfo: { name: 'x' } })).result.protocolVersion, LEGACY[0]);
  const s3 = start('--arms', 'Lab');
  await s3.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'x' } });
  const plain = await s3.request('tools/call', { name: 'recent_notes', arguments: { limit: 2 } });
  assert.equal(plain.result.structuredContent, undefined);
  assert.equal(JSON.parse(plain.result.content[0].text).notes.length, 2);
  for (const x of [s, s2, s3]) x.child.stdin.end();
  assert.deepEqual(await Promise.all([s.exited, s2.exited, s3.exited]), [0, 0, 0]);
});

test('bad input: parse errors, requests before any version, notifications get no answer', async () => {
  const s = start();
  s.raw('{not json\n');
  s.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
  const early = await s.request('tools/list', {});
  assert.equal(early.error.code, -32602);
  assert.match(early.error.message, /protocolVersion/);
  // with no arms shared it still answers, and says what to do
  const status = await s.request('tools/call', modern({ name: 'brain_status', arguments: {} }));
  assert.match(status.result.structuredContent.note, /No part of the Second Brain is shared/);
  const search = await s.request('tools/call', modern({ name: 'search_brain', arguments: { query: 'argon' } }));
  assert.equal(search.result.isError, true);
  s.child.stdin.end();
  await s.exited;
  const parsed = s.lines.map(l => JSON.parse(l));
  assert.equal(parsed[0].error.code, -32700);
  assert.equal(parsed.length, 4, 'nothing for the notification');
});

test('run_tool reaches tools by name, with the same checks', async () => {
  const s = start('--arms', 'Lab, Atlas');
  const call = (args) => s.request('tools/call', modern({ name: 'run_tool', arguments: args })).then(r => r.result);
  assert.match((await s.request('server/discover', modern())).result.instructions, /use run_tool/);
  const names = (await call({})).structuredContent.tools;
  assert.ok(names.includes('search_brain') && !names.includes('run_tool'));
  const help = (await call({ name: 'search_brain' })).structuredContent;
  assert.ok(help.inputSchema.properties.query);
  const found = (await call({ name: 'search_brain', arguments: { query: 'argon purge', limit: 3 } })).structuredContent;
  assert.ok(found.results.length && found.results.every(r => ['Lab', 'Atlas'].includes(r.arm)));
  const refused = await call({ name: 'search_brain', arguments: { query: 'argon', arm: 'Physics' } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /isn't shared/);
  const bad = await call({ name: 'search_brain', arguments: { query: 'argon', limit: 99 } });
  assert.match(bad.content[0].text, /limit must be at most 8/);
  const unknown = await call({ name: 'delete_everything', arguments: {} });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /No tool delete_everything/);
  s.child.stdin.end(); await s.exited;
});

test('task board over MCP: offered with --board, posts and reads back', async () => {
  const s = start('--board', join(dir, 'board.json'), '--client', 'chatgpt', '--delegate', 'off');
  const tools = (await s.request('tools/list', modern())).result.tools.map(t => t.name);
  for (const n of ['task_board', 'post_task', 'update_task']) assert.ok(tools.includes(n), n);
  const posted = await s.request('tools/call', modern({ name: 'post_task', arguments: { title: 'Check the Ender', for: 'claude' } }));
  const task = JSON.parse(posted.result.content[0].text).task;
  assert.equal(task.from, 'argon');
  const listed = await s.request('tools/call', modern({ name: 'task_board', arguments: { for: 'claude' } }));
  assert.equal(JSON.parse(listed.result.content[0].text).tasks[0].id, task.id);
  s.child.stdin.end(); await s.exited;
});
