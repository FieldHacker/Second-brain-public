#!/usr/bin/env node
// Hand a task from one assistant to the other on the user's PC, so Claude and ChatGPT work as one, in chats he can open.
//
// The brain MCP server (brain-mcp.mjs) offers ask_chatgpt, ask_claude and delegation_result. A hand-off writes a job
// file and starts this script, detached, as its runner. The runner passes the task to the other assistant's own command
// line, signed in with the user's plan, so a hand-off spends that plan's usage and no API money, opens no window and
// clicks nothing. Each direction keeps one ongoing chat, which the user can open, watch and join, and starts a new one only
// for a new topic (new_chat), or once the chat is so long that each message would cost a lot (chat_tokens):
//   ChatGPT: a saved Codex thread (`codex exec`, then `codex exec resume`), in the Codex desktop app's local project
//   "Atlas", the folder it runs in.
//   Claude: a background Claude Code session with Remote Control (`claude --bg`), in the Claude app's Code tab and at
//   claude.ai/code. Where that can't start, `claude -p` answers instead, headless.
// With code: true, ChatGPT builds instead: Codex changes the Second Brain's own code in a copy of it (a git worktree) on
// a new branch, with no network, and the branch is pushed to GitHub for review. The app runs main, so nothing changes
// on the PC until that branch is merged.
// The assistant gets the Second Brain as its only tools (notes, Canvas, past chats, handoffs, upcoming), with hand-offs
// off so it can't pass the task back. Its answer goes into the job file, where the server picks it up (or
// delegation_result does, for a long task), and into a short handoff, so whichever assistant the user talks to next knows
// what was asked and answered.
//
//   node scripts/delegate.mjs --check                          which assistants this computer can hand to, and how
//   node scripts/delegate.mjs --try chatgpt "task" --index brain-index.json [--notes …] [--arms "*"] [--handoffs …] [--new]
//   node scripts/delegate.mjs --run <job file>                 (what the server starts)
//
// Settings, all optional, in <jobs folder>/settings.json (the jobs folder is .pipeline/delegations beside the index):
//   { "chatgpt": { "path": "C:/…/codex.exe", "off": false }, "claude": { "path": "…", "headless": false },
//     "wait_seconds": 40, "timeout_minutes": 15, "max_running": 2, "max_per_day": 60, "chat_tokens": 60000, "chat_turns": 0,
//     "build_minutes": 40, "repo": "C:/…/second-brain" (where builds start from; this script's own copy if not set) }
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Brain, redact } from './brain-core.mjs';

const SELF_FILE = fileURLToPath(import.meta.url);
const BRAIN_MCP = join(dirname(SELF_FILE), 'brain-mcp.mjs');

export const TARGETS = {
  chatgpt: { name: 'ChatGPT', tool: 'ask_chatgpt', cli: 'codex', runs: 'Codex', app: 'the Codex desktop app (local project "Atlas")' },
  claude: { name: 'Claude', tool: 'ask_claude', cli: 'claude', runs: 'Claude Code', app: "the Claude app's Code tab (or claude.ai/code)" },
};
// who an MCP client is, from its name: an assistant isn't offered a hand-off to itself
const IS = { chatgpt: /chatgpt|codex|openai|gpt/i, claude: /claude|anthropic/i };
export const DEPTHS = ['quick', 'normal', 'deep'];
export const LIMITS = { wait_seconds: 40, timeout_minutes: 15, max_running: 2, max_per_day: 60, keep_days: 14, chat_tokens: 60_000, chat_turns: 0, build_minutes: 40 };
// the folder the chats run in, inside the jobs folder: the Codex desktop app lists its threads as the local project "Atlas"
export const CHAT_DIR = 'Atlas';
const REPO = resolve(dirname(SELF_FILE), '..');
const TASK_MAX = 20_000, ANSWER_MAX = 30_000, WAIT_MAX = 110;
const JOB = /^[0-9a-f]{8}\.json$/;

// ---- finding the command line tools ----

