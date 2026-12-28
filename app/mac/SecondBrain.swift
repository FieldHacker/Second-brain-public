// Second Brain for Mac: a menu bar app that keeps its own copy of the brain, synced from the PC over Tailscale,
// and shows it in its own window. The PC is the source (scripts/mac-sync.mjs, started by the Windows app): the copy
// here is read-only, and it works with no connection at all. Every 5 minutes, at wake and on "Sync now" it asks the
// PC what changed and fetches only that: the built page, the upcoming list and the notes (as Markdown, in
// ~/Second Brain). When the PC has a newer version of this app, it rebuilds itself with build.sh and restarts.
// Built on this Mac by build.sh with Apple's command line tools. Log: ~/Library/Logs/SecondBrain.log
//
//   SecondBrain                 the menu bar app (started at login by a LaunchAgent)
//   SecondBrain --sync-once     sync, print what changed, and exit (for tests); --server URL overrides config.json
import AppKit
import WebKit

let jobLabel = "com.example.secondbrain"
let fm = FileManager.default
let home = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SB_HOME"] ?? NSHomeDirectory(), isDirectory: true)
let support = home.appendingPathComponent("Library/Application Support/SecondBrain", isDirectory: true)
let notesDir = home.appendingPathComponent("Second Brain", isDirectory: true)
let pageFile = support.appendingPathComponent("page.html")
let upcomingFile = support.appendingPathComponent("upcoming.json")
let stateFile = support.appendingPathComponent("state.json")
let configFile = support.appendingPathComponent("config.json")
let logFile = home.appendingPathComponent("Library/Logs/SecondBrain.log")

func writeLog(_ message: String) {
  let line = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
  if CommandLine.arguments.contains("--sync-once") { FileHandle.standardError.write(line.data(using: .utf8)!) }
  try? fm.createDirectory(at: logFile.deletingLastPathComponent(), withIntermediateDirectories: true)
  if let h = try? FileHandle(forWritingTo: logFile) {
    h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close()
  } else { try? line.data(using: .utf8)!.write(to: logFile) }
}

// ---- what the PC says, and what this Mac already has ----
struct Stamp: Codable, Equatable { let s: Double; let t: Double }
struct NoteEntry: Codable { let p: String; let s: Double; let t: Double }
struct MacInfo: Codable { let hash: String }
struct Manifest: Codable { let notes: [NoteEntry]; let page: Stamp?; let upcoming: Stamp?; let mac: MacInfo? }
struct SyncState: Codable {
  var notes: [String: Stamp] = [:]
  var page: Stamp? = nil
  var upcoming: Stamp? = nil
  var syncedAt: Double? = nil     // ms since 1970, the last sync that reached the PC
}
struct Config: Codable { var server: String }
struct SyncResult { var page = false; var upcoming = false; var notes = 0; var removed = 0; var macHash: String? = nil }

func loadState() -> SyncState {
  guard let d = try? Data(contentsOf: stateFile), let s = try? JSONDecoder().decode(SyncState.self, from: d) else { return SyncState() }
  return s
}
func saveState(_ s: SyncState) { if let d = try? JSONEncoder().encode(s) { try? d.write(to: stateFile, options: .atomic) } }
func serverURL() -> String? {
  if let i = CommandLine.arguments.firstIndex(of: "--server"), i + 1 < CommandLine.arguments.count { return CommandLine.arguments[i + 1] }
  guard let d = try? Data(contentsOf: configFile), let c = try? JSONDecoder().decode(Config.self, from: d) else { return nil }
  return c.server
}

// A note's place in ~/Second Brain, or nil for a path that would leave it.
func noteURL(_ p: String) -> URL? {
  let parts = p.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
  if p.isEmpty || p.hasPrefix("/") || p.contains("\\") || parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." || $0.hasPrefix(".") }) { return nil }
  let url = parts.reduce(notesDir) { $0.appendingPathComponent($1) }
  return url.standardizedFileURL.path.hasPrefix(notesDir.standardizedFileURL.path + "/") ? url : nil
}

