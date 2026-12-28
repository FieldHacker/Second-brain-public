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
        await pg.keyboard.press('i'); await pg.wait_for_timeout(600)
        info = await pg.evaluate("""() => { const c = document.querySelector('.card.activity'); if (!c) return 'no card';
          return { year: c.querySelector('.act-years b').textContent, cells: c.querySelectorAll('.act-cell[data-day]').length,
            levels: [0,1,2,3,4].map(l => c.querySelectorAll('.act-cell.l' + l).length), summary: c.querySelector('.act-summary').textContent,
            day: c.querySelector('.act-day-head').textContent, items: c.querySelectorAll('.act-day .link-item').length,
            months: [...c.querySelectorAll('.act-months span')].map(s => s.textContent).join(' '), prevDisabled: c.querySelector('.act-years button').disabled }; }""")
        print('calendar:', info)
        await pg.screenshot(path=sys.argv[2])
        # keyboard: move left a week from the selected day, then to the previous year
        await pg.focus('.act-cell.on'); await pg.keyboard.press('ArrowLeft'); await pg.keyboard.press('ArrowUp')
        print('after keys:', await pg.evaluate("() => document.querySelector('.act-day-head').textContent"), '| focused on:', await pg.evaluate("() => document.activeElement.getAttribute('aria-label')"))
        if await pg.evaluate("() => !document.querySelector('.act-years button').disabled"): await pg.click('.act-years button >> nth=0'); await pg.wait_for_timeout(200)
        print('prev year:', await pg.evaluate("() => [document.querySelector('.act-years b').textContent, document.querySelector('.act-summary').textContent, document.querySelector('.act-day-head').textContent]"))
        # pick the busiest day and open its first chat
        await pg.click('.act-busiest'); await pg.wait_for_timeout(200)
        first = await pg.evaluate("() => document.querySelector('.act-day .link-item')?.textContent")
        await pg.click('.act-day .link-item >> nth=0'); await pg.wait_for_timeout(1200)
        print('opened from calendar:', first[:60], '->', await pg.evaluate("() => [document.getElementById('insights').hidden, document.querySelector('#reader h1, #r-title')?.textContent?.slice(0,60)]"))
        print('errors:', errs or 'none')
        await b.close()
asyncio.run(main())
