//! The menu-bar item (design § 8.8), the Dock badge, what closing the window does, and Quit that asks.
//!
//! The webview reports what needs attention through one command (`attention_report`): counts, up to eight items
//! (a kind, an id, a title and whether it needs you), whether hosting is offered and on, and the notices its rule
//! decided to send (notify.rs). Titles are outside text: bounded and flattened to one line here, and nothing else the
//! webview sends reaches the menu or a notification. Choosing an item only shows the window and names the item back;
//! hosting goes through the same `Host::set_sharing` as Settings.
//!
//! Where the platform has no tray (some Linux desktops), building it fails quietly: the app works as before, and
//! closing the window never hides it where nothing could bring it back.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use uuid::Uuid;

use crate::commands::AppState;
use crate::extra_windows;
use crate::failure::Failure;
use crate::notify::{self, Notice};

#[cfg(target_os = "macos")]
pub(crate) mod macos;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ItemKind {
    /// One of the person's requests.
    Request,
    /// A teammate asking to run a request on this computer.
    Ask,
    /// A teammate's request running on this computer.
    Hosted,
    /// A bot on this computer (design § 20.2): only its notices, never a tray item of its own.
    Bot,
    /// A teammate's request this person follows: only its notices, never a tray item of its own.
    Work,
    /// A request on another Mac over ssh, by an id the window made for it, never by its thread there (remote.rs).
    Remote,
}

impl ItemKind {
    pub fn word(self) -> &'static str {
        match self {
            ItemKind::Request => "request",
            ItemKind::Ask => "ask",
            ItemKind::Hosted => "hosted",
            ItemKind::Bot => "bot",
            ItemKind::Work => "work",
            ItemKind::Remote => "remote",
        }
    }

    pub fn from_word(word: &str) -> Option<Self> {
        [
            ItemKind::Request,
            ItemKind::Ask,
            ItemKind::Hosted,
            ItemKind::Bot,
            ItemKind::Work,
            ItemKind::Remote,
        ]
        .into_iter()
        .find(|kind| kind.word() == word)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportItem {
    pub kind: ItemKind,
    pub id: Uuid,
    pub title: String,
    pub needs_you: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    /// Requests with an agent working, here or in the cloud.
    pub running: u32,
    pub needs_you: u32,
    /// Agents running on this computer (quitting stops them).
    pub local_agents: u32,
    pub items: Vec<ReportItem>,
    /// None when hosting isn't offered (signed out, or an engine without hosting).
    pub hosting: Option<bool>,
    /// Each agent's own limits in words, a line a window (model/limits.ts).
    #[serde(default)]
    pub limits: Vec<String>,
    /// A file edited in the window isn't saved. Only a restart to update waits for it (updater.rs).
    #[serde(default)]
    pub unsaved: bool,
    #[serde(default)]
    pub notices: Vec<Notice>,
}

pub const MAX_ITEMS: usize = 8;
const MAX_COUNT: u32 = 100_000;
const MAX_TITLE_INPUT: usize = 4000;
const SHOWN_TITLE: usize = 48;
const SHOWN_LIMIT: usize = 100;

/// A title for the menu or a notification: one line without control or invisible formatting characters, at most
/// `SHOWN_TITLE` characters (longer ones end in an ellipsis). Refuses absurdly long input instead of cutting it.
pub fn title(text: &str) -> Result<String, Failure> {
    let flat = line(text, SHOWN_TITLE)?;
    Ok(if flat.is_empty() { "Request".into() } else { flat })
}

fn line(text: &str, most: usize) -> Result<String, Failure> {
    if text.chars().count() > MAX_TITLE_INPUT {
        return Err(Failure::invalid("A title is too long."));
    }
    let invisible = |c: char| matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}');
    let flat = text
        .split(|c: char| c.is_whitespace() || c.is_control() || invisible(c))
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if flat.chars().count() <= most {
        return Ok(flat);
    }
    let cut: String = flat.chars().take(most - 1).collect();
    Ok(format!("{}…", cut.trim_end()))
}

