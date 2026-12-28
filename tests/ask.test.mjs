import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerMessages, parseKeywords, stripThinking, ndjsonReader, pastePrompt, chatgptLink, claudeLink, answerBlocks, chatModels, thinks, LINK_MAX,
  chatMessages, chatKeywordMessages, questionIntent, chatPastePrompt, suggestions, summaryPlain } from '../src/ask.js';

const sources = [
  { title: 'Wake word tuning', section: 'How do I lower the threshold?', date: 'Aug 2026', text: 'Set the threshold to 0.15 and re-arm faster. '.repeat(10) },
  { title: 'Room hub', section: '', date: 'May 2026 – Aug 2026', text: 'The Pi listens with openWakeWord.' },
];

test('the local model gets numbered sources and the question', () => {
  const [system, user] = answerMessages('What threshold did I pick?', sources);
  assert.equal(system.role, 'system');
  assert.match(system.content, /only the numbered sources/);
  assert.match(user.content, /^Sources from my notes:\n\n\[1\] Wake word tuning › How do I lower the threshold\? \(Aug 2026\)\nSet the threshold/);
  assert.match(user.content, /\n\n\[2\] Room hub \(May 2026 – Aug 2026\)\nThe Pi listens/);
  assert.match(user.content, /Question: What threshold did I pick\?$/);
});

test('keywords, thinking and streamed lines are read robustly', () => {
  assert.deepEqual(parseKeywords('<think>hmm</think>Keywords: wake word, threshold;\n- "re-arm".'), ['wake word', 'threshold', 're-arm']);
  assert.equal(stripThinking('<think>secret plan</think>\nAnswer.'), 'Answer.');
  assert.equal(stripThinking('<think>still thinking'), '');
  const r = ndjsonReader();
  assert.deepEqual(r.push('{"a":1}\n{"b"'), [{ a: 1 }]);
  assert.deepEqual(r.push(':2}\nnot json\n'), [{ b: 2 }]);
  assert.deepEqual(r.push('{"done":true}'), []);
  assert.deepEqual(r.end(), [{ done: true }]);
});

test('ChatGPT and Claude links carry the question with its sources, within a safe length', () => {
  const prompt = pastePrompt('What threshold did I pick?', sources);
  assert.match(prompt, /^Here are parts of my own notes/);
  assert.match(prompt, /My question: What threshold did I pick\?$/);
  assert.equal(decodeURIComponent(chatgptLink(prompt).split('?q=')[1]), prompt);
  assert.match(chatgptLink(prompt), /^https:\/\/chatgpt\.com\/\?q=/);
  assert.match(claudeLink(prompt), /^https:\/\/claude\.ai\/new\?q=/);
  const many = Array.from({ length: 8 }, (_, k) => ({ title: `Chat ${k}`, section: 'S', date: 'Jan 2026', text: 'word '.repeat(2000) }));
  const long = pastePrompt('A question?', many);
  assert.ok(long.length <= LINK_MAX, long.length);
  assert.match(long, /My question: A question\?$/);                    // the question is never the part cut
  assert.equal(pastePrompt('Just this?', []), '\n\nMy question: Just this?');
});

test('answers become plain text blocks with citations, never HTML', () => {
  const blocks = answerBlocks('<think>x</think>You chose **0.15** [1].\n\n- Re-arm [2][9]\n- <img src=x onerror=alert(1)>\n## Next');
  assert.deepEqual(blocks[0], { type: 'p', parts: [{ text: 'You chose ' }, { bold: '0.15' }, { text: ' ' }, { cite: 1 }, { text: '.' }] });
  assert.deepEqual(blocks[1].parts, [{ text: 'Re-arm ' }, { cite: 2 }, { cite: 9 }]);
  assert.deepEqual(blocks[2], { type: 'li', parts: [{ text: '<img src=x onerror=alert(1)>' }] });   // text, shown as text
  assert.equal(blocks[3].type, 'h');
});

test('the model list skips embedding models and remembers the last pick', () => {
  const tags = { models: [{ name: 'nomic-embed-text:latest' }, { name: 'llama3:8b' }, { name: 'qwen3:14b' }, { name: 'qwen3:8b' }] };
  assert.deepEqual(chatModels(tags, null), { names: ['llama3:8b', 'qwen3:14b', 'qwen3:8b'], pick: 'qwen3:14b' });
  assert.equal(chatModels(tags, 'llama3:8b').pick, 'llama3:8b');
  assert.equal(chatModels(tags, 'gone:1b').pick, 'qwen3:14b');
  assert.deepEqual(chatModels({}, null), { names: [], pick: null });
  assert.ok(thinks('qwen3:14b') && !thinks('llama3:8b'));
});