final class Syncer {
  let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 20
    c.timeoutIntervalForResource = 900
    c.waitsForConnectivity = false
    return URLSession(configuration: c)
  }()
  let base: String
  init(base: String) { self.base = base.hasSuffix("/") ? String(base.dropLast()) : base }

  func url(_ path: String) throws -> URL {
    guard let u = URL(string: base + path) else { throw NSError(domain: "SecondBrain", code: 1, userInfo: [NSLocalizedDescriptionKey: "bad server address \(base)"]) }
    return u
  }
  func get(_ path: String) async throws -> Data {
    let (data, response) = try await session.data(from: try url(path))
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      throw NSError(domain: "SecondBrain", code: (response as? HTTPURLResponse)?.statusCode ?? 0,
                    userInfo: [NSLocalizedDescriptionKey: "the PC answered \((response as? HTTPURLResponse)?.statusCode ?? 0) for \(path)"])
    }
    return data
  }
  // into place in one step, so an open window never reads half a file
  func fetch(_ path: String, to dest: URL, modified: Double? = nil) async throws {
    let data = try await get(path)
    try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: dest, options: .atomic)
    if let t = modified { try? fm.setAttributes([.modificationDate: Date(timeIntervalSince1970: t / 1000)], ofItemAtPath: dest.path) }
  }
  static let pathChars: CharacterSet = { var c = CharacterSet.alphanumerics; c.insert(charactersIn: "-._~/"); return c }()

  func syncOnce() async throws -> SyncResult {
    try fm.createDirectory(at: support, withIntermediateDirectories: true)
    try fm.createDirectory(at: notesDir, withIntermediateDirectories: true)
    let manifest = try JSONDecoder().decode(Manifest.self, from: try await get("/manifest"))
    var state = loadState(), result = SyncResult()
    result.macHash = manifest.mac?.hash
    if let p = manifest.page, state.page != p || !fm.fileExists(atPath: pageFile.path) {
      try await fetch("/page", to: pageFile); state.page = p; result.page = true
    }
    if let u = manifest.upcoming, state.upcoming != u || !fm.fileExists(atPath: upcomingFile.path) {
      try await fetch("/upcoming", to: upcomingFile); state.upcoming = u; result.upcoming = true
    }
    saveState(state)
    // notes: only the new and changed ones, eight at a time; progress is kept, so a long first sync can resume
    let todo = manifest.notes.filter { n in
      guard let dest = noteURL(n.p) else { return false }
      return state.notes[n.p] != Stamp(s: n.s, t: n.t) || !fm.fileExists(atPath: dest.path)
    }
    var start = 0
    while start < todo.count {
      let batch = Array(todo[start..<min(start + 8, todo.count)])
      let fetched = try await withThrowingTaskGroup(of: NoteEntry.self, returning: [NoteEntry].self) { group in
        for n in batch {
          group.addTask {
            let path = n.p.addingPercentEncoding(withAllowedCharacters: Syncer.pathChars) ?? ""
            try await self.fetch("/note?path=\(path)", to: noteURL(n.p)!, modified: n.t)
            return n
          }
        }
        var out: [NoteEntry] = []
        for try await n in group { out.append(n) }
        return out
      }
      for n in fetched { state.notes[n.p] = Stamp(s: n.s, t: n.t) }
      result.notes += fetched.count
      start += batch.count
      if start % 200 < 8 { saveState(state) }
    }
    // notes gone from the PC go from here too (this copy follows the PC)
    let wanted = Set(manifest.notes.map { $0.p })
    for p in state.notes.keys where !wanted.contains(p) {
      if let u = noteURL(p) { try? fm.removeItem(at: u); pruneEmpty(u.deletingLastPathComponent()) }
      state.notes.removeValue(forKey: p); result.removed += 1
    }
    state.syncedAt = Date().timeIntervalSince1970 * 1000
    saveState(state)
    return result
  }
  func pruneEmpty(_ dir: URL) {
    var d = dir.standardizedFileURL
    while d.path.hasPrefix(notesDir.standardizedFileURL.path + "/"), (try? fm.contentsOfDirectory(atPath: d.path))?.isEmpty == true {
      try? fm.removeItem(at: d); d = d.deletingLastPathComponent()
    }
  }
  // the app's newer files, for build.sh
  func fetchApp(into dir: URL) async throws {
    try? fm.removeItem(at: dir)
    for f in ["SecondBrain.swift", "build.sh", "icon.png"] { try await fetch("/app/\(f)", to: dir.appendingPathComponent(f)) }
  }
}

// ---- --sync-once: no window, for tests and the terminal ----
if CommandLine.arguments.contains("--sync-once") {
  guard let server = serverURL() else { writeLog("no server: run the installer, or pass --server http://<PC>:8767"); exit(2) }
  let done = DispatchSemaphore(value: 0)
  var code: Int32 = 0
  Task {
    do {
      let r = try await Syncer(base: server).syncOnce()
      print("synced: page \(r.page ? "updated" : "same"), upcoming \(r.upcoming ? "updated" : "same"), \(r.notes) notes fetched, \(r.removed) removed, app \(r.macHash ?? "-")")
    } catch { writeLog("sync failed: \(error.localizedDescription)"); code = 1 }
    done.signal()
  }
  done.wait()
  exit(code)
}

