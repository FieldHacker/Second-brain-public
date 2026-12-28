#!/bin/bash
# Atlas Notes Sync for Mac. Run in Terminal:  bash install-atlas-notes-sync.sh <PC Tailscale name or address>
# Installs a small background agent that starts at login and, every 5 minutes while the Mac is awake,
# sends new or changed Apple Notes to the Second Brain receiver on the PC over Tailscale.
set -euo pipefail
PC="${1:-}"
[ -n "$PC" ] || { echo "Usage: bash $0 <PC Tailscale name, e.g. my-pc>"; exit 1; }
DIR="$HOME/Library/Application Support/AtlasNotesSync"
APP="$HOME/Applications/Atlas Notes Sync.app"
PLIST="$HOME/Library/LaunchAgents/com.atlas.notes-sync.plist"
LOG="$HOME/Library/Logs/AtlasNotesSync.log"

if ! xcode-select -p >/dev/null 2>&1; then
  echo "This needs Apple's Command Line Tools (for python3). An installer will open; run this script again when it finishes."
  xcode-select --install || true; exit 1
fi
mkdir -p "$DIR" "$HOME/Applications" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$DIR/notes_agent.py" <<'PYEOF'
#!/usr/bin/env python3
"""Atlas Notes Sync: reads Apple Notes on this Mac and sends new or changed notes
to the Second Brain receiver on the PC. Stdlib only. Read-only on the Notes data:
it works on a copy of the database.

Includes handwriting (Apple's own recognition), scanned/PDF text (Apple's OCR) and
the transcripts Notes makes of its own audio recordings."""
import json, os, shutil, sqlite3, struct, sys, tempfile, time, hashlib, zlib, urllib.request

NOTES_DIR = os.path.expanduser('~/Library/Group Containers/group.com.apple.notes')
APP_DIR = os.path.expanduser('~/Library/Application Support/AtlasNotesSync')
CORE_DATA_EPOCH = 978307200

# ---------- protobuf ----------
def _varint(b, i):
    r = s = 0
    while True:
        x = b[i]; i += 1
        r |= (x & 0x7f) << s; s += 7
        if x < 0x80: return r, i

def fields(b):
    i, n = 0, len(b)
    while i < n:
        k, i = _varint(b, i)
        f, t = k >> 3, k & 7
        if t == 0: v, i = _varint(b, i)
        elif t == 1: v = b[i:i+8]; i += 8
        elif t == 2:
            l, i = _varint(b, i); v = b[i:i+l]; i += l
        elif t == 5: v = b[i:i+4]; i += 4
        else: raise ValueError('wire type %d' % t)
        if i > n: raise ValueError('overrun')
        yield f, t, v

def F(m, n): return [v for f, t, v in fields(m) if f == n]
def F1(m, n, d=None):
    r = F(m, n); return r[0] if r else d

def gunzip(b):
    try: return zlib.decompress(b, 47)
    except Exception: return b

# ---------- audio transcripts (CRDT mergeable data) ----------
def transcript(b):
    b = gunzip(b)
    keys = [k.decode('utf8', 'replace') for k in F(b, 4)]
    types = [k.decode('utf8', 'replace') for k in F(b, 5)]
    if 'com.apple.notes.ICTTTranscriptSegment' not in types: return ''
    objs = [next(fields(o)) for o in F(b, 3)]
    def val(v, depth):
        if depth > 8: return None
        for f, t, x in fields(v):
            if f == 4 and t == 2: return x.decode('utf8', 'replace')
            if f == 6 and t == 0: return obj(x, depth + 1)
            if t == 1: return struct.unpack('<d', x)[0]
            if t == 0 and f in (1, 2): return x
        return None
    def obj(i, depth):
        if i >= len(objs): return None
        f, t, v = objs[i]
        if f == 13:
            ty = types[F1(v, 1, 0)] if F1(v, 1, 0) < len(types) else ''
            if ty.startswith('com.apple.CRDT.NS'):
                for e in F(v, 3):
                    vv = F(e, 2)
                    if vv: return val(vv[0], depth + 1)
            return None
        if f == 1:
            vv = F(v, 2)
            return val(vv[0], depth) if vv else None
        return val(v, depth)
    seg = types.index('com.apple.notes.ICTTTranscriptSegment')
    out = []
    for f, t, v in objs:
        if f != 13 or F1(v, 1) != seg: continue
        d = {}
        for e in F(v, 3):
            k = F1(e, 1); vv = F(e, 2)
            if vv and k is not None and k < len(keys): d[keys[k]] = val(vv[0], 0)
        if isinstance(d.get('text'), str): out.append(d)
    out.sort(key=lambda x: x.get('timestamp') or 0)
    return ''.join(x['text'] if x['text'][-1:].isspace() else x['text'] + ' ' for x in out).strip()