/// What the tray shows, after the report was checked.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Summary {
    pub running: u32,
    pub needs_you: u32,
    pub local_agents: u32,
    pub items: Vec<(ItemKind, Uuid, String, bool)>,
    pub hosting: Option<bool>,
    pub limits: Vec<String>,
    pub unsaved: bool,
    /// A verified update waits (updater.rs), never from the report.
    pub update_ready: bool,
}

pub fn summary(report: &Report) -> Result<Summary, Failure> {
    if report.items.len() > MAX_ITEMS || report.notices.len() > MAX_ITEMS || report.limits.len() > MAX_ITEMS {
        return Err(Failure::invalid("Too many items."));
    }
    if [report.running, report.needs_you, report.local_agents]
        .iter()
        .any(|&n| n > MAX_COUNT)
    {
        return Err(Failure::invalid("A count is out of range."));
    }
    let mut items = Vec::with_capacity(report.items.len());
    for item in &report.items {
        if items.iter().any(|(kind, id, _, _)| *kind == item.kind && *id == item.id) {
            return Err(Failure::invalid("An item is listed twice."));
        }
        items.push((item.kind, item.id, title(&item.title)?, item.needs_you));
    }
    Ok(Summary {
        running: report.running,
        needs_you: report.needs_you,
        local_agents: report.local_agents,
        items,
        hosting: report.hosting,
        limits: report
            .limits
            .iter()
            .map(|text| line(text, SHOWN_LIMIT))
            .filter(|line| line.as_ref().map_or(true, |line| !line.is_empty()))
            .collect::<Result<_, _>>()?,
        unsaved: report.unsaved,
        update_ready: false,
    })
}