// ---- the menu bar app ----
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate, WKScriptMessageHandler {
  var statusItem: NSStatusItem!
  var window: NSWindow?
  var web: WKWebView?
  var loadedStamp: Stamp?
  var syncing = false, updating = false, pendingReload = false
  var lastError: String?
  var timer: Timer?
  let statusLine = NSMenuItem(title: "Not synced yet", action: nil, keyEquivalent: "")
  let builtHash = Bundle.main.object(forInfoDictionaryKey: "SBSourceHash") as? String ?? ""

  func applicationDidFinishLaunching(_ note: Notification) {
    // one copy at a time: a second one hands over to the first
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? jobLabel)
      .filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
    if let first = others.first { first.activate(options: []); NSApp.terminate(nil); return }
    try? fm.createDirectory(at: support, withIntermediateDirectories: true)
    NSApp.setActivationPolicy(.accessory)
    NSApp.mainMenu = mainMenu()
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    statusItem.button?.image = menuBarImage()
    statusItem.button?.toolTip = "Second Brain"
    let menu = NSMenu()
    menu.delegate = self
    menu.addItem(item("Open Second Brain", #selector(openWindow), "o"))
    menu.addItem(.separator())
    statusLine.isEnabled = false
    menu.addItem(statusLine)
    menu.addItem(item("Sync now", #selector(syncNow), "s"))
    menu.addItem(item("Show notes in Finder", #selector(showNotes), ""))
    menu.addItem(item("Show log", #selector(showLog), ""))
    menu.addItem(.separator())
    menu.addItem(item("Quit Second Brain", #selector(quit), "q"))
    statusItem.menu = menu
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(syncNow), name: NSWorkspace.didWakeNotification, object: nil)
    timer = Timer.scheduledTimer(withTimeInterval: 300, repeats: true) { [weak self] _ in self?.sync() }
    writeLog("started (build \(builtHash.isEmpty ? "-" : builtHash))")
    sync()
    if CommandLine.arguments.contains("--window") || !fm.fileExists(atPath: pageFile.path) { openWindow() }
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { openWindow(); return true }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  func menuWillOpen(_ menu: NSMenu) { refreshStatus() }

  func item(_ title: String, _ action: Selector, _ key: String) -> NSMenuItem {
    let i = NSMenuItem(title: title, action: action, keyEquivalent: key); i.target = self; return i
  }
  // Edit and Window menus, so copy, paste, select all, close and reload work in the window
  func mainMenu() -> NSMenu {
    let bar = NSMenu()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "Hide Second Brain", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(withTitle: "Quit Second Brain", action: #selector(quit), keyEquivalent: "q").target = self
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    let win = NSMenu(title: "Window")
    win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    win.addItem(item("Reload", #selector(reloadPage), "r"))
    win.addItem(item("Sync now", #selector(syncNow), "s"))
    for (title, menu) in [("Second Brain", appMenu), ("Edit", edit), ("Window", win)] {
      let top = NSMenuItem(title: title, action: nil, keyEquivalent: ""); top.submenu = menu; bar.addItem(top)
    }
    return bar
  }
  // the black hole, as a template image so it follows the menu bar's colour
  func menuBarImage() -> NSImage {
    let img = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
      NSColor.black.set()
      NSBezierPath(ovalIn: NSRect(x: 5.4, y: 5.4, width: 7.2, height: 7.2)).fill()
      let disk = NSBezierPath(ovalIn: NSRect(x: 1.2, y: 6.8, width: 15.6, height: 4.4))
      NSGraphicsContext.current?.compositingOperation = .clear
      disk.lineWidth = 3.2; disk.stroke()
      NSGraphicsContext.current?.compositingOperation = .sourceOver
      disk.lineWidth = 1.3; disk.stroke()
      let arc = NSBezierPath()
      arc.appendArc(withCenter: NSPoint(x: 9, y: 9.4), radius: 6.2, startAngle: 20, endAngle: 160)
      arc.lineWidth = 1.2; arc.stroke()
      return true
    }
    img.isTemplate = true
    return img
  }

  // ---- syncing ----
  @objc func syncNow() { sync(manual: true) }
  func sync(manual: Bool = false) {
    if syncing { return }
    guard let server = serverURL() else { lastError = "No PC address: run the installer again"; refreshStatus(); return }
    syncing = true; refreshStatus()
    Task { @MainActor in
      do {
        let r = try await Syncer(base: server).syncOnce()
        lastError = nil
        if r.page || r.upcoming || r.notes > 0 || r.removed > 0 {
          writeLog("synced: page \(r.page ? "updated" : "same"), upcoming \(r.upcoming ? "updated" : "same"), \(r.notes) notes in, \(r.removed) out")
        }
        if r.page || r.upcoming { pageUpdated() }
        if let h = r.macHash, !h.isEmpty, !builtHash.isEmpty, h != builtHash { updateApp(server: server, hash: h) }
      } catch {
        lastError = "Can't reach your PC (\(error.localizedDescription))"
        writeLog("sync failed: \(error.localizedDescription)")
      }
      syncing = false
      refreshStatus()
      if loadedStamp == nil, window != nil { loadPage() }
      if manual && lastError != nil { notify(lastError!) }
    }
  }
  func refreshStatus() {
    let at = loadState().syncedAt
    var text = syncing ? "Syncing with your PC…" : at.map { "Synced \(ago($0))" } ?? "Not synced yet"
    if !syncing, lastError != nil { text = at.map { "Offline · last synced \(ago($0))" } ?? "Can't reach your PC yet" }
    statusLine.title = text
    statusLine.toolTip = lastError
  }
  func ago(_ ms: Double) -> String {
    let min = Int((Date().timeIntervalSince1970 * 1000 - ms) / 60000)
    return min < 1 ? "just now" : min < 60 ? "\(min) min ago" : min < 36 * 60 ? "\(min / 60) h ago" : "\(min / 1440) days ago"
  }
  func notify(_ text: String) {
    let alert = NSAlert(); alert.messageText = "Second Brain"; alert.informativeText = text
    NSApp.activate(ignoringOtherApps: true); alert.runModal()
  }

  // ---- the window ----
  @objc func openWindow() {
    if window == nil {
      let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      w.title = "Second Brain"
      w.titlebarAppearsTransparent = true
      w.appearance = NSAppearance(named: .darkAqua)
      w.backgroundColor = NSColor(red: 0.01, green: 0.015, blue: 0.045, alpha: 1)
      w.isReleasedWhenClosed = false
      w.minSize = NSSize(width: 720, height: 480)
      w.center()
      w.setFrameAutosaveName("SecondBrainWindow")
      w.delegate = self
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .default()
      if #available(macOS 12.3, *) { config.preferences.isElementFullscreenEnabled = true }
      config.userContentController.add(self, name: "secondBrain")
      let view = WKWebView(frame: w.contentLayoutRect, configuration: config)
      view.autoresizingMask = [.width, .height]
      if #available(macOS 12.0, *) { view.underPageBackgroundColor = w.backgroundColor }
      w.contentView = view
      window = w; web = view
      loadPage()
    } else if loadedStamp != loadState().page || pendingReload {
      loadPage()
    }
    NSApp.setActivationPolicy(.regular)   // in the Dock and Cmd-Tab while the window is open
    window?.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }
  // closing the window frees the page (and its memory); the menu bar icon stays
  func windowWillClose(_ notification: Notification) {
    web?.configuration.userContentController.removeScriptMessageHandler(forName: "secondBrain")
    web?.removeFromSuperview(); web = nil
    window?.delegate = nil; window = nil
    NSApp.setActivationPolicy(.accessory)
  }
  func windowDidResignKey(_ notification: Notification) { if pendingReload { loadPage() } }

  @objc func reloadPage() { loadPage() }
  func loadPage() {
    guard let web = web else { return }
    pendingReload = false
    let ucc = web.configuration.userContentController
    ucc.removeAllUserScripts()
    // the page reads these: where this copy came from, the latest upcoming list, and links that open in the browser
    var js = "window.SB_APP = { platform: 'mac', syncedAt: \(Int(loadState().syncedAt ?? 0)) };\n"
    if let d = try? Data(contentsOf: upcomingFile), (try? JSONSerialization.jsonObject(with: d)) != nil, let text = String(data: d, encoding: .utf8) {
      js += "window.SB_UPCOMING = \(text);\n"
    }
    js += """
    (() => {
      const post = msg => window.webkit.messageHandlers.secondBrain.postMessage(msg);
      const outside = href => /^(https?:|mailto:)/i.test(href || '');
      window.open = url => { if (outside(String(url))) post({ open: String(url) }); return null; };
      document.addEventListener('click', e => {
        const a = e.target.closest && e.target.closest('a[href]');
        if (a && outside(a.getAttribute('href'))) { e.preventDefault(); post({ open: a.href }); }
      }, true);
    })();
    """
    ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    if fm.fileExists(atPath: pageFile.path) {
      loadedStamp = loadState().page
      web.loadFileURL(pageFile, allowingReadAccessTo: support)
      if CommandLine.arguments.contains("--check-page") {   // for tests: what the page shows once it has started
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in
          self?.web?.evaluateJavaScript("""
            JSON.stringify({ notes: window.__secondBrain ? window.__secondBrain.graph.nodes.length : -1,
              webgl: window.__secondBrain ? Boolean(window.__secondBrain.universe.webgl) : null, view: document.body.dataset.view,
              upcoming: window.SB_UPCOMING ? window.SB_UPCOMING.items.length : 0, rail: document.querySelectorAll('.rail-btn').length })
            """) { result, error in writeLog("page check: \(result ?? error?.localizedDescription ?? "-")") }
        }
      }
    } else {
      loadedStamp = nil
      web.loadHTMLString(placeholder(), baseURL: nil)
    }
  }
  func placeholder() -> String {
    let why = lastError.map { "<p>\($0.replacingOccurrences(of: "<", with: "&lt;"))</p><p>Check that your PC is on and that Tailscale is connected on both. This window fills in by itself once it can reach the PC.</p>" }
      ?? "<p>Fetching your brain from your PC. The first time takes a minute or two.</p>"
    return "<!doctype html><meta charset=utf-8><body style=\"margin:0;height:100vh;display:grid;place-items:center;background:#03040b;color:#e9eef8;font:15px -apple-system,system-ui\"><div style=\"max-width:460px;text-align:center\"><h2 style=\"font-weight:650\">Second Brain</h2>\(why)</div></body>"
  }
  // a new page from the PC: load it now unless you're using the window, then offer a reload
  func pageUpdated() {
    guard let w = window, w.isVisible else { return }
    if loadedStamp == nil || !w.isKeyWindow { loadPage(); return }
    pendingReload = true
    web?.evaluateJavaScript("""
      (() => { if (document.getElementById('sb-mac-reload')) return; const b = document.createElement('div'); b.id = 'sb-mac-reload';
      b.textContent = 'Your brain was updated from your PC. Click to reload.';
      b.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:99999;padding:8px 16px;border-radius:8px;background:#ffb04a;color:#111;font:14px system-ui;cursor:pointer;box-shadow:0 2px 12px #0008';
      b.onclick = () => window.webkit.messageHandlers.secondBrain.postMessage({ reload: true }); document.body.appendChild(b); })();
      """, completionHandler: nil)
  }
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any] else { return }
    if body["reload"] != nil { loadPage(); return }
    if let s = body["open"] as? String, let url = URL(string: s), ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") {
      NSWorkspace.shared.open(url)
    }
  }

  // ---- menu actions ----
  @objc func showNotes() { try? fm.createDirectory(at: notesDir, withIntermediateDirectories: true); NSWorkspace.shared.open(notesDir) }
  @objc func showLog() { NSWorkspace.shared.open(logFile) }
  @objc func quit() { NSApp.terminate(nil) }

  // ---- updates: the PC has a newer version of this app, so build it here and restart into it ----
  func updateApp(server: String, hash: String) {
    if updating { return }
    updating = true
    let src = support.appendingPathComponent("update", isDirectory: true)
    let bundle = Bundle.main.bundleURL
    Task { @MainActor in
      do {
        try await Syncer(base: server).fetchApp(into: src)
        writeLog("building the new version \(hash)")
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/bash")
        p.arguments = [src.appendingPathComponent("build.sh").path, src.path, bundle.path, hash]
        if let h = try? FileHandle(forWritingTo: logFile) { h.seekToEndOfFile(); p.standardOutput = h; p.standardError = h }
        p.terminationHandler = { proc in
          DispatchQueue.main.async {
            if proc.terminationStatus == 0 { self.restart() }
            else { writeLog("the new version didn't build; staying on \(self.builtHash)"); self.updating = false }
          }
        }
        try p.run()
      } catch { writeLog("update failed: \(error.localizedDescription)"); updating = false }
    }
  }
  func restart() {
    writeLog("restarting into the new version")
    let job = "gui/\(getuid())/\(jobLabel)"
    let p = Process()
    if ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == jobLabel {
      // started at login: launchd stops this copy and starts the new one
      p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
      p.arguments = ["kickstart", "-k", job]
      try? p.run()
    } else {
      // started by hand: step aside first, then the login job starts the new one
      p.executableURL = URL(fileURLWithPath: "/bin/sh")
      p.arguments = ["-c", "sleep 2; /bin/launchctl kickstart \(job) || /usr/bin/open \"$0\"", Bundle.main.bundleURL.path]
      try? p.run()
      NSApp.terminate(nil)
    }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