# ---------- database ----------
def snapshot(src_dir):
    tmp = tempfile.mkdtemp(prefix='atlas-notes-')
    for name in ('NoteStore.sqlite', 'NoteStore.sqlite-wal', 'NoteStore.sqlite-shm'):
        p = os.path.join(src_dir, name)
        if os.path.exists(p): shutil.copy2(p, os.path.join(tmp, name))
    return tmp

def cols(c, table):
    return {r[1] for r in c.execute('pragma table_info(%s)' % table)}

def pick(have, *names):
    for n in names:
        if n in have: return n
    return 'NULL'

def date(v):
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(v + CORE_DATA_EPOCH)) if v else None

ATTACH_TEXT = ('ZHANDWRITINGSUMMARY', 'ZOCRSUMMARY', 'ZADDITIONALINDEXABLETEXT')

def read_notes(db):
    c = sqlite3.connect(db)
    have = cols(c, 'ZICCLOUDSYNCINGOBJECT')
    g = lambda *n: pick(have, *n)
    # folders
    folders = {}
    for pk, title, parent, ftype in c.execute(
            f"select Z_PK, {g('ZTITLE2')}, {g('ZPARENT')}, {g('ZFOLDERTYPE')} from ZICCLOUDSYNCINGOBJECT where {g('ZTITLE2')} is not null"):
        folders[pk] = (title, parent, ftype)
    def folder_path(pk, depth=0):
        if pk not in folders or depth > 10: return []
        t, p, _ = folders[pk]
        return folder_path(p, depth + 1) + [t]
    # attachments
    acols = ', '.join(g(x) for x in ('ZIDENTIFIER', 'ZTYPEUTI', 'ZTITLE', 'ZUSERTITLE', 'ZDURATION', 'ZMERGEABLEDATA1', 'ZALTTEXT', 'ZTOKENCONTENTIDENTIFIER') + ATTACH_TEXT)
    att = {}
    for r in c.execute(f"select {acols} from ZICCLOUDSYNCINGOBJECT where {g('ZTYPEUTI')} is not null or {g('ZALTTEXT')} is not null"):
        att[r[0]] = r
    q = f"""select n.{g('ZIDENTIFIER')}, n.{g('ZTITLE1')}, n.{g('ZFOLDER')}, n.{g('ZCREATIONDATE3','ZCREATIONDATE1','ZCREATIONDATE')},
                   n.{g('ZMODIFICATIONDATE1')}, n.{g('ZISPASSWORDPROTECTED')}, n.{g('ZMARKEDFORDELETION')}, d.ZDATA
            from ZICCLOUDSYNCINGOBJECT n join ZICNOTEDATA d on d.ZNOTE = n.Z_PK where d.ZDATA is not null"""
    notes = []
    for ident, title, folder, created, modified, locked, deleted, data in c.execute(q):
        if locked or deleted: continue
        path = folder_path(folder)
        if folder in folders and folders[folder][2] == 1: continue  # Recently Deleted
        try:
            body = render(gunzip(data), att)
        except Exception as e:
            body = '_(This note could not be read: %s)_' % type(e).__name__
        notes.append({'id': ident, 'title': (title or 'Untitled').strip(), 'folder': path,
                      'created': date(created), 'modified': date(modified), 'markdown': body})
    c.close()
    return notes

