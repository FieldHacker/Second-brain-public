#!/bin/bash
# Atlas Texts Sync for Mac. Run in Terminal:  bash install-atlas-texts-sync.sh
# Installs a small background agent that starts at login and stays running while the Mac is awake. Within seconds of
# a text arriving it goes to the PC's live feed (kept in memory there, so Argon can bring it up and help you answer);
# replies you approve come back and are sent from Messages. Every 5 minutes new texts also go to the Second Brain. The PC's local model picks out plans,
# dates and to-dos; sure events come back and are added to the Calendar you choose here.
set -euo pipefail
# No default: your texts go to this computer and it can send texts from this Mac, so name it yourself.
PC="${1:-}"
[ -n "$PC" ] || { echo "Usage: bash $0 <your PC's Tailscale name or address>"; exit 1; }
python3 -c 'import ipaddress,socket,sys; sys.exit(ipaddress.ip_address(socket.gethostbyname(sys.argv[1])) not in ipaddress.ip_network("100.64.0.0/10"))' "$PC" 2>/dev/null ||
  { echo "$PC is not a Tailscale address. Your texts are only sent over Tailscale."; exit 1; }
DIR="$HOME/Library/Application Support/AtlasTextsSync"
APP="$HOME/Applications/Atlas Texts Sync.app"
PLIST="$HOME/Library/LaunchAgents/com.atlas.texts-sync.plist"
LOG="$HOME/Library/Logs/AtlasTextsSync.log"
if ! xcode-select -p >/dev/null 2>&1; then
  echo "This needs Apple's Command Line Tools (for python3). An installer will open; run this script again when it finishes."
  xcode-select --install || true; exit 1
fi
mkdir -p "$DIR" "$HOME/Applications" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$DIR/texts_agent.py" <<'PYEOF'
#!/usr/bin/env python3
"""Atlas Texts Sync: reads new messages from Messages on this Mac (iMessage and SMS
synced from the iPhone), sends each conversation's new messages to the Second Brain
receiver on the PC, where the local model picks out plans, dates and to-dos. Events
the PC is sure about come back and are added to Calendar here, so they sync to the phone.
Stdlib only. Read-only on Messages and Contacts: it works on copies of the databases.
Nothing is stored here except the position it has read up to and the events it added."""
import glob, hashlib, json, os, re, shutil, sqlite3, socket, subprocess, sys, tempfile, threading, time, urllib.parse, urllib.request, urllib.error

MSG_DIR = os.path.expanduser('~/Library/Messages')
AB_DIR = os.path.expanduser('~/Library/Application Support/AddressBook')
APP_DIR = os.path.expanduser('~/Library/Application Support/AtlasTextsSync')
APPLE_EPOCH = 978307200
FIRST_RUN_DAYS = 3        # on the first run, look back this far
CONTEXT = 8               # earlier messages sent along for context
MAX_NEW_PER_CHAT = 80
POLL = 2                  # seconds between checks of the Messages database for a change
EXTRACT_EVERY = 300       # seconds between runs of the plans/dates pass
SEED_HOURS = 12           # when the PC has just started, send it this much history
OUTBOX_EVERY = 5          # seconds between checks for replies to send

def log(m): print(time.strftime('%Y-%m-%d %H:%M:%S'), m, flush=True)
def load(p, d):
    try:
        with open(p) as f: return json.load(f)
    except Exception: return d
def save(p, v):
    with open(p + '.tmp', 'w') as f: json.dump(v, f)
    os.replace(p + '.tmp', p)

def snapshot(src, names):
    tmp = tempfile.mkdtemp(prefix='atlas-texts-')
    for n in names:
        for suf in ('', '-wal', '-shm'):
            p = os.path.join(src, n + suf)
            if os.path.exists(p): shutil.copy2(p, os.path.join(tmp, os.path.basename(n) + suf))
    return tmp

# ---------- message text ----------
def body_text(b):
    """Text from attributedBody (an NSArchiver typedstream), used when message.text is empty."""
    if not b: return None
    i = b.find(b'NSString')
    if i < 0: return None
    i = b.find(b'+', i)
    if i < 0: return None
    i += 1
    n = b[i]; i += 1
    if n == 0x81: n = int.from_bytes(b[i:i+2], 'little'); i += 2
    elif n == 0x82: n = int.from_bytes(b[i:i+4], 'little'); i += 4
    return b[i:i+n].decode('utf8', 'replace')