/// "2 running · 1 needs you", "3 running", "2 need you", or "Nothing running".
pub fn status_line(running: u32, needs_you: u32) -> String {
    let needs = match needs_you {
        0 => None,
        1 => Some("1 needs you".to_string()),
        n => Some(format!("{n} need you")),
    };
    match (running, needs) {
        (0, None) => "Nothing running".into(),
        (0, Some(needs)) => needs,
        (running, None) => format!("{running} running"),
        (running, Some(needs)) => format!("{running} running · {needs}"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    Status(String),
    /// Information only: an agent's limit, as it reported it.
    Limit(String),
    Separator,
    Item {
        id: String,
        label: String,
    },
    Open,
    NewRequest,
    Hosting(bool),
    Update,
    Quit,
}

const OPEN: &str = "tray.open";
const NEW_REQUEST: &str = "tray.new";
const HOSTING: &str = "tray.hosting";
const QUIT: &str = "tray.quit";
const UPDATE: &str = "tray.update";
const ITEM: &str = "tray.item.";

/// The menu from top to bottom: the status line, what needs you, what's running, then the app's own items.
pub fn entries(summary: &Summary) -> Vec<Entry> {
    let mut entries = vec![Entry::Status(status_line(summary.running, summary.needs_you)), Entry::Separator];
    let needing = summary.items.iter().filter(|item| item.3);
    let running = summary.items.iter().filter(|item| !item.3);
    for (kind, id, title, needs_you) in needing.chain(running) {
        let label = if *needs_you {
            format!("{title} needs you…")
        } else {
            format!("{title} · Running")
        };
        entries.push(Entry::Item {
            id: format!("{ITEM}{}.{id}", kind.word()),
            label,
        });
    }
    if !summary.items.is_empty() {
        entries.push(Entry::Separator);
    }
    if !summary.limits.is_empty() {
        entries.extend(summary.limits.iter().cloned().map(Entry::Limit));
        entries.push(Entry::Separator);
    }
    entries.push(Entry::Open);
    entries.push(Entry::NewRequest);
    if let Some(on) = summary.hosting {
        entries.push(Entry::Hosting(on));
    }
    entries.push(Entry::Separator);
    if summary.update_ready {
        entries.push(Entry::Update);
    }
    entries.push(Entry::Quit);
    entries
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Open,
    NewRequest,
    Hosting,
    Update,
    Quit,
    Show(ItemKind, Uuid),
}

pub fn action(id: &str) -> Option<Action> {
    match id {
        OPEN => Some(Action::Open),
        NEW_REQUEST => Some(Action::NewRequest),
        HOSTING => Some(Action::Hosting),
        QUIT => Some(Action::Quit),
        UPDATE => Some(Action::Update),
        _ => {
            let (kind, id) = id.strip_prefix(ITEM)?.split_once('.')?;
            Some(Action::Show(ItemKind::from_word(kind)?, id.parse().ok()?))
        }
    }
}

/// What closing the main window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Close {
    /// Agents run or hosting is on, and the tray or the Dock can bring the window back.
    Hide,
    /// Closing would quit while agents run here: ask first, as Quit does.
    Ask,
    /// Nothing to keep alive: the window closes and the app quits, as before.
    Close,
}

pub fn on_close(running: u32, local_agents: u32, hosting: bool, can_reopen: bool) -> Close {
    if (running > 0 || local_agents > 0 || hosting) && can_reopen {
        Close::Hide
    } else if local_agents > 0 {
        Close::Ask
    } else {
        Close::Close
    }
}

/// The question Quit asks while agents run on this computer, or None when quitting loses nothing.
/// `there`: agents on other machines over ssh, which stop with this app (`remote.rs`).
pub fn quit_question(local_agents: u32, there: u32) -> Option<String> {
    match local_agents {
        0 => match there {
            0 => None,
            1 => Some("An agent is running on another machine. Quitting stops it; its changes so far are kept there.".into()),
            n => Some(format!(
                "{n} agents are running on other machines. Quitting stops them; their changes so far are kept there."
            )),
        },
        n if there > 0 => Some(format!(
            "{} agents are running, {there} of them on other machines. Quitting stops them; their changes so far are kept.",
            n + there
        )),
        1 => Some("An agent is running on this computer. Quitting stops it; its changes so far are kept.".into()),
        n => Some(format!(
            "{n} agents are running on this computer. Quitting stops them; their changes so far are kept."
        )),
    }
}

// MARK: The app

#[derive(Default)]
pub struct Attention {
    summary: Mutex<Summary>,
    tray: Mutex<Option<TrayIcon>>,
    asking: AtomicBool,
    confirmed: AtomicBool,
}

impl Attention {
    /// Agents on this computer, working or waiting on a permission question, as the window last reported them.
    pub(crate) fn unsaved(&self) -> bool {
        self.summary.lock().unwrap().unsaved
    }

    pub(crate) fn local_agents(&self) -> u32 {
        self.summary.lock().unwrap().local_agents
    }

    /// Quit's question is on screen.
    pub(crate) fn asking_to_quit(&self) -> bool {
        self.asking.load(Ordering::SeqCst)
    }

    /// The person chose Stop agents and quit.
    pub(crate) fn quit_confirmed(&self) -> bool {
        self.confirmed.load(Ordering::SeqCst)
    }
}

/// The app mark as a template image macOS tints for light and dark menu bars (scripts/tray-icons.py), with a dot
/// while something needs you.
#[cfg(target_os = "macos")]
fn icon(needs_you: bool) -> tauri::image::Image<'static> {
    if needs_you {
        tauri::include_image!("icons/tray/vix-code-attention.png")
    } else {
        tauri::include_image!("icons/tray/vix-code.png")
    }
}

/// Windows and Linux have no template images, and a black mark would vanish on a dark taskbar: the app icon, with the
/// status line as its tooltip.
#[cfg(not(target_os = "macos"))]
fn icon(_needs_you: bool) -> tauri::image::Image<'static> {
    tauri::include_image!("icons/32x32.png")
}

fn menu(app: &AppHandle, entries: &[Entry]) -> tauri::Result<Menu<tauri::Wry>> {
    let mut builder = MenuBuilder::new(app);
    for entry in entries {
        builder = match entry {
            Entry::Status(text) => builder.item(&MenuItemBuilder::with_id("tray.status", text).enabled(false).build(app)?),
            Entry::Limit(text) => builder.item(&MenuItemBuilder::new(text).enabled(false).build(app)?),
            Entry::Separator => builder.separator(),
            Entry::Item { id, label } => builder.item(&MenuItemBuilder::with_id(id.as_str(), label).build(app)?),
            Entry::Open => builder.item(&MenuItemBuilder::with_id(OPEN, "Open Vix Code").build(app)?),
            Entry::NewRequest => builder.item(
                &MenuItemBuilder::with_id(NEW_REQUEST, "New request…")
                    .accelerator("CmdOrCtrl+N")
                    .build(app)?,
            ),
            Entry::Hosting(on) => builder.item(
                &CheckMenuItemBuilder::with_id(HOSTING, "Host the team’s work")
                    .checked(*on)
                    .build(app)?,
            ),
            Entry::Update => builder.item(&MenuItemBuilder::with_id(UPDATE, "Restart to update").build(app)?),
            Entry::Quit => builder.item(
                &MenuItemBuilder::with_id(QUIT, "Quit Vix Code")
                    .accelerator("CmdOrCtrl+Q")
                    .build(app)?,
            ),
        };
    }
    builder.build()
}

