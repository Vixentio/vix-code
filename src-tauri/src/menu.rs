//! The native menu bar. Its own items carry the webview's command ids (app/src/ui/palette/items.ts): choosing one
//! emits `menu://command` with that id, and the webview runs it exactly as the command palette would. Which items can
//! run now comes from the webview (`menu_state`), as ids only; the standard items (About, Edit, Window, Quit) are the
//! system's own. Accelerators match app/src/ui/shortcuts.ts (checked by the app's tests/shortcuts.test.ts).

use std::collections::{HashMap, HashSet};

use tauri::menu::{
    AboutMetadata, CheckMenuItemBuilder, IsMenuItem, Menu, MenuBuilder, MenuEvent, MenuItemBuilder, MenuItemKind, SubmenuBuilder,
    HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Runtime};

use crate::failure::Failure;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Item,
    /// Shows a check mark for the current choice (Split or Grid).
    Check,
}

#[derive(Debug)]
pub struct Command {
    pub id: &'static str,
    pub label: &'static str,
    pub accelerator: Option<&'static str>,
    pub kind: Kind,
    /// Before the webview first says otherwise.
    pub enabled: bool,
}

const fn item(id: &'static str, label: &'static str, accelerator: Option<&'static str>, enabled: bool) -> Command {
    Command {
        id,
        label,
        accelerator,
        kind: Kind::Item,
        enabled,
    }
}

const fn check(id: &'static str, label: &'static str, accelerator: Option<&'static str>) -> Command {
    Command {
        id,
        label,
        accelerator,
        kind: Kind::Check,
        enabled: false,
    }
}

pub const COMMANDS: &[Command] = &[
    item("settings", "Settings…", Some("CmdOrCtrl+,"), true),
    item("new-request", "New Request", Some("CmdOrCtrl+N"), true),
    item("open-window", "Open in New Window", Some("CmdOrCtrl+Shift+O"), false),
    item("add-project", "New Project…", None, true),
    item("palette", "Command Palette", Some("CmdOrCtrl+K"), true),
    check("show-split", "Split", None),
    check("toggle-grid", "Grid", Some("CmdOrCtrl+G")),
    item("toggle-sidebar", "Toggle Sidebar", Some("Ctrl+Cmd+S"), true),
    item("zoom-in", "Zoom In", Some("CmdOrCtrl+Equal"), true),
    item("zoom-out", "Zoom Out", Some("CmdOrCtrl+Minus"), true),
    item("zoom-reset", "Actual Size", Some("CmdOrCtrl+0"), true),
    item("raw-view", "Raw View", Some("CmdOrCtrl+Backslash"), false),
    item("terminal", "Terminal", Some("Ctrl+Backquote"), false),
    item("new-terminal", "New Terminal", Some("Ctrl+Shift+Backquote"), true),
    item("rewind-last-turn", "Rewind Last Turn…", None, false),
    item("undo-rewind", "Undo Rewind", None, false),
    item("stop-lane", "Stop Lane", None, false),
    item("stop-all", "Stop All", None, false),
    item("pause-lane", "Pause Lane", None, false),
    item("continue-lane", "Continue Lane", None, false),
    item("fork-last-turn", "Fork from Last Turn…", None, false),
    item("open-preview", "Open Preview Window", None, false),
    item("remove-request", "Remove Request…", None, false),
    item("approve-plan", "Approve Plan", None, false),
    item("open-review", "Open Review", None, false),
    item("publish", "Publish", None, false),
    item("shortcuts", "Keyboard Shortcuts", None, true),
    item("send-feedback", "Send Feedback…", None, true),
    item("export-diagnostics", "Export Diagnostics…", None, true),
    item("restart-engine", "Restart Engine", None, false),
];

/// The menu command an item id names, or None for anything else (the system's items included).
pub fn command(id: &str) -> Option<&'static Command> {
    COMMANDS.iter().find(|command| command.id == id)
}

/// Ids the webview reports: at most 96, each a short lowercase word with dashes. Well-formed ids the menu doesn't
/// have (the palette has more commands than the menu) are ignored; anything else is refused.
const MAX_IDS: usize = 96;
const MAX_ID_LENGTH: usize = 32;

