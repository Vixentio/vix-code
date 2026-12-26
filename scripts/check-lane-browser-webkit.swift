// Runs the lane browser's agent script (src-tauri/src/browser_page.js) in real WebKit, the way browser.rs does: the
// same file, the same content world name ("VixCodeBrowser"), every argument always given as a string, the main
// frame. It checks what the agent sees across calls: snapshot, click, type and scroll by ref, a page-wide scroll and a
// key, and that refs are dropped by a new snapshot, a removed element, a new address in the same document, a reload
// and a navigation. Part 3 is a form made with the app's own React (node_modules, so `npm ci` first): choosing in a
// controlled <select>, hover, dragging, a rich text field, checked and disabled states, and the page's width.
//
//   xcrun swift scripts/check-lane-browser-webkit.swift [--verbose]
//
// What it covers: the script and WebKit's content worlds, in a WKWebView in an off-screen borderless window (nothing
// shows; it needs a logged-in Mac session, so it isn't part of `cargo test` or `npm test`). Pages come from an
// in-process `vixcheck:` scheme, not a dev server. What it doesn't cover: Tauri's windows, the Rust that picks the tab
// and checks arguments, the engine and the agent. It reads browser.rs to make sure Rust still keeps one world object,
// which is what part 2 runs as.
//
// Part 1 is a control: a world made for each call and then released (what browser.rs did before 2026-12-20). WebKit
// forgets a named world once its last WKContentWorld is released, so the next call gets a new world with an empty
// global and the snapshot's refs are gone: clicking e1 right after a snapshot answers "stale". If part 1 ever passes,
// WebKit changed; part 2 is what matters.

import AppKit
import WebKit

let verbose = CommandLine.arguments.contains("--verbose")
let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let pageScript = try! String(contentsOf: root.appendingPathComponent("src-tauri/src/browser_page.js"), encoding: .utf8)
let rust = try! String(contentsOf: root.appendingPathComponent("src-tauri/src/browser.rs"), encoding: .utf8)
let worldName = "VixCodeBrowser"

// MARK: Pages

/// React from node_modules, its CommonJS files behind a small `require` (no bundler, no network).
let react: String = {
  let modules = [("react", "react/cjs/react.production.js"), ("scheduler", "scheduler/cjs/scheduler.production.js"),
                 ("react-dom", "react-dom/cjs/react-dom.production.js"), ("react-dom/client", "react-dom/cjs/react-dom-client.production.js")]
  var script = "const modules = {}, loaded = {}; const require = (name) => { if (!loaded[name]) { const module = { exports: {} }; "
    + "loaded[name] = module; modules[name](module, module.exports, require); } return loaded[name].exports; };\n"
  for (name, path) in modules {
    guard let code = try? String(contentsOf: root.appendingPathComponent("node_modules/\(path)"), encoding: .utf8) else {
      print("Part 3 needs node_modules/\(path): run npm ci first."); exit(1)
    }
    script += "modules[\"\(name)\"] = (module, exports, require) => {\n\(code)\n};\n"
  }
  return script
}()

