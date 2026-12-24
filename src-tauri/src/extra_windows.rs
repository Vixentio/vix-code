//! Windows of their own for a request, a terminal, a pull request or Tasks (macOS; `docs/architecture.md` › More than one
//! window, `docs/security-notes.md` › Extra windows).
//!
//! The main window's page opens each with `window.open` at the app's own empty `window.html` and draws into it. Nothing
//! runs there by itself: the page has no script, no capability names the window, and its address is pinned here. This
//! module decides which addresses open, where the windows go, and what closing and reloading do; the pages are the main
//! window's.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};
use url::Url;
use uuid::Uuid;

use crate::failure::Failure;

const LABEL_PREFIX: &str = "extra-";
const PAGE: &str = "/window.html";
/// As many as the page allows (`MOST_WINDOWS` in windowStore.ts).
const MOST: usize = 8;
const TITLE_LIMIT: usize = 80;
/// The smallest window a page still reads well in, and what one opens at.
const SMALLEST: (f64, f64) = (560.0, 420.0);
const USUAL: (f64, f64) = (960.0, 760.0);
/// How far a window goes from the one it would cover.
const STEP: f64 = 28.0;
/// How much of a window's top row must be on a screen for a person to take hold of it.
const HOLD: f64 = 80.0;

/// What a window is of: the size and place of the last one of each are remembered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Page {
    Thread,
    Terminal,
    Pull,
    Tasks,
}

impl Page {
    fn from_word(word: &str) -> Option<Self> {
        match word {
            "thread" => Some(Page::Thread),
            "terminal" => Some(Page::Terminal),
            "pull" => Some(Page::Pull),
            "tasks" => Some(Page::Tasks),
            _ => None,
        }
    }
}

/// A place on the desk, in points, as macOS counts them across screens.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

type Frames = BTreeMap<Page, Frame>;

pub(crate) struct ExtraWindows {
    path: PathBuf,
    frames: Mutex<Frames>,
    kinds: Mutex<BTreeMap<Uuid, Page>>,
    /// The main window went away while extra ones were open, where it would have closed and quit.
    waiting: AtomicBool,
    /// Vix Code is quitting: windows closing now decide nothing.
    ending: AtomicBool,
}

impl ExtraWindows {
    pub(crate) fn new(path: PathBuf) -> Self {
        let frames = std::fs::read_to_string(&path).map(|text| read(&text)).unwrap_or_default();
        Self {
            path,
            frames: Mutex::new(frames),
            kinds: Mutex::default(),
            waiting: AtomicBool::new(false),
            ending: AtomicBool::new(false),
        }
    }
}

/// The kept places; a damaged file is none, and a place that isn't one is left out.
fn read(text: &str) -> Frames {
    let mut frames: Frames = serde_json::from_str(text).unwrap_or_default();
    frames.retain(|_, frame| {
        [frame.x, frame.y, frame.width, frame.height]
            .iter()
            .all(|n| n.is_finite() && n.abs() < 100_000.0)
            && frame.width > 0.0
            && frame.height > 0.0
    });
    frames
}

fn label(id: Uuid) -> String {
    format!("{LABEL_PREFIX}{}", id.as_hyphenated())
}

/// The window's id from its label; only the exact form `label` makes.
fn id_of(window: &str) -> Option<Uuid> {
    let id: Uuid = window.strip_prefix(LABEL_PREFIX)?.parse().ok()?;
    (label(id) == window).then_some(id)
}

pub(crate) fn is_extra(window: &str) -> bool {
    id_of(window).is_some()
}

/// The one address that opens a window: the app's own empty page, with an id and a kind it knows and nothing else.
fn asked(url: &Url, own: &Url) -> Option<(Uuid, Page)> {
    let same = url.scheme() == own.scheme() && url.host_str() == own.host_str() && url.port() == own.port();
    if !same || url.path() != PAGE || url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let (id, kind) = url.query()?.strip_prefix("w=")?.split_once("&kind=")?;
    let parsed: Uuid = id.parse().ok()?;
    (parsed.as_hyphenated().to_string() == id).then_some((parsed, Page::from_word(kind)?))
}

/// The app's own pages: the development server in a debug run, the bundled ones otherwise.
fn own_page(app: &AppHandle) -> Option<Url> {
    match &app.config().build.dev_url {
        Some(url) if tauri::is_dev() => Some(url.clone()),
        _ => Url::parse("tauri://localhost").ok(),
    }
}

