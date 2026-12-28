import sys, asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True,
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1440, "height": 900})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        await pg.goto("file://" + sys.argv[1] + "?still")
        t = await pg.evaluate("""() => new Promise(res => { const t0 = performance.now(); const tick = () => window.__secondBrain ? res(performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart) : requestAnimationFrame(tick); tick(); })""")
        print("DOMContentLoaded ms:", t)
        # how long the app's own setup took (layout + text index), measured from navigation start
        setup = await pg.evaluate("performance.now()")
        print("page time at first check ms:", round(setup))
        await pg.wait_for_timeout(4000)
        await pg.screenshot(path=sys.argv[2])
        # search across 2,000 notes
        dt = await pg.evaluate("""() => { const i = document.getElementById('palette-input'); document.getElementById('search-open').click(); const t0 = performance.now(); i.value = 'photon lens'; i.dispatchEvent(new Event('input')); return performance.now() - t0; }""")
        print("search + render ms:", round(dt, 1), "| results:", await pg.locator("#palette-count").text_content())
        print("stats:", await pg.evaluate("JSON.stringify(window.__secondBrain.universe.stats)"))
        print("errors:", errs or "none")
        await b.close()
asyncio.run(main())
