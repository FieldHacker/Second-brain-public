// Which model in Ollama on this computer can look at pictures.

export const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const VISION_NAME_RE = /(?:llava|moondream|minicpm-v|qwen[\d.]*-?vl|llama3\.2-vision|gemma3|bakllava|granite[\d.]*-vision|mistral-small3|pixtral|vision|-vl\b)/i;

export function assertLocalOllamaUrl(raw) {
  const url = new URL(raw || DEFAULT_OLLAMA);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('The vision model must run on local Ollama (localhost, 127.0.0.1, or ::1).');
  }
  return url.toString().replace(/\/+$/, '');
}

export async function pickVisionModel({ ollama = DEFAULT_OLLAMA, model = '', fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const base = assertLocalOllamaUrl(ollama);
  const res = await fetchImpl(`${base}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res || !res.ok) return null;
  const body = await res.json();
  const models = Array.isArray(body?.models) ? body.models.map(m => String(m?.name || '')).filter(Boolean) : [];
  if (!models.length) return null;
  if (model) {
    const exact = models.find(m => m === model || m.startsWith(`${model}:`));
    if (exact) return exact;
    return model; // let Ollama try the explicitly configured name
  }
  const byName = models.find(m => VISION_NAME_RE.test(m));
  if (byName) return byName;
  // Fall back to checking /api/show capabilities for "vision"
  for (const candidate of models.slice(0, 12)) {
    try {
      const showRes = await fetchImpl(`${base}/api/show`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify({ model: candidate }),
      });
      if (!showRes.ok) continue;
      const info = await showRes.json();
      if (Array.isArray(info?.capabilities) && info.capabilities.includes('vision')) return candidate;
    } catch { /* skip */ }
  }
  return null;
}
