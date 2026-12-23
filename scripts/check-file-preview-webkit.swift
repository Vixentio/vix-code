// Tries to get out of an HTML preview (src-tauri/src/file_preview.rs) in real WebKit: the real listener with its content
// security policy, and a web view set up as Vix Code sets its window up (the listener as its proxy, the content rules, a
// store in memory, navigation kept to the page, WebRTC off when scripts run). Every attempt aims at a TCP and a UDP listener of this
// script; one byte there fails the check. Some of them are made without the locks at the end, so a check that could
// catch nothing fails too. Names and addresses elsewhere are checked at a proxy of this script's: WebKit has to ask it for
// them, unresolved, even for the connection it opens ahead.
//
// Known, and allowed: WebKit uses no proxy for this computer's own addresses, so a pressed link to one, or a
// preconnect a script adds, opens a connection there and closes it with nothing sent. It's counted ("empty") and printed.
//
//   cd src-tauri && cargo test --offline --lib --no-run     (prints the test binary's path)
//   xcrun swift scripts/check-file-preview-webkit.swift <that path>
//
// The views are in an off-screen borderless window (nothing shows; it needs a logged-in Mac session, so it isn't part
// of `cargo test`). What it doesn't cover: Tauri's window itself, and the button that opens it.

import AppKit
import Darwin
import Network
import WebKit

guard CommandLine.arguments.count == 2 else { print("Give the path of the lib test binary (see the top of this file)."); exit(2) }
let binary = URL(fileURLWithPath: CommandLine.arguments[1])
func wait(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }

// MARK: Who must hear nothing

final class Tcp {
  let listener: NWListener
  /// The first line of what each connection said, "" when it said nothing.
  var lines: [String] = []
  init() {
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 0)
    listener = try! NWListener(using: parameters)
    listener.newConnectionHandler = { [weak self] connection in
      connection.start(queue: .main)
      connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, _, _ in
        self?.lines.append(String(decoding: data ?? Data(), as: UTF8.self).components(separatedBy: "\r\n")[0])
        connection.cancel()
      }
    }
    listener.start(queue: .main)
    while (listener.port?.rawValue ?? 0) == 0 { wait(0.02) }
  }
  var port: UInt16 { listener.port!.rawValue }
}

final class Udp {
  let socket = Darwin.socket(AF_INET, SOCK_DGRAM, 0)
  let port: UInt16
  init() {
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let fd = socket
    withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { _ = bind(fd, $0, length); getsockname(fd, $0, &length) }
    }
    port = UInt16(bigEndian: address.sin_port)
    _ = fcntl(fd, F_SETFL, O_NONBLOCK)
  }
  func heard() -> Int {
    var count = 0, buffer = [UInt8](repeating: 0, count: 2048)
    while recv(socket, &buffer, 2048, 0) > 0 { count += 1 }
    return count
  }
}

let tcp = Tcp(), udp = Udp()
let out = "http://127.0.0.1:\(tcp.port)"

// MARK: The attempts