/// Where a new window goes: where the last one of its kind was while that is still on a screen, otherwise near the main
/// window; never exactly over another one, and always all on one screen.
fn place(kept: Option<Frame>, main: Option<Frame>, taken: &[Frame], screens: &[Frame]) -> Option<Frame> {
    let holds = |frame: &Frame, screen: &Frame| {
        let across = (frame.x + frame.width).min(screen.x + screen.width) - frame.x.max(screen.x);
        across >= HOLD && frame.y >= screen.y - 1.0 && frame.y + STEP <= screen.y + screen.height
    };
    let on = |frame: &Frame| screens.iter().find(|screen| holds(frame, screen));
    let (mut frame, screen) = match kept.and_then(|frame| on(&frame).map(|screen| (frame, screen))) {
        Some(found) => found,
        None => {
            let screen = main.as_ref().and_then(on).or(screens.first())?;
            let (width, height) = kept.map_or(USUAL, |frame| (frame.width, frame.height));
            let (x, y) = main.map_or((screen.x, screen.y), |main| (main.x + STEP, main.y + STEP));
            (Frame { x, y, width, height }, screen)
        }
    };
    frame.width = frame.width.max(SMALLEST.0).min(screen.width);
    frame.height = frame.height.max(SMALLEST.1).min(screen.height);
    let inside = |frame: &mut Frame| {
        frame.x = frame.x.min(screen.x + screen.width - frame.width).max(screen.x);
        frame.y = frame.y.min(screen.y + screen.height - frame.height).max(screen.y);
    };
    inside(&mut frame);
    for n in 0..MOST {
        let covers = |other: &Frame| (other.x - frame.x).abs() < STEP / 2.0 && (other.y - frame.y).abs() < STEP / 2.0;
        if !taken.iter().any(covers) {
            break;
        }
        let before = frame;
        frame.x += STEP;
        frame.y += STEP;
        inside(&mut frame);
        if frame == before {
            // The corner is full: start again from the other one.
            frame.x = screen.x + STEP * n as f64;
            frame.y = screen.y;
            inside(&mut frame);
        }
    }
    Some(frame)
}

fn frame_of(window: &WebviewWindow) -> Option<Frame> {
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Frame {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
    })
}

fn screens(app: &AppHandle) -> Vec<Frame> {
    let frame = |monitor: &tauri::Monitor| {
        let area = monitor.work_area();
        let at = area.position.to_logical::<f64>(monitor.scale_factor());
        let size = area.size.to_logical::<f64>(monitor.scale_factor());
        Frame {
            x: at.x,
            y: at.y,
            width: size.width,
            height: size.height,
        }
    };
    app.available_monitors()
        .map(|monitors| monitors.iter().map(frame).collect())
        .unwrap_or_default()
}

fn extras(app: &AppHandle) -> Vec<(Uuid, WebviewWindow)> {
    app.webview_windows()
        .into_iter()
        .filter_map(|(label, window)| Some((id_of(&label)?, window)))
        .collect()
}

/// The main window, made here rather than from the configuration so its page can open the extra ones.
pub(crate) fn main_window(app: &AppHandle, places: PathBuf) -> tauri::Result<()> {
    app.manage(Arc::new(ExtraWindows::new(places)));
    let config = app.config().app.windows.first().cloned().unwrap_or_default();
    let builder = WebviewWindowBuilder::from_config(app, &config)?;
    if !cfg!(target_os = "macos") {
        builder.build()?;
        return Ok(());
    }
    let opener = app.clone();
    builder
        .on_new_window(move |url, features| open(&opener, &url, features))
        .on_page_load(|window, payload| {
            // Every extra window is drawn from this page: when it goes, they do, and the main window is there to be seen.
            if matches!(payload.event(), PageLoadEvent::Started) {
                let app = window.app_handle();
                crate::voice::close(app);
                crate::browser_tabs::close_inside(app);
                let open = extras(app);
                if !open.is_empty() {
                    crate::tray::show_main(app);
                    for (_, extra) in open {
                        close(&extra);
                    }
                }
            }
        })
        .build()?;
    Ok(())
}

fn open(app: &AppHandle, url: &Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    let Some((id, kind)) = own_page(app).and_then(|own| asked(url, &own)) else {
        return NewWindowResponse::Deny;
    };
    let open = extras(app);
    if open.len() >= MOST || open.iter().any(|(other, _)| *other == id) {
        return NewWindowResponse::Deny;
    }
    match build(app, url.clone(), id, kind, features, &open) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(_) => NewWindowResponse::Deny,
    }
}