def when(v):
    if not v: return None
    s = v / 1e9 if v > 1e12 else v
    return s + APPLE_EPOCH

def local_iso(ts):
    lt = time.localtime(ts)
    off = time.strftime('%z', lt)
    return time.strftime('%a %Y-%m-%dT%H:%M', lt) + off[:3] + ':' + off[3:]

# ---------- contacts ----------
def norm(h):
    h = (h or '').strip().lower()
    if '@' in h: return h
    d = re.sub(r'\D', '', h)
    return d[-10:] if len(d) >= 7 else d

def contacts():
    names = {}
    dbs = glob.glob(os.path.join(AB_DIR, 'Sources', '*', 'AddressBook-v22.abcddb')) + glob.glob(os.path.join(AB_DIR, 'AddressBook-v22.abcddb'))
    for db in dbs:
        tmp = snapshot(os.path.dirname(db), [os.path.basename(db)])
        try:
            c = sqlite3.connect(os.path.join(tmp, os.path.basename(db)))
            people = {pk: ' '.join(x for x in (nick or first, last) if x) or org
                      for pk, first, last, nick, org in c.execute('select Z_PK, ZFIRSTNAME, ZLASTNAME, ZNICKNAME, ZORGANIZATION from ZABCDRECORD')}
            for owner, num in c.execute('select ZOWNER, ZFULLNUMBER from ZABCDPHONENUMBER'):
                if people.get(owner) and num: names.setdefault(norm(num), people[owner])
            for owner, addr in c.execute('select ZOWNER, ZADDRESS from ZABCDEMAILADDRESS'):
                if people.get(owner) and addr: names.setdefault(norm(addr), people[owner])
            c.close()
        except Exception:
            pass
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    return names

def is_short_code(h):
    return h and '@' not in h and len(re.sub(r'\D', '', h)) <= 6   # businesses, login codes

# ---------- reading ----------
Q = """select m.ROWID, m.date, m.is_from_me, m.text, m.attributedBody, h.id, c.ROWID, c.guid, c.display_name
       from message m join chat_message_join j on j.message_id = m.ROWID join chat c on c.ROWID = j.chat_id
       left join handle h on h.ROWID = m.handle_id
       where coalesce(m.associated_message_type, 0) = 0 and coalesce(m.item_type, 0) = 0 and %s
       order by m.ROWID %s"""

def row_msg(r, names):
    rowid, d, me, text, body, handle, chat, guid, title = r
    t = (text or '').replace('￼', '').strip() or (body_text(body) or '').replace('￼', '').strip()
    if not t: return None
    return {'rowid': rowid, 'ts': when(d), 'me': bool(me), 'handle': handle,
            'who': 'Me' if me else names.get(norm(handle), handle or 'Someone'), 'text': t[:1500],
            'chat': chat, 'guid': guid, 'title': title}

def read_new(db, last, names, since=None):
    c = sqlite3.connect(db)
    if last is None:   # first run: start a few days back
        cutoff = (since - APPLE_EPOCH) * 1e9
        last = c.execute('select coalesce(max(ROWID), 0) from message where date < ?', (cutoff,)).fetchone()[0]
    top = c.execute('select coalesce(max(ROWID), 0) from message').fetchone()[0]
    new = {}
    for r in c.execute(Q % ('m.ROWID > ? and m.ROWID <= ?', ''), (last, top)):
        m = row_msg(r, names)
        if m: new.setdefault(m['chat'], []).append(m)
    chats = []
    for chat, msgs in new.items():
        others = {m['handle'] for m in msgs if not m['me'] and m['handle']}
        if others and all(is_short_code(h) for h in others): continue
        msgs = msgs[-MAX_NEW_PER_CHAT:]
        ctx = [row_msg(r, names) for r in c.execute(Q % ('j.chat_id = ? and m.ROWID <= ?', 'desc limit %d' % CONTEXT), (chat, last))][::-1]
        people = sorted({names.get(norm(h), h) for (h,) in c.execute(
            'select h.id from chat_handle_join j join handle h on h.ROWID = j.handle_id where j.chat_id = ?', (chat,))})
        first = msgs[0]
        chats.append({
            'chat': hashlib.sha256(first['guid'].encode()).hexdigest()[:12],
            'title': first['title'] or ', '.join(people) or 'Unknown',
            'people': people,
            'messages': [{'who': m['who'], 'at': local_iso(m['ts']), 'text': m['text'], 'new': m['rowid'] > last}
                         for m in [x for x in ctx if x] + msgs]})
    c.close()
    return chats, top

