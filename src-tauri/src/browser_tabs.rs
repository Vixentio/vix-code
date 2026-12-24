//! Browser tabs in the main window's own strip (macOS), beside the terminals' (`docs/security-notes.md` › The lane
//! browser › A browser tab in the window). A page here is the lane browser's (`browser.rs`) in a lane of its own with a
//! random id, so its address rules, storage, downloads and names are those, and no agent's call can name it.
//!
//! Where it differs is where it's drawn: its web view is moved, by AppKit alone, out of its own window (never shown) and
//! over the tab's area in the main window. To Tauri it stays the web view of a window labelled `browser-…`. That matters:
//! the capability file names the window `main` and so every web view Tauri counts in it, which is why this never uses
//! Tauri's own `reparent` or `add_child`. In the main window's view tree, rather than in a window of its own on top, a
//! page can't cover a native question (a sheet is another window, above), the window has one keyboard focus, and the page
//! goes where the window goes.
//!
//! The window's page says where the area is, as shares of its own size (`Area`); Rust keeps that inside the window and
//! below its title bar. It draws under the web view, so while anything of its own lies over the area it asks Rust to
//! put the page aside, with a picture of it in its place.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use url::Url;
use uuid::Uuid;

use crate::browser::{self, LaneView};
use crate::browser_policy::typed_address;
use crate::failure::Failure;
use crate::preview_window;

/// The most browser tabs open at once.
const MOST: usize = 20;
/// The window's title bar, in points: a page never covers its buttons, whatever area is asked for.
const TITLE_BAR: f64 = 28.0;
/// Smaller than this either way, an area isn't one to show a page in.
const LEAST: f64 = 40.0;

/// Where the tab's area is in the window, as shares of its width and height from the top left (so zoom doesn't matter).
#[derive(Debug, Clone, Copy, Deserialize)]
pub(crate) struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// A place in the window in points, from the bottom left as AppKit counts.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq)]
struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The asked area inside a window of this size, kept within it and below its title bar. None: nowhere to show a page.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn frame_in(area: Area, width: f64, height: f64) -> Option<Frame> {
    if [area.x, area.y, area.width, area.height, width, height]
        .iter()
        .any(|value| !value.is_finite())
    {
        return None;
    }
    let left = (area.x * width).max(0.0);
    let right = ((area.x + area.width) * width).min(width);
    let top = (area.y * height).max(TITLE_BAR);
    let bottom = ((area.y + area.height) * height).min(height);
    (right - left >= LEAST && bottom - top >= LEAST).then_some(Frame {
        x: left,
        y: height - bottom,
        width: right - left,
        height: bottom - top,
    })
}

#[derive(Default)]
struct Page {
    /// Over the tab's area now.
    shown: bool,
    /// A link of its own is opening another tab, which takes its place: it opens no second one.
    opening: bool,
    /// It had the keyboard when it was put aside (or it's new), and gets it back.
    keys: bool,
}

/// The pages in the main window's strip.
#[derive(Default)]
pub(crate) struct Inside {
    pages: Mutex<HashMap<Uuid, Page>>,
    /// One move in the window's view tree at a time.
    turn: tokio::sync::Mutex<()>,
}

impl Inside {
    fn add(&self, thread: Uuid) -> Result<(), Failure> {
        let mut pages = self.pages.lock().unwrap();
        if pages.contains_key(&thread) {
            return Err(Failure::invalid("That browser tab is already open."));
        }
        if pages.len() >= MOST {
            return Err(Failure::new(
                "browserTooManyTabs",
                &format!("Up to {MOST} browser tabs can be open. Close one first."),
            ));
        }
        pages.insert(
            thread,
            Page {
                keys: true,
                ..Default::default()
            },
        );
        Ok(())
    }

    pub(crate) fn has(&self, thread: Uuid) -> bool {
        self.pages.lock().unwrap().contains_key(&thread)
    }

    fn remove(&self, thread: Uuid) -> bool {
        self.pages.lock().unwrap().remove(&thread).is_some()
    }