# ---------- rendering ----------
PREFIX = {0: '# ', 1: '## ', 2: '### ', 3: '#### ', 100: '- ', 101: '- ', 102: '1. '}

def attachment_md(a):
    if a is None: return ''
    ident, uti, title, utitle, dur, merge, alt, token = a[:8]
    texts = [x for x in a[8:] if x]
    name = (utitle or title or '').strip()
    if uti and 'audio' in uti:
        mins = round((dur or 0) / 60)
        t = transcript(merge) if merge else ''
        head = '\n\n> [!recording] %s%s min recording\n' % (name + ', ' if name else '', mins)
        if t: return head + '\n### Transcript%s\n\n%s\n\n' % (' of ' + name if name else '', t)
        return head + '> No transcript yet.\n\n'
    if uti and uti.startswith('com.apple.notes.inlinetextattachment'):
        return alt or ''
    if uti == 'com.apple.paper':
        return ('\n\n> [!handwriting]\n> ' + '\n> '.join('\n'.join(texts).splitlines()) + '\n\n') if texts else '\n\n> [!drawing] (no recognised text)\n\n'
    if uti and uti.startswith('com.apple.paper.doc') or texts:
        label = {'com.apple.paper.doc.scan': 'scan', 'com.apple.paper.doc.pdf': 'pdf'}.get(uti, 'attachment')
        return ('\n\n> [!%s] %s\n> ' % (label, name) + '\n> '.join('\n'.join(texts).splitlines()) + '\n\n') if texts else '\n\n> [!%s] %s\n\n' % (label, name)
    if uti == 'com.apple.notes.table': return '\n\n_(table)_\n\n'
    if uti and uti.startswith('public.url'): return name
    return ('\n\n> [!attachment] %s\n\n' % name) if name else ''

def render(doc, att):
    note = F1(F1(doc, 2, b''), 3, b'')
    text = F1(note, 2, b'').decode('utf8', 'replace')
    runs = F(note, 5)
    out, pos, line_style = [], 0, {}
    # walk runs; text offsets are in UTF-16 code units
    u16 = text.encode('utf-16-le')
    chunks = []
    for r in runs:
        n = F1(r, 1, 0)
        seg = u16[pos*2:(pos+n)*2].decode('utf-16-le', 'replace'); pos += n
        ps = F1(r, 2); style = F1(ps, 1, -1) if ps else -1
        done = None
        if ps and F1(ps, 5): done = F1(F1(ps, 5), 2, 0)
        ai = F1(r, 12)
        chunks.append((seg, style, done, F1(ai, 1).decode() if ai else None))
    if pos * 2 < len(u16): chunks.append((u16[pos*2:].decode('utf-16-le', 'replace'), -1, None, None))
    # build lines
    lines, cur, cur_style, cur_done = [], [], -1, None
    for seg, style, done, aid in chunks:
        if aid:
            cur.append(attachment_md(att.get(aid))); cur_style = style if style != -1 else cur_style
            continue
        parts = seg.split('\n')
        for k, p in enumerate(parts):
            cur.append(p.replace('￼', ''))
            if style != -1: cur_style, cur_done = style, done
            if k < len(parts) - 1:
                lines.append((''.join(cur), cur_style, cur_done)); cur, cur_style, cur_done = [], -1, None
    lines.append((''.join(cur), cur_style, cur_done))
    md = []
    titled = False
    for i, (l, s, d) in enumerate(lines):
        if not l.strip(): md.append(''); continue
        if l.lstrip('\n').startswith('>') or l.startswith('\n'): md.append(l.strip('\n')); continue
        if not titled: md.append('# ' + l.strip()); titled = True; continue
        if s == 103: md.append(('- [x] ' if d else '- [ ] ') + l); continue
        if s == 4: md.append('    ' + l); continue
        md.append(PREFIX.get(s, '') + l)
    return '\n'.join(md).strip() + '\n'

