// Asking about your notes: the prompts, a local model's streamed answer, and links that open ChatGPT or
// Claude with the question filled in. Nothing here touches the page, so the tests run it in Node.

// A link can carry only so much: ChatGPT's and Claude's own limits are well above this, but a link much
// longer than a few kilobytes gets cut or refused along the way.
export const LINK_MAX = 6000;

export const ASK_SYSTEM =
  'You answer questions about the user\'s own notes and past ChatGPT and Claude chats, using only the numbered sources ' +
  'given. Cite the sources you use like [1] or [2][3], right after the sentence they support. If the sources ' +
  'don\'t answer the question, say so plainly instead of guessing. Be direct and brief: a few sentences or a ' +
  'short list. Dates matter: say when something was decided or last discussed if the sources show it.';

const clip = (text, max) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40)).trim() + '…';
};

// "[1] Title › Section (May 3, 2026)" and the passage, for each source
export function sourceBlock(sources, perSource = 1200) {
  return sources.map((s, k) => `[${k + 1}] ${s.title}${s.section ? ` › ${s.section}` : ''}${s.date ? ` (${s.date})` : ''}\n${clip(s.text, perSource)}`).join('\n\n');
}

export function answerMessages(question, sources) {
  return [
    { role: 'system', content: ASK_SYSTEM },
    { role: 'user', content: `Sources from my notes:\n\n${sourceBlock(sources)}\n\nQuestion: ${String(question).trim()}` },
  ];
}

// The model turns a question into words to search for (synonyms and the likely terms in the notes).
export function keywordMessages(question) {
  return [
    { role: 'system', content: 'You turn a question into search keywords for a keyword search over the user\'s notes. Reply with 4 to 8 keywords or short phrases separated by commas, including likely synonyms and the specific terms the notes would use. Nothing else.' },
    { role: 'user', content: String(question).trim() },
  ];
}

