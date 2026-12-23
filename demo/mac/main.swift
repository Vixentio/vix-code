// Vix Code Demo: a window around the web app's demo build (demo/README.md). It serves the bundle from its own
// Resources on the vixdemo: scheme and nothing else: no network, no sign-in, no Keychain, no engine, no agent.
// Built by scripts/demo-build-mac.sh with swiftc; no Xcode project.

import AppKit
import WebKit

let scheme = "vixdemo"
let host = "app"
let start = URL(string: "\(scheme)://\(host)/index.html?preview=demo")!
/// Where the traffic lights sit, so they fall in the app's 84 px room at the top left (as Vix Code's own window).
let trafficLights = CGPoint(x: 14, y: 13)

/// Serves the demo bundle's files from Resources/web, read only, with their types; anything else is not found.
final class BundleFiles: NSObject, WKURLSchemeHandler {
    let root: URL
    init(root: URL) { self.root = root.standardizedFileURL }

    static let types: [String: String] = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "json": "application/json", "svg": "image/svg+xml", "png": "image/png", "ico": "image/x-icon",
        "woff2": "font/woff2", "woff": "font/woff", "txt": "text/plain; charset=utf-8", "wasm": "application/wasm",
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.scheme == scheme, url.host == host else { return refuse(task) }
        let path = url.path.isEmpty || url.path == "/" ? "index.html" : String(url.path.dropFirst())
        let file = root.appendingPathComponent(path).standardizedFileURL
        // Only files inside the bundle's folder: a path that climbs out is not found.
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else { return refuse(task) }
        let type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private func refuse(_ task: WKURLSchemeTask) {
        task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
    }
}

/// Drag regions as Vix Code's window has them: Tauri's rule for `data-tauri-drag-region` (bare: the element itself;
/// "deep": its whole subtree; "false": never; a control without the attribute is never a drag region). A press starts
/// a window drag; a double click that didn't move zooms, on mouse up, as macOS's title bars do.
let dragScript = """
(() => {
  const ATTR = "data-tauri-drag-region";
  const TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY"]);
  const ROLES = new Set(["button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option"]);
  const control = (el) => TAGS.has(el.tagName)
    || (el.hasAttribute("contenteditable") && el.getAttribute("contenteditable") !== "false")
    || (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1")
    || ROLES.has(el.getAttribute("role"));
  const dragRegion = (path) => {
    for (const el of path) {
      if (!(el instanceof HTMLElement)) continue;
      const value = el.getAttribute(ATTR);
      if (value === null) { if (control(el)) return false; continue; }
      if (value === "false") return false;
      if (value === "deep") return true;
      if (value === "" || value === "true") return el === path[0];
    }
    return false;
  };
  const tell = (word) => window.webkit.messageHandlers.vixDemoWindow.postMessage(word);
  let pressed = null;
  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || !dragRegion(e.composedPath())) return;
    if (e.detail === 2) { pressed = [e.clientX, e.clientY]; return; }
    if (e.detail !== 1) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    tell("drag");
  });
  document.addEventListener("mouseup", (e) => {
    if (e.button !== 0 || e.detail !== 2 || !pressed) return;
    const [x, y] = pressed;
    pressed = null;
    if (e.clientX === x && e.clientY === y && dragRegion(e.composedPath())) tell("zoom");
  });
})();
"""

/// Blocks every load that could leave the computer or read its files, whatever asks for it (WebKit's rules take no
/// alternation, so one rule per scheme).
let offline = """
[
  {"trigger": {"url-filter": "^https?:"}, "action": {"type": "block"}},
  {"trigger": {"url-filter": "^wss?:"}, "action": {"type": "block"}},
  {"trigger": {"url-filter": "^ftp:"}, "action": {"type": "block"}},
  {"trigger": {"url-filter": "^file:"}, "action": {"type": "block"}}
]
"""