// npm's Windows shim (codex.cmd) runs a script or program inside node_modules; run that directly, so no cmd.exe
// stands between us and the arguments.
function fromShim(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  for (const m of text.matchAll(/%~?dp0%?\\([^"%\r\n]+\.(?:js|cjs|mjs|exe))/gi)) {
    const target = join(dirname(file), ...m[1].split(/[\\/]/));
    if (/(^|[\\/])node\.exe$/i.test(target)) continue;   // the shim's own node, not the tool
    if (existsSync(target)) return /\.exe$/i.test(target) ? { cmd: target, pre: [], path: target } : { cmd: process.execPath, pre: [target], path: target };
  }
  return null;
}

function asCommand(file, platform) {
  if (!file || !existsSync(file)) return null;
  try { if (!statSync(file).isFile()) return null; } catch { return null; }
  if (/\.(m?js|cjs)$/i.test(file)) return { cmd: process.execPath, pre: [file], path: file };
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(file)) return fromShim(file);
  return { cmd: file, pre: [], path: file };
}

// The Codex app keeps its own codex.exe in a folder named by a hash (%LOCALAPPDATA%\OpenAI\Codex\bin\<hash>\), a new one
// each update: the newest folder that has one.
function codexAppDirs(env) {
  const bin = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin') : null;
  if (!bin || !existsSync(bin)) return [];
  const out = [];
  try {
    for (const d of readdirSync(bin)) {
      const exe = join(bin, d, 'codex.exe');
      try { out.push({ dir: join(bin, d), at: statSync(exe).mtimeMs }); } catch {}
    }
  } catch {}
  return out.sort((a, b) => b.at - a.at).map(x => x.dir);
}

// A path from settings (while it's there), else the first match on PATH, else the usual install folders: npm's,
// ~/.local/bin, and on Windows the Codex app's own.
export function findCli(target, { path = '', env = process.env, platform = process.platform } = {}) {
  if (path) { const hit = asCommand(path, platform); if (hit) return hit; }
  const win = platform === 'win32';
  const name = TARGETS[target].cli;
  const home = env.USERPROFILE || env.HOME || homedir();
  const dirs = String(env.PATH || env.Path || '').split(win ? ';' : ':').map(d => d.replace(/"/g, '').trim()).filter(Boolean);
  dirs.push(join(home, '.local', 'bin'));
  if (win) { if (env.APPDATA) dirs.push(join(env.APPDATA, 'npm')); if (target === 'chatgpt') dirs.push(...codexAppDirs(env)); }
  else dirs.push('/usr/local/bin', '/opt/homebrew/bin', join(home, '.npm-global', 'bin'));
  for (const d of dirs) for (const n of win ? [`${name}.exe`, `${name}.cmd`] : [name]) {
    const hit = asCommand(join(d, n), platform);
    if (hit) return hit;
  }
  return null;
}

// ---- what each assistant is started with ----

const toml = v => JSON.stringify(v);   // a JSON string, or array of strings, is valid TOML too

// codex exec: read-only, no shell, the Second Brain as its only MCP server, prompt on stdin, last message to a file,
// events as JSON (for the thread's id). The thread is saved, so it shows in the Codex app; `resume` (a thread id)
// carries on that thread. `full` adds settings newer Codex versions know; the runner retries without them if this one
// doesn't.
// `build` (a folder): a build instead, with commands and write access in that folder (--add-dir, where this Codex has it;
// the runner starts it there otherwise) and no Second Brain, so nothing it reads can steer the commands it runs.
export function codexArgs({ brain, depth = 'normal', out, help = '', full = true, resume = '', build = '' }) {
  const server = build ? [] : [`command = ${toml(brain.command)}`, `args = ${toml(brain.args)}`, 'startup_timeout_sec = 60', 'tool_timeout_sec = 120',
    ...(full ? ['default_tools_approval_mode = "approve"'] : [])];
  return ['exec', '--skip-git-repo-check', '--sandbox', build ? 'workspace-write' : 'read-only',
    ...(build && /--add-dir\b/.test(help) ? ['--add-dir', build] : []),
    ...(/--json\b/.test(help) ? ['--json'] : []),
    ...(/--color\b/.test(help) ? ['--color', 'never'] : []),
    ...(build ? [] : ['-c', `mcp_servers={brain = {${server.join(', ')}}}`]),
    ...(full && !build ? ['-c', 'features.shell_tool=false'] : []),
    '-c', `model_reasoning_effort=${toml({ quick: 'low', normal: 'medium', deep: 'high' }[depth] || 'medium')}`,
    '--output-last-message', out, ...(resume ? ['resume', resume] : []), '-'];
}

// the thread a codex exec run used: its first JSON event, else the "session id:" line older versions print
export function codexThread(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try { const e = JSON.parse(line); if (e.type === 'thread.started' && e.thread_id) return String(e.thread_id); } catch {}
  }
  return String(text || '').match(/session id:\s*([0-9a-f]{8}-[0-9a-f-]{27,})/i)?.[1] || '';
}

// claude -p: no built-in tools, only the Second Brain's, nothing saved as a session, JSON out, prompt on stdin.
// `full` adds flags newer Claude Code versions know; the runner retries without them if this one doesn't.
export function claudeArgs({ mcpFile, depth = 'normal', full = true }) {
  const [model, effort] = { quick: ['sonnet', 'low'], normal: ['sonnet', 'medium'], deep: ['opus', 'max'] }[depth] || ['sonnet', 'medium'];
  return ['-p', '--output-format', 'json', '--strict-mcp-config', '--mcp-config', mcpFile,
    '--tools', '', '--allowedTools', 'mcp__brain', '--permission-mode', 'dontAsk', '--model', model, '--max-turns', '40',
    ...(full ? ['--no-session-persistence', '--effort', effort] : [])];
}

// One message in the chat between the two. It opens with the task, so the chat's title in the app says what was asked,
// and the first message of a chat ends with a short note on how the chat works.
export function prompt({ to, from, task, context = '' }, { first = true, now = new Date(), build = null } = {}) {
  const t = TARGETS[to].name;
  const day = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  return [
    `${from} asks, for the user: ${task.trim()}`,
    ...(context.trim() ? ['', `From ${from}'s conversation with him: ${context.trim()}`] : []),
    '',
    // a background Claude session connects the brain a moment after it starts, each time it starts
    (build
      ? `(${from} is handing you a build for the user; he can open this chat in ${TARGETS[to].app}. The Second Brain's code (github.com/fieldhacker/second-brain-public) `
        + `is checked out for you at ${build.dir}, on its own branch ${build.branch}: work only in that folder. Make the change, add or update tests, run `
        + "`npm test` there until it passes, and update README.md where he needs to know. Don't commit or push: that happens after you, and the branch is "
        + `reviewed before anything reaches his PC. There's no network. No secrets in the code. Reply with what you changed, how you tested it and anything left to do. Today is ${day}.`
      : first
      ? `(${from} is writing to you, ${t}, for the user, and your reply goes back to ${from}; the user can open this chat in ${TARGETS[to].app}. `
        + "Use the brain tools for his notes, classes, past chats and plans; don't call save_handoff. Do it all now, assume what you must, and reply with only "
        + `the result. You can't run commands here. No secrets. Today is ${day}.`
      : `(Today is ${day}.`) + (to === 'claude' ? ' Call WaitForMcpServers before the brain tools.)' : ')'),
  ].join('\n');
}

// ---- job files ----

const readJob = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function writeJob(file, job) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(job, null, 1));
  // Windows refuses a rename while another process has the file open for a moment, so try again briefly
  for (let k = 0; ; k++) {
    try { renameSync(tmp, file); return; } catch (e) { if (k >= 40) throw e; pause(50); }
  }
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const tag = from => (/claude/i.test(from) ? 'Claude' : /chatgpt/i.test(from) ? 'ChatGPT' : 'assistant');
const shorten = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s; };

// a job that says it's working but whose runner is gone (the PC restarted, say) is over. A job waits its turn behind
// one to the same assistant before it begins, so until then it gets twice as long.
function settle(job, limits, now = Date.now()) {
  if (!job || job.status !== 'working') return job;
  const age = now - Date.parse(job.began || job.started || 0);
  let why = '';
  const mins = job.code ? limits.build_minutes : limits.timeout_minutes;
  if (job.runner_pid && !alive(job.runner_pid)) why = 'it stopped before finishing (the PC may have restarted)';
  else if (!job.runner_pid && age > 60_000) why = 'it never started';
  else if (age > mins * 60_000 * (job.began ? 1 : 2) + 120_000) why = `it ran past ${mins} minutes`;
  return why ? { ...job, status: 'failed', error: why } : job;
}

// ---- the ongoing chats, one with each assistant, in <jobs>/chats.json ----

export function readChats(jobs) { try { return JSON.parse(readFileSync(join(jobs, 'chats.json'), 'utf8')) || {}; } catch { return {}; } }
function saveChat(jobs, target, chat) { writeJob(join(jobs, 'chats.json'), { ...readChats(jobs), [target]: chat }); }
// the chat with that assistant to carry on, or null for a new one: a new topic (asked for), a chat from another folder,
// or one so long that each message would cost a lot (its context past `tokens`; `turns`, when set, caps its messages)
export function currentChat(chats, target, { fresh = false, turns = LIMITS.chat_turns, tokens = LIMITS.chat_tokens, dir = CHAT_DIR } = {}) {
  const c = chats?.[target];
  if (fresh || !c?.id || (c.dir || '') !== dir || (turns > 0 && (c.turns || 0) >= turns) || (tokens > 0 && (c.tokens || 0) >= tokens)) return null;
  return c;
}
const nextChat = (chat, id, extra = {}) => ({ ...(chat || { turns: 0, started: new Date().toISOString() }), dir: CHAT_DIR, ...extra, id, turns: (chat?.turns || 0) + 1, last: new Date().toISOString() });

// one hand-off at a time to each assistant, so its chat gets them in order: wait for the ones started earlier (builds
// queue on their own)
async function waitTurn(job, file) {
  const dir = dirname(file), me = basename(file);
  for (;;) {
    let ahead = false;
    for (const f of readdirSync(dir)) {
      if (!JOB.test(f) || f === me) continue;
      const j = readJob(join(dir, f));
      if (j && j.to === job.to && Boolean(j.code) === Boolean(job.code) && j.status === 'working' && j.runner_pid && alive(j.runner_pid)
        && (String(j.started) < String(job.started) || (j.started === job.started && j.id < job.id))) { ahead = true; break; }
    }
    if (!ahead) return;
    await new Promise(r => setTimeout(r, 1000));
  }
}

// ---- the server's side: tools, and starting and waiting for jobs ----

export function delegateTools(targets, wait = LIMITS.wait_seconds) {
  const waitSpec = { type: 'integer', minimum: 0, maximum: WAIT_MAX, description: `Seconds to wait for the answer here (default ${wait}); 0 just starts it.` };
  const tools = targets.map(target => {
    const t = TARGETS[target], other = target === 'chatgpt' ? 'Claude' : 'ChatGPT';
    return {
      name: t.tool, title: `Hand a task to ${t.name}`,
      description: `Hand a task to ${t.name} and get its answer back. It goes into the ongoing chat between you and ${t.name} on the user's PC `
        + `(${t.runs}, on his ${t.name} plan, so it spends his ${t.name} usage, not ${other}'s), which he can open in ${t.app} to watch or `
        + `join. ${t.name} shares this Second Brain and remembers earlier tasks in the chat, so send a short, self-contained task, not his notes. `
        + `Use it when the user asks for ${t.name} to do something, when he says his usage with you is running low, or for a long read-heavy job `
        + `(many notes or files) where only the result matters here. If ${t.name} isn't done within wait_seconds you get a job id for `
        + 'delegation_result. Each hand-off is saved as a handoff that all his assistants can see.',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', description: `What ${t.name} should do or answer, in full sentences that stand on their own.` },
          context: { type: 'string', description: `Anything from this conversation ${t.name} needs that isn't in his Second Brain, briefly.` },
          depth: { type: 'string', enum: DEPTHS, description: 'quick for a simple ask, normal (default), deep for hard reasoning or long work.' },
          new_chat: { type: 'boolean', description: `Start a new chat with ${t.name}, only when this starts something new that has nothing to do with the chat so far.` },
          ...(target === 'chatgpt' ? { code: { type: 'boolean', description: "Have Codex build a change to the Second Brain's own code (a feature or fix the user asked for) "
            + 'instead of answering: it works in its own copy on a new branch, can edit files and run the tests there, with no network, and the branch is pushed '
            + 'to GitHub for review. Nothing changes on his PC until that branch is merged. Put the whole spec in task. It can take half an hour or more, so use '
            + 'wait_seconds 0, then delegation_result.' } } : {}),
          wait_seconds: waitSpec,
        },
        required: ['task'], additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    };
  });
  tools.push({
    name: 'delegation_result', title: 'Answer to a hand-off',
    description: 'The answer to a task handed to ChatGPT or Claude with ask_chatgpt or ask_claude: give its job id, and it waits up to wait_seconds '
      + 'for the answer. Without a job id, it lists the latest hand-offs and where each stands.',
    inputSchema: {
      type: 'object',
      properties: { job: { type: 'string', description: 'The job id that ask_chatgpt or ask_claude gave.' }, wait_seconds: waitSpec },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  });
  return tools;
}

export const DELEGATE_NOTE = ' When the user asks you to have ChatGPT or Claude do something, or says his usage with you is running low, hand the task '
  + 'over with ask_chatgpt or ask_claude: the other assistant shares this Second Brain, so send a short task, not the notes.';

// opts.brain: the options this server runs with (index, notes, similar, arms, handoffs, upcoming, inbox), passed on to
// the assistant a task goes to. opts.only: the targets to offer (null: each one whose command line is found).
// Returns null when there's nothing to hand to.
export function createDelegation({ jobs, brain, client = '', only = null, log = () => {}, env = process.env, platform = process.platform } = {}) {
  if (!jobs || !brain?.index) return null;
  jobs = resolve(jobs);
  let settings = {};
  try { settings = JSON.parse(readFileSync(join(jobs, 'settings.json'), 'utf8')); } catch {}
  const limits = { ...LIMITS };
  for (const k of Object.keys(LIMITS)) if (Number.isFinite(settings[k]) && settings[k] >= 0) limits[k] = settings[k];
  limits.wait_seconds = Math.min(limits.wait_seconds, WAIT_MAX);
  const clis = {};
  for (const target of Object.keys(TARGETS)) {
    if (only && !only.has(target)) continue;
    if (settings[target]?.off) continue;
    const given = settings[target]?.path || '';
    const cli = findCli(target, { path: given, env, platform });
    if (given && cli?.path !== given && !cli?.pre.includes(given)) log(`hand-offs to ${TARGETS[target].name}: ${given} (settings.json) isn't there any more`);
    if (cli) clis[target] = cli;
    else log(`hand-offs to ${TARGETS[target].name}: ${TARGETS[target].cli} not found`);
  }
  const targets = Object.keys(clis);
  if (!targets.length) return null;
  log(`hand-offs: ${targets.map(t => `${TARGETS[t].name} via ${clis[t].path}`).join('; ')}`);
  const tools = delegateTools(targets, limits.wait_seconds);
  const toolTarget = Object.fromEntries(targets.map(t => [TARGETS[t].tool, t]));

  // who's asking: the --client name, else the MCP client's own name, else whoever the target isn't
  const caller = (target, via) => {
    const who = `${client} ${via}`;
    for (const t of Object.keys(TARGETS)) if (t !== target && IS[t].test(who)) return TARGETS[t].name;
    if (IS[target].test(who)) return `another ${TARGETS[target].name} chat`;
    return target === 'chatgpt' ? 'Claude' : 'ChatGPT';
  };
  const hidden = (name, via) => {
    const target = toolTarget[name];
    return Boolean(target) && IS[target].test(client || via || '');
  };

  const files = () => { try { return readdirSync(jobs).filter(f => JOB.test(f)).map(f => join(jobs, f)); } catch { return []; } };
  const tidy = () => {
    const cutoff = Date.now() - limits.keep_days * 86_400_000;
    for (const f of readdirSync(jobs)) {
      if (!/^[0-9a-f]{8}\./.test(f)) continue;
      try { if (statSync(join(jobs, f)).mtimeMs < cutoff) unlinkSync(join(jobs, f)); } catch {}
    }
  };

  function brainArgsFor(target, from) {
    const b = brain, args = [BRAIN_MCP, '--index', resolve(b.index)];
    for (const k of ['notes', 'similar', 'handoffs', 'inbox']) if (b[k]) args.push(`--${k}`, resolve(b[k]));
    args.push('--upcoming', b.upcoming ? resolve(b.upcoming) : 'off', '--arms', settings[target]?.arms ?? b.arms ?? '');
    args.push('--client', `${TARGETS[target].name}-for-${tag(from)}`, '--delegate', 'off');
    return { command: process.execPath, args };
  }

  function report(job) {
    const t = TARGETS[job.to]?.name || job.to;
    if (job.status === 'done') return { ok: true, job: job.id, status: 'done', from: t, answer: job.answer, seconds: job.seconds, ...(job.chat_note ? { chat: job.chat_note } : {}) };
    if (job.status === 'failed') return { ok: false, error: `${t} couldn't do it: ${job.error}` };
    return { ok: true, job: job.id, status: 'working', note: `${t} is still on it. Call delegation_result with job "${job.id}" to wait for the answer.` };
  }

  // the job once it's over, or as it stands when the wait is up (a read that catches the file mid-write is skipped)
  async function waitFor(file, seconds, last = null) {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const job = settle(readJob(file), limits) || last;
      if (job) last = job;
      if ((job && job.status !== 'working') || Date.now() >= end) return last;
      await new Promise(r => setTimeout(r, Math.min(400, Math.max(10, end - Date.now()))));
    }
  }

  async function ask(target, a, via) {
    const task = String(a.task || '').trim(), context = String(a.context || '').trim();
    if (!task) return { ok: false, error: 'Give the task to hand over.' };
    if (task.length + context.length > TASK_MAX) return { ok: false, error: `That's too long to hand over (over ${TASK_MAX.toLocaleString('en-US')} characters). Point to notes in the Second Brain instead of pasting them.` };
    if (a.depth != null && !DEPTHS.includes(a.depth)) return { ok: false, error: `depth must be one of ${DEPTHS.join(', ')}.` };
    mkdirSync(jobs, { recursive: true });
    try { tidy(); } catch {}
    const all = files().map(f => settle(readJob(f), limits)).filter(Boolean);
    const running = all.filter(j => j.status === 'working').length;
    if (running >= limits.max_running) return { ok: false, error: `${running} hand-offs are already running. Wait for one with delegation_result first.` };
    const today = new Date().toISOString().slice(0, 10);
    if (all.filter(j => j.to === target && String(j.started).slice(0, 10) === today).length >= limits.max_per_day)
      return { ok: false, error: `That's ${limits.max_per_day} hand-offs to ${TARGETS[target].name} today, the daily limit (settings.json in ${jobs}).` };
    const from = caller(target, via);
    const id = randomBytes(4).toString('hex');
    const file = join(jobs, `${id}.json`);
    const build = target === 'chatgpt' && a.code === true;
    const job = {
      id, to: target, from, task, context, depth: a.depth || 'normal', ...(a.new_chat === true ? { new_chat: true } : {}), ...(build ? { code: true } : {}), status: 'working', started: new Date().toISOString(),
      spec: { cli: clis[target], brain: brainArgsFor(target, from), index: resolve(brain.index), handoffs: brain.handoffs ? resolve(brain.handoffs) : null,
        timeout_ms: (build ? limits.build_minutes : limits.timeout_minutes) * 60_000, chat_turns: limits.chat_turns, chat_tokens: limits.chat_tokens,
        headless: Boolean(settings[target]?.headless), ...(build ? { repo: settings.repo ? resolve(String(settings.repo)) : REPO } : {}) },
    };
    writeJob(file, job);
    try {
      const child = spawn(process.execPath, [SELF_FILE, '--run', file], { detached: true, stdio: 'ignore', windowsHide: true, cwd: jobs });
      child.on('error', e => log(`hand-off ${id} didn't start: ${e.message}`));
      child.unref();
    } catch (e) {
      writeJob(file, { ...job, status: 'failed', error: `the runner didn't start (${e.message})` });
    }
    log(`hand-off ${id} to ${TARGETS[target].name} from ${from}`);
    return report(await waitFor(file, Number.isInteger(a.wait_seconds) ? a.wait_seconds : limits.wait_seconds, job));
  }

  async function result(a) {
    if (!a.job) {
      const list = files().map(f => settle(readJob(f), limits)).filter(Boolean).sort((x, y) => String(y.started).localeCompare(String(x.started))).slice(0, 5);
      return { ok: true, handoffs: list.map(j => ({ job: j.id, to: TARGETS[j.to]?.name || j.to, from: j.from, task: shorten(j.task, 140), status: j.status, started: j.started, ...(j.seconds ? { seconds: j.seconds } : {}) })) };
    }
    const id = String(a.job).trim().toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(id) || !existsSync(join(jobs, `${id}.json`))) return { ok: false, error: `No hand-off with job id "${a.job}". Call delegation_result without a job to list them.` };
    const file = join(jobs, `${id}.json`);
    const job = await waitFor(file, Number.isInteger(a.wait_seconds) ? a.wait_seconds : limits.wait_seconds);
    return job ? report(job) : { ok: false, error: `The hand-off file for job "${id}" can't be read.` };
  }

  return {
    tools, targets, jobs, limits, hidden,
    call: (name, a = {}, via = '') => name === 'delegation_result' ? result(a) : ask(toolTarget[name], a, via),
  };
}

