// Shows in real AppKit and WebKit what src-tauri/src/browser.rs relies on for an agent's page, which no window ever shows:
// a page in a window nobody can see goes on drawing (animations, pictures, clicks), also while the main window draws it
// smaller (src-tauri/src/browser_tabs.rs), at the size it has. It also shows why each step is there: in a window that
// isn't ordered in, the page stops. And that WebKit says at once when a page can't be had, and what the look at a finished
// app says of pages built in several ways.
//
//   xcrun swift scripts/check-agent-page-webkit.swift
//
// It needs a logged-in Mac session, so it isn't part of `cargo test` or `npm test`. It never comes forward, takes no key and
// moves no pointer. What it doesn't cover: Tauri, the Rust itself, and how it feels by hand.

import AppKit
import WebKit

NSApplication.shared.setActivationPolicy(.prohibited)

var failed = 0
func check(_ what: String, _ passed: Bool) {
  print("\(passed ? "ok  " : "FAIL") \(what)")
  if !passed { failed += 1 }
}

/// Runs the main loop until `done`, for at most five seconds.
@discardableResult func wait(_ seconds: Double = 5, _ done: () -> Bool = { false }) -> Bool {
  let end = Date().addingTimeInterval(seconds)
  while !done() && Date() < end { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02)) }
  return done()
}

func run(_ view: WKWebView, _ script: String) -> Any? {
  var answer: Any?
  var done = false
  view.evaluateJavaScript(script) { value, _ in answer = value; done = true }
  wait { done }
  return answer
}

/// The color in the middle of the page's picture.
func color(_ view: WKWebView) -> NSColor? {
  var image: NSImage?
  var done = false
  view.takeSnapshot(with: nil) { taken, _ in image = taken; done = true }
  wait { done }
  guard let data = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) else { return nil }
  return bitmap.colorAt(x: bitmap.pixelsWide / 2, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.deviceRGB)
}

let page = """
<style>@keyframes move{to{transform:translateX(1000px)}} #a{animation:move 100s linear;width:9px;height:9px}
body{margin:0;background:#0a0}</style><div id=a></div><button id=b onclick="document.body.style.background='#00a'">b</button>
<script>window.frames_=0;(function f(){frames_++;requestAnimationFrame(f)})()</script>
"""

/// How many frames and how far the animation went in a second.
func moves(_ view: WKWebView) -> (frames: Int, points: Double) {
  let ask = "[frames_, new DOMMatrix(getComputedStyle(a).transform).m41]"
  let before = run(view, ask) as? [Double] ?? [0, 0]
  wait(1)
  let after = run(view, ask) as? [Double] ?? [0, 0]
  return (Int(after[0] - before[0]), after[1] - before[1])
}
func size(_ view: WKWebView) -> [Int] { run(view, "[innerWidth, innerHeight]") as? [Int] ?? [] }

