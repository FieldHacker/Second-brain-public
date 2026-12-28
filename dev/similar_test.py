import sys, asyncio, time
from urllib.parse import quote
from playwright.async_api import async_playwright
async def until(pg, fn, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        if await pg.evaluate(fn): return True
        await asyncio.sleep(0.05)
    raise TimeoutError(fn)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1440, "height": 900}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        await pg.goto("file://" + quote(sys.argv[1]) + "?still")
        await until(pg, "() => !!(window.__secondBrain && window.__secondBrain.universe)", 120)
        # open the note with the most "also in" sections
        i = await pg.evaluate("() => { const g = JSON.parse(document.getElementById('graph').textContent); let best = 0, at = 0; g.nodes.forEach((n, i) => { const c = (n.ss || []).length; if (c > best && n.words < 6000) { best = c; at = i; } }); return at; }")
        await pg.evaluate(f"() => window.__secondBrain.open({i})"); await pg.wait_for_timeout(1500)
        info = await pg.evaluate("""() => ({ title: document.getElementById('r-title').textContent, also: [...document.querySelectorAll('#r-body p.also')].map(p => p.textContent.slice(0, 120)),
          similar: [...document.querySelectorAll('#r-similar .link-item')].map(a => a.textContent.slice(0, 50)), simHead: document.querySelector('#r-similar h3')?.textContent })""")
        print('note:', info['title']); print('also-in lines:', len(info['also']))
        for a in info['also'][:4]: print('   ', a)
        print('similar section:', info['simHead'], info['similar'])
        await pg.evaluate("() => document.querySelector('#r-body p.also')?.scrollIntoView({block: 'center'})"); await pg.wait_for_timeout(400)
        await pg.screenshot(path=sys.argv[2])
        if info['also']:
            await pg.click('#r-body p.also .also-link >> nth=0'); await pg.wait_for_timeout(1500)
            print('followed to:', await pg.evaluate("() => [document.getElementById('r-title').textContent.slice(0, 50), document.querySelector('#r-body .flash')?.textContent?.slice(0, 50) || 'opening']"))
        print('errors:', errs or 'none')
        await b.close()
asyncio.run(main())
