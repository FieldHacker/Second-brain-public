"""Home, chat summaries and Ask as a conversation, end to end. Usage: chat_test.py URL OUTDIR [--file]
URL is the page through the launcher (http://127.0.0.1:PORT/, with --ollama pointing at mock_ollama.py and
--inbox at a folder of proposals) or, with --file, a file:// URL. Screenshots go to OUTDIR."""
import sys, asyncio, time, json, os
from urllib.parse import unquote
from playwright.async_api import async_playwright

async def until(pg, fn, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        if await pg.evaluate(fn): return True
        await asyncio.sleep(0.05)
    raise TimeoutError(fn)

LAST_VISIT = int(time.mktime(time.strptime('2026-11-20', '%Y-%m-%d')) * 1000)

async def main():
    url, out = sys.argv[1], sys.argv[2]
    as_file = '--file' in sys.argv
    os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        ctx = await b.new_context(viewport={"width": 1440, "height": 900})
        # a returning visitor: last here on 20 November
        await ctx.add_init_script(f"try {{ if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('second-brain:Sample:lastVisit', '{LAST_VISIT}'); sessionStorage.setItem('seeded', '1'); }} }} catch (e) {{}}")
        pg = await ctx.new_page(); errs, reqs = [], []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        pg.on("request", lambda r: reqs.append(r.url))
        await pg.goto(url + ('?still' if as_file else ''))
        await until(pg, "() => !!(window.__secondBrain && window.__secondBrain.universe)", 120)

        # ---- Home ----
        await until(pg, "() => !document.getElementById('home').hidden", 15)
        if not as_file: await until(pg, "() => !document.getElementById('home-inbox').hidden", 10)
        home = await pg.evaluate("""() => ({
          newHead: document.querySelector('#home-new h3').textContent, lead: document.querySelector('#home-new .home-lead')?.textContent,
          newItems: [...document.querySelectorAll('#home-new .home-item')].map(b => b.innerText.replace(/\\n+/g, ' | ').slice(0, 90)),
          openItems: [...document.querySelectorAll('#home-open .home-item')].map(b => b.innerText.replace(/\\n+/g, ' | ').slice(0, 90)),
          inbox: document.getElementById('home-inbox').hidden ? 'hidden' : document.querySelector('#home-inbox h3').textContent,
          inboxItems: [...document.querySelectorAll('#home-inbox summary')].map(s => s.innerText.replace(/\\n+/g, ' | ')),
          foot: document.getElementById('home-foot-text').textContent, pressed: document.getElementById('btn-home').getAttribute('aria-pressed'),
          panelOpen: document.body.classList.contains('reader-open') })""")
        print('home:', home['newHead'], '|', home['lead']); [print('   new:', x) for x in home['newItems'][:4]]
        [print('   open:', x) for x in home['openItems'][:4]]
        print('   inbox:', home['inbox'], home['inboxItems']); print('   foot:', home['foot'][:90], '| pressed', home['pressed'], '| panel class', home['panelOpen'])
        await pg.screenshot(path=f'{out}/1-home.png')

        # an open item opens its chat at the summary
        await pg.click('#home-open .home-item >> nth=0'); await pg.wait_for_timeout(900)
        rd = await pg.evaluate("""() => ({ title: document.getElementById('r-title').textContent, home: document.getElementById('home').hidden,
          summary: document.getElementById('r-summary').hidden ? 'none' : document.getElementById('r-summary').innerText.replace(/\\n+/g, ' | ').slice(0, 260) })""")
        print('opened from Home:', rd['title'], '| home hidden', rd['home']); print('   summary box:', rd['summary'])
        await pg.screenshot(path=f'{out}/2-reader-summary.png')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(400)
        print('after closing the note, Home is back:', await pg.evaluate("() => !document.getElementById('home').hidden"))
        await pg.keyboard.press('n'); await pg.wait_for_timeout(200)
        print('N closes Home:', await pg.evaluate("() => document.getElementById('home').hidden && !document.body.classList.contains('reader-open')"))
        await pg.keyboard.press('n'); await pg.wait_for_timeout(200)

        # search finds a summary as a passage
        await pg.click('#search-open'); await pg.fill('#palette-input', 'replacement parts'); await pg.wait_for_timeout(500)
        print('palette:', await pg.evaluate("() => [...document.querySelectorAll('#palette-results li.result')].slice(0, 3).map(li => li.innerText.replace(/\\n+/g, ' | ').slice(0, 80))"))
        await pg.keyboard.press('Escape')

        # ---- Ask, a conversation ----
        await pg.keyboard.press('a'); await until(pg, "() => !document.getElementById('ask').hidden")
        await pg.fill('#ask-input', 'What did I decide about the pump oil?'); await pg.keyboard.press('Enter')
        done = "() => { const t = [...document.querySelectorAll('.turn')].at(-1); const n = t?.querySelector('.turn-note')?.textContent || ''; return /Answered by|found\\.|No local model|Nothing|Stopped|\\.$/.test(n) && !/Finding/.test(n) && document.getElementById('ask-go').textContent === 'Ask'; }"
        await until(pg, done, 60)
        turn = lambda n: pg.evaluate(f"""() => {{ const t = document.querySelectorAll('.turn')[{n}]; return {{ q: t.querySelector('.turn-q').textContent,
          a: t.querySelector('.turn-a').textContent.slice(0, 200), cites: [...t.querySelectorAll('.cite')].map(c => c.textContent + (c.disabled ? '(off)' : '')).join(' '),
          src: t.querySelector('.turn-src summary').textContent, sources: [...t.querySelectorAll('.ask-source')].map(s => s.textContent.slice(0, 70)),
          note: t.querySelector('.turn-note').textContent }}; }}""")
        t0 = await turn(0)
        print('Q1:', t0['q']); print('   A:', t0['a']); print('   cites:', t0['cites'], '|', t0['src'], '|', t0['note'])
        for s in t0['sources'][:4]: print('     ', s)
        await pg.fill('#ask-input', 'Which oil, and when?'); await pg.keyboard.press('Enter')
        await until(pg, "() => document.querySelectorAll('.turn').length === 2")
        await until(pg, done, 60)
        t1 = await turn(1)
        print('Q2 (follow-up):', t1['a'][:150]); print('   ', t1['src'], '| first source:', (t1['sources'] or ['none'])[0])
        await pg.screenshot(path=f'{out}/3-conversation.png')
        gpt = await pg.evaluate("() => document.getElementById('ask-chatgpt').href")
        prompt = unquote(gpt.split('?q=')[1]) if '?q=' in gpt else ''
        print('continue in ChatGPT carries the conversation:', prompt.startswith('Our conversation so far:'), '| ends with the question:', prompt.endswith('Which oil, and when?'), '| chars', len(prompt))

        # a citation opens its source; the conversation is there when Ask opens again, and after a reload
        if t1['cites']:
            await pg.click('.turn >> nth=1 >> .cite >> nth=0'); await pg.wait_for_timeout(900)
            print('citation opened:', await pg.evaluate("() => [document.getElementById('ask').hidden, document.getElementById('r-title').textContent]"))
        await pg.keyboard.press('Escape'); await pg.keyboard.press('a'); await until(pg, "() => !document.getElementById('ask').hidden")
        print('kept on reopening:', await pg.evaluate("() => document.querySelectorAll('.turn').length"))
        await pg.reload(); await until(pg, "() => !!(window.__secondBrain && window.__secondBrain.universe)", 120)
        await pg.keyboard.press('a'); await until(pg, "() => !document.getElementById('ask').hidden")
        print('kept after a reload:', await pg.evaluate("() => [document.querySelectorAll('.turn').length, document.querySelector('.turn .cite') ? 'cites work' : 'no cites']"))

        # one arm only, and "what's still open"
        await pg.select_option('#ask-scope', 'arm:Builds')
        await pg.fill('#ask-input', 'What is still open?'); await pg.keyboard.press('Enter')
        await until(pg, "() => document.querySelectorAll('.turn').length === 3"); await until(pg, done, 60)
        t2 = await turn(2)
        print('Builds, still open:', t2['src'], '| scope line:', await pg.evaluate("() => [...document.querySelectorAll('.turn-scope')].map(e => e.textContent)"))
        for s in t2['sources'][:4]: print('     ', s)
        # this week, everything
        await pg.select_option('#ask-scope', 'all')
        await pg.fill('#ask-input', 'What did I work on this week?'); await pg.keyboard.press('Enter')
        await until(pg, "() => document.querySelectorAll('.turn').length === 4"); await until(pg, done, 60)
        t3 = await turn(3)
        print('this week:', t3['src'], '|', t3['note'][:80])
        for s in t3['sources'][:3]: print('     ', s)
        await pg.screenshot(path=f'{out}/4-scopes.png')
        # a new chat starts empty, with suggestions
        await pg.click('#ask-new'); await pg.wait_for_timeout(200)
        print('new chat:', await pg.evaluate("() => [document.querySelectorAll('.turn').length, [...document.querySelectorAll('#ask-log .chip')].map(c => c.textContent)]"))
        await pg.click('#ask-log .chip >> nth=1'); await until(pg, "() => document.querySelectorAll('.turn').length === 1"); await until(pg, done, 60)
        print('suggestion asked:', (await turn(0))['q'], '|', (await turn(0))['src'])
        await pg.keyboard.press('Escape')

        # a section's ask button scopes to that section
        await pg.evaluate("() => window.__secondBrain.open(window.__secondBrain.graph.nodes.findIndex(n => n.title === 'Argon purge cycles'))")
        await until(pg, "() => !!document.querySelector('#r-body h2 .h-ask')")
        await pg.evaluate("() => document.querySelector('#r-body h2 .h-ask').click()")
        await until(pg, "() => !document.getElementById('ask').hidden")
        print('section scope:', await pg.evaluate("() => document.getElementById('ask-scope').selectedOptions[0].textContent"))
        await pg.keyboard.press('Escape')

        # narrow screen
        await pg.set_viewport_size({"width": 420, "height": 860}); await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300)
        if await pg.evaluate("() => document.getElementById('home').hidden"): await pg.keyboard.press('n')
        await pg.wait_for_timeout(600); await pg.screenshot(path=f'{out}/5-phone-home.png')
        await pg.keyboard.press('a'); await pg.wait_for_timeout(400); await pg.screenshot(path=f'{out}/6-phone-ask.png')

        hosts = sorted({u.split('/')[2] for u in reqs if u.startswith('http')})
        print('hosts contacted:', hosts or 'none')
        print('errors:', errs or 'none')
        await b.close()

asyncio.run(main())