    fn all(&self) -> Vec<Uuid> {
        self.pages.lock().unwrap().keys().copied().collect()
    }

    /// The other pages over the area (there is one at most): `thread` takes their place.
    fn others_shown(&self, thread: Uuid) -> Vec<Uuid> {
        let pages = self.pages.lock().unwrap();
        pages
            .iter()
            .filter(|(id, page)| **id != thread && page.shown)
            .map(|(id, _)| *id)
            .collect()
    }

    fn keys(&self, thread: Uuid) -> bool {
        self.pages.lock().unwrap().get(&thread).is_some_and(|page| page.keys)
    }

    fn placed(&self, thread: Uuid) {
        if let Some(page) = self.pages.lock().unwrap().get_mut(&thread) {
            *page = Page {
                shown: true,
                ..Default::default()
            };
        }
    }

    fn put_aside(&self, thread: Uuid, had_keys: bool) {
        if let Some(page) = self.pages.lock().unwrap().get_mut(&thread) {
            // Put aside again (another tab is chosen while a menu was over it): who had the keyboard is known already.
            if page.shown {
                page.keys = had_keys;
            }
            page.shown = false;
        }
    }

    /// Whether a page's own link may open a tab now: only the page the person is looking at, and one at a time, so a page
    /// can't fill the strip.
    fn may_open(&self, from: Uuid) -> bool {
        self.pages
            .lock()
            .unwrap()
            .get_mut(&from)
            .is_some_and(|page| page.shown && !std::mem::replace(&mut page.opening, true))
    }

    fn opened(&self, from: Uuid) {
        if let Some(page) = self.pages.lock().unwrap().get_mut(&from) {
            page.opening = false;
        }
    }
}

fn inside(app: &AppHandle) -> Arc<Inside> {
    app.state::<Arc<Inside>>().inner().clone()
}

/// Whether the lane is a browser tab of the window's strip: its page has no window of its own to show.
pub(crate) fn is_inside(app: &AppHandle, thread: Uuid) -> bool {
    app.try_state::<Arc<Inside>>().is_some_and(|inside| inside.has(thread))
}

fn page_window(app: &AppHandle, thread: Uuid) -> Option<WebviewWindow> {
    inside(app).has(thread).then(|| browser::first_window(app, thread)).flatten()
}

/// Opens the page of a browser tab, unseen until it's placed. `thread` is the tab's own id, made for it.
fn open(app: &AppHandle, thread: Uuid, url: Url) -> Result<(), Failure> {
    browser::available()?;
    if browser::known(app, thread) {
        return Err(Failure::invalid("That browser tab is already open."));
    }
    let inside = inside(app);
    inside.add(thread)?;
    browser::open_page(app, thread, url).inspect_err(|_| {
        inside.remove(thread);
    })
}

#[tauri::command]
pub(crate) async fn browser_page_open(app: AppHandle, thread: Uuid, address: String) -> Result<LaneView, Failure> {
    open(&app, thread, typed_address(&address, &preview_window::own_origins(&app))?)?;
    Ok(browser::view(&app, thread))
}

/// Shows the tab's page over `area`, or puts it aside with None. A tab without a page yet has nothing to move.
#[tauri::command]
pub(crate) async fn browser_page_place(app: AppHandle, thread: Uuid, area: Option<Area>) -> Result<(), Failure> {
    let inside = inside(&app);
    let _turn = inside.turn.lock().await;
    if area.is_some() && inside.has(thread) {
        for other in inside.others_shown(thread) {
            put(&app, &inside, other, None).await;
        }
    }
    put(&app, &inside, thread, area).await;
    Ok(())
}

async fn put(app: &AppHandle, inside: &Inside, thread: Uuid, area: Option<Area>) {
    let Some(window) = page_window(app, thread) else { return };
    match native::place(app, &window, area, inside.keys(thread)).await {
        Some(native::Placed::Shown) => inside.placed(thread),
        Some(native::Placed::Aside { had_keys }) => inside.put_aside(thread, had_keys),
        None => {}
    }
}

