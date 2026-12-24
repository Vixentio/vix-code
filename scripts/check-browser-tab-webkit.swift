// Makes the moves src-tauri/src/browser_tabs.rs makes for a browser tab in real AppKit and WebKit: a page's web view goes
// from its own window, which never shows, over the main window's page, aside, back, and away. It checks that the page
// is drawn above the window's own, that the keyboard goes to it and back, that its picture can still be taken, that a
// hidden page takes no clicks, and that closing it leaves the main window with its own page and the keyboard.
//
//   xcrun swift scripts/check-browser-tab-webkit.swift
//
// It needs a logged-in Mac session, so it isn't part of `cargo test` or `npm test`. Its windows are off screen, it never
// comes forward, and it moves no real pointer. What it doesn't cover: Tauri, the Rust itself, and how it feels by hand.

import AppKit
import WebKit

var failed = 0
func check(_ what: String, _ passed: Bool) {
  print("\(passed ? "ok  " : "FAIL") \(what)")
  if !passed { failed += 1 }
}

/// Runs the main loop until `done`, for at most five seconds.
@discardableResult func wait(_ done: () -> Bool) -> Bool {
  let end = Date().addingTimeInterval(5)
  while !done() && Date() < end { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02)) }
  return done()
}

final class KeyWindow: NSWindow {
  override var canBecomeKey: Bool { true }
}

/// A window as Tauri makes one: the web view inside a plain content view, filling it.
func window(_ html: String) -> (NSWindow, WKWebView) {
  let frame = NSRect(x: 0, y: 0, width: 1200, height: 800)
  let window = KeyWindow(contentRect: frame, styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
  let content = NSView(frame: frame)
  window.contentView = content
  let view = WKWebView(frame: content.bounds)
  view.autoresizingMask = [.width, .height]
  content.addSubview(view)
  view.loadHTMLString(html, baseURL: nil)
  return (window, view)
}

func run(_ view: WKWebView, _ script: String) -> Any? {
  var answer: Any?
  var done = false
  view.evaluateJavaScript(script) { value, _ in answer = value; done = true }
  wait { done }
  return answer
}

func picture(_ view: WKWebView) -> NSImage? {
  var image: NSImage?
  var done = false
  view.takeSnapshot(with: nil) { taken, _ in image = taken; done = true }
  wait { done }
  return image
}

NSApplication.shared.setActivationPolicy(.prohibited)
let (main, own) = window("<body style='margin:0;background:#fff'><a href='#' style='position:fixed;inset:0'>app</a>")
var (host, page): (NSWindow?, WKWebView?) = window("<body style='margin:0;background:#0a0'><input id=i autofocus>")
main.orderFrontRegardless()
wait { !own.isLoading && !page!.isLoading }
main.makeFirstResponder(own)
let content = main.contentView!
let area = NSRect(x: 300, y: 24, width: 900, height: 700)
let middle = NSPoint(x: 700, y: 400)

func over() {
  if page!.superview !== content { content.addSubview(page!) }
  page!.autoresizingMask = [.width, .height]
  page!.frame = area
  page!.isHidden = false
}
/// Whether the window's keys go to the view or something in it.
func hasKeys(_ view: NSView) -> Bool { (main.firstResponder as? NSView)?.isDescendant(of: view) == true }

over()
main.makeFirstResponder(page!)
check("the page is over the area, above the window's own", content.hitTest(middle)?.isDescendant(of: page!) == true)
check("the window's own page is still beside it", content.hitTest(NSPoint(x: 100, y: 400))?.isDescendant(of: own) == true)
check("the page has the keyboard", hasKeys(page!))
check("its script runs and knows its size", (run(page!, "innerWidth") as? Int) == 900)
check("its picture can be taken", picture(page!)?.size.width == 900)

main.setContentSize(NSSize(width: 1300, height: 860))
check("it follows the window's size at once", page!.frame.width == 1000 && page!.frame.minX == 300)
main.setContentSize(NSSize(width: 1200, height: 800))

// browser_tabs.rs hands pointer moves to these alone. WebKit takes none in a window that isn't in front, so whether the page
// hears them is for a hand to see.
let moved = #selector(NSResponder.mouseMoved(with:))
let owners = page!.trackingAreas.filter { $0.options.contains(.mouseMoved) }.compactMap { $0.owner as AnyObject? }
check("the page says who hears its pointer moves", !owners.isEmpty && owners.allSatisfy { $0.responds(to: moved) })

page!.isHidden = true
main.makeFirstResponder(content.subviews.first)
check("aside, clicks reach the window's own page", content.hitTest(middle)?.isDescendant(of: own) == true)
check("aside, the window's own page has the keyboard", hasKeys(own))

over()
main.makeFirstResponder(page!)
check("back over the area with the keyboard", hasKeys(page!) && content.hitTest(middle)?.isDescendant(of: page!) == true)

// Into its own window, as Open in its own window does, and over the area again.
host!.contentView!.addSubview(page!)
page!.frame = host!.contentView!.bounds
check("in its own window again", page!.window === host && wait { (run(page!, "innerWidth") as? Int) == 1200 })
over()

// Closed as wry closes it: aside first, then out of whichever view it's in, then its window.
page!.isHidden = true
main.makeFirstResponder(content.subviews.first)
autoreleasepool {
  page!.removeFromSuperview()
  page = nil
  host!.close()
  host = nil
}
check("closed, the main window has only its own page", content.subviews == [own])
check("closed, the keyboard is the window's own page's", hasKeys(own))
check("the window's own page still answers", (run(own, "1 + 1") as? Int) == 2)

print(failed == 0 ? "All passed." : "\(failed) failed.")
exit(failed == 0 ? 0 : 1)
