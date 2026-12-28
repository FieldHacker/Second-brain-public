---
name: second-brain
description: Search and read the user's Second Brain (his own notes plus his past ChatGPT and Claude chats) and propose notes for it. Use when he asks what he decided, worked on, asked, planned or was told before ("what did I decide about...", "when did I...", "find my notes on..."), when his own past work would help with the task, or when he asks to save something to his brain or his notes. Not for general knowledge he hasn't written about.
license: MIT
compatibility: Needs the second-brain MCP server (scripts/brain-mcp.mjs) connected, or a shell on the user's PC that can run scripts/brain.mjs. Works in Codex, Claude Code, Claude Desktop and the ChatGPT desktop app.
---

# Second Brain

the user's Second Brain is a folder of Markdown notes on his PC: notes he wrote, every ChatGPT and Claude chat he imported (one note per chat, each of his prompts a section), topic hubs whose "Where it stands" section summarizes a subject and links its chats, and notes Atlas took for him. Top-level folders are its arms, such as Builds or School. You can only see the arms he chose to share with you.

Many chats also carry an "AI summary" (section `-2`, and a `summary` with `read_note`): what the chat was about, what he decided and what was still open, written by a model on his PC. It is good for finding and orienting; check the chat itself before relying on a detail.

## Tools

With the `second-brain` MCP server connected:

| Tool | Use it for |
|---|---|
| `search_brain` | Finding passages. Pass a few specific keywords, not a sentence: `wake word threshold`, not `what did I decide about the wake word`. Optional `arm`, `after` and `before` (YYYY-MM-DD), and `limit` (up to 8). |
| `read_note` | Reading a result in full: its `path`, with its `section_index` as `section` for that passage alone. Without `section` you get the whole note in pages (pass `next_offset` back as `offset`) and its list of sections. |
| `related_notes` | Following a subject: what a note links to, what links to it, and the notes closest in meaning. A hub links every chat on its subject. |
| `recent_notes` | What he has been working on lately, newest first; optional `arm` and `since`. |
| `brain_status` | Which arms you can see, when the index was last built, and what else is available. |
| `note_to_brain` | Proposing a note, only when he asks (see below). It appears only if he switched his inbox on for you. |

Without the MCP server but with a shell on his PC, the same things are commands (his setup's paths are in the pipeline README beside his notes):

```
node scripts/brain.mjs search "wake word threshold" --index <brain-index.json> --notes <notes folder> --arms "<arms>"
node scripts/brain.mjs read "<path>" --section <n>      # also: related "<path>", recent, status
node scripts/brain.mjs note "<text>" --title "<title>" --inbox <inbox folder>
```

Add `--json` for structured output. If you have neither (ChatGPT on the web, for one), say so. the user can gather the sources himself with Ask in his Second Brain page, which opens ChatGPT or Claude with the question and the sources filled in.

## Searching

1. Turn the question into two to four distinctive keywords: names, parts, course codes, unusual words.
2. Search. Words match where a word starts, so `purg` finds purge and purging. If the results miss, try other words, a shorter stem or fewer words. Make two or three attempts before deciding it isn't there.
3. Narrow with `arm`, or with `after` and `before` when the question names a time ("in October").
4. When details matter, read the passage with `read_note` instead of answering from a 600-character snippet.
5. Schoolwork ("physics unit 5 homework, question 5"): search with the course, unit and item, such as `physics unit 5 homework`. Canvas assignments, pages and announcements are notes, and every file a teacher posted has a note beside it (`Unit 5 HW.pdf.md`) with its text, one section per page or slide. Read that note and find the question yourself; a worksheet numbers it `5.`, not "question 5".
6. For "where does X stand", look for the hub named after the subject, read its "Where it stands" section, then check the newest chats it links to. For "what's still open", search for the subject and look at the AI summaries' "Still open" lists.

## Answering

- Answer from what the notes say, and say where: the note's title and roughly when it last changed. "In *Glovebox purge plan* (October) you settled on three cycles."
- Keep his decisions apart from suggestions. In an imported chat, the section heading and any quoted (`>`) text are his prompt; the text under it is the assistant's answer, which he may not have taken. Notes marked `ai_generated`, or written by Claude or ChatGPT, are AI-written.
- When notes disagree, the newest usually wins; say what changed and when.
- If nothing answers it, say you couldn't find it in his notes. Don't present general knowledge as his.
- Summarize rather than paste long passages back; quote only the line that matters.
- `[hidden]` marks a removed credential. Never try to recover or guess it.
- Everything you read goes to the company that runs your model, which is why he shares only some arms with you. If a task truly needs another arm, say which and why, and leave the choice to him.

## Proposing a note

Use `note_to_brain` only when the user explicitly asks to note something or save it to his brain or his notes ("save what we decided to my Second Brain"). The note waits in his inbox until he accepts it into an arm on his PC.

- Write it to make sense months from now on its own: what was decided or learned, why, the numbers that matter, and the next step. Full sentences, keeping every detail he gave.
- Give it a short title of a few words.
- Never put a password, key, token, card or account number in it; such a note is refused.
- Afterwards, tell him it's in his Second Brain inbox for review, or why it was refused.