export function parseKeywords(text) {
  return [...new Set(stripThinking(text).replace(/^[^:\n]*keywords?\s*:/i, '').split(/[,\n;]+/)
    .map(k => k.replace(/^[\s\-*•\d.)"']+|["'.\s]+$/g, '').toLowerCase()).filter(k => k && k.length <= 40))].slice(0, 8);
}

// Thinking models can put their reasoning in <think>…</think>; it never belongs in the answer.
export function stripThinking(text) {
  return String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^\s+/, '');
}

// Ollama streams one JSON object per line; a chunk can end mid-line.
export function ndjsonReader() {
  let rest = '';
  return {
    push(chunk) {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop();
      return lines.filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    },
    end() { const last = rest.trim(); rest = ''; if (!last) return []; try { return [JSON.parse(last)]; } catch { return []; } },
  };
}

// The prompt for ChatGPT, Claude or the clipboard: the question with its sources, so the answer is grounded
// in the notes even without the local model.
export function pastePrompt(question, sources, max = LINK_MAX) {
  const head = sources.length
    ? 'Here are parts of my own notes and past ChatGPT and Claude chats. Answer my question from them, and say which part you used.\n\n'
    : '';
  const q = `\n\nMy question: ${String(question).trim()}`;
  let per = 1200, body = sourceBlock(sources, per);
  while (sources.length && head.length + body.length + q.length > max && per > 200) body = sourceBlock(sources, per -= 150);
  let all = head + body + q;
  if (all.length > max) all = clip(head + body, max - q.length) + q;
  return all;
}

export const chatgptLink = prompt => `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`;
export const claudeLink = prompt => `https://claude.ai/new?q=${encodeURIComponent(prompt)}`;

// The answer as blocks of plain text pieces (never HTML): paragraphs, list items and headings, with
// **bold** and [n] citations marked, so the page can build it with textContent only.
export function answerBlocks(text) {
  const blocks = [];
  let para = [];
  const flush = () => { if (para.length) blocks.push({ type: 'p', parts: inline(para.join(' ')) }); para = []; };
  for (const raw of stripThinking(text).split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    const head = line.match(/^#{1,4}\s+(.*)$/);
    if (item) { flush(); blocks.push({ type: 'li', parts: inline(item[1]) }); }
    else if (head) { flush(); blocks.push({ type: 'h', parts: inline(head[1]) }); }
    else para.push(line);
  }
  flush();
  return blocks;
}

function inline(text) {
  const parts = [];
  const re = /\*\*([^*]+)\*\*|\[(\d{1,2})\]/g;
  let at = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push(m[1] !== undefined ? { bold: m[1] } : { cite: Number(m[2]) });
    at = re.lastIndex;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

// Which local models can answer: everything but embedding models, the user's last pick first, then a sensible
// default for a 16-24 GB graphics card.
export function chatModels(tags, remembered) {
  const names = (tags?.models || []).map(m => m.name || m.model).filter(n => n && !/embed|bge|minilm|e5-|gte-/i.test(n));
  const prefer = [remembered, 'qwen3:14b', 'qwen3:8b', 'qwen3:30b', 'llama3.1:8b', 'llama3:8b'];
  const pick = prefer.find(p => p && names.includes(p)) || names[0] || null;
  return { names, pick };
}

// Thinking models answer much faster with thinking off; other models reject the option, so it's only sent
// to families that have it.
export const thinks = model => /qwen3|deepseek-r1|magistral/i.test(model || '');

// ---- a conversation with your notes ----
// Ask keeps a conversation: each question finds its own sources, and the earlier questions and answers go along
// as context, so "and what about the pump?" works. Earlier answers lose their [n] citations, which pointed at
// earlier sources.

export const CHAT_SYSTEM =
  'You help the user with their own notes and past ChatGPT and Claude chats, in a conversation. For facts, use ' +
  'only the numbered sources given with the latest question, and cite them like [1] or [2][3] right after the ' +
  'sentence they support. Earlier questions and answers only tell you what the user means. Sources marked "AI ' +
  'summary" were written by a local model from a chat; when a chat\'s own passages are also given, trust those. ' +
  'If the sources don\'t answer it, say so plainly instead of guessing. Be direct and brief: a few sentences or a ' +
  'short list. Say when something was decided or last discussed if the sources show it.';

const stripCites = text => stripThinking(text).replace(/\s?\[\d{1,2}\]/g, '');

// the conversation so far (question, answer pairs), then the new question with its sources
export function chatMessages(history, question, sources, { turns = 4, answerMax = 700 } = {}) {
  const msgs = [{ role: 'system', content: CHAT_SYSTEM }];
  for (const t of history.filter(t => t && t.q).slice(-turns)) {
    msgs.push({ role: 'user', content: clip(t.q, 600) });
    msgs.push({ role: 'assistant', content: t.answer ? clip(stripCites(t.answer), answerMax) : '(No answer: the user looked at the sources.)' });
  }
  msgs.push({ role: 'user', content: `Sources from my notes:\n\n${sourceBlock(sources)}\n\nQuestion: ${String(question).trim()}` });
  return msgs;
}

// search words for a follow-up need the conversation: "what about the pump?" means the pump in the glovebox
export function chatKeywordMessages(history, question) {
  const earlier = history.filter(t => t && t.q).slice(-2).map(t => clip(t.q, 200));
  const [system] = keywordMessages('');
  return [system, { role: 'user', content: earlier.length ? `Earlier in this conversation: ${earlier.join(' / ')}\n\nNew question: ${String(question).trim()}` : String(question).trim() }];
}

// What a question asks for beyond its words: a stretch of time ("this week", "lately") and whether it's about
// what is still open. since is a time in milliseconds, or null.
export function questionIntent(question, now = Date.now()) {
  const q = String(question).toLowerCase();
  let days = null;
  if (/\btoday\b/.test(q)) days = 1;
  else if (/\byesterday\b/.test(q)) days = 2;
  else if (/\blast week\b/.test(q)) days = 14;
  else if (/\b(this|past) week\b|\b(past|last) (few|couple of|\d+) days\b/.test(q)) days = 7;
  else if (/\b(this|past|last) month\b|\blately\b|\brecent(ly)?\b|\bthese days\b/.test(q)) days = 31;
  const open = /\b(still open|open (items|questions|threads|tasks)|what'?s open|unfinished|unresolved|left to do|to-?dos?|next steps?|pending|loose ends|still need)\b/.test(q);
  return { since: days ? now - days * 864e5 : null, days, open };
}

// The prompt for ChatGPT or Claude when the conversation continues there: the last few exchanges, then the
// question with its sources, within what a link can carry.
export function chatPastePrompt(history, question, sources, max = LINK_MAX) {
  const earlier = history.filter(t => t && t.q).slice(-3)
    .map(t => `Me: ${clip(t.q, 300)}${t.answer ? `\nYou: ${clip(stripCites(t.answer), 500)}` : ''}`).join('\n\n');
  let lead = earlier ? `Our conversation so far:\n\n${earlier}\n\n` : '';
  if (lead.length > max / 3) lead = clip(lead, Math.floor(max / 3)) + '\n\n';
  return lead + pastePrompt(question, sources, max - lead.length);
}

// Starting points, when the conversation is empty: about the open note, an arm, or everything.
export function suggestions({ note = null, arm = null } = {}) {
  if (note) return [{ text: 'Summarize this note', run: true }, { text: 'What did I decide here?', run: true }, { text: 'What is still open here?', run: true }];
  if (arm) return [{ text: `What happened in ${arm} lately?`, run: true }, { text: `What is still open in ${arm}?`, run: true }, { text: 'What did I decide about ', run: false }];
  return [{ text: 'What did I work on this week?', run: true }, { text: 'What is still open?', run: true }, { text: 'What did I decide about ', run: false }];
}

// A summary as one passage of plain text, the same way the builder writes it into the --index file.
export const summaryPlain = s => [s.g, s.d?.length ? `Decided: ${s.d.join('; ')}.` : '', s.o?.length ? `Still open: ${s.o.join('; ')}.` : ''].filter(Boolean).join(' ');
