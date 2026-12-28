# Development checks

Browser walkthroughs and a fake Ollama used while building Second Brain. They aren't part of the build or `npm test`, and they only ever run against the sample vault or synthetic notes.

Setup (Linux): `pip install playwright wordllama`, with Chrome at `/usr/bin/google-chrome`. Each script turns on WebGL through SwiftShader. WordLlama looks for a `tokenizer` folder but ships `tokenizers`, so add a `tokenizer -> tokenizers` symlink inside its package folder and run scripts from outside that folder.

- `mock_ollama.py [PORT] [--with-embed]`: a fake Ollama on 127.0.0.1 (port 11434 unless given). It answers the model list, pulls, and chat: a hub's "Where it stands", a chat summary in the GIST/DECIDED/OPEN shape, search keywords (from a follow-up's earlier questions too), and questions from numbered sources, streamed or not. With `--with-embed` it answers `/api/embed` with real 256-dimension WordLlama vectors (WordLlama is only needed then). It logs each request to `/tmp/mock_ollama.log`.
- `chat_test.py URL OUTDIR [--file]`: Home, chat summaries and Ask as a conversation, end to end. Summarize some synthetic chats with `scripts/summarize-notes.mjs` against the fake Ollama, build with `--summaries`, then either serve the page (`node scripts/serve.mjs page.html --ollama http://127.0.0.1:PORT --inbox <folder of proposals> --no-open`) and pass its address, or pass `file:///path/page.html` with `--file`. It plays a returning visitor, prints what Home, the summary box and each turn show, saves screenshots, and lists the hosts contacted and any console errors.
- `similar_test.py`, `passage_test.py`, `calendar_test.py`, `ui_test.py`, `load_test.py`: links by meaning, passage search, the activity calendar, a walkthrough of the interface, and load timing. Each takes the page and an output path; `passage_test.py` also takes a query.

The page's CSP blocks `eval`, so Playwright's `wait_for_function` fails. Poll with `page.evaluate` instead (see `until` in `chat_test.py`). Add `?still` to a file URL to pause the animation for steady screenshots.
