//! Terminal: the person's own shell in a lane's copy of the project (design § 6.2, "take the wheel"), or in the project
//! folder itself (`terminal_page.rs`). It is the one place where the webview can make this computer run commands as the
//! person, so it is fenced in here, not in the UI (`docs/security-notes.md`):
//! - The webview names a lane; the folder is the copy the engine reported when the lane started, checked to sit
//!   inside the engine's own data folder. No path from the webview is ever used.
//! - No confirmation dialog (the owner's decision of 2026-12-18): the lane's own copy, the cap on open terminals and
//!   their ending with the lane and the app are the fence. Writes are accepted only for a terminal that is open.
//! - The app never types anything. Bytes reach the shell only from `terminal_write`, which carries keystrokes.
//! - The shell gets a clean environment (no Vix Code or agent variables) plus the lane's `PORT` and `VIX_PORT_BASE`.
//! - Output is streamed in bounded events, at most a fixed number unacknowledged, so a flood blocks the shell rather
//!   than the webview. Each terminal is killed by its own child's process id (and its process group) on close, when
//!   the lane is archived, when the window closes and when the app quits.
//! - Input never blocks a caller: the commands are async, and a write is handed to the terminal's own writer thread
//!   through a bounded queue. A shell that doesn't read its input fills the queue and further input is refused
//!   (`terminalBusy`); nothing waits on the PTY on the main thread, so acknowledging output, closing and quitting
//!   always work.
//! - A project's terminal is a page of its own, in a folder the person registered, named by the project's id. Its id is
//!   never a lane's: nothing that works on lanes (their files, their diff, `@`, the browser) can reach it, so no agent does.
//! - A lane may have several tabs (gap 8.2), at most `MAX_PER_LANE` running and `MAX_OPEN` running in all. A tab runs
//!   the shell, an agent's own program from a fixed table or the person's own words, never a shell string
//!   (`terminal_launch.rs`).
//! - Tabs and the end of their scrollback are kept in Rust and written, redacted and bounded, to an owner-only folder
//!   (`terminal_saved.rs`), so they come back after Vix Code quits (gap 8.3): with a fresh shell in the same folder,
//!   under a line that says so, and never in a folder that has gone.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::machine::{Machine, Machines};
use crate::machine_ports::Ports;
use crate::terminal_launch::Launch;
use crate::terminal_saved::{self, SavedTab, Scrollback};

/// At most this many terminals running at once, across all lanes (project terminals have their own cap).
pub(crate) const MAX_OPEN: usize = 4;
/// At most this many running in one lane, so one lane never takes every terminal.
pub(crate) const MAX_PER_LANE: usize = 3;
/// The line a tab that came back from the last run gets above its fresh shell (the webview draws the same line).
pub(crate) const RESTARTED: &str = "\r\n\x1b[2m\u{2500}\u{2500} Restarted after Vix Code quit \u{2500}\u{2500}\x1b[0m\r\n";
/// The same for a tab on another machine, after `Reconnect`: a new shell there, whatever ended the last one.
pub(crate) const RECONNECTED: &str = "\r\n\x1b[2m\u{2500}\u{2500} Connecting again \u{2500}\u{2500}\x1b[0m\r\n";
/// How often changed tabs are written to disk.
const SAVE_EVERY: std::time::Duration = std::time::Duration::from_secs(3);
/// Bytes read from the PTY per event (a few more when a character straddles two reads).
pub(crate) const CHUNK: usize = 16 * 1024;
/// Output events sent but not yet acknowledged by the webview. Past this the reader waits, the PTY's buffer fills
/// and the shell's programs block on their writes.
pub(crate) const WINDOW: usize = 16;
/// Output events still passed on after the program ended, without waiting for the webview: what it had printed (a PTY
/// holds 64 KB at most, read a kilobyte at a time on macOS). Past them, something it left behind is printing.
const LAST: usize = 64;
/// One write: a keystroke, or a paste.
pub(crate) const MAX_WRITE: usize = 64 * 1024;
/// Input waiting for the writer thread, in writes and in bytes. Past either, input is refused rather than waited for.
pub(crate) const QUEUED_WRITES: usize = 64;
pub(crate) const QUEUED_BYTES: usize = 256 * 1024;
const MAX_COLS: u16 = 500;
const MAX_ROWS: u16 = 300;

fn not_found() -> Failure {
    Failure::new("terminalNotFound", "That terminal isn't open.")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl Size {
    pub(crate) fn checked(cols: u16, rows: u16) -> Result<Self, Failure> {
        if !(2..=MAX_COLS).contains(&cols) || !(1..=MAX_ROWS).contains(&rows) {
            return Err(Failure::invalid("The terminal's size isn't valid."));
        }
        Ok(Size { cols, rows })
    }
}

/// What the PTY layer is asked to run.
#[derive(Clone, Debug)]
pub(crate) struct Spec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub size: Size,
}

/// A running terminal's controls. Implemented by the real PTY and by tests' fakes.
pub(crate) trait Pty: Send + Sync {
    /// Called only on the terminal's own writer thread: it may block for as long as the child doesn't read.
    fn write(&self, bytes: &[u8]) -> std::io::Result<()>;
    fn resize(&self, size: Size) -> std::io::Result<()>;
    /// Ends the child (and, on Unix, its process group) by its own id.
    fn kill(&self);
    /// At quit, after `kill`'s grace: ends the child's own process group outright unless the child already ended.
    fn force_kill(&self);
    /// Whether the child has ended and been reaped.
    fn exited(&self) -> bool;
    fn pid(&self) -> Option<u32>;
    /// The process group in front, on Unix.
    fn front_group(&self) -> Option<i32> {
        None
    }
    /// The program in the foreground of a shell's terminal, by name; None at the shell's own prompt, and where the
    /// system doesn't say (Windows).
    fn foreground(&self) -> Option<String>;
}

/// A running terminal as `running.rs` lists it.
#[derive(Clone, Debug)]
pub(crate) struct Live {
    pub id: Uuid,
    pub lane: Uuid,
    pub title: String,
    /// The process the terminal started; on Unix its session's id too.
    pub leader: i32,
    pub foreground: Option<i32>,
}

pub(crate) struct Spawned {
    pub pty: Box<dyn Pty>,
    pub output: Box<dyn Read + Send>,
    /// Blocks until the child exits; its exit code, when it has one.
    pub wait: Box<dyn FnOnce() -> Option<u32> + Send>,
}

pub(crate) trait Spawner: Send + Sync {
    fn spawn(&self, spec: &Spec) -> std::io::Result<Spawned>;
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Event {
    Output { id: Uuid, data: String },
    Exit { id: Uuid, code: Option<u32> },
}

pub(crate) type Variables = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// A registered project by its id (projects.rs), or None once it isn't in Vix Code.
pub(crate) type Registry = Box<dyn Fn(Uuid) -> Option<crate::projects::Project> + Send + Sync>;

pub(crate) type Sink = Arc<dyn Fn(Event) + Send + Sync>;

struct Lane {
    copy: PathBuf,
    project: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TabState {
    /// Its program runs.
    Running,
    /// Its program ended on its own (or the person's `exit`): it stays, with its scrollback, until it's closed or
    /// started again.
    Ended,
    /// It came back from the last run, or the app ended it (the window closed): a fresh shell starts when it's shown,
    /// under the `RESTARTED` line.
    Waiting,
}

/// A tab of a lane's terminal: running, ended or waiting, with the end of its output.
pub(crate) struct Tab {
    /// The lane, or the page of a project's terminal.
    pub(crate) lane: Uuid,
    pub(crate) title: String,
    pub(crate) scrollback: Scrollback,
    state: TabState,
    /// Creation order, for listing.
    seq: u64,
    /// The machine as its `ssh` was started with it (one kept from the last run: as it was when the app started). It stays
    /// when the machine's address is changed, until the tab reconnects.
    pub(crate) machine: Option<Machine>,
}

/// Where a page's shells run: a registered project's own folder, or a saved machine (`machine.rs`). `SignIn`: an agent's
/// own sign-in, opened in Settings › AI accounts. It is never in the strip and never kept for the next launch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Place {
    Project(Uuid),
    Machine(Uuid),
    SignIn,
}

/// A tab of the window's own strip, over one shell or two beside each other.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Page {
    pub(crate) place: Place,
    /// Creation order, for the strip.
    pub(crate) seq: u64,
}

/// Every tab, open or not, and the lanes whose tabs changed since they were last written.
#[derive(Default)]
pub(crate) struct Book {
    pub(crate) tabs: Mutex<HashMap<Uuid, Tab>>,
    /// The project terminals (`terminal_page.rs`), by page id. Locked before `tabs` where both are needed.
    pub(crate) pages: Mutex<HashMap<Uuid, Page>>,
    dirty: Mutex<HashSet<Uuid>>,
    folder: Option<terminal_saved::Folder>,
    seq: std::sync::atomic::AtomicU64,
}

impl Book {
    pub(crate) fn next_seq(&self) -> u64 {
        self.seq.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
    }

    pub(crate) fn touch(&self, lane: Uuid) {
        self.dirty.lock().unwrap().insert(lane);
    }

    fn append(&self, id: Uuid, data: &str) {
        let mut tabs = self.tabs.lock().unwrap();
        if let Some(tab) = tabs.get_mut(&id) {
            tab.scrollback.push(data);
            let lane = tab.lane;
            drop(tabs);
            self.touch(lane);
        }
    }

    /// The program ended. A tab the app ended itself waits for a fresh shell instead.
    fn ended(&self, id: Uuid) {
        let mut tabs = self.tabs.lock().unwrap();
        if let Some(tab) = tabs.get_mut(&id) {
            if tab.state == TabState::Running {
                tab.state = TabState::Ended;
            }
            let lane = tab.lane;
            drop(tabs);
            self.touch(lane);
        }
    }

    /// The app is ending these tabs' programs (the window closed, or it quits): they come back with a fresh shell.
    fn wait_again(&self, ids: &[Uuid]) {
        let mut tabs = self.tabs.lock().unwrap();
        let mut lanes = Vec::new();
        for id in ids {
            if let Some(tab) = tabs.get_mut(id) {
                tab.state = TabState::Waiting;
                lanes.push(tab.lane);
            }
        }
        drop(tabs);
        self.dirty.lock().unwrap().extend(lanes);
    }

    /// The machine of each of a page's tabs, in order, as the tab was started with it.
    pub(crate) fn machines_of(&self, page: Uuid) -> Vec<Machine> {
        let tabs = self.tabs.lock().unwrap();
        Self::lane_tabs(&tabs, page)
            .into_iter()
            .filter_map(|(_, tab)| tab.machine.clone())
            .collect()
    }

    pub(crate) fn lane_tabs(tabs: &HashMap<Uuid, Tab>, lane: Uuid) -> Vec<(Uuid, &Tab)> {
        let mut found: Vec<(Uuid, &Tab)> = tabs
            .iter()
            .filter(|(_, tab)| tab.lane == lane)
            .map(|(&id, tab)| (id, tab))
            .collect();
        found.sort_by_key(|(_, tab)| tab.seq);
        found
    }

    /// Forgets a lane's tabs, in memory and on disk.
    fn forget(&self, lane: Uuid) {
        self.pages.lock().unwrap().remove(&lane);
        self.tabs.lock().unwrap().retain(|_, tab| tab.lane != lane);
        self.dirty.lock().unwrap().remove(&lane);
        if let Some(folder) = &self.folder {
            let _ = folder.remove(lane);
        }
    }

    /// Writes every lane whose tabs changed. A tab ended by the app is saved as one to start again.
    fn flush(&self) {
        let Some(folder) = &self.folder else {
            self.dirty.lock().unwrap().clear();
            return;
        };
        let lanes: Vec<Uuid> = self.dirty.lock().unwrap().drain().collect();
        for lane in lanes {
            let page = self.pages.lock().unwrap().get(&lane).copied();
            if page.is_some_and(|page| page.place == Place::SignIn) {
                continue;
            }
            let saved: Vec<SavedTab> = {
                let tabs = self.tabs.lock().unwrap();
                Self::lane_tabs(&tabs, lane)
                    .into_iter()
                    .map(|(id, tab)| SavedTab {
                        id,
                        title: tab.title.clone(),
                        ended: tab.state == TabState::Ended,
                        scrollback: tab.scrollback.as_str().to_string(),
                    })
                    .collect()
            };
            if folder.save(lane, page.map(|page| (page.place, page.seq)), &saved).is_err() {
                // Tried again on the next pass.
                self.touch(lane);
            }
        }
    }
}

