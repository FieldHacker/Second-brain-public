// Background text jobs: small, known routines stay local; everything else uses plan-based delegation.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createDelegation } from './delegate.mjs';

export const DEFAULTS = { model: 'qwen3:14b', ollama: 'http://127.0.0.1:11434',
  maxLocalChars: 16_000, maxLocalContext: 4_000, timeoutMs: 30_000, cloud: 'chatgpt' };
const ROUTINE = new Set(['summary', 'short-summary', 'tagging', 'tags', 'title', 'nudge', 'transcript-cleanup']);

// Settings live alongside delegate.mjs's settings, under "router". Dependencies can be replaced by offline tests.
export function createRouter({ jobs, brain, settingsPath, settings = {}, model, ollama, pauseFlag,
  timeoutMs, fetchImpl = fetch, delegation, env = process.env } = {}) {
  brain ??= { index: env.SECOND_BRAIN_INDEX, notes: env.SECOND_BRAIN_NOTES, arms: env.SECOND_BRAIN_ARMS,
    handoffs: env.SECOND_BRAIN_HANDOFFS, upcoming: env.SECOND_BRAIN_UPCOMING };
  jobs ??= env.SECOND_BRAIN_DELEGATIONS || (brain.index && join(dirname(brain.index), '.pipeline', 'delegations'));
  settingsPath ??= jobs && join(jobs, 'settings.json');
  let saved = {};
  if (settingsPath && existsSync(settingsPath)) saved = JSON.parse(readFileSync(settingsPath, 'utf8')).router || {};
  const config = { ...DEFAULTS, ...saved, ...settings };
  for (const [k, v] of Object.entries({ model, ollama, pauseFlag, timeoutMs })) if (v !== undefined) config[k] = v;
  for (const k of ['maxLocalChars', 'maxLocalContext', 'timeoutMs']) {
    if (!Number.isFinite(config[k]) || config[k] < (k === 'timeoutMs' ? 1 : 0)) throw new Error(`router.${k} must be a positive size or timeout (size may be zero)`);
  }
  if (!['chatgpt', 'claude'].includes(config.cloud)) throw new Error('router.cloud must be chatgpt or claude');
  const base = new URL(config.ollama);
  if (!['http:', 'https:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
    throw new Error('router.ollama must be on this computer');
  const flag = config.pauseFlag || (jobs && join(dirname(jobs), 'gaming.flag'))
    || (settingsPath && join(dirname(settingsPath), '..', 'gaming.flag'));

  return async function route(task, { kind = 'advanced', contextSize = 0, depth, newChat = false } = {}) {
    const messages = typeof task === 'string' ? [{ role: 'user', content: task }] : task;
    if (!Array.isArray(messages) || !messages.length || messages.some(m => !['system', 'user', 'assistant'].includes(m?.role) || typeof m.content !== 'string'))
      throw new Error('route needs a task string or text messages');
    if (!Number.isFinite(contextSize) || contextSize < 0) throw new Error('contextSize must be a nonnegative token count');
    if (depth !== undefined && !['quick', 'normal', 'deep'].includes(depth)) throw new Error('depth must be quick, normal, or deep');
    const chars = messages.reduce((n, m) => n + m.content.length, 0);
    if (!chars) throw new Error('route needs a nonempty task');
    let fallback;
    const easy = ROUTINE.has(kind) && chars <= config.maxLocalChars && Math.max(contextSize, Math.ceil(chars / 4)) <= config.maxLocalContext;
    if (easy) {
      if (flag && existsSync(flag)) fallback = 'game mode';
      else try {
        const res = await fetchImpl(`${config.ollama.replace(/\/+$/, '')}/api/chat`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(config.timeoutMs),
          body: JSON.stringify({ model: config.model, messages, stream: false, think: false, keep_alive: '10m',
            options: { num_ctx: 8192, temperature: 0.2 } }),
        });
        if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
        const body = await res.json();
        const answer = String(body.message?.content || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
        if (!answer || body.done === false || body.done_reason === 'length') throw new Error('Ollama returned an empty or incomplete answer');
        return { answer, provider: 'ollama', model: config.model };
      } catch { fallback = 'Ollama unavailable'; }
    }
    // createDelegation enforces its own availability, daily limits and 20,000-character task cap.
    const d = delegation ?? createDelegation({ jobs, brain, client: 'Second Brain router', only: new Set([config.cloud]) });
    if (!d || (d.targets && !d.targets.includes(config.cloud))) throw new Error(`Router needs ${config.cloud} delegation; configure SECOND_BRAIN_INDEX and its CLI/settings`);
    const prompt = typeof task === 'string' ? task : messages.map(m => `${m.role.toUpperCase()}:\n${m.content}`).join('\n\n');
    let r = await d.call(`ask_${config.cloud}`, { task: prompt, depth: depth || (easy ? 'quick' : 'normal'), ...(newChat ? { new_chat: true } : {}), wait_seconds: 110 });
    while (r.ok && r.status === 'working') r = await d.call('delegation_result', { job: r.job, wait_seconds: 110 });
    if (!r.ok || typeof r.answer !== 'string' || !r.answer.trim()) throw new Error(r.error || 'Delegation returned no answer');
    return { answer: r.answer.trim(), provider: config.cloud, model: r.model || config.cloud, ...(fallback ? { fallback } : {}) };
  };
}

// Reads current settings and game-mode state for each standalone call; batch callers can reuse createRouter().
export const route = (task, options) => createRouter()(task, options);