/// A picture of what the tab's page shows, for the window to draw while something of its own is over the area.
#[tauri::command]
pub(crate) async fn browser_page_picture(app: AppHandle, thread: Uuid) -> Result<Option<String>, Failure> {
    let Some(window) = page_window(&app, thread) else { return Ok(None) };
    let picture = browser::viewport_picture(&window).await;
    Ok(picture.map(|(jpeg, _, _)| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg))))
}

/// Gives the page back its own window and shows it: the tab leaves the strip and the page goes on as it was.
#[tauri::command]
pub(crate) async fn browser_page_pop_out(app: AppHandle, thread: Uuid) -> Result<(), Failure> {
    let inside = inside(&app);
    let _turn = inside.turn.lock().await;
    let Some(window) = page_window(&app, thread) else { return Ok(()) };
    put(&app, &inside, thread, None).await;
    if !native::give_back(&window).await {
        return Err(Failure::new("browserFailed", "The browser couldn't do that. Try again."));
    }
    inside.remove(thread);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Closes the tab's page. Put aside first, so the keyboard is the window's again: with nothing holding it, the next ⌘W
/// would be the window's own.
#[tauri::command]
pub(crate) async fn browser_page_close(app: AppHandle, thread: Uuid) -> Result<(), Failure> {
    let inside = inside(&app);
    let _turn = inside.turn.lock().await;
    put(&app, &inside, thread, None).await;
    if inside.remove(thread) {
        browser::close_lane(&app, thread);
        browser::forget_lane(&app, thread);
    }
    Ok(())
}

/// A link of the page `from` that asks for a window of its own: another tab in the strip, after it and in front. The
/// address passed the navigation rule already (`browser.rs`).
pub(crate) fn opened_by_page(app: &AppHandle, from: Uuid, url: Url) {
    let inside = inside(app);
    if !inside.may_open(from) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let thread = Uuid::new_v4();
        if open(&app, thread, url).is_err() {
            return inside.opened(from);
        }
        let _turn = inside.turn.lock().await;
        put(&app, &inside, from, None).await;
        let _ = app.emit_to("main", "browser://tab", json!({ "thread": thread, "from": from }));
    });
}

/// The window's page went (a reload, the end of its web process): it knows of no tab any more, so every page in the
/// window closes rather than lying over the new one.
pub(crate) fn close_inside(app: &AppHandle) {
    let inside = inside(app);
    for thread in inside.all() {
        inside.remove(thread);
        browser::close_lane(app, thread);
        browser::forget_lane(app, thread);
    }
}

/// The keys of the window's own tabs, which a page with the keyboard would otherwise take, or leave to Close Window: ⌘W,
/// ⇧⌘[ and ⇧⌘]. The answer is the command's id, as the native menu sends it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn tab_command(modifiers: usize, characters: &str, key: u16) -> Option<&'static str> {
    const SHIFT: usize = 1 << 17;
    const COMMAND: usize = 1 << 20;
    const HELD: usize = SHIFT | COMMAND | 1 << 18 | 1 << 19;
    // The keys right of P, as the window's own page reads them (`BracketLeft`, `BracketRight`).
    const LEFT_BRACKET: u16 = 33;
    const RIGHT_BRACKET: u16 = 30;
    match (modifiers & HELD, characters, key) {
        (COMMAND, "w", _) => Some("close-terminal"),
        (held, "{", _) | (held, _, LEFT_BRACKET) if held == SHIFT | COMMAND => Some("previous-tab"),
        (held, "}", _) | (held, _, RIGHT_BRACKET) if held == SHIFT | COMMAND => Some("next-tab"),
        _ => None,
    }
}

/// The moves in the view tree, on the main thread, through objc2's `msg_send!` as `browser.rs` does. Only AppKit's and
/// WebKit's public methods. `scripts/check-browser-tab-webkit.swift` runs the same moves in real AppKit.
#[cfg(target_os = "macos")]
mod native {
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::ptr::{null_mut, NonNull};
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::rc::{Retained, Weak};
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
    use tokio::sync::oneshot;

