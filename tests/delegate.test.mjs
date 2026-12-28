import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCli, codexArgs, codexThread, claudeArgs, claudeBgArgs, claudeChatSettings, chatNotes, createDelegation, why, prompt, replyIn, currentChat, readChats, contextSize } from '../scripts/delegate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'sb-delegate-'));
const notes = join(root, 'examples/sample-vault'), index = join(dir, 'index.json');
const handoffs = join(dir, 'Handoffs'), jobs = join(dir, 'jobs');
execFileSync(process.execPath, [join(root, 'scripts/build-brain.mjs'), notes, '--out', join(dir, 'page.html'), '--index', index], { encoding: 'utf8' });

// Stand-ins for codex and claude: they answer from the message on stdin (or after --) and report how they were started.
const STDIN = `let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', d => { input += d; });
const task = text => text.split('\\n')[0].replace(/^.*? asks, for the user: /, '');
const later = ms => new Promise(r => setTimeout(r, ms));`;
const fakeCodex = join(dir, 'fake-codex.mjs'), fakeClaude = join(dir, 'fake-claude.mjs');
const claudeHome = join(dir, 'claude-home');
// GitHub for builds: a bare repository with main, and the app's clone of it
const hasGit = spawnSync('git', ['--version']).status === 0;
const remote = join(dir, 'remote.git'), repo = join(dir, 'repo');
if (hasGit) {
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '--quiet', '--bare', remote);
  git('clone', '--quiet', remote, repo);
  writeFileSync(join(repo, 'README.md'), 'Second Brain\n');
  git('-C', repo, 'add', '-A');
  git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', 'start');
  git('-C', repo, 'push', '--quiet', 'origin', 'HEAD:main');
}
writeFileSync(fakeCodex, `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log('Usage: codex exec [OPTIONS] [PROMPT]\\n      --json\\n      --ephemeral\\n      --color <COLOR>\\n      --add-dir <DIR>'); process.exit(0); }
${STDIN}
process.stdin.on('end', async () => {
  const t = task(input), mcp = args.find(a => a.startsWith('mcp_servers=')) || '';
  const r = args.indexOf('resume'), thread = r >= 0 ? args[r + 1] : randomUUID();
  if (r >= 0 && thread === 'gone') { process.stderr.write('Error: thread not found: gone\\n'); process.exit(1); }
  if (args.includes('--json')) console.log(JSON.stringify({ type: 'thread.started', thread_id: thread }));
  if (args.includes('workspace-write')) {
    const at = args.includes('--add-dir') ? args[args.indexOf('--add-dir') + 1] : process.cwd();
    if (!t.includes('NOCHANGE')) writeFileSync(join(at, 'shared.txt'), 'shared notes\\n');
    const facts = ['write', args.includes('--add-dir') && 'add-dir', !mcp && 'no-brain', !args.includes('features.shell_tool=false') && 'shell',
      input.includes('npm test') && input.includes(at) && 'build-note', process.cwd().endsWith('Atlas') && 'atlas'].filter(Boolean);
    writeFileSync(args[args.indexOf('--output-last-message') + 1], 'codex built: ' + t + ' [' + facts.join(' ') + ']\\n');
    return;
  }
  if (t.includes('FAIL')) { console.log(JSON.stringify({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again in 2 hours." } })); process.exit(1); }
  if (t.includes('SLOW')) await later(1500);
  const facts = [args.includes('read-only') && 'read-only', /"--delegate","off"/.test(mcp) && 'no-handback', mcp.includes('"--arms","*"') && 'all-arms',
    args.includes('--json') && 'json', !args.includes('--ephemeral') && 'saved', args.includes('features.shell_tool=false') && 'no-shell', args.at(-1) === '-' && 'stdin',
    r >= 0 && 'resumed', input.includes('is writing to you') && 'first', process.cwd().endsWith('Atlas') && 'chat-folder'].filter(Boolean);
  writeFileSync(args[args.indexOf('--output-last-message') + 1], 'codex did: ' + t + ' [' + facts.join(' ') + ']\\n');
});
`);
// claude: -p answers on stdout; --bg keeps a transcript and an agents list under CLAUDE_CONFIG_DIR, like the real one
writeFileSync(fakeClaude, `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
const args = process.argv.slice(2), home = process.env.CLAUDE_CONFIG_DIR, list = join(home, 'agents.json'), proj = join(home, 'projects', 'C--chats');
const agents = () => (existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : []);
${STDIN}
if (args[0] === 'agents') { console.log(JSON.stringify(agents())); process.exit(0); }
if (args[0] === 'stop' || args[0] === 'rm') {
  const all = agents(), i = all.findIndex(e => e.id === args[1]);
  if (i >= 0) { if (args[0] === 'stop') all[i].state = 'stopped'; else all.splice(i, 1); }
  writeFileSync(list, JSON.stringify(all)); process.exit(0);
}
if (args.includes('--bg')) {
  const message = args[args.indexOf('--') + 1] || '', t = task(message);
  if (t.includes('NOBG')) { console.error('Error: Workspace not trusted'); process.exit(1); }
  // like the real one: --mcp-config and --tools don't reach a background session; .mcp.json in its folder does
  if (args.includes('--mcp-config') || args.includes('--tools')) { console.error('flags a background session drops'); process.exit(1); }
  const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'));
  const b = JSON.parse(readFileSync('.mcp.json', 'utf8')).mcpServers.brain.args;
  let sid = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : randomUUID();
  const all = agents(), id = randomBytes(4).toString('hex');
  const resumed = args.includes('--resume') && !all.some(e => e.sessionId === sid);
  if (args.includes('--resume') && !resumed) { console.log('note: session is already running in the background, so this started a copy'); sid = randomUUID(); }
  const facts = ['live', settings.remoteControlAtStartup === true && 'remote-control', b[b.indexOf('--delegate') + 1] === 'off' && 'no-handback',
    settings.enabledMcpjsonServers?.includes('brain') && settings.permissions?.allow?.includes('mcp__brain') && 'brain',
    settings.permissions?.deny?.includes('Bash') && settings.permissions.deny.includes('Write') && 'no-built-in-tools',
    args[args.indexOf('--permission-mode') + 1] === 'dontAsk' && 'dont-ask', existsSync('CLAUDE.md') && 'notes',
    /WaitForMcpServers/.test(message) && 'waits', resumed && 'resumed', message.includes('is writing to you') && 'first'].filter(Boolean);
  mkdirSync(proj, { recursive: true });
  const reply = t.includes('FAIL') ? 'Claude AI usage limit reached|1765400000' : 'claude did: ' + t + ' [' + facts.join(' ') + ']';
  appendFileSync(join(proj, sid + '.jsonl'), [{ type: 'user', message: { role: 'user', content: message } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', name: 'mcp__brain__search_brain', input: {} }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'notes' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: reply }] } }].map(e => JSON.stringify(e)).join('\\n') + '\\n');
  all.push({ id, kind: 'background', sessionId: sid, state: 'blocked', status: 'idle', name: args[args.indexOf('--name') + 1] });
  writeFileSync(list, JSON.stringify(all));
  console.log('backgrounded · ' + id + ' · ' + args[args.indexOf('--name') + 1]);
  process.exit(0);
}
process.stdin.on('end', async () => {
  const t = task(input);
  if (t.includes('FAIL')) { console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached|1765400000' })); process.exit(1); }
  const b = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.brain.args;
  const facts = ['headless', b[b.indexOf('--delegate') + 1] === 'off' && 'no-handback', args[args.indexOf('--tools') + 1] === '' && 'no-built-in-tools',
    args.includes('--strict-mcp-config') && 'strict', args[args.indexOf('--permission-mode') + 1] === 'dontAsk' && 'dont-ask'].filter(Boolean);
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'claude did: ' + t + ' [' + facts.join(' ') + ']', num_turns: 2 }));
});
`);
mkdirSync(jobs, { recursive: true });
writeFileSync(join(jobs, 'settings.json'), JSON.stringify({ chatgpt: { path: fakeCodex }, claude: { path: fakeClaude }, max_running: 3, repo }));