final class Shell: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var webView: WKWebView!
    var lastPress: NSEvent?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = menu()
        let web = Bundle.main.resourceURL!.appendingPathComponent("web")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default() // this app's own, under its bundle id
        configuration.setURLSchemeHandler(BundleFiles(root: web), forURLScheme: scheme)
        configuration.userContentController.addUserScript(WKUserScript(source: dragScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        configuration.userContentController.add(self, name: "vixDemoWindow")

        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1440, height: 900), configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.underPageBackgroundColor = .windowBackgroundColor

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Vix Code Demo"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.contentMinSize = NSSize(width: 1024, height: 700)
        window.backgroundColor = .windowBackgroundColor
        window.contentView = webView
        window.delegate = self
        window.center()
        placeTrafficLights()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()

        // The press a drag starts from: the page says "drag" a moment after it.
        NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            self?.lastPress = event
            return event
        }

        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "offline", encodedContentRuleList: offline) { [weak self] rules, error in
            guard let self, let rules else {
                // Without the block there's no promise that nothing leaves: load nothing.
                FileHandle.standardError.write(Data("Vix Code Demo: the offline rules didn't compile: \(String(describing: error))\n".utf8))
                return
            }
            self.webView.configuration.userContentController.add(rules)
            self.webView.load(URLRequest(url: start))
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // Only the bundle's own pages: links, redirects and new windows go nowhere.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let own = url?.scheme == scheme && url?.host == host
        let blank = url?.absoluteString == "about:blank" || url?.absoluteString == "about:srcdoc"
        decisionHandler(own || blank ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // For checking a build: VIX_CODE_DEMO_SNAPSHOT=<file.png> writes what the window shows once the demo settled,
        // and says where the traffic lights are (points from the window's top left).
        guard let path = ProcessInfo.processInfo.environment["VIX_CODE_DEMO_SNAPSHOT"], !path.isEmpty else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self else { return }
            if let close = self.window.standardWindowButton(.closeButton), let frame = close.superview?.convert(close.frame, to: nil) {
                let top = self.window.frame.height - frame.maxY
                FileHandle.standardError.write(Data("Close button at x \(frame.minX), y \(top), \(frame.width) × \(frame.height)\n".utf8))
            }
            self.webView.takeSnapshot(with: nil) { image, _ in
                guard let image, let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return }
                try? png.write(to: URL(fileURLWithPath: path))
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        switch message.body as? String {
        case "drag":
            // Only while the button is still down: a press that already ended starts nothing.
            if let press = lastPress, NSEvent.pressedMouseButtons & 1 == 1 { window.performDrag(with: press) }
        case "zoom":
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
            case "Minimize": window.performMiniaturize(nil)
            case "None": break
            default: window.performZoom(nil)
            }
        default:
            break
        }
    }

    func windowDidResize(_ notification: Notification) { placeTrafficLights() }
    func windowDidExitFullScreen(_ notification: Notification) { placeTrafficLights() }

    /// Moves the close, minimise and zoom buttons' top left to `trafficLights` (the title bar's container grows to hold them).
    func placeTrafficLights() {
        guard let close = window.standardWindowButton(.closeButton),
              let minimise = window.standardWindowButton(.miniaturizeButton),
              let zoom = window.standardWindowButton(.zoomButton),
              let container = close.superview?.superview else { return }
        let height = close.frame.height + trafficLights.y
        var frame = container.frame
        frame.size.height = height
        frame.origin.y = window.frame.height - height
        container.frame = frame
        let step = minimise.frame.origin.x - close.frame.origin.x
        for (i, button) in [close, minimise, zoom].enumerated() {
            // The button's top left at `trafficLights`, in its own superview's coordinates (flipped or not).
            guard let superview = button.superview else { continue }
            let corner = NSPoint(x: trafficLights.x + CGFloat(i) * step,
                                 y: window.frame.height - trafficLights.y - (superview.isFlipped ? 0 : button.frame.height))
            button.setFrameOrigin(superview.convert(corner, from: nil))
        }
    }

    func menu() -> NSMenu {
        let bar = NSMenu()
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            return item
        }
        func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            holder.submenu = menu
            bar.addItem(holder)
            return menu
        }
        _ = submenu("Vix Code Demo", [
            item("About Vix Code Demo", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("Hide Vix Code Demo", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("Quit Vix Code Demo", #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = submenu("Edit", [
            item("Undo", Selector(("undo:")), "z"),
            item("Redo", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a"),
        ])
        NSApp.windowsMenu = submenu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
            item("Close", #selector(NSWindow.performClose(_:)), "w"),
            .separator(),
            item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))),
        ])
        return bar
    }
}

let app = NSApplication.shared
let shell = Shell()
app.delegate = shell
app.setActivationPolicy(.regular)
app.run()