// ---- the runner ----

// tree: on a timeout, stop what it started too. quick: done when the command exits, as `claude --bg` may leave the
// background service it starts holding the output open
function run(cmd, args, input, { cwd, timeout, tree = true, quick = false }) {
  return new Promise(done => {
    let out = '', err = '', timedOut = false, over = false;
    const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: tree && process.platform !== 'win32' });
    const cap = (s, d) => (s.length > 2_000_000 ? s : s + d);
    const finish = r => { if (!over) { over = true; clearTimeout(timer); done(r); } };
    child.stdout.on('data', d => { out = cap(out, d); });
    child.stderr.on('data', d => { err = cap(err, d); });
    const kill = () => {
      timedOut = true;
      if (!tree) { try { child.kill(); } catch {} return; }
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} } }
    };
    const timer = setTimeout(kill, timeout);
    child.on('error', e => finish({ code: -1, out, err: `${err}\n${e.message}`, timedOut }));
    child.on('close', code => finish({ code, out, err, timedOut }));
    if (quick) child.on('exit', code => setTimeout(() => finish({ code, out, err, timedOut }), 1500));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// the reason a run failed, in a line the user can act on
export function why(target, text, { code = 1, timedOut = false, timeout = 0 } = {}) {
  const t = TARGETS[target];
  if (timedOut) return `it ran past ${Math.round(timeout / 60_000)} minutes and was stopped`;
  if (/usage limit|rate.?limit|hit your limit|limit reached|quota|too many requests|\b429\b/i.test(text)) return `his ${t.name} usage limit is reached for now (${shorten(redact(lastLines(text, 1)), 200)})`;
  if (/not logged in|log ?in|sign ?in|unauthori[sz]ed|\b401\b|invalid api key|authenticat/i.test(text)) return `${t.runs} isn't signed in on the PC; run "${t.cli}${target === 'chatgpt' ? ' login' : ''}" there once (${shorten(redact(lastLines(text, 1)), 160)})`;
  const tail = shorten(redact(lastLines(text, 3)), 400);
  return tail ? `${t.runs} stopped (exit ${code}): ${tail}` : `${t.runs} stopped with exit code ${code} and said nothing`;
}
const lastLines = (s, n) => String(s || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-n).join(' | ');