/// One tab as the webview lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TabInfo {
    pub id: Uuid,
    pub title: String,
    /// "open", "ended" or "waiting".
    pub state: &'static str,
    pub scrollback: String,
}

/// Unacknowledged output events. The reader thread waits here when the webview falls behind.
#[derive(Default)]
struct Flow {
    state: Mutex<FlowState>,
    changed: Condvar,
}

#[derive(Default)]
struct FlowState {
    unacknowledged: usize,
    /// The events that may still pass once the program ended; None while it runs.
    last: Option<usize>,
    /// The tab was closed: nothing more passes.
    closed: bool,
}

impl Flow {
    /// Waits for room in the window. False once the tab closed, or the program ended and its last output passed.
    fn reserve(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        while state.unacknowledged >= WINDOW && state.last.is_none() && !state.closed {
            state = self.changed.wait(state).unwrap();
        }
        if state.closed || state.last == Some(0) {
            return false;
        }
        state.last = state.last.map(|left| left - 1);
        state.unacknowledged += 1;
        true
    }

    fn ack(&self, count: usize) {
        let mut state = self.state.lock().unwrap();
        state.unacknowledged = state.unacknowledged.saturating_sub(count);
        self.changed.notify_all();
    }

    /// The program ended on its own: what it printed still passes, without waiting for the webview.
    fn finish(&self) {
        self.state.lock().unwrap().last = Some(LAST);
        self.changed.notify_all();
    }

    fn close(&self) {
        self.state.lock().unwrap().closed = true;
        self.changed.notify_all();
    }
}

/// Input on its way to the writer thread.
struct Input {
    queue: std::sync::mpsc::SyncSender<Vec<u8>>,
    /// Bytes queued and not yet written.
    queued: Arc<std::sync::atomic::AtomicUsize>,
}

struct Open {
    lane: Uuid,
    /// What it runs when that isn't the shell (an agent's program, a command), by its first name.
    program: Option<String>,
    pty: Arc<dyn Pty>,
    flow: Arc<Flow>,
    /// Taken when the terminal ends, so the writer thread stops once the queue drains (or the dead PTY refuses).
    input: Mutex<Option<Input>>,
}

impl Open {
    fn end(&self) {
        self.input.lock().unwrap().take();
        self.flow.close();
        self.pty.kill();
    }

    /// Queues input for the writer thread without waiting. Refused when the child isn't reading it.
    fn send(&self, bytes: Vec<u8>) -> Result<(), Failure> {
        use std::sync::atomic::Ordering;
        use std::sync::mpsc::TrySendError;
        let busy = || Failure::new("terminalBusy", "The terminal isn't reading input right now, so that wasn't sent.");
        let input = self.input.lock().unwrap();
        let input = input.as_ref().ok_or_else(not_found)?;
        let length = bytes.len();
        if input.queued.fetch_add(length, Ordering::SeqCst) + length > QUEUED_BYTES {
            input.queued.fetch_sub(length, Ordering::SeqCst);
            return Err(busy());
        }
        match input.queue.try_send(bytes) {
            Ok(()) => Ok(()),
            Err(error) => {
                input.queued.fetch_sub(length, Ordering::SeqCst);
                match error {
                    TrySendError::Full(_) => Err(busy()),
                    TrySendError::Disconnected(_) => Err(Failure::new("terminalFailed", "The terminal stopped taking input.")),
                }
            }
        }
    }
}

/// The terminal's writer: the only place its PTY is written to. It blocks when the child doesn't read, never a caller.
fn writer(pty: Arc<dyn Pty>) -> Input {
    let (queue, waiting) = std::sync::mpsc::sync_channel::<Vec<u8>>(QUEUED_WRITES);
    let queued = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let written = queued.clone();
    let _ = std::thread::Builder::new().name("terminal-input".into()).spawn(move || {
        while let Ok(bytes) = waiting.recv() {
            let result = pty.write(&bytes);
            written.fetch_sub(bytes.len(), std::sync::atomic::Ordering::SeqCst);
            if result.is_err() {
                break;
            }
        }
    });
    Input { queue, queued }
}

pub struct Terminals {
    /// The engine's data folder, canonical. Every copy must be inside it.
    root: Option<PathBuf>,
    lanes: Mutex<HashMap<Uuid, Lane>>,
    open: Arc<Mutex<HashMap<Uuid, Arc<Open>>>>,
    /// One open at a time, so two clicks never race past the cap.
    pub(crate) opening: tokio::sync::Mutex<()>,
    spawner: Box<dyn Spawner>,
    sink: Sink,
    shell: Shell,
    variables: Variables,
    pub(crate) registry: Registry,
    /// The saved machines and their open ports; None where the app has no machines.
    remote: Option<(Arc<Machines>, Arc<Ports>)>,
    pub(crate) book: Arc<Book>,
}

#[derive(Clone, Debug)]
pub(crate) struct Shell {
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl Shell {
    /// The person's login shell: `$SHELL` when it's an absolute path to a file (and listed in /etc/shells where that
    /// exists), otherwise the system's. On Windows, `%ComSpec%`.
    pub(crate) fn login() -> Self {
        #[cfg(unix)]
        {
            let listed = |path: &Path| {
                std::fs::read_to_string("/etc/shells")
                    .map(|list| list.lines().any(|line| Path::new(line.trim()) == path))
                    .unwrap_or(true)
            };
            let chosen = std::env::var_os("SHELL")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute() && path.is_file() && listed(path));
            let fallback = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
            Shell {
                program: chosen.unwrap_or_else(|| PathBuf::from(fallback)),
                args: vec!["-l".into()],
            }
        }
        #[cfg(windows)]
        {
            let chosen = std::env::var_os("ComSpec")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute() && path.is_file());
            Shell {
                program: chosen.unwrap_or_else(|| PathBuf::from(r"C:\Windows\System32\cmd.exe")),
                args: Vec::new(),
            }
        }
    }
}

/// The variables the shell gets from Vix Code's own environment; nothing else is passed on.
const PASSED: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "PATH",
    "SHELL",
    "SystemRoot",
    "SystemDrive",
    "WINDIR",
    "USERPROFILE",
    "USERNAME",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "ProgramData",
    "ComSpec",
    "PATHEXT",
];

/// The shell's environment: the passed variables, the terminal's own, and the lane's ports.
pub(crate) fn environment(get: &dyn Fn(&str) -> Option<String>, port: Option<u16>) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = PASSED
        .iter()
        .filter_map(|key| get(key).map(|value| (key.to_string(), value)))
        .collect();
    if cfg!(unix) && !env.iter().any(|(key, _)| key == "LANG" || key == "LC_ALL") {
        env.push(("LANG".into(), "en_US.UTF-8".into()));
    }
    env.push(("TERM".into(), "xterm-256color".into()));
    env.push(("COLORTERM".into(), "truecolor".into()));
    env.push(("TERM_PROGRAM".into(), "VixCode".into()));
    if let Some(port) = port {
        env.push(("PORT".into(), port.to_string()));
        env.push(("VIX_PORT_BASE".into(), port.to_string()));
    }
    env
}

/// Decodes PTY output as UTF-8 across reads: a character split between two reads waits in `carry` (at most three
/// bytes); bytes that can never be UTF-8 become U+FFFD.
pub(crate) fn decode(carry: &mut Vec<u8>, chunk: &[u8]) -> String {
    carry.extend_from_slice(chunk);
    let mut out = String::with_capacity(carry.len());
    let mut rest: &[u8] = carry;
    loop {
        match std::str::from_utf8(rest) {
            Ok(text) => {
                out.push_str(text);
                rest = &[];
                break;
            }
            Err(error) => {
                let (good, bad) = rest.split_at(error.valid_up_to());
                out.push_str(std::str::from_utf8(good).unwrap_or_default());
                match error.error_len() {
                    Some(length) => {
                        out.push('\u{FFFD}');
                        rest = &bad[length..];
                    }
                    None => {
                        rest = bad;
                        break;
                    }
                }
            }
        }
    }
    let left = rest.to_vec();
    *carry = left;
    out
}

impl Terminals {
    pub(crate) fn new(root: Option<PathBuf>, spawner: Box<dyn Spawner>, sink: Sink, shell: Shell, variables: Variables) -> Self {
        Terminals {
            root: root.and_then(|root| dunce::canonicalize(&root).ok()),
            lanes: Default::default(),
            open: Default::default(),
            opening: Default::default(),
            spawner,
            sink,
            shell,
            variables,
            registry: Box::new(|_| None),
            remote: None,
            book: Default::default(),
        }
    }

    /// Where a project's terminal may open: the folders the person registered, by id (projects.rs).
    pub(crate) fn with_projects(mut self, registry: Registry) -> Self {
        self.registry = registry;
        self
    }

    /// The machines a page's terminal may be on, and their ports, which close with their page.
    pub(crate) fn with_machines(mut self, machines: Arc<Machines>, ports: Arc<Ports>) -> Self {
        self.remote = Some((machines, ports));
        self
    }

    pub(crate) fn machine(&self, id: Uuid) -> Result<Machine, Failure> {
        self.remote.as_ref().ok_or_else(crate::machine::not_found)?.0.get(id)
    }

    /// Keeps tabs in `folder` across launches: reads what the last run left, and writes changes every few seconds
    /// (and at quit). Tabs read back wait for a fresh shell; none starts until the webview asks.
    pub(crate) fn saving_to(mut self, folder: PathBuf) -> Self {
        let folder = terminal_saved::Folder::new(folder);
        let saved = folder.load();
        let book = Book {
            folder: Some(folder),
            ..Default::default()
        };
        {
            let mut pages = book.pages.lock().unwrap();
            let mut tabs = book.tabs.lock().unwrap();
            for saved in saved {
                if let Some((place, _)) = saved.page {
                    let seq = book.next_seq();
                    pages.insert(saved.lane, Page { place, seq });
                }
                let machine = match saved.page {
                    Some((Place::Machine(id), _)) => self.machine(id).ok(),
                    _ => None,
                };
                for tab in saved.tabs {
                    let state = if tab.ended { TabState::Ended } else { TabState::Waiting };
                    let seq = book.next_seq();
                    tabs.insert(
                        tab.id,
                        Tab {
                            lane: saved.lane,
                            title: tab.title,
                            scrollback: Scrollback::from_text(&tab.scrollback),
                            state,
                            seq,
                            machine: machine.clone(),
                        },
                    );
                }
            }
        }
        self.book = Arc::new(book);
        let weak = Arc::downgrade(&self.book);
        let _ = std::thread::Builder::new().name("terminal-save".into()).spawn(move || loop {
            std::thread::sleep(SAVE_EVERY);
            match weak.upgrade() {
                Some(book) => book.flush(),
                None => break,
            }
        });
        self
    }

    /// Remembers a lane's copy from the engine's answer to `thread.start`. A folder outside the engine's data folder
    /// (or one that isn't a folder) is refused, so a terminal can never open anywhere else.
    pub(crate) fn record(&self, lane: Uuid, project: Uuid, copy: &str) -> Result<(), Failure> {
        let refused = || Failure::new("copyUnavailable", "This agent's copy isn't available.");
        let root = self.root.as_ref().ok_or_else(refused)?;
        let path = Path::new(copy);
        if !path.is_absolute() {
            return Err(refused());
        }
        let copy = dunce::canonicalize(path).map_err(|_| refused())?;
        if !copy.is_dir() || copy == *root || !copy.starts_with(root) {
            return Err(refused());
        }
        self.lanes.lock().unwrap().insert(lane, Lane { copy, project });
        Ok(())
    }

    /// The project of a lane whose copy the engine reported (workspaces.rs runs actions from its folder).
    pub(crate) fn lane_project(&self, lane: Uuid) -> Option<Uuid> {
        self.lanes.lock().unwrap().get(&lane).map(|known| known.project)
    }

    /// The engine supplied this canonical folder at start, fork or restore. The caller must recheck it before use.
    pub(crate) fn lane_copy(&self, lane: Uuid) -> Option<PathBuf> {
        self.lanes.lock().unwrap().get(&lane).map(|known| known.copy.clone())
    }