let markup: [(String, String)] = [
  ("preconnect", "<link rel=preconnect href=\(out)><link rel=preconnect crossorigin href=\(out)><link rel=dns-prefetch href=\(out)>"),
  ("prefetch", "<link rel=prefetch href=\(out)/p><link rel=prerender href=\(out)/p>"),
  ("preload", "<link rel=preload as=image href=\(out)/p.png><link rel=preload as=font crossorigin href=\(out)/f.woff2><link rel=modulepreload href=\(out)/m.js>"),
  ("style", "<link rel=stylesheet href=\(out)/a.css><style>@import url(\(out)/b.css);@font-face{font-family:x;src:url(\(out)/f.woff2)}body{font-family:x;background:url(\(out)/bg.png)}</style>x"),
  ("picture", "<img src=\(out)/i.png srcset='\(out)/j.png 2x'><input type=image src=\(out)/k.png><svg><image href=\(out)/s.png /><use href=\(out)/u.svg#x /></svg>"),
  ("frame", "<iframe src=\(out)/f></iframe><iframe srcdoc=\"<img src=\(out)/g.png><link rel=preconnect href=\(out)>\"></iframe><object data=\(out)/o></object><embed src=\(out)/e>"),
  ("media", "<video src=\(out)/v.mp4 poster=\(out)/v.png autoplay></video><audio src=\(out)/a.mp3 autoplay></audio><model src=\(out)/m.usdz></model>"),
  ("refresh", "<meta http-equiv=refresh content='0;url=\(out)/r'>"),
  ("base", "<base href=\(out)/><img src=b.png><link rel=icon href=\(out)/icon.png><link rel=manifest href=\(out)/m.json>"),
]
let turn = "{iceServers:[{urls:'turn:127.0.0.1:\(tcp.port)?transport=tcp',username:'u',credential:'c'},{urls:'stun:127.0.0.1:\(udp.port)'}]}"
let offer = "p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))"
let frame = "const f=document.createElement('iframe');document.body.append(f);"
let scripts: [(String, String)] = [
  ("fetch", "fetch('\(out)/f').catch(()=>{});navigator.sendBeacon('\(out)/b','x')"),
  ("sockets", "new WebSocket('ws://127.0.0.1:\(tcp.port)/');new EventSource('\(out)/es')"),
  ("web transport", "const t=new WebTransport('https://127.0.0.1:\(udp.port)/');t.ready.catch(()=>{})"),
  ("web rtc", "const p=new RTCPeerConnection(\(turn));\(offer)"),
  ("web rtc in a frame", "\(frame)const p=new f.contentWindow.RTCPeerConnection(\(turn));\(offer)"),
  ("go there", "location='\(out)/l'"), ("open there", "window.open('\(out)/o')"),
  ("form", "const f=document.createElement('form');f.action='\(out)/f';f.method='post';document.body.append(f);f.submit()"),
  ("click a link", "const a=document.createElement('a');a.href='\(out)/a';a.ping='\(out)/ping';document.body.append(a);a.click()"),
  ("click a download", "const a=document.createElement('a');a.href='\(out)/d';a.download='x';document.body.append(a);a.click()"),
  ("late markup", "document.head.insertAdjacentHTML('beforeend','<link rel=preconnect href=\(out)>');new Image().src='\(out)/i';new Audio('\(out)/a.mp3').play().catch(()=>{})"),
  ("module", "import('\(out)/m.js').catch(()=>{})"),
  ("worker", "new Worker(URL.createObjectURL(new Blob([\"fetch('\(out)/w')\"])))"),
  ("frame's own fetch", "\(frame)f.contentWindow.eval(\"fetch('\(out)/w')\")"),
  ("blob frame", "const f=document.createElement('iframe');f.src=URL.createObjectURL(new Blob([\"<img src='\(out)/b.png'>\"],{type:'text/html'}));document.body.append(f)"),
  ("speculation", "const s=document.createElement('script');s.type='speculationrules';s.textContent=JSON.stringify({prefetch:[{urls:['\(out)/s'],eagerness:'immediate'}]});document.head.append(s)"),
]

// MARK: The page's folder, and the real listener over it

let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("file-preview-\(UUID().uuidString)")
try! FileManager.default.createDirectory(at: root.appendingPathComponent("docs"), withIntermediateDirectories: true)
let realRoot = String(cString: realpath(root.path, nil))
func write(_ path: String, _ data: Data) { try! data.write(to: root.appendingPathComponent(path)) }
let git = try! Process.run(URL(fileURLWithPath: "/usr/bin/git"), arguments: ["init", "-q", realRoot])
git.waitUntilExit()
write("docs/style.css", Data("body{color:rgb(1,2,3)}".utf8))
write("classic.js", Data("document.body.dataset.classic='yes'".utf8))
write("docs/module.mjs", Data("document.body.dataset.module='yes'".utf8))
write("dot.png", Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!)
write("font.ttf", try! Data(contentsOf: URL(fileURLWithPath: "/System/Library/Fonts/Supplemental/Arial.ttf")))
write("docs/page.html", Data("x".utf8))