    use super::{frame_in, tab_command, Area, Frame};

    /// One move in the view tree.
    const WAIT: Duration = Duration::from_secs(5);
    /// `NSViewWidthSizable | NSViewHeightSizable`: the page follows the window at once, before the window's page says so.
    const FILLS: usize = 2 | 16;
    /// `NSEventMaskMouseMoved | NSEventMaskKeyDown`, and the types they stand for.
    const MOUSE_MOVED: usize = 5;
    const KEY_DOWN: usize = 10;
    /// `NSTrackingMouseMoved`.
    const TRACKS_MOVES: usize = 2;

    pub(super) enum Placed {
        Shown,
        Aside { had_keys: bool },
    }

    thread_local! {
        /// The page over the area now.
        static FRONT: RefCell<Option<Weak<AnyObject>>> = const { RefCell::new(None) };
        /// The event monitor, kept for the app's life once a page was shown.
        static WATCH: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
        /// The pointer's last move was over the page.
        static OVER: Cell<bool> = const { Cell::new(false) };
    }

    pub(super) async fn place(app: &AppHandle, window: &WebviewWindow, area: Option<Area>, keys: bool) -> Option<Placed> {
        let main = app.get_webview_window("main")?.ns_window().ok()? as usize;
        let events = app.clone();
        let (send, done) = oneshot::channel();
        window
            .with_webview(move |webview| {
                watch(events);
                // SAFETY: Tauri's live WKWebView and the main window's live NSWindow, on the main thread.
                let _ = send.send(unsafe { put(webview.inner(), main as *mut c_void, area, keys) });
            })
            .ok()?;
        tokio::time::timeout(WAIT, done).await.ok()?.ok()?
    }