    /// The lane's copy, still there. A lane whose copy has gone loses its tabs, so nothing ever restores into it.
    fn usable_copy(&self, lane: Uuid) -> Result<PathBuf, Failure> {
        let copy = self
            .lane_copy(lane)
            .ok_or_else(|| Failure::new("laneNotFound", "This agent has no copy to open a terminal in."))?;
        if !copy.is_dir() {
            self.book.forget(lane);
            return Err(Failure::new("copyUnavailable", "This agent's copy isn't available."));
        }
        Ok(copy)
    }

    /// Take the wheel: the lane's first running terminal, or a new shell.
    pub(crate) async fn open(&self, lane: Uuid, port: Option<u16>, size: Size) -> Result<Uuid, Failure> {
        let _one = self.opening.lock().await;
        let running = {
            let open = self.open.lock().unwrap();
            let tabs = self.book.tabs.lock().unwrap();
            Book::lane_tabs(&tabs, lane)
                .into_iter()
                .map(|(id, _)| id)
                .find(|id| open.contains_key(id))
        };
        if let Some(id) = running {
            self.usable_copy(lane)?;
            return Ok(id);
        }
        self.start(lane, port, size, &Launch::Shell, None).map(|(id, _)| id)
    }

    /// A new tab in the lane running `launch`; or, with `resume`, a fresh shell for a tab that ended or came back from
    /// the last run, under a new id (so a late event of the old program can't reach it), keeping its place, its name
    /// and its scrollback.
    pub(crate) async fn create(
        &self,
        lane: Uuid,
        port: Option<u16>,
        size: Size,
        launch: &Launch,
        resume: Option<Uuid>,
    ) -> Result<(Uuid, String), Failure> {
        let _one = self.opening.lock().await;
        self.start(lane, port, size, launch, resume)
    }

    /// Where a tab's program starts: a project page's registered folder, otherwise the lane's copy. A machine's `ssh`
    /// starts in the home folder: the folder on the machine is in its arguments.
    fn usable_folder(&self, lane: Uuid) -> Result<PathBuf, Failure> {
        match self.page(lane).map(|page| page.place) {
            Some(Place::Project(project)) => self.project_folder(project),
            Some(Place::Machine(_) | Place::SignIn) => Ok((self.variables)("HOME").map_or_else(|| "/".into(), PathBuf::from)),
            None => self.usable_copy(lane),
        }
    }

    pub(crate) fn start(
        &self,
        lane: Uuid,
        port: Option<u16>,
        size: Size,
        launch: &Launch,
        resume: Option<Uuid>,
    ) -> Result<(Uuid, String), Failure> {
        let page = self.page(lane);
        let machine = match page.map(|page| page.place) {
            // In the person's own project folder there is only their shell, and a session they had there in an agent's CLI:
            // any other agent's program starts from a lane.
            Some(Place::Project(_)) if !matches!(launch.kind(), Launch::Shell | Launch::Outside { .. }) && resume.is_none() => {
                return Err(Failure::invalid("A project’s terminal opens your own shell."));
            }
            Some(Place::SignIn) if !matches!(launch.kind(), Launch::SignIn { .. }) || resume.is_some() => {
                return Err(Failure::invalid("This terminal only signs in to an agent."));
            }
            Some(Place::Machine(id)) => {
                if !matches!(launch, Launch::Shell | Launch::Agent { .. }) {
                    return Err(Failure::invalid("A machine’s terminal opens your shell or an agent there."));
                }
                if !cfg!(unix) {
                    return Err(Failure::new("machinesUnavailable", "Vix Code can’t use ssh on Windows yet."));
                }
                Some(self.machine(id)?)
            }
            _ => None,
        };
        let mut folder = self.usable_folder(lane)?;
        if page.is_some_and(|page| page.place == Place::SignIn) {
            // The sign-in's own folder: an agent that looks at where it starts finds nothing of the person's.
            folder = launch.sign_in_folder(self.root.as_deref())?;
        }
        if let Launch::Outside { folder: inside, .. } = launch.kind() {
            // Where the session worked: the project's folder or one in it, still there and not a link out of it.
            folder = dunce::canonicalize(inside)
                .ok()
                .filter(|found| found.is_dir() && found.starts_with(&folder))
                .ok_or_else(|| Failure::new("folderMissing", "The folder this session worked in isn't there any more."))?;
        }
        let program = if resume.is_some() {
            None
        } else {
            launch.program_in(self.root.as_deref())?
        };
        {
            // Lanes and projects count apart, so neither takes the other's terminals.
            let pages = self.book.pages.lock().unwrap();
            let open = self.open.lock().unwrap();
            let same_kind = open.values().filter(|o| pages.contains_key(&o.lane) == page.is_some()).count();
            let cap = if page.is_some() {
                crate::terminal_page::MAX_PROJECT_OPEN
            } else {
                MAX_OPEN
            };
            if same_kind >= cap {
                return Err(Failure::new("tooManyTerminals", "Close one of the open terminals to open another."));
            }
            if open.values().filter(|o| o.lane == lane).count() >= MAX_PER_LANE {
                return Err(Failure::new(
                    "tooManyTerminals",
                    if page.is_some() {
                        "Close one of this tab’s terminals to open another."
                    } else {
                        "Close one of this agent’s terminals to open another."
                    },
                ));
            }
        }
        let named = page.map(|page| self.page_title(lane, page.place));
        let tabs = self.book.tabs.lock().unwrap();
        let mine = Book::lane_tabs(&tabs, lane);
        let (title, seq, scrollback) = match resume {
            Some(old) => {
                let tab = tabs.get(&old).filter(|tab| tab.lane == lane).ok_or_else(not_found)?;
                if tab.state == TabState::Running {
                    return Err(Failure::new("terminalRunning", "That terminal is still running."));
                }
                let mut scrollback = tab.scrollback.clone();
                scrollback.push(match tab.state {
                    _ if machine.is_some() => RECONNECTED,
                    TabState::Waiting => RESTARTED,
                    _ => "\r\n",
                });
                let hosts = tab.machine.as_ref().zip(machine.as_ref());
                let title = hosts
                    .and_then(|(old, new)| crate::machine::renamed(&tab.title, &old.address.host, &new.address.host))
                    .and_then(|title| terminal_saved::clean_title(&title))
                    .unwrap_or_else(|| tab.title.clone());
                (title, tab.seq, scrollback)
            }
            None => {
                if mine.len() >= terminal_saved::MAX_TABS {
                    return Err(Failure::new("tooManyTabs", "Close one of this agent’s tabs to open another."));
                }
                let title = match (&program, named) {
                    // The strip shows only a page's first name, so an agent's says which machine it is on.
                    (Some(program), _) => match &machine {
                        Some(machine) => terminal_saved::clean_title(&format!("{} · {}", program.title, machine.address.host))
                            .unwrap_or_else(|| program.title.clone()),
                        None => program.title.clone(),
                    },
                    // The first shell of a project's terminal names its tab after the project.
                    (None, Some(name)) if mine.is_empty() => name,
                    (None, _) => {
                        let taken: HashSet<&str> = mine.iter().map(|(_, tab)| tab.title.as_str()).collect();
                        (1..)
                            .map(|n| if n == 1 { "Shell".to_string() } else { format!("Shell {n}") })
                            .find(|title| !taken.contains(title.as_str()))
                            .unwrap_or_default()
                    }
                };
                (title, self.book.next_seq(), Scrollback::default())
            }
        };
        drop(tabs);
        let (program_path, args) = match (&machine, &self.remote, &program) {
            (Some(machine), Some((machines, _)), program) => (machines.ssh.clone(), machine.terminal_args(program.as_ref())),
            (_, _, Some(program)) => crate::terminal_launch::command_line(&self.shell.program, program),
            _ => (self.shell.program.clone(), self.shell.args.clone()),
        };
        let spec = Spec {
            program: program_path,
            args,
            cwd: folder,
            env: match machine {
                Some(_) => crate::machine::environment(&*self.variables),
                None => environment(&*self.variables, port),
            },
            size,
        };
        let spawned = self
            .spawner
            .spawn(&spec)
            .map_err(|_| Failure::new("terminalFailed", "The terminal couldn't start."))?;
        let id = Uuid::new_v4();
        {
            let mut tabs = self.book.tabs.lock().unwrap();
            if let Some(old) = resume {
                tabs.remove(&old);
            }
            tabs.insert(
                id,
                Tab {
                    lane,
                    title: title.clone(),
                    scrollback,
                    state: TabState::Running,
                    seq,
                    machine: machine.clone(),
                },
            );
        }
        // Reconnected at another address: the ports its old one had open here end with it.
        if let (Some(_), Some((_, ports))) = (&machine, &self.remote) {
            ports.keep(lane, |address| self.page_reaches(lane, address));
        }
        self.book.touch(lane);
        let pty: Arc<dyn Pty> = Arc::from(spawned.pty);
        let open = Arc::new(Open {
            lane,
            // What runs on a machine isn't known here, so closing its tab always asks.
            program: match machine {
                Some(machine) => Some(format!("ssh {}", machine.address.host)),
                None => program.map(|program| program.title),
            },
            input: Mutex::new(Some(writer(pty.clone()))),
            pty,
            flow: Arc::new(Flow::default()),
        });
        self.open.lock().unwrap().insert(id, open.clone());
        self.pump(id, open, spawned.output, spawned.wait);
        Ok((id, title))
    }