test('a conversation keeps its earlier turns as context, without their old citations', () => {
  const history = [
    { q: 'What threshold did I pick?', answer: 'You picked 0.15 [1], and re-arm faster [2].' },
    { q: 'Why?', answer: '' },
  ];
  const msgs = chatMessages(history, 'And for the night mode?', sources);
  assert.deepEqual(msgs.map(m => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.match(msgs[0].content, /conversation/);
  assert.match(msgs[0].content, /AI summary/);
  assert.equal(msgs[2].content, 'You picked 0.15, and re-arm faster.');
  assert.match(msgs[4].content, /No answer/);
  assert.match(msgs[5].content, /^Sources from my notes:\n\n\[1\] Wake word tuning/);
  assert.match(msgs[5].content, /Question: And for the night mode\?$/);
  // only the last few turns go along
  const long = Array.from({ length: 10 }, (_, k) => ({ q: `Question ${k}?`, answer: `Answer ${k}. ${'more '.repeat(400)}` }));
  const m2 = chatMessages(long, 'Last?', []);
  assert.equal(m2.length, 1 + 4 * 2 + 1);
  assert.match(m2[1].content, /^Question 6\?/);
  assert.ok(m2[2].content.length <= 701);
  // search words for a follow-up see the earlier questions
  const [, user] = chatKeywordMessages(history, 'what about the pump?');
  assert.match(user.content, /^Earlier in this conversation: What threshold did I pick\? \/ Why\?\n\nNew question: what about the pump\?$/);
  assert.equal(chatKeywordMessages([], 'pump oil?')[1].content, 'pump oil?');
});

test('questions about a time or about what is open are recognized', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  assert.deepEqual(questionIntent('What did I work on this week?', now), { since: now - 7 * 864e5, days: 7, open: false });
  assert.equal(questionIntent('what did I do yesterday', now).days, 2);
  assert.equal(questionIntent('Anything new lately?', now).days, 31);
  assert.equal(questionIntent('What is still open?', now).open, true);
  assert.equal(questionIntent('next steps for the glovebox', now).open, true);
  assert.deepEqual(questionIntent('What threshold did I pick?', now), { since: null, days: null, open: false });
  assert.equal(questionIntent('Is the open-source license fine?', now).open, false);
});

test('continuing in ChatGPT or Claude carries the conversation, within a link', () => {
  const history = [{ q: 'What threshold did I pick?', answer: 'You picked 0.15 [1].' }];
  const prompt = chatPastePrompt(history, 'And at night?', sources);
  assert.match(prompt, /^Our conversation so far:\n\nMe: What threshold did I pick\?\nYou: You picked 0\.15\.\n\nHere are parts of my own notes/);
  assert.match(prompt, /My question: And at night\?$/);
  const many = Array.from({ length: 8 }, (_, k) => ({ title: `Chat ${k}`, section: 'S', date: 'Jan 2026', text: 'word '.repeat(2000) }));
  const longHistory = Array.from({ length: 6 }, (_, k) => ({ q: 'q '.repeat(300), answer: 'a '.repeat(600) }));
  const long = chatPastePrompt(longHistory, 'A question?', many);
  assert.ok(long.length <= LINK_MAX, long.length);
  assert.match(long, /My question: A question\?$/);
  assert.equal(chatPastePrompt([], 'Just this?', []), pastePrompt('Just this?', []));
});

test('starting points fit what you are looking at, and summaries read as one passage', () => {
  assert.deepEqual(suggestions({ note: 'Glovebox' }).map(s => s.text), ['Summarize this note', 'What did I decide here?', 'What is still open here?']);
  assert.match(suggestions({ arm: 'Builds' })[0].text, /Builds/);
  assert.equal(suggestions().find(s => !s.run).text, 'What did I decide about ');
  assert.equal(summaryPlain({ g: 'Fixed the pump.', d: ['New oil'], o: [] }), 'Fixed the pump. Decided: New oil.');
  assert.equal(summaryPlain({ g: 'Fixed the pump.', d: [], o: ['Order caps', 'Test'] }), 'Fixed the pump. Still open: Order caps; Test.');
});