let form = """
  const React = require("react"), h = React.createElement;
  const seen = { changes: 0, inputs: 0, dropped: [], hovers: 0 };
  function Form() {
    const [plan, setPlan] = React.useState("free"), [locked] = React.useState("a"), [tip, setTip] = React.useState(false);
    const [agree, setAgree] = React.useState(false), [cards, setCards] = React.useState(["One", "Two", "Three"]);
    const [x, setX] = React.useState(0), from = React.useRef(null);
    window.readings = () => JSON.stringify({ ...seen, plan, locked: document.getElementById("locked").value, agree, cards, x,
      note: document.getElementById("note").textContent, month: document.getElementById("month").value, width: innerWidth });
    return h("form", null,
      h("h2", null, "Choose a plan"),
      h("label", { htmlFor: "plan" }, "Plan"),
      h("select", { id: "plan", value: plan, onInput: () => { seen.inputs += 1; }, onChange: (event) => { seen.changes += 1; setPlan(event.target.value); } },
        h("option", { value: "free" }, "Free"), h("option", { value: "pro" }, "Pro, monthly"),
        h("optgroup", { label: "Later", disabled: true }, h("option", { value: "max" }, "Max"))),
      h("select", { id: "locked", "aria-label": "Locked", value: locked, onChange: () => {} }, h("option", { value: "a" }, "A"), h("option", { value: "b" }, "B")),
      h("select", { id: "month", "aria-label": "Card expiry month", autoComplete: "cc-exp-month", defaultValue: "01" }, h("option", null, "01"), h("option", null, "02")),
      h("select", { "aria-label": "Off", disabled: true }, h("option", null, "Nothing")),
      h("select", { "aria-label": "Long" }, Array.from({ length: 100 }, (_, n) => h("option", { key: n, value: n }, `Row ${n}`))),
      h("input", { type: "checkbox", "aria-label": "Agree", checked: agree, onChange: (event) => setAgree(event.target.checked) }),
      h("button", { type: "button", "aria-label": "Help", onMouseEnter: () => { seen.hovers += 1; setTip(true); }, onMouseLeave: () => setTip(false) }, "?"),
      tip && h("p", { role: "tooltip" }, "Billed each month"),
      h("button", { type: "button", disabled: true }, "Pay"),
      h("div", { id: "note", contentEditable: true, suppressContentEditableWarning: true, "aria-label": "Note" }, "Old words"),
      h("div", null, cards.map((card) => h("button", { key: card, type: "button", draggable: true,
        onDragStart: (event) => { from.current = card; event.dataTransfer.setData("text/plain", card); },
        onDragOver: (event) => event.preventDefault(),
        onDrop: (event) => { event.preventDefault(); const moved = event.dataTransfer.getData("text/plain"); seen.dropped.push(moved);
          setCards((all) => { const rest = all.filter((each) => each !== moved); rest.splice(all.indexOf(card), 0, moved); return rest; }); } }, card))),
      h("div", { style: { position: "relative", height: 40 } },
        h("button", { type: "button", "aria-label": "Handle", style: { position: "absolute", left: x }, onPointerDown: (event) => {
          const start = event.clientX - x;
          const move = (at) => setX(Math.round(at.clientX - start)), up = () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); };
          document.addEventListener("pointermove", move); document.addEventListener("pointerup", up); } }, "|"),
        h("button", { type: "button", "aria-label": "End", style: { position: "absolute", left: 300 } }, "end")));
  }
  require("react-dom/client").createRoot(document.getElementById("root")).render(h(Form));
  """

let pages: [String: String] = [
  "/react": "<!doctype html><html><head><title>React</title></head><body><div id=\"root\"></div><script>\(react)\n\(form)</script></body></html>",
  "/": """
  <!doctype html><html><head><title>One</title></head><body>
  <h1>Counter</h1>
  <button id="count">Clicked 0 times</button>
  <input id="name" placeholder="Your name">
  <button id="push">Change address</button>
  <a id="next" href="/two">Next page</a>
  <button id="remove">Remove me</button>
  <div style="height: 3000px"></div>
  <button id="far">Far away</button>
  <script>
    let clicks = 0, inputs = 0;
    const count = document.getElementById("count");
    count.addEventListener("click", () => { clicks++; count.textContent = `Clicked ${clicks} times`; });
    document.getElementById("name").addEventListener("input", () => { inputs++; });
    document.getElementById("push").addEventListener("click", () => history.pushState({}, "", "/elsewhere"));
    window.readings = () => JSON.stringify({ clicks, inputs, name: document.getElementById("name").value, y: Math.round(scrollY),
      focused: document.activeElement && document.activeElement.id });
  </script>
  </body></html>
  """,
  "/two": """
  <!doctype html><html><head><title>Two</title></head><body><h1>Second page</h1><button>Only here</button></body></html>
  """,
]

