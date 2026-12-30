import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRouter } from '../scripts/llm-router.mjs';

const response = answer => ({ ok: true, json: async () => ({ message: { content: answer }, done: true }) });
function cloud() {
  const calls = [];
  return { calls, targets: ['chatgpt', 'claude'], call: async (name, args) => {
    calls.push({ name, args });
    return name === 'delegation_result' ? { ok: true, status: 'done', answer: 'Cloud answer' }
      : { ok: true, status: 'working', job: '12345678' };
  } };
}

test('known short routines use the configured local model, preserving messages', async () => {
  const d = cloud(), calls = [];
  const route = createRouter({ env: {}, settings: { model: 'qwen3:8b' }, delegation: d, fetchImpl: async (url, opts) => {
    calls.push({ url, ...opts }); return response('<think>private reasoning</think>Local answer');
  } });
  for (const kind of ['summary', 'short-summary', 'tagging', 'tags', 'title', 'nudge', 'transcript-cleanup']) {
    assert.deepEqual(await route('Small task', { kind }), { answer: 'Local answer', provider: 'ollama', model: 'qwen3:8b' });
  }
  const messages = [{ role: 'system', content: 'Return only the result' }, { role: 'user', content: 'Summarize this' }];
  await route(messages, { kind: 'summary' });
  const body = JSON.parse(calls.at(-1).body);
  assert.deepEqual(body.messages, messages);
  assert.equal(body.model, 'qwen3:8b');
  assert.equal(body.stream, false);
  assert.equal(body.think, false);
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(d.calls.length, 0);
});

test('advanced, school, unknown and large-context jobs go directly to ChatGPT and wait for the answer', async () => {
  const d = cloud();
  const route = createRouter({ env: {}, settings: { maxLocalChars: 40, maxLocalContext: 10 }, delegation: d,
    fetchImpl: async () => assert.fail('cloud work must not wake Ollama') });
  for (const kind of ['advanced', 'school', 'unit-guide', 'study-pack', 'test-prep', 'unknown', undefined]) {
    assert.equal((await route('Make a guide', { kind })).provider, 'chatgpt');
  }
  await route('x'.repeat(41), { kind: 'summary' });
  await route('short', { kind: 'summary', contextSize: 11 });
  assert.equal(d.calls.at(-2).args.depth, 'normal');
  assert.equal(d.calls.length, 18);
  assert.ok(d.calls.filter(c => c.name !== 'delegation_result').every(c => c.name === 'ask_chatgpt'));
  assert.deepEqual(d.calls.at(-1).args, { job: '12345678', wait_seconds: 110 });
});

test('the local request timeout aborts before cloud fallback', async () => {
  const d = cloud();
  const route = createRouter({ env: {}, settings: { timeoutMs: 5 }, delegation: d,
    fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
      const keepAlive = setTimeout(() => reject(new Error('request did not abort')), 30000);
      signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason); }, { once: true });
    }) });
  assert.equal((await route('Short task', { kind: 'summary' })).provider, 'chatgpt');
  assert.equal(d.calls[0].args.depth, 'quick');
});

test('the router uses the real delegation adapter with a synthetic signed-in CLI', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-router-cli-'));
  // The detached runner publishes its answer just before exiting. Async retries let Windows release its cwd.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
  const jobs = join(dir, '.pipeline', 'delegations'), index = join(dir, 'brain-index.json');
  mkdirSync(jobs, { recursive: true });
  const cli = join(dir, 'fake-codex.mjs');
  writeFileSync(cli, `import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    if (args.includes('--help')) { console.log('--json --color'); process.exit(0); }
    let input = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { input += d; });
    process.stdin.on('end', () => {
      writeFileSync(args[args.indexOf('--output-last-message') + 1], 'Synthetic cloud answer: ' + input.split('\\n')[0]);
    });`);
  writeFileSync(join(jobs, 'settings.json'), JSON.stringify({ chatgpt: { path: cli }, claude: { off: true } }));
  const route = createRouter({ env: {}, brain: { index, arms: 'School' },
    fetchImpl: async () => assert.fail('advanced work must skip Ollama') });
  const r = await route('Make a study pack from the indexed notes', { kind: 'study-pack', contextSize: 50_000 });
  assert.equal(r.provider, 'chatgpt');
  assert.match(r.answer, /Synthetic cloud answer: .*asks, for the user: Make a study pack/);

  const deepD = { calls: [], targets: ['chatgpt'], call: async (name, args) => {
    deepD.calls.push({ name, args });
    return name === 'delegation_result' ? { ok: true, status: 'done', answer: 'Deep answer', model: 'gpt-6.3-astra' }
      : { ok: true, status: 'working', job: 'abcd1234' };
  } };
  const deepRoute = createRouter({ env: {}, delegation: deepD, fetchImpl: async () => assert.fail('deep work must skip Ollama') });
  const deepRes = await deepRoute('Write guide', { kind: 'unit-guide', depth: 'deep', newChat: true });
  assert.equal(deepD.calls[0].args.depth, 'deep');
  assert.equal(deepD.calls[0].args.new_chat, true);
  assert.equal(deepRes.model, 'gpt-6.3-astra');
});