/// Builds the tray and listens for choices in notifications. Call once, from setup.
pub fn install(app: &AppHandle) {
    let attention = Attention::default();
    let tray = menu(app, &entries(&Summary::default())).and_then(|menu| {
        TrayIconBuilder::with_id("vix-code")
            .icon_templated(icon(false))
            .tooltip("Vix Code")
            .menu(&menu)
            .show_menu_on_left_click(true)
            .on_menu_event(|app, event| choose(app, event.id().as_ref()))
            .build(app)
    });
    *attention.tray.lock().unwrap() = tray.ok();
    app.manage(attention);
    let handle = app.clone();
    notify::install(move |kind, id| {
        show_main(&handle);
        let _ = handle.emit("tray://open", json!({ "kind": kind, "id": id }));
    });
}

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The window a native question attaches to: the extra window in front, or the main window while it's on screen.
/// Attached, the question is a sheet
/// on that window and can't sit unseen behind other apps' windows; with no window on screen it's a system alert.
pub(crate) fn question_window<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::WebviewWindow<R>> {
    extra_windows::focused(app).or_else(|| {
        app.get_webview_window("main")
            .filter(|window| window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true))
    })
}

fn choose(app: &AppHandle, id: &str) {
    let Some(action) = action(id) else { return };
    match action {
        Action::Open => show_main(app),
        Action::NewRequest => {
            show_main(app);
            let _ = app.emit("menu://command", "new-request");
        }
        Action::Show(kind, id) => {
            show_main(app);
            let _ = app.emit("tray://open", json!({ "kind": kind, "id": id }));
        }
        Action::Hosting => {
            let Some(on) = app.state::<Attention>().summary.lock().unwrap().hosting else {
                return;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let result = app.state::<AppState>().host.set_sharing(!on, false, None).await;
                // The window says why it didn't work, in Settings › Hosting; success only refreshes it.
                if let Err(failure) = &result {
                    show_main(&app);
                    let _ = app.emit("tray://hosting", json!({ "ok": false, "reason": failure.reason }));
                } else {
                    let _ = app.emit("tray://hosting", json!({ "ok": true }));
                }
            });
        }
        Action::Update => {
            if crate::updater::restart_chosen(app).is_err() {
                show_main(app);
            }
        }
        Action::Quit => request_quit(app),
    }
}

/// Quit from the tray, the app menu or ⌘Q: the exit request runs `hold_exit`, then the hosting drain.
pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    app.exit(0);
}

fn can_reopen(attention: &Attention) -> bool {
    cfg!(target_os = "macos") || attention.tray.lock().unwrap().is_some()
}

fn hosting_on(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_some_and(|state| state.host.state()["isSharing"] == true)
}

/// Agents that work on other machines now.
pub(crate) fn agents_there(app: &AppHandle) -> u32 {
    app.try_state::<std::sync::Arc<crate::remote::Remotes>>()
        .map_or(0, |remotes| remotes.working() as u32)
}

/// Called for every exit request. True while the person is being asked, or must be: the caller holds the exit.
pub fn hold_exit(app: &AppHandle) -> bool {
    let (Some(state), Some(attention)) = (app.try_state::<AppState>(), app.try_state::<Attention>()) else {
        return false;
    };
    if state.exiting.load(Ordering::SeqCst) || attention.confirmed.load(Ordering::SeqCst) {
        return false;
    }
    let Some(question) = quit_question(attention.summary.lock().unwrap().local_agents, agents_there(app)) else {
        return false;
    };
    ask(app, question);
    true
}