// ChatGPT: a message in the ongoing Codex thread (a new thread when there's none, or it's gone)
async function runCodex(job, file, chat) {
  const { cli, brain, timeout_ms: timeout } = job.spec;
  const out = file.replace(/\.json$/, '.answer.txt');
  const cwd = chatFolder(file);
  try { writeFileSync(join(cwd, 'AGENTS.md'), chatNotes('chatgpt')); } catch {}
  const help = spawnSync(cli.cmd, [...cli.pre, 'exec', '--help'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const helpText = `${help.stdout || ''}${help.stderr || ''}`;
  const attempt = async resume => {
    let r;
    for (const full of [true, false]) {
      try { unlinkSync(out); } catch {}
      r = await run(cli.cmd, [...cli.pre, ...codexArgs({ brain, depth: job.depth, out, help: helpText, full, resume })], prompt(job, { first: !resume }), { cwd, timeout });
      // an older Codex refuses settings it doesn't know; try once more with the basic ones
      if (!(full && r.code !== 0 && /unknown (field|variant|feature|key)|unexpected (key|argument)|invalid (key|value)/i.test(`${r.err}\n${r.out}`))) break;
    }
    let answer = '';
    try { answer = readFileSync(out, 'utf8').trim(); } catch {}
    try { unlinkSync(out); } catch {}
    return { ...r, answer };
  };
  let resume = chat?.id || '';
  let r = await attempt(resume);
  // the thread was deleted or archived since: start a new one
  if (resume && !(r.code === 0 && r.answer) && !r.timedOut && /not found|no (such )?(rollout|session|thread|conversation)|unknown (session|thread)|could not (find|load)/i.test(`${r.err}\n${r.out}`)) {
    resume = '';
    r = await attempt('');
  }
  if (r.code === 0 && r.answer) {
    const id = codexThread(`${r.out}\n${r.err}`) || resume;
    return { ok: true, answer: r.answer, chat: id ? nextChat(resume ? chat : null, id) : null,
      note: codexNote(job) };
  }
  return { ok: false, error: why('chatgpt', `${r.err}\n${codexSaid(r.out)}`, { code: r.code, timedOut: r.timedOut, timeout }) };
}
const codexNote = job => `In the Codex desktop app, local project "${CHAT_DIR}": the thread that starts "${shorten(`${job.from} asks, for the user:`, 60)}"; the user can open it there and carry on.`;

// ChatGPT builds: Codex changes the Second Brain's own code in a copy of it (a git worktree in <jobs>/builds, on a new
// branch), where it may write and run commands, with no network and no Second Brain tools. Then the runner commits
// whatever changed and pushes the branch for review; the app runs main, so nothing changes on the PC until it's
// merged. The copy finds the app's packages through a node_modules link in <jobs>/builds, outside the copy, so removing
// the copy never touches them.
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '') || 'build';
async function runBuild(job, file) {
  const { cli, repo, timeout_ms: timeout } = job.spec;
  const branch = `codex/${slug(job.task)}-${job.id}`, builds = join(dirname(file), 'builds'), wt = join(builds, job.id);
  const git = (args, cwd = repo) => run('git', args, '', { cwd, timeout: 180_000 });
  const gitSaid = g => shorten(redact(lastLines(`${g.err}\n${g.out}`, 2)), 300);
  let g = await git(['fetch', '--quiet', 'origin', 'main']);
  if (g.code !== 0) return { ok: false, error: `the code couldn't be fetched from GitHub (${gitSaid(g)})` };
  mkdirSync(builds, { recursive: true });
  g = await git(['worktree', 'add', '--quiet', '-b', branch, wt, 'origin/main']);
  if (g.code !== 0) return { ok: false, error: `a copy of the code couldn't be made (${gitSaid(g)})` };
  const modules = join(builds, 'node_modules');
  if (!existsSync(modules) && existsSync(join(repo, 'node_modules'))) { try { symlinkSync(join(repo, 'node_modules'), modules, 'junction'); } catch {} }

  const out = file.replace(/\.json$/, '.answer.txt');
  const help = spawnSync(cli.cmd, [...cli.pre, 'exec', '--help'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const helpText = `${help.stdout || ''}${help.stderr || ''}`;
  // in the Atlas folder with the copy added, so the thread shows with the others (in the copy, where Codex can't add one)
  const cwd = /--add-dir\b/.test(helpText) ? chatFolder(file) : wt;
  let r;
  for (const full of [true, false]) {
    try { unlinkSync(out); } catch {}
    r = await run(cli.cmd, [...cli.pre, ...codexArgs({ depth: job.depth, out, help: helpText, full, build: wt })], prompt(job, { build: { dir: wt, branch } }), { cwd, timeout });
    if (!(full && r.code !== 0 && /unknown (field|variant|feature|key)|unexpected (key|argument)|invalid (key|value)/i.test(`${r.err}\n${r.out}`))) break;
  }
  let answer = '';
  try { answer = readFileSync(out, 'utf8').trim(); } catch {}
  try { unlinkSync(out); } catch {}
  const finished = r.code === 0 && Boolean(answer);

  // whatever changed goes on the branch, finished or not, so no work is lost; the copy goes once its work is on GitHub
  await git(['add', '-A'], wt);
  const changed = (await git(['diff', '--cached', '--quiet'], wt)).code !== 0;
  let pushed = false, trouble = '';
  if (changed) {
    const c = await git(['-c', 'user.name=Codex', '-c', 'user.email=codex@second-brain.invalid', 'commit', '--quiet', '--no-verify',
      '-m', `${shorten(job.task, 64)}${finished ? '' : ' (unfinished)'}`, '-m', `Built by Codex for the user; ${job.from} handed it over (hand-off ${job.id}).`], wt);
    const p = c.code === 0 ? await git(['push', '--quiet', '-u', 'origin', branch], wt) : c;
    pushed = c.code === 0 && p.code === 0;
    if (!pushed) trouble = `the branch couldn't be ${c.code === 0 ? 'pushed' : 'committed'} (${gitSaid(p)}), so the work is still in ${wt}`;
  }
  if (pushed || !changed) {
    await git(['worktree', 'remove', '--force', wt]);
    if (!changed) await git(['branch', '-D', branch]);
  }
  const on = pushed ? { branch } : {};
  if (!finished) return { ok: false, ...on, error: why('chatgpt', `${r.err}\n${codexSaid(r.out)}`, { code: r.code, timedOut: r.timedOut, timeout })
    + (pushed ? `; what it did so far is on branch ${branch}` : trouble ? `; ${trouble}` : '') };
  if (trouble) return { ok: false, error: `Codex finished, but ${trouble}` };
  return { ok: true, ...on, note: codexNote(job),
    answer: `${answer}\n\n${changed ? `Branch: ${branch}, pushed to GitHub. Nothing changes on the user's PC until it's merged into main.` : 'Codex changed no files.'}` };
}

// what went wrong, from codex exec's JSON events (error and turn.failed), else its output as it is
export function codexSaid(out) {
  const msgs = [];
  for (const line of String(out || '').split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try { const e = JSON.parse(line); if (e.type === 'error' || e.type === 'turn.failed') msgs.push(e.message || e.error?.message || ''); } catch {}
  }
  return msgs.filter(Boolean).join('\n') || String(out || '');
}

// the folder the chats run in, made on first use
function chatFolder(file) {
  const dir = join(dirname(file), CHAT_DIR);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function runClaudeHeadless(job, file) {
  const { cli, brain, timeout_ms: timeout } = job.spec;
  const input = prompt(job);
  const mcpFile = file.replace(/\.json$/, '.mcp.json');
  writeFileSync(mcpFile, JSON.stringify({ mcpServers: { brain: { type: 'stdio', command: brain.command, args: brain.args } } }));
  let r;
  for (const full of [true, false]) {
    r = await run(cli.cmd, [...cli.pre, ...claudeArgs({ mcpFile, depth: job.depth, full })], input, { cwd: dirname(file), timeout });
    if (!(full && r.code !== 0 && /unknown option|unrecognized|invalid (option|value)/i.test(r.err))) break;
  }
  try { unlinkSync(mcpFile); } catch {}
  let res = null;
  for (const line of r.out.split(/\r?\n/).reverse()) { if (line.trim().startsWith('{')) { try { res = JSON.parse(line); break; } catch {} } }
  if (!res) { try { res = JSON.parse(r.out); } catch {} }
  if (res && !res.is_error && (res.subtype === 'success' || res.subtype === undefined) && String(res.result || '').trim())
    return { ok: true, answer: String(res.result).trim(), turns: res.num_turns };
  const said = res ? `${res.result || ''} ${res.subtype || ''} ${(res.errors || []).join(' ')}` : `${r.err}\n${r.out}`;
  return { ok: false, error: why('claude', said, { code: r.code, timedOut: r.timedOut, timeout }) };
}

// ---- Claude: a live background session that the user can open in the Claude app ----

export const CLAUDE_CHAT = 'ChatGPT and Claude';

// how big a session's context is now, from the usage on its latest reply (0 where the transcript doesn't say)
export function contextSize(transcript) {
  let size = 0;
  for (const l of String(transcript || '').split(/\r?\n/)) {
    if (!l.startsWith('{')) continue;
    try {
      const u = JSON.parse(l)?.message?.usage;
      if (u) size = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
    } catch {}
  }
  return size;
}

// `claude --bg`: an interactive session that Claude Code's background service runs with no window. Its settings turn
// Remote Control on, so it shows in the Claude app's Code tab and at claude.ai/code, where the user can watch it and type.
// A background session ignores --mcp-config, --strict-mcp-config and --tools (and --tools "" takes every tool away), so
// the Second Brain comes from a .mcp.json in the chat folder, approved in the settings, and the settings deny the
// built-in tools. The message goes after `--`, so no option can take it for a value.
export function claudeBgArgs({ settingsFile, depth = 'normal', name = CLAUDE_CHAT, resume = '', message }) {
  const [model, effort] = { quick: ['sonnet', 'low'], normal: ['sonnet', 'medium'], deep: ['opus', 'max'] }[depth] || ['sonnet', 'medium'];
  return [...(resume ? ['--resume', resume] : []), '--bg', '--name', name, '--model', model, '--effort', effort, '--permission-mode', 'dontAsk',
    '--settings', settingsFile, '--', message];
}

// Built-in tools the chat session doesn't get: it reads the Second Brain and answers, nothing else. (dontAsk refuses
// whatever isn't allowed anyway; denying takes these out of the session altogether.)
const NOT_IN_CHAT = ['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Skill',
  'Workflow', 'AskUserQuestion', 'SendMessage', 'PushNotification', 'RemoteTrigger', 'ScheduleWakeup', 'CronCreate', 'CronDelete', 'EnterWorktree',
  'Artifact', 'ArtifactData', 'ArtifactComments', 'SendToProject', 'DesignSync'];
export const claudeChatSettings = () => ({
  remoteControlAtStartup: true,
  enabledMcpjsonServers: ['brain'],
  env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false', ENABLE_TOOL_SEARCH: 'false' },
  permissions: { allow: ['mcp__brain'], deny: NOT_IN_CHAT },
});

// The chat's rules, kept in the chat folder (CLAUDE.md for Claude Code, AGENTS.md for Codex) for whoever opens it there.
// The messages carry what matters on their own: a background Claude session doesn't load CLAUDE.md, and it connects
// MCP servers after its turn has begun, hence the wait.
export function chatNotes(to) {
  const me = TARGETS[to].name, them = to === 'claude' ? 'ChatGPT' : 'Claude';
  return [`# The chat between ${them} and ${me}`, '',
    `This is where ${them} hands tasks to you for the user. A message that starts "${them} asks, for the user:" comes from ${them}, and your reply goes straight back to it. the user can open this chat in ${TARGETS[to].app} and write here himself.`, '',
    ...(to === 'claude' ? ['- The brain tools connect a moment after this session starts: call WaitForMcpServers before your first brain tool call in each turn.'] : []),
    "- The brain tools are his Second Brain: notes, Canvas classes, past ChatGPT and Claude chats, the handoffs his assistants left, and what's coming up. Use them whenever a task touches his own work, classes or plans (search_brain with a few keywords, then read_note).",
    "- Don't call save_handoff: each task and answer is saved for his other assistants automatically.",
    '- Do the whole task now and make sensible assumptions: nobody can answer questions mid-task. Reply with the result only, as short as the task allows. Never include a password, key or other secret. '
      + (to === 'chatgpt' ? 'Only a build (a message that gives you a copy of the code to work in) lets you run commands and change files, and only in that copy.' : "You can't run commands or change files here."), ''].join('\n');
}

const blocks = e => (typeof e?.message?.content === 'string' ? [{ type: 'text', text: e.message.content }] : Array.isArray(e?.message?.content) ? e.message.content : []);
const said = e => blocks(e).filter(b => b.type === 'text').map(b => b.text).join('\n');
const same = (a, b) => String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();

// Claude's answer to `sent` in a session's transcript (JSON lines): the text after its last tool call, up to the next
// message someone typed. null while the message isn't there yet, '' while there's no answer yet.
export function replyIn(transcript, sent) {
  const lines = [];
  for (const l of String(transcript || '').split(/\r?\n/)) { if (l.startsWith('{')) { try { lines.push(JSON.parse(l)); } catch {} } }
  let k = -1;
  lines.forEach((e, i) => { if (e.type === 'user' && !e.isMeta && same(said(e), sent)) k = i; });
  if (k < 0) return null;
  let parts = [];
  for (const e of lines.slice(k + 1)) {
    if (e.type === 'user' && !e.isMeta && said(e).trim()) break;
    if (e.type !== 'assistant') continue;
    for (const b of blocks(e)) {
      if (b.type === 'tool_use') parts = [];
      else if (b.type === 'text' && b.text.trim()) parts.push(b.text.trim());
    }
  }
  return parts.join('\n\n');
}

function transcriptOf(sessionId, env = process.env) {
  const base = join(env.CLAUDE_CONFIG_DIR || join(env.USERPROFILE || env.HOME || homedir(), '.claude'), 'projects');
  try {
    for (const d of readdirSync(base)) { const f = join(base, d, `${sessionId}.jsonl`); if (existsSync(f)) return f; }
  } catch {}
  return null;
}

// Claude: a message in the ongoing live session. It carries on the session that's there (stopping its idle process first,
// as `claude --resume --bg` needs) or starts one. Returns { ok, answer, chat, note }, or { ok: false, error, started }:
// started says whether the session got the message, which decides if the headless way may still try.
async function runClaudeLive(job, file, chat) {
  const { cli, brain, timeout_ms: timeout } = job.spec;
  const jobs = dirname(file), cwd = chatFolder(file), end = Date.now() + timeout;
  const settingsFile = join(jobs, 'claude-chat.settings.json');
  writeFileSync(settingsFile, JSON.stringify(claudeChatSettings(), null, 1));
  writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { brain: { type: 'stdio', command: brain.command, args: brain.args } } }, null, 1));
  writeFileSync(join(cwd, 'CLAUDE.md'), chatNotes('claude'));
  const claude = (args, wait = 60_000) => run(cli.cmd, [...cli.pre, ...args], '', { cwd, timeout: wait, tree: false, quick: true });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const poll = Number(process.env.SECOND_BRAIN_DELEGATE_POLL_MS) || 2500;
  const agents = async () => {
    const r = await claude(['agents', '--json', '--all']);
    try { const v = JSON.parse(r.out); return Array.isArray(v) ? v : v.sessions || v.agents || []; } catch { return null; }
  };
  const resumable = Boolean(chat?.id && transcriptOf(chat.id));
  const message = prompt(job, { first: !resumable });

  let resume = '';
  if (resumable) {
    resume = chat.id;
    // a turn the user started in the app finishes first; then the idle process stops, so the session can take this message
    // (and even a stopped one still in the list makes --resume start a copy, so it comes off the list too)
    for (;;) {
      const mine = ((await agents()) || []).filter(e => e.sessionId === chat.id);
      if (!mine.length) break;
      if (mine.some(e => e.state === 'working')) {
        if (Date.now() > end) return { ok: false, started: false, error: `the ${CLAUDE_CHAT} session stayed busy for ${Math.round(timeout / 60_000)} minutes` };
        await sleep(poll);
        continue;
      }
      const live = mine.filter(e => !['stopped', 'failed'].includes(e.state));
      for (const e of live) { await claude(['stop', e.id]); }
      for (let k = 0; live.length && k < 10; k++) {
        await sleep(Math.min(poll, 1000));
        const still = ((await agents()) || []).filter(e => live.some(x => x.id === e.id) && !['stopped', 'failed'].includes(e.state));
        if (!still.length) break;
      }
      for (const e of mine) { await claude(['rm', e.id]); }
      if (Date.now() > end) return { ok: false, started: false, error: `the ${CLAUDE_CHAT} session couldn't be stopped to take the message` };
    }
  }

  // named for the topic it starts with, as a new topic gets a new chat
  const name = (resume && chat?.name) || `${CLAUDE_CHAT}: ${shorten(job.task, 40)}`;
  const r = await claude(claudeBgArgs({ settingsFile, depth: job.depth, name, resume, message }));
  const bg = `${r.out}\n${r.err}`.match(/backgrounded\W+([0-9a-f]{6,})/i)?.[1];
  if (!bg) return { ok: false, started: false, error: why('claude', `${r.err}\n${r.out}`, { code: r.code }) };

  // wait for the answer: the transcript has the message and a reply, the same on two looks in a row, and the session
  // isn't working any more
  // (or, if the list can't be read, the same on three looks)
  let sessionId = '', last = null, before = null, steady = 0;
  for (;;) {
    await sleep(poll);
    const listed = await agents();
    const entry = (listed || []).find(e => e.id === bg);
    if (entry) last = entry;
    sessionId = entry?.sessionId || sessionId;
    const f = sessionId && transcriptOf(sessionId);
    const text = f ? readFileSync(f, 'utf8') : '';
    const reply = f ? replyIn(text, message) : null;
    steady = reply && reply === before ? steady + 1 : 0;
    const idle = entry ? entry.state !== 'working' : !listed && steady >= 2;
    const settled = idle && reply && steady >= 1;
    before = reply;
    if (settled) {
      if (reply.length < 300 && /usage limit|hit your limit|limit reached|rate.?limit/i.test(reply)) return { ok: false, started: true, error: why('claude', reply) };
      return { ok: true, answer: reply, chat: nextChat(resume === sessionId ? chat : null, sessionId, { bg, name, tokens: contextSize(text) }),
        note: `In the Claude app's Code tab (and at claude.ai/code), the session "${name}" on the user's PC; while it's online (about an hour after each message) he can open it there and type.` };
    }
    if (entry && ['failed', 'stopped'].includes(entry.state) && !reply) return { ok: false, started: Boolean(f), error: `the ${CLAUDE_CHAT} session ${entry.state}${entry.status ? ` (${shorten(entry.status, 160)})` : ''}` };
    if (Date.now() > end) return { ok: false, started: true, error: `no answer within ${Math.round(timeout / 60_000)} minutes${last?.status ? ` (${shorten(last.status, 160)})` : ''}` };
  }
}

// Claude: the live session, or headless `claude -p` where it can't start (settings "headless": true always uses that)
async function runClaude(job, file, chat) {
  if (job.spec.headless) return runClaudeHeadless(job, file);
  let live;
  try { live = await runClaudeLive(job, file, chat); } catch (e) { live = { ok: false, started: false, error: e.message }; }
  if (live.ok || live.started) return live;
  const r = await runClaudeHeadless(job, file);
  return { ...r, fallback: live.error };
}

export async function runJob(file) {
  let job = readJob(file);
  if (!job || job.status !== 'working') return job;
  writeJob(file, job = { ...job, runner_pid: process.pid });
  await waitTurn(job, file);
  writeJob(file, job = { ...job, began: new Date().toISOString() });
  const t0 = Date.now();
  const jobs = dirname(file);
  const chat = job.code ? null : currentChat(readChats(jobs), job.to, { fresh: job.new_chat, turns: job.spec.chat_turns, tokens: job.spec.chat_tokens });
  let r;
  try { r = await (job.code ? runBuild : job.to === 'chatgpt' ? runCodex : runClaude)(job, file, chat); }
  catch (e) { r = { ok: false, error: e.message }; }
  if (r.ok && r.chat) { try { saveChat(jobs, job.to, r.chat); } catch {} }
  let answer = r.ok ? r.answer : '', handoff = null;
  if (answer.length > ANSWER_MAX) answer = `${answer.slice(0, ANSWER_MAX)}\n\n[cut: the answer was longer than ${ANSWER_MAX.toLocaleString('en-US')} characters]`;
  // the handoff first, so it's there by the time the asking assistant has the answer
  if (r.ok && job.spec.handoffs) {
    try {
      const t = TARGETS[job.to].name;
      const saved = new Brain({ index: job.spec.index, handoffs: job.spec.handoffs }).saveHandoff({
        topic: `${job.from} asked ${t}: ${shorten(job.task, 70)}`,
        summary: `${job.from} handed this to ${t} on the user's PC: ${shorten(job.task, 600)}\n\n${t}'s answer: ${shorten(answer, 1500)}`
          + (r.note ? `\n\nThe chat: ${r.note}` : ''),
        via: `${t}-for-${tag(job.from)}`,
      });
      if (!saved.ok) handoff = saved.error;
    } catch (e) { handoff = e.message; }
  }
  job = { ...job, status: r.ok ? 'done' : 'failed', finished: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000),
    ...(r.ok ? { answer, ...(r.chat?.id ? { chat: r.chat.id } : {}), ...(r.note ? { chat_note: r.note } : {}) } : { error: r.error }), ...(r.branch ? { branch: r.branch } : {}),
    ...(r.fallback ? { fallback: r.fallback } : {}), ...(handoff ? { handoff } : {}) };
  writeJob(file, job);
  return job;
}

