# Contributing

Thanks for helping. You don't need your own notes: the sample vault in `examples/` is enough.

## Set up

Needs Node.js 18 or newer.

```bash
git clone https://github.com/FieldHacker/Second-brain-public   # or your fork
cd Second-brain-public
npm ci --ignore-scripts
npm test
npm run sample     # builds dist/second-brain-sample.html
```

## Where things are

| Folder | What it holds |
| --- | --- |
| `src/` | The page itself: galaxy renderer, reader, tabs |
| `scripts/` | Building the page, imports, sync and helpers |
| `tests/` | `node --test` tests |
| `app/` | The Windows tray app and Mac menu bar app |
| `examples/sample-vault/` | Made-up notes to try things on |

The page is one HTML file that works offline and only reads your notes. Please keep it that way: no network requests and no new dependencies without discussing it in an issue first.

## Pull requests

Small and focused is best. Add a test for a behavior change, and a screenshot for anything you can see. AI-assisted changes are fine if you've run them and say so. Never commit your own notes, keys or real addresses.