const STOP_AND_QUIT: &str = "Stop agents and quit";

fn ask(app: &AppHandle, question: String) {
    let attention = app.state::<Attention>();
    if attention.asking.swap(true, Ordering::SeqCst) {
        return;
    }
    show_main(app);
    let handle = app.clone();
    let mut dialog = app
        .dialog()
        .message(question)
        .title("Quit Vix Code?")
        .kind(MessageDialogKind::Warning)
        // Cancel comes first, so it's the default button (Return), as in the trust confirmations (`confirm.rs`).
        .buttons(MessageDialogButtons::OkCancelCustom("Cancel".into(), STOP_AND_QUIT.into()));
    if let Some(window) = question_window(app) {
        dialog = dialog.parent(&window);
    }
    dialog.show_with_result(move |result| {
        let stop = matches!(result, MessageDialogResult::Custom(label) if label == STOP_AND_QUIT);
        let attention = handle.state::<Attention>();
        attention.asking.store(false, Ordering::SeqCst);
        if stop {
            attention.confirmed.store(true, Ordering::SeqCst);
            request_quit(&handle);
        }
    });
}

/// The main window's close button.
pub fn close_requested(window: &Window, api: &tauri::CloseRequestApi) {
    let app = window.app_handle();
    let Some(attention) = app.try_state::<Attention>() else { return };
    let (running, local_agents) = {
        let summary = attention.summary.lock().unwrap();
        (summary.running, summary.local_agents)
    };
    let there = agents_there(app);
    let outcome = on_close(running + there, local_agents + there, hosting_on(app), can_reopen(&attention));
    // Extra windows are drawn from this one's page: it stays, out of sight, until they are closed.
    if extra_windows::hold_main(app, outcome == Close::Close) {
        api.prevent_close();
        let _ = window.hide();
        return;
    }
    match outcome {
        Close::Hide => {
            api.prevent_close();
            let _ = window.hide();
        }
        Close::Ask => {
            api.prevent_close();
            if let Some(question) = quit_question(local_agents, there) {
                ask(app, question);
            }
        }
        Close::Close => {}
    }
}

/// The Dock icon (macOS) brings the window back after closing it hid the app.
pub fn reopen(app: &AppHandle) {
    show_main(app);
}

#[derive(Serialize)]
pub struct Capabilities {
    tray: bool,
    notifications: bool,
}

#[tauri::command]
pub fn attention_capabilities(attention: State<'_, Attention>) -> Capabilities {
    Capabilities {
        tray: attention.tray.lock().unwrap().is_some(),
        notifications: notify::available(),
    }
}

fn redraw(app: &AppHandle, attention: &Attention, next: &Summary) {
    if let Some(tray) = attention.tray.lock().unwrap().as_ref() {
        if let Ok(menu) = menu(app, &entries(next)) {
            let _ = tray.set_menu(Some(menu));
        }
        let _ = tray.set_icon_templated(Some(icon(next.needs_you > 0)));
        let _ = tray.set_tooltip(Some(format!("Vix Code · {}", status_line(next.running, next.needs_you))));
    }
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_badge_count((next.needs_you > 0).then_some(i64::from(next.needs_you)));
    }
}

/// Shows or hides "Restart to update" (updater.rs).
pub(crate) fn set_update_ready(app: &AppHandle, ready: bool) {
    let Some(attention) = app.try_state::<Attention>() else { return };
    let next = {
        let mut summary = attention.summary.lock().unwrap();
        if summary.update_ready == ready {
            return;
        }
        summary.update_ready = ready;
        summary.clone()
    };
    redraw(app, &attention, &next);
}

