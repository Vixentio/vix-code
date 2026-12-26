//! A lane's preview in a window of its own (macOS), and picking an element in it to describe to the agent
//! (`docs/security-notes.md` › The preview window).
//!
//! A dev server's page is untrusted content. It never goes into the main window (whose content security policy and
//! capability file stay as they are); it gets a separate window, labelled `preview-<thread>`, that no capability file
//! names. Tauri decides IPC for a webview by its URL: a page that isn't the app's own (`tauri://localhost`) is a remote
//! origin, and a remote origin reaches no app command, plugin command or event unless a capability lists its URL under
//! `remote`, which none does (`tests/capabilities.rs`, and `ipc_tests` below against the real compiled ACL). So the
//! window must never show the app's own origin: navigation (every frame's) is pinned to the lane's address, new windows
//! and downloads are refused, nothing is injected, its storage is its own and kept in memory only.
//!
//! The address is Rust's: the lane's own dev port while its server runs (`Environments::running_port`), checked by
//! `pinned_address`. The main window names only the lane. Reload, Pick and Close are the main window's controls,
//! each a command taking the lane's id; the preview window has only its native title bar.
//!
//! Design mode: a pick also carries the element's computed styles, the React component that drew it with its source
//! file and line (a dev build's own record, read in the page's world and shown only when the file is inside the lane's
//! copy) and a picture of just that element, taken with WebKit's own snapshot and kept as an ordinary attachment
//! (`preview_design.rs`, `attachments.rs`).

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;
use url::{Host, Url};
use uuid::Uuid;

use crate::attachments::{self, Attachment};
use crate::commands::AppState;
use crate::failure::Failure;
use crate::preview_design::{
    clean_component, clean_styles, mark, original_position, shot_area, shot_name, shot_ok, Component, Source, Style, MODULE_LIMIT,
};

const LABEL_PREFIX: &str = "preview-";
/// The most the picker's answer may be, as text, before it is even parsed.
pub(crate) const DESCRIPTOR_LIMIT: usize = 8 * 1024;
/// The picker gives up by itself at 60 s; Rust waits a little longer so the page's own answer wins.
const PICK_WAIT: Duration = Duration::from_secs(65);
/// How often an open window checks that its lane still serves the address it shows.
const WATCH: Duration = Duration::from_millis(750);
const TITLE_LIMIT: usize = 80;

/// The picker, run in its own content world (`preview_picker.js`). Fixed text: nothing from the page or the main
/// window is ever added to it.
const PICKER: &str = include_str!("preview_picker.js");
/// The component reader, run in the page's world after a pick (`preview_source.js`). Fixed text; its one argument is
/// the picker's mark, checked to be 32 hex characters.
const READER: &str = include_str!("preview_source.js");
/// How long the picture and the component reader each may take before the pick goes without them.
const EXTRA_WAIT: Duration = Duration::from_secs(3);

/// The window's label for a lane: one window per lane.
pub(crate) fn label(thread: Uuid) -> String {
    format!("{LABEL_PREFIX}{}", thread.as_hyphenated())
}

/// The lane a preview window's label names; only the exact form `label` makes.
pub(crate) fn thread_of(window: &str) -> Option<Uuid> {
    let thread: Uuid = window.strip_prefix(LABEL_PREFIX)?.parse().ok()?;
    (label(thread) == window).then_some(thread)
}

fn refused_address() -> Failure {
    Failure::new(
        "previewAddressRefused",
        "Vix Code opens a preview window only for this agent's own address on this computer.",
    )
}

/// The address rule: plain `http`, host exactly `127.0.0.1` or `localhost`, no user or password, and exactly the
/// lane's port. Never one of the app's own origins (`own`: the development server address a debug build loads its
/// window from, which Tauri treats as the app itself). A path and query are kept.
pub(crate) fn pinned_address(address: &str, port: u16, own: &[Url]) -> Result<Url, Failure> {
    let url = Url::parse(address).map_err(|_| refused_address())?;
    let loopback = matches!(url.host(), Some(Host::Domain("localhost")) | Some(Host::Ipv4(Ipv4Addr::LOCALHOST)));
    if url.scheme() != "http"
        || !loopback
        || !url.username().is_empty()
        || url.password().is_some()
        || port == 0
        || url.port() != Some(port)
    {
        return Err(refused_address());
    }
    let app = |origin: &Url| {
        origin.origin() == url.origin()
            || (matches!(origin.host_str(), Some("localhost" | "127.0.0.1")) && origin.port_or_known_default() == Some(port))
    };
    if own.iter().any(app) {
        return Err(refused_address());
    }
    Ok(url)
}

/// The navigation rule, for the window and every frame in it: the pinned origin only (a `blob:` the page made itself
/// has its origin), and an empty frame (`about:blank`, `about:srcdoc`, which run as their parent). Anything else
/// (another site, another port, the app's own `tauri:` or `ipc:` pages, `file:`, `data:`) is cancelled and opened
/// nowhere. Opaque origins never compare equal.
pub(crate) fn navigation_allowed(pinned: &Url, url: &Url) -> bool {
    matches!(url.as_str(), "about:blank" | "about:srcdoc") || url.origin() == pinned.origin()
}

fn unreadable() -> Failure {
    Failure::new("pickUnreadable", "The page's description of that element couldn't be read.")
}

/// One line of the page's words: control and invisible formatting characters removed, runs of white space made one
/// space, trimmed, at most `max` characters. None when nothing is left.
pub(crate) fn line(value: Option<&Value>, max: usize) -> Option<String> {
    let text = value?.as_str()?;
    let mut out = String::new();
    let (mut count, mut space) = (0, false);
    for c in text.chars() {
        if c.is_whitespace() {
            space = count > 0;
            continue;
        }
        if c.is_control() || invisible(c) {
            continue;
        }
        if count + usize::from(space) >= max {
            break;
        }
        if space {
            out.push(' ');
            count += 1;
            space = false;
        }
        out.push(c);
        count += 1;
    }
    (!out.is_empty()).then_some(out)
}

/// Zero-width and direction-changing characters: they'd make the words read differently from what they are.
fn invisible(c: char) -> bool {
    matches!(c, '\u{00AD}' | '\u{061C}' | '\u{180E}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

fn lines(value: Option<&Value>, count: usize, max: usize) -> Vec<String> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    items.iter().filter_map(|item| line(Some(item), max)).take(count).collect()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Bounds {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) viewport_width: f64,
    pub(crate) viewport_height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Attribute {
    name: String,
    value: String,
}

/// What the main window gets of a picked element: plain data, each field bounded, nothing else of the page's answer.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Picked {
    tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    classes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(rename = "box", skip_serializing_if = "Option::is_none")]
    bounds: Option<Bounds>,
    path: Vec<String>,
    attributes: Vec<Attribute>,
    /// Design mode: the allow-listed computed styles.
    styles: Vec<Style>,
    /// Design mode: the React component, from a dev build (filled after the pick, never from the picker's answer).
    #[serde(skip_serializing_if = "Option::is_none")]
    component: Option<Component>,
    /// The picker's mark on the element, for the component reader only; never sent to the window.
    #[serde(skip)]
    mark: Option<String>,
}