// the server over its real stdio
function start(...args) {
  const child = spawn(process.execPath, [join(root, 'scripts/brain-mcp.mjs'), '--index', index, '--notes', notes, '--arms', '*', '--handoffs', handoffs,
    '--delegations', jobs, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome, SECOND_BRAIN_DELEGATE_POLL_MS: '150' } });
  const waiting = [];
  let buf = '', stderr = '', n = 0;
  child.stderr.on('data', d => { stderr += d; });
  child.stdout.on('data', d => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
      const k = waiting.findIndex(w => w.id === msg.id);
      if (k >= 0) waiting.splice(k, 1)[0].resolve(msg);
    }
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++n;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}; stderr: ${stderr}`)), 30_000);
    waiting.push({ id, resolve: m => { clearTimeout(timer); resolve(m); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1' } }, ...params } }) + '\n');
  });
  const call = async (name, args) => {
    const r = (await request('tools/call', { name, arguments: args })).result;
    return { error: r.isError ? r.content[0].text : null, ...(r.structuredContent || {}) };
  };
  return { child, request, call, stop: () => child.stdin.end() };
}

test('finding codex and claude: PATH, npm shims on Windows, a path from settings', () => {
  const bin = mkdtempSync(join(tmpdir(), 'sb-bin-'));
  const pkg = join(bin, 'node_modules', '@openai', 'codex', 'bin');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'codex.js'), '');
  writeFileSync(join(bin, 'node.exe'), '');
  writeFileSync(join(bin, 'codex.cmd'), '@ECHO off\r\nGOTO start\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n'
    + 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  const home = mkdtempSync(join(tmpdir(), 'sb-home-'));
  const win = { PATH: bin, USERPROFILE: home };
  assert.deepEqual(findCli('chatgpt', { env: win, platform: 'win32' }), { cmd: process.execPath, pre: [join(pkg, 'codex.js')], path: join(pkg, 'codex.js') });
  assert.equal(findCli('claude', { env: win, platform: 'win32' }), null, 'nothing there');
  assert.deepEqual(findCli('claude', { path: fakeClaude }), { cmd: process.execPath, pre: [fakeClaude], path: fakeClaude });
  assert.equal(findCli('claude', { path: join(dir, 'nowhere.exe'), env: win, platform: 'win32' }), null);
  // the Codex app's own codex.exe, in a folder named by a hash that changes with each update: the newest one
  const local = mkdtempSync(join(tmpdir(), 'sb-local-'));
  for (const [hash, at] of [['5449c1f0f26f1f98', 1_000_000], ['a1b2c3d4e5f60718', 2_000_000]]) {
    mkdirSync(join(local, 'OpenAI', 'Codex', 'bin', hash), { recursive: true });
    writeFileSync(join(local, 'OpenAI', 'Codex', 'bin', hash, 'codex.exe'), '');
    utimesSync(join(local, 'OpenAI', 'Codex', 'bin', hash, 'codex.exe'), at, at);
  }
  const app = join(local, 'OpenAI', 'Codex', 'bin', 'a1b2c3d4e5f60718', 'codex.exe');
  assert.deepEqual(findCli('chatgpt', { env: { PATH: '', USERPROFILE: home, LOCALAPPDATA: local }, platform: 'win32' }), { cmd: app, pre: [], path: app });
  assert.deepEqual(findCli('chatgpt', { path: join(local, 'gone', 'codex.exe'), env: { PATH: '', USERPROFILE: home, LOCALAPPDATA: local }, platform: 'win32' }).path, app,
    'a path in settings that an update removed falls back to the search');
  assert.equal(createDelegation({ jobs: join(dir, 'none'), brain: { index }, env: { PATH: '', USERPROFILE: home }, platform: 'win32' }), null, 'no hand-offs when neither is installed');
});

test('how each assistant is started: read-only, only the Second Brain, no hand-back, in a chat he can open', () => {
  const brain = { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\sb\\scripts\\brain-mcp.mjs', '--delegate', 'off'] };
  const a = codexArgs({ brain, out: 'last.txt', help: '--json --ephemeral --color' });
  assert.deepEqual(a.slice(0, 4), ['exec', '--skip-git-repo-check', '--sandbox', 'read-only']);
  assert.ok(a.includes('--json') && a.at(-1) === '-' && a.includes('features.shell_tool=false'));
  assert.ok(!a.includes('--ephemeral'), 'saved, so the thread shows in the Codex app');
  assert.ok(a.includes('mcp_servers={brain = {command = "C:\\\\Program Files\\\\nodejs\\\\node.exe", args = ["C:\\\\sb\\\\scripts\\\\brain-mcp.mjs","--delegate","off"], startup_timeout_sec = 60, tool_timeout_sec = 120, default_tools_approval_mode = "approve"}}'));
  assert.deepEqual(codexArgs({ brain, out: 'x', help: '--json', resume: 'abc' }).slice(-3), ['resume', 'abc', '-'], 'carrying on a thread');
  assert.ok(!codexArgs({ brain, out: 'x', full: false }).includes('features.shell_tool=false'), 'the fallback for an older Codex');
  assert.ok(codexArgs({ brain, out: 'x', depth: 'deep' }).includes('model_reasoning_effort="high"'));
  const b = codexArgs({ out: 'x', help: '--json --add-dir', build: 'C:\\builds\\1' });
  assert.deepEqual(b.slice(0, 6), ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--add-dir', 'C:\\builds\\1'], 'a build writes in its copy only');
  assert.ok(!b.some(a => /mcp_servers|shell_tool/.test(a)), 'with commands, and without the Second Brain');
  assert.ok(!codexArgs({ out: 'x', help: '--json', build: 'C:\\b' }).includes('--add-dir'), 'an older Codex runs in the copy instead');
  assert.equal(codexThread('{"type":"thread.started","thread_id":"01a2625a-f9e0-7c12-a122-2c5a8e830472"}\n{"type":"turn.started"}'), '01a2625a-f9e0-7c12-a122-2c5a8e830472');
  assert.equal(codexThread('session id: 0199a213-81c0-7800-8aa1-bbab2a035a53\n'), '0199a213-81c0-7800-8aa1-bbab2a035a53');
  const c = claudeArgs({ mcpFile: 'm.json', depth: 'deep' });
  for (const [flag, value] of [['--tools', ''], ['--allowedTools', 'mcp__brain'], ['--permission-mode', 'dontAsk'], ['--model', 'opus'], ['--mcp-config', 'm.json']])
    assert.equal(c[c.indexOf(flag) + 1], value, flag);
  assert.ok(c.includes('--strict-mcp-config') && c.includes('-p'));
  const g = claudeBgArgs({ settingsFile: 's.json', resume: 'sid', message: 'ChatGPT asks, for the user: hi' });
  assert.deepEqual(g.slice(0, 3), ['--resume', 'sid', '--bg']);
  assert.deepEqual(g.slice(-2), ['--', 'ChatGPT asks, for the user: hi'], 'the message after --, so no option takes it');
  assert.ok(!g.includes('--tools') && !g.includes('--mcp-config'), 'a background session drops these');
  const set = claudeChatSettings();
  assert.equal(set.remoteControlAtStartup, true);
  assert.deepEqual(set.enabledMcpjsonServers, ['brain']);
  assert.ok(set.permissions.deny.includes('Bash') && set.permissions.allow.includes('mcp__brain'));
  assert.match(chatNotes('claude'), /WaitForMcpServers/);
  assert.doesNotMatch(chatNotes('chatgpt'), /WaitForMcpServers/);
  const p = prompt({ to: 'chatgpt', from: 'Claude', task: 'Summarize unit 4.', context: 'He has a test Friday.' }, { now: new Date(2026, 11, 10) });
  assert.match(p, /^Claude asks, for the user: Summarize unit 4\.\n/, 'the task first, so it names the chat');
  assert.match(p, /\(Claude is writing to you, ChatGPT, for the user/);
  assert.ok(p.length < 700, 'short, as the first message is the chat\'s title in the Codex app');
  assert.match(p, /open this chat in the Codex desktop app \(local project "Atlas"\)/);
  assert.match(p, /He has a test Friday/);
  assert.match(p, /Thursday, December 10, 2026/);
  const next = prompt({ to: 'claude', from: 'ChatGPT', task: 'And unit 5?' }, { first: false, now: new Date(2026, 11, 10) });
  assert.doesNotMatch(next, /is writing to you/);
  assert.match(next, /WaitForMcpServers/, 'each time the session starts again');
  assert.match(next, /^ChatGPT asks, for the user: And unit 5\?/);
});

test('reading Claude\'s answer from its session, and which chat carries on', () => {
  const sent = 'ChatGPT asks, for the user: list my tests';
  const lines = [
    { type: 'user', message: { content: 'earlier' } }, { type: 'assistant', message: { content: [{ type: 'text', text: 'old answer' }] } },
    { type: 'user', message: { content: sent } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Checking your notes.' }, { type: 'tool_use', name: 'mcp__brain__upcoming' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Anatomy test Friday.' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Physics quiz Monday.' }] } },
    { type: 'user', message: { content: 'thanks! (the user, typing in the app)' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Any time.' }] } },
  ].map(e => JSON.stringify(e)).join('\n');
  assert.equal(replyIn(lines, sent), 'Anatomy test Friday.\n\nPhysics quiz Monday.');
  assert.equal(replyIn(lines, 'not sent'), null);
  assert.equal(replyIn(lines.split('\n').slice(0, 4).join('\n'), sent), '', 'no answer yet');
  const chats = { chatgpt: { id: 't1', dir: 'Atlas', turns: 30, tokens: 20_000, day: '2026-12-01' }, claude: { id: 's1', dir: 'Atlas', turns: 2, tokens: 61_000 } };
  assert.equal(currentChat(chats, 'chatgpt').id, 't1', 'carried on, whatever the day or count');
  assert.equal(currentChat(chats, 'chatgpt', { fresh: true }), null, 'a new topic');
  assert.equal(currentChat(chats, 'chatgpt', { turns: 30 }), null, 'a cap on messages, where set');
  assert.equal(currentChat(chats, 'claude'), null, 'so long that each message would cost a lot');
  assert.equal(currentChat({ chatgpt: { id: 't0', day: '2026-12-10', turns: 2 } }, 'chatgpt'), null, 'a chat from the old folder');
  assert.equal(contextSize([{ type: 'assistant', message: { usage: { input_tokens: 9, cache_read_input_tokens: 40_000 } } },
    { type: 'assistant', message: { usage: { input_tokens: 12, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 900, output_tokens: 300 } } }]
    .map(e => JSON.stringify(e)).join('\n')), 51_212, "the latest reply's context");
});

test('failures read as something the user can act on', () => {
  assert.match(why('chatgpt', "ERROR: You've hit your usage limit."), /ChatGPT usage limit/);
  assert.match(why('claude', 'Invalid API key · Please run /login'), /isn't signed in/);
  assert.match(why('chatgpt', 'Not logged in'), /codex login/);
  assert.match(why('claude', '', { timedOut: true, timeout: 900_000 }), /15 minutes/);
  assert.doesNotMatch(why('chatgpt', 'boom sk-abcdefghijklmnopqrstuvwx'), /sk-abc/);
});

test('Claude hands a task to ChatGPT and back, over the real server, in chats that carry on', async () => {
  const s = start('--client', 'claude-connector', '--delegate', 'chatgpt,claude');
  try {
    const list = (await s.request('tools/list', {})).result.tools.map(t => t.name);
    assert.ok(list.includes('ask_chatgpt') && list.includes('delegation_result'));
    assert.ok(!list.includes('ask_claude'), 'Claude is not offered a hand-off to itself');
    assert.match((await s.request('server/discover', {})).result.instructions, /ask_chatgpt or ask_claude/);

    const r = await s.call('ask_chatgpt', { task: 'List my anatomy tests.', wait_seconds: 20 });
    assert.equal(r.error, null);
    assert.equal(r.status, 'done');
    assert.equal(r.from, 'ChatGPT');
    assert.equal(r.answer, 'codex did: List my anatomy tests. [read-only no-handback all-arms json saved no-shell stdin first chat-folder]');
    assert.match(r.chat, /Codex desktop app, local project "Atlas"/);
    const saved = readdirSync(handoffs);
    assert.equal(saved.length, 1);
    assert.match(saved[0], /Claude asked ChatGPT List my anatomy tests \(ChatGPT-for-Claude\)\.md$/);
    assert.match(readFileSync(join(handoffs, saved[0]), 'utf8'), /ChatGPT's answer: codex did: List my anatomy tests\./);
    const thread = readChats(jobs).chatgpt.id;
    assert.match(thread, /^[0-9a-f-]{36}$/);

    // the next one carries on the same Codex thread; new_chat starts another
    const r2 = await s.call('ask_chatgpt', { task: 'And the physics ones?', wait_seconds: 20 });
    assert.match(r2.answer, /\[read-only .* resumed chat-folder\]$/);
    assert.equal(readChats(jobs).chatgpt.id, thread);
    assert.equal(readChats(jobs).chatgpt.turns, 2);
    const r3 = await s.call('ask_chatgpt', { task: 'Something else.', new_chat: true, wait_seconds: 20 });
    assert.match(r3.answer, / first chat-folder\]$/);
    assert.notEqual(readChats(jobs).chatgpt.id, thread);
    // a thread deleted in the app since: a new one
    const kept = readChats(jobs);
    writeFileSync(join(jobs, 'chats.json'), JSON.stringify({ ...kept, chatgpt: { ...kept.chatgpt, id: 'gone' } }));
    const r4 = await s.call('ask_chatgpt', { task: 'After a delete.', wait_seconds: 20 });
    assert.match(r4.answer, / first chat-folder\]$/);

    // Claude: a live background session with Remote Control, carried on in place
    const c = await s.call('ask_claude', { task: 'Check the plan.', depth: 'quick', wait_seconds: 20 });
    assert.equal(c.answer, 'claude did: Check the plan. [live remote-control no-handback brain no-built-in-tools dont-ask notes waits first]');
    assert.match(c.chat, /Claude app's Code tab/);
    const session = readChats(jobs).claude.id;
    const c2 = await s.call('ask_claude', { task: 'And the next step?', wait_seconds: 20 });
    assert.equal(c2.answer, 'claude did: And the next step? [live remote-control no-handback brain no-built-in-tools dont-ask notes waits resumed]');
    assert.equal(readChats(jobs).claude.id, session, 'the same session');
    assert.equal(readChats(jobs).claude.turns, 2);
    // where a background session can't start, claude -p answers
    const h = await s.call('ask_claude', { task: 'NOBG check.', wait_seconds: 20 });
    assert.equal(h.answer, 'claude did: NOBG check. [headless no-handback no-built-in-tools strict dont-ask]');

    const slow = await s.call('ask_chatgpt', { task: 'SLOW summary of unit 4.', wait_seconds: 0 });
    assert.equal(slow.status, 'working');
    assert.match(slow.job, /^[0-9a-f]{8}$/);
    const later = await s.call('delegation_result', { job: slow.job, wait_seconds: 20 });
    assert.equal(later.status, 'done');
    assert.match(later.answer, /^codex did: SLOW summary of unit 4\./);

    const failed = await s.call('ask_chatgpt', { task: 'FAIL now.', wait_seconds: 20 });
    assert.match(failed.error, /^ChatGPT couldn't do it: his ChatGPT usage limit is reached/);
    const cfail = await s.call('ask_claude', { task: 'FAIL too.', wait_seconds: 20 });
    assert.match(cfail.error, /Claude usage limit is reached/);

    const all = await s.call('delegation_result', {});
    assert.equal(all.handoffs.length, 5);
    assert.ok(all.handoffs.every(h => ['done', 'failed'].includes(h.status)));
    assert.match((await s.call('delegation_result', { job: 'nope' })).error, /No hand-off/);
    assert.match((await s.call('ask_chatgpt', { task: 'x', depth: 'huge' })).error, /depth must be/);
  } finally { s.stop(); }
});

test('ChatGPT builds: Codex changes a copy of the code on a new branch, pushed for review', { skip: !hasGit && 'git is not installed' }, async () => {
  const s = start('--client', 'claude-connector', '--delegate', 'chatgpt');
  try {
    const ask = (await s.request('tools/list', {})).result.tools.find(t => t.name === 'ask_chatgpt');
    assert.equal(ask.inputSchema.properties.code.type, 'boolean');
    const before = readChats(jobs).chatgpt;
    // as text, the way a client with an older copy of the tool's schema sends it
    const b = await s.call('ask_chatgpt', { task: 'Add note sharing.', code: 'true', wait_seconds: '30' });
    assert.equal(b.error, null);
    assert.match(b.answer, /^codex built: Add note sharing\. \[write add-dir no-brain shell build-note atlas\]/);
    const branch = b.answer.match(/\n\nBranch: (codex\/add-note-sharing-[0-9a-f]{8}), pushed to GitHub\./)?.[1];
    assert.ok(branch, b.answer);
    assert.equal(execFileSync('git', ['--git-dir', remote, 'show', `${branch}:shared.txt`], { encoding: 'utf8' }), 'shared notes\n');
    assert.equal(execFileSync('git', ['--git-dir', remote, 'log', '-1', '--format=%an: %s', branch], { encoding: 'utf8' }), 'Codex: Add note sharing.\n');
    assert.ok(!existsSync(join(jobs, 'builds', b.job)), 'the copy goes once its work is on GitHub');
    assert.deepEqual(readChats(jobs).chatgpt, before, 'a build leaves the ongoing chat alone');
    assert.match((await s.call('ask_chatgpt', { task: 'x', code: 'yes' })).error, /code must be true or false/);
    const n = await s.call('ask_chatgpt', { task: 'NOCHANGE just look.', code: true, wait_seconds: 30 });
    assert.match(n.answer, /Codex changed no files\.$/);
    assert.equal(execFileSync('git', ['-C', repo, 'branch', '--list', 'codex/nochange*'], { encoding: 'utf8' }), '', 'no branch left behind');
  } finally { s.stop(); }
});

test('hand-offs stay off unless asked for or the app keeps them, and never offered to a hand-off', async () => {
  const s = start('--delegate', 'off');
  try {
    const list = (await s.request('tools/list', {})).result.tools.map(t => t.name);
    assert.ok(!list.some(n => /^ask_|delegation_result/.test(n)));
  } finally { s.stop(); }
});
