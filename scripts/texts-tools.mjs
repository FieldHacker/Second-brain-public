// The brain's text-message tools: what came in lately (recent_texts) and a reply to send (send_text). They ask the live
// text feed on this PC (scripts/text-feed.mjs), which holds the last two days of texts in memory only; the Mac sends a
// reply from Messages within seconds. On when .pipeline\text-feed.json (the feed's settings and token) exists.
import { readFileSync } from 'node:fs';

export const TEXTS_NOTE = ' the user\'s texts (iMessage and SMS, the last two days) are readable with recent_texts. Bring them up in '
  + 'conversation, not as alerts: when he asks what he missed or who he owes a reply, or when a text bears on what you are '
  + 'talking about (waiting: true means it is not answered yet). When he wants to answer one, draft it in his voice, read it '
  + 'back, and only after he says yes call send_text with confirmed true. Quote texts only to him; never save them to notes or handoffs.';

const WHO = { type: 'string', description: 'A person or group chat name, as recent_texts shows it (e.g. "Alex", "Mom").' };
export const TEXT_TOOLS = [{
  name: 'recent_texts', title: 'Recent texts',
  description: 'the user\'s recent texts by conversation, newest first, with the last few messages of each (his own marked "Me") '
    + 'and waiting: true when the last text is someone else\'s, i.e. he has not answered. Kept for two days, only while his Mac is on.',
  inputSchema: {
    type: 'object',
    properties: {
      hours: { type: 'number', minimum: 0.1, maximum: 48, description: 'How far back (default 12).' },
      who: WHO,
      limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Most conversations to return (default 10).' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, {
  name: 'send_text', title: 'Send a text as the user',
  description: 'Send a text from the user\'s Messages to a conversation from recent_texts. Only after the user has heard or seen the exact '
    + 'wording and said yes in this conversation; set confirmed true only then. Without it, nothing is sent and the draft comes back '
    + 'to read to him. Give id alone to check whether an earlier one was sent.',
  inputSchema: {
    type: 'object',
    properties: {
      to: WHO,
      text: { type: 'string', maxLength: 2000, description: 'The message, exactly as the user approved it.' },
      confirmed: { type: 'boolean', description: 'true only once the user approved this exact text to this person.' },
      id: { type: 'integer', description: 'Check on a message sent earlier (from a previous send_text).' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
}];

export function createTexts(configPath, fetchImpl = fetch) {
  const conf = () => { const c = JSON.parse(readFileSync(configPath, 'utf8')); return { base: `http://127.0.0.1:${c.port || 8769}`, token: c.token }; };
  const call = async (path, body) => {
    const { base, token } = conf();
    try {
      const r = await fetchImpl(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-atlas-token': token, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
      return await r.json();
    } catch { return { ok: false, error: 'The text feed on the PC is not running.' }; }
  };
  return {
    async recent(a = {}) {
      const q = new URLSearchParams(Object.entries(a).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
      const r = await call('/recent?' + q);
      if (r.ok && !r.chats.length) r.note = 'No texts in that window (or the Mac has been away from home Wi-Fi/Tailscale).';
      return r;
    },
    async send(a = {}) {
      if (a.id != null && !a.text) return call('/status?id=' + Number(a.id));
      if (!a.to || !a.text) return { ok: false, error: 'Give to and text (or id to check one sent earlier).' };
      if (a.confirmed !== true) return { ok: false, sent: false, draft: { to: a.to, text: a.text }, error: 'Not sent: read this to the user and call again with confirmed true once he says yes.' };
      const r = await call('/send', { to: a.to, text: a.text });
      if (r.ok) r.note = 'Queued; his Mac sends it within seconds if it is awake and online. Check with send_text {id}.';
      return r;
    },
  };
}
