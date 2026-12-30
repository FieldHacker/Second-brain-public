#!/bin/sh
# Build the offline page on macOS or Linux. All paths are relative to this project.
set -eu
cd -P "$(dirname "$0")"

if ! command -v node >/dev/null || ! node -e "process.exit(parseInt(process.versions.node, 10) >= 18 ? 0 : 1)"; then
    echo "Please install Node.js 18 or newer." >&2
    exit 1
fi

last=
if [ -f last-notes-folder.txt ]; then
    last=$(cat last-notes-folder.txt)
fi
if [ -n "$last" ]; then
    printf 'Notes folder (press Enter to reuse %s)\n' "$last"
else
    echo "Enter the path to your Markdown notes folder."
fi
printf '> '
IFS= read -r notes
notes=${notes:-$last}
case "$notes" in
    '~/'*) notes=$HOME/${notes#??} ;;
    -*) notes=./$notes ;;
esac
if [ -z "$notes" ] || [ ! -d "$notes" ]; then
    echo "Please enter an existing notes folder." >&2
    exit 1
fi
notes=$(CDPATH= cd -P "$notes" && pwd)

if [ ! -d node_modules/markdown-it ]; then
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
fi
node scripts/build-brain.mjs "$notes" --out my-brain.html --open
printf '%s\n' "$notes" > last-notes-folder.txt