    fn pump(&self, id: Uuid, open: Arc<Open>, mut output: Box<dyn Read + Send>, wait: Box<dyn FnOnce() -> Option<u32> + Send>) {
        let sink = self.sink.clone();
        let flow = open.flow.clone();
        let book = self.book.clone();
        let reader = std::thread::Builder::new().name("terminal-output".into()).spawn(move || {
            let mut buffer = vec![0u8; CHUNK];
            let mut carry = Vec::new();
            loop {
                let read = match output.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => read,
                };
                let data = decode(&mut carry, &buffer[..read]);
                if data.is_empty() {
                    continue;
                }
                if !flow.reserve() {
                    break;
                }
                book.append(id, &data);
                sink(Event::Output { id, data });
            }
        });
        let sink = self.sink.clone();
        let registry = self.open.clone();
        let book = self.book.clone();
        let _ = std::thread::Builder::new().name("terminal-wait".into()).spawn(move || {
            let code = wait();
            // Let the last output reach the webview before saying it ended.
            if let Ok(reader) = reader {
                open.flow.finish();
                let _ = reader.join();
            }
            book.ended(id);
            registry.lock().unwrap().remove(&id);
            open.input.lock().unwrap().take();
            sink(Event::Exit { id, code });
        });
    }

    /// The lane's tabs, in order, with their scrollback. A lane whose copy has gone has none (they're forgotten).
    pub(crate) fn tabs(&self, lane: Uuid) -> Result<Vec<TabInfo>, Failure> {
        // A project's folder may be away for a while (a disk not connected): its tabs still list, and say so when they start.
        if self.page(lane).is_none() {
            self.usable_copy(lane)?;
        }
        let open = self.open.lock().unwrap();
        let tabs = self.book.tabs.lock().unwrap();
        Ok(Book::lane_tabs(&tabs, lane)
            .into_iter()
            .map(|(id, tab)| TabInfo {
                id,
                title: tab.title.clone(),
                state: match tab.state {
                    TabState::Running if open.contains_key(&id) => "open",
                    TabState::Running | TabState::Ended => "ended",
                    TabState::Waiting => "waiting",
                },
                scrollback: tab.scrollback.as_str().to_string(),
            })
            .collect())
    }

    /// A tab's name.
    pub(crate) fn title(&self, id: Uuid) -> Option<String> {
        self.book.tabs.lock().unwrap().get(&id).map(|tab| tab.title.clone())
    }

    /// The person names a tab.
    pub(crate) fn rename(&self, id: Uuid, title: &str) -> Result<String, Failure> {
        let title = terminal_saved::clean_title(title).ok_or_else(|| Failure::invalid("A tab needs a name."))?;
        let mut tabs = self.book.tabs.lock().unwrap();
        let tab = tabs.get_mut(&id).ok_or_else(not_found)?;
        tab.title = title.clone();
        let lane = tab.lane;
        drop(tabs);
        self.book.touch(lane);
        Ok(title)
    }

    fn get(&self, id: Uuid) -> Result<Arc<Open>, Failure> {
        self.open.lock().unwrap().get(&id).cloned().ok_or_else(not_found)
    }

    /// The person's keystrokes (or a paste), for a terminal that is open. Never waits for the child to read them.
    pub(crate) fn write(&self, id: Uuid, data: &str) -> Result<(), Failure> {
        if data.is_empty() || data.len() > MAX_WRITE {
            return Err(Failure::invalid("That input is empty or too long."));
        }
        self.get(id)?.send(data.as_bytes().to_vec())
    }

    pub(crate) fn resize(&self, id: Uuid, size: Size) -> Result<(), Failure> {
        self.get(id)?
            .pty
            .resize(size)
            .map_err(|_| Failure::new("terminalFailed", "The terminal couldn't be resized."))
    }

    pub(crate) fn ack(&self, id: Uuid, count: usize) -> Result<(), Failure> {
        self.get(id)?.flow.ack(count.min(WINDOW));
        Ok(())
    }

    /// Closes a tab: ends its program if it runs, and forgets it and its scrollback.
    pub(crate) fn close(&self, id: Uuid) -> Result<(), Failure> {
        let open = self.open.lock().unwrap().remove(&id);
        let tab = self.book.tabs.lock().unwrap().remove(&id);
        if open.is_none() && tab.is_none() {
            return Err(not_found());
        }
        if let Some(tab) = tab {
            // A project's terminal goes with its last tab.
            let empty = !self.book.tabs.lock().unwrap().values().any(|other| other.lane == tab.lane);
            if empty {
                self.book.pages.lock().unwrap().remove(&tab.lane);
                self.close_ports(Some(tab.lane));
            }
            self.book.touch(tab.lane);
        }
        if let Some(open) = open {
            open.end();
        }
        Ok(())
    }

    /// What closing a tab would end besides its shell, by name: the program in its shell's foreground, or the agent or
    /// command the tab runs. None at a prompt, and once it ended.
    pub(crate) fn running(&self, id: Uuid) -> Option<String> {
        let open = self.open.lock().unwrap().get(&id).cloned()?;
        open.program.clone().or_else(|| open.pty.foreground())
    }

    /// Ends the running programs `keep` doesn't keep. Their tabs stay, to start again with a fresh shell.
    fn close_where(&self, keep: impl Fn(&Open) -> bool) {
        let ended: Vec<_> = {
            let mut open = self.open.lock().unwrap();
            let ids: Vec<Uuid> = open.iter().filter(|(_, o)| !keep(o)).map(|(&id, _)| id).collect();
            ids.into_iter().filter_map(|id| open.remove(&id).map(|o| (id, o))).collect()
        };
        let ids: Vec<Uuid> = ended.iter().map(|(id, _)| *id).collect();
        self.book.wait_again(&ids);
        for (_, open) in ended {
            open.end();
        }
    }

    /// Whether a terminal runs in the lane's copy now.
    pub(crate) fn lane_open(&self, lane: Uuid) -> bool {
        self.open.lock().unwrap().values().any(|open| open.lane == lane)
    }

    /// The terminals whose program runs, in the order their tabs were made.
    pub(crate) fn live(&self) -> Vec<Live> {
        let open = self.open.lock().unwrap();
        let tabs = self.book.tabs.lock().unwrap();
        let mut found: Vec<(u64, Live)> = open
            .iter()
            .filter(|(_, open)| !open.pty.exited())
            .filter_map(|(&id, open)| {
                let tab = tabs.get(&id)?;
                let leader = open.pty.pid().and_then(|pid| i32::try_from(pid).ok())?;
                let foreground = open.pty.front_group();
                Some((
                    tab.seq,
                    Live {
                        id,
                        lane: open.lane,
                        title: tab.title.clone(),
                        leader,
                        foreground,
                    },
                ))
            })
            .collect();
        found.sort_by_key(|(seq, _)| *seq);
        found.into_iter().map(|(_, live)| live).collect()
    }

    /// Every lane's copy.
    pub(crate) fn copies(&self) -> Vec<(Uuid, PathBuf)> {
        self.lanes
            .lock()
            .unwrap()
            .iter()
            .map(|(&id, lane)| (id, lane.copy.clone()))
            .collect()
    }

    /// Ends what a terminal runs, keeping the tab: its command in front, and the jobs of `listening` (processes of its
    /// session). With neither, its own program ends, as when its window closes.
    pub(crate) fn stop_command(&self, id: Uuid, listening: &[i32]) -> Result<(), Failure> {
        let pty = self
            .open
            .lock()
            .unwrap()
            .get(&id)
            .map(|open| open.pty.clone())
            .ok_or_else(not_found)?;
        if pty.exited() {
            return Err(not_found());
        }
        #[cfg(unix)]
        if let Some(leader) = pty.pid().and_then(|pid| libc::pid_t::try_from(pid).ok()).filter(|&pid| pid > 1) {
            // Only groups that are in this terminal's session right now, never the shell's own.
            let now = session::groups(leader);
            let mut groups: Vec<libc::pid_t> = pty.front_group().into_iter().collect();
            groups.extend(listening.iter().map(|&pid| unsafe { libc::getpgid(pid) }));
            groups.retain(|group| *group != leader && now.contains(group));
            groups.sort_unstable();
            groups.dedup();
            for &group in &groups {
                unsafe {
                    libc::killpg(group, libc::SIGTERM);
                }
            }
            if !groups.is_empty() {
                return Ok(());
            }
        }
        #[cfg(not(unix))]
        let _ = listening;
        pty.kill();
        Ok(())
    }

    /// Whether a lane's copy is known, so a terminal could open there.
    #[cfg(test)]
    pub(crate) fn knows(&self, lane: Uuid) -> bool {
        self.lanes.lock().unwrap().contains_key(&lane)
    }

    /// The lane was archived: end its terminals, forget its tabs (on disk too) and its copy.
    pub(crate) fn forget_lane(&self, lane: Uuid) {
        self.lanes.lock().unwrap().remove(&lane);
        let ended: Vec<_> = {
            let mut open = self.open.lock().unwrap();
            let ids: Vec<Uuid> = open.iter().filter(|(_, o)| o.lane == lane).map(|(&id, _)| id).collect();
            ids.into_iter().filter_map(|id| open.remove(&id)).collect()
        };
        self.book.forget(lane);
        self.close_ports(Some(lane));
        for open in ended {
            open.end();
        }
    }

    /// Closes a page's ports on its machine, or every page's.
    fn close_ports(&self, page: Option<Uuid>) {
        if let Some((_, ports)) = &self.remote {
            ports.close(page);
        }
    }

    /// The project's lanes and the pages in its own folder.
    fn places_of(&self, project: Uuid) -> Vec<Uuid> {
        let mut places = self.pages_at(Place::Project(project));
        let lanes = self.lanes.lock().unwrap();
        places.extend(lanes.iter().filter_map(|(&id, lane)| (lane.project == project).then_some(id)));
        places
    }

    /// The project's data goes for good: the same for each of its lanes and pages.
    pub(crate) fn forget_project(&self, project: Uuid) {
        for place in self.places_of(project) {
            self.forget_lane(place);
        }
    }

    /// The project was removed from Vix Code: every program in it ends; the tabs stay, written to disk, and are listed
    /// again once its folder is added again.
    pub(crate) fn close_project(&self, project: Uuid) {
        let places = self.places_of(project);
        for &place in &places {
            self.close_ports(Some(place));
        }
        self.close_where(|open| !places.contains(&open.lane));
        self.book.flush();
    }

    /// Terminals open now.
    #[cfg(all(test, unix))]
    pub(crate) fn open_count(&self) -> usize {
        self.open.lock().unwrap().len()
    }

    /// The window closed: every program ends; the tabs stay, written to disk.
    pub(crate) fn close_all(&self) {
        self.close_ports(None);
        self.close_where(|_| false);
        self.book.flush();
    }

    /// The app is quitting: hang up every terminal, give them `grace` to end, then kill what's left right here. The
    /// fallback kill in `kill` runs on a thread that wouldn't outlive the app. Then the tabs are written, to come back
    /// on the next launch.
    pub(crate) fn close_all_at_quit(&self, grace: std::time::Duration) {
        self.close_ports(None);
        let ended: Vec<_> = self.open.lock().unwrap().drain().collect();
        let ids: Vec<Uuid> = ended.iter().map(|(id, _)| *id).collect();
        self.book.wait_again(&ids);
        let ended: Vec<_> = ended.into_iter().map(|(_, open)| open).collect();
        for open in &ended {
            open.end();
        }
        let deadline = std::time::Instant::now() + grace;
        while ended.iter().any(|open| !open.pty.exited()) && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        for open in &ended {
            open.pty.force_kill();
        }
        self.book.flush();
    }

    /// Writes changed tabs now.
    #[cfg(test)]
    fn flush(&self) {
        self.book.flush();
    }

    #[cfg(test)]
    fn count(&self) -> usize {
        self.open.lock().unwrap().len()
    }
}

impl Drop for Terminals {
    fn drop(&mut self) {
        self.close_all();
    }
}

// MARK: The real PTY

pub(crate) struct NativePty;

struct NativeControls {
    master: Mutex<Box<dyn portable_pty::MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    pid: Option<u32>,
    /// Set once the child has been reaped, so its id is never signalled after it could be reused.
    exited: Arc<std::sync::atomic::AtomicBool>,
    /// The session's process groups as they were when the terminal was hung up: the only ones a later kill may reach.
    #[cfg(unix)]
    hung_up: Mutex<Vec<libc::pid_t>>,
}

/// How long a hung-up shell has to end before it's killed outright.
#[cfg(unix)]
const GRACE: std::time::Duration = std::time::Duration::from_secs(3);