fn number(value: &Value, key: &str) -> Option<f64> {
    let n = value.get(key)?.as_f64()?;
    n.is_finite().then(|| (n.clamp(-1e6, 1e6) * 10.0).round() / 10.0)
}

fn attribute_name(name: &str) -> bool {
    match name.strip_prefix("data-vixentio-") {
        Some(rest) => (1..=40).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        None => name == "data-source" || name == "data-component",
    }
}

/// The picker's answer is the page's: hostile text. Refused past 8 KB or when it isn't an object with a plain tag
/// name; otherwise only the listed fields, each bounded and cleaned. Wrong types drop the field, extra fields are
/// ignored, and nesting past serde_json's own limit is refused before anything is read.
pub(crate) fn clean_descriptor(raw: &str) -> Result<Picked, Failure> {
    if raw.len() > DESCRIPTOR_LIMIT {
        return Err(unreadable());
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| unreadable())?;
    let object = value.as_object().ok_or_else(unreadable)?;
    let tag = object.get("tag").and_then(Value::as_str).unwrap_or_default();
    let plain = (1..=32).contains(&tag.len())
        && tag.as_bytes()[0].is_ascii_lowercase()
        && tag.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !plain {
        return Err(unreadable());
    }
    let bounds = object.get("box").filter(|b| b.is_object()).and_then(|b| {
        Some(Bounds {
            x: number(b, "x")?,
            y: number(b, "y")?,
            width: number(b, "width")?.max(0.0),
            height: number(b, "height")?.max(0.0),
            viewport_width: number(b, "viewportWidth")?.max(0.0),
            viewport_height: number(b, "viewportHeight")?.max(0.0),
        })
    });
    let attributes = object
        .get("attributes")
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .filter(|(name, _)| attribute_name(name))
                .filter_map(|(name, value)| {
                    Some(Attribute {
                        name: name.clone(),
                        value: line(Some(value), 120)?,
                    })
                })
                .take(4)
                .collect()
        })
        .unwrap_or_default();
    Ok(Picked {
        tag: tag.to_string(),
        id: line(object.get("id"), 100),
        classes: lines(object.get("classes"), 6, 60),
        role: line(object.get("role"), 40),
        name: line(object.get("name"), 120),
        text: line(object.get("text"), 200),
        bounds,
        path: lines(object.get("path"), 6, 60),
        attributes,
        styles: clean_styles(object.get("styles")),
        component: None,
        mark: mark(object.get("mark")),
    })
}

/// A picture of the picked element, kept like a pasted one: in a draft folder of its own, under Rust's name.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Shot {
    draft: Uuid,
    #[serde(flatten)]
    attachment: Attachment,
}

/// How a pick ended, for the main window.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub(crate) enum PickOutcome {
    Picked {
        element: Box<Picked>,
        #[serde(skip_serializing_if = "Option::is_none")]
        shot: Option<Shot>,
    },
    /// Escape, the 60 s limit, or the person closed the window.
    Cancelled,
    /// The page navigated away (or reloaded) while picking.
    Navigated,
}

/// What the picker's run answered, before cleaning: its text (null when it was cancelled), or WebKit's error.
// Only macOS runs the picker, so only there is an answer's text ever made.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum Answer {
    Text(String),
    Nothing,
    Failed,
    Navigated,
}

fn outcome(answer: Answer) -> Result<PickOutcome, Failure> {
    match answer {
        Answer::Text(text) => clean_descriptor(&text).map(|element| PickOutcome::Picked {
            element: Box::new(element),
            shot: None,
        }),
        Answer::Nothing => Ok(PickOutcome::Cancelled),
        Answer::Navigated => Ok(PickOutcome::Navigated),
        Answer::Failed => Err(Failure::new(
            "pickFailed",
            "Picking didn't work on this page. Reload it and try again.",
        )),
    }
}

struct Open {
    pinned: Url,
    port: u16,
    /// Which window this is: a lane's earlier window, closing late, never forgets its newer one.
    window: u64,
    pick: Option<(u64, oneshot::Sender<Answer>)>,
}

/// The open preview windows, by lane.
#[derive(Default)]
pub(crate) struct PreviewWindows {
    open: Mutex<HashMap<Uuid, Open>>,
    next: Mutex<u64>,
}

impl PreviewWindows {
    fn next_id(&self) -> u64 {
        let mut next = self.next.lock().unwrap();
        *next += 1;
        *next
    }

    fn end_pick(&self, thread: Uuid, id: Option<u64>, answer: Answer) {
        let mut open = self.open.lock().unwrap();
        let Some(entry) = open.get_mut(&thread) else { return };
        if id.is_none_or(|id| entry.pick.as_ref().is_some_and(|(current, _)| *current == id)) {
            if let Some((_, send)) = entry.pick.take() {
                let _ = send.send(answer);
            }
        }
    }

    fn forget(&self, thread: Uuid) {
        self.open.lock().unwrap().remove(&thread);
    }

    /// The lane's window `window` went: its pick ends with nothing and it is forgotten. False when a newer window of
    /// the lane is the one open.
    fn closed(&self, thread: Uuid, window: u64) -> bool {
        let mut open = self.open.lock().unwrap();
        if open.get(&thread).is_none_or(|entry| entry.window != window) {
            return false;
        }
        if let Some((_, send)) = open.remove(&thread).and_then(|entry| entry.pick) {
            let _ = send.send(Answer::Nothing);
        }
        true
    }
}

/// What this computer offers: the window (macOS), and picking (WebKit's content worlds, checked at run time).
#[derive(Debug, Serialize)]
pub(crate) struct Support {
    window: bool,
    pick: bool,
}

fn unsupported() -> Failure {
    Failure::new(
        "previewWindowUnsupported",
        "The preview window is available on macOS. Open the preview in your browser.",
    )
}

fn not_open() -> Failure {
    Failure::new("previewWindowClosed", "The preview window isn't open.")
}

/// The app's own origins, which a preview may never be: a debug build's development server.
pub(crate) fn own_origins(app: &AppHandle) -> Vec<Url> {
    match &app.config().build.dev_url {
        Some(url) => vec![url.clone()],
        None => Vec::new(),
    }
}

/// The lane's dev port, while its server runs.
pub(crate) async fn running_port(state: &AppState, thread: Uuid) -> Result<u16, Failure> {
    // Debug builds only (never compiled into a release): a real-app check can show a stand-in page on a loopback port
    // it serves itself, so the native window and the picker are exercised without trusting a project file by hand.
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("VIXCODE_TEST_PREVIEW_PORT").ok().and_then(|port| port.parse().ok()) {
        return Ok(port);
    }
    state.engine.session().await?.environments.running_port(thread)
}