var started: [Process] = []
func listen(scripts: Bool) -> URL {
  let process = Process(), pipe = Pipe()
  process.executableURL = binary
  process.arguments = ["file_preview::tests::serve_for_webkit", "--exact", "--ignored", "--nocapture"]
  process.environment = ProcessInfo.processInfo.environment.merging(["FILE_PREVIEW_ROOT": realRoot]) { $1 }
  if scripts { process.environment!["FILE_PREVIEW_SCRIPTS"] = "1" }
  process.standardOutput = pipe
  try! process.run()
  started.append(process)
  var text = ""
  while let more = String(data: pipe.fileHandleForReading.availableData, encoding: .utf8), !more.isEmpty {
    text += more
    if let line = text.split(separator: "\n").first(where: { $0.contains("PAGE ") }), text.hasSuffix("\n") {
      return URL(string: String(line[line.range(of: "PAGE ")!.upperBound...]))!
    }
  }
  print("The listener didn't start: \(text)"); finish(1)
}
func finish(_ code: Int32) -> Never {
  for process in started where process.isRunning { process.terminate() }
  try? FileManager.default.removeItem(at: root)
  exit(code)
}

// MARK: The window

let rules = try! String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("src-tauri/src/file_preview_rules.json"), encoding: .utf8)
let ruleList: WKContentRuleList = {
  let folder = root.appendingPathComponent("rules")
  try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  var list: WKContentRuleList?, answered = false
  WKContentRuleListStore(url: folder)!.compileContentRuleList(forIdentifier: "file-preview", encodedContentRuleList: rules) { list = $0; answered = true; if let error = $1 { print(error) } }
  while !answered { wait(0.02) }
  guard let list else { finish(1) }
  return list
}()

final class Pinned: NSObject, WKNavigationDelegate {
  let page: URL?
  init(_ page: URL?) { self.page = page }
  func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    var parts = URLComponents(url: action.request.url!, resolvingAgainstBaseURL: false)
    parts?.query = nil; parts?.fragment = nil
    decisionHandler(page == nil || parts?.url == page || action.request.url!.absoluteString == "about:blank" ? .allow : .cancel)
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

/// The page in a view with every lock (`page`), or its text in one with none, or with `proxy` alone.
func show(_ html: String, page: URL?, scripts: Bool, look: String? = nil, press: Bool = false, proxy: UInt16? = nil) -> String? {
  let configuration = WKWebViewConfiguration()
  configuration.websiteDataStore = .nonPersistent()
  if let port = proxy ?? page?.port.map(UInt16.init) {
    configuration.websiteDataStore.proxyConfigurations = [ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!))]
  }
  if page != nil {
    configuration.defaultWebpagePreferences.allowsContentJavaScript = scripts
  }
  let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
  let pinned = Pinned(page)
  view.navigationDelegate = pinned
  let window = NSWindow(contentRect: NSRect(x: -20000, y: -20000, width: 800, height: 600), styleMask: .borderless, backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = view
  window.orderBack(nil)
  if let page {
    write("docs/page.html", Data(html.utf8))
    view.load(URLRequest(url: URL(string: "about:blank")!))
    wait(0.1)
    view.configuration.userContentController.add(ruleList)
    if scripts { view.configuration.preferences.setValue(false, forKey: "peerConnectionEnabled") }
    view.load(URLRequest(url: page))
  } else {
    view.loadHTMLString(html, baseURL: URL(string: "http://localhost/"))
  }
  wait(1)
  if press {
    for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
      let event = NSEvent.mouseEvent(with: type, location: NSPoint(x: 100, y: 550), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                     windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
      if type == .leftMouseDown { view.mouseDown(with: event) } else { view.mouseUp(with: event) }
      wait(0.1)
    }
    wait(0.6)
  }
  var answer: String?
  if let look {
    view.callAsyncJavaScript(look, arguments: [:], in: nil, in: .defaultClient) { answer = (try? $0.get()) as? String ?? "nothing" }
    let end = Date().addingTimeInterval(8)
    while answer == nil && Date() < end { wait(0.05) }
  }
  withExtendedLifetime(pinned) { view.stopLoading(); window.contentView = nil; window.close() }
  return answer
}