fn build(
    app: &AppHandle,
    url: Url,
    id: Uuid,
    kind: Page,
    features: NewWindowFeatures,
    open: &[(Uuid, WebviewWindow)],
) -> tauri::Result<WebviewWindow> {
    let state = app.state::<Arc<ExtraWindows>>();
    let kept = state.frames.lock().unwrap().get(&kind).copied();
    let main = app.get_webview_window("main").and_then(|window| frame_of(&window));
    let taken: Vec<Frame> = open.iter().filter_map(|(_, window)| frame_of(window)).collect();
    // The main window's own look (its title bar, throttling and drops), with nothing loaded: the page's `window.open`
    // brings the address.
    let mut config = app.config().app.windows.first().cloned().unwrap_or_default();
    config.label = label(id);
    config.url = WebviewUrl::External(Url::parse("about:blank").expect("a fixed address"));
    let loaded = Arc::new(AtomicBool::new(false));
    let once = loaded.clone();
    let mut builder = WebviewWindowBuilder::from_config(app, &config)?
        .window_features(features)
        .visible(false)
        .min_inner_size(SMALLEST.0, SMALLEST.1)
        // Its own page, once: a reload would empty a window that is drawn from elsewhere.
        .on_navigation(move |to| !loaded.load(Ordering::SeqCst) && (to.as_str() == "about:blank" || *to == url))
        .on_page_load(move |_, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) && payload.url().path() == PAGE {
                once.store(true, Ordering::SeqCst);
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        // The page's title, for the Window menu and Mission Control.
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title.chars().take(TITLE_LIMIT).collect::<String>());
        });
    builder = match place(kept, main, &taken, &screens(app)) {
        Some(frame) => builder.inner_size(frame.width, frame.height).position(frame.x, frame.y),
        None => builder.inner_size(USUAL.0, USUAL.1),
    };
    let window = builder.build()?;
    state.kinds.lock().unwrap().insert(id, kind);
    Ok(window)
}

/// Keeps where the window is, for the next one of its kind.
fn remember(app: &AppHandle, window: &WebviewWindow) {
    let Some(state) = app.try_state::<Arc<ExtraWindows>>() else {
        return;
    };
    let Some(kind) = id_of(window.label()).and_then(|id| state.kinds.lock().unwrap().get(&id).copied()) else {
        return;
    };
    // Full screen and minimized are how it was at that moment, not where it belongs.
    if window.is_fullscreen().unwrap_or(false) || window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
        return;
    }
    let Some(frame) = frame_of(window) else { return };
    let mut frames = state.frames.lock().unwrap();
    if frames.insert(kind, frame) != Some(frame) {
        if let Ok(text) = serde_json::to_vec(&*frames) {
            // Not kept is the usual place next time, nothing worse.
            let _ = crate::restore::write_atomically(&state.path, &text);
        }
    }
}

fn close(window: &WebviewWindow) {
    remember(window.app_handle(), window);
    let _ = window.destroy();
}

pub(crate) fn on_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    if window.label() == "main" {
        if matches!(event, WindowEvent::Destroyed) {
            close_all(app);
        }
        return;
    }
    let Some(id) = id_of(window.label()) else { return };
    match event {
        WindowEvent::CloseRequested { .. } => {
            if let Some(window) = app.get_webview_window(window.label()) {
                remember(app, &window);
            }
        }
        WindowEvent::Destroyed => {
            let Some(state) = app.try_state::<Arc<ExtraWindows>>() else {
                return;
            };
            state.kinds.lock().unwrap().remove(&id);
            if state.ending.load(Ordering::SeqCst) {
                return;
            }
            let _ = app.emit_to("main", "windows://closed", json!({ "id": id }));
            let others = extras(app).iter().any(|(other, _)| *other != id);
            if !others && state.waiting.swap(false, Ordering::SeqCst) {
                if let Some(main) = app.get_webview_window("main").filter(|main| !main.is_visible().unwrap_or(true)) {
                    // The main window's close, held for this one: it asks again, as if pressed now.
                    let _ = main.close();
                }
            }
        }
        _ => {}
    }
}

/// The main window would close and the app quit. With an extra window open it only goes away, as it does while an
/// agent works, and closes for good when the last extra one does.
pub(crate) fn hold_main(app: &AppHandle, closing: bool) -> bool {
    let Some(state) = app.try_state::<Arc<ExtraWindows>>() else {
        return false;
    };
    let hold = closing && !extras(app).is_empty();
    state.waiting.store(hold, Ordering::SeqCst);
    hold
}