fn title(name: &str) -> String {
    let name = line(Some(&Value::String(name.to_string())), TITLE_LIMIT).unwrap_or_else(|| "Agent".into());
    format!("{name} · preview")
}

#[tauri::command]
pub(crate) fn preview_support() -> Support {
    Support {
        window: cfg!(target_os = "macos"),
        pick: macos_pick_available(),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn macos_pick_available() -> bool {
    macos::can_pick()
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn macos_pick_available() -> bool {
    false
}

/// Opens the lane's preview window, or brings it forward. `name` is only the window's title (the lane's name, one
/// line, bounded); the address is Rust's.
#[tauri::command]
pub(crate) async fn preview_open_window(
    app: AppHandle,
    state: State<'_, AppState>,
    windows: State<'_, Arc<PreviewWindows>>,
    thread: Uuid,
    name: String,
) -> Result<(), Failure> {
    if !cfg!(target_os = "macos") {
        return Err(unsupported());
    }
    let port = running_port(&state, thread).await?;
    let pinned = pinned_address(&format!("http://127.0.0.1:{port}/"), port, &own_origins(&app))?;
    let label = label(thread);
    if let Some(window) = app.get_webview_window(&label) {
        let same = windows.open.lock().unwrap().get(&thread).is_some_and(|open| open.port == port);
        if same {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            return Ok(());
        }
        let _ = window.destroy();
        windows.forget(thread);
    }
    let allowed = pinned.clone();
    let loads = windows.inner().clone();
    let window = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::External(pinned.clone()))
        .title(title(&name))
        .inner_size(1120.0, 800.0)
        .min_inner_size(360.0, 280.0)
        .on_navigation(move |url| navigation_allowed(&allowed, url))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(move |_, payload| {
            // A reload or navigation while picking ends the pick: the picker's page is gone.
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                loads.end_pick(thread, None, Answer::Navigated);
            }
        })
        // Its cookies and storage live in memory, apart from the app's, and go with the window.
        .incognito(true)
        // Files dropped on it are the page's business, never the app's.
        .disable_drag_drop_handler()
        .devtools(cfg!(debug_assertions))
        .build()
        .map_err(|_| Failure::new("previewWindowFailed", "Vix Code couldn't open the preview window."))?;
    let generation = windows.next_id();
    windows.open.lock().unwrap().insert(
        thread,
        Open {
            pinned,
            port,
            window: generation,
            pick: None,
        },
    );
    let closed = windows.inner().clone();
    let events = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) && closed.closed(thread, generation) {
            let _ = events.emit_to("main", "preview://closed", json!({ "thread": thread }));
        }
    });
    watch(app.clone(), thread, port);
    Ok(())
}

/// Whether the lane's open window is still the one on `port` (a watcher's own window).
fn watches(windows: &PreviewWindows, thread: Uuid, port: u16) -> bool {
    windows.open.lock().unwrap().get(&thread).is_some_and(|open| open.port == port)
}

/// Closes the window once its lane stops serving the address it shows: the server stopped or failed, the lane was
/// archived, the engine went away.
fn watch(app: AppHandle, thread: Uuid, port: u16) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(WATCH).await;
            let Some(window) = app.get_webview_window(&label(thread)) else {
                return;
            };
            // The lane's window was opened again on another port meanwhile: that one has its own watcher, and this
            // one must not close it for showing a port this one never knew.
            if !watches(&app.state::<Arc<PreviewWindows>>(), thread, port) {
                return;
            }
            let state = app.state::<AppState>();
            if running_port(&state, thread).await.ok() != Some(port) {
                let _ = window.destroy();
                return;
            }
        }
    });
}

fn window_of(app: &AppHandle, thread: Uuid) -> Result<tauri::WebviewWindow, Failure> {
    app.get_webview_window(&label(thread)).ok_or_else(not_open)
}

#[tauri::command]
pub(crate) async fn preview_reload(app: AppHandle, windows: State<'_, Arc<PreviewWindows>>, thread: Uuid) -> Result<(), Failure> {
    let window = window_of(&app, thread)?;
    let pinned = windows
        .open
        .lock()
        .unwrap()
        .get(&thread)
        .map(|open| open.pinned.clone())
        .ok_or_else(not_open)?;
    // A page that went somewhere it can't be reloaded from goes back to the lane's address.
    let current = window
        .url()
        .ok()
        .filter(|url| navigation_allowed(&pinned, url) && url.scheme() == "http");
    let done = match current {
        Some(_) => window.reload(),
        None => window.navigate(pinned),
    };
    done.map_err(|_| Failure::new("previewWindowFailed", "The preview couldn't reload."))
}

#[tauri::command]
pub(crate) async fn preview_close(app: AppHandle, thread: Uuid) -> Result<(), Failure> {
    if let Some(window) = app.get_webview_window(&label(thread)) {
        window
            .destroy()
            .map_err(|_| Failure::new("previewWindowFailed", "The preview window couldn't close."))?;
    }
    Ok(())
}

/// Every preview window, at quit.
pub(crate) fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if thread_of(&label).is_some() {
            let _ = window.destroy();
        }
    }
}

/// Picks an element in the lane's preview: the person clicks one in that window (Escape cancels). Answers the cleaned
/// description, or how it ended.
#[tauri::command]
pub(crate) async fn preview_pick(app: AppHandle, windows: State<'_, Arc<PreviewWindows>>, thread: Uuid) -> Result<PickOutcome, Failure> {
    if !macos_pick_available() {
        return Err(Failure::new("pickUnsupported", "Picking an element needs a newer macOS."));
    }
    let window = window_of(&app, thread)?;
    let (send, answer) = oneshot::channel();
    let id = windows.next_id();
    {
        let mut open = windows.open.lock().unwrap();
        let entry = open.get_mut(&thread).ok_or_else(not_open)?;
        if entry.pick.is_some() {
            return Err(Failure::new(
                "pickBusy",
                "Already picking in this preview. Click an element there, or press Esc.",
            ));
        }
        entry.pick = Some((id, send));
    }
    let _ = window.set_focus();
    let ending = windows.inner().clone();
    if let Err(failure) = run_picker(&window, move |answer| ending.end_pick(thread, Some(id), answer)) {
        windows.end_pick(thread, Some(id), Answer::Failed);
        return Err(failure);
    }
    let answer = tokio::time::timeout(PICK_WAIT, answer).await;
    windows.end_pick(thread, Some(id), Answer::Nothing);
    let Ok(Ok(answer)) = answer else {
        return Ok(PickOutcome::Cancelled);
    };
    finish_pick(&app, &window, thread, answer).await
}