#[tauri::command]
pub fn attention_report(app: AppHandle, attention: State<'_, Attention>, report: Report) -> Result<(), Failure> {
    let mut next = summary(&report)?;
    // An automatic engine restart waits for these agents (engine.rs).
    if let Some(state) = app.try_state::<AppState>() {
        state.engine.lanes_changed(next.local_agents);
    }
    let mut notices = Vec::with_capacity(report.notices.len());
    for notice in &report.notices {
        notices.push((
            notify::identifier(notice.kind, notice.id),
            notify::text(notice.event, &title(&notice.title)?),
        ));
    }
    let changed = {
        let mut summary = attention.summary.lock().unwrap();
        next.update_ready = summary.update_ready;
        let changed = *summary != next;
        *summary = next.clone();
        changed
    };
    if changed {
        redraw(&app, &attention, &next);
        crate::power::activity(&app, next.hosting.unwrap_or(false), next.local_agents);
    }
    for (identifier, text) in notices {
        notify::post(identifier, text);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item(kind: ItemKind, title: &str, needs_you: bool) -> (ItemKind, Uuid, String, bool) {
        (kind, Uuid::new_v4(), title.into(), needs_you)
    }

    #[test]
    fn titles_are_one_bounded_line() {
        assert_eq!(title("Filter tests").unwrap(), "Filter tests");
        assert_eq!(title("  Fix\tthe\nlogin\r\n page ").unwrap(), "Fix the login page");
        assert_eq!(title("a\u{202E}b\u{200B}c\u{0007}d").unwrap(), "a b c d");
        assert_eq!(title("   \n").unwrap(), "Request");
        let long = title(&"word ".repeat(40)).unwrap();
        assert!(long.ends_with('…') && long.chars().count() <= SHOWN_TITLE, "{long}");
        assert!(!long.contains("  "));
        assert_eq!(title(&"x".repeat(MAX_TITLE_INPUT + 1)).unwrap_err().reason, "invalidInput");
    }

    #[test]
    fn the_status_line_counts_requests() {
        assert_eq!(status_line(0, 0), "Nothing running");
        assert_eq!(status_line(2, 1), "2 running · 1 needs you");
        assert_eq!(status_line(3, 0), "3 running");
        assert_eq!(status_line(0, 1), "1 needs you");
        assert_eq!(status_line(1, 2), "1 running · 2 need you");
    }

    #[test]
    fn the_menu_lists_what_needs_you_first_then_the_app_items() {
        let summary = Summary {
            running: 1,
            needs_you: 1,
            local_agents: 1,
            items: vec![
                item(ItemKind::Request, "Revenue chart", false),
                item(ItemKind::Request, "Filter tests", true),
            ],
            hosting: Some(true),
            limits: vec!["Claude Code · 5-hour · 41 % used".into()],
            unsaved: false,
            update_ready: true,
        };
        let labels: Vec<String> = entries(&summary)
            .into_iter()
            .map(|entry| match entry {
                Entry::Status(text) => text,
                Entry::Limit(text) => format!("({text})"),
                Entry::Separator => "---".into(),
                Entry::Item { label, .. } => label,
                Entry::Open => "Open".into(),
                Entry::NewRequest => "New".into(),
                Entry::Hosting(on) => format!("Hosting {on}"),
                Entry::Update => "Update".into(),
                Entry::Quit => "Quit".into(),
            })
            .collect();
        assert_eq!(
            labels,
            [
                "1 running · 1 needs you",
                "---",
                "Filter tests needs you…",
                "Revenue chart · Running",
                "---",
                "(Claude Code · 5-hour · 41 % used)",
                "---",
                "Open",
                "New",
                "Hosting true",
                "---",
                "Update",
                "Quit"
            ]
        );
    }

    #[test]
    fn limit_lines_are_short_one_line_and_few() {
        let read = |limits: Vec<String>| {
            summary(
                &serde_json::from_value(json!({"running":0,"needsYou":0,"localAgents":0,"items":[],"hosting":null,"limits":limits}))
                    .unwrap(),
            )
        };
        let shown = read(vec!["Codex\n· Weekly\u{202E}".into(), " ".into(), "a".repeat(300)])
            .unwrap()
            .limits;
        assert_eq!(shown[0], "Codex · Weekly");
        assert_eq!(shown.len(), 2);
        assert_eq!(shown[1].chars().count(), SHOWN_LIMIT);
        assert!(read(vec!["x".into(); MAX_ITEMS + 1]).is_err());
    }

    #[test]
    fn an_empty_menu_has_no_items_and_hosting_only_when_offered() {
        let entries = entries(&Summary::default());
        assert_eq!(
            entries,
            [
                Entry::Status("Nothing running".into()),
                Entry::Separator,
                Entry::Open,
                Entry::NewRequest,
                Entry::Separator,
                Entry::Quit
            ]
        );
    }

    #[test]
    fn menu_ids_map_back_to_their_actions() {
        let summary = Summary {
            items: vec![
                item(ItemKind::Ask, "A", true),
                item(ItemKind::Hosted, "B", false),
                item(ItemKind::Request, "C", false),
            ],
            hosting: Some(false),
            ..Default::default()
        };
        for entry in entries(&summary) {
            if let Entry::Item { id, .. } = entry {
                let Some(Action::Show(kind, uuid)) = action(&id) else {
                    panic!("{id}")
                };
                assert!(summary.items.iter().any(|(k, u, _, _)| *k == kind && *u == uuid));
            }
        }
        assert_eq!(action(OPEN), Some(Action::Open));
        assert_eq!(action(NEW_REQUEST), Some(Action::NewRequest));
        assert_eq!(action(HOSTING), Some(Action::Hosting));
        assert_eq!(action(QUIT), Some(Action::Quit));
        assert_eq!(action(UPDATE), Some(Action::Update));
        let id = Uuid::new_v4();
        for bad in [
            "",
            "tray.status",
            "tray.item.",
            "tray.item.thread.x",
            &format!("tray.item.thread.{id}"),
            "new-request",
            "quit",
        ] {
            assert_eq!(action(bad), None, "{bad}");
        }
    }

    #[test]
    fn reports_are_bounded_and_titles_cleaned() {
        let id = Uuid::new_v4();
        let report = |items: serde_json::Value| -> Report {
            serde_json::from_value(json!({"running":1,"needsYou":0,"localAgents":1,"items":items,"hosting":null})).unwrap()
        };
        let clean = summary(&report(json!([{"kind":"request","id":id,"title":"A\nB","needsYou":false}]))).unwrap();
        assert_eq!(clean.items, vec![(ItemKind::Request, id, "A B".to_string(), false)]);
        let nine: Vec<_> = (0..9)
            .map(|_| json!({"kind":"request","id":Uuid::new_v4(),"title":"A","needsYou":false}))
            .collect();
        assert!(summary(&report(json!(nine))).is_err());
        let twice = json!([{"kind":"request","id":id,"title":"A","needsYou":false},{"kind":"request","id":id,"title":"B","needsYou":true}]);
        assert!(summary(&report(twice)).is_err());
        let huge: Report =
            serde_json::from_value(json!({"running":MAX_COUNT + 1,"needsYou":0,"localAgents":0,"items":[],"hosting":true})).unwrap();
        assert!(summary(&huge).is_err());
        assert!(
            serde_json::from_value::<Report>(json!({"running":1,"needsYou":0,"localAgents":0,"items":[],"hosting":null,"path":"/x"}))
                .is_err()
        );
        assert!(serde_json::from_value::<Report>(json!({"running":-1,"needsYou":0,"localAgents":0,"items":[],"hosting":null})).is_err());
    }

    #[test]
    fn closing_keeps_the_app_only_when_something_could_bring_it_back() {
        assert_eq!(on_close(0, 0, false, true), Close::Close);
        assert_eq!(on_close(2, 0, false, true), Close::Hide);
        assert_eq!(on_close(0, 0, true, true), Close::Hide);
        assert_eq!(on_close(1, 1, false, true), Close::Hide);
        // No tray and no Dock: hiding would strand the app, so ask as Quit does.
        assert_eq!(on_close(1, 1, true, false), Close::Ask);
        assert_eq!(on_close(1, 0, true, false), Close::Close);
    }

    #[test]
    fn quit_asks_only_while_agents_run_here() {
        assert_eq!(quit_question(0, 0), None);
        assert!(quit_question(1, 0).unwrap().starts_with("An agent is running on this computer"));
        let two = quit_question(2, 0).unwrap();
        assert!(two.starts_with("2 agents are running") && two.contains("changes so far are kept"));
        assert!(quit_question(0, 1).unwrap().starts_with("An agent is running on another machine"));
        assert!(quit_question(0, 2).unwrap().starts_with("2 agents are running on other machines"));
        assert!(quit_question(2, 1)
            .unwrap()
            .starts_with("3 agents are running, 1 of them on other machines"));
    }
}
