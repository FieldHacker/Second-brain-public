"""A stand-in for Ollama's HTTP API, for testing: /api/tags, /api/chat (streaming or not), /api/embed
(real embeddings from WordLlama, 256 dimensions, loaded on first use) and /api/pull. Chat answers a hub's
"Where it stands", a chat summary (GIST/DECIDED/OPEN), search keywords (from the question and, for a
follow-up, the earlier ones) or a question from numbered sources. Logs each request's model and options."""
import json, re, sys, time, threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
wl = None
def embedder():
    global wl
    if wl is None:
        from wordllama import WordLlama
        wl = WordLlama.load()
    return wl
COMMON = set('about after again also because before being could does doing from have here into just like make more most much need only other over same should some such than that their them then there these they thing this those through very want what when where which while will with would your yours'.split())
MODELS = ['qwen3:14b', 'qwen3:8b', 'llama3:8b', 'qwen2.5-coder:14b']
EMBED = {'nomic-embed-text:latest'} if '--with-embed' in sys.argv else set()
LOG = open('/tmp/mock_ollama.log', 'a')
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send_json(self, obj, code=200):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path == '/api/tags': return self.send_json({'models': [{'name': m, 'model': m} for m in MODELS + sorted(EMBED)]})
        self.send_json({'error': 'not found'}, 404)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        msgs_ = body.get('messages') or []
        LOG.write(json.dumps({'path': self.path, 'model': body.get('model'), 'think': body.get('think', 'unset'), 'options': body.get('options'), 'n': len(body.get('input') or msgs_),
            'kind': ('summary' if msgs_ and 'GIST:' in msgs_[0].get('content', '') else 'keywords' if msgs_ and 'search keywords' in msgs_[0].get('content', '') else 'chat' if msgs_ else ''),
            'last': (msgs_[-1].get('content', '')[-160:] if msgs_ else '')}) + '\n'); LOG.flush()
        if self.path == '/api/embed':
            if body.get('model') not in EMBED and body.get('model', '') + ':latest' not in EMBED: return self.send_json({'error': f"model \"{body.get('model')}\" not found, try pulling it first"}, 404)
            inputs = body['input'] if isinstance(body['input'], list) else [body['input']]
            vecs = embedder().embed(inputs, norm=True)
            return self.send_json({'model': body['model'], 'embeddings': [[round(float(x), 6) for x in v] for v in vecs]})
        if self.path == '/api/pull':
            EMBED.add(body['model'] if ':' in body['model'] else body['model'] + ':latest')
            if body.get('stream') is False: return self.send_json({'status': 'success'})
            self.send_response(200); self.send_header('Content-Type', 'application/x-ndjson'); self.end_headers()
            for st in ({'status': 'pulling manifest'}, {'status': 'downloading', 'total': 100, 'completed': 50}, {'status': 'success'}):
                self.wfile.write((json.dumps(st) + '\n').encode()); self.wfile.flush()
            return
        if self.path != '/api/chat': return self.send_json({'error': 'not found'}, 404)
        if body.get('model') not in MODELS: return self.send_json({'error': f"model '{body.get('model')}' not found"}, 404)
        msgs = body['messages']; system = msgs[0]['content'] if msgs[0]['role'] == 'system' else ''
        user = msgs[-1]['content']
        if 'Where it stands' in system:
            titles = re.findall(r'^- \[\[(.+?)\]\] \(', user, re.M)
            answer = ("## Where it stands\n\nYou kept working on this through the latest chats; " + (f"the newest is [[{titles[-1]}]]" if titles else "nothing new") + ". " + "Detail sentence. " * 12 +
                      "\n\n- **Decided.** Stick with the current plan, as settled in " + (f"[[{titles[0]}]]" if titles else "the chats") + ".\n- **Open.** One question remains, per [[A chat that does not exist]].")
        elif 'GIST:' in system:
            title = (re.search(r'^Title: (.+)$', user, re.M) or [None, 'this'])[1]
            prompts = re.findall(r'^- (.+)$', user.split('The chat:')[0].split('The note:')[0], re.M)
            first = prompts[0][:70] if prompts else f'how to go on with {title}'
            last = prompts[-1][:70] if prompts else f'what comes after {title}'
            answer = (f"GIST: Worked through {title}, from the first question to a plan for what comes next.\n"
                      f"DECIDED:\n- Settled the approach for {title.lower()}\n- Answered: {first}\n"
                      f"OPEN:\n- Still to check: {last}\n" + ("- Order the replacement parts\n" if len(title) % 2 else "- none\n"))
        elif 'search keywords' in system:
            # like a model would: the distinctive words of the question and, for a follow-up, of the earlier ones
            words = [w for w in re.findall(r"[A-Za-z][A-Za-z'-]{4,}", user) if w.lower() not in COMMON and w.lower() not in ('earlier', 'conversation', 'question')]
            answer = ', '.join(dict.fromkeys(w.lower() for w in words[-6:])) or 'notes'
        else:
            srcs = re.findall(r'^\[(\d+)\] (.+)$', user, re.M)
            answer = '<think>planning</think>' if 'qwen3' in body['model'] and body.get('think') is not False else ''
            earlier = [m['content'] for m in msgs[1:-1] if m['role'] == 'user']
            if earlier: answer += f"Going on from \"{earlier[-1][:40]}\": "
            if srcs:
                answer += f"From your notes: **{srcs[0][1][:40]}** covers it [1]."
                if len(srcs) > 1: answer += f" It also comes up in {srcs[1][1][:30]} [2]."
                answer += "\n\n- First point from the sources [1]\n- A claim with no source [9]"
            else: answer += "The sources don't answer that."
        if body.get('stream') is False:
            return self.send_json({'model': body['model'], 'message': {'role': 'assistant', 'content': answer}, 'done': True})
        self.send_response(200); self.send_header('Content-Type', 'application/x-ndjson'); self.end_headers()
        for k in range(0, len(answer), 7):
            line = json.dumps({'model': body['model'], 'message': {'role': 'assistant', 'content': answer[k:k + 7]}, 'done': False}) + '\n'
            # split one line across two writes now and then, as a real stream can
            self.wfile.write(line[:5].encode()); self.wfile.flush(); time.sleep(0.005); self.wfile.write(line[5:].encode()); self.wfile.flush()
        self.wfile.write((json.dumps({'model': body['model'], 'message': {'role': 'assistant', 'content': ''}, 'done': True}) + '\n').encode())
ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 11434), H).serve_forever()