# ---------- live feed ----------
def connect_ro(db):
    return sqlite3.connect('file:%s?mode=ro' % urllib.parse.quote(db), uri=True)

def read_live(db, last, names, connect=connect_ro, since=None):
    """Texts after rowid `last` (both sides). With `since`, everything from that time on instead (a fresh PC needs history)."""
    c = connect(db)
    try:
        top = c.execute('select coalesce(max(ROWID), 0) from message').fetchone()[0]
        if since is not None:
            last = c.execute('select coalesce(max(ROWID), 0) from message where date < ?', ((since - APPLE_EPOCH) * 1e9,)).fetchone()[0]
        if last is None or top <= last: return [], top
        out, sizes = [], {}
        for r in c.execute(Q % ('m.ROWID > ? and m.ROWID <= ?', ''), (last, top)):
            m = row_msg(r, names)
            if not m or (not m['me'] and is_short_code(m['handle'])) or not m['ts']: continue
            if m['chat'] not in sizes:
                sizes[m['chat']] = c.execute('select count(*) from chat_handle_join where chat_id = ?', (m['chat'],)).fetchone()[0]
            out.append({'who': m['who'], 'me': m['me'], 'chat': m['title'] or (m['who'] if not m['me'] else None), 'chat_id': m['guid'],
                        'group': sizes[m['chat']] > 1, 'text': m['text'][:1500], 'at': int(m['ts'])})
        # a 1:1 chat with no name: call it after the other person, even for my own texts
        named = {x['chat_id']: x['chat'] for x in out if x['chat']}
        for x in out:
            if not x['chat']:
                x['chat'] = named.get(x['chat_id']) or chat_people(c, x['chat_id'], names)
        return out, top
    finally:
        c.close()

def chat_people(c, guid, names):
    hs = [h for (h,) in c.execute('select h.id from chat ch join chat_handle_join j on j.chat_id = ch.ROWID join handle h on h.ROWID = j.handle_id where ch.guid = ?', (guid,))]
    return ', '.join(sorted({names.get(norm(h), h) for h in hs})) or 'Unknown'

def feed_url(cfg):
    return cfg.get('feed_url') or re.sub(r':8766/?$', ':8769', cfg['pc_url'].rstrip('/'))

LIVE = {'last': None, 'seed': True}   # in memory: every start sends the PC the last few hours again

def live_once(cfg, msg_dir=MSG_DIR, poster=None, names=None, live=LIVE):
    db = os.path.join(msg_dir, 'chat.db')
    since = time.time() - SEED_HOURS * 3600 if live['seed'] else None
    try:
        msgs, top = read_live(db, live['last'], names or {}, since=since)
    except sqlite3.Error:   # the live database could not be opened read-only: read a copy instead
        tmp = snapshot(msg_dir, ['chat.db'])
        try: msgs, top = read_live(os.path.join(tmp, 'chat.db'), live['last'], names or {}, connect=sqlite3.connect, since=since)
        finally: shutil.rmtree(tmp, ignore_errors=True)
    live['last'] = top
    if msgs or live['seed']:
        try:
            r = (poster or post)(feed_url(cfg) + '/live', {'messages': msgs[-400:], 'seed': live['seed']}, timeout=5)
            live['seed'] = not r.get('seeded', True)   # the PC restarted and lost its memory: send history again next time
        except Exception as e:
            live['seed'] = True
            log('live feed not reached (%s)' % type(e).__name__)
    return len(msgs)

SEND_SCRIPT = r'''
on run argv
  set {cid, msg} to argv
  tell application "Messages" to send msg to chat id cid
  return "sent"
end run
'''

def send_outbox(cfg, getter=None, poster=None, runner=subprocess.run):
    """Replies the user approved (through Argon or Claude) wait on the PC; send each from Messages and report back."""
    base = feed_url(cfg)
    r = (getter or (lambda u: json.load(urllib.request.urlopen(u, timeout=3))))(base + '/outbox')
    n = 0
    for m in r.get('messages', []):
        res = runner(['osascript', '-e', SEND_SCRIPT, m['chat_id'], m['text']], capture_output=True, text=True, timeout=60)
        ok = res.returncode == 0
        log('reply %s %s' % (m['id'], 'sent' if ok else 'failed: ' + (res.stderr or '').strip()[:160]))
        (poster or post)(base + '/sent', {'id': m['id'], 'ok': ok, 'error': None if ok else (res.stderr or '').strip()[:200]}, timeout=5)
        n += ok
    return n

