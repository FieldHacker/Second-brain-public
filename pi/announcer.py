#!/usr/bin/env python3
"""Atlas text announcer (runs on the Atlas Pi as the user service atlas-announce).
Long-polls the PC's text feed and speaks each line through the room speaker: a soft chime, then the line in a
local Piper voice (espeak-ng if Piper is missing). Nothing is sent to the cloud and nothing is kept.
  python3 announcer.py             run
  python3 announcer.py --say "hi"  speak one line and exit (a test)"""
import json, math, os, struct, subprocess, sys, tempfile, time, urllib.request, wave

D = os.path.dirname(os.path.abspath(__file__))
VOICE = os.path.join(D, 'voices', 'en_GB-alan-medium.onnx')
_voice = None

def log(m): print(time.strftime('%Y-%m-%d %H:%M:%S'), m, flush=True)

def chime(path, rate=22050):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        frames = b''
        for f, dur in ((880, 0.12), (1320, 0.22)):
            n = int(rate * dur)
            frames += b''.join(struct.pack('<h', int(9000 * math.sin(2 * math.pi * f * i / rate) * (1 - i / n))) for i in range(n))
        w.writeframes(frames)

def synth(text, path):
    global _voice
    try:
        if _voice is None:
            from piper_tts import PiperVoice
            _voice = PiperVoice.load(VOICE)
        with wave.open(path, 'wb') as w: _voice.synthesize_wav(text, w)
        return True
    except Exception as e:
        log('piper failed (%s); using espeak-ng' % e)
        return subprocess.run(['espeak-ng', '-v', 'en-gb', '-s', '160', '-w', path, text]).returncode == 0

def say(text):
    with tempfile.TemporaryDirectory() as t:
        c, v = os.path.join(t, 'c.wav'), os.path.join(t, 'v.wav')
        chime(c)
        ok = synth(text, v)
        subprocess.run(['pw-play', c])
        if ok: subprocess.run(['pw-play', v])

def main():
    if '--say' in sys.argv: say(sys.argv[sys.argv.index('--say') + 1]); return
    cfg = json.load(open(os.path.join(D, 'config.json')))
    def get(q):
        req = urllib.request.Request(cfg['feed'].rstrip('/') + '/announce' + q, headers={'x-atlas-token': cfg['token']})
        with urllib.request.urlopen(req, timeout=60) as r: return json.load(r)
    after, fails = None, 0
    while True:
        try:
            if after is None: after = get('')['next']; log('listening for texts')
            r = get('?after=%d&wait=45' % after)
            after = r.get('next', after); fails = 0
            for line in r.get('lines', []):
                log('announcing'); say(line)
        except Exception as e:
            fails += 1
            if fails in (1, 10) or fails % 120 == 0: log('PC not reachable (%s); retrying' % e)
            after = None; time.sleep(min(30, 2 * fails))

if __name__ == '__main__':
    main()