fn known_ids(ids: &[String]) -> Result<HashSet<&'static str>, Failure> {
    if ids.len() > MAX_IDS {
        return Err(Failure::invalid("Too many menu items."));
    }
    let mut known = HashSet::new();
    for id in ids {
        let well_formed = !id.is_empty() && id.len() <= MAX_ID_LENGTH && id.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
        if !well_formed {
            return Err(Failure::invalid("A menu item id isn't valid."));
        }
        if let Some(command) = command(id) {
            known.insert(command.id);
        }
    }
    Ok(known)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let mut items = std::collections::HashMap::new();
    for command in COMMANDS {
        let built: Box<dyn IsMenuItem<R>> = match command.kind {
            Kind::Item => {
                let mut builder = MenuItemBuilder::with_id(command.id, command.label).enabled(command.enabled);
                if let Some(accelerator) = command.accelerator {
                    builder = builder.accelerator(accelerator);
                }
                Box::new(builder.build(app)?)
            }
            Kind::Check => {
                let mut builder = CheckMenuItemBuilder::with_id(command.id, command.label)
                    .enabled(command.enabled)
                    .checked(false);
                if let Some(accelerator) = command.accelerator {
                    builder = builder.accelerator(accelerator);
                }
                Box::new(builder.build(app)?)
            }
        };
        items.insert(command.id, built);
    }
    let get = |id: &str| items.get(id).map(|item| item.as_ref()).expect("every menu command is built");

    let about = AboutMetadata {
        name: Some("Vix Code".into()),
        ..Default::default()
    };
    let app_menu = SubmenuBuilder::new(app, "Vix Code")
        .about(Some(about))
        .separator()
        .item(get("settings"))
        .item(get("restart-engine"))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(
            &MenuItemBuilder::with_id(QUIT, "Quit Vix Code")
                .accelerator("CmdOrCtrl+Q")
                .build(app)?,
        )
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(get("new-request"))
        .item(get("new-terminal"))
        .item(get("open-window"))
        .separator()
        .item(get("add-project"))
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(get("palette"))
        .separator()
        .item(get("show-split"))
        .item(get("toggle-grid"))
        .separator()
        .item(get("toggle-sidebar"))
        .separator()
        .item(get("zoom-in"))
        .item(get("zoom-out"))
        .item(get("zoom-reset"))
        .separator()
        .item(get("terminal"))
        .item(get("raw-view"))
        .separator()
        .fullscreen()
        .build()?;
    let request = SubmenuBuilder::new(app, "Request")
        .item(get("stop-lane"))
        .item(get("stop-all"))
        .item(get("pause-lane"))
        .item(get("continue-lane"))
        .separator()
        .item(get("open-preview"))
        .separator()
        .item(get("rewind-last-turn"))
        .item(get("undo-rewind"))
        .item(get("fork-last-turn"))
        .separator()
        .item(get("approve-plan"))
        .item(get("open-review"))
        .item(get("publish"))
        .separator()
        .item(get("remove-request"))
        .build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;
    let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "Help")
        .item(get("shortcuts"))
        .separator()
        .item(get("send-feedback"))
        .item(get("export-diagnostics"))
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file, &edit, &view, &request, &window, &help])
        .build()
}

/// Vix Code's own Quit, not the system's: the system's quits at once, before Quit can ask about running agents or
/// hosting can drain (tray.rs).
const QUIT: &str = "app-quit";

/// A chosen item goes to the webview as its command id; the system's own items never reach here as commands.
pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    if event.id().as_ref() == QUIT {
        crate::tray::request_quit(app);
    } else if let Some(command) = command(event.id().as_ref()) {
        let _ = app.emit("menu://command", command.id);
    }
}

fn apply<R: Runtime>(items: Vec<MenuItemKind<R>>, enabled: &HashSet<&str>, checked: &HashSet<&str>) {
    for item in items {
        match item {
            MenuItemKind::Submenu(submenu) => {
                if let Ok(children) = submenu.items() {
                    apply(children, enabled, checked);
                }
            }
            MenuItemKind::MenuItem(item) if command(item.id().as_ref()).is_some() => {
                let _ = item.set_enabled(enabled.contains(item.id().as_ref()));
            }
            MenuItemKind::Check(item) if command(item.id().as_ref()).is_some() => {
                let _ = item.set_enabled(enabled.contains(item.id().as_ref()));
                let _ = item.set_checked(checked.contains(item.id().as_ref()));
            }
            _ => {}
        }
    }
}

/// The webview's answer to "what can run now": every menu command not named in `enabled` is disabled.
#[tauri::command]
pub fn menu_state(app: AppHandle, enabled: Vec<String>, checked: Vec<String>) -> Result<(), Failure> {
    let enabled = known_ids(&enabled)?;
    let checked = known_ids(&checked)?;
    if let Some(menu) = app.menu() {
        apply(
            menu.items().map_err(|_| Failure::new("internal", "The menu couldn't be read."))?,
            &enabled,
            &checked,
        );
    }
    Ok(())
}

const MAX_ACCELERATOR_LENGTH: usize = 48;

fn valid_accelerator(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_ACCELERATOR_LENGTH
        && value.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'+' | b',' | b'.' | b'-' | b'=' | b'[' | b']' | b'\\' | b'/' | b';' | b'\'' | b'`'
                )
        })
}

fn checked_accelerators(bindings: &HashMap<String, Option<String>>) -> Result<HashMap<&'static str, Option<String>>, Failure> {
    if bindings.len() > MAX_IDS {
        return Err(Failure::invalid("Too many shortcuts."));
    }
    let mut out = HashMap::new();
    for (id, acc) in bindings {
        let well_formed = !id.is_empty() && id.len() <= MAX_ID_LENGTH && id.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
        if !well_formed {
            return Err(Failure::invalid("A menu item id isn't valid."));
        }
        if let Some(value) = acc {
            if !valid_accelerator(value) {
                return Err(Failure::invalid("A shortcut accelerator isn't valid."));
            }
        }
        if let Some(command) = command(id) {
            out.insert(command.id, acc.clone());
        }
    }
    Ok(out)
}