/// What a pick answered, cleaned, with its picture and the React component that drew it (design mode). Shared by the
/// preview window and the lane browser (`browser.rs`): `window` is the one the person picked in.
pub(crate) async fn finish_pick(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    thread: Uuid,
    answer: Answer,
) -> Result<PickOutcome, Failure> {
    let mut picked = outcome(answer)?;
    if let PickOutcome::Picked { element, shot } = &mut picked {
        *shot = picture(app, window, element).await;
        if let Some(mark) = element.mark.take() {
            let copy = app
                .try_state::<Arc<crate::terminal::Terminals>>()
                .and_then(|terminals| terminals.lane_copy(thread));
            element.component = read_component(window, &mark)
                .await
                .and_then(|text| clean_component(&text, copy.as_deref()));
            let source = element.component.as_mut().and_then(|component| component.source.as_mut());
            if let (Some(source), Some(state)) = (source.filter(|source| source.approximate), app.try_state::<AppState>()) {
                if let Ok(port) = running_port(&state, thread).await {
                    map_to_file(source, port).await;
                }
            }
        }
    }
    Ok(picked)
}

/// A line read from the dev build's stack is a spot in the module the dev server served, not in the file: Vite's
/// transform adds lines. This reads that module from the lane's own dev server (`127.0.0.1` on its port, the path and
/// query the stack named, no redirects, bounded in time and size) and maps the spot through its inline source map
/// (`original_position`). The source stays as the stack said when anything fails; the module is only read.
async fn map_to_file(source: &mut Source, port: u16) {
    let Some(address) = source.served.as_deref() else {
        return;
    };
    let Some(module) = served_module(port, address).await else {
        return;
    };
    if let Some((line, column)) = original_position(&module, &source.path, source.line, source.column) {
        source.line = line;
        source.column = Some(column);
        source.approximate = false;
    }
}

async fn served_module(port: u16, address: &str) -> Option<String> {
    if !address.starts_with('/') {
        return None;
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(EXTRA_WAIT)
        .build()
        .ok()?;
    let mut response = client.get(format!("http://127.0.0.1:{port}{address}")).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > MODULE_LIMIT {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).ok()
}

/// The picked element's picture, kept as an attachment in a draft of its own; None when the element is off screen or
/// too small, WebKit didn't answer in time, or the picture isn't a bounded PNG. A pick never fails for want of it.
async fn picture(app: &AppHandle, window: &tauri::WebviewWindow, element: &Picked) -> Option<Shot> {
    let area = shot_area(element.bounds.as_ref()?)?;
    let bytes = snapshot(window, area).await.filter(|bytes| shot_ok(bytes))?;
    let store = app.try_state::<Arc<attachments::Store>>()?.inner().clone();
    let draft = Uuid::new_v4();
    let name = shot_name(&element.tag);
    let attachment = tauri::async_runtime::spawn_blocking(move || store.add(draft, &name, &bytes))
        .await
        .ok()?
        .ok()?;
    Some(Shot { draft, attachment })
}

#[cfg(target_os = "macos")]
async fn snapshot(window: &tauri::WebviewWindow, area: crate::preview_design::ShotArea) -> Option<Vec<u8>> {
    let (send, answer) = oneshot::channel();
    window
        .with_webview(move |webview| {
            macos::snapshot(webview.inner(), &area, move |bytes| {
                let _ = send.send(bytes);
            })
        })
        .ok()?;
    tokio::time::timeout(EXTRA_WAIT, answer).await.ok()?.ok()?
}

#[cfg(not(target_os = "macos"))]
async fn snapshot(_window: &tauri::WebviewWindow, _area: crate::preview_design::ShotArea) -> Option<Vec<u8>> {
    None
}

/// The component reader's answer for the element the picker marked (the page's words); None when it found no
/// component or didn't answer in time.
#[cfg(target_os = "macos")]
async fn read_component(window: &tauri::WebviewWindow, mark: &str) -> Option<String> {
    let (send, answer) = oneshot::channel();
    let mark = mark.to_string();
    window
        .with_webview(move |webview| {
            macos::read(webview.inner(), READER, &mark, move |answer| {
                let _ = send.send(answer);
            })
        })
        .ok()?;
    match tokio::time::timeout(EXTRA_WAIT, answer).await.ok()?.ok()? {
        Answer::Text(text) => Some(text),
        _ => None,
    }
}

#[cfg(not(target_os = "macos"))]
async fn read_component(_window: &tauri::WebviewWindow, _mark: &str) -> Option<String> {
    let _ = READER;
    None
}

/// The picker as it runs. A release build runs the file as it is: only a click a person really made picks. A debug
/// build started for a real-app check (`VIXCODE_TEST_PREVIEW_PORT`, its own stand-in page) also takes that page's
/// scripted click, because nothing can make a real pointer click from a test without asking the person for access.
#[cfg(target_os = "macos")]
fn picker_script() -> std::borrow::Cow<'static, str> {
    #[cfg(debug_assertions)]
    if std::env::var_os("VIXCODE_TEST_PREVIEW_PORT").is_some() {
        return PICKER.replace("!event.isTrusted", "false").into();
    }
    PICKER.into()
}