# ---------- calendar ----------
CAL_SCRIPT = r'''
on mk(y, mo, dd, h, mi)
  set d to current date
  set day of d to 1
  set year of d to y
  set month of d to mo
  set day of d to dd
  set hours of d to h
  set minutes of d to mi
  set seconds of d to 0
  return d
end mk
on run argv
  set {calName, t, y, mo, dd, h, mi, dur, allday, loc, nts} to argv
  set s to mk(y as integer, mo as integer, dd as integer, h as integer, mi as integer)
  set wasRunning to application "Calendar" is running
  tell application "Calendar"
    tell calendar calName
      if (count of (every event whose summary is t and start date is s)) > 0 then return "exists"
      if allday is "1" then
        make new event with properties {summary:t, start date:s, end date:s + 86400, allday event:true, location:loc, description:nts}
      else
        make new event with properties {summary:t, start date:s, end date:s + (dur as integer) * 60, location:loc, description:nts}
      end if
    end tell
  end tell
  if not wasRunning then tell application "Calendar" to quit
  return "added"
end run
'''

def add_event(cal, e, runner=subprocess.run):
    y, mo, d = (int(x) for x in e['date'].split('-'))
    h, mi = (int(x) for x in (e.get('time') or '00:00').split(':'))
    args = [cal, e['title'], str(y), str(mo), str(d), str(h), str(mi), str(int(e.get('minutes') or 60)),
            '0' if e.get('time') else '1', e.get('location') or '', e.get('notes') or 'Added by Atlas from your texts.']
    r = runner(['osascript', '-e', CAL_SCRIPT] + args, capture_output=True, text=True, timeout=120)
    if r.returncode != 0: raise RuntimeError('Calendar: ' + (r.stderr or '').strip()[:200])
    return r.stdout.strip()

# ---------- sending ----------
def post(url, payload, timeout=900):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method='POST',
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)

def run_once(cfg, msg_dir=MSG_DIR, state_path=None, poster=post, adder=add_event, names=None):
    state_path = state_path or os.path.join(APP_DIR, 'state.json')
    state = load(state_path, {'last': None, 'added': []})
    names = contacts() if names is None else names
    tmp = snapshot(msg_dir, ['chat.db'])
    try:
        chats, top = read_new(os.path.join(tmp, 'chat.db'), state['last'], names, since=time.time() - FIRST_RUN_DAYS * 86400)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    if not state.get('calendar_ok') and adder is add_event:
        # first run: ask for permission to use Calendar now, while the user is at the Mac
        r = subprocess.run(['osascript', '-e', 'tell application "Calendar" to get name of calendar "%s"' % cfg['calendar'].replace('"', '')],
                           capture_output=True, text=True, timeout=120)
        if r.returncode == 0: state['calendar_ok'] = True; save(state_path, state)
        else: log('no access to Calendar yet (%s)' % r.stderr.strip()[:160])
    url = cfg['pc_url'].rstrip('/') + '/texts'
    now = local_iso(time.time())
    added = 0
    for chat in chats:
        r = poster(url, {'now': now, 'chats': [chat]})
        if not r.get('ok'): raise RuntimeError('receiver said no: %s' % r.get('error'))
        for e in r.get('events', []):
            if e.get('key') in state['added']: continue
            try:
                res = adder(cfg['calendar'], e)
                log('%s to calendar: %s on %s' % (res, e['title'], e['date']))
                added += res == 'added'
            except Exception as ex:
                log('could not add %s (%s)' % (e.get('title'), ex))
                continue
            state['added'] = (state['added'] + [e['key']])[-2000:]
            save(state_path, state)
    state['last'] = top
    save(state_path, state)
    return len(chats), added

def pc_reachable(url, timeout=5):
    """Away from home (no Tailscale) the PC can't be reached: nothing is read or marked, so it all goes next time."""
    u = urllib.parse.urlparse(url)
    try:
        socket.create_connection((u.hostname, u.port or 80), timeout=timeout).close(); return True
    except OSError:
        return False

def extract_once(cfg):
    if not pc_reachable(cfg['pc_url']): return   # away from home: nothing is marked read, so it all goes next time
    try:
        n, added = run_once(cfg)
        if n: log('read %d conversations with new messages, added %d events' % (n, added))
    except (PermissionError, sqlite3.OperationalError) as e:
        log('no access to Messages: grant Full Disk Access to Atlas Texts Sync (%s)' % e)
    except Exception as e:
        log('PC not reached or failed (%s: %s); will retry' % (type(e).__name__, str(e)[:200]))