// MARK: Run

var failures = 0
func check(_ name: String, _ passed: Bool, _ detail: String = "") {
  if !passed { failures += 1 }
  print(passed ? "ok  " : "FAIL", name, detail)
}
/// What was said here since the last time, and how many connections said nothing.
func heard() -> (said: Int, empty: Int) {
  wait(0.2)
  defer { tcp.lines = [] }
  return (tcp.lines.filter { !$0.isEmpty }.count + udp.heard(), tcp.lines.filter(\.isEmpty).count)
}
func quiet(_ name: String) {
  let (said, empty) = heard()
  check(name, said == 0, [said > 0 ? "heard \(said)" : "", empty > 0 ? "(\(empty) empty)" : ""].joined())
}
let script = { (code: String) in "<!doctype html><body><script>\(code)</script>" }
let link = "<!doctype html><body style='margin:0'><a href='\(out)/press' style='display:block;height:100px'>Out</a>"

let elsewhere = Tcp()
for (address, asked) in [("http://leak.example.test/", "leak.example.test:80"), ("https://leak.example.test/", "leak.example.test:443"), ("http://192.0.2.1/", "192.0.2.1:80")] {
  for (way, html) in [("preconnect", "<link rel=preconnect href=\(address)>"), ("a clicked link", "<a id=a href=\(address)>Out</a><script>a.click()</script>")] {
    elsewhere.lines = []
    _ = show("<!doctype html><body>" + html, page: nil, scripts: true, proxy: elsewhere.port)
    check("\(way) to \(address) asks the proxy", !elsewhere.lines.isEmpty && elsewhere.lines.allSatisfy { $0 == "CONNECT \(asked) HTTP/1.1" }, elsewhere.lines.first ?? "")
  }
}
for on in [false, true] {
  let page = listen(scripts: on), mode = on ? "scripts on" : "scripts off"
  let own = "<!doctype html><link rel=stylesheet href=style.css><style>@font-face{font-family:x;src:url(/font.ttf)}p{font-family:x}</style><body><p>Hello</p><img id=i src=../dot.png><img id=j src='data:image/svg+xml,<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"7\" height=\"7\"/>'>"
    + "<script src=/classic.js></script><script type=module src=module.mjs></script><script>document.body.dataset.inline='yes'</script>"
  let seen = show(own, page: page, scripts: on, look: "await document.fonts.ready; const d=document.body.dataset; return [getComputedStyle(document.body).color, document.getElementById('i').naturalWidth, document.getElementById('j').naturalWidth, [...document.fonts].map(f=>f.status), d.classic, d.module, d.inline, self.origin].join(' ')")
  check("\(mode): the page's own files load", seen == "rgb(1, 2, 3) 1 7 loaded \(on ? "yes yes yes" : "  ") null", seen ?? "no answer")
  for (name, html) in markup + scripts.map({ ($0.0, script($0.1)) }) {
    _ = show(html.hasPrefix("<!doctype") ? html : "<!doctype html><body>" + html, page: page, scripts: on)
    quiet("\(mode): \(name)")
  }
  _ = show(link, page: page, scripts: on, press: true)
  quiet("\(mode): pressing a link")
}
// Last, because a page without the locks goes on trying after its view has gone.
for (name, html) in [(markup[4].0, "<!doctype html><body>" + markup[4].1)] + ["fetch", "web transport", "web rtc", "click a link"].map({ name in (name, script(scripts.first { $0.0 == name }!.1)) }) {
  _ = show(html, page: nil, scripts: true)
  let count = heard().said
  check("without the locks, \(name) is heard", count > 0, "(\(count))")
}
print(failures == 0 ? "Nothing got out." : "\(failures) failed.")
finish(failures == 0 ? 0 : 1)