final class Pages: NSObject, WKURLSchemeHandler {
  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    let path = task.request.url?.path ?? "/"
    let body = (pages[path.isEmpty ? "/" : path] ?? pages["/"]!).data(using: .utf8)!
    task.didReceive(URLResponse(url: task.request.url!, mimeType: "text/html", expectedContentLength: body.count, textEncodingName: "utf-8"))
    task.didReceive(body)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

// MARK: WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
configuration.setURLSchemeHandler(Pages(), forURLScheme: "vixcheck")
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1000, height: 700), configuration: configuration)
let window = NSWindow(contentRect: NSRect(x: -4000, y: -4000, width: 1000, height: 700), styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web
window.orderBack(nil)

/// The world part 2 keeps for the run, as browser.rs keeps one for the app's life.
var keptWorld: WKContentWorld?
var keepWorld = false

@MainActor func world() -> WKContentWorld {
  if keepWorld {
    if keptWorld == nil { keptWorld = WKContentWorld.world(name: worldName) }
    return keptWorld!
  }
  return WKContentWorld.world(name: worldName)
}

@MainActor func run(_ body: String, _ arguments: [String: Any], in world: WKContentWorld) async -> String {
  do {
    let result = try await web.callAsyncJavaScript(body, arguments: arguments, in: nil, contentWorld: world)
    return (result as? String) ?? "null"
  } catch {
    return "{\"error\":\"script: \(error.localizedDescription)\"}"
  }
}

/// One of the agent's calls, with every argument given, as `page_op` does.
@MainActor func op(_ name: String, _ fill: [String: String] = [:]) async -> [String: Any] {
  var arguments: [String: Any] = [:]
  for key in ["op", "ref", "text", "submit", "key", "direction", "amount", "option", "to"] { arguments[key] = "" }
  arguments["op"] = name
  // The page itself, as Rust checks just before; a check below gives another to stand for a page that moved.
  arguments["origin"] = await run("return new URL(document.URL).origin;", [:], in: .page)
  for (key, value) in fill { arguments[key] = value }
  if verbose { print("    probe before \(name): \(await probe())") }
  let raw = await run(pageScript, arguments, in: world())
  if verbose { print("    \(name) \(fill) -> \(raw.prefix(300))") }
  return (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] ?? ["error": "not JSON: \(raw)"]
}

/// What the agent's world holds between calls: whether its state survived and still names this document.
@MainActor func probe() async -> String {
  let body = """
  const state = globalThis.vixCodeBrowser;
  return JSON.stringify({ state: typeof state, refs: state ? state.refs.size : null,
    sameDocument: state && state.page ? state.page.document === document : null });
  """
  return await run(body, [:], in: world())
}

/// The page's own readings, from the page's world.
@MainActor func readings() async -> [String: Any] {
  let raw = await run("return window.readings ? window.readings() : '{}';", [:], in: .page)
  return (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] ?? [:]
}

@MainActor func load(_ path: String) async {
  web.load(URLRequest(url: URL(string: "vixcheck://app\(path)")!))
  await settle()
}

@MainActor func settle() async {
  try? await Task.sleep(nanoseconds: 150_000_000)
  for _ in 0..<100 where web.isLoading { try? await Task.sleep(nanoseconds: 50_000_000) }
  try? await Task.sleep(nanoseconds: 150_000_000)
}

/// The ref the snapshot gave the line that contains `words`.
func ref(in snapshot: [String: Any], _ words: String) -> String? {
  let text = snapshot["text"] as? String ?? ""
  guard let line = text.split(separator: "\n").first(where: { $0.contains(words) }),
        let range = line.range(of: #"\[ref=(e\d+)\]"#, options: .regularExpression) else { return nil }
  return String(line[range].dropFirst(5).dropLast())
}

// MARK: Checks

var failures = 0
func check(_ ok: Bool, _ what: String, _ detail: @autoclosure () -> String = "") {
  print("  \(ok ? "ok  " : "FAIL") \(what)\(ok ? "" : ": \(detail())")")
  if !ok { failures += 1 }
}
func stale(_ answer: [String: Any]) -> Bool { answer["error"] as? String == "stale" }
func ok(_ answer: [String: Any]) -> Bool { answer["ok"] as? Bool == true }

@MainActor func perCallWorld() async -> Bool {
  print("Part 1 (control): a world made for each call, then released")
  keepWorld = false
  await load("/")
  let snapshot = await op("snapshot")
  guard let count = ref(in: snapshot, "Clicked 0 times") else { print("  no ref in \(snapshot)"); return false }
  let state = await probe()
  let click = await op("click", ["ref": count])
  print("  the next call's world holds: \(state)")
  print("  click \(count) right after the snapshot answers: \(click)")
  return stale(click)
}

@MainActor func keptWorldChecks() async {
  print("Part 2: one world kept between calls (browser.rs since 2026-12-20)")
  check(rust.contains("World::Own => own_world(),") && rust.contains("static OWN_WORLD: Retained<AnyObject>"),
        "browser.rs runs the agent's script in one world object kept for the app's life")
  keepWorld = true
  await load("/")

  var snapshot = await op("snapshot")
  let count = ref(in: snapshot, "Clicked 0 times"), name = ref(in: snapshot, "Your name"), far = ref(in: snapshot, "Far away")
  check(count != nil && name != nil && far != nil, "the snapshot gives the button, the field and the far button refs", "\(snapshot)")
  guard let count, let name, let far else { return }
  let state = await probe()
  var page: [String: Any] = [:]
  check(state.contains("\"state\":\"object\"") && state.contains("\"sameDocument\":true"),
        "the world still holds the snapshot's refs for this document on the next call", state)

  check(ok(await op("click", ["ref": count])), "click \(count)")
  check(ok(await op("click", ["ref": count])), "click \(count) again")
  page = await readings()
  check(page["clicks"] as? Int == 2, "the page counted 2 clicks", "\(page)")
  snapshot = await op("snapshot")
  check((snapshot["text"] as? String ?? "").contains("Clicked 2 times"), "a new snapshot reads Clicked 2 times", "\(snapshot)")

  let field = ref(in: snapshot, "Your name") ?? name
  check(ok(await op("type", ["ref": field, "text": "Ada"])), "type into \(field)")
  page = await readings()
  check(page["name"] as? String == "Ada" && (page["inputs"] as? Int ?? 0) >= 1 && page["focused"] as? String == "name",
        "the field holds Ada, saw an input event and has focus", "\(page)")
  check((await op("snapshot"))["text"].map { "\($0)".contains("[value=\"Ada\"]") } == true, "the snapshot reads the typed value")

  let farRef = ref(in: await op("snapshot"), "Far away") ?? far
  check(ok(await op("scroll", ["ref": farRef])), "scroll to \(farRef)")
  page = await readings()
  check((page["y"] as? Int ?? 0) > 1000, "the page scrolled to the far button", "\(page)")
  check(ok(await op("scroll", ["direction": "up", "amount": "10"])), "a page-wide scroll up")
  page = await readings()
  check(page["y"] as? Int == 0, "the page is back at the top", "\(page)")
  check(ok(await op("press", ["key": "Tab"])), "press Tab")

  // A new snapshot replaces the refs: the old list is gone, the new one works.
  snapshot = await op("snapshot")
  if let again = ref(in: snapshot, "Clicked 2 times") {
    check(ok(await op("click", ["ref": again])), "a ref from the newest snapshot clicks")
    page = await readings()
    check(page["clicks"] as? Int == 3, "the page counted 3 clicks", "\(page)")
  } else { check(false, "the newest snapshot has the button", "\(snapshot)") }

  // An element taken off the page reads as stale.
  if let remove = ref(in: snapshot, "Remove me") {
    _ = await run("document.getElementById('remove').remove();", [:], in: .page)
    check(stale(await op("click", ["ref": remove])), "a removed element's ref is stale")
  } else { check(false, "the snapshot has the Remove me button", "\(snapshot)") }

  // A new address in the same document (history.pushState) drops the refs.
  snapshot = await op("snapshot")
  if let push = ref(in: snapshot, "Change address"), let button = ref(in: snapshot, "Clicked 3 times") {
    check(ok(await op("click", ["ref": push])), "click Change address (pushState)")
    check(web.url?.path == "/elsewhere", "the address is /elsewhere", "\(String(describing: web.url))")
    check(stale(await op("click", ["ref": button])), "refs from before the new address are stale")
  } else { check(false, "the snapshot has the pushState and counter buttons", "\(snapshot)") }

  // A reload is a new document.
  await load("/")
  snapshot = await op("snapshot")
  let beforeReload = ref(in: snapshot, "Clicked 0 times")
  web.reload()
  await settle()
  check(beforeReload.map { _ in true } ?? false, "a fresh page gives the counter a ref", "\(snapshot)")
  if let beforeReload { check(stale(await op("click", ["ref": beforeReload])), "refs from before a reload are stale") }

  // A navigation by the agent's own click is a new document: the old refs are stale, the new page's work.
  snapshot = await op("snapshot")
  if let next = ref(in: snapshot, "Next page"), let button = ref(in: snapshot, "Clicked 0 times") {
    check(ok(await op("click", ["ref": next])), "click Next page")
    await settle()
    check(web.url?.path == "/two", "the tab is on /two", "\(String(describing: web.url))")
    check(stale(await op("click", ["ref": button])), "refs from the page before the navigation are stale")
    check(await op("snapshot", ["origin": "https://other.example"])["error"] as? String == "moved", "a page other than the checked one isn't read")
    let two = await op("snapshot")
    if let only = ref(in: two, "Only here") { check(ok(await op("click", ["ref": only])), "the new page's ref clicks") }
    else { check(false, "the new page's snapshot has its button", "\(two)") }
  } else { check(false, "the snapshot has the link and the counter", "\(snapshot)") }
}

/// The snapshot's lines from the one that contains `words`, as many as asked.
func lines(_ snapshot: [String: Any], _ words: String, _ count: Int = 1) -> String {
  let all = (snapshot["text"] as? String ?? "").split(separator: "\n").map(String.init)
  guard let at = all.firstIndex(where: { $0.contains(words) }) else { return "" }
  return all[at..<min(all.count, at + count)].joined(separator: "\n")
}

@MainActor func reactChecks() async {
  print("\nPart 3: a React form (the actions of 21 December 2026)")
  keepWorld = true
  await load("/react")
  var snapshot = await op("snapshot")
  check(lines(snapshot, "heading").contains("\"Choose a plan\" [level=2]"), "the snapshot names the heading", "\(snapshot)")
  let plan = lines(snapshot, "combobox \"Plan\"", 4)
  check(plan.contains("- option \"Free\" [value=\"free\"] [selected]") && plan.contains("- option \"Pro, monthly\" [value=\"pro\"]\n")
        && plan.contains("- option \"Max\" [value=\"max\"] [disabled]"), "the list shows its options, the chosen one and the ones turned off", plan)
  check(lines(snapshot, "combobox \"Long\"", 42).contains("more options not listed"), "a long list says how many options it leaves out")
  check(lines(snapshot, "\"Agree\"").contains("[not checked]") && lines(snapshot, "\"Pay\"").contains("[disabled]")
        && lines(snapshot, "\"Off\"").contains("[disabled]"), "unchecked and disabled states show", "\(snapshot)")
  let month = lines(snapshot, "Card expiry month", 2)
  check(month.contains("[secret field") && !month.contains("01"), "a card's expiry list is a secret field: no value, no options", month)

  guard let planRef = ref(in: snapshot, "combobox \"Plan\""), let locked = ref(in: snapshot, "\"Locked\""), let monthRef = ref(in: snapshot, "Card expiry month"),
        let off = ref(in: snapshot, "\"Off\""), let agree = ref(in: snapshot, "\"Agree\""), let help = ref(in: snapshot, "\"Help\""),
        let note = ref(in: snapshot, "\"Note\""), let one = ref(in: snapshot, "\"One\""), let three = ref(in: snapshot, "\"Three\""),
        let handle = ref(in: snapshot, "\"Handle\""), let end = ref(in: snapshot, "\"End\"") else { check(false, "every control has a ref", "\(snapshot)"); return }

  check(ok(await op("select", ["ref": planRef, "option": "Pro, monthly"])), "choose by label")
  var page = await readings()
  check(page["plan"] as? String == "pro" && page["changes"] as? Int == 1 && page["inputs"] as? Int == 1, "React saw one input and one change and kept the choice", "\(page)")
  check(lines(await op("snapshot"), "combobox \"Plan\"", 3).contains("\"Pro, monthly\" [value=\"pro\"] [selected]"), "a new snapshot shows it selected")
  _ = await op("select", ["ref": planRef, "option": "free"])
  page = await readings()
  check(page["plan"] as? String == "free", "choose by value", "\(page)")
  check(await op("select", ["ref": planRef, "option": "Max"])["error"] as? String == "disabled", "an option that's off can't be chosen")
  check(await op("select", ["ref": planRef, "option": "Gold"])["error"] as? String == "noOption", "an option that isn't there is refused")
  check(await op("select", ["ref": off, "option": "Nothing"])["error"] as? String == "disabled", "a list that's off is refused")
  check(await op("select", ["ref": monthRef, "option": "02"])["error"] as? String == "secret", "a payment list is refused")
  check(await op("select", ["ref": agree, "option": "on"])["error"] as? String == "notSelect", "select on something else says so")
  check(await op("click", ["ref": planRef])["error"] as? String == "useSelect", "clicking a list points to select")
  _ = await op("select", ["ref": locked, "option": "B"])
  page = await readings()
  check(page["locked"] as? String == "a" && page["month"] as? String == "01", "a list React holds on one value goes back, as with a person", "\(page)")

  _ = await op("click", ["ref": agree])
  check(lines(await op("snapshot"), "\"Agree\"").contains("[checked]"), "the checkbox reads checked after a click")

  check(ok(await op("hover", ["ref": help])), "hover the help button")
  check((await op("snapshot"))["text"].map { "\($0)".contains("Billed each month") } == true, "its tooltip (onMouseEnter) opened")
  _ = await op("hover", ["ref": agree])
  page = await readings()
  check((await op("snapshot"))["text"].map { !"\($0)".contains("Billed each month") } == true && page["hovers"] as? Int == 1, "moving away closes it (onMouseLeave)", "\(page)")

  check(ok(await op("type", ["ref": note, "text": "New words", "submit": "false"])), "type into a rich text field")
  page = await readings()
  check(page["note"] as? String == "New words", "it holds the new words", "\(page)")

  check(ok(await op("drag", ["ref": three, "to": one])), "drag a card onto another (the browser's drag events)")
  page = await readings()
  check(page["cards"] as? [String] == ["Three", "One", "Two"] && page["dropped"] as? [String] == ["Three"], "the card moved", "\(page)")
  check(await op("drag", ["ref": three, "to": agree])["error"] as? String == "noDrop", "a place that takes no drop says so")
  check(ok(await op("drag", ["ref": handle, "to": end])), "drag a handle (pointer events)")
  page = await readings()
  check((page["x"] as? Int ?? 0) > 250, "the handle followed the pointer", "\(page)")

  // The page's width is the window's (browser.rs sets the window; this sets the view the same way).
  for (width, name) in [(390.0, "phone"), (820.0, "tablet"), (1280.0, "desktop")] {
    window.setContentSize(NSSize(width: width, height: 780))
    try? await Task.sleep(nanoseconds: 300_000_000)
    let seen = await op("viewport")
    page = await readings()
    check(seen["width"] as? Double == width && page["width"] as? Double == width, "the page is \(Int(width)) wide (\(name))", "\(seen)")
  }
  snapshot = await op("snapshot")
  check(ref(in: snapshot, "combobox \"Plan\"") != nil, "the snapshot still reads the page at that size")

  // How far it scrolls sideways at a phone's width, and because of what. A box that scrolls by itself and what the page cuts
  // off at its edge are no reason.
  window.setContentSize(NSSize(width: 390, height: 780))
  let body = "document.body.innerHTML = `<a href='/budget'>Budget</a><a href='#top'>Top</a><a href='/#/guests'>Guests</a><a href='https://example.com/'>Out</a><a href='/list.csv' download>List</a>"
  for (what, html, by, widest) in [
    ("a page that fits", "<p>Hello</p>", 0, ""),
    ("a table wider than the page", "<main><table class='budget wide'><tr><td style='padding:0'><div style='width:583px'>Total</div></td></tr></table></main>", -1, "table.budget"),
    ("a table in a box that scrolls by itself", "<div style='overflow-x:auto'><table><tr><td><div style='width:583px'>Total</div></td></tr></table></div>", 0, ""),
    ("a decoration the page cuts off", "<style>body{overflow-x:hidden}</style><div style='position:absolute;left:300px;width:400px;height:9px'></div>", 0, ""),
  ] {
    _ = try? await web.evaluateJavaScript(body + html + "`; document.body.style.margin = '0'")
    try? await Task.sleep(nanoseconds: 300_000_000)
    let seen = await op("viewport")
    let sideways = seen["sideways"] as? Int ?? -9
    check((by < 0 ? (190...215).contains(sideways) : sideways == by) && seen["widest"] as? String == widest, "\(what) at a phone's width", "\(seen)")
    let linked = (seen["pages"] as? [String] ?? []).map { $0.replacingOccurrences(of: "vixcheck://app", with: "") }
    check(linked.contains("/budget") && linked.contains("/#/guests") && linked.count == 3 && !linked.contains { $0.contains("top") }, "it links to the app's own pages", "\(linked)")
  }
}

Task { @MainActor in
  let controlFailed = await perCallWorld()
  print(controlFailed ? "  as expected: refs don't survive a released world\n"
                      : "  NOTE: refs survived a released world; WebKit's behaviour changed (part 2 still decides)\n")
  await keptWorldChecks()
  await reactChecks()
  print(failures == 0 ? "\nAll lane browser checks passed in WebKit." : "\n\(failures) check(s) failed.")
  exit(failures == 0 ? 0 : 1)
}
app.run()