    unsafe fn put(page: *mut c_void, main: *mut c_void, area: Option<Area>, keys: bool) -> Option<Placed> {
        let (page, main) = (&*(page as *mut AnyObject), &*(main as *mut AnyObject));
        let content: Retained<AnyObject> = {
            let content: Option<Retained<AnyObject>> = msg_send![main, contentView];
            content?
        };
        let bounds: NSRect = msg_send![&*content, bounds];
        let here = parent(page).is_some_and(|parent| std::ptr::eq(&*parent, &*content));
        let Some(Frame { x, y, width, height }) = area.and_then(|area| frame_in(area, bounds.size.width, bounds.size.height)) else {
            return here.then(|| aside(page, main, &content));
        };
        if !here {
            // Only from its own window. While an element of the page fills the screen, WebKit has the view in a window of
            // WebKit's, and puts it back itself.
            if !in_a_windows_content(page) {
                return None;
            }
            let _: () = msg_send![&*content, addSubview: page];
        }
        let _: () = msg_send![page, setAutoresizingMask: FILLS];
        let _: () = msg_send![page, setFrame: NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))];
        let _: () = msg_send![page, setHidden: Bool::NO];
        FRONT.with(|front| *front.borrow_mut() = Some(Weak::new(page)));
        if keys {
            let _: Bool = msg_send![main, makeFirstResponder: page];
        }
        Some(Placed::Shown)
    }

    /// Hides the page. The keyboard, if it had it, goes to the window's own page, which is the content's first view.
    unsafe fn aside(page: &AnyObject, main: &AnyObject, content: &AnyObject) -> Placed {
        let had_keys = has_keys(page, main);
        let _: () = msg_send![page, setHidden: Bool::YES];
        if had_keys {
            let views: Retained<AnyObject> = msg_send![content, subviews];
            let own: Option<Retained<AnyObject>> = msg_send![&*views, firstObject];
            if let Some(own) = own {
                let _: Bool = msg_send![main, makeFirstResponder: &*own];
            }
        }
        FRONT.with(|front| {
            let mut front = front.borrow_mut();
            if front.as_ref().and_then(Weak::load).is_none_or(|now| std::ptr::eq(&*now, page)) {
                *front = None;
            }
        });
        Placed::Aside { had_keys }
    }

    /// Moves the page back into its own window, filling it.
    pub(super) async fn give_back(window: &WebviewWindow) -> bool {
        let Ok(own) = window.ns_window().map(|own| own as usize) else {
            return false;
        };
        let (send, done) = oneshot::channel();
        let asked = window.with_webview(move |webview| {
            // SAFETY: Tauri's live WKWebView and its own live NSWindow, on the main thread.
            let _ = send.send(unsafe {
                let (page, own) = (&*(webview.inner() as *mut AnyObject), &*(own as *mut AnyObject));
                let content: Option<Retained<AnyObject>> = msg_send![own, contentView];
                content.is_some_and(|content| {
                    let bounds: NSRect = msg_send![&*content, bounds];
                    let _: () = msg_send![&*content, addSubview: page];
                    let _: () = msg_send![page, setFrame: bounds];
                    let _: () = msg_send![page, setHidden: Bool::NO];
                    let _: Bool = msg_send![own, makeFirstResponder: page];
                    true
                })
            });
        });
        asked.is_ok() && matches!(tokio::time::timeout(WAIT, done).await, Ok(Ok(true)))
    }

    unsafe fn parent(view: &AnyObject) -> Option<Retained<AnyObject>> {
        msg_send![view, superview]
    }

    unsafe fn in_a_windows_content(page: &AnyObject) -> bool {
        let window: Option<Retained<AnyObject>> = msg_send![page, window];
        let content: Option<Retained<AnyObject>> = window.and_then(|window| msg_send![&*window, contentView]);
        matches!((parent(page), content), (Some(parent), Some(content)) if std::ptr::eq(&*parent, &*content))
    }

    /// Whether the window's keys go to the page (or to something inside it).
    unsafe fn has_keys(page: &AnyObject, window: &AnyObject) -> bool {
        let responder: Option<Retained<AnyObject>> = msg_send![window, firstResponder];
        responder.is_some_and(|responder| {
            let view: Bool = msg_send![&*responder, isKindOfClass: class!(NSView)];
            view.as_bool() && {
                let within: Bool = msg_send![&*responder, isDescendantOf: page];
                within.as_bool()
            }
        })
    }

    /// Sees the app's own key presses and pointer moves before any view does, for the page in front only.
    fn watch(app: AppHandle) {
        if WATCH.with(|watch| watch.borrow().is_some()) {
            return;
        }
        let handler = RcBlock::new(move |event: NonNull<AnyObject>| -> *mut AnyObject {
            // SAFETY: AppKit calls this on the main thread with a live NSEvent.
            let taken = unsafe { take(&app, event.as_ref()) };
            if taken {
                null_mut()
            } else {
                event.as_ptr()
            }
        });
        let mask: usize = 1 << MOUSE_MOVED | 1 << KEY_DOWN;
        // SAFETY: a class method on a live class; AppKit copies the block.
        let monitor: Option<Retained<AnyObject>> =
            unsafe { msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler] };
        WATCH.with(|watch| *watch.borrow_mut() = monitor);
    }

    /// Whether the event was the page's, or a tab's key, and goes no further.
    unsafe fn take(app: &AppHandle, event: &AnyObject) -> bool {
        let Some(page) = FRONT.with(|front| front.borrow().as_ref().and_then(Weak::load)) else {
            return false;
        };
        let window: Option<Retained<AnyObject>> = msg_send![&*page, window];
        let its: Option<Retained<AnyObject>> = msg_send![event, window];
        let (Some(window), Some(its)) = (window, its) else { return false };
        if !std::ptr::eq(&*window, &*its) || !in_a_windows_content(&page) {
            return false;
        }
        let kind: usize = msg_send![event, type];
        match kind {
            KEY_DOWN => {
                let characters: Option<Retained<NSString>> = msg_send![event, charactersIgnoringModifiers];
                let modifiers: usize = msg_send![event, modifierFlags];
                let key: u16 = msg_send![event, keyCode];
                let Some(command) = tab_command(modifiers, &characters.map(|it| it.to_string()).unwrap_or_default(), key) else {
                    return false;
                };
                if !has_keys(&page, &window) {
                    return false;
                }
                let again: Bool = msg_send![event, isARepeat];
                if !again.as_bool() {
                    let _ = app.emit("menu://command", command);
                }
                true
            }
            MOUSE_MOVED => moved(&page, event),
            _ => false,
        }
    }

    /// AppKit tells every view under the pointer of its moves, covered or not, and WebKit answers each with a pointer: over
    /// a link the window's own page would say "arrow" while this one says "hand". So over the page only the page hears
    /// of them, after one move that both hear, by which the window's page knows the pointer left what it was on.
    unsafe fn moved(page: &AnyObject, event: &AnyObject) -> bool {
        let at: NSPoint = msg_send![event, locationInWindow];
        let at: NSPoint = msg_send![page, convertPoint: at, fromView: std::ptr::null::<AnyObject>()];
        let bounds: NSRect = msg_send![page, bounds];
        let over = at.x >= 0.0 && at.y >= 0.0 && at.x < bounds.size.width && at.y < bounds.size.height;
        if !OVER.with(|was| was.replace(over)) || !over {
            return false;
        }
        let areas: Retained<AnyObject> = msg_send![page, trackingAreas];
        let count: usize = msg_send![&*areas, count];
        let mut told = false;
        for index in 0..count {
            let area: Retained<AnyObject> = msg_send![&*areas, objectAtIndex: index];
            let options: usize = msg_send![&*area, options];
            let owner: Option<Retained<AnyObject>> = msg_send![&*area, owner];
            if let Some(owner) = owner.filter(|_| options & TRACKS_MOVES != 0) {
                let _: () = msg_send![&*owner, mouseMoved: event];
                told = true;
            }
        }
        told
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use tauri::{AppHandle, WebviewWindow};

    use super::Area;

    #[allow(dead_code)]
    pub(super) enum Placed {
        Shown,
        Aside { had_keys: bool },
    }

    pub(super) async fn place(_app: &AppHandle, _window: &WebviewWindow, _area: Option<Area>, _keys: bool) -> Option<Placed> {
        None
    }

    pub(super) async fn give_back(_window: &WebviewWindow) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: f64, y: f64, width: f64, height: f64) -> Area {
        Area { x, y, width, height }
    }

    #[test]
    fn a_page_goes_where_the_tabs_area_is_whatever_the_zoom() {
        // 300 points of sidebar, 76 of strips, 24 of status bar in a 1200 by 800 window.
        let frame = frame_in(area(0.25, 0.095, 0.75, 0.875), 1200.0, 800.0).unwrap();
        assert_eq!((frame.x, frame.width), (300.0, 900.0));
        assert!((frame.y - 24.0).abs() < 1e-9 && (frame.height - 700.0).abs() < 1e-9, "{frame:?}");
    }

    #[test]
    fn an_area_never_leaves_the_window_or_covers_its_title_bar() {
        let (width, height) = (1200.0, 800.0);
        for asked in [
            area(-3.0, -3.0, 9.0, 9.0),
            area(0.0, 0.0, 1.0, 1.0),
            area(0.5, 0.0, 1e300, 1e300),
            area(-0.2, 0.9, 0.4, 0.4),
        ] {
            let frame = frame_in(asked, width, height).unwrap();
            assert!(frame.x >= 0.0 && frame.x + frame.width <= width, "{asked:?} {frame:?}");
            assert!(
                frame.y >= 0.0 && frame.y + frame.height <= height - TITLE_BAR,
                "{asked:?} {frame:?}"
            );
        }
        // Too small, turned inside out, outside or not a number: no page there.
        for asked in [
            area(0.1, 0.1, 0.0, 0.5),
            area(0.1, 0.1, 0.5, 0.01),
            area(0.5, 0.5, -0.4, 0.4),
            area(2.0, 0.1, 0.5, 0.5),
            area(0.1, 0.0, 0.5, 0.02),
            area(f64::NAN, 0.1, 0.5, 0.5),
            area(0.1, f64::INFINITY, 0.5, 0.5),
        ] {
            assert_eq!(frame_in(asked, width, height), None, "{asked:?}");
        }
        assert_eq!(frame_in(area(0.0, 0.1, 1.0, 0.9), 0.0, 0.0), None);
    }

    #[test]
    fn a_page_opens_a_tab_only_while_its_looked_at_and_one_at_a_time() {
        let inside = Inside::default();
        let (page, other) = (Uuid::new_v4(), Uuid::new_v4());
        assert!(!inside.may_open(page), "not a tab");
        inside.add(page).unwrap();
        assert!(!inside.may_open(page), "not shown yet");
        inside.placed(page);
        assert!(inside.may_open(page));
        assert!(!inside.may_open(page), "the first is still opening");
        inside.opened(page);
        assert!(inside.may_open(page), "the first couldn't open");
        // The new tab takes its place; back in front, it may open another.
        inside.put_aside(page, true);
        assert!(!inside.may_open(page));
        inside.placed(page);
        assert!(inside.may_open(page));
        inside.add(other).unwrap();
        assert_eq!(inside.others_shown(other), [page]);
        assert!(inside.others_shown(page).is_empty());
    }

    #[test]
    fn a_page_gets_the_keyboard_back_only_if_it_had_it() {
        let inside = Inside::default();
        let page = Uuid::new_v4();
        inside.add(page).unwrap();
        assert!(inside.keys(page), "a new page starts with it, as the person just asked for it");
        inside.placed(page);
        inside.put_aside(page, true);
        // Another tab was chosen while a menu lay over it: nothing to learn from the second time.
        inside.put_aside(page, false);
        assert!(inside.keys(page));
        inside.placed(page);
        inside.put_aside(page, false);
        assert!(!inside.keys(page));
    }

    #[test]
    fn tabs_are_counted_and_each_has_its_own_id() {
        let inside = Inside::default();
        let first = Uuid::new_v4();
        inside.add(first).unwrap();
        assert!(inside.add(first).is_err());
        for _ in 1..MOST {
            inside.add(Uuid::new_v4()).unwrap();
        }
        assert_eq!(inside.add(Uuid::new_v4()).unwrap_err().reason, "browserTooManyTabs");
        assert!(inside.remove(first) && !inside.remove(first) && !inside.has(first));
        inside.add(Uuid::new_v4()).unwrap();
        assert_eq!(inside.all().len(), MOST);
    }

    #[test]
    fn a_page_never_takes_the_tabs_own_keys() {
        const SHIFT: usize = 1 << 17;
        const COMMAND: usize = 1 << 20;
        // Which of two ⌘ keys, and Caps Lock, say nothing.
        for more in [0, 1 << 3, 1 << 16] {
            assert_eq!(tab_command(COMMAND | more, "w", 13), Some("close-terminal"));
            assert_eq!(tab_command(SHIFT | COMMAND | more, "{", 33), Some("previous-tab"));
            assert_eq!(tab_command(SHIFT | COMMAND | more, "}", 30), Some("next-tab"));
        }
        // A layout with other letters there.
        assert_eq!(tab_command(SHIFT | COMMAND, "Ü", 33), Some("previous-tab"));
        for (modifiers, characters, key) in [
            (0, "w", 13),
            (SHIFT | COMMAND, "W", 13),
            (COMMAND | 1 << 19, "w", 13),
            (COMMAND | 1 << 18, "w", 13),
            (COMMAND, "[", 33),
            (COMMAND, "r", 15),
        ] {
            assert_eq!(tab_command(modifiers, characters, key), None, "{modifiers} {characters}");
        }
    }
}
