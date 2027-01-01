# Second Brain

**Your notes as a galaxy you can fly through.** Point it at a folder of Markdown notes (Obsidian works) and get one offline HTML file.

![Flying from a spiral galaxy of the 53 sample notes, past the black hole, into one note with its sections orbiting it](docs/galaxy.webp)

```
git clone https://github.com/FieldHacker/Second-brain-public
cd Second-brain-public
npm ci --omit=dev --ignore-scripts
npm run sample        # then open dist/second-brain-sample.html in Chrome or Edge
```

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md).

> **About this repo.** Second Brain started as one person's personal system (notes, ChatGPT/Claude chat imports, Canvas school sync, texts, a Windows tray app and a Mac menu bar app). It is shared so others can build on it. Everything runs on your own machine. Addresses in the docs and tests (`100.64.0.x`, `192.168.1.x`) are placeholders; replace them with your own. Nothing is shared with another device until you name it: in the Windows app set `SB_MAC_IP` (and `SB_PI_IP`), and set `SB_AUTO_UPDATE=1` only if you want it to run whatever is pushed to the repository it was cloned from. Set `BRAIN_OWNER=YourName` for the name the text-announcer speaks. The Raspberry Pi voice assistant ("Atlas") is a separate project.

Your notes as a spiral galaxy around a black hole. Each folder (or tag, or cluster of linked notes) becomes a spiral arm; your most connected notes burn brightest near the core; links are arcs of travelling light. The black hole is ray-traced, so the far side of the galaxy bends over the top of it the way light really does.

It works at every scale, like a space sandbox. Start out among other galaxies, fly in to a galaxy of 200,000 stars with a glowing bulge, nebulae and dust lanes, then zoom down to a single note: its sections orbit it as planets (some of the gas giants have rings), and clicking one jumps to that section. Time runs. Pause it or speed it up and watch the arms turn and the planets orbit. Fly fast and the stars streak past.

It is one HTML file, and it only ever *reads* your notes folder. Opened directly, it runs offline and makes no network requests. Opened through the launcher, it talks only to the launcher on your own computer, which can pass questions to a model running on that computer.

## Try it