def db_sig(msg_dir=MSG_DIR):
    out = []
    for n in ('chat.db', 'chat.db-wal'):
        try: st = os.stat(os.path.join(msg_dir, n)); out.append((st.st_mtime_ns, st.st_size))
        except OSError: out.append(None)
    return out

def main():
    os.makedirs(APP_DIR, exist_ok=True)
    cfg = load(os.path.join(APP_DIR, 'config.json'), None)
    if not cfg: log('no config.json'); sys.exit(1)
    if '--once' in sys.argv: extract_once(cfg); return
    log('watching Messages (live feed: %s)' % feed_url(cfg))
    names, names_at, sig, next_extract, worker, last_err, next_out = contacts(), time.time(), None, 0, None, 0, 0
    while True:
        try:
            s = db_sig()
            if s != sig:
                sig = s
                live_once(cfg, names=names)
            if time.time() >= next_extract and not (worker and worker.is_alive()):
                next_extract = time.time() + EXTRACT_EVERY
                worker = threading.Thread(target=extract_once, args=(cfg,), daemon=True); worker.start()
            if time.time() >= next_out:
                try: send_outbox(cfg); next_out = time.time() + OUTBOX_EVERY
                except Exception: next_out = time.time() + 60   # PC away: check less often
            if time.time() - names_at > 3600: names, names_at = contacts(), time.time()
        except Exception as e:
            if time.time() - last_err > 3600: log('live check failed (%s: %s)' % (type(e).__name__, str(e)[:200])); last_err = time.time()
            time.sleep(30)
        time.sleep(POLL)

if __name__ == '__main__':
    main()
PYEOF

echo "Which calendar should events from your texts go on? (If a box asks to let Terminal control Calendar, click OK.)"
# (no here-document inside $( ): the Mac's bash 3.2 misreads one with an apostrophe in it)
LIST_CALS='tell application "Calendar" to set n to name of every calendar whose writable is true
set text item delimiters to linefeed
return n as text'
CALS=$(osascript -e "$LIST_CALS")
i=0; while IFS= read -r c; do i=$((i+1)); echo "  $i) $c"; done <<< "$CALS"
read -r -p "Number: " N
CAL=$(sed -n "${N}p" <<< "$CALS")
[ -n "$CAL" ] || { echo "No calendar picked; run again."; exit 1; }
python3 -c 'import json,sys; json.dump({"pc_url": "http://%s:8766" % sys.argv[1], "calendar": sys.argv[2]}, open(sys.argv[3], "w"))' "$PC" "$CAL" "$DIR/config.json"
echo "Events will go on: $CAL"

# A tiny app wraps the agent so Full Disk Access is granted to it alone, not to all of python.
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
# Run again, it keeps the app it made before: a rebuilt app would lose its Full Disk Access.
NEW_APP=0
if [ ! -d "$APP" ]; then
NEW_APP=1
osacompile -o "$APP" -e "do shell script \"/usr/bin/python3 '$DIR/texts_agent.py' >> '$LOG' 2>&1\""
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.atlas.texts-sync" "$APP/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.atlas.texts-sync" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :NSAppleEventsUsageDescription string 'Adds plans from your texts to Calendar.'" "$APP/Contents/Info.plist" 2>/dev/null || true
codesign --force --sign - "$APP" 2>/dev/null || true
fi

cat > "$PLIST" <<PLEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.atlas.texts-sync</string>
  <key>ProgramArguments</key><array><string>$APP/Contents/MacOS/applet</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
PLEOF

if [ "$NEW_APP" = 1 ]; then
echo
echo "Installed. One step left: give it access to your messages."
echo "System Settings is opening at Full Disk Access. Click +, press Cmd+Shift+G, paste:"
echo "   $APP"
echo "then turn it on. Press Return here when done."
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
read -r _
else
echo
echo "Updated. Atlas Texts Sync keeps its Full Disk Access."
fi
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "If a box asks to let Atlas Texts Sync control Calendar, click OK."
sleep 15
echo "Last log lines ($LOG):"
tail -n 3 "$LOG" 2>/dev/null || echo "(no log yet; check again in a minute)"
echo "To remove it later: launchctl bootout gui/\$(id -u) \"$PLIST\"; rm -rf \"$APP\" \"$PLIST\" \"$DIR\""