/// Every extra window, at quit.
pub(crate) fn close_all(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<ExtraWindows>>() {
        state.ending.store(true, Ordering::SeqCst);
    }
    for (_, window) in extras(app) {
        close(&window);
    }
}

/// The extra window in front, for a native question to attach to.
pub(crate) fn focused<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.webview_windows()
        .into_iter()
        .find(|(label, window)| id_of(label).is_some() && window.is_focused().unwrap_or(false))
        .map(|(_, window)| window)
}

fn gone() -> Failure {
    Failure::new("windowGone", "That window is closed.")
}

fn window_of(app: &AppHandle, id: Uuid) -> Result<WebviewWindow, Failure> {
    app.get_webview_window(&label(id)).ok_or_else(gone)
}

/// Whether this computer can have extra windows.
#[tauri::command]
pub(crate) fn window_support() -> bool {
    cfg!(target_os = "macos")
}

/// Before the page opens one: there's room, and the main window is on a screen, which WebKit needs.
#[tauri::command]
pub(crate) fn window_prepare(app: AppHandle) -> Result<(), Failure> {
    if !cfg!(target_os = "macos") {
        return Err(Failure::new(
            "windowsUnsupported",
            "Vix Code opens more windows only on a Mac for now.",
        ));
    }
    if extras(&app).len() >= MOST {
        return Err(Failure::new(
            "tooManyWindows",
            &format!("{MOST} windows are open. Close one to open another."),
        ));
    }
    let main = app.get_webview_window("main").ok_or_else(gone)?;
    if !main.is_visible().unwrap_or(false) || main.is_minimized().unwrap_or(true) {
        crate::tray::show_main(&app);
    }
    match main.current_monitor() {
        Ok(Some(_)) => Ok(()),
        _ => Err(Failure::new(
            "windowFailed",
            "The window couldn’t be opened. The page is still here.",
        )),
    }
}

/// Drawn: it can be seen.
#[tauri::command]
pub(crate) fn window_show(app: AppHandle, id: Uuid) -> Result<(), Failure> {
    let window = window_of(&app, id)?;
    window
        .show()
        .and_then(|()| window.set_focus())
        .map_err(|_| Failure::new("windowFailed", "The window couldn’t be opened. The page is still here."))
}

#[tauri::command]
pub(crate) fn window_close(app: AppHandle, id: Uuid) {
    if let Some(window) = app.get_webview_window(&label(id)) {
        close(&window);
    }
}