test('local size boundary is inclusive and actual prompt size cannot be understated', async () => {
  let local = 0;
  const d = cloud();
  const route = createRouter({ env: {}, settings: { maxLocalChars: 100, maxLocalContext: 5 }, delegation: d,
    fetchImpl: async () => { local++; return response('local'); } });
  await route('x'.repeat(20), { kind: 'summary', contextSize: 5 });
  await route('x'.repeat(21), { kind: 'summary', contextSize: 0 });
  assert.equal(local, 1);
  assert.equal(d.calls[0].name, 'ask_chatgpt');
});

test('game mode skips Ollama and is rechecked for each job; settings can select Claude', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-router-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const jobs = join(dir, 'delegations'), flag = join(dir, 'gaming.flag');
  mkdirSync(jobs);
  writeFileSync(join(jobs, 'settings.json'), JSON.stringify({ router: { cloud: 'claude', model: 'qwen3:4b' } }));
  const d = cloud(); let local = 0;
  const route = createRouter({ env: {}, jobs, delegation: d, fetchImpl: async () => { local++; return response('local'); } });
  writeFileSync(flag, 'gaming');
  assert.deepEqual(await route('A reminder', { kind: 'nudge' }), { answer: 'Cloud answer', provider: 'claude', model: 'claude', fallback: 'game mode' });
  assert.equal(local, 0);
  assert.equal(d.calls[0].name, 'ask_claude');
  rmSync(flag);
  assert.equal((await route('A reminder', { kind: 'nudge' })).model, 'qwen3:4b');
  assert.equal(local, 1);
});

test('unavailable, missing-model, timed-out, invalid, empty and incomplete local replies fall back', async () => {
  const failures = [async () => { throw new Error('ECONNREFUSED'); }, async () => ({ ok: false, status: 404 }),
    async () => { throw new DOMException('Timed out', 'TimeoutError'); },
    async () => ({ ok: true, json: async () => { throw new Error('invalid JSON'); } }),
    async () => response(''), async () => response('<think>nothing else</think>'),
    async () => ({ ok: true, json: async () => ({ message: { content: 'partial' }, done_reason: 'length' }) })];
  for (const fetchImpl of failures) {
    const d = cloud(), route = createRouter({ env: {}, fetchImpl, delegation: d });
    assert.equal((await route('Title this', { kind: 'title' })).fallback, 'Ollama unavailable');
    assert.equal(d.calls[0].name, 'ask_chatgpt');
  }
});

test('cloud failures surface without retrying or switching assistants; bad settings and inputs fail clearly', async () => {
  const calls = [];
  const route = createRouter({ env: {}, delegation: { call: async name => { calls.push(name); return { ok: false, error: 'daily limit' }; } } });
  await assert.rejects(route('Advanced task'), /daily limit/);
  assert.deepEqual(calls, ['ask_chatgpt']);
  await assert.rejects(createRouter({ env: {} })('Advanced task'), /configure SECOND_BRAIN_INDEX/);
  for (const settings of [{ maxLocalChars: -1 }, { timeoutMs: 0 }, { cloud: 'other' }, { ollama: 'https://example.invalid' }])
    assert.throws(() => createRouter({ env: {}, settings }), /router/);
  await assert.rejects(route('', { kind: 'title' }), /nonempty/);
  await assert.rejects(route('task', { contextSize: -1 }), /contextSize/);
  await assert.rejects(route([{ role: 'user', content: {} }]), /text messages/);
});