fn apply_accelerators<R: Runtime>(items: Vec<MenuItemKind<R>>, bindings: &HashMap<&str, Option<String>>) {
    for item in items {
        match item {
            MenuItemKind::Submenu(submenu) => {
                if let Ok(children) = submenu.items() {
                    apply_accelerators(children, bindings);
                }
            }
            MenuItemKind::MenuItem(item) => {
                if let Some(acc) = bindings.get(item.id().as_ref()) {
                    let _ = item.set_accelerator(acc.as_deref());
                }
            }
            MenuItemKind::Check(item) => {
                if let Some(acc) = bindings.get(item.id().as_ref()) {
                    let _ = item.set_accelerator(acc.as_deref());
                }
            }
            _ => {}
        }
    }
}

/// Updates native menu accelerators when the person customizes keyboard shortcuts.
#[tauri::command]
pub fn menu_accelerators(app: AppHandle, bindings: HashMap<String, Option<String>>) -> Result<(), Failure> {
    let checked = checked_accelerators(&bindings)?;
    if let Some(menu) = app.menu() {
        apply_accelerators(
            menu.items().map_err(|_| Failure::new("internal", "The menu couldn't be read."))?,
            &checked,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_accelerators_are_unique() {
        let ids: HashSet<_> = COMMANDS.iter().map(|c| c.id).collect();
        assert_eq!(ids.len(), COMMANDS.len());
        let accelerators: Vec<_> = COMMANDS.iter().filter_map(|c| c.accelerator).collect();
        let unique: HashSet<_> = accelerators.iter().collect();
        assert_eq!(unique.len(), accelerators.len());
        assert!(COMMANDS.iter().all(|c| !c.label.is_empty() && c.id.len() <= MAX_ID_LENGTH));
    }

    #[test]
    fn every_command_maps_back_to_itself() {
        for c in COMMANDS {
            assert_eq!(command(c.id).map(|found| found.id), Some(c.id));
        }
    }

    #[test]
    fn other_ids_are_not_commands() {
        for id in ["", "quit", "about", "Settings", "settings ", "copy", "sign-out", "../settings"] {
            assert!(command(id).is_none(), "{id:?}");
        }
    }

    #[test]
    fn state_ids_are_checked_and_unknown_words_ignored() {
        let ids = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let known = known_ids(&ids(&["stop-all", "sign-out", "next-lane", "toggle-grid"])).unwrap();
        assert_eq!(known, HashSet::from(["stop-all", "toggle-grid"]));
        assert!(known_ids(&ids(&["Stop-All"])).is_err());
        assert!(known_ids(&ids(&["stop all"])).is_err());
        assert!(known_ids(&ids(&[""])).is_err());
        assert!(known_ids(&ids(&["a".repeat(MAX_ID_LENGTH + 1).as_str()])).is_err());
        assert!(known_ids(&vec!["stop-all".to_string(); MAX_IDS + 1]).is_err());
        assert!(known_ids(&[]).unwrap().is_empty());
    }

    #[test]
    fn custom_accelerators_are_checked_and_bad_ones_refused() {
        let map = |pairs: &[(&str, Option<&str>)]| {
            pairs
                .iter()
                .map(|(k, v)| ((*k).to_string(), v.map(str::to_string)))
                .collect::<HashMap<_, _>>()
        };
        let ok = checked_accelerators(&map(&[
            ("palette", Some("CmdOrCtrl+Shift+P")),
            ("terminal", Some("Ctrl+J")),
            ("raw-view", None),
        ]))
        .unwrap();
        assert_eq!(ok.get("palette").and_then(|v| v.as_deref()), Some("CmdOrCtrl+Shift+P"));
        assert_eq!(ok.get("raw-view").and_then(|v| v.as_deref()), None);
        assert!(checked_accelerators(&map(&[("palette", Some(""))])).is_err());
        assert!(checked_accelerators(&map(&[("palette", Some("CmdOrCtrl+K\nQuit"))])).is_err());
        assert!(checked_accelerators(&map(&[("BadId", Some("CmdOrCtrl+K"))])).is_err());
    }

    #[test]
    fn state_dependent_items_start_disabled() {
        for id in [
            "stop-lane",
            "stop-all",
            "pause-lane",
            "continue-lane",
            "fork-last-turn",
            "open-preview",
            "remove-request",
            "approve-plan",
            "open-review",
            "publish",
            "raw-view",
            "terminal",
            "rewind-last-turn",
            "undo-rewind",
            "show-split",
            "toggle-grid",
            "restart-engine",
        ] {
            assert!(!command(id).unwrap().enabled, "{id}");
        }
    }
}