# ---------- sending ----------
def load(p, d):
    try:
        with open(p) as f: return json.load(f)
    except Exception: return d

def save(p, v):
    tmp = p + '.tmp'
    with open(tmp, 'w') as f: json.dump(v, f)
    os.replace(tmp, p)

def post(url, token, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)

def run_once(cfg, notes_dir=NOTES_DIR, state_path=None, dry=False):
    state_path = state_path or os.path.join(APP_DIR, 'state.json')
    state = load(state_path, {'sent': {}})
    tmp = snapshot(notes_dir)
    try:
        notes = read_notes(os.path.join(tmp, 'NoteStore.sqlite'))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    changed = []
    for n in notes:
        h = hashlib.sha256(json.dumps(n, sort_keys=True).encode()).hexdigest()[:16]
        if state['sent'].get(n['id']) != h: changed.append((n, h))
    ids = sorted(n['id'] for n in notes)
    if dry: return notes, changed
    url = cfg['pc_url'].rstrip('/') + '/notes'
    batch = []
    def flush(final):
        r = post(url, cfg.get('token'), {'notes': [n for n, _ in batch], 'all_ids': ids if final else None})
        if not r.get('ok'): raise RuntimeError('receiver said no')
        for n, h in batch: state['sent'][n['id']] = h
        save(state_path, state); batch.clear()
    size = 0
    for n, h in changed:
        batch.append((n, h)); size += len(n['markdown'])
        if size > 2_000_000: flush(False); size = 0
    flush(True)
    return notes, changed

def main():
    os.makedirs(APP_DIR, exist_ok=True)
    log = lambda m: print(time.strftime('%Y-%m-%d %H:%M:%S'), m, flush=True)
    if '--dry-run' in sys.argv:
        notes, changed = run_once({}, dry=True)
        log('%d notes, %d new or changed' % (len(notes), len(changed))); return
    cfg = load(os.path.join(APP_DIR, 'config.json'), None)
    if not cfg: log('no config.json'); sys.exit(1)
    try:
        notes, changed = run_once(cfg)
        log('sent %d of %d notes' % (len(changed), len(notes)))
    except PermissionError:
        log('no access to Notes: grant Full Disk Access to Atlas Notes Sync'); sys.exit(2)
    except Exception as e:
        log('PC not reached or failed (%s); will retry' % type(e).__name__); sys.exit(0)

if __name__ == '__main__':
    main()
PYEOF
printf '{"pc_url": "http://%s:8765"}\n' "$PC" > "$DIR/config.json"

# A tiny app wraps the agent so Full Disk Access is granted to it alone, not to all of python.
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
# Run again, it keeps the app it made before: a rebuilt app would lose its Full Disk Access.
NEW_APP=0
if [ ! -d "$APP" ]; then
NEW_APP=1
osacompile -o "$APP" -e "do shell script \"/usr/bin/python3 '$DIR/notes_agent.py' >> '$LOG' 2>&1\""
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.atlas.notes-sync" "$APP/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.atlas.notes-sync" "$APP/Contents/Info.plist"
codesign --force --sign - "$APP" 2>/dev/null || true
fi

cat > "$PLIST" <<PLEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.atlas.notes-sync</string>
  <key>ProgramArguments</key><array><string>$APP/Contents/MacOS/applet</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>300</integer>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
PLEOF

if [ "$NEW_APP" = 1 ]; then
echo
echo "Installed. One step left: give it access to your notes."
echo "System Settings is opening at Full Disk Access. Click +, press Cmd+Shift+G, paste:"
echo "   $APP"
echo "then turn it on. Press Return here when done."
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
read -r _
else
echo
echo "Updated. Atlas Notes Sync keeps its Full Disk Access."
fi
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 8
echo "Last log lines ($LOG):"
tail -n 3 "$LOG" 2>/dev/null || echo "(no log yet; check again in a minute)"
echo "To remove it later: launchctl bootout gui/\$(id -u) \"$PLIST\"; rm -rf \"$APP\" \"$PLIST\" \"$DIR\""