func window(_ width: CGFloat, _ height: CGFloat) -> NSWindow {
  let frame = NSRect(x: 60, y: 60, width: width, height: height)
  let window = NSWindow(contentRect: frame, styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.alphaValue = 0
  window.ignoresMouseEvents = true
  return window
}

let own = window(1200, 820)
let configuration = WKWebViewConfiguration()
configuration.preferences.inactiveSchedulingPolicy = .none
let view = WKWebView(frame: own.contentView!.bounds, configuration: configuration)
view.autoresizingMask = [.width, .height]
own.contentView!.addSubview(view)
view.loadHTMLString(page, baseURL: nil)
wait { !view.isLoading }
wait(0.5)
check("a window that isn't ordered in draws nothing", moves(view).frames == 0)

// What `macos::unseen` and `macos::draw` do.
let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
check("WebKit still has the setting for a covered window", view.responds(to: occlusion))
if view.responds(to: occlusion) {
  typealias Set = @convention(c) (AnyObject, Selector, Bool) -> Void
  unsafeBitCast(view.method(for: occlusion), to: Set.self)(view, occlusion, false)
}
own.isExcludedFromWindowsMenu = true
own.canHide = false
own.tabbingMode = .disallowed
own.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
own.orderBack(nil)
wait(0.5)
var now = moves(view)
check("ordered in and unseen, its frames and animations run", now.frames > 20 && now.points > 5)
check("its picture shows the page", (color(view)?.greenComponent ?? 0) > 0.5)
_ = run(view, "b.click()")
wait(0.3)
check("a click changes it, and the next picture", (color(view)?.blueComponent ?? 0) > 0.5)

// What `browser_tabs.rs` does with a lane's page: whole and smaller in the main window's Browser view.
let main = window(1000, 700)
main.orderBack(nil)
let before = size(view)
let zoom = 400.0 / 1200.0
main.contentView!.addSubview(view)
view.autoresizingMask = [.minYMargin]
view.pageZoom = zoom
view.frame = NSRect(x: 500, y: 100, width: 400, height: 820 * zoom)
wait(0.5)
now = moves(view)
let placed = size(view)
check("drawn in the main window, it goes on", now.frames > 20 && now.points > 5)
check("and keeps its size: \(before) \(placed)", zip(before, placed).allSatisfy { abs($0 - $1) <= 1 } && placed.count == 2)
main.orderOut(nil)
wait(0.5)
check("in a hidden main window it stops, so an agent's call takes it home first", moves(view).frames == 0)
own.contentView!.addSubview(view)
view.pageZoom = 1
view.frame = own.contentView!.bounds
view.autoresizingMask = [.width, .height]
wait(0.5)
check("back in its own window it goes on", moves(view).frames > 20 && size(view) == before)

// The look at a finished app (`browser_look.js`), as Rust runs it: whether a page shows anything, however it's built.
let origin = "http://127.0.0.1:41000"
let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../src-tauri/src")
let look = try String(contentsOf: sources.appendingPathComponent("browser_look.js"), encoding: .utf8)
let agent = try String(contentsOf: sources.appendingPathComponent("browser_page.js"), encoding: .utf8)
// Kept as Rust keeps it (`own_world`), or the script forgets its refs between calls.
let world = WKContentWorld.world(name: "VixCodeBrowser")
func open(_ html: String) {
  view.loadHTMLString("<!doctype html>" + html, baseURL: URL(string: "\(origin)/")!)
  wait { !view.isLoading }
}
func call(_ script: String, _ arguments: [String: String]) -> String? {
  var answer: String?
  var done = false
  view.callAsyncJavaScript(script, arguments: arguments, in: nil, in: world) { result in
    if case .success(let value) = result { answer = value as? String }
    done = true
  }
  wait { done }
  return answer
}
func shows(_ html: String) -> String? {
  open(html)
  return call(look, ["origin": origin])
}
let element = { (inside: String) in
  "<my-app></my-app><script>customElements.define('my-app',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML=`\(inside)`}})</script>"
}
for (what, html) in [
  ("words", "<h1>Hello</h1>"),
  ("words over an empty body", "<style>body{margin:0}main{position:absolute;inset:0;display:grid;place-items:center}</style><main><p>12:04</p></main>"),
  ("a layout fixed to the window", "<style>body{margin:0}div{position:fixed;inset:0}</style><div><p>Inbox</p></div>"),
  ("words in a component", element("<h1>Hello</h1>")),
  ("words right in a component", element("Hello")),
  ("a component's colored box", element("<style>:host{display:block}main{background:#0a0;height:200px}</style><main></main>")),
  ("a component's field", element("<style>:host{position:fixed;inset:0}</style><input>")),
  ("words given to a component", "<my-card>Hello</my-card>" + element("").replacingOccurrences(of: "<my-app></my-app>", with: "").replacingOccurrences(of: "my-app", with: "my-card").replacingOccurrences(of: "=``", with: "=`<slot></slot>`")),
  ("a picture", "<canvas width=300 height=200></canvas>"),
] { check("a page shows \(what)", shows(html) == "shown") }
for (what, html) in [
  ("nothing", ""),
  ("an app that never drew itself", "<noscript>You need JavaScript.</noscript><div id=root></div><script>document.title='x'</script>"),
  ("a component that never drew itself", element("<style>h1{color:red}</style><main></main>")),
  ("words nobody can see", "<p style='visibility:hidden'>Hello</p><p style='opacity:0;position:absolute'>Hello</p><p hidden>Hello</p>"),
  ("words that weren't given a place", "<my-card>Hello</my-card>" + element("<main></main>").replacingOccurrences(of: "<my-app></my-app>", with: "").replacingOccurrences(of: "my-app", with: "my-card")),
] { check("a page is blank with \(what)", shows(html) == "blank") }

// A page's file chooser (`browser_files.rs`): the agent's script clicks no chooser itself, but the page's own Upload button
// opens one, whether its field is on the page, comes a moment later or never is on it. WebKit asks the page's delegate each
// time, and goes on when it's told that nothing was chosen.
final class Chooser: NSObject, WKUIDelegate {
  var asked = 0
  func webView(_: WKWebView, runOpenPanelWith _: WKOpenPanelParameters, initiatedByFrame _: WKFrameInfo, completionHandler done: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    asked += 1
    done(nil)
  }
}
let chooser = Chooser()
view.uiDelegate = chooser
func act(_ op: String, _ ref: String = "") -> String {
  var arguments = ["op": op, "origin": origin, "ref": ref]
  for name in ["text", "submit", "key", "direction", "amount", "option", "to"] { arguments[name] = "" }
  return call(agent, arguments) ?? ""
}
for (what, script) in [
  ("a hidden field", "f.click()"),
  ("a field of its own making", "Object.assign(document.createElement('input'),{type:'file'}).click()"),
  ("a field a moment later", "setTimeout(()=>f.click(),200)"),
] {
  chooser.asked = 0
  open("<input type=file id=f hidden><button onclick=\"\(script)\">Upload</button>")
  // The only thing there an agent can click.
  let page = act("snapshot")
  let ref = page.range(of: "\\be[0-9]+\\b", options: .regularExpression).map { String(page[$0]) } ?? ""
  let clicked = act("click", ref)
  wait(1) { chooser.asked > 0 }
  check("an agent's click on Upload with \(what) asks for the panel \(clicked.contains("error") ? clicked : "")", chooser.asked == 1)
  check("and the page goes on without a file", act("snapshot").contains("Upload"))
}
view.uiDelegate = nil

// What `watch_load` does: nothing answers at port 9.
view.load(URLRequest(url: URL(string: "http://127.0.0.1:9/")!))
check("a load has begun as soon as it's asked for", view.isLoading)
let asked = Date()
wait { !view.isLoading }
check("a refused one is over at once", !view.isLoading && Date().timeIntervalSince(asked) < 2)
check("the app never came forward and no window took the keyboard", !NSApp.isActive && !own.isKeyWindow && !main.isKeyWindow)

print(failed == 0 ? "All good." : "\(failed) failed.")
exit(failed == 0 ? 0 : 1)
