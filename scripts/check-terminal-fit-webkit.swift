// Checks in real WebKit (what the app's window is) that a terminal shows the whole of its last column: at several
// window widths, alone, split, big and as a tab of its own. It fills each terminal with lines exactly as long as its columns and compares where
// the last character ends with where xterm cuts the row and where the pane ends.
//
//   cd app && npx vite --port 5291 --strictPort      (in another terminal)
//   xcrun swift scripts/check-terminal-fit-webkit.swift [http://127.0.0.1:5291 [one width]]
//
// The page is the development preview (a scripted terminal; nothing runs), in a WKWebView in an off-screen window. It
// needs a logged-in Mac session, so it isn't part of `npm test`.

import AppKit
import WebKit

let base = CommandLine.arguments.dropFirst().first ?? "http://127.0.0.1:5291"
let scenes = [
  "?preview=threads&tab=terminal", "?preview=threads&tab=terminal&terminals=split", "?preview=threads&tab=terminal&terminals=big",
  "?preview=threads&pages=one", "?preview=threads&pages=split"]
let widths = CommandLine.arguments.count > 2 ? [Int(CommandLine.arguments[2])!] : [1024, 1100, 1180, 1280, 1337, 1440, 1720, 2200]

let measure = """
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
for (let tries = 0; tries < 60 && !document.querySelector(".vix-terminal .xterm-rows > div"); tries++) await wait(100);
await wait(1800);
// The page's own copy of the module (the dev server adds a query to one that changed).
const loaded = performance.getEntriesByType("resource").find((entry) => entry.name.includes("/src/terminal/live.ts"));
const { terminalSessions } = await import(loaded.name);
// The preview echoes what is typed: a line longer than any width, so every full row ends in the last column.
for (let n = 1; n <= 3; n++) terminalSessions.write("00000000-0000-4000-8000-" + String(n).padStart(12, "0"), "W".repeat(900));
await wait(500);
const out = [];
for (const box of document.querySelectorAll(".vix-terminal")) {
  const rows = box.querySelector(".xterm-rows");
  let worst = null;
  for (const row of rows.children) {
    if (!/W{8}$/.test(row.textContent)) continue;
    const range = document.createRange();
    range.selectNodeContents(row);
    const text = range.getBoundingClientRect().right;
    const cut = Math.min(row.getBoundingClientRect().right, box.getBoundingClientRect().right);
    const over = text - cut;
    if (!worst || over > worst.over) worst = { over, cols: row.textContent.length, pane: Math.round(box.getBoundingClientRect().width) };
  }
  out.push(worst);
}
if (out.some((row) => !row)) return JSON.stringify([document.visibilityState + " " + document.querySelector(".xterm-rows")?.textContent.slice(0, 80)]);
return JSON.stringify(out);
"""

final class Page: NSObject, WKNavigationDelegate {
  var loaded: CheckedContinuation<Void, Never>?
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded?.resume(); loaded = nil }
}

@MainActor func run() async -> Int32 {
  var failures = 0
  for scene in scenes {
    for width in widths {
      let window = NSWindow(contentRect: NSRect(x: -9000, y: -9000, width: width, height: 800), styleMask: .borderless, backing: .buffered, defer: false)
      let view = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: 800))
      let page = Page()
      view.navigationDelegate = page
      window.contentView = view
      // Off screen WebKit would stop drawing (nil is NO): xterm draws in animation frames.
      let occlusion = Selector(("_setWindowOcclusionDetectionEnabled:"))
      if view.responds(to: occlusion) { view.perform(occlusion, with: nil) }
      window.orderBack(nil)
      await withCheckedContinuation { done in page.loaded = done; view.load(URLRequest(url: URL(string: base + "/" + scene)!)) }
      let answer = try? await view.callAsyncJavaScript(measure, contentWorld: .page) as? String
      let found = (answer.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [Any]) ?? []
      if found.isEmpty { failures += 1; print("FAIL \(scene) \(width): no terminal") }
      for item in found {
        guard let row = item as? [String: Double], let over = row["over"], let cols = row["cols"], let pane = row["pane"] else {
          failures += 1; print("FAIL \(scene) \(width): no full line (\(item))"); continue
        }
        let good = over <= 0
        if !good { failures += 1 }
        print("\(good ? "ok  " : "FAIL") \(scene) window \(width), pane \(Int(pane)) px, \(Int(cols)) columns: last character ends \(String(format: "%.1f", abs(over))) px \(good ? "inside" : "past") the edge")
      }
      window.orderOut(nil)
    }
  }
  print(failures == 0 ? "The last column is whole at every width." : "\(failures) problems.")
  return failures == 0 ? 0 : 1
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
Task { @MainActor in exit(await run()) }
app.run()