/// Runs the picker in `window`; `done` gets its answer once. Errs (and `done` is dropped) when it couldn't start.
#[cfg(target_os = "macos")]
pub(crate) fn run_picker(window: &tauri::WebviewWindow, done: impl FnOnce(Answer) + Send + 'static) -> Result<(), Failure> {
    window
        .with_webview(move |webview| {
            macos::pick(webview.inner(), &picker_script(), done);
        })
        .map_err(|_| Failure::new("pickFailed", "Picking didn't start. Reload the page and try again."))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn run_picker(_window: &tauri::WebviewWindow, _done: impl FnOnce(Answer) + Send + 'static) -> Result<(), Failure> {
    let _ = PICKER;
    Err(Failure::new("pickUnsupported", "Picking an element needs macOS."))
}

/// WKWebView on the main thread (Tauri's `with_webview` runs there), through objc2's `msg_send!` as the debug test
/// hook does (`test_hook.rs`). The picker runs in a content world of Vix Code's own: `+[WKContentWorld worldWithName:]`
/// keeps its functions and variables out of the page's reach (they share only the DOM). The component reader runs in
/// `+[WKContentWorld pageWorld]`, where React keeps its fibers, with the mark as its one argument. `inFrame: nil` is the
/// main frame. The picture is `-[WKWebView takeSnapshotWithConfiguration:completionHandler:]` of the element's box,
/// made a PNG through AppKit's `NSBitmapImageRep`. WebKit calls each completion handler once, on the main thread.
#[cfg(target_os = "macos")]
pub(crate) mod macos {
    use std::ffi::c_void;
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSError, NSPoint, NSRect, NSSize, NSString};

    use super::Answer;
    use crate::preview_design::{ShotArea, SHOT_BYTES};

    const WORLD: &str = "VixCodePicker";
    /// `NSBitmapImageFileTypePNG`.
    const PNG: usize = 4;

    fn call_async() -> Sel {
        sel!(callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:)
    }

    /// Content worlds and `callAsyncJavaScript` (macOS 11): asked of the running system, not assumed from the SDK.
    pub fn can_pick() -> bool {
        let (Some(webview), Some(world)) = (AnyClass::get(c"WKWebView"), AnyClass::get(c"WKContentWorld")) else {
            return false;
        };
        // SAFETY: class methods on live Objective-C classes, with selectors as arguments.
        unsafe {
            let calls: Bool = msg_send![webview, instancesRespondToSelector: call_async()];
            let named: Bool = msg_send![world, respondsToSelector: sel!(worldWithName:)];
            calls.as_bool() && named.as_bool()
        }
    }

    pub fn pick(webview: *mut c_void, body: &str, done: impl FnOnce(Answer) + 'static) {
        // SAFETY: a class method on a live class, with a string Rust made.
        let world: Retained<AnyObject> = unsafe {
            let name = NSString::from_str(WORLD);
            msg_send![class!(WKContentWorld), worldWithName: &*name]
        };
        call(webview, body, None, &world, done);
    }

    /// The component reader, in the page's world, with `mark` as its argument.
    pub fn read(webview: *mut c_void, body: &str, mark: &str, done: impl FnOnce(Answer) + 'static) {
        // SAFETY: class methods on live classes, with strings Rust made.
        let (world, arguments): (Retained<AnyObject>, Retained<AnyObject>) = unsafe {
            let key = NSString::from_str("mark");
            let value = NSString::from_str(mark);
            (
                msg_send![class!(WKContentWorld), pageWorld],
                msg_send![class!(NSDictionary), dictionaryWithObject: &*value, forKey: &*key],
            )
        };
        call(webview, body, Some(&arguments), &world, done);
    }

    pub(crate) fn call(
        webview: *mut c_void,
        body: &str,
        arguments: Option<&AnyObject>,
        world: &AnyObject,
        done: impl FnOnce(Answer) + 'static,
    ) {
        let done = Mutex::new(Some(done));
        let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
            let Some(done) = done.lock().unwrap().take() else { return };
            // SAFETY: WebKit passes a live result (or nil) and a live error (or nil) for the handler's duration.
            let answer = unsafe {
                match (result.as_ref(), error.as_ref()) {
                    (_, Some(error)) => failed(error),
                    (Some(result), None) if is_string(result) => {
                        let text: Retained<NSString> = msg_send![result, description];
                        Answer::Text(text.to_string())
                    }
                    _ => Answer::Nothing,
                }
            };
            done(answer);
        });
        // SAFETY: `webview` is Tauri's live WKWebView, used on the main thread; WebKit copies the handler block.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let body = NSString::from_str(body);
            let none: Option<&AnyObject> = None;
            let _: () = msg_send![
                webview,
                callAsyncJavaScript: &*body,
                arguments: arguments,
                inFrame: none,
                inContentWorld: world,
                completionHandler: &*handler
            ];
        }
    }

    /// A picture of `area` (points, the web view's own top-left coordinates), drawn `area.draw_width` points wide;
    /// `done` gets its PNG bytes, or None.
    pub fn snapshot(webview: *mut c_void, area: &ShotArea, done: impl FnOnce(Option<Vec<u8>>) + 'static) {
        let done = Mutex::new(Some(done));
        let handler = RcBlock::new(move |image: *mut AnyObject, _error: *mut NSError| {
            let Some(done) = done.lock().unwrap().take() else { return };
            // SAFETY: WebKit passes a live NSImage (or nil) for the handler's duration.
            done(unsafe { image.as_ref().and_then(|image| png(image)) });
        });
        // SAFETY: `webview` is Tauri's live WKWebView, used on the main thread; WebKit copies the handler block and
        // keeps the configuration for the call.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let configuration: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
            // The page's points, in a view that may show it smaller (`browser_tabs.rs`).
            let zoom: f64 = msg_send![webview, pageZoom];
            let rect = NSRect::new(
                NSPoint::new(area.x * zoom, area.y * zoom),
                NSSize::new(area.width * zoom, area.height * zoom),
            );
            let _: () = msg_send![&*configuration, setRect: rect];
            let width: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithDouble: area.draw_width];
            let _: () = msg_send![&*configuration, setSnapshotWidth: &*width];
            let _: () = msg_send![&*configuration, setAfterScreenUpdates: Bool::YES];
            let _: () = msg_send![webview, takeSnapshotWithConfiguration: &*configuration, completionHandler: &*handler];
        }
    }

    /// An NSImage's PNG bytes, refused past the picture's byte bound before they are copied.
    unsafe fn png(image: &AnyObject) -> Option<Vec<u8>> {
        let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
        let rep: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
        let properties: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
        let data: Option<Retained<AnyObject>> = msg_send![&*rep?, representationUsingType: PNG, properties: &*properties];
        let data = data?;
        let length: usize = msg_send![&*data, length];
        let bytes: *const u8 = msg_send![&*data, bytes];
        if bytes.is_null() || length == 0 || length > SHOT_BYTES {
            return None;
        }
        Some(std::slice::from_raw_parts(bytes, length).to_vec())
    }

    unsafe fn is_string(object: &AnyObject) -> bool {
        let yes: Bool = msg_send![object, isKindOfClass: class!(NSString)];
        yes.as_bool()
    }

    /// The page went away under the picker: in WKErrorDomain, the page's process ended (2), the web view went (3), the
    /// frame is gone (12) or the function's result can no longer arrive (18,
    /// WKErrorJavaScriptAsyncFunctionResultUnreachable). Anything else, a thrown exception included, is a failure.
    /// The error's text is WebKit's and the page's, never shown.
    unsafe fn failed(error: &NSError) -> Answer {
        let domain = error.domain().to_string();
        match (domain.as_str(), error.code()) {
            ("WKErrorDomain", 2 | 3 | 12 | 18) => Answer::Navigated,
            _ => Answer::Failed,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A one-shot dev server on a loopback port: answers the first request with `status` and `body`, and records the
    /// request line it got.
    async fn dev_server(status: &'static str, body: Vec<u8>) -> (u16, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = vec![0u8; 4096];
            let read = stream.read(&mut request).await.unwrap();
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nLocation: http://example.test/\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(&body).await;
            String::from_utf8_lossy(&request[..read])
                .lines()
                .next()
                .unwrap_or_default()
                .to_string()
        });
        (port, task)
    }

    fn mapped_module() -> String {
        use base64::Engine as _;
        // The second line of the served module came from line 7, column 3 of `App.jsx`.
        let map = json!({"version": 3, "sources": ["App.jsx"], "mappings": ";AAMEA", "names": []}).to_string();
        format!(
            "x\ny\n//# sourceMappingURL=data:application/json;base64,{}\n",
            base64::engine::general_purpose::STANDARD.encode(map)
        )
    }

    fn stack_source(served: Option<&str>) -> Source {
        Source {
            path: "src/App.jsx".into(),
            line: 2,
            column: Some(1),
            approximate: true,
            served: served.map(str::to_owned),
        }
    }

    #[tokio::test]
    async fn a_stack_line_is_mapped_through_the_lanes_own_dev_server() {
        let (port, request) = dev_server("200 OK", mapped_module().into_bytes()).await;
        let mut source = stack_source(Some("/src/App.jsx?t=17"));
        map_to_file(&mut source, port).await;
        assert_eq!((source.line, source.column, source.approximate), (7, Some(3), false));
        assert_eq!(request.await.unwrap(), "GET /src/App.jsx?t=17 HTTP/1.1");
    }

    #[tokio::test]
    async fn a_failed_read_leaves_the_stacks_line() {
        let unchanged = stack_source(Some("/src/App.jsx"));
        // A redirect isn't followed, an error isn't read, and a module past the bound isn't kept.
        for (status, body) in [
            ("302 Found", mapped_module().into_bytes()),
            ("404 Not Found", mapped_module().into_bytes()),
            ("200 OK", vec![b' '; MODULE_LIMIT + 1]),
        ] {
            let (port, _request) = dev_server(status, body).await;
            let mut source = unchanged.clone();
            map_to_file(&mut source, port).await;
            assert_eq!(source, unchanged, "{status}");
        }
        // Without an address from the stack, nothing is read.
        let mut source = stack_source(None);
        map_to_file(&mut source, 1).await;
        assert_eq!(source, stack_source(None));
        assert_eq!(served_module(1, "src/App.jsx").await, None);
    }

    fn own() -> Vec<Url> {
        vec![Url::parse("http://localhost:1420").unwrap()]
    }

    #[test]
    fn the_address_rule_accepts_only_this_lanes_loopback_port() {
        for accepted in [
            "http://127.0.0.1:41000",
            "http://127.0.0.1:41000/",
            "http://localhost:41000/",
            "http://LOCALHOST:41000/app/settings?tab=2",
            // The URL standard reads these as 127.0.0.1, and that is what is loaded.
            "http://127.1:41000/",
            "http://2130706433:41000/",
        ] {
            let url = pinned_address(accepted, 41000, &own()).unwrap_or_else(|_| panic!("{accepted}"));
            assert_eq!(url.port(), Some(41000));
            assert!(matches!(url.host_str(), Some("127.0.0.1" | "localhost")), "{accepted}");
        }
        assert_eq!(
            pinned_address("http://localhost:41000/app/settings?tab=2", 41000, &own())
                .unwrap()
                .as_str(),
            "http://localhost:41000/app/settings?tab=2"
        );
        for refused in [
            "http://localhost.evil.test:41000/",
            "http://localhost.:41000/",
            "http://evil.test:41000/",
            "http://127.0.0.2:41000/",
            "http://0.0.0.0:41000/",
            "http://[::1]:41000/",
            "http://[::ffff:127.0.0.1]:41000/",
            "http://user@localhost:41000/",
            "http://user:secret@127.0.0.1:41000/",
            "https://localhost:41000/",
            "ws://localhost:41000/",
            "file:///etc/passwd",
            "tauri://localhost/",
            "ipc://localhost/",
            "http://localhost:41001/",
            "http://localhost/",
            "http://localhost:80/",
            "//localhost:41000/",
            "localhost:41000",
            "",
            "http://abc.localhost:41000/",
        ] {
            assert_eq!(
                pinned_address(refused, 41000, &own()).unwrap_err().reason,
                "previewAddressRefused",
                "{refused}"
            );
        }
        // Port 0 never; and never the app's own development server, under either loopback name.
        assert!(pinned_address("http://localhost:0/", 0, &own()).is_err());
        assert!(pinned_address("http://localhost:1420/", 1420, &own()).is_err());
        assert!(pinned_address("http://127.0.0.1:1420/", 1420, &own()).is_err());
        assert!(pinned_address("http://127.0.0.1:1420/", 1420, &[]).is_ok());
    }

    #[test]
    fn navigation_stays_on_the_pinned_origin_in_every_frame() {
        let pinned = Url::parse("http://127.0.0.1:41000/").unwrap();
        let allowed = |url: &str| navigation_allowed(&pinned, &Url::parse(url).unwrap());
        for ok in [
            "http://127.0.0.1:41000/",
            "http://127.0.0.1:41000/other/page?x=1#top",
            "about:blank",
            "about:srcdoc",
            "blob:http://127.0.0.1:41000/6f1c8a2e-0000-4000-8000-000000000000",
        ] {
            assert!(allowed(ok), "{ok}");
        }
        for refused in [
            "http://localhost:41000/",
            "http://127.0.0.1:41001/",
            "https://127.0.0.1:41000/",
            "http://evil.test/",
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "ipc://localhost/terminal_open",
            "http://ipc.localhost/terminal_open",
            "http://tauri.localhost/",
            "asset://localhost/etc/passwd",
            "file:///Users/someone/.ssh/id_ed25519",
            "data:text/html,<script>1</script>",
            "blob:tauri://localhost/6f1c8a2e-0000-4000-8000-000000000000",
            "about:config",
            "javascript:alert(1)",
            "vixentio://auth",
            "x-apple.systempreferences:com.apple.preference.security",
        ] {
            assert!(!allowed(refused), "{refused}");
        }
    }

    #[test]
    fn labels_name_one_lane_in_one_exact_form() {
        let thread = Uuid::parse_str("6F1C8A2E-1D2B-4C3D-8E4F-5A6B7C8D9E0F").unwrap();
        assert_eq!(label(thread), "preview-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f");
        assert_eq!(thread_of(&label(thread)), Some(thread));
        for other in [
            "main",
            "preview-",
            "preview-6F1C8A2E-1D2B-4C3D-8E4F-5A6B7C8D9E0F",
            "preview-6f1c8a2e1d2b4c3d8e4f5a6b7c8d9e0f",
            "preview-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f-x",
            "xpreview-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f",
        ] {
            assert_eq!(thread_of(other), None, "{other}");
        }
    }

    #[test]
    fn the_descriptor_keeps_only_bounded_clean_fields() {
        let raw = json!({
            "tag": "button",
            "id": "save\u{0}\u{202E}",
            "classes": ["primary", 7, "", "a\nb", "c", "d", "e", "f", "g"],
            "role": "button",
            "name": "Save   changes\u{200B}",
            "text": "x".repeat(500),
            "box": {"x": 10.04, "y": -5, "width": 1e300, "height": -3, "viewportWidth": 1440, "viewportHeight": 900, "extra": 1},
            "path": ["main", "form.settings", "button.primary:nth-of-type(2)", 1, "a", "b", "c", "d"],
            "attributes": {"data-source": "src/Save.tsx:12", "data-vixentio-id": "save", "onclick": "steal()",
                "data-vixentio-": "x", "data-vixentio-Bad": "x", "data-component": {"nested": true}},
            "styles": {"display": "inline-flex", "color": "rgb(255, 255, 255)", "cursor": "url(https://evil.test/c.png)"},
            "mark": "0123456789abcdef0123456789abcdef",
            "component": "Forged",
            "html": "<img src=x onerror=alert(1)>",
            "href": "https://evil.test",
        })
        .to_string();
        let picked = clean_descriptor(&raw).unwrap();
        assert_eq!(picked.tag, "button");
        assert_eq!(picked.id.as_deref(), Some("save"));
        assert_eq!(picked.classes, ["primary", "a b", "c", "d", "e", "f"]);
        assert_eq!(picked.name.as_deref(), Some("Save changes"));
        assert_eq!(picked.text.as_deref().map(|t| t.chars().count()), Some(200));
        assert_eq!(
            picked.bounds,
            Some(Bounds {
                x: 10.0,
                y: -5.0,
                width: 1e6,
                height: 0.0,
                viewport_width: 1440.0,
                viewport_height: 900.0
            })
        );
        assert_eq!(
            picked.path,
            ["main", "form.settings", "button.primary:nth-of-type(2)", "a", "b", "c"]
        );
        assert_eq!(
            picked.attributes,
            [
                Attribute {
                    name: "data-source".into(),
                    value: "src/Save.tsx:12".into()
                },
                Attribute {
                    name: "data-vixentio-id".into(),
                    value: "save".into()
                },
            ]
        );
        assert_eq!(
            picked
                .styles
                .iter()
                .map(|s| (s.name.as_str(), s.value.as_str()))
                .collect::<Vec<_>>(),
            [("display", "inline-flex"), ("color", "rgb(255, 255, 255)")]
        );
        // The mark is for the component reader only; the component never comes from the picker's answer.
        assert_eq!(picked.mark.as_deref(), Some("0123456789abcdef0123456789abcdef"));
        assert_eq!(picked.component, None);
        let sent = serde_json::to_value(&picked).unwrap();
        let keys: std::collections::BTreeSet<&str> = sent.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "attributes",
                "box",
                "classes",
                "id",
                "name",
                "path",
                "role",
                "styles",
                "tag",
                "text"
            ]
            .into()
        );
        assert!(!sent.to_string().contains("evil") && !sent.to_string().contains("onerror"));
        assert!(!sent.to_string().contains("0123456789abcdef") && !sent.to_string().contains("Forged"));

        // At most four source attributes, each value at most 120 characters.
        let many: serde_json::Map<String, Value> = (0..6).map(|i| (format!("data-vixentio-a{i}"), json!("v".repeat(300)))).collect();
        let kept = clean_descriptor(&json!({"tag":"div","attributes":many}).to_string())
            .unwrap()
            .attributes;
        assert_eq!(kept.len(), 4);
        assert!(kept.iter().all(|a| a.value.chars().count() == 120));

        // Wrong types drop the field; a box with a missing or non-finite number is dropped whole.
        let loose =
            clean_descriptor(r#"{"tag":"div","id":5,"classes":"a b","name":["x"],"box":{"x":1,"y":2,"width":3},"path":{},"styles":"display: none","mark":"xyz"}"#).unwrap();
        assert_eq!(
            loose,
            Picked {
                tag: "div".into(),
                id: None,
                classes: vec![],
                role: None,
                name: None,
                text: None,
                bounds: None,
                path: vec![],
                attributes: vec![],
                styles: vec![],
                component: None,
                mark: None,
            }
        );
    }

    #[test]
    fn the_descriptor_refuses_what_it_cant_read() {
        let big = json!({"tag":"div","text":"x".repeat(DESCRIPTOR_LIMIT)}).to_string();
        let deep = format!("{{\"tag\":\"div\",\"x\":{}{}}}", "[".repeat(4000), "]".repeat(4000));
        for refused in [
            big.as_str(),
            deep.as_str(),
            "",
            "null",
            "\"button\"",
            "[]",
            "{}",
            r#"{"tag":""}"#,
            r#"{"tag":"Button"}"#,
            r#"{"tag":"1div"}"#,
            r#"{"tag":"img src=x"}"#,
            r#"{"tag":"div\u0000"}"#,
            r#"{"tag":7}"#,
            r#"{"tag":"div""#,
            r#"{"tag":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
        ] {
            assert_eq!(clean_descriptor(refused).unwrap_err().reason, "pickUnreadable", "{refused:.60}");
        }
        assert!(clean_descriptor(r#"{"tag":"my-widget2"}"#).is_ok());
    }

    #[test]
    fn a_watcher_leaves_a_window_opened_again_on_another_port_alone() {
        let windows = PreviewWindows::default();
        let thread = Uuid::new_v4();
        assert!(
            !watches(&windows, thread, 41000),
            "no window recorded: nothing of this watcher's to close"
        );
        let open = |port: u16, window: u64| Open {
            pinned: Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap(),
            port,
            window,
            pick: None,
        };
        windows.open.lock().unwrap().insert(thread, open(41000, 1));
        assert!(watches(&windows, thread, 41000));
        // The server came back on another port and the person opened the window again within the watcher's pause.
        windows.open.lock().unwrap().insert(thread, open(41001, 2));
        assert!(!watches(&windows, thread, 41000), "the first window's watcher stops");
        assert!(watches(&windows, thread, 41001));
    }

    #[test]
    fn a_pick_ends_once_with_what_happened() {
        let windows = PreviewWindows::default();
        let thread = Uuid::new_v4();
        let pinned = Url::parse("http://127.0.0.1:41000/").unwrap();
        windows.open.lock().unwrap().insert(
            thread,
            Open {
                pinned,
                port: 41000,
                window: 7,
                pick: None,
            },
        );
        let (send, mut answer) = oneshot::channel();
        windows.open.lock().unwrap().get_mut(&thread).unwrap().pick = Some((3, send));
        // An older pick's late answer doesn't end this one.
        windows.end_pick(thread, Some(2), Answer::Nothing);
        assert!(answer.try_recv().is_err());
        windows.end_pick(thread, None, Answer::Navigated);
        assert!(matches!(answer.try_recv(), Ok(Answer::Navigated)));
        assert!(windows.open.lock().unwrap()[&thread].pick.is_none());
        windows.end_pick(thread, Some(3), Answer::Nothing);
        // An earlier window of the lane closing late leaves the open one; its own close ends its pick.
        let (send, mut answer) = oneshot::channel();
        windows.open.lock().unwrap().get_mut(&thread).unwrap().pick = Some((4, send));
        assert!(!windows.closed(thread, 6));
        assert!(answer.try_recv().is_err());
        assert!(windows.closed(thread, 7));
        assert!(matches!(answer.try_recv(), Ok(Answer::Nothing)));
        assert!(!windows.closed(thread, 7));
        assert!(windows.open.lock().unwrap().is_empty());
        windows.forget(thread);

        assert_eq!(outcome(Answer::Nothing).unwrap(), PickOutcome::Cancelled);
        assert_eq!(outcome(Answer::Navigated).unwrap(), PickOutcome::Navigated);
        assert_eq!(outcome(Answer::Failed).unwrap_err().reason, "pickFailed");
        assert_eq!(outcome(Answer::Text("{}".into())).unwrap_err().reason, "pickUnreadable");
        let picked = serde_json::to_value(outcome(Answer::Text(r#"{"tag":"a"}"#.into())).unwrap()).unwrap();
        assert_eq!(
            picked,
            json!({"outcome":"picked","element":{"tag":"a","classes":[],"path":[],"attributes":[],"styles":[]}})
        );
    }

    /// The run-time check asks this Mac's WebKit (macOS 11 has both; the app needs 14).
    #[cfg(target_os = "macos")]
    #[test]
    fn this_mac_can_pick_and_says_so() {
        assert!(macos::can_pick());
        assert!(preview_support().pick && preview_support().window);
    }

    #[test]
    fn titles_are_one_bounded_line() {
        assert_eq!(title("Fix the header"), "Fix the header · preview");
        assert_eq!(title(" \n\u{202E} "), "Agent · preview");
        assert_eq!(title(&"n".repeat(500)).chars().count(), TITLE_LIMIT + " · preview".chars().count());
    }

    /// Outside a real-app check the picker runs exactly as written: only a click a person made picks.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_picker_runs_as_written_unless_a_check_stands_in() {
        assert!(PICKER.matches("!event.isTrusted").count() >= 3);
        if std::env::var_os("VIXCODE_TEST_PREVIEW_PORT").is_none() {
            assert_eq!(picker_script(), PICKER);
        }
    }

    #[test]
    fn the_picker_is_fixed_text_that_adds_nothing_it_does_not_remove() {
        // It answers only by returning; it never calls the app, opens anything or reads storage.
        for word in [
            "__TAURI",
            "ipc",
            "invoke",
            "postMessage",
            "fetch(",
            "XMLHttpRequest",
            "open(",
            "localStorage",
            "cookie",
            "eval(",
            "Function(",
        ] {
            assert!(!PICKER.contains(word), "{word}");
        }
        assert!(PICKER.contains("root.append(host)") && PICKER.contains("host.remove()"));
        assert!(PICKER.contains("LIMIT_MS = 60000"));
        assert!(PICKER.contains("isTrusted"));
        // The one thing it leaves, its mark on the picked element, the component reader removes.
        assert_eq!(PICKER.matches("setAttribute(").count(), 1);
        assert!(PICKER.contains("element.setAttribute(MARK, mark)"));
    }

    #[test]
    fn the_component_reader_only_reads_and_removes_the_mark() {
        for word in [
            "__TAURI",
            "ipc",
            "invoke",
            "postMessage",
            "fetch(",
            "XMLHttpRequest",
            "open(",
            "localStorage",
            "cookie",
            "eval(",
            "Function(",
            "setAttribute",
            "innerHTML",
            "appendChild",
            ".append(",
        ] {
            assert!(!READER.contains(word), "{word}");
        }
        // It checks its argument before using it, reads only own data properties and always removes the mark.
        assert!(READER.contains("/^[0-9a-f]{32}$/.test(mark)"));
        assert!(READER.contains("getOwnPropertyDescriptor") && READER.contains("\"value\" in found"));
        assert!(READER.contains("finally {\n  element.removeAttribute(MARK);"));
        // The attribute it looks for is the one the picker writes.
        assert!(READER.contains(r#"const MARK = "data-vixentio-picked";"#) && PICKER.contains(r#"const MARK = "data-vixentio-picked";"#));
    }
}

/// What decides IPC for a window in this Tauri version, asked of Tauri itself with this app's compiled ACL
/// (`generate_context!`, so `capabilities/main.json` as built) on Tauri's mock runtime.
#[cfg(test)]
mod ipc_tests {
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    #[tauri::command]
    fn probe() -> &'static str {
        "reached"
    }

    /// The app's own page: `tauri://localhost` on macOS and Linux, `http://tauri.localhost` on Windows.
    const APP: &str = if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };

    fn ask(window: &WebviewWindow<MockRuntime>, cmd: &str, url: &str) -> bool {
        let request = InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: url.parse().unwrap(),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        get_ipc_response(window, request).is_ok()
    }

    #[test]
    fn a_preview_page_reaches_no_command_plugin_or_event() {
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![probe])
            .build(tauri::generate_context!(test = true))
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default()).build().unwrap();
        let address = "http://127.0.0.1:41000/";
        let preview = WebviewWindowBuilder::new(
            &app,
            super::label(uuid::Uuid::new_v4()),
            WebviewUrl::External(address.parse().unwrap()),
        )
        .build()
        .unwrap();
        // The app's own page reaches its commands (so the probe can tell yes from no).
        assert!(ask(&main, "probe", APP));
        // A dev server's page does not: not an app command, not the event plugin, not the window's own controls.
        for cmd in [
            "probe",
            "plugin:event|listen",
            "plugin:event|emit",
            "plugin:window|start_dragging",
            "plugin:webview|create_webview_window",
        ] {
            assert!(!ask(&preview, cmd, address), "{cmd}");
            assert!(!ask(&preview, cmd, "http://localhost:41000/"), "{cmd}");
            // Nor an HTML preview's own name (`file_preview.rs`).
            assert!(!ask(&preview, cmd, "http://0a1b2c.localhost:41000/docs/page.html"), "{cmd}");
            // The window's label isn't what refuses it: the main window showing that page would be refused too.
            assert!(!ask(&main, cmd, address), "{cmd}");
        }
        // Nor do the empty and self-made frames the navigation rule lets the page have.
        for frame in [
            "about:blank",
            "about:srcdoc",
            "blob:http://127.0.0.1:41000/6f1c8a2e-0000-4000-8000-000000000000",
        ] {
            assert!(!ask(&preview, "probe", frame), "{frame}");
        }
        // What does decide it is the URL: the app's own origin reaches app commands in any window. This is why the
        // preview window's navigation (every frame's) is pinned to the lane's address and never allows `tauri:`.
        assert!(ask(&preview, "probe", APP));
        for own in ["tauri://localhost/", "http://tauri.localhost/", "https://tauri.localhost/"] {
            assert!(
                !super::navigation_allowed(&address.parse().unwrap(), &own.parse().unwrap()),
                "{own}"
            );
        }
    }
}