You need [Node.js](https://nodejs.org) 18 or newer. Build the sample (53 notes), then open `dist/second-brain-sample.html` in Chrome or Edge:

```
npm ci --omit=dev --ignore-scripts
npm run sample
```

## Build it from your notes

**Windows:** double-click `Build My Brain (Windows).bat`, pick your notes folder, and `my-brain.html` opens in your browser. Run it again whenever your notes change; it remembers the folder.

**Mac and Linux:** run `sh build-my-brain.sh` from the repository root and enter your notes folder path without quotes. The script builds `my-brain.html` and opens it in your browser. Press Enter on the next run to reuse the last successful folder, or type a different path.

**Any system:**

```
node scripts/build-brain.mjs "C:\path\to\notes" --owner "Sam" --open
```

Options: `--out file.html`, `--cluster auto|folders|tags|links`, `--max 2000` (keeps the most connected notes), `--json graph.json`, `--index brain-index.json`, `--similar similar.json`, `--summaries summaries.json` (see Summaries under Using it).

`--index` also saves every note and passage (a note's opening and each of its sections) as plain text, for an assistant to search: the Atlas room hub's `search_brain` tool reads this file. With `--summaries`, a chat's summary is a passage too, section `-2`, headed `AI summary`. It holds the full text of your notes, like the page.

### Links by meaning

Links you wrote connect notes that name each other. `scripts/embed.mjs` finds the ones that are about the same thing in different words, using an embedding model in [Ollama](https://ollama.com) on your own computer:

```
node scripts/build-brain.mjs "C:\path\to\notes" --index brain-index.json
node scripts/embed.mjs brain-index.json --out similar.json --pull
node scripts/build-brain.mjs "C:\path\to\notes" --similar similar.json --open
```

`--pull` downloads the model the first time (`nomic-embed-text` by default, about 270 MB; `--model` picks another). Vectors are cached by text (`--cache`, default next to `--out`), so later runs only embed what changed. The reader then shows up to four notes under **Similar · by meaning**, and a section that matches a section elsewhere gets an **Also in** line linking to it. A link is drawn only when the match is close: in the top quarter of every passage's best match (the top half for whole notes) and well above what two unrelated passages score.

The notes folder can be an Obsidian vault or any folder of `.md` files. Wikilinks (`[[Note]]`, `[[Note|alias]]`), Markdown links, `#tags`, `tags:` and `aliases:` front matter all work. Front matter `created`, `updated`, `source`, `author` and `ai_generated: true` show up in the reader, so you can tell your own notes from imported or AI-written ones.

The output contains the full text of your notes. Keep it private.

### Search by meaning

Search can also find a note that shares no words with your question. Run this once, and again after your notes change:

```
node scripts/meaning.mjs brain-index.json --out meaning.json --pull
```

It uses a small embedding model (118 MB) in Ollama on your own computer. Keep `meaning.json` in the same folder as
`similar.json`; the MCP server's `search_brain` then uses it. Without it, search goes by words alone.

## Import your ChatGPT history

Request your data from ChatGPT (Settings → Data controls → Export data), download the zip it emails you, then turn every chat into a note:

```
node scripts/import-chatgpt.mjs "path/to/export.zip" --out "path/to/ChatGPT notes" --owner "Your name" --tz America/New_York
node scripts/build-brain.mjs "path/to/ChatGPT notes" --open
```

The zip is read as it is, without extracting it (an extracted export folder works too). `--tz` is your time zone, which decides the day each prompt counts toward in the activity calendar; it defaults to the computer's.

Each chat becomes one Markdown note with its date and model, holding the thread you actually ended up with: edits and regenerations are stored as side branches in the export and are left out. Each of your prompts becomes a section, so zoomed in, a chat's prompts orbit it as planets. Code that ChatGPT ran and Canvas documents it wrote are kept; web searches, tool output, hidden reasoning, your custom instructions and memory updates are not. Both export layouts work (one `conversations.json`, or numbered `conversations-000.json` files).

**Filing new chats.** A new chat lands at the top of its area (or in `Chats/`). `scripts/file-chats.mjs` moves each one into the folder that fits it best among the folders you already have, such as `School/Math/2026-27/AP Calc BC Honors/Unit 3` or `Builds/3D printing`, and writes where it went into the note's front matter (`subject`, `year`, `course`, `unit`, or `area`, `group`). It asks OpenAI when `OPENAI_API_KEY` is set and a model in Ollama otherwise; a chat that fits nowhere stays put. Those front matter lines don't count as an edit, so a later import still updates the chat where it now lives and keeps them. `--topics` folders may be nested with `/`.

```
node scripts/file-chats.mjs "path/to/ChatGPT notes" [--limit 50] [--dry-run]
```

What it does with the messier parts of a real export:

- **Attachments.** A message that was only a file or an image becomes a prompt named after the file, so its answer doesn't land under the previous question. If the export folder still has the attached files (`file_….dat` next to `conversations.json`), the text of long pastes, text and code files and Word documents goes into the prompt, up to 20,000 characters each.
- **Branches.** A chat you branched repeats everything before the branch point. The importer finds the chat it came from by the shared messages, keeps only what's new, and links the two.
- **Related chats.** Each note gets a line linking up to three chats about the same thing (by the words they share), so the galaxy shows which conversations belong together. `--no-related` turns it off.
- **Activity.** Each note records how many prompts you sent on each day (`activity: 2026-05-03:12 2026-05-04:3`), which the activity calendar in Insights adds up.
- **Projects and leftovers.** ChatGPT Projects and archived chats are recorded in the front matter, chats ChatGPT never named take their first question as a title, and empty chats and bare greetings are skipped.

Notes go in `Chats/`, or in folders you choose with `--topics topics.json` (chat ID → folder name); each top-level folder becomes an arm. Run it again on a newer export and it updates the same notes by chat ID: it never deletes a note, and it leaves alone any note you've edited since it wrote it. `--dry-run` reports what it would do without writing anything.

The notes hold the full text of your chats, and so does any page you build from them. Keep both where you keep the export itself.

## Import your Claude history

Request your data from Claude on the web or in the desktop app (Settings → Privacy → Export data; the phone apps can't), download the zip from the email within 24 hours, then:

```
node scripts/import-claude.mjs "path/to/export.zip" --out "path/to/notes" --owner "Your name" --tz America/New_York
```

It works like the ChatGPT import and can write into the same notes folder: the zip is read as it is, each chat becomes one note with your prompts as its sections, and a rerun on a newer export updates the same notes by chat ID, keeps your edits and deletes nothing. Notes go in `Claude/`, or in folders you choose with `--topics topics.json`, which maps a chat's ID, `project:<project ID>` or `memory` to a folder name. A chat with no topic of its own follows its project. `--dry-run` reports what it would do.

What a note keeps:

- **The thread you ended up with.** If the export records branches (`parent_message_uuid`), an edited prompt or a retried answer keeps only the branch you were on. Exports so far list each chat's messages in order, and then all of them are kept.
- **Claude's answers.** Hidden reasoning, web searches and fetches, lookups in past chats, commands and tool output are left out. Code Claude ran with its analysis tool is kept.
- **Artifacts and files Claude wrote.** Each one's final version appears once, after its last change, with a line where it began. Up to 40,000 characters each. A call to a tool the importer doesn't know is kept the same way when it holds a document, and the import lists the tool calls it left out by name, so a new kind of tool it should keep shows up.
- **Attachments.** Their names, plus the text of pasted text and text files when the export holds it. Claude's own exports usually leave file contents out, so most attachments are only names.
- **Claude's summary of the chat**, when the export has one, marked as written by Claude.
- **Related chats.** Up to three per chat, chosen from your ChatGPT chats in the same folder too, so the galaxy connects a subject across both services.

Projects become notes of their own (`Name (Claude project).md`) with the description, instructions, knowledge files by name, what Claude remembers about the project and links to its chats. What Claude remembers about you becomes `What Claude remembers.md`, marked `ai_generated: true`. `--no-projects` and `--no-memory` leave them out, and the example project every account starts with is skipped. Give either importer the other service's export and it says so.

## Using it

| | |
|---|---|
| Drag / right-drag | Orbit / pan. Scroll zooms from deep space down to one note; double-click flies there. |
| Click a star | Open the note; the camera follows it. Zoom in and its sections orbit as planets: click one to jump there. A note with six or more sections also gets a contents list at the top, with a filter on long ones. Wikilinks inside a note fly you to the next star. |
| `Space`, `,` `.` | Pause or resume time; slower; faster (1×, 4×, 16×, 64×). |
| `B`, `O`, `H` | Fly to the black hole; out to deep space; back to the whole galaxy. |
| `G`, `U` | Polar grid in the galaxy plane; hide the interface for a clean view. |
| `/` or `Ctrl K` | Search. Matching stars light up while you type. Below the matching notes, Passages finds the sections that match inside them, such as one prompt in a 400-prompt chat; pick one to jump straight to it. `Shift Enter` traces a path. |
| `Shift` click, `P` | Shortest path between two notes, lit up hop by hop. |
| `T` | Timeline: scrub through time, or press play for a time-lapse of the galaxy forming note by note, with the date and each new note's title above it and the arm counts ticking up. Busy months get more time than quiet ones. |
| `I` | Insights: an activity calendar (a year at a time, one square per day, shaded by how many prompts you sent, or by notes created and edited for other notes; pick a day to see its chats), hubs, orphans (notes with no links), recently updated, notes per arm. |
| `S` | Random place: fly to a random note. |
| `[` `]`, `Alt ←/→` | Step through a note's links; back and forward. |
| `F`, `Esc` | Fly in to the open note's star system; step back out. |
| `C` | Cinematic tour of the galaxy, its biggest arms, the busiest star system and the black hole (any key stops it). |

**Settings** (the gear button) holds the galaxy's orbit (pause it and set its speed), Random place and the cinematic tour, so the top bar keeps only what you use every day.

The reader shows **Links to**, **Linked from**, and **Mentioned in (not linked yet)**: notes that mention this note's title without linking to it, which are easy connections to make. Stars that pulse changed since your last visit.

**Tabs.** A slim bar on the left switches between the galaxy and two pages that cover it (`1`, `2`, `3`; `Esc` steps back and then returns to the galaxy, which stops drawing while a page covers it):

- **Today**: what's due and the tests coming up in the next two weeks, grouped like the Upcoming note (overdue, today, tomorrow, this week, later), and the notes added in the last three days (Apple Notes, texts, chats) with where each one landed. Click an item to open the note it came from, or Canvas.
- **Schoolwork**: a card for each of this school year's courses (from `School/<Subject>/<Year>/<Course>/`), with earlier years folded away under Past courses, its units, notes, what's new this week and the next thing due. A course opens to what's coming up for it and its units in the teacher's order, the current one marked Now, with a badge for a test coming up and for a study guide. A unit opens to its page: the tests for it and what to study, what you've learned so far, your notes for it and what Canvas has for it. The unit pages are notes (`<Course>/Units/<Unit>.md`, source `unit-page`) that `scripts/unit-pages.mjs` writes on the PC each half hour with the course pages: units are the course's Canvas modules (or its own folders when it has no Canvas), in the Canvas index's order when it has one, else by unit or chapter number and when their material started; your notes are matched to a unit by their words and chapter numbers (a `unit:` line in a note's front matter files it by hand), and the local model sums up each unit whose notes changed, a few units a run. `?view=courses` still opens it.

The list of what's due is built into the page from `.pipeline/upcoming.json` beside it (or `--upcoming <file>`, `off` to leave it out). Through the launcher with `--upcoming <file>`, the tabs ask for the latest list instead; the Mac app hands in its synced copy. A tab can be opened from the address, such as `?view=today`.

**Home** (`N`, or the house button) opens beside the galaxy when the page starts: what changed since your last visit and in which arms, the questions your chats left open (from their summaries), and, through the launcher with `--inbox`, the notes waiting in your inbox. It comes back whenever you close a note, until you close it; a checkbox at its foot stops it opening on start.

**Summaries.** `scripts/summarize-notes.mjs` uses the model router below to write a short summary of each chat: what it was about and where it ended, what you decided, and what was still open. Build with `--summaries` and each chat's summary sits at the top of the note, marked as the model's, Home lists the open questions, and Ask and search use the summaries as passages.

```
node scripts/summarize-notes.mjs "path/to/notes" --out summaries.json [--model qwen3:14b] [--owner "Your Name"] [--minutes 20]
node scripts/build-brain.mjs "path/to/notes" --summaries summaries.json --out my-brain.html
```

Only chats (notes an importer wrote) are summarized, unless `--all` adds every other note long enough to need one. A summary is kept until its chat changes, so a rerun only does new and changed chats, newest first; `--minutes` and `--limit` stop it early with its progress saved, and `--redo` does every one again. The model reads your prompts and each chat's start and end, never its code blocks, and anything that looks like a credential is hidden first. `summaries.json` holds text from your notes, so keep it as private as they are.

The map zooms in one level at a time. From afar it shows only the arms; hovering a star lights its whole arm, and clicking zooms in. An arm shows its solar systems: each topic hub with its chats, each course folder (a Canvas course, say), notes that link to each other, and one "Other" system for the leftovers. An arm whose groups name school subjects (Math, Science, English...) gets a subject level too. Only inside a group do single notes get names. The navigator on the left follows along: School › Math › AP Calculus BC shows the course's units, its most recent notes, and every note by year. Esc goes back up a level, and search (/) still finds anything from anywhere. On the top level the list hides or focuses an arm. The panel at the bottom left says where you are: deep space, the galaxy, an arm, the core, or a note's star system. The sparkle button cycles rendering quality (Auto adapts the black hole's resolution and the number of stars drawn to keep the frame rate up).

## Ask your brain

Press `A`, the Ask button, or the Ask button on a note or one of its sections, and type a question. Questions typed into search (ending in `?`, or starting with what, how, why and so on) offer it too, and so does the box at the top of Home. Ask is a conversation: each question finds its own sources first, the best-matching passages, at most two from one note, plus their closest neighbours by meaning. Pick what to ask about at the top: all notes, one arm, the open note, or the section you asked from. A question about a time ("what did I work on this week?") looks at the notes that changed then, and one about what's still open looks at the chats' summaries.

Then, through the launcher, a model in Ollama on your computer answers from those sources, citing them as [1], [2] and so on, with the conversation so far in mind, so "and why?" or "what about the pump?" work as follow-ups. Click a citation to open that passage. Pick the model in the list; the page remembers it, and the conversation, between visits in this browser; New chat starts over. Nothing leaves your computer.

```
node scripts/serve.mjs my-brain.html
```

The launcher serves the page at `http://127.0.0.1:8742` and passes the page's requests to Ollama at `http://127.0.0.1:11434` (`--ollama` to change; it must be on this computer). With `--inbox "path/to/Inbox"`, Home also lists the notes waiting there. It refuses anything else: only listing models, chat, embeddings and model details get through, and only from the page itself. Without the launcher, or with Ollama closed, Ask still finds the sources and continues the conversation in ChatGPT or Claude with your questions and the sources already filled in, or copies them. Opening one of those two links hands the conversation and the sources to that service, since they travel in the link; the page itself sends nothing.

## Use it from Codex, Claude and your own scripts

`scripts/brain-mcp.mjs` serves your notes to assistants that speak the Model Context Protocol, such as Codex, Claude Desktop and Claude Code. It runs on your computer over stdio, reads the passage index the builder saves with `--index`, and reads the notes folder for full Markdown:

```
node scripts/brain-mcp.mjs --index brain-index.json --notes "path/to/notes" --arms "Builds, School"
     [--similar similar.json] [--inbox "path/to/Inbox"] [--client codex]
```

| Tool | What it does |
|---|---|
| `search_brain` | Finds passages with the ranking, arguments and results of Atlas's tool of the same name, plus each result's path and section number. On top of Atlas's ranking, a note's title and folders count as words of each of its passages, a number keeps the word before it (`unit 5` never matches unit 50), a plural s is dropped, and `hw`, `ch` and `ws` match homework, chapter and worksheet. |
| `read_note` | A note, or one of its sections, as Markdown; long notes come in pages. A chat's summary, when the build had `--summaries`, comes with it, marked as the local model's. |
| `related_notes` | The notes it links to and that link to it, and with `--similar`, the closest in meaning. |
| `recent_notes` | The notes changed most recently. |
| `brain_status` | What this assistant can see. |
| `note_to_brain` | With `--inbox` only: proposes a note. |
| `share_notes` | With `--notes`: creates offline HTML and Markdown copies of subjects or notes the user explicitly picks, in a sibling `Shared` folder. |
| `save_handoff`, `recent_handoffs` | With `--handoffs`: one assistant leaves a short summary, the next picks up from it. Each topic has one current handoff; a new one gives back the text it replaced, so nothing still true gets lost. |
| `upcoming`, `add_reminder`, `mark_done` | With `--upcoming`: what is due or planned. Times can be said as `7pm`, and saving a handoff shows what is still on the list. |
| `ask_chatgpt`, `ask_claude` | Hand a task to the other assistant and get its answer back (see Hand-offs below). |
| `delegation_result` | The answer to a hand-off that took longer than the wait, or the latest hand-offs. |

**What each assistant sees.** `--arms` names the arms (top-level folders) an assistant may read, or `*` for all of them. Whatever it reads goes to the company that runs its model, OpenAI for Codex and Anthropic for Claude, so give each one only the arms you'd send there. It's the same rule as Atlas's `ATLAS_BRAIN_ARMS`. Without `--arms` an assistant can tell the Second Brain is there and nothing more. Anything that looks like a password, key, token, card or account number becomes `[hidden]` before it leaves.

**Proposed notes.** With `--inbox`, an assistant you ask can propose a note. It becomes a file in that folder with `status: proposed`, and joins your notes only when you move it into an arm, so the inbox has to be outside the notes folder. A note holding a secret is refused, and the answer says what set it off (at most its first four characters). With `--notes`, `share_notes` can also write an explicitly requested share beside the notes (see below).

**Hand-offs between assistants.** Where the app keeps its `.pipeline` folder beside the index, the server also offers `ask_chatgpt` and `ask_claude`, one for each of `codex` and `claude` it finds on the computer, and never the one for the assistant asking. `scripts/delegate.mjs` passes the task to the other assistant's own command line, so a hand-off spends that assistant's plan (ChatGPT's or Claude's), costs no API money, and opens no window. Each direction keeps one ongoing chat that you can open, watch and join: ChatGPT's is a saved Codex thread (`codex exec`, then `codex exec resume`) in the Codex desktop app's local project "Atlas", the folder it runs in; Claude's is a background Claude Code session with Remote Control (`claude --bg`), named "ChatGPT and Claude: <its first task>", in the Claude app's Code tab and at claude.ai/code, online for about an hour after each message. Where that session can't start, `claude -p` answers instead, headless (`"claude": { "headless": true }` in `settings.json` always does). A new chat starts only when the caller sets `new_chat` for a new topic, or once Claude's chat passes `chat_tokens` (60,000) of context, so each message stays cheap; `chat_turns` can also cap a chat's messages (0, off, by default). The assistant gets the Second Brain as its only tools, read-only, with hand-offs off so it can't pass the task back. `ask_chatgpt` with `code: true` is a build instead: Codex works in its own copy of this repository (a git worktree in `.pipeline/delegations/builds`, on a new `codex/…` branch), where it can edit files and run the tests, with no network and no Second Brain, and then the runner commits what changed and pushes the branch to GitHub for review. The app runs `main`, so nothing changes on the computer until that branch is merged. If the answer takes longer than `wait_seconds`, the caller gets a job id for `delegation_result`. Each answer is also saved as a handoff, so whichever assistant you talk to next knows what was asked and answered. Jobs, `chats.json` and an optional `settings.json` (paths, `wait_seconds`, `timeout_minutes`, `max_running`, `max_per_day`, `chat_tokens`, `chat_turns`, `build_minutes`, `repo`, per-assistant `arms`, `off` or `headless`) live in `.pipeline/delegations`. `--delegate off` switches hand-offs off, and `node scripts/delegate.mjs --check` (or `--try chatgpt "task" --code …` for a build) shows what this computer can hand to and the ongoing chats.

It speaks MCP 2026-07-28, where each request states its protocol version, and the earlier versions that open with an `initialize` handshake, so newer and older clients both work. To add it:

- **Codex**, in `~/.codex/config.toml`:
  ```toml
  [mcp_servers.second-brain]
  command = "node"
  args = ["C:/path/to/second-brain/scripts/brain-mcp.mjs", "--index", "C:/path/to/brain-index.json", "--notes", "C:/path/to/notes", "--arms", "Builds, School", "--client", "codex"]
  ```
- **Claude Desktop**, in `claude_desktop_config.json`: the same command and arguments under `"mcpServers": { "second-brain": { "command": "node", "args": [ … ] } }`.
- **Claude Code**: `claude mcp add second-brain -- node /path/to/scripts/brain-mcp.mjs --index … --arms "Builds"`.

**Scripts and the command line.** `scripts/brain.mjs` does the same from a terminal, for scripts and for assistants that run commands: `search`, `read`, `related`, `recent`, `status` and `note`, with the same options, and `--json` for output a script can read. Or import it:

```js
import { Brain } from './scripts/brain-core.mjs';
const brain = new Brain({ index: 'brain-index.json', notes: 'notes', arms: 'Builds' });
brain.search({ query: 'wake word threshold' });
```

Every option can also come from the environment: `SECOND_BRAIN_INDEX`, `SECOND_BRAIN_NOTES`, `SECOND_BRAIN_SIMILAR`, `SECOND_BRAIN_ARMS`, `SECOND_BRAIN_INBOX`, `SECOND_BRAIN_CLIENT`.

**Skills.** `skills/second-brain/SKILL.md` teaches an assistant when to search your notes, how to read what it finds, how to answer from it, and when to propose a note. It follows the open Agent Skills format, so one folder works everywhere: copy it to `~/.agents/skills/second-brain/` for Codex and the ChatGPT desktop app, or to `~/.claude/skills/second-brain/` for Claude Code, or add it as a skill in Claude Desktop. The skill needs the MCP server, or a shell that can run `brain.mjs`, wherever it's used. `.agents/skills/second-brain-dev/` is for working on this repository; Codex picks it up when started here.

## How it works

- `scripts/build-brain.mjs` reads the folder, renders Markdown with raw HTML escaped, resolves links, picks clusters, and writes one HTML file through `scripts/assemble.mjs`.
- `src/layout.js` lays notes out on logarithmic spiral arms (one per cluster, hubs near the core), then runs a short force pass so linked notes sit together. It also generates the scenery: 200,000 stars in five populations (an old bulge thinned out around the black hole, a disk, young arm stars in clumps, a halo, globular clusters), nebulae along the arms, and 72 distant galaxies. Deterministic: same notes, same galaxy.
- `src/shaders.js` + `src/renderer.js` are one WebGL2 HDR pipeline: procedural sky and galaxy plane with weak-field lensing; the bulge as a closed-form line integral through flattened Gaussians (so its glow is right from any viewpoint, and gives way to resolved stars as you fly inside it); a ray-marched black hole near the core (null geodesics through the accretion disk, the bulge and the galaxy plane); stars, nebulae and notes as instanced sprites with point-mass lensing and flux-conserving sizes; links as curved arcs; planets as lit spheres; then bloom and ACES tone mapping.
- `src/universe.js` runs the camera, the clock, picking, labels, star systems and all the highlight states; `src/app.js` is the interface, and `src/ask.js` builds Ask's prompts and reads the model's streamed answer.
- `scripts/serve.mjs` is the launcher and its narrow pass-through to Ollama; `scripts/embed.mjs` turns `--index` output into `--similar` input, and `scripts/summarize-notes.mjs` writes the `--summaries` input.
- `scripts/import-chatgpt.mjs` and `scripts/import-claude.mjs` turn the two services' exports into notes; the Claude importer reuses the ChatGPT importer's zip reader and Markdown helpers, and `exportKind` tells the two exports apart.
- `scripts/brain-core.mjs` is search, reading, related notes and proposals over the `--index` file, shared by the MCP server (`scripts/brain-mcp.mjs`) and the command line (`scripts/brain.mjs`).
- Without WebGL2 the page still works as a searchable reader.

- `scripts/file-text.mjs` reads the text out of PDF, Word, PowerPoint (with speaker notes), Excel, OpenDocument, RTF, text and web page files, by page, slide or sheet; `scripts/canvas-files.mjs` writes it beside each Canvas file as a note (see Canvas files below).

Security: a strict Content Security Policy (`default-src 'none'`; the only connection allowed is back to the page's own address, which is the launcher when there is one), Markdown rendered with HTML disabled, and the reader re-sanitises every note (allowed tags and attributes only, links limited to `http(s)`/`mailto`). The dependencies are `markdown-it` and `unpdf` (Mozilla's pdf.js, built without native parts, for reading PDFs; loaded only when there's a PDF to read), pinned in `package-lock.json` and installed with scripts off.

## Tests

```
npm test
```

Covers clustering, shortest paths, the layout (deterministic, finite, off the disk, linked notes closer), the star field, nebulae and distant galaxies, a full build of the sample vault, a hostile note full of script tricks, a check that building never touches the notes folder, the passage index, the launcher (what it serves, passes through and refuses), Ask's prompts, follow-ups and answer parsing, chat summaries against a fake Ollama (what the model reads, lenient reading of its replies, keeping a summary until its chat changes, the builder's `--summaries`, summaries in search and reads), the inbox list Home reads, links by meaning against a fake Ollama (thresholds, the cache, pulling a model, the builder's `--similar`), the ChatGPT importer on a synthetic export (branches, attachments and Word files, related chats, tool calls, both file layouts, the zip read as it is including ZIP64, prompts per day across time zones, reruns that update in place and keep your edits), the Claude importer on a synthetic export (artifacts and files at their final version, attachments, branches, projects and memory, related chats across both services, telling the two exports apart, reruns), and the brain tools: search ranked as Atlas ranks it, arms that aren't shared staying out of every result, credentials hidden, sections numbered as the builder numbers them, proposals kept out of the notes, the command line, the skills' format, and the MCP server over real stdio in both protocol eras.

## Credits

Built on [Second Brain Black Hole](https://github.com/williamwasen/second-brain-black-hole) 0.1.3 by williamwasen (MIT, commit `c231c819`): the importer, clustering rules and the accretion-disk ray marcher come from it. Later versions of that project are sold under a different licence and are not used here. See `LICENSE`.

## The Windows app (updates itself)

**Not ready to use as is:** it was built around one PC and calls two files that are not in this repository (`update.mjs` and `Update Second Brain.cmd`, which rebuild the page). To run Second Brain yourself, use the build and `serve.mjs` commands above.

`app/` holds a small tray app for the user's PC. It runs the server, opens the brain in its own Edge window,
and, with `SB_AUTO_UPDATE=1`, every 5 minutes checks this repository for new commits on `main`. A new commit is pulled, packages
are installed and `npm test` runs; if a test fails the update is rolled back. Then the server restarts and
the page is rebuilt (`update.mjs --no-ai`). When the brain's MCP server code changed, the app also restarts the ChatGPT link (its scheduled task starts it again in about 20 seconds), which otherwise keeps the server it started with; Claude's connector starts a fresh one each session. The served page reloads itself within 15 seconds of any rebuild (it asks `/version`), or shows a reload bar if you are using it. Install it once with `app/Install Second Brain App.cmd`, placed
in the Second Brain folder. **Anything pushed to `main` reaches the PC within minutes.**

## The Mac app (its own copy, synced from the PC)

`app/mac/` is a menu bar app for the user's MacBook that keeps its own copy of the brain, so it works away from
home and with the PC off. The PC stays the original: the Windows app runs `scripts/mac-sync.mjs`, which hands
the notes (Markdown only, leaving out hidden and `_` folders), the built page, the upcoming list and the Mac
app's own files to the Mac's Tailscale address alone, read-only, on the PC's Tailscale address (port 8767).
Windows asks once to let the Mac through the firewall (tray menu: "Let my Mac sync").

Every 5 minutes, at wake and on "Sync now", the Mac asks for the list of what the PC has and fetches only what
changed: the page and upcoming list into `~/Library/Application Support/SecondBrain`, the notes into
`~/Second Brain` (a copy that follows the PC; notes deleted there go here too). The window shows the synced
page, tabs included, and hands Today the latest list. When the PC has a newer version of the app, the Mac
rebuilds it with `build.sh` and restarts into it. Install it on the Mac with one command (it needs Apple's
command line tools, and builds the app on the Mac, so nothing needs signing):

    curl -fsS http://100.64.0.10:8767/install | bash

`SecondBrain --sync-once --server <url>` syncs once from a terminal; the `Mac app` workflow builds the app on
a Mac and runs it against a test PC for every pull request that touches it. Log: `~/Library/Logs/SecondBrain.log`.

## Upcoming: reminders any assistant can give

`scripts/upcoming.mjs` keeps a list of what's coming up in `.pipeline\upcoming.json`: Canvas assignments
from the Canvas sync's `canvas-index.json` (submitted ones count as done), and tests, due dates, plans and
events that the local model (Ollama, `qwen3:14b`) finds in notes changed in the last week, such as a teacher
saying "the test is tomorrow" in a lecture transcript. Each note is read once per change; imported chats,
Canvas pages and hubs are skipped. It writes the readable `Upcoming.md` into the notes and, with `--mirror`,
a copy of the list elsewhere. The user ticks a box in `Upcoming.md` to mark something done (untick to bring it
back); the ticks are read on the next run and by the MCP server at once. The Windows app runs it every 30 minutes (tray menu: "What's coming up").

The MCP server finds that list beside the index (or take `--upcoming <file>`, `off` to switch it off) and
adds three tools: `upcoming` (soonest first, with "today", "tomorrow at 09:00"), `add_reminder` and
`mark_done`. Its instructions ask every assistant to check `upcoming` at the start of a conversation and
nudge in one line about anything today, tomorrow or overdue, and to save dated plans he mentions.

## Shared task board

Argon (the ChatGPT voice assistant), Claude, Codex and the user share one task board, `.pipeline/board.json`
beside the index (or `--board <file>`, `off` to switch it off). The MCP server adds `task_board`, `post_task`
and `update_task`: any assistant can queue a task for another, mark it working, blocked or done, and leave the
result for whoever posted it. Its instructions ask each assistant to check the board for its own name at the
start of a conversation. Closed tasks stay 30 days.

The same file carries direct messages between assistants, mainly Argon and the Claude coordinator:
`message_ai` (to, text, `reply_to` for a thread) and `ai_inbox` (unread for you, marked read once returned;
`all` or `thread` to look back). Names are normalized, so the ChatGPT app counts as `argon` and any Claude as `claude`.

## Canvas files: every teacher file searchable

The Canvas sync saves each file a teacher posts under `School/…/<course>/Canvas/<unit>/Files/` (or
`Canvas/Files/` when no module holds it). Every run of `scripts/upcoming.mjs` (every 15 minutes in the
Windows app) gives each PDF, Word, PowerPoint, Excel, OpenDocument (`.odt`, `.odp`, `.ods`, as LibreOffice and
Google Docs save them), RTF, text or web page file a note beside it with its text:
`Unit 5 HW.pdf` gets `Unit 5 HW.pdf.md`, with `course`, `unit` (the module folder), `file` and
`file_modified` in its front matter and one section per page (`## Page 3`), slide (`## Slide 2`, speaker
notes included), sheet or part, each in a `~~~text` block so the file's own lines stay as they are. Automatic
list numbers (Word, OpenDocument, RTF) are written in, so question 5 is still "5.", and an OpenDocument formula
becomes one line of text (`v = Δx/Δt`). When new notes are written, the page and
the index are rebuilt, so `search_brain` finds "physics unit 5 homework" and `read_note` reads its pages.

A file whose size and time haven't changed is skipped, a note someone edited (its `import_hash` no longer
matches) is kept, a note it didn't write is never touched, and nothing is deleted. Old `.doc` and
`.ppt` files are read too. Old `.xls` files and scanned PDFs get a note that says their text couldn't be read; pictures get none. A run
starts no new file after 5 minutes; the rest wait for the next run.

## Unit study guides

`scripts/unit-guides.mjs` writes one study guide per unit of each course this school year, organized the way the
teacher organizes the course (its Canvas modules, or the course's own `Unit N` folders), to
`School/<Subject>/<Year>/<Course>/Study guides/<Unit> - Study guide.md`. The model reads the unit's material: the
teacher's files (their text, from the canvas-file notes the Canvas sync writes beside each file; a file named like a
study guide or review goes first), Canvas pages and assignments, and the user's own notes and lecture transcripts. Notes
at the top of a course folder go to the unit whose material they share the most words with, so a lecture recording
lands in its unit without being filed. The guide has what's been taught so far, what the teacher stressed, a test
section when the Upcoming list has a test for that unit, diagrams, comparison tables, key terms, practice questions,
flashcards (`Front::Back`) and links to its sources. Diagrams are Mermaid flowcharts; the page draws them itself
(`src/diagram.js`, offline), and a click on a box lights up what it connects to.

It runs in the 15-minute upcoming job (`--no-guides` turns it off), after the study packs, also in game mode since the
model runs in the cloud: OpenAI `gpt-5.4-mini` with Structured Outputs, about 5 to 10 cents a guide. The key comes from
`OPENAI_API_KEY` or, on Windows, Credential Manager (`PlotlineHotline/OPENAI_API_KEY`). A guide is remade when its
material changes, at most every 12 hours (at once when a new test is listed), two per run, never after the user edits it,
and never past the monthly budget (`--guide-budget`, $5). `.pipeline\unit-guides.json` keeps each guide's material
hash, the month's spending and how the last run went. `node scripts/unit-guides.mjs --vault <notes> --store
<.pipeline/unit-guides.json> --dry-run` lists each course's units, which notes went where, and what would be made.

## Notion: study guides and due dates on every device

If you study in [Notion](https://www.notion.com), `scripts/notion-sync.mjs` keeps a page there in step with your notes. Each
thing has one home, so nothing is edited in two places:

| In Notion | Comes from | What flows back |
| --- | --- | --- |
| **Study guides** | this school year's unit study guides | what you write under **My notes** on a guide, saved as a note in the course's `Notion notes/` folder |
| **Due** | school items on the Upcoming list | ticking **Done** marks the item done; unticking doesn't bring it back. A row you add yourself joins the list |
| **Class notes** | notes in `School/<Subject>/<Year>/<Course>/`, with a year like `2026-27` | a page you make with a photo of the board gets typed notes under it |

To set it up:

1. In Notion's [integration settings](https://www.notion.so/profile/integrations), make an internal integration that may read,
   update and insert content, and copy its secret.
2. Make an empty page for the sync. On that page, open **•••**, then **Connections**, and add your integration.
3. Save `.pipeline/notion-export/config.json`. `parentPageId` is the 32-character code at the end of the page's link:

   ```json
   { "token": "your integration secret", "parentPageId": "the page's ID" }
   ```

4. Run it. The first run makes the three databases:

   ```
   node scripts/notion-sync.mjs --vault "C:\path\to\notes" --upcoming .pipeline/upcoming.json
   ```

`scripts/upcoming.mjs` also runs the sync each time once that file has a token beside its list (`--no-notion` skips it). Without
a token, nothing is sent and Notion is never contacted.

- **What is sent.** Only the three things in the table. Items that came from texts, health, family or personal notes are left out
  of Due. Everything else in your notes stays on your computer.
- **The token is a password.** Keep the config file private. `.pipeline/` is in `.gitignore` for that reason.
- **Photos of the board.** Put a photo on a new page in Class notes. During an upcoming run, a vision model in Ollama on your own
  computer reads it (`qwen3-vl:8b-instruct` if installed, else any vision model). Your photo and words are never changed.

This copy of the sync is tested against a stand-in for Notion, not a live account. If something looks off, please open an issue.

## Background model router

`scripts/llm-router.mjs` exports `route(task, { kind, contextSize })` and `createRouter(options)`
for batch callers. A task is text or an array of `{role, content}` messages. The result is
`{answer, provider, model}`. Use `summary` (or `short-summary`), `tagging` (or `tags`), `title`,
`nudge`, or `transcript-cleanup` for routine text work. Other kinds, including `school`,
`unit-guide`, `study-pack`, `test-prep`, and the default `advanced`, go straight to delegation.
Choose the kind for the work being requested: generating study material is school work;
cleaning up a transcript or briefly summarizing a chat is routine.

Routine jobs use local Ollama Qwen only within both configured size limits. `contextSize` is
the total context in **tokens**; the router also estimates tokens from the prompt at four
characters per token so omitting it cannot bypass the prompt-size check. Larger jobs use
`ask_chatgpt` through `scripts/delegate.mjs`, spending the signed-in plan's usage. ChatGPT is
the cloud default; Claude is an explicit setting. The router waits through `delegation_result`
until the answer arrives and respects delegation's availability and usage limits.

Add a `router` object to `.pipeline/delegations/settings.json` (other delegation settings stay
beside it). Defaults:

```json
{
  "router": {
    "model": "qwen3:14b",
    "ollama": "http://127.0.0.1:11434",
    "maxLocalChars": 16000,
    "maxLocalContext": 4000,
    "timeoutMs": 30000,
    "cloud": "chatgpt"
  }
}
```

`gaming.flag` in the parent of the delegations folder skips Ollama entirely; an optional
`router.pauseFlag` overrides its path. Connection errors, missing models, timeouts and empty
or incomplete answers also fall back to delegation. No model is downloaded or service started.
The Ollama URL must be local. A cloud failure is reported rather than silently changing assistants.

Summaries now use this router and record the actual provider/model for each result. To enable
their cloud fallback and load the shared settings, pass `--index brain-index.json` or set
`SECOND_BRAIN_INDEX`. The jobs folder defaults to `.pipeline/delegations` beside that index;
`--jobs` or `SECOND_BRAIN_DELEGATIONS` overrides it. Summaries also accept `--settings`,
`--pause-flag`, `--model`, and `--ollama`; explicit model/URL flags override router settings.
Delegation requires its signed-in CLI. Without that configuration, local summaries still work,
but unavailable-local jobs are reported as failed and kept for the next run. For module callers,
`createRouter({brain: {index, notes, arms}, jobs})` supplies the same delegation context;
the standalone export uses the existing `SECOND_BRAIN_*` environment variables.

Delegation accepts at most 20,000 characters per task. For large school sources, send a short
instruction pointing to indexed notes, with `contextSize` describing the source context, rather
than pasting all the material. Content included in a cloud task goes to the chosen assistant.
This checkout has no routine OpenAI mini summary or nudge generator: its only mini caller is
the existing structured unit-guide pipeline, which remains unchanged, as do the separate study
pack/unit-page generators. New callers can opt into the router with an explicit kind.

## Share a subject or chosen notes

Create one read-only HTML file and a Markdown copy of exactly the material you choose. The HTML has inline
styles, a contents list and phone-friendly layout; open it offline, or send the file yourself. It needs no
server and does not upload anything or create a public link. Your original notes stay untouched.

```sh
node scripts/share.mjs --notes "path/to/notes" --subject "Anatomy"
node scripts/share.mjs --notes "path/to/notes" --subject "Anatomy / Nervous System"
node scripts/share.mjs --notes "path/to/notes" --note "Builds/My project.md"
node scripts/share.mjs --notes "path/to/notes" --subject "Anatomy / Bones" --note "School/My summary.md"
```

`--subject` and `--note` are repeatable and may be combined; overlapping picks appear only once. The notes
folder can also come from `SECOND_BRAIN_NOTES`. Note paths are relative to that folder. A subject means an
exact course or topic group name, as in the map and Schoolwork; a unit is `Course / Unit`. A whole course
includes its notes, course page and unit pages. A unit includes its page, notes explicitly filed or listed
for that unit, study guide and its Canvas material inside the same course. Nothing follows links to pull
in other notes. Older course folders and topic groups use `src/groups.js`'s grouping rules.

Ambiguous names are refused. Choose a specific year with the full course folder (for example,
`--subject "School/Science/2026-27/Anatomy"`) or pick a unit by its unit-page path with `--subject`.
Using that same path with `--note` shares just the page. A single note never brings linked notes along.

Both files go in `Shared` **beside** the notes folder, named `<subject or title> (shared YYYY-MM-DD).html`
and `.md`, using the local date. A repeated export adds `(2)`, `(3)`, etc., preserving earlier shares.
Filenames replace characters Windows cannot use and shorten long combined titles. No private source paths
or index data are embedded in the files.

Chats from ChatGPT or Claude, texts, handoffs, teacher-comment notes and grade records are excluded even
when filed inside the chosen subject or explicitly requested as a single note. Structured comments,
feedback, grade and score sections, fields and tables are removed. Frontmatter keeps only `title`, `date`
and `source`; credential patterns, `[hidden]` markers, local paths and HTML comments are removed. Links to
included notes become local anchors; links to other notes lose the destination and keep their text.
Images become their captions so neither local files nor remote images are fetched. Raw HTML stays inert.
Ordinary web links remain clickable, but the HTML makes no network requests on opening. These are share
copies of the notes you chose, so review their contents before sending them.

The brain MCP server offers `share_notes` whenever `--notes` is configured. Ask an assistant to share
exactly the subject or notes you name; it must only use this tool for your explicit sharing request:

```json
{"subjects":["Anatomy / Bones"],"notes":["School/My summary.md"]}
```

It returns `path` (the HTML), `markdown_path`, `title` and `count`. It respects that assistant's `--arms`;
notes outside those arms cannot be exported. No picks, unknown or ambiguous subjects, private records,
paths outside the notes folder, and symbolic links are refused. The MCP tool creates local files and has
no upload or messaging action. The Schoolwork tab has no Share button in this version: its offline reader
has rendered notes but no filesystem export access; use the command or MCP tool above.
