import sys, asyncio, time
async def until(pg, fn, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        if await pg.evaluate(fn): return True
        await asyncio.sleep(0.05)
    raise TimeoutError(fn)
from urllib.parse import quote
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1440, "height": 900}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        await pg.goto("file://" + quote(sys.argv[1]) + "?still")
        await pg.wait_for_function("window.__secondBrain && window.__secondBrain.universe", timeout=120000)
        for q in sys.argv[3:]:
            await pg.click('#search-open'); t0 = time.time()
            await pg.fill('#palette-input', q)
            await until(pg, "() => !document.getElementById('palette-results').textContent.includes('Searching inside notes')")
            dt = time.time() - t0
            rows = await pg.evaluate("""() => [...document.querySelectorAll('#palette-results li')].map(li => li.classList.contains('palette-section') ? '## ' + li.textContent : (li.querySelector('.result-title, .title')?.textContent || li.textContent).slice(0, 60) + ' | ' + (li.querySelector('.result-meta, .meta')?.textContent || '').slice(0, 70)).slice(0, 14)""")
            print(f'\n"{q}" ({dt*1000:.0f} ms incl. debounce) — {await pg.locator("#palette-count").text_content()}')
            for r in rows: print('  ', r)
            await pg.keyboard.press('Escape')
        # click the first passage of the last query and check the jump
        await pg.click('#search-open'); await pg.fill('#palette-input', sys.argv[3])
        await until(pg, "() => !document.getElementById('palette-results').textContent.includes('Searching inside notes')")
        first = pg.locator('#palette-results li.palette-section:has-text("Passages") ~ li.result').first
        meta = await first.locator('.result-meta, .meta').text_content()
        await first.click(); await pg.wait_for_timeout(1500)
        landed = await pg.evaluate("() => { const h = document.querySelector('#r-body .flash'); return h ? h.textContent.slice(0, 70) : 'no flashed heading'; }")
        print('\nclicked passage', meta[:60], '-> landed on', landed)
        await pg.screenshot(path=sys.argv[2])
        print('errors:', errs or 'none')
        await b.close()
asyncio.run(main())