/// Brings an extra window forward, or the main one without an id.
#[tauri::command]
pub(crate) fn window_focus(app: AppHandle, id: Option<Uuid>) -> Result<(), Failure> {
    let Some(id) = id else {
        crate::tray::show_main(&app);
        return Ok(());
    };
    let window = window_of(&app, id)?;
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Its top row was pressed: the window moves with the pointer, or zooms and back on a double click.
#[tauri::command]
pub(crate) fn window_drag(app: AppHandle, id: Uuid, zoom: bool) -> Result<(), Failure> {
    let window = window_of(&app, id)?;
    let _ = if !zoom {
        window.start_dragging()
    } else if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
    } else {
        window.maximize()
    };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0b9d2c4e-1f7a-4c5d-8e6f-1234567890ab";

    fn frame(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    #[test]
    fn only_the_apps_own_empty_page_opens() {
        let own = Url::parse("tauri://localhost").unwrap();
        let ask = |address: &str| asked(&Url::parse(address).unwrap(), &own);
        assert_eq!(
            ask(&format!("tauri://localhost/window.html?w={ID}&kind=thread")),
            Some((ID.parse().unwrap(), Page::Thread))
        );
        assert_eq!(
            ask(&format!("tauri://localhost/window.html?w={ID}&kind=pull")).unwrap().1,
            Page::Pull
        );
        for refused in [
            format!("tauri://localhost/index.html?w={ID}&kind=thread"),
            format!("tauri://localhost/?w={ID}&kind=thread"),
            format!("tauri://elsewhere/window.html?w={ID}&kind=thread"),
            format!("https://localhost/window.html?w={ID}&kind=thread"),
            format!("https://example.com/window.html?w={ID}&kind=thread"),
            format!("tauri://localhost/window.html?w={ID}&kind=settings"),
            format!("tauri://localhost/window.html?w={ID}&kind=thread&more=1"),
            format!("tauri://localhost/window.html?w={ID}&kind=thread#x"),
            format!("tauri://localhost/window.html?w={}&kind=thread", ID.to_uppercase()),
            "tauri://localhost/window.html?w=1&kind=thread".into(),
            "tauri://localhost/window.html".into(),
            "about:blank".into(),
            "file:///window.html".into(),
            "javascript:alert(1)".into(),
        ] {
            assert_eq!(ask(&refused), None, "{refused}");
        }
        // A debug run's pages are the development server's, on its own port only.
        let dev = Url::parse("http://localhost:1420").unwrap();
        let page = |port| Url::parse(&format!("http://localhost:{port}/window.html?w={ID}&kind=tasks")).unwrap();
        assert!(asked(&page(1420), &dev).is_some());
        assert!(asked(&page(3000), &dev).is_none());
    }

    #[test]
    fn a_label_names_one_window_and_no_other_kind_of_window_is_one() {
        let id: Uuid = ID.parse().unwrap();
        assert_eq!(id_of(&label(id)), Some(id));
        for other in [
            "main",
            "extra-",
            "extra-1",
            &format!("preview-{ID}"),
            &format!("extra-{}", ID.to_uppercase()),
        ] {
            assert_eq!(id_of(other), None, "{other}");
        }
    }

    #[test]
    fn a_window_opens_where_the_last_one_was_and_comes_back_from_a_screen_that_is_gone() {
        let laptop = frame(0.0, 25.0, 1440.0, 875.0);
        let beside = frame(1440.0, 0.0, 2560.0, 1440.0);
        let main = Some(frame(100.0, 60.0, 1280.0, 820.0));
        let kept = frame(2000.0, 200.0, 1100.0, 900.0);
        assert_eq!(place(Some(kept), main, &[], &[laptop, beside]), Some(kept));

        let back = place(Some(kept), main, &[], &[laptop]).unwrap();
        assert!(back.x >= laptop.x && back.x + back.width <= laptop.x + laptop.width, "{back:?}");
        assert!(back.y >= laptop.y && back.y + back.height <= laptop.y + laptop.height, "{back:?}");
        assert_eq!(back.width, 1100.0, "its size is kept where it fits");
        assert_eq!(back.height, 875.0);

        // Never seen before: near the main window, on the main window's screen.
        let near = place(None, Some(frame(1800.0, 100.0, 1280.0, 820.0)), &[], &[laptop, beside]).unwrap();
        assert_eq!((near.x, near.y, near.width, near.height), (1828.0, 128.0, 960.0, 760.0));
        // Only a sliver of it left on the screen counts as gone; a top row above the screen can't be held.
        assert!(place(Some(frame(1400.0, 100.0, 900.0, 700.0)), main, &[], &[laptop]).unwrap().x <= 540.0);
        assert!(place(Some(frame(100.0, -300.0, 900.0, 700.0)), main, &[], &[laptop]).unwrap().y >= 25.0);
        assert_eq!(place(None, main, &[], &[]), None);
    }

    #[test]
    fn windows_dont_open_exactly_over_each_other() {
        let screen = frame(0.0, 25.0, 1440.0, 875.0);
        for kept in [None, Some(frame(480.0, 140.0, 960.0, 760.0)), Some(frame(0.0, 25.0, 1440.0, 875.0))] {
            let mut open: Vec<Frame> = Vec::new();
            for _ in 0..MOST {
                let next = place(kept, Some(frame(80.0, 40.0, 1280.0, 820.0)), &open, &[screen]).unwrap();
                assert!(next.x >= 0.0 && next.y >= 25.0 && next.x + next.width <= 1440.0 && next.y + next.height <= 900.0);
                open.push(next);
            }
            if kept.is_none_or(|kept| kept.width < screen.width) {
                assert!(open[0] != open[1] && open[1] != open[2], "{open:?}");
            }
        }
    }

    #[test]
    fn a_damaged_places_file_is_the_usual_place() {
        assert!(read("").is_empty());
        assert!(read("[1]").is_empty());
        assert!(read(r#"{"thread":{"x":0,"y":0,"width":-5,"height":10}}"#).is_empty());
        assert!(read(r#"{"thread":{"x":1e300,"y":0,"width":5,"height":10}}"#).is_empty());
        let kept = read(r#"{"thread":{"x":10,"y":20,"width":900,"height":700}}"#);
        assert_eq!(kept[&Page::Thread], frame(10.0, 20.0, 900.0, 700.0));
        assert_eq!(read(&serde_json::to_string(&kept).unwrap()), kept);
    }
}