// ---- command line ----

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (/^--(index|notes|similar|arms|handoffs|upcoming|inbox|jobs|run|depth|client)$/.test(a)) o[a.slice(2)] = argv[++i];
    else if (a === '--check' || a === '--help' || a === '-h' || a === '--new' || a === '--code') o[a.replace(/^-+/, '')] = true;
    else if (a === '--try') { o.try = argv[++i]; o.task = argv[++i]; }
    else o._.push(a);
  }
  const env = k => process.env[`SECOND_BRAIN_${k.toUpperCase()}`];
  for (const k of ['index', 'notes', 'similar', 'arms', 'handoffs', 'upcoming', 'inbox']) o[k] ??= env(k);
  o.jobs ??= process.env.SECOND_BRAIN_DELEGATIONS ?? (o.index ? join(dirname(resolve(o.index)), '.pipeline', 'delegations') : null);
  return o;
}

async function main(argv) {
  const o = parse(argv);
  if (o.run) { await runJob(resolve(o.run)); return 0; }
  if (o.check) {
    for (const t of Object.keys(TARGETS)) {
      const cli = findCli(t);
      process.stdout.write(`${TARGETS[t].name}: ${cli ? `${TARGETS[t].runs} at ${cli.path}` : `${TARGETS[t].cli} not found`}\n`);
    }
    if (o.jobs) for (const [t, c] of Object.entries(readChats(o.jobs))) {
      process.stdout.write(`Chat with ${TARGETS[t]?.name || t}: ${c.id} (${c.turns} message${c.turns === 1 ? '' : 's'}${c.tokens ? `, about ${Math.round(c.tokens / 1000)}k tokens` : ''}${c.name ? `, "${c.name}"` : ''})\n`);
    }
    return 0;
  }
  if (o.try && o.task && o.index) {
    if (!TARGETS[o.try]) { process.stderr.write(`--try takes ${Object.keys(TARGETS).join(' or ')}\n`); return 1; }
    const d = createDelegation({ jobs: o.jobs, brain: o, client: o.client || 'terminal', only: new Set([o.try]), log: m => process.stderr.write(`${m}\n`) });
    if (!d) { process.stderr.write(`${TARGETS[o.try].cli} isn't installed here\n`); return 1; }
    let res = await d.call(TARGETS[o.try].tool, { task: o.task, ...(o.depth ? { depth: o.depth } : {}), ...(o.new ? { new_chat: true } : {}), ...(o.code ? { code: true } : {}), wait_seconds: WAIT_MAX });
    while (res.ok && res.status === 'working') res = await d.call('delegation_result', { job: res.job, wait_seconds: WAIT_MAX });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return res.ok ? 0 : 1;
  }
  process.stderr.write('Usage: node scripts/delegate.mjs --check | --try chatgpt|claude "task" --index brain-index.json [--notes …] [--arms "*"] [--handoffs …] [--depth quick|normal|deep] [--new] [--code]\n');
  return o.help ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF_FILE) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { process.stderr.write(`${e.stack || e.message}\n`); process.exitCode = 1; });
}