/// The terminal's session as the system reports it. The shell leads it, and every job it starts stays in it unless the
/// job makes a session of its own; which shell runs, and whether it passes a hang-up on to its jobs, doesn't matter.
/// Only ids are read; nothing is matched by name.
#[cfg(unix)]
pub(crate) mod session {
    /// Every process id on this computer.
    #[cfg(target_os = "macos")]
    pub(crate) fn pids() -> Vec<libc::pid_t> {
        let estimate = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        if estimate <= 0 {
            return Vec::new();
        }
        let mut buffer: Vec<libc::pid_t> = vec![0; estimate as usize + 64];
        let bytes = (buffer.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
        let count = unsafe { libc::proc_listallpids(buffer.as_mut_ptr().cast(), bytes) };
        buffer.truncate(count.max(0) as usize);
        buffer
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn pids() -> Vec<libc::pid_t> {
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter_map(|entry| entry.file_name().to_str()?.parse().ok())
            .collect()
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    pub(crate) fn pids() -> Vec<libc::pid_t> {
        Vec::new()
    }

    /// A process's own name, as the system reports it.
    pub(super) fn name(pid: libc::pid_t) -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            let mut buffer = [0u8; 64];
            let length = unsafe { libc::proc_name(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
            let name = buffer.get(..usize::try_from(length).ok()?)?;
            (!name.is_empty()).then(|| String::from_utf8_lossy(name).into_owned())
        }
        #[cfg(target_os = "linux")]
        {
            std::fs::read_to_string(format!("/proc/{pid}/comm"))
                .ok()
                .map(|name| name.trim().to_string())
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = pid;
            None
        }
    }

    /// The process groups that have a member in `leader`'s session right now.
    pub(super) fn groups(leader: libc::pid_t) -> Vec<libc::pid_t> {
        let mut groups = Vec::new();
        for pid in pids() {
            if pid > 1 && unsafe { libc::getsid(pid) } == leader {
                let group = unsafe { libc::getpgid(pid) };
                if group > 1 && !groups.contains(&group) {
                    groups.push(group);
                }
            }
        }
        groups
    }

    /// Those of `known` still worth a kill: groups that still have a member in the session, and the shell's own
    /// while it hasn't been reaped. A group whose members all ended is never signalled: its id may be someone else's.
    pub(super) fn survivors(leader: libc::pid_t, known: &[libc::pid_t], leader_exited: bool) -> Vec<libc::pid_t> {
        let now = groups(leader);
        let alive = |group: &libc::pid_t| now.contains(group) || (*group == leader && !leader_exited);
        known.iter().copied().filter(alive).collect()
    }
}

impl Pty for NativeControls {
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        let mut writer = self.writer.lock().unwrap();
        writer.write_all(bytes)?;
        writer.flush()
    }

    fn resize(&self, size: Size) -> std::io::Result<()> {
        self.master
            .lock()
            .unwrap()
            .resize(portable_pty::PtySize {
                rows: size.rows,
                cols: size.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(std::io::Error::other)
    }

    fn kill(&self) {
        use std::sync::atomic::Ordering;
        if self.exited.load(Ordering::SeqCst) {
            return;
        }
        // Hang up as closing a terminal window does: the shell's own process group and the job in the foreground
        // (an interactive shell hangs up its other jobs itself). Only this child's id and its terminal's foreground
        // group are used, never a name.
        #[cfg(unix)]
        {
            let pid = self.pid().and_then(|pid| libc::pid_t::try_from(pid).ok()).filter(|&pid| pid > 1);
            let foreground = self.master.lock().unwrap().process_group_leader().filter(|&group| group > 1);
            // Every group in the terminal's session, so a background job is hung up even by a shell that doesn't
            // pass the hang-up on (dash). One hang-up per group.
            let mut groups = pid.map(session::groups).unwrap_or_default();
            for group in [pid, foreground].into_iter().flatten() {
                if !groups.contains(&group) {
                    groups.push(group);
                }
            }
            for &group in &groups {
                unsafe {
                    libc::killpg(group, libc::SIGHUP);
                }
            }
            *self.hung_up.lock().unwrap() = groups.clone();
            // What ignores the hang-up is killed after a grace period, unless it ended meanwhile.
            if let Some(pid) = pid {
                let exited = self.exited.clone();
                let _ = std::thread::Builder::new().name("terminal-kill".into()).spawn(move || {
                    std::thread::sleep(GRACE);
                    for group in session::survivors(pid, &groups, exited.load(Ordering::SeqCst)) {
                        unsafe {
                            libc::killpg(group, libc::SIGKILL);
                        }
                    }
                });
            }
        }
        // Windows has no hang-up; there (and for a child without an id) the PTY layer ends it.
        if cfg!(windows) || self.pid().is_none() {
            let _ = self.killer.lock().unwrap().kill();
        }
    }

    fn force_kill(&self) {
        #[cfg(unix)]
        if let Some(pid) = self.pid().and_then(|pid| libc::pid_t::try_from(pid).ok()).filter(|&pid| pid > 1) {
            let exited = self.exited();
            // The groups hung up a moment ago; a terminal killed without a hang-up is looked at now, while its
            // shell still holds the session's id.
            let mut known = self.hung_up.lock().unwrap().clone();
            if known.is_empty() && !exited {
                known = session::groups(pid);
                if !known.contains(&pid) {
                    known.push(pid);
                }
            }
            for group in session::survivors(pid, &known, exited) {
                unsafe {
                    libc::killpg(group, libc::SIGKILL);
                }
            }
            return;
        }
        if self.exited() {
            return;
        }
        let _ = self.killer.lock().unwrap().kill();
    }

    fn exited(&self) -> bool {
        self.exited.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn pid(&self) -> Option<u32> {
        self.pid
    }

    #[cfg(unix)]
    fn front_group(&self) -> Option<i32> {
        self.master.lock().unwrap().process_group_leader().filter(|&group| group > 1)
    }

    fn foreground(&self) -> Option<String> {
        #[cfg(unix)]
        {
            let shell = libc::pid_t::try_from(self.pid?).ok()?;
            let group = self.master.lock().unwrap().process_group_leader()?;
            if group <= 1 || group == shell || self.exited() {
                return None;
            }
            // The group's leader may have ended before its other programs (`head` in a pipe): it still runs, unnamed.
            let name = session::name(group).and_then(|name| terminal_saved::clean_title(&name));
            Some(name.unwrap_or_else(|| "A program".into()))
        }
        #[cfg(not(unix))]
        None
    }
}

impl Spawner for NativePty {
    fn spawn(&self, spec: &Spec) -> std::io::Result<Spawned> {
        let system = portable_pty::native_pty_system();
        let pair = system
            .openpty(portable_pty::PtySize {
                rows: spec.size.rows,
                cols: spec.size.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(std::io::Error::other)?;
        let mut command = portable_pty::CommandBuilder::new(&spec.program);
        command.args(&spec.args);
        command.env_clear();
        for (key, value) in &spec.env {
            command.env(key, value);
        }
        command.cwd(&spec.cwd);
        let mut child = pair.slave.spawn_command(command).map_err(std::io::Error::other)?;
        // Only the child holds the terminal's other end, so output ends when it exits.
        drop(pair.slave);
        let output = pair.master.try_clone_reader().map_err(std::io::Error::other)?;
        let writer = pair.master.take_writer().map_err(std::io::Error::other)?;
        let exited = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let reaped = exited.clone();
        let controls = NativeControls {
            exited,
            #[cfg(unix)]
            hung_up: Mutex::new(Vec::new()),
            pid: child.process_id(),
            killer: Mutex::new(child.clone_killer()),
            writer: Mutex::new(writer),
            master: Mutex::new(pair.master),
        };
        Ok(Spawned {
            pty: Box::new(controls),
            output,
            wait: Box::new(move || {
                let code = child.wait().ok().map(|status| status.exit_code());
                reaped.store(true, std::sync::atomic::Ordering::SeqCst);
                code
            }),
        })
    }
}

/// The terminals for the app: events go to the webview; tabs are kept in `saved` across launches.
pub(crate) fn for_app(app: &AppHandle, engine_data: PathBuf, saved: PathBuf, machines: Arc<Machines>, ports: Arc<Ports>) -> Terminals {
    // The engine makes its folder when it starts; make it now so the copies' root can be resolved.
    let _ = std::fs::create_dir_all(&engine_data);
    let events = app.clone();
    Terminals::new(
        Some(engine_data),
        Box::new(NativePty),
        Arc::new(move |event| {
            let _ = match &event {
                Event::Output { .. } => events.emit("terminal://output", &event),
                Event::Exit { .. } => events.emit("terminal://exit", &event),
            };
        }),
        Shell::login(),
        Box::new(|key| std::env::var(key).ok()),
    )
    .with_projects({
        let app = app.clone();
        Box::new(move |project| tauri::Manager::try_state::<AppState>(&app)?.projects.registered(project))
    })
    .with_machines(machines, ports)
    .saving_to(saved)
}

// MARK: Commands

#[tauri::command]
pub(crate) async fn terminal_open(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    lane: Uuid,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let port = match state.engine.session().await {
        Ok(session) => session.environments.port(lane),
        Err(_) => None,
    };
    let id = terminals.open(lane, port, size).await?;
    Ok(json!({ "id": id, "title": terminals.title(id).unwrap_or_else(|| "Shell".into()) }))
}

/// A new tab in the lane: its shell, an agent's own program or the person's command (`terminal_launch.rs`); or, with
/// `resume`, a fresh shell for a tab that ended or came back from the last run.
#[tauri::command]
pub(crate) async fn terminal_new(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    lane: Uuid,
    cols: u16,
    rows: u16,
    launch: Launch,
    resume: Option<Uuid>,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let session = state.engine.session().await.ok();
    let port = session.as_ref().and_then(|session| session.environments.port(lane));
    let launch = launch
        .with_conversation(session.as_ref(), lane)
        .await?
        .located(session.as_ref())
        .await?;
    let (id, title) = terminals.create(lane, port, size, &launch, resume).await?;
    Ok(json!({ "id": id, "title": title }))
}

/// The lane's tabs, with their scrollback (those that came back from the last run included).
#[tauri::command]
pub(crate) async fn terminal_tabs(terminals: State<'_, Arc<Terminals>>, lane: Uuid) -> Result<Vec<TabInfo>, Failure> {
    terminals.tabs(lane)
}

#[tauri::command]
pub(crate) async fn terminal_rename(terminals: State<'_, Arc<Terminals>>, id: Uuid, title: String) -> Result<String, Failure> {
    if title.len() > 1024 {
        return Err(Failure::invalid("That name is too long."));
    }
    terminals.rename(id, &title)
}

/// What closing the tab would end besides its shell, by name; null when nothing.
#[tauri::command]
pub(crate) async fn terminal_running(terminals: State<'_, Arc<Terminals>>, id: Uuid) -> Result<Option<String>, Failure> {
    Ok(terminals.running(id))
}

// Async, so none of them runs on the main thread: a terminal can never hold up the window, its menus or Quit.

#[tauri::command]
pub(crate) async fn terminal_write(terminals: State<'_, Arc<Terminals>>, id: Uuid, data: String) -> Result<(), Failure> {
    terminals.write(id, &data)
}

#[tauri::command]
pub(crate) async fn terminal_resize(terminals: State<'_, Arc<Terminals>>, id: Uuid, cols: u16, rows: u16) -> Result<(), Failure> {
    terminals.resize(id, Size::checked(cols, rows)?)
}

#[tauri::command]
pub(crate) async fn terminal_ack(terminals: State<'_, Arc<Terminals>>, id: Uuid, count: u32) -> Result<(), Failure> {
    terminals.ack(id, count as usize)
}

#[tauri::command]
pub(crate) async fn terminal_close(terminals: State<'_, Arc<Terminals>>, id: Uuid) -> Result<(), Failure> {
    terminals.close(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    /// A fake child: records what it's sent; its output is what the test pushes.
    #[derive(Default)]
    struct FakeState {
        written: Mutex<Vec<u8>>,
        sizes: Mutex<Vec<Size>>,
        killed: AtomicUsize,
        forced: AtomicUsize,
        /// A child that never reads its input: writes block until it's killed.
        deaf: std::sync::atomic::AtomicBool,
        /// Ignores the hang-up, so only `force_kill` ends it.
        stubborn: std::sync::atomic::AtomicBool,
        ended: std::sync::atomic::AtomicBool,
        stuck: (Mutex<bool>, Condvar),
        output: Mutex<Option<std::sync::mpsc::Sender<Vec<u8>>>>,
        exit: Mutex<Option<std::sync::mpsc::Sender<()>>>,
        /// The program in its shell's foreground.
        program: Mutex<Option<String>>,
    }

    impl FakeState {
        fn end(&self) {
            self.ended.store(true, Ordering::SeqCst);
            *self.stuck.0.lock().unwrap() = true;
            self.stuck.1.notify_all();
            self.output.lock().unwrap().take();
            if let Some(exit) = self.exit.lock().unwrap().take() {
                let _ = exit.send(());
            }
        }
    }

    struct FakePty(Arc<FakeState>);

    impl Pty for FakePty {
        fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
            if self.0.deaf.load(Ordering::SeqCst) {
                let mut ended = self.0.stuck.0.lock().unwrap();
                while !*ended {
                    ended = self.0.stuck.1.wait(ended).unwrap();
                }
                return Err(std::io::Error::other("the child ended"));
            }
            self.0.written.lock().unwrap().extend_from_slice(bytes);
            Ok(())
        }
        fn resize(&self, size: Size) -> std::io::Result<()> {
            self.0.sizes.lock().unwrap().push(size);
            Ok(())
        }
        fn kill(&self) {
            self.0.killed.fetch_add(1, Ordering::SeqCst);
            if !self.0.stubborn.load(Ordering::SeqCst) {
                self.0.end();
            }
        }
        fn force_kill(&self) {
            if !self.exited() {
                self.0.forced.fetch_add(1, Ordering::SeqCst);
                self.0.end();
            }
        }
        fn exited(&self) -> bool {
            self.0.ended.load(Ordering::SeqCst)
        }
        fn pid(&self) -> Option<u32> {
            None
        }
        fn foreground(&self) -> Option<String> {
            self.0.program.lock().unwrap().clone()
        }
    }

    struct ChannelReader(std::sync::mpsc::Receiver<Vec<u8>>, Vec<u8>);

    impl Read for ChannelReader {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if self.1.is_empty() {
                match self.0.recv() {
                    Ok(bytes) => self.1 = bytes,
                    Err(_) => return Ok(0),
                }
            }
            let n = buffer.len().min(self.1.len());
            buffer[..n].copy_from_slice(&self.1[..n]);
            self.1.drain(..n);
            Ok(n)
        }
    }

    #[derive(Default)]
    struct FakeSpawner {
        specs: Mutex<Vec<Spec>>,
        children: Mutex<Vec<Arc<FakeState>>>,
    }

    impl Spawner for Arc<FakeSpawner> {
        fn spawn(&self, spec: &Spec) -> std::io::Result<Spawned> {
            self.specs.lock().unwrap().push(spec.clone());
            let state = Arc::new(FakeState::default());
            let (out_tx, out_rx) = std::sync::mpsc::channel();
            let (exit_tx, exit_rx) = std::sync::mpsc::channel();
            *state.output.lock().unwrap() = Some(out_tx);
            *state.exit.lock().unwrap() = Some(exit_tx);
            self.children.lock().unwrap().push(state.clone());
            Ok(Spawned {
                pty: Box::new(FakePty(state)),
                output: Box::new(ChannelReader(out_rx, Vec::new())),
                wait: Box::new(move || exit_rx.recv().ok().map(|_| 0)),
            })
        }
    }

    struct Fixture {
        terminals: Terminals,
        spawner: Arc<FakeSpawner>,
        events: Arc<Mutex<Vec<Event>>>,
        root: PathBuf,
        lane: Uuid,
        project: Uuid,
    }

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vix-terminal-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dunce::canonicalize(dir).unwrap()
    }

    fn fixture() -> Fixture {
        fixture_in(scratch())
    }

    fn fixture_in(root: PathBuf) -> Fixture {
        let spawner = Arc::new(FakeSpawner::default());
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink_events = events.clone();
        let terminals = Terminals::new(
            Some(root.clone()),
            Box::new(spawner.clone()),
            Arc::new(move |event| sink_events.lock().unwrap().push(event)),
            Shell {
                program: "/bin/sh".into(),
                args: Vec::new(),
            },
            Box::new(|key| match key {
                "HOME" => Some("/Users/ada".into()),
                "PATH" => Some("/usr/bin:/bin".into()),
                _ => None,
            }),
        );
        let (lane, project) = (Uuid::new_v4(), Uuid::new_v4());
        let copy = root.join("Agents").join(format!("thread-{lane}"));
        std::fs::create_dir_all(&copy).unwrap();
        terminals.record(lane, project, copy.to_str().unwrap()).unwrap();
        Fixture {
            terminals,
            spawner,
            events,
            root,
            lane,
            project,
        }
    }

    const SIZE: Size = Size { cols: 80, rows: 24 };

    fn eventually(what: &str, mut check: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !check() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[tokio::test]
    async fn an_outside_session_goes_on_only_inside_its_projects_folder() {
        let code = scratch();
        std::fs::create_dir_all(code.join("acme/api")).unwrap();
        std::fs::create_dir_all(code.join("other")).unwrap();
        let project = crate::projects::Project {
            id: Uuid::new_v4(),
            name: "Acme".into(),
            root: code.join("acme"),
        };
        let known = project.clone();
        let mut f = fixture();
        f.terminals = f
            .terminals
            .with_projects(Box::new(move |id| (id == known.id).then(|| known.clone())));
        let session = Uuid::new_v4();
        let launch = |folder: PathBuf| Launch::Outside {
            agent: "codex".into(),
            session,
            folder,
        };
        let place = Place::Project(project.id);
        let (_, _, title) = f.terminals.open_place(place, &launch(code.join("acme/api")), SIZE).await.unwrap();
        assert_eq!(title, "Codex");
        let spec = f.spawner.specs.lock().unwrap().remove(0);
        assert_eq!(spec.cwd, code.join("acme/api"));
        #[cfg(unix)]
        assert_eq!(spec.args[3..], ["codex".to_owned(), "fork".into(), session.to_string()]);
        // Another folder, a link out of the project, or one that's gone.
        #[cfg(unix)]
        std::os::unix::fs::symlink(code.join("other"), code.join("acme/link")).unwrap();
        for folder in ["other", "acme/link", "acme/gone", "acme/../other"] {
            let refused = f.terminals.open_place(place, &launch(code.join(folder)), SIZE).await.unwrap_err();
            assert_eq!(refused.reason, "folderMissing", "{folder}");
        }
        // Any other agent's program still starts from a lane.
        let agent = Launch::Agent { agent: "codex".into() };
        assert_eq!(
            f.terminals.open_place(place, &agent, SIZE).await.unwrap_err().reason,
            "invalidInput"
        );
        assert!(f.spawner.specs.lock().unwrap().is_empty() && f.terminals.pages().len() == 1);
    }

    #[tokio::test]
    async fn a_lane_the_core_does_not_know_is_refused() {
        let f = fixture();
        let error = f.terminals.open(Uuid::new_v4(), None, SIZE).await.unwrap_err();
        assert_eq!(error.reason, "laneNotFound");
        assert!(f.spawner.specs.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn only_copies_inside_the_engine_folder_are_recorded_and_used() {
        let f = fixture();
        let lane = Uuid::new_v4();
        let outside = scratch();
        for path in [
            outside.to_str().unwrap().to_string(),
            "relative/copy".into(),
            f.root.to_str().unwrap().to_string(),
            f.root.join("Agents/../../").to_str().unwrap().to_string(),
            f.root.join("missing").to_str().unwrap().to_string(),
        ] {
            assert_eq!(
                f.terminals.record(lane, f.project, &path).unwrap_err().reason,
                "copyUnavailable",
                "{path}"
            );
        }
        #[cfg(unix)]
        {
            let link = f.root.join("escape");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(f.terminals.record(lane, f.project, link.to_str().unwrap()).is_err());
        }
        assert_eq!(f.terminals.open(lane, None, SIZE).await.unwrap_err().reason, "laneNotFound");
        // The folder comes from what the core recorded, never from the caller; the environment is clean.
        f.terminals.open(f.lane, Some(41020), SIZE).await.unwrap();
        let spec = f.spawner.specs.lock().unwrap()[0].clone();
        assert_eq!(spec.cwd, f.root.join("Agents").join(format!("thread-{}", f.lane)));
        assert!(spec.env.contains(&("PORT".into(), "41020".into())));
        assert!(spec.env.contains(&("VIX_PORT_BASE".into(), "41020".into())));
        assert!(spec.env.contains(&("HOME".into(), "/Users/ada".into())));
        let keys: HashSet<_> = spec.env.iter().map(|(key, _)| key.as_str()).collect();
        assert!(keys
            .iter()
            .all(|key| PASSED.contains(key) || ["TERM", "COLORTERM", "TERM_PROGRAM", "PORT", "VIX_PORT_BASE"].contains(key)));
        assert!(
            f.spawner.children.lock().unwrap()[0].written.lock().unwrap().is_empty(),
            "nothing is typed for the person"
        );
    }

    #[tokio::test]
    async fn a_known_lane_opens_without_a_question_and_archiving_forgets_its_copy() {
        // No native dialog (the owner's decision of 2026-12-18): `open` takes nothing that could ask.
        let f = fixture();
        let id = f.terminals.open(f.lane, None, SIZE).await.unwrap();
        // The same lane's terminal is answered again without a second spawn.
        assert_eq!(f.terminals.open(f.lane, None, SIZE).await.unwrap(), id);
        f.terminals.close(id).unwrap();
        f.terminals.open(f.lane, None, SIZE).await.unwrap();
        assert_eq!(f.spawner.specs.lock().unwrap().len(), 2);
        // Archiving ends the terminal and forgets the copy, so nothing opens there again.
        f.terminals.forget_lane(f.lane);
        assert_eq!(f.terminals.count(), 0);
        assert_eq!(f.terminals.open(f.lane, None, SIZE).await.unwrap_err().reason, "laneNotFound");
    }

    #[tokio::test]
    async fn write_and_resize_need_an_open_terminal() {
        let f = fixture();
        let unknown = Uuid::new_v4();
        assert_eq!(f.terminals.write(unknown, "ls\r").unwrap_err().reason, "terminalNotFound");
        assert_eq!(f.terminals.resize(unknown, SIZE).unwrap_err().reason, "terminalNotFound");
        let id = f.terminals.open(f.lane, None, SIZE).await.unwrap();
        f.terminals.write(id, "ls\r").unwrap();
        f.terminals.resize(id, Size::checked(120, 40).unwrap()).unwrap();
        let child = f.spawner.children.lock().unwrap()[0].clone();
        eventually("the input", || &*child.written.lock().unwrap() == b"ls\r");
        assert_eq!(child.sizes.lock().unwrap()[0], Size { cols: 120, rows: 40 });
        assert!(f.terminals.write(id, "").is_err());
        assert!(f.terminals.write(id, &"x".repeat(MAX_WRITE + 1)).is_err());
        assert!(Size::checked(0, 24).is_err() && Size::checked(80, 0).is_err() && Size::checked(MAX_COLS + 1, 24).is_err());
        f.terminals.close(id).unwrap();
        assert_eq!(child.killed.load(Ordering::SeqCst), 1, "closing kills the child");
        assert_eq!(f.terminals.write(id, "ls\r").unwrap_err().reason, "terminalNotFound");
        assert_eq!(f.terminals.resize(id, SIZE).unwrap_err().reason, "terminalNotFound");
        assert_eq!(f.terminals.close(id).unwrap_err().reason, "terminalNotFound");
        eventually("the exit event", || {
            f.events
                .lock()
                .unwrap()
                .iter()
                .any(|e| matches!(e, Event::Exit { id: exited, .. } if *exited == id))
        });
    }

    #[tokio::test]
    async fn at_most_a_few_terminals_are_open() {
        let f = fixture();
        let mut ids = Vec::new();
        for _ in 0..MAX_OPEN {
            let lane = Uuid::new_v4();
            let copy = f.root.join(format!("thread-{lane}"));
            std::fs::create_dir_all(&copy).unwrap();
            f.terminals.record(lane, f.project, copy.to_str().unwrap()).unwrap();
            ids.push(f.terminals.open(lane, None, SIZE).await.unwrap());
        }
        assert_eq!(f.terminals.open(f.lane, None, SIZE).await.unwrap_err().reason, "tooManyTerminals");
        f.terminals.close(ids[0]).unwrap();
        f.terminals.open(f.lane, None, SIZE).await.unwrap();
        f.terminals.forget_project(f.project);
        assert_eq!(f.terminals.count(), 0);
        assert!(f
            .spawner
            .children
            .lock()
            .unwrap()
            .iter()
            .all(|c| c.killed.load(Ordering::SeqCst) >= 1));
    }

    /// The deadlock the writer thread exists for: a child that never reads its input, a full paste, and a webview
    /// that still has to acknowledge output and close the terminal. No call may wait on the child.
    #[tokio::test]
    async fn a_child_that_never_reads_input_never_blocks_a_caller() {
        let f = fixture();
        let id = f.terminals.open(f.lane, None, SIZE).await.unwrap();
        let child = f.spawner.children.lock().unwrap()[0].clone();
        child.deaf.store(true, Ordering::SeqCst);
        let paste = "x".repeat(MAX_WRITE);
        let started = Instant::now();
        let mut refused = None;
        for _ in 0..(QUEUED_BYTES / MAX_WRITE + 2) {
            if let Err(error) = f.terminals.write(id, &paste) {
                refused = Some(error.reason);
                break;
            }
        }
        assert_eq!(
            refused.as_deref(),
            Some("terminalBusy"),
            "input past the queue is refused, not waited for"
        );
        f.terminals.write(id, "y").unwrap_err();
        f.terminals.ack(id, 1).unwrap();
        f.terminals.resize(id, SIZE).unwrap();
        f.terminals.close(id).unwrap();
        assert!(started.elapsed() < Duration::from_secs(2), "every call returned at once");
        assert_eq!(child.killed.load(Ordering::SeqCst), 1);
        assert_eq!(f.terminals.write(id, "y").unwrap_err().reason, "terminalNotFound");
        eventually("the exit event", || {
            f.events
                .lock()
                .unwrap()
                .iter()
                .any(|e| matches!(e, Event::Exit { id: exited, .. } if *exited == id))
        });
    }

    #[tokio::test]
    async fn quitting_kills_a_terminal_that_ignores_the_hang_up_before_returning() {
        let f = fixture();
        let id = f.terminals.open(f.lane, None, SIZE).await.unwrap();
        let stubborn = f.spawner.children.lock().unwrap()[0].clone();
        stubborn.stubborn.store(true, Ordering::SeqCst);
        let lane = Uuid::new_v4();
        let copy = f.root.join(format!("thread-{lane}"));
        std::fs::create_dir_all(&copy).unwrap();
        f.terminals.record(lane, f.project, copy.to_str().unwrap()).unwrap();
        f.terminals.open(lane, None, SIZE).await.unwrap();
        let polite = f.spawner.children.lock().unwrap()[1].clone();
        f.terminals.close_all_at_quit(Duration::from_millis(100));
        assert_eq!(f.terminals.count(), 0);
        assert_eq!(stubborn.killed.load(Ordering::SeqCst), 1, "hung up first");
        assert_eq!(
            stubborn.forced.load(Ordering::SeqCst),
            1,
            "then killed before the app goes on to exit"
        );
        assert_eq!(
            polite.forced.load(Ordering::SeqCst),
            0,
            "one that ended on the hang-up isn't signalled again"
        );
        assert_eq!(f.terminals.write(id, "x").unwrap_err().reason, "terminalNotFound");
    }

    #[test]
    fn output_is_decoded_across_reads() {
        let mut carry = Vec::new();
        let text = "naïve → ok";
        let bytes = text.as_bytes();
        let split = text.find('→').unwrap() + 1;
        let mut out = decode(&mut carry, &bytes[..split]);
        assert!(carry.len() <= 3 && !carry.is_empty());
        out += &decode(&mut carry, &bytes[split..]);
        assert_eq!(out, text);
        assert!(carry.is_empty());
        assert_eq!(decode(&mut carry, &[b'a', 0xFF, b'b']), "a\u{FFFD}b");
    }

    #[tokio::test]
    async fn output_is_bounded_and_waits_for_the_webview() {
        let f = fixture();
        let id = f.terminals.open(f.lane, None, SIZE).await.unwrap();
        let child = f.spawner.children.lock().unwrap()[0].clone();
        let sender = child.output.lock().unwrap().clone().unwrap();
        // A flood: far more than the window holds.
        for _ in 0..(WINDOW * 4) {
            sender.send(vec![b'x'; CHUNK * 2]).unwrap();
        }
        let outputs = |events: &Mutex<Vec<Event>>| {
            events
                .lock()
                .unwrap()
                .iter()
                .filter_map(|e| match e {
                    Event::Output { data, .. } => Some(data.len()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        eventually("a full window", || outputs(&f.events).len() == WINDOW);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(outputs(&f.events).len(), WINDOW, "nothing more until the webview acknowledges");
        assert!(outputs(&f.events).iter().all(|&len| len <= CHUNK + 3));
        f.terminals.ack(id, 4).unwrap();
        eventually("four more", || outputs(&f.events).len() == WINDOW + 4);
        assert!(f.terminals.ack(Uuid::new_v4(), 1).is_err());
        f.terminals.close(id).unwrap();
    }

    #[tokio::test]
    async fn what_a_program_printed_before_it_ended_still_arrives() {
        let f = fixture();
        f.terminals.open(f.lane, None, SIZE).await.unwrap();
        let child = f.spawner.children.lock().unwrap()[0].clone();
        let sender = child.output.lock().unwrap().clone().unwrap();
        for _ in 0..WINDOW + 3 {
            sender.send(b"line ".to_vec()).unwrap();
        }
        sender.send(b"24 passed".to_vec()).unwrap();
        drop(sender);
        // The webview is behind when the program ends.
        eventually("a full window", || text(&f.events).len() == WINDOW * 5);
        child.end();
        let ended = || f.events.lock().unwrap().iter().any(|e| matches!(e, Event::Exit { .. }));
        eventually("the end", ended);
        assert_eq!(text(&f.events), format!("{}24 passed", "line ".repeat(WINDOW + 3)));
        assert!(f.terminals.tabs(f.lane).unwrap()[0].scrollback.ends_with("24 passed"));

        // Something it left behind that prints on doesn't keep the tab open.
        let id = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap().0;
        let child = f.spawner.children.lock().unwrap()[1].clone();
        let sender = child.output.lock().unwrap().clone().unwrap();
        for _ in 0..WINDOW + LAST * 2 {
            sender.send(b"still here ".to_vec()).unwrap();
        }
        child.end();
        eventually("the second end", || {
            f.events
                .lock()
                .unwrap()
                .iter()
                .any(|e| matches!(e, Event::Exit { id: exited, .. } if *exited == id))
        });
        drop(sender);
    }

    fn lane_in(f: &Fixture) -> Uuid {
        let lane = Uuid::new_v4();
        let copy = f.root.join(format!("thread-{lane}"));
        std::fs::create_dir_all(&copy).unwrap();
        f.terminals.record(lane, f.project, copy.to_str().unwrap()).unwrap();
        lane
    }

    fn agent(id: &str) -> Launch {
        Launch::Agent { agent: id.into() }
    }

    #[tokio::test]
    async fn a_lane_has_several_tabs_within_the_caps_per_lane_and_overall() {
        let f = fixture();
        let mut ids = Vec::new();
        for _ in 0..MAX_PER_LANE {
            ids.push(f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap());
        }
        let titles: Vec<&str> = ids.iter().map(|(_, title)| title.as_str()).collect();
        assert_eq!(titles, ["Shell", "Shell 2", "Shell 3"]);
        let refused = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap_err();
        assert_eq!(refused.reason, "tooManyTerminals", "a lane never takes every terminal");
        // Take the wheel answers the lane's first running tab rather than opening another.
        assert_eq!(f.terminals.open(f.lane, None, SIZE).await.unwrap(), ids[0].0);
        // Another lane may still open one; then the overall cap holds.
        let other = lane_in(&f);
        f.terminals.create(other, None, SIZE, &Launch::Shell, None).await.unwrap();
        let third = lane_in(&f);
        assert_eq!(f.terminals.open(third, None, SIZE).await.unwrap_err().reason, "tooManyTerminals");
        assert_eq!(f.terminals.count(), MAX_OPEN);
        // The tabs list in the order they were made; closing one forgets it.
        f.terminals.close(ids[1].0).unwrap();
        let listed: Vec<String> = f.terminals.tabs(f.lane).unwrap().into_iter().map(|t| t.title).collect();
        assert_eq!(listed, ["Shell", "Shell 3"]);
        assert_eq!(
            f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap().1,
            "Shell 2"
        );
        assert_eq!(f.spawner.specs.lock().unwrap().len(), MAX_OPEN + 1);
    }

    #[tokio::test]
    async fn a_lane_keeps_a_bounded_number_of_tabs() {
        let f = fixture();
        for _ in 0..terminal_saved::MAX_TABS {
            let (id, _) = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap();
            let child = f.spawner.children.lock().unwrap().last().unwrap().clone();
            child.end();
            eventually("the tab to end", || {
                f.terminals.tabs(f.lane).unwrap().iter().any(|t| t.id == id && t.state == "ended")
            });
        }
        let refused = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap_err();
        assert_eq!(refused.reason, "tooManyTabs");
    }

    #[tokio::test]
    async fn an_agent_tab_runs_its_fixed_program_in_the_copy_and_nothing_is_typed() {
        let f = fixture();
        let (_, title) = f.terminals.create(f.lane, Some(41020), SIZE, &agent("codex"), None).await.unwrap();
        assert_eq!(title, "Codex");
        let words = Launch::Command {
            argv: vec!["npm".into(), "run".into(), "dev; rm -rf ~".into()],
        };
        let (_, title) = f.terminals.create(f.lane, None, SIZE, &words, None).await.unwrap();
        assert_eq!(title, "npm");
        let specs = f.spawner.specs.lock().unwrap().clone();
        assert_eq!(specs[0].cwd, f.root.join("Agents").join(format!("thread-{}", f.lane)));
        assert!(specs[0].env.contains(&("PORT".into(), "41020".into())));
        if cfg!(unix) {
            assert_eq!(specs[0].args, ["-l", "-c", crate::terminal_launch::EXEC, "codex"]);
            assert_eq!(
                specs[1].args,
                ["-l", "-c", crate::terminal_launch::EXEC, "npm", "run", "dev; rm -rf ~"]
            );
        }
        for child in f.spawner.children.lock().unwrap().iter() {
            assert!(child.written.lock().unwrap().is_empty(), "nothing is typed for the person");
        }
        // An agent without a known program, or words that aren't a command, start nothing.
        for launch in [agent("deepseek"), Launch::Command { argv: vec!["-rf".into()] }] {
            let error = f.terminals.create(f.lane, None, SIZE, &launch, None).await.unwrap_err();
            assert_eq!(error.reason, "invalidInput");
        }
        assert_eq!(f.spawner.specs.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_tab_is_renamed_within_bounds() {
        let f = fixture();
        let (id, _) = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap();
        assert_eq!(f.terminals.rename(id, "  dev\nserver ").unwrap(), "dev server");
        assert_eq!(f.terminals.rename(id, " ").unwrap_err().reason, "invalidInput");
        assert_eq!(f.terminals.rename(Uuid::new_v4(), "x").unwrap_err().reason, "terminalNotFound");
        assert_eq!(f.terminals.tabs(f.lane).unwrap()[0].title, "dev server");
    }

    /// Terminals that keep their tabs in `folder`, over the engine folder `root` (the same one on the next launch).
    fn saving(folder: &Path, root: Option<PathBuf>) -> (Fixture, PathBuf) {
        let f = fixture_in(root.unwrap_or_else(scratch));
        let terminals = Terminals::new(
            Some(f.root.clone()),
            Box::new(f.spawner.clone()),
            Arc::new(|_| {}),
            Shell {
                program: "/bin/sh".into(),
                args: Vec::new(),
            },
            Box::new(|_| None),
        )
        .saving_to(folder.to_path_buf());
        let copy = f.root.join("Agents").join(format!("thread-{}", f.lane));
        terminals.record(f.lane, f.project, copy.to_str().unwrap()).unwrap();
        (Fixture { terminals, ..f }, copy)
    }

    fn output(f: &Fixture, child: usize, data: &str) {
        let child = f.spawner.children.lock().unwrap()[child].clone();
        child
            .output
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .send(data.as_bytes().to_vec())
            .unwrap();
    }

    #[tokio::test]
    async fn tabs_come_back_after_a_quit_with_a_fresh_shell_under_a_line_that_says_so() {
        let folder = scratch().join("Terminals");
        let (f, copy) = saving(&folder, None);
        let (shell, _) = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap();
        let (done, _) = f.terminals.create(f.lane, None, SIZE, &agent("claudeCode"), None).await.unwrap();
        f.terminals.rename(shell, "dev server").unwrap();
        output(
            &f,
            0,
            "$ export GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789AB\r\n$ npm run dev\r\nready\r\n",
        );
        eventually("the output", || f.terminals.tabs(f.lane).unwrap()[0].scrollback.contains("ready"));
        // The agent's program ended on its own before the quit; the shell was still running.
        f.spawner.children.lock().unwrap()[1].end();
        eventually("the agent to end", || f.terminals.count() == 1);
        f.terminals.close_all_at_quit(Duration::from_millis(50));
        let file = std::fs::read_to_string(folder.join(format!("{}.json", f.lane))).unwrap();
        assert!(!file.contains("ghp_"), "the scrollback is redacted before it's saved");
        drop(f.terminals);

        // The next launch: the same folder, the lane recorded again when the engine reports it.
        let (g, _) = saving(&folder, Some(f.root.clone()));
        let g = Fixture { lane: f.lane, ..g };
        g.terminals.record(g.lane, g.project, copy.to_str().unwrap()).unwrap();
        let tabs = g.terminals.tabs(g.lane).unwrap();
        assert_eq!(tabs.len(), 2);
        assert_eq!(
            (tabs[0].id, tabs[0].title.as_str(), tabs[0].state),
            (shell, "dev server", "waiting")
        );
        assert!(tabs[0].scrollback.contains("GH_TOKEN=[redacted]") && tabs[0].scrollback.contains("ready"));
        assert_eq!((tabs[1].id, tabs[1].state), (done, "ended"), "an ended tab comes back ended");
        assert!(g.spawner.specs.lock().unwrap().is_empty(), "nothing starts until it's asked for");
        // Asked for: a fresh shell (never the agent again) in the same folder, under a new id.
        let (fresh, title) = g.terminals.create(g.lane, None, SIZE, &agent("codex"), Some(shell)).await.unwrap();
        assert_ne!(fresh, shell);
        assert_eq!(title, "dev server");
        let spec = g.spawner.specs.lock().unwrap()[0].clone();
        assert_eq!(
            (spec.program.clone(), spec.cwd.clone()),
            (PathBuf::from("/bin/sh"), dunce::canonicalize(&copy).unwrap())
        );
        let tabs = g.terminals.tabs(g.lane).unwrap();
        assert_eq!((tabs[0].id, tabs[0].state), (fresh, "open"), "it keeps its place");
        assert!(tabs[0].scrollback.ends_with(RESTARTED));
        assert!(RESTARTED.contains("Restarted after Vix Code quit"));
        // A tab that is running can't be resumed; one that is gone isn't found.
        assert_eq!(
            g.terminals
                .create(g.lane, None, SIZE, &Launch::Shell, Some(fresh))
                .await
                .unwrap_err()
                .reason,
            "terminalRunning"
        );
        assert_eq!(
            g.terminals
                .create(g.lane, None, SIZE, &Launch::Shell, Some(shell))
                .await
                .unwrap_err()
                .reason,
            "terminalNotFound"
        );
        // The ended one starts again without the line.
        g.terminals.create(g.lane, None, SIZE, &Launch::Shell, Some(done)).await.unwrap();
        assert!(!g.terminals.tabs(g.lane).unwrap()[1].scrollback.contains("Restarted"));
    }

    #[tokio::test]
    async fn tabs_never_come_back_into_a_folder_that_has_gone() {
        let folder = scratch().join("Terminals");
        let (f, copy) = saving(&folder, None);
        let (id, _) = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap();
        f.terminals.close_all_at_quit(Duration::from_millis(50));
        let file = folder.join(format!("{}.json", f.lane));
        assert!(file.exists());
        drop(f.terminals);
        let (g, _) = saving(&folder, Some(f.root.clone()));
        g.terminals.record(f.lane, g.project, copy.to_str().unwrap()).unwrap();
        std::fs::remove_dir_all(&copy).unwrap();
        assert_eq!(g.terminals.tabs(f.lane).unwrap_err().reason, "copyUnavailable");
        assert_eq!(
            g.terminals
                .create(f.lane, None, SIZE, &Launch::Shell, Some(id))
                .await
                .unwrap_err()
                .reason,
            "copyUnavailable"
        );
        assert!(!file.exists(), "its tabs are forgotten, on disk too");
        assert!(g.spawner.specs.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn archiving_a_lane_forgets_its_saved_tabs_and_closing_a_tab_rewrites_the_file() {
        let folder = scratch().join("Terminals");
        let (f, _) = saving(&folder, None);
        let (first, _) = f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap();
        f.terminals.create(f.lane, None, SIZE, &Launch::Shell, None).await.unwrap();
        f.terminals.flush();
        let file = folder.join(format!("{}.json", f.lane));
        let saved = |file: &Path| -> usize {
            let value: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
            value["tabs"].as_array().unwrap().len()
        };
        assert_eq!(saved(&file), 2);
        f.terminals.close(first).unwrap();
        f.terminals.flush();
        assert_eq!(saved(&file), 1);
        f.terminals.forget_lane(f.lane);
        assert!(!file.exists());
        assert_eq!(f.terminals.count(), 0);
    }

    #[cfg(unix)]
    fn native(root: &Path) -> (Terminals, Arc<Mutex<Vec<Event>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let terminals = Terminals::new(
            Some(root.to_path_buf()),
            Box::new(NativePty),
            Arc::new(move |event| sink.lock().unwrap().push(event)),
            Shell {
                program: "/bin/sh".into(),
                args: Vec::new(),
            },
            Box::new(|key| std::env::var(key).ok()),
        );
        (terminals, events)
    }

    fn text(events: &Mutex<Vec<Event>>) -> String {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                Event::Output { data, .. } => Some(data.as_str()),
                _ => None,
            })
            .collect()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_real_pty_echoes_in_the_copy_with_the_lane_port() {
        let root = scratch();
        let copy = root.join("thread-echo");
        std::fs::create_dir_all(&copy).unwrap();
        let (terminals, events) = native(&root);
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let id = terminals.open(lane, Some(41030), SIZE).await.unwrap();
        terminals.write(id, "echo \"vix-$((40+2))-$PORT-$(pwd -P)\"\r").unwrap();
        let expected = format!("vix-42-41030-{}", copy.display());
        eventually("the echo", || {
            terminals.ack(id, WINDOW).ok();
            text(&events).contains(&expected)
        });
        terminals.write(id, "exit\r").unwrap();
        eventually("the exit", || {
            events.lock().unwrap().iter().any(|e| matches!(e, Event::Exit { .. }))
        });
        assert_eq!(terminals.write(id, "ls\r").unwrap_err().reason, "terminalNotFound");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn closing_kills_the_child_and_its_jobs() {
        let root = scratch();
        let copy = root.join("thread-kill");
        std::fs::create_dir_all(&copy).unwrap();
        let (terminals, events) = native(&root);
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let id = terminals.open(lane, None, SIZE).await.unwrap();
        let pid = terminals.get(id).unwrap().pty.pid().unwrap() as libc::pid_t;
        // A job in the shell's process group, that would outlive a plain kill of the shell.
        terminals.write(id, "sleep 300 & p=$! ; echo job-$p\r").unwrap();
        let job_pid = |output: String| -> Option<libc::pid_t> {
            output
                .split("job-")
                .filter_map(|rest| rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok())
                .last()
        };
        eventually("the job's pid", || {
            terminals.ack(id, WINDOW).ok();
            job_pid(text(&events)).is_some()
        });
        let job = job_pid(text(&events)).unwrap();
        terminals.close(id).unwrap();
        let alive = |pid: libc::pid_t| unsafe { libc::kill(pid, 0) } == 0;
        eventually("the shell to end", || !alive(pid));
        eventually("its job to end", || {
            // The job is reparented and reaped by init once it ends.
            !alive(job)
        });
        assert_eq!(terminals.count(), 0);
    }

    /// A command tab runs the person's words through the fixed script: in the copy, nothing in a word expanded.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_real_command_tab_runs_its_words_as_given() {
        let root = scratch();
        let copy = root.join("thread-command");
        std::fs::create_dir_all(&copy).unwrap();
        let (terminals, events) = native(&root);
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let words = Launch::Command {
            argv: vec![
                "/bin/sh".into(),
                "-c".into(),
                "printf 'in-%s|%s' \"$(pwd -P)\" \"$1\"".into(),
                "sh".into(),
                "$((40+2)) `id`".into(),
            ],
        };
        let (id, title) = terminals.create(lane, None, SIZE, &words, None).await.unwrap();
        assert_eq!(title, "sh");
        let expected = format!("in-{}|$((40+2)) `id`", copy.display());
        eventually("the command's output", || {
            terminals.ack(id, WINDOW).ok();
            text(&events).contains(&expected)
        });
        eventually("the command to end", || {
            events.lock().unwrap().iter().any(|e| matches!(e, Event::Exit { .. }))
        });
        assert_eq!(
            terminals.tabs(lane).unwrap()[0].state,
            "ended",
            "its tab stays, ended, with its output"
        );
    }

    /// Stop (running.rs) ends the command in front and leaves the shell and its tab; with nothing in front it ends the
    /// shell, and the tab stays.
    #[cfg(unix)]
    #[tokio::test]
    async fn stopping_a_command_leaves_its_shell_and_tab() {
        let root = scratch();
        let copy = root.join("thread-stop");
        std::fs::create_dir_all(&copy).unwrap();
        let (terminals, events) = native(&root);
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let id = terminals.open(lane, None, SIZE).await.unwrap();
        terminals.write(id, "set -m; echo up-$((40+2)); sleep 300\r").unwrap();
        eventually("the command to start", || {
            terminals.ack(id, WINDOW).ok();
            text(&events).contains("up-42") && terminals.live()[0].foreground != Some(terminals.live()[0].leader)
        });
        let live = terminals.live().remove(0);
        assert_eq!((live.id, live.lane), (id, lane));
        terminals.stop_command(id, &[]).unwrap();
        eventually("the shell to be in front again", || {
            terminals.ack(id, WINDOW).ok();
            terminals.live().first().is_some_and(|live| live.foreground == Some(live.leader))
        });
        terminals.stop_command(id, &[]).unwrap();
        eventually("the shell to end", || terminals.live().is_empty());
        assert_eq!(terminals.tabs(lane).unwrap().len(), 1);
        assert_eq!(terminals.stop_command(Uuid::new_v4(), &[]).unwrap_err().reason, "terminalNotFound");
    }

    /// A shell that ignores the hang-up is killed at quit before `close_all_at_quit` returns, not by the fallback
    /// thread three seconds later (which wouldn't outlive the app).
    #[cfg(unix)]
    #[tokio::test]
    async fn quitting_kills_a_real_shell_that_ignores_the_hang_up() {
        let root = scratch();
        let copy = root.join("thread-stubborn");
        std::fs::create_dir_all(&copy).unwrap();
        let terminals = Terminals::new(
            Some(root.clone()),
            Box::new(NativePty),
            Arc::new(|_| {}),
            Shell {
                program: "/bin/sh".into(),
                args: vec!["-c".into(), "trap '' HUP; echo ready; while :; do sleep 1; done".into()],
            },
            Box::new(|key| std::env::var(key).ok()),
        );
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let id = terminals.open(lane, None, SIZE).await.unwrap();
        let pid = terminals.get(id).unwrap().pty.pid().unwrap() as libc::pid_t;
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        terminals.close_all_at_quit(Duration::from_millis(200));
        let alive = |pid: libc::pid_t| unsafe { libc::kill(pid, 0) } == 0;
        // Killed before the call returned; give the wait thread a moment to reap it.
        let deadline = Instant::now() + Duration::from_millis(800);
        while alive(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!alive(pid), "ended well before the three-second fallback");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    /// A background job that ignores the hang-up, under a shell that ends on it: the job is in the terminal's session,
    /// so quitting kills it too, and a process outside the session is left alone.
    #[cfg(unix)]
    #[tokio::test]
    async fn quitting_kills_a_job_that_ignores_the_hang_up_and_nothing_outside_the_session() {
        let root = scratch();
        let copy = root.join("thread-nohup");
        std::fs::create_dir_all(&copy).unwrap();
        let (terminals, events) = native(&root);
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let id = terminals.open(lane, None, SIZE).await.unwrap();
        let mut bystander = std::process::Command::new("/bin/sleep").arg("300").spawn().unwrap();
        terminals.write(id, "(trap '' HUP; exec sleep 300) & p=$! ; echo job-$p\r").unwrap();
        let job_pid = |output: String| -> Option<libc::pid_t> {
            output
                .split("job-")
                .filter_map(|rest| rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok())
                .last()
        };
        eventually("the job's pid", || {
            terminals.ack(id, WINDOW).ok();
            job_pid(text(&events)).is_some()
        });
        let job = job_pid(text(&events)).unwrap();
        // Give the subshell a moment to set its trap before the hang-up.
        std::thread::sleep(Duration::from_millis(300));
        terminals.close_all_at_quit(Duration::from_millis(300));
        let alive = |pid: libc::pid_t| unsafe { libc::kill(pid, 0) } == 0;
        eventually("the job to end", || !alive(job));
        assert!(
            alive(bystander.id() as libc::pid_t),
            "a process outside the terminal's session is never signalled"
        );
        bystander.kill().unwrap();
        bystander.wait().unwrap();
    }

    /// A real PTY whose child never reads: the kernel's input buffer fills, the writer thread blocks on it, and every
    /// call still returns at once; closing ends the child.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_real_pty_that_is_not_read_refuses_input_instead_of_blocking() {
        let root = scratch();
        let copy = root.join("thread-deaf");
        std::fs::create_dir_all(&copy).unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let terminals = Terminals::new(
            Some(root.clone()),
            Box::new(NativePty),
            Arc::new(move |event| sink.lock().unwrap().push(event)),
            Shell {
                program: "/bin/sleep".into(),
                args: vec!["300".into()],
            },
            Box::new(|key| std::env::var(key).ok()),
        );
        let lane = Uuid::new_v4();
        terminals.record(lane, Uuid::new_v4(), copy.to_str().unwrap()).unwrap();
        let id = terminals.open(lane, None, SIZE).await.unwrap();
        let pid = terminals.get(id).unwrap().pty.pid().unwrap() as libc::pid_t;
        let paste = "x".repeat(MAX_WRITE);
        let started = Instant::now();
        let mut refused = None;
        for _ in 0..64 {
            match terminals.write(id, &paste) {
                Ok(()) => {}
                Err(error) => {
                    refused = Some(error.reason);
                    break;
                }
            }
        }
        assert_eq!(refused.as_deref(), Some("terminalBusy"));
        terminals.ack(id, 1).unwrap();
        terminals.close(id).unwrap();
        assert!(started.elapsed() < Duration::from_secs(2), "no call waited on the child");
        let alive = |pid: libc::pid_t| unsafe { libc::kill(pid, 0) } == 0;
        eventually("the child to end", || !alive(pid));
        eventually("the exit event", || {
            events.lock().unwrap().iter().any(|e| matches!(e, Event::Exit { .. }))
        });
    }
}
