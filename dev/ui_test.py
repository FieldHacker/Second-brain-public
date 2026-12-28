import sys, asyncio, json
from playwright.async_api import async_playwright
SRC = sys.argv[1]; OUT = sys.argv[2]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True,
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        ctx = await b.new_context(viewport={"width": 1440, "height": 900})
        pg = await ctx.new_page()
        logs, requests = [], []
        pg.on("console", lambda m: logs.append(f"[{m.type}] {m.text}") if m.type in ("error", "warning") and "GPU stall" not in m.text else None)
        pg.on("pageerror", lambda e: logs.append(f"[pageerror] {e}"))
        pg.on("request", lambda r: requests.append(r.url) if not r.url.startswith("file://") and not r.url.startswith("data:") else None)
        n = [0]
        async def shot(name):
            n[0] += 1
            await pg.screenshot(path=f"{OUT}-{n[0]:02d}-{name}.png")
        async def note_xy(title):
            return await pg.evaluate("""t => { const g = window.__secondBrain.graph; const i = g.nodes.findIndex(n => n.title === t); const s = window.__secondBrain.universe.noteScreen(i); return s ? [s.x, s.y] : null; }""", title)
        await pg.goto("file://" + SRC)
        await pg.wait_for_timeout(1500); await shot("intro")
        await pg.wait_for_timeout(6500); await shot("overview")
        # search
        await pg.keyboard.press("/"); await pg.wait_for_timeout(300)
        await pg.keyboard.type("argon"); await pg.wait_for_timeout(1500); await shot("search")
        await pg.keyboard.press("Enter"); await pg.wait_for_timeout(2600); await shot("reader")
        # follow a wikilink inside the note
        link = pg.locator("#r-body a[data-page]").first
        print("first wikilink:", await link.text_content())
        await link.click(); await pg.wait_for_timeout(2400); await shot("followed")
        # back
        await pg.keyboard.press("Alt+ArrowLeft"); await pg.wait_for_timeout(1500)
        print("after back:", await pg.locator("#r-title").text_content())
        # path: open Atlas, press P, click Glovebox star
        await pg.keyboard.press("Escape"); await pg.wait_for_timeout(300)
        await pg.keyboard.press("h"); await pg.wait_for_timeout(2000)
        xy = await note_xy("Atlas"); print("Atlas at", xy)
        await pg.mouse.click(*xy); await pg.wait_for_timeout(2200)
        print("opened:", await pg.locator("#r-title").text_content())
        await pg.keyboard.press("/"); await pg.keyboard.type("lab safety"); await pg.wait_for_timeout(500)
        await pg.keyboard.press("Shift+Enter")
        await pg.wait_for_timeout(2600); await shot("path")
        print("toast:", await pg.locator("#toast").text_content())
        await pg.keyboard.press("Escape"); await pg.keyboard.press("Escape"); await pg.wait_for_timeout(300)
        # timeline
        await pg.keyboard.press("t"); await pg.wait_for_timeout(500)
        box = await pg.locator("#tl-track").bounding_box()
        await pg.mouse.click(box["x"] + box["width"] * 0.45, box["y"] + box["height"] / 2); await pg.wait_for_timeout(1800); await shot("timeline")
        print("timeline:", await pg.locator("#tl-label").text_content())
        await pg.keyboard.press("t"); await pg.wait_for_timeout(300)
        # legend focus
        await pg.locator(".arm-btn", has_text="Lab").click(); await pg.wait_for_timeout(2200); await shot("arm-focus")
        await pg.keyboard.press("Escape"); await pg.wait_for_timeout(1500)
        # insights + help
        await pg.keyboard.press("i"); await pg.wait_for_timeout(600); await shot("insights")
        await pg.keyboard.press("Escape"); await pg.keyboard.press("?"); await pg.wait_for_timeout(500); await shot("help")
        await pg.keyboard.press("Escape")
        # close-up of the black hole
        await pg.evaluate("window.__secondBrain.universe.zoomBy(0.32)"); await pg.wait_for_timeout(1800); await shot("zoomed")
        print("stats:", await pg.evaluate("JSON.stringify(window.__secondBrain.universe.stats)"))
        print("network requests:", requests)
        print("\n".join(logs) or "no console errors")
        await b.close()
asyncio.run(main())
