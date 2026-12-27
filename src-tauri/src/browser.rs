//! The lane browser (macOS): a browser of each lane's own, for the person to see what they made and for the lane's
//! agent to drive (`docs/security-notes.md` › The lane browser; rules in `browser_policy.rs`).
//!
//! A page is untrusted content, so it never goes into the main window's page: each tab is a native window of its own,
//! labelled `browser-<lane>-<tab>`, that no capability file names, and a lane's tabs are merged into one native tabbed
//! window. (A browser tab of the main window's strip is such a window too, never shown: `browser_tabs.rs` draws its web
//! view over the tab. So is a tab opened for an agent: nobody sees that window and it takes no click or key, the lane's
//! Browser view draws the page, and a window to see is the person's to ask for.) As with the preview window (`preview_window.rs`), Tauri decides IPC by the page's URL, and a remote URL
//! reaches no app command, plugin command or event; so a tab never shows the app's own origin, and the navigation rule
//! holds in every frame. The browser's controls (tabs, address, back, forward, reload, console, the agent's banner
//! and Stop) are the main window's, each a command naming the lane; the tab windows have only their native title bar.
//!
//! A tab's cookies and storage are its lane's own and kept in memory (`WKWebsiteDataStore.nonPersistentDataStore`),
//! unless the person turns on the lane's own profile (a persistent store named for the lane, `profile_identifier`), so
//! they can stay signed in to their own app for that lane. Downloads are off; files dropped on a tab are the page's.
//!
//! Agents: the engine registers the browser tools as Vixentio MCP tools, decides each call with the guard in the
//! lane's permission mode, and asks Rust over reverse JSON-RPC (`browser.call`, `handle_call`). Rust checks the lane,
//! every argument (`browser_policy::parse_call`) and every address again, and while an agent drives a lane's browser
//! only the origins the guard allowed (and this computer) load, in every frame. What the agent does runs as Vix Code's
//! own fixed script (`browser_page.js`) in a content world of Vix Code's own; it never reads or types into a password or
//! payment field. The person sees it happen in the same tab (the title says an agent is using it, a ring marks each
//! click) and Stop ends the agent's control at once.

use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{oneshot, watch, Notify};
use url::Url;
use uuid::Uuid;

use crate::browser_policy::{
    self as policy, agent_address, clean_console, clean_snapshot, navigation_allowed, origin_of, typed_address, web_address, Call, Origins,
    Tool, Wait, MAX_TABS,
};
use crate::commands::AppState;
use crate::failure::Failure;
use crate::preview_window::{self, Answer, PickOutcome};

const LABEL_PREFIX: &str = "browser-";
/// The agent's script, run in Vix Code's own content world. Fixed text; Rust passes only plain data arguments.
const PAGE: &str = include_str!("browser_page.js");
/// The console recorder, added at document start to each tab's main frame in the page's world.
const RECORDER: &str = include_str!("browser_console.js");
/// Reads the recorder's lines (the page's world); `after` is a number Rust wrote, and `origin` the page Rust checked for
/// an agent (empty for the person's own look: any page).
const READER: &str = "if (origin && new URL(document.URL).origin !== origin) return \"moved\";\n\
    const reader = window[Symbol.for(\"vixcode.console\")];\nreturn reader ? String(reader.read(Number(after) || 0)) : null;";
/// What the hidden look at a finished app's page adds to that page, and how it's asked whether it shows anything.
const CHECKER: &str = include_str!("browser_check.js");
const LOOK: &str = include_str!("browser_look.js");
/// The app's pages it also measures at a phone's width, at most, and how long that may take: it holds up what is said of the
/// finished work.
const PHONE_PAGES: usize = 10;
const PHONE_WAIT: Duration = Duration::from_secs(20);
const PHONE_LOAD_WAIT: Duration = Duration::from_secs(3);
/// How often a page is asked for its width until it stays the same.
const PHONE_LOOKS: usize = 12;
/// That look, end to end.
const CHECK_WAIT: Duration = Duration::from_secs(20);
/// How much of it a page that is there may go on loading before it's looked at.
const CHECK_LOAD_WAIT: Duration = Duration::from_secs(8);
/// It's over once this many looks in a row, so far apart, found the same.
const CHECK_LOOKS: u32 = 6;
const CHECK_EVERY: Duration = Duration::from_millis(if cfg!(test) { 5 } else { 250 });
/// How long after its last call ended an agent still counts as using the lane's browser.
const AGENT_FOR: Duration = Duration::from_secs(90);
/// How long WebKit takes a page's own step for the click before it (its transient activation).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const CLICK_COUNTS: Duration = Duration::from_secs(5);
/// One agent call, end to end (the engine waits 35 s).
const CALL_WAIT: Duration = Duration::from_secs(30);
/// A call that may start the lane's dev server (the engine waits 140 s): the server's own patience, then the page's.
const SERVER_CALL_WAIT: Duration = Duration::from_secs(135);
/// How long an agent waits for its lane's dev server to answer before it's told it's still starting.
const SERVER_WAIT: Duration = Duration::from_secs(115);
/// A page load an agent's navigation waits for.
const LOAD_WAIT: Duration = Duration::from_secs(15);
/// One script run in a page.
#[cfg(target_os = "macos")]
const SCRIPT_WAIT: Duration = Duration::from_secs(5);
/// A new tab's size, in points.
const OPENS_AT: (f64, f64) = (1200.0, 820.0);
/// The same, and the page's load after it, for a call the engine waits for no longer than for any page: an agent that goes
/// to its lane's own address while the server isn't running.
const OWN_SERVER_WAIT: Duration = Duration::from_secs(17);
const OWN_LOAD_WAIT: Duration = Duration::from_secs(9);
/// How long a server on this computer may take to accept a connection.
const LOCAL_WAIT: Duration = Duration::from_millis(500);
/// How soon Rust looks whether a page that hasn't come yet is still loading, and how far apart those looks get.
const LOAD_LOOK: Duration = Duration::from_millis(100);
const LOAD_LOOKS_APART: Duration = Duration::from_secs(1);
/// How long after a click, a key or typing Rust looks for a page load it started.
const SETTLE: Duration = Duration::from_millis(400);
/// The picker gives up by itself at 60 s.
const PICK_WAIT: Duration = Duration::from_secs(65);

/// A tab window's label: one lane, one tab.
pub(crate) fn label(thread: Uuid, tab: u64) -> String {
    format!("{LABEL_PREFIX}{}-{tab}", thread.as_hyphenated())
}

/// The lane and tab a label names; only the exact form `label` makes.
pub(crate) fn tab_of(window: &str) -> Option<(Uuid, u64)> {
    let rest = window.strip_prefix(LABEL_PREFIX)?;
    let (thread, tab) = (rest.get(..36)?, rest.get(36..)?.strip_prefix('-')?);
    let (thread, tab): (Uuid, u64) = (thread.parse().ok()?, tab.parse().ok()?);
    (label(thread, tab) == window).then_some((thread, tab))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

struct Tab {
    id: u64,
    url: String,
    title: String,
    loading: bool,
    can_back: bool,
    can_forward: bool,
    /// The page's width now, in points.
    width: u32,
    /// Counts the loads that ended, so a navigation can wait for its own.
    loads: watch::Sender<u64>,
    /// Where the last one was to go, when it was to an address.
    going: Option<Url>,
    /// Its page is there, though it may go on loading: one that keeps asking for something never ends.
    started: bool,
    /// It didn't bring its page.
    failed: bool,
    /// It has a window the person can see. Otherwise its page is drawn in the main window, or nowhere.
    window: bool,
    pick: Option<(u64, oneshot::Sender<Answer>)>,
    /// Opened by the agent (or by a page while it drove): only these may an agent close.
    by_agent: bool,
}

impl Tab {
    /// Where the tab is, as an agent reads it: on a page it may not use, only that page's origin.
    fn for_agent(&self, own: &[Url], origins: &Origins) -> Value {
        let (url, title) = match Url::parse(&self.url) {
            Ok(url) if policy::agent_page(&url, own, origins).is_ok() => (self.url.clone(), self.title.clone()),
            Ok(url) => (origin_of(&url), String::new()),
            Err(_) => (String::new(), String::new()),
        };
        json!({ "tab": self.id, "url": url, "title": title })
    }
}

struct Agent {
    origins: Origins,
    /// Its last call's start, then its end.
    at: Instant,
    at_ms: u64,
    action: String,
}

#[derive(Default)]
struct Lane {
    tabs: Vec<Tab>,
    active: Option<u64>,
    /// The person types in a page here while an agent's call runs: the view stays at their page, or their keys would go to
    /// the app's own window.
    typing: bool,
    /// The tab the agent's calls act on: one opened for it, or one it switched to.
    agent_tab: Option<u64>,
    agent: Option<Agent>,
    /// The agent's calls running now (`Acting`): it drives for as long as one runs.
    calls: usize,
    /// The person pressed Stop: agent calls are refused until they let it use the browser again.
    stopped: bool,
    stop: Arc<Notify>,
    /// One agent call at a time per lane.
    turn: Arc<tokio::sync::Mutex<()>>,
    /// An origin a page tried to reach while the agent drove it, refused (for the call's answer).
    blocked: Option<String>,
    /// A page asked for a file while the agent drove it (`may_choose`), for the call's answer too.
    chooser: bool,
}

impl Lane {
    fn tab(&mut self, id: u64) -> Option<&mut Tab> {
        self.tabs.iter_mut().find(|tab| tab.id == id)
    }

    fn agent_using(&self) -> bool {
        !self.stopped
            && self
                .agent
                .as_ref()
                .is_some_and(|agent| self.calls > 0 || agent.at.elapsed() < AGENT_FOR)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TabView {
    id: u64,
    url: String,
    title: String,
    loading: bool,
    can_back: bool,
    can_forward: bool,
    width: u32,
    started: bool,
    failed: bool,
    window: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct AgentView {
    using: bool,
    action: Option<String>,
    at: Option<u64>,
}

/// What the main window gets of a lane's browser.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct LaneView {
    thread: Uuid,
    tabs: Vec<TabView>,
    active: Option<u64>,
    keep: bool,
    agent: AgentView,
    stopped: bool,
}

/// One agent call under way: the agent drives the lane's browser until this is dropped, and `AGENT_FOR` starts then.
struct Acting {
    browsers: Arc<Browsers>,
    thread: Uuid,
}

impl Drop for Acting {
    fn drop(&mut self) {
        self.browsers.lane(self.thread, |lane| {
            // An archived lane started over at none.
            lane.calls = lane.calls.saturating_sub(1);
            // Stop took the agent away: the call's end doesn't bring it back.
            if let Some(agent) = &mut lane.agent {
                agent.at = Instant::now();
            }
        });
    }
}

/// Every lane's browser.
#[derive(Default)]
pub(crate) struct Browsers {
    lanes: Mutex<HashMap<Uuid, Lane>>,
    next: AtomicU64,
    /// Lanes whose own profile is on (sign-ins kept), and where that list is saved.
    keep: Mutex<BTreeSet<Uuid>>,
    keep_file: Option<PathBuf>,
    /// Cloud runs' live previews: each run's lane. What the window gets of one names no address and no title.
    previews: Mutex<HashMap<Uuid, Uuid>>,
    /// Finished apps whose page Vix Code looked at itself: each one's lane, with the one hidden page of it. The window hears
    /// nothing of these.
    checks: Mutex<HashMap<Uuid, Uuid>>,
}

impl Browsers {
    /// The lanes' browsers, with the lanes that keep sign-ins read from `file` (a missing or unreadable file keeps none).
    pub(crate) fn new(file: PathBuf) -> Self {
        let keep = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Vec<Uuid>>(&bytes).ok())
            .map(|lanes| lanes.into_iter().take(1000).collect())
            .unwrap_or_default();
        Browsers {
            keep: Mutex::new(keep),
            keep_file: Some(file),
            ..Default::default()
        }
    }

    fn lane<R>(&self, thread: Uuid, f: impl FnOnce(&mut Lane) -> R) -> R {
        f(self.lanes.lock().unwrap().entry(thread).or_default())
    }

    fn next_id(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub(crate) fn keeps(&self, thread: Uuid) -> bool {
        self.keep.lock().unwrap().contains(&thread)
    }

    fn set_keep(&self, thread: Uuid, keep: bool) -> Result<(), Failure> {
        let list = {
            let mut lanes = self.keep.lock().unwrap();
            if keep {
                lanes.insert(thread);
            } else {
                lanes.remove(&thread);
            }
            lanes.iter().copied().collect::<Vec<_>>()
        };
        let Some(file) = &self.keep_file else { return Ok(()) };
        let saved = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| std::fs::write(file, serde_json::to_vec(&list).unwrap_or_default()));
        saved.map_err(|_| Failure::new("browserFailed", "Vix Code couldn't save that setting."))
    }

    pub(crate) fn view(&self, thread: Uuid) -> LaneView {
        let keep = self.keeps(thread);
        let preview = self.is_preview(thread);
        let shown = |text: &str| if preview { String::new() } else { text.to_string() };
        let lanes = self.lanes.lock().unwrap();
        let lane = lanes.get(&thread);
        let using = lane.is_some_and(Lane::agent_using);
        LaneView {
            thread,
            tabs: lane
                .map(|lane| {
                    lane.tabs
                        .iter()
                        .map(|tab| TabView {
                            id: tab.id,
                            // One that didn't open says where it was to go.
                            url: shown(match &tab.going {
                                Some(going) if tab.failed => going.as_str(),
                                _ => &tab.url,
                            }),
                            title: shown(&tab.title),
                            loading: tab.loading,
                            can_back: tab.can_back,
                            can_forward: tab.can_forward,
                            width: tab.width,
                            started: tab.started,
                            failed: tab.failed,
                            window: tab.window,
                        })
                        .collect()
                })
                .unwrap_or_default(),
            active: lane.and_then(|lane| lane.active),
            keep,
            agent: AgentView {
                using,
                action: lane
                    .and_then(|lane| lane.agent.as_ref())
                    .filter(|_| using)
                    .map(|agent| agent.action.clone()),
                at: lane.and_then(|lane| lane.agent.as_ref()).map(|agent| agent.at_ms),
            },
            stopped: lane.is_some_and(|lane| lane.stopped),
        }
    }

    /// `lane` shows `run`'s live preview from now on; answers the lane that did.
    fn start_preview(&self, run: Uuid, lane: Uuid) -> Option<Uuid> {
        let mut previews = self.previews.lock().unwrap();
        let before = previews.insert(run, lane);
        // Kept private until its tabs are gone, under a key of its own.
        if let Some(before) = before {
            previews.insert(before, before);
        }
        before
    }

    /// The lane of Vix Code's own look at the app's page, the same one each time.
    fn check_lane(&self, app: Uuid) -> Uuid {
        *self.checks.lock().unwrap().entry(app).or_insert_with(Uuid::new_v4)
    }

    fn is_check(&self, lane: Uuid) -> bool {
        self.checks.lock().unwrap().values().any(|each| *each == lane)
    }

    fn forget_preview(&self, lane: Uuid) {
        self.previews.lock().unwrap().retain(|_, each| *each != lane);
    }

    fn is_preview(&self, lane: Uuid) -> bool {
        self.previews.lock().unwrap().values().any(|each| *each == lane)
    }

    fn preview_lanes(&self) -> Vec<Uuid> {
        self.previews.lock().unwrap().values().copied().collect()
    }

    fn add_tab(&self, thread: Uuid, id: u64, url: &str, by_agent: bool) -> Result<(), Failure> {
        self.lane(thread, |lane| {
            if lane.tabs.len() >= MAX_TABS {
                return Err(Failure::new(
                    "browserTooManyTabs",
                    &format!("An agent's browser has at most {MAX_TABS} tabs. Close one first."),
                ));
            }
            lane.tabs.push(Tab {
                id,
                url: url.to_string(),
                title: String::new(),
                loading: true,
                can_back: false,
                can_forward: false,
                width: OPENS_AT.0 as u32,
                loads: watch::channel(0).0,
                going: Url::parse(url).ok(),
                started: false,
                failed: false,
                window: false,
                pick: None,
                by_agent,
            });
            if !(by_agent && lane.typing) {
                lane.active = Some(id);
            }
            Ok(())
        })
    }

    fn set_typing(&self, thread: Uuid, typing: bool) {
        self.lane(thread, |lane| lane.typing = typing);
    }

    /// A tab's window went: it is forgotten, its pick ends with nothing, and another tab becomes the active one.
    fn tab_closed(&self, thread: Uuid, id: u64) {
        self.lane(thread, |lane| {
            if let Some(index) = lane.tabs.iter().position(|tab| tab.id == id) {
                let tab = lane.tabs.remove(index);
                if let Some((_, send)) = tab.pick {
                    let _ = send.send(Answer::Nothing);
                }
            }
            if lane.active == Some(id) {
                lane.active = lane.tabs.last().map(|tab| tab.id);
            }
            if lane.agent_tab == Some(id) {
                lane.agent_tab = None;
            }
        });
    }

    fn has_tab(&self, thread: Uuid, id: u64) -> bool {
        self.lane(thread, |lane| lane.tabs.iter().any(|tab| tab.id == id))
    }

    fn set_active(&self, thread: Uuid, id: u64) {
        self.lane(thread, |lane| {
            if lane.tabs.iter().any(|tab| tab.id == id) {
                lane.active = Some(id);
            }
        });
    }

    /// The tab has a window of its own to see from now on.
    fn set_window(&self, thread: Uuid, id: u64) {
        self.lane(thread, |lane| {
            if let Some(tab) = lane.tab(id) {
                tab.window = true;
            }
        });
    }

    /// Whether the tab's page may ask for a file now, which stops the app until the person answers: only a page they can see
    /// (`seen`), and not because of something the agent just did there. A click counts for the page for some seconds.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn may_choose(&self, thread: Uuid, id: u64, seen: bool) -> bool {
        self.lane(thread, |lane| {
            let agents = lane.agent_tab == Some(id)
                && lane
                    .agent
                    .as_ref()
                    .is_some_and(|agent| lane.calls > 0 || agent.at.elapsed() < CLICK_COUNTS);
            lane.chooser |= agents;
            seen && !agents
        })
    }

    fn take_chooser(&self, thread: Uuid) -> bool {
        self.lane(thread, |lane| std::mem::take(&mut lane.chooser))
    }

    fn has_window(&self, thread: Uuid, id: u64) -> bool {
        self.lane(thread, |lane| lane.tab(id).is_some_and(|tab| tab.window))
    }

    /// The lane's tabs whose window nobody sees.
    fn unseen(&self, thread: Uuid) -> Vec<u64> {
        self.lane(thread, |lane| {
            lane.tabs.iter().filter(|tab| !tab.window).map(|tab| tab.id).collect()
        })
    }

    /// A load is about to be asked of the tab, `to` an address or a step to a page it had. Answers how many ended before it.
    fn load_asked(&self, thread: Uuid, id: u64, to: Option<Url>) -> Option<u64> {
        self.lane(thread, |lane| {
            let tab = lane.tab(id)?;
            tab.loading = true;
            tab.started = false;
            tab.failed = false;
            tab.going = to;
            let seen = *tab.loads.borrow();
            Some(seen)
        })
    }

    /// The load asked for after `seen` of them came to nothing Tauri told of: it failed, or the tab is `at` a place on the
    /// page it had. False when a load ended since.
    fn load_ended(&self, thread: Uuid, id: u64, seen: u64, at: Option<&Url>) -> bool {
        self.lane(thread, |lane| match lane.tab(id) {
            Some(tab) if *tab.loads.borrow() == seen => {
                tab.loading = false;
                tab.started = at.is_some();
                tab.failed = at.is_none();
                if let Some(at) = at {
                    tab.url = at.to_string();
                }
                tab.loads.send_modify(|count| *count += 1);
                true
            }
            _ => false,
        })
    }

    /// Where a tab whose page didn't open was to go, for another try.
    fn failed_at(&self, thread: Uuid, id: u64) -> Option<Url> {
        self.lane(thread, |lane| {
            lane.tab(id).filter(|tab| tab.failed).and_then(|tab| tab.going.clone())
        })
    }

    /// The tab shows the page it was last sent to.
    fn loaded(&self, thread: Uuid, id: u64) -> bool {
        self.lane(thread, |lane| lane.tab(id).is_some_and(|tab| !tab.loading && !tab.failed))
    }

    fn page_started(&self, thread: Uuid, id: u64, url: &Url) {
        self.lane(thread, |lane| {
            if let Some(tab) = lane.tab(id) {
                tab.loading = true;
                tab.started = true;
                tab.failed = false;
                // The last page's title never shows as this one's.
                if Url::parse(&tab.url).is_ok_and(|last| last.origin() != url.origin()) {
                    tab.title = String::new();
                }
                tab.url = url.to_string();
                // A navigation while picking ends the pick: the picker's page is gone.
                if let Some((_, send)) = tab.pick.take() {
                    let _ = send.send(Answer::Navigated);
                }
            }
        });
    }

    fn page_finished(&self, thread: Uuid, id: u64, url: &Url) {
        self.lane(thread, |lane| {
            if let Some(tab) = lane.tab(id) {
                tab.loading = false;
                tab.started = true;
                tab.failed = false;
                tab.url = url.to_string();
                tab.loads.send_modify(|count| *count += 1);
            }
        });
    }

    fn set_title(&self, thread: Uuid, id: u64, title: &str) {
        self.lane(thread, |lane| {
            if let Some(tab) = lane.tab(id) {
                tab.title = policy::title(title);
            }
        });
    }

    fn set_history(&self, thread: Uuid, id: u64, back: bool, forward: bool) {
        self.lane(thread, |lane| {
            if let Some(tab) = lane.tab(id) {
                tab.can_back = back;
                tab.can_forward = forward;
            }
        });
    }

    /// WebKit's word on where the page is, also after a step it made in its own code. Such a step never leaves the site, so
    /// any other address is a load's, which has its own word (`page_started`). False when nothing is new.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn stepped(&self, thread: Uuid, id: u64, url: Option<&Url>, back: bool, forward: bool) -> bool {
        self.lane(thread, |lane| {
            let Some(tab) = lane.tab(id) else { return false };
            let before = (tab.url.clone(), tab.can_back, tab.can_forward);
            if let Some(url) = url.filter(|url| !tab.failed && Url::parse(&tab.url).is_ok_and(|last| last.origin() == url.origin())) {
                tab.url = url.to_string();
            }
            (tab.can_back, tab.can_forward) = (back, forward);
            before != (tab.url.clone(), back, forward)
        })
    }

    /// The page's new width; false when it's the one already known.
    fn set_width(&self, thread: Uuid, id: u64, width: u32) -> bool {
        self.lane(thread, |lane| {
            lane.tab(id).is_some_and(|tab| std::mem::replace(&mut tab.width, width) != width)
        })
    }

    fn loads(&self, thread: Uuid, id: u64) -> Option<watch::Receiver<u64>> {
        self.lane(thread, |lane| lane.tab(id).map(|tab| tab.loads.subscribe()))
    }

    fn started(&self, thread: Uuid, id: u64) -> bool {
        self.lane(thread, |lane| lane.tab(id).is_some_and(|tab| tab.started))
    }

    fn loading(&self, thread: Uuid, id: u64) -> bool {
        self.lane(thread, |lane| lane.tab(id).is_some_and(|tab| tab.loading))
    }

    fn tab_page(&self, thread: Uuid, id: u64) -> (String, String) {
        self.lane(thread, |lane| {
            lane.tab(id).map(|tab| (tab.url.clone(), tab.title.clone())).unwrap_or_default()
        })
    }

    /// The origins an agent's pages may reach in this lane now, or None when no agent is driving it.
    pub(crate) fn agent_origins(&self, thread: Uuid) -> Option<Origins> {
        self.lanes
            .lock()
            .unwrap()
            .get(&thread)
            .filter(|lane| lane.agent_using())
            .and_then(|lane| lane.agent.as_ref().map(|agent| agent.origins.clone()))
    }

    fn note_blocked(&self, thread: Uuid, origin: String) {
        self.lane(thread, |lane| lane.blocked = Some(origin));
    }

    /// An agent call begins: refused after Stop; otherwise the agent drives the lane's browser with these origins until
    /// the answer is dropped, and for `AGENT_FOR` after.
    fn agent_acts(self: &Arc<Self>, thread: Uuid, origins: Origins, action: String) -> Result<Acting, Failure> {
        self.lane(thread, |lane| {
            if lane.stopped {
                return Err(stopped());
            }
            lane.blocked = None;
            lane.agent = Some(Agent {
                origins,
                at: Instant::now(),
                at_ms: now_ms(),
                action,
            });
            lane.calls += 1;
            Ok(())
        })?;
        Ok(Acting {
            browsers: self.clone(),
            thread,
        })
    }

    fn take_blocked(&self, thread: Uuid) -> Option<String> {
        self.lane(thread, |lane| lane.blocked.take())
    }

    /// Stop: the agent's control ends now; the call running fails and later ones are refused.
    pub(crate) fn stop(&self, thread: Uuid) {
        self.lane(thread, |lane| {
            lane.stopped = true;
            lane.agent = None;
            lane.stop.notify_waiters();
        });
    }

    pub(crate) fn allow(&self, thread: Uuid) {
        self.lane(thread, |lane| lane.stopped = false);
    }

    /// The tab an agent's call acts on: opened for it, or switched to by it. Never the person's active tab for want of one.
    fn agent_tab(&self, thread: Uuid) -> Option<u64> {
        self.lane(thread, |lane| lane.agent_tab.filter(|id| lane.tabs.iter().any(|tab| tab.id == *id)))
    }

    /// The agent's tab when it was opened for it: the one its next open goes to, so it doesn't fill the lane with tabs.
    fn agents_own_tab(&self, thread: Uuid) -> Option<u64> {
        let id = self.agent_tab(thread)?;
        self.lane(thread, |lane| lane.tab(id).is_some_and(|tab| tab.by_agent)).then_some(id)
    }

    fn set_agent_tab(&self, thread: Uuid, id: u64) {
        self.lane(thread, |lane| {
            lane.agent_tab = Some(id);
            if !lane.typing {
                lane.active = Some(id);
            }
        });
    }

    /// The lane's tabs as an agent reads them.
    fn agent_tabs(&self, thread: Uuid, own: &[Url], origins: &Origins) -> Value {
        let current = self.agent_tab(thread);
        self.lane(thread, |lane| {
            lane.tabs
                .iter()
                .map(|tab| {
                    let mut seen = tab.for_agent(own, origins);
                    seen["current"] = json!(Some(tab.id) == current);
                    seen
                })
                .collect()
        })
    }

    /// A tab opened for the agent that isn't among `known` (a link it clicked opened it).
    fn opened_for_agent(&self, thread: Uuid, known: &[(u64, String)]) -> Option<u64> {
        self.lane(thread, |lane| {
            lane.tabs
                .iter()
                .find(|tab| tab.by_agent && !known.iter().any(|(id, _)| *id == tab.id))
                .map(|tab| tab.id)
        })
    }

    /// Whether an agent may close the tab: only one opened for it, and not while the person types in it (the rest of their
    /// words would land in the app).
    fn agent_may_close(&self, thread: Uuid, id: u64) -> Result<(), Failure> {
        self.lane(thread, |lane| {
            let typed_in = lane.typing && lane.active == Some(id);
            match lane.tab(id) {
                None => Err(no_such_tab()),
                Some(tab) if !tab.by_agent => Err(Failure::new(
                    "browserRefused",
                    "The person opened that tab, so it stays. You can close the tabs you opened.",
                )),
                Some(_) if typed_in => Err(Failure::new(
                    "browserRefused",
                    "The person is typing in that tab, so it stays for now.",
                )),
                Some(_) => Ok(()),
            }
        })
    }

    /// The lane's tabs to open again: their addresses, which were an agent's, and which had a window.
    fn to_reopen(&self, thread: Uuid) -> Vec<(String, bool, bool)> {
        self.lane(thread, |lane| {
            lane.tabs.iter().map(|tab| (tab.url.clone(), tab.by_agent, tab.window)).collect()
        })
    }

    fn tab_ids(&self, thread: Uuid) -> Vec<(u64, String)> {
        self.lane(thread, |lane| lane.tabs.iter().map(|tab| (tab.id, tab.url.clone())).collect())
    }

    fn start_pick(&self, thread: Uuid, id: u64, pick: u64, send: oneshot::Sender<Answer>) -> Result<(), Failure> {
        self.lane(thread, |lane| {
            let tab = lane.tab(id).ok_or_else(no_tab)?;
            if tab.pick.is_some() {
                return Err(Failure::new(
                    "pickBusy",
                    "Already picking in this tab. Click an element there, or press Esc.",
                ));
            }
            tab.pick = Some((pick, send));
            Ok(())
        })
    }

    fn end_pick(&self, thread: Uuid, id: u64, pick: u64, answer: Answer) {
        self.lane(thread, |lane| {
            if let Some(tab) = lane.tab(id) {
                if tab.pick.as_ref().is_some_and(|(current, _)| *current == pick) {
                    if let Some((_, send)) = tab.pick.take() {
                        let _ = send.send(answer);
                    }
                }
            }
        });
    }
}

fn stopped() -> Failure {
    Failure::new(
        "browserStopped",
        "The person stopped your control of this agent's browser. Don't use the browser again unless they ask you to.",
    )
}

fn no_tab() -> Failure {
    Failure::new("browserNoPage", "That tab isn't open any more.")
}

fn no_such_tab() -> Failure {
    Failure::new("browserNoPage", "That tab isn't open. vixentio_web_tabs lists the open ones.")
}

fn unavailable() -> Failure {
    Failure::new(
        "browserUnavailable",
        "The browser is available on macOS. Open the page in your own browser.",
    )
}

fn failed() -> Failure {
    Failure::new("browserFailed", "The browser couldn't do that. Try again.")
}

/// The window's title: the page's title, and that an agent is using it while one is.
fn native_title(title: &str, agent: bool) -> String {
    let page = if title.is_empty() { "Browser" } else { title };
    if agent {
        format!("Agent is using the browser · {page}")
    } else {
        page.to_string()
    }
}

fn emit(app: &AppHandle, browsers: &Browsers, thread: Uuid) {
    if browsers.is_check(thread) {
        return;
    }
    let view = browsers.view(thread);
    let preview = browsers.is_preview(thread);
    for tab in &view.tabs {
        if let Some(window) = app.get_webview_window(&label(thread, tab.id)) {
            let title = if preview {
                "Live preview".to_string()
            } else {
                native_title(&tab.title, view.agent.using)
            };
            let _ = window.set_title(&title);
        }
    }
    let _ = app.emit_to("main", "browser://state", json!({ "thread": thread, "lane": view }));
}

/// The window of a lane's only tab, for a page in the main window's strip (`browser_tabs.rs`).
pub(crate) fn first_window(app: &AppHandle, thread: Uuid) -> Option<tauri::WebviewWindow> {
    let (tab, _) = browsers(app).tab_ids(thread).into_iter().next()?;
    app.get_webview_window(&label(thread, tab))
}

pub(crate) fn view(app: &AppHandle, thread: Uuid) -> LaneView {
    browsers(app).view(thread)
}

/// Whether the lane's browser is in use: it has a tab, or an agent used it.
pub(crate) fn known(app: &AppHandle, thread: Uuid) -> bool {
    let browsers = browsers(app);
    let lanes = browsers.lanes.lock().unwrap();
    lanes
        .get(&thread)
        .is_some_and(|lane| !lane.tabs.is_empty() || lane.agent.is_some() || lane.stopped)
}

/// The window of one of a lane's tabs that nobody sees, for its page in the main window (`browser_tabs.rs`).
pub(crate) fn unseen_window(app: &AppHandle, thread: Uuid, tab: u64) -> Option<tauri::WebviewWindow> {
    let browsers = browsers(app);
    (browsers.has_tab(thread, tab) && !browsers.has_window(thread, tab))
        .then(|| app.get_webview_window(&label(thread, tab)))
        .flatten()
}

/// The person asked for the page in a window of its own: the tab's window (the lane's only one, for None) shows, among the
/// lane's others.
pub(crate) fn show_window(app: &AppHandle, thread: Uuid, tab: Option<u64>, window: &tauri::WebviewWindow) {
    let browsers = browsers(app);
    let Some(tab) = tab.or_else(|| browsers.tab_ids(thread).first().map(|(id, _)| *id)) else {
        return;
    };
    let _ = window.set_focusable(true);
    #[cfg(target_os = "macos")]
    if let Ok(own) = window.ns_window() {
        let own = own as usize;
        let _ = app.run_on_main_thread(move || macos::seen(own as *mut std::ffi::c_void));
    }
    group(app, thread, tab, window);
    browsers.set_window(thread, tab);
    let _ = window.show();
    let _ = window.set_focus();
    browsers.set_active(thread, tab);
    emit(app, &browsers, thread);
}

/// Closes the tabs nobody has a window of: `thread`'s, or every lane's once the main window is gone. They would go on unseen,
/// and Vix Code with them.
pub(crate) fn close_unseen(app: &AppHandle, thread: Option<Uuid>) {
    let browsers = browsers(app);
    let lanes = match thread {
        Some(thread) => vec![thread],
        None => browsers.lanes.lock().unwrap().keys().copied().collect(),
    };
    for thread in lanes {
        for tab in browsers.unseen(thread) {
            if let Some(window) = app.get_webview_window(&label(thread, tab)) {
                let _ = window.destroy();
            }
            browsers.tab_closed(thread, tab);
        }
    }
}

/// Whether the pages of an agent nobody sees are drawn. WebKit draws only for a window on the screen's list, so theirs are
/// there, invisible, for as long as the agent uses them, and off it after: a page left open costs nothing.
fn draw_unseen(app: &AppHandle, thread: Uuid, draw: bool) {
    #[cfg(target_os = "macos")]
    for tab in browsers(app).unseen(thread) {
        if let Some(own) = app
            .get_webview_window(&label(thread, tab))
            .and_then(|window| window.ns_window().ok())
        {
            let own = own as usize;
            let _ = app.run_on_main_thread(move || macos::draw(own as *mut std::ffi::c_void, draw));
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, thread, draw);
}

/// Opens the one page of a tab in the main window's strip.
pub(crate) fn open_page(app: &AppHandle, thread: Uuid, url: Url) -> Result<(), Failure> {
    open_tab(app, thread, url, true, false).map(|_| ())
}

/// A strip tab's lane, once its page closed: nothing asks for it again.
pub(crate) fn forget_lane(app: &AppHandle, thread: Uuid) {
    browsers(app).lanes.lock().unwrap().remove(&thread);
}

fn browsers(app: &AppHandle) -> Arc<Browsers> {
    app.state::<Arc<Browsers>>().inner().clone()
}

#[derive(Debug, Serialize)]
pub(crate) struct Support {
    available: bool,
    pick: bool,
    profiles: bool,
}

#[tauri::command]
pub(crate) fn browser_support() -> Support {
    let available = cfg!(target_os = "macos");
    Support {
        available,
        pick: available && preview_window::macos_pick_available(),
        // The lane's own persistent store needs macOS 14, which the app requires.
        profiles: available,
    }
}

/// Whether this computer has the browser at all.
pub(crate) fn available() -> Result<(), Failure> {
    if cfg!(target_os = "macos") {
        Ok(())
    } else {
        Err(unavailable())
    }
}

/// Opens a cloud run's live preview (cloud_preview.rs) in a lane of its own: a tab that posts `form` to `enter` itself, so
/// nothing in it is ever part of an address. A preview of the same run that was open closes. Answers the lane's id.
pub(crate) fn open_preview(app: &AppHandle, run: Uuid, enter: Url, form: String) -> Result<Uuid, Failure> {
    let browsers = browsers(app);
    let lane = Uuid::new_v4();
    if let Some(before) = browsers.start_preview(run, lane) {
        close_lane(app, before);
        emit(app, &browsers, before);
        browsers.forget_preview(before);
    }
    let blank = Url::parse("about:blank").map_err(|_| failed())?;
    let (_, window) = build_tab(app, lane, &enter, blank, true, false)?;
    let posted = window.with_webview(move |webview| post(&webview, &enter, &form));
    if posted.is_err() {
        close_lane(app, lane);
        return Err(failed());
    }
    Ok(lane)
}

/// Closes every live preview: the account that could open them signed out.
pub(crate) fn close_previews(app: &AppHandle) {
    let browsers = browsers(app);
    for lane in browsers.preview_lanes() {
        close_lane(app, lane);
        emit(app, &browsers, lane);
        browsers.forget_preview(lane);
    }
}

#[cfg(target_os = "macos")]
fn post(webview: &tauri::webview::PlatformWebview, address: &Url, form: &str) {
    macos::post(webview.inner(), address.as_str(), form);
}

#[cfg(not(target_os = "macos"))]
fn post(_webview: &tauri::webview::PlatformWebview, _address: &Url, _form: &str) {}

/// Whether a new tab gets a window the person sees: only one that is to come forward (`focus`). The others' pages are in the
/// lane's Browser view, whoever opened them, and one for an agent never gets one. Nor does a tab of the main window's strip
/// (`inside`).
fn shows_window(inside: bool, by_agent: bool, focus: bool) -> bool {
    focus && !inside && !by_agent
}

/// Opens a tab of the lane's browser at `url`. `focus`: in a window of its own that comes forward, else in the lane's
/// Browser view. `by_agent`: opened for an agent, which may close it again; no window shows.
fn open_tab(app: &AppHandle, thread: Uuid, url: Url, focus: bool, by_agent: bool) -> Result<u64, Failure> {
    // A machine's own port lets this window in by a one-time address (machine_ports.rs); any other address is as it is.
    let start = app
        .try_state::<Arc<crate::machine_ports::Ports>>()
        .map_or_else(|| url.clone(), |ports| ports.entry(thread, &url));
    let (id, window) = build_tab(app, thread, &url, start, focus, by_agent)?;
    watch_load(app, &window, thread, id, 0, false);
    Ok(id)
}

/// The tab's window, known as `url` and first loading `start`.
fn build_tab(
    app: &AppHandle,
    thread: Uuid,
    url: &Url,
    start: Url,
    focus: bool,
    by_agent: bool,
) -> Result<(u64, tauri::WebviewWindow), Failure> {
    available()?;
    let browsers = browsers(app);
    let id = browsers.next_id();
    browsers.add_tab(thread, id, url.as_str(), by_agent)?;
    let own = preview_window::own_origins(app);
    let keep = browsers.keeps(thread);
    let navigation = browsers.clone();
    let rules = own.clone();
    let opener = app.clone();
    let loads = browsers.clone();
    let titles = browsers.clone();
    // A tab of the main window's strip: its page is drawn there, and this window never shows.
    let inside = crate::browser_tabs::is_inside(app, thread);
    let shown = shows_window(inside, by_agent, focus);
    if shown {
        browsers.set_window(thread, id);
    }
    let mut builder = tauri::WebviewWindowBuilder::new(app, label(thread, id), tauri::WebviewUrl::External(start))
        .title(native_title("", false))
        .inner_size(OPENS_AT.0, OPENS_AT.1)
        .min_inner_size(360.0, 280.0)
        .focused(shown)
        .visible(shown)
        // Nobody sees an agent's window, so it takes no key either.
        .focusable(shown || inside)
        .on_navigation(move |url| {
            let agent = navigation.agent_origins(thread);
            let allowed = navigation_allowed(url, &rules, agent.as_ref());
            if !allowed && agent.is_some() && web_address(url, &rules) {
                navigation.note_blocked(thread, origin_of(url));
            }
            allowed
        })
        // A page's new window becomes a tab of the lane's browser (or of the main window's strip, from a page there) when it
        // may go there; never a window of its own.
        .on_new_window(move |url, _| {
            let app = opener.clone();
            let agent = browsers_of(&app).agent_origins(thread);
            if navigation_allowed(&url, &preview_window::own_origins(&app), agent.as_ref()) && url.scheme() != "about" {
                if crate::browser_tabs::is_inside(&app, thread) {
                    crate::browser_tabs::opened_by_page(&app, thread, url);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                // A page without a window opens none, whoever clicked in it.
                let unseen = agent.is_some() || !browsers_of(&app).has_window(thread, id);
                tauri::async_runtime::spawn(async move {
                    let _ = open_tab(&app, thread, url, !unseen, agent.is_some());
                });
            }
            tauri::webview::NewWindowResponse::Deny
        })
        // Downloads are off.
        .on_download(|_, _| false)
        .on_page_load(move |window, payload| {
            let app = window.app_handle().clone();
            match payload.event() {
                tauri::webview::PageLoadEvent::Started => loads.page_started(thread, id, payload.url()),
                tauri::webview::PageLoadEvent::Finished => {
                    loads.page_finished(thread, id, payload.url());
                    let history = loads.clone();
                    let events = app.clone();
                    let _ = window.with_webview(move |webview| {
                        let (back, forward) = history_of(&webview);
                        history.set_history(thread, id, back, forward);
                        emit(&events, &history, thread);
                    });
                }
            }
            emit(&app, &loads, thread);
        })
        .on_document_title_changed(move |window, title| {
            titles.set_title(thread, id, &title);
            emit(window.app_handle(), &titles, thread);
        })
        // The console recorder: the page's own console lines and dialogs, for the person and the agent to read.
        .initialization_script(RECORDER)
        .initialization_script(if browsers.is_check(thread) { CHECKER } else { "" })
        .disable_drag_drop_handler()
        .devtools(cfg!(debug_assertions));
    if by_agent {
        // It goes on while no part of its window can be seen.
        builder = builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.tabbing_identifier(&format!("vixcode-browser-{}", thread.as_hyphenated()));
    }
    builder = if keep {
        // The lane's own store, kept between launches, apart from every other lane's and the app's.
        builder.incognito(false).profile_identifier(*thread.as_bytes())
    } else {
        // Cookies and storage in memory only, gone with the tab.
        builder.incognito(true)
    };
    let window = match builder.build() {
        Ok(window) => window,
        Err(_) => {
            browsers.tab_closed(thread, id);
            return Err(Failure::new("browserFailed", "Vix Code couldn't open the browser."));
        }
    };
    let closed = browsers.clone();
    let events = app.clone();
    let page = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Destroyed => {
            closed.tab_closed(thread, id);
            #[cfg(target_os = "macos")]
            let _ = events.run_on_main_thread(move || crate::browser_steps::unfollow(thread, id));
            emit(&events, &closed, thread);
        }
        tauri::WindowEvent::Resized(size) => {
            let scaled = || size.to_logical::<f64>(page.scale_factor().unwrap_or(1.0)).width;
            #[cfg(target_os = "macos")]
            let width = page.ns_window().map_or_else(|_| scaled(), |own| macos::content_size(own).0);
            #[cfg(not(target_os = "macos"))]
            let width = scaled();
            if closed.set_width(thread, id, width.round() as u32) {
                emit(&events, &closed, thread);
            }
        }
        _ => {}
    });
    #[cfg(target_os = "macos")]
    {
        let (app, browsers) = (app.clone(), browsers.clone());
        let (events, steps) = (app.clone(), browsers.clone());
        let _ = window.with_webview(move |webview| {
            crate::browser_steps::follow(thread, id, webview.inner(), move |url, back, forward| {
                let url = url.and_then(|url| Url::parse(&url).ok());
                if steps.stepped(thread, id, url.as_ref(), back, forward) {
                    emit(&events, &steps, thread);
                }
            });
            crate::browser_files::guard(webview.inner(), move || {
                let seen = browsers.has_window(thread, id) || crate::browser_tabs::is_shown(&app, thread, id);
                browsers.may_choose(thread, id, seen)
            });
        });
    }
    if shown {
        group(app, thread, id, &window);
    } else if !inside {
        let _ = window.with_webview(|webview| unseen(&webview));
        draw_unseen(app, thread, browsers.agent_origins(thread).is_some());
    }
    emit(app, &browsers, thread);
    Ok((id, window))
}

fn browsers_of(app: &AppHandle) -> Arc<Browsers> {
    browsers(app)
}

#[cfg(target_os = "macos")]
fn unseen(webview: &tauri::webview::PlatformWebview) {
    macos::unseen(webview.ns_window(), webview.inner());
}

#[cfg(not(target_os = "macos"))]
fn unseen(_webview: &tauri::webview::PlatformWebview) {}

/// Puts a new tab into the window of the lane's other tabs (macOS's own tabs).
fn group(app: &AppHandle, thread: Uuid, id: u64, window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let other = app
            .webview_windows()
            .into_iter()
            .find(|(name, _)| tab_of(name).is_some_and(|(lane, tab)| lane == thread && tab != id && browsers(app).has_window(lane, tab)))
            .map(|(_, window)| window);
        if let Some(other) = other {
            let new = window.clone();
            let _ = app.run_on_main_thread(move || {
                if let (Ok(existing), Ok(added)) = (other.ns_window(), new.ns_window()) {
                    macos::add_tab(existing, added);
                }
            });
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, thread, id, window);
}

fn tab_window(app: &AppHandle, thread: Uuid, tab: u64) -> Result<tauri::WebviewWindow, Failure> {
    if !browsers(app).has_tab(thread, tab) {
        return Err(no_tab());
    }
    app.get_webview_window(&label(thread, tab)).ok_or_else(no_tab)
}

#[tauri::command]
pub(crate) fn browser_state(browsers: State<'_, Arc<Browsers>>, thread: Uuid) -> LaneView {
    browsers.view(thread)
}

/// A new tab at the typed address, or at the lane's dev server when `address` is None.
#[tauri::command]
pub(crate) async fn browser_open(
    app: AppHandle,
    state: State<'_, AppState>,
    thread: Uuid,
    address: Option<String>,
) -> Result<LaneView, Failure> {
    let own = preview_window::own_origins(&app);
    let url = match address {
        Some(address) => typed_address(&address, &own)?,
        None => {
            let port = preview_window::running_port(&state, thread)
                .await
                .map_err(|_| Failure::new("browserNoServer", "Start the dev server first, or type an address."))?;
            preview_window::pinned_address(&format!("http://127.0.0.1:{port}/"), port, &own)?
        }
    };
    // It's asked for in the lane's Browser view, which shows it.
    open_tab(&app, thread, url, false, false)?;
    Ok(browsers(&app).view(thread))
}

#[tauri::command]
pub(crate) async fn browser_navigate(app: AppHandle, thread: Uuid, tab: u64, address: String) -> Result<LaneView, Failure> {
    let url = typed_address(&address, &preview_window::own_origins(&app))?;
    navigate(&app, &tab_window(&app, thread, tab)?, thread, tab, url)?;
    browsers(&app).set_active(thread, tab);
    Ok(browsers(&app).view(thread))
}

#[tauri::command]
pub(crate) async fn browser_back(app: AppHandle, thread: Uuid, tab: u64) -> Result<LaneView, Failure> {
    go(&app, &tab_window(&app, thread, tab)?, thread, tab, true)?;
    Ok(browsers(&app).view(thread))
}

#[tauri::command]
pub(crate) async fn browser_forward(app: AppHandle, thread: Uuid, tab: u64) -> Result<LaneView, Failure> {
    go(&app, &tab_window(&app, thread, tab)?, thread, tab, false)?;
    Ok(browsers(&app).view(thread))
}

#[tauri::command]
pub(crate) async fn browser_reload(app: AppHandle, thread: Uuid, tab: u64) -> Result<LaneView, Failure> {
    reload(&app, &tab_window(&app, thread, tab)?, thread, tab)?;
    Ok(browsers(&app).view(thread))
}

#[tauri::command]
pub(crate) async fn browser_show(app: AppHandle, thread: Uuid, tab: u64) -> Result<LaneView, Failure> {
    let window = tab_window(&app, thread, tab)?;
    // One whose page is in the main window has no window to bring forward: it's the one the Browser view shows.
    if browsers(&app).has_window(thread, tab) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    browsers(&app).set_active(thread, tab);
    emit(&app, &browsers(&app), thread);
    Ok(browsers(&app).view(thread))
}

/// Makes the page `width` points wide, as an agent's page size does. The view says the width it got: a small screen may
/// give less.
#[tauri::command]
pub(crate) async fn browser_width(app: AppHandle, thread: Uuid, tab: u64, width: u32) -> Result<LaneView, Failure> {
    let window = tab_window(&app, thread, tab)?;
    let (_, height) = page_points(&app, &window).await.ok_or_else(failed)?;
    let (width, height) =
        policy::width_size(width, height).ok_or_else(|| Failure::invalid("A page can be 360 to 2560 points wide here."))?;
    resize(&app, &window, thread, tab, tauri::LogicalSize::new(width, height)).await?;
    Ok(browsers(&app).view(thread))
}

#[tauri::command]
pub(crate) async fn browser_close(app: AppHandle, thread: Uuid, tab: u64) -> Result<LaneView, Failure> {
    if let Ok(window) = tab_window(&app, thread, tab) {
        crate::browser_tabs::leave(&app, thread, Some(tab)).await;
        window.destroy().map_err(|_| failed())?;
    }
    browsers(&app).tab_closed(thread, tab);
    Ok(browsers(&app).view(thread))
}

/// Picks an element in one of the lane's tabs, as in the preview window (design mode included).
#[tauri::command]
pub(crate) async fn browser_pick(app: AppHandle, thread: Uuid, tab: u64) -> Result<PickOutcome, Failure> {
    if !preview_window::macos_pick_available() {
        return Err(Failure::new("pickUnsupported", "Picking an element needs a newer macOS."));
    }
    let window = tab_window(&app, thread, tab)?;
    let browsers = browsers(&app);
    let (send, answer) = oneshot::channel();
    let pick = browsers.next_id();
    browsers.start_pick(thread, tab, pick, send)?;
    if browsers.has_window(thread, tab) {
        let _ = window.set_focus();
    } else {
        // Esc is a key of the page's.
        crate::browser_tabs::give_keys(&app, thread, tab).await;
    }
    let ending = browsers.clone();
    if let Err(failure) = preview_window::run_picker(&window, move |answer| ending.end_pick(thread, tab, pick, answer)) {
        browsers.end_pick(thread, tab, pick, Answer::Failed);
        return Err(failure);
    }
    let answer = tokio::time::timeout(PICK_WAIT, answer).await;
    browsers.end_pick(thread, tab, pick, Answer::Nothing);
    let Ok(Ok(answer)) = answer else {
        return Ok(PickOutcome::Cancelled);
    };
    preview_window::finish_pick(&app, &window, thread, answer).await
}

#[tauri::command]
pub(crate) async fn browser_console(app: AppHandle, thread: Uuid, tab: u64, after: u64) -> Result<policy::ConsoleRead, Failure> {
    let window = tab_window(&app, thread, tab)?;
    read_console(&window, "", after, &[], policy::CONSOLE_ENTRIES).await
}

/// Opens the page of a finished app (`Session::run_app`) where nobody sees it and says what came of it: whether it opened,
/// shows nothing, and which errors it had. Its page is kept for the next look, until the app stops (`close_check`).
#[tauri::command]
pub(crate) async fn browser_check_page(
    app: AppHandle,
    state: State<'_, AppState>,
    thread: Uuid,
    port: u16,
) -> Result<policy::PageCheck, Failure> {
    available()?;
    let server = state.engine.session().await?.environments.server(thread);
    if server.is_none_or(|(its, _)| its != port) {
        return Err(Failure::invalid("That isn't this app's port."));
    }
    let url = preview_window::pinned_address(&format!("http://127.0.0.1:{port}/"), port, &preview_window::own_origins(&app))?;
    let browsers = browsers(&app);
    let lane = browsers.check_lane(thread);
    let turn = browsers.lane(lane, |lane| lane.turn.clone());
    let _turn = turn.lock().await;
    let found = check_page(&app, &browsers, lane, url).await;
    draw_unseen(&app, lane, false);
    found
}

async fn check_page(app: &AppHandle, browsers: &Arc<Browsers>, lane: Uuid, url: Url) -> Result<policy::PageCheck, Failure> {
    let until = Instant::now() + CHECK_WAIT;
    let origin = origin_of(&url);
    let tab = match browsers.unseen(lane).first() {
        Some(&tab) => {
            navigate(app, &tab_window(app, lane, tab)?, lane, tab, url)?;
            tab
        }
        None => open_tab(app, lane, url, false, true)?,
    };
    draw_unseen(app, lane, true);
    if !page_there(browsers, lane, tab, CHECK_LOAD_WAIT, until).await {
        return Ok(policy::PageCheck::default());
    }
    let page = tab_window(app, lane, tab)?;
    let mut found = looked(&page, &origin, until).await?;
    // A page that is blank or broken gets put right first, and looked at again.
    if !found.blank && found.errors.is_empty() {
        found.phone = fits_a_phone(app, browsers, lane, tab, &page, &origin).await;
        let _ = resize(app, &page, lane, tab, tauri::LogicalSize::new(OPENS_AT.0, OPENS_AT.1)).await;
    }
    Ok(found)
}

/// Measures the open page at a phone's width, then the app's own pages it and they link to. It opens them as a person who
/// follows the links would, and presses nothing.
async fn fits_a_phone(
    app: &AppHandle,
    browsers: &Browsers,
    lane: Uuid,
    tab: u64,
    page: &tauri::WebviewWindow,
    origin: &str,
) -> Option<policy::PhoneCheck> {
    let until = Instant::now() + PHONE_WAIT;
    let (width, height) = policy::page_size("phone")?;
    resize(app, page, lane, tab, tauri::LogicalSize::new(width, height)).await.ok()?;
    let origins = Origins::Listed(Default::default());
    let app_page = AgentTab {
        id: tab,
        page: page.clone(),
        own: &[],
        origins: &origins,
    };
    let mut found = policy::PhoneCheck::default();
    let (mut seen, mut next) = (HashSet::from([String::new()]), VecDeque::new());
    loop {
        // One that sent whoever opens it to another server is no page of the app.
        if let Some((url, fit)) = settled_width(&app_page, until).await.filter(|(url, _)| origin_of(url) == origin) {
            if !found.measured(&url, &fit) {
                return None;
            }
            next.extend(policy::new_pages(&fit["pages"], origin, &mut seen));
        }
        let on = next.pop_front().filter(|_| found.pages < PHONE_PAGES && Instant::now() < until);
        if on.is_none_or(|url| navigate(app, page, lane, tab, url).is_err()) {
            return (found.pages > 0).then_some(found);
        }
        page_there(browsers, lane, tab, PHONE_LOAD_WAIT, until).await;
    }
}

/// What a page answers about its width once it answers the same twice; None when it doesn't, or went elsewhere.
async fn settled_width(tab: &AgentTab<'_, impl Page>, until: Instant) -> Option<(Url, Value)> {
    let mut last = Value::Null;
    for _ in 0..PHONE_LOOKS {
        tokio::time::sleep(CHECK_EVERY).await;
        let now = tab.read("viewport", &[]).await.unwrap_or_default();
        if now.is_object() && now == last {
            return Some((tab.page.address()?, now));
        }
        if Instant::now() >= until {
            break;
        }
        last = now;
    }
    None
}

/// Whether the page asked for just now is there, `until` at most. It's waited for to the end of its load, but no longer than
/// `patience` once it's there: a page that keeps asking for something works all the same.
async fn page_there(browsers: &Browsers, lane: Uuid, tab: u64, patience: Duration, until: Instant) -> bool {
    let enough = Instant::now() + patience;
    while browsers.loading(lane, tab) && Instant::now() < until && !(browsers.started(lane, tab) && Instant::now() >= enough) {
        tokio::time::sleep(CHECK_EVERY).await;
    }
    browsers.started(lane, tab)
}

/// What the page shows once it stays the same. One that shows nothing and says nothing of why may still be at it, so it gets
/// all of the time.
async fn looked(page: &impl Page, origin: &str, until: Instant) -> Result<policy::PageCheck, Failure> {
    let mut found = policy::PageCheck {
        opened: true,
        blank: true,
        ..Default::default()
    };
    let mut same = 0;
    loop {
        // A page on its way to another one answers nothing: the next look decides.
        let shows = page.run(World::Own, LOOK, vec![("origin", origin.to_string())]).await;
        let now = match shows.as_ref().map(Option::as_deref) {
            // It sent whoever opens it elsewhere. That is its answer.
            Ok(Some("moved")) => return Ok(policy::PageCheck { blank: false, ..found }),
            Ok(Some(shows)) => {
                let read = read_console(page, origin, 0, &["error".into()], policy::CONSOLE_ENTRIES).await;
                read.ok().map(|read| policy::PageCheck {
                    opened: true,
                    blank: shows == "blank",
                    errors: policy::page_errors(&read.entries),
                    phone: None,
                })
            }
            _ => None,
        };
        match now {
            Some(now) if now == found => same += 1,
            Some(now) => (found, same) = (now, 1),
            None => same = 0,
        }
        let done = same >= CHECK_LOOKS && (!found.blank || !found.errors.is_empty());
        if done || Instant::now() + CHECK_EVERY >= until {
            return Ok(found);
        }
        tokio::time::sleep(CHECK_EVERY).await;
    }
}

/// The app stopped or went: so does the page Vix Code looked at.
pub(crate) fn close_check(app: &AppHandle, thread: Uuid) {
    let lane = browsers(app).checks.lock().unwrap().get(&thread).copied();
    if let Some(lane) = lane {
        close_lane(app, lane);
        browsers(app).checks.lock().unwrap().remove(&thread);
        forget_lane(app, lane);
    }
}

/// `origin`: the page an agent's call was checked for; empty for the person's own look.
async fn read_console(page: &impl Page, origin: &str, after: u64, levels: &[String], limit: usize) -> Result<policy::ConsoleRead, Failure> {
    let empty = policy::ConsoleRead {
        entries: Vec::new(),
        next: after,
        dropped: 0,
    };
    let arguments = vec![("after", after.to_string()), ("origin", origin.to_string())];
    match page.run(World::Page, READER, arguments).await? {
        Some(raw) if raw == "moved" => Err(page_refusal("moved")),
        Some(raw) => Ok(clean_console(&raw, after, levels, limit).unwrap_or(empty)),
        None => Ok(empty),
    }
}

/// Turns the lane's own profile on or off; the lane's open tabs open again at their addresses in the chosen store.
#[tauri::command]
pub(crate) async fn browser_set_profile(app: AppHandle, thread: Uuid, keep: bool) -> Result<LaneView, Failure> {
    let browsers = browsers(&app);
    if browsers.keeps(thread) != keep {
        browsers.set_keep(thread, keep)?;
        reopen(&app, thread).await;
    }
    Ok(browsers.view(thread))
}

async fn reopen(app: &AppHandle, thread: Uuid) {
    let tabs = browsers(app).to_reopen(thread);
    crate::browser_tabs::leave(app, thread, None).await;
    close_lane(app, thread);
    for (address, by_agent, window) in tabs {
        if let Ok(url) = Url::parse(&address) {
            if web_address(&url, &preview_window::own_origins(app)) {
                let opened = open_tab(app, thread, url, window && !by_agent, by_agent);
                // An agent's page never opens in a window; the person gave this one its own.
                if let (Ok(id), true) = (opened, window && by_agent) {
                    if let Ok(page) = tab_window(app, thread, id) {
                        show_window(app, thread, Some(id), &page);
                    }
                }
            }
        }
    }
}

fn tabs_at(app: &AppHandle, thread: Uuid, address: &Url) -> Vec<u64> {
    let at = |url: &str| Url::parse(url).is_ok_and(|url| url.origin() == address.origin());
    let tabs = browsers(app).tab_ids(thread).into_iter();
    tabs.filter(|(_, url)| at(url)).map(|(id, _)| id).collect()
}

/// Shows a machine's port (machine_ports.rs): in the window it has, taken to `address` when `go`, or in a new one. A page
/// in the lane's Browser view has no window to bring forward.
pub(crate) fn show_page(app: &AppHandle, thread: Uuid, address: Url, go: bool) -> Result<(), Failure> {
    let Some(window) = tabs_at(app, thread, &address)
        .into_iter()
        .find(|&tab| browsers(app).has_window(thread, tab))
        .and_then(|tab| app.get_webview_window(&label(thread, tab)))
    else {
        return open_tab(app, thread, address, true, false).map(|_| ());
    };
    if go {
        window.navigate(address).map_err(|_| failed())?;
    }
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

pub(crate) fn close_pages(app: &AppHandle, thread: Uuid, address: &Url) {
    for tab in tabs_at(app, thread, address) {
        if let Some(window) = app.get_webview_window(&label(thread, tab)) {
            let _ = window.destroy();
        }
        browsers(app).tab_closed(thread, tab);
    }
}

pub(crate) fn close_lane(app: &AppHandle, thread: Uuid) {
    let browsers = browsers(app);
    for (id, _) in browsers.tab_ids(thread) {
        if let Some(window) = app.get_webview_window(&label(thread, id)) {
            let _ = window.destroy();
        }
        browsers.tab_closed(thread, id);
    }
}

/// Closes the lane's tabs and deletes the sign-ins its own profile kept.
#[tauri::command]
pub(crate) async fn browser_forget_profile(app: AppHandle, thread: Uuid) -> Result<LaneView, Failure> {
    let browsers = browsers(&app);
    crate::browser_tabs::leave(&app, thread, None).await;
    close_lane(&app, thread);
    browsers.set_keep(thread, false)?;
    emit(&app, &browsers, thread);
    // WebKit deletes a store only once no web view uses it: the closed tabs' web views go a moment after.
    tokio::time::sleep(Duration::from_millis(600)).await;
    forget_store(&app, thread).await?;
    Ok(browsers.view(thread))
}

#[cfg(target_os = "macos")]
async fn forget_store(app: &AppHandle, thread: Uuid) -> Result<(), Failure> {
    let (send, done) = oneshot::channel();
    app.run_on_main_thread(move || {
        macos::forget(thread, move |ok| {
            let _ = send.send(ok);
        })
    })
    .map_err(|_| failed())?;
    match tokio::time::timeout(Duration::from_secs(5), done).await {
        Ok(Ok(true)) => Ok(()),
        _ => Err(Failure::new(
            "browserForgetFailed",
            "Vix Code couldn't delete this agent's sign-ins yet. Try again in a moment.",
        )),
    }
}

#[cfg(not(target_os = "macos"))]
async fn forget_store(_app: &AppHandle, _thread: Uuid) -> Result<(), Failure> {
    Ok(())
}

#[tauri::command]
pub(crate) fn browser_stop_agent(app: AppHandle, thread: Uuid) -> LaneView {
    let browsers = browsers(&app);
    browsers.stop(thread);
    emit(&app, &browsers, thread);
    browsers.view(thread)
}

#[tauri::command]
pub(crate) fn browser_allow_agent(app: AppHandle, thread: Uuid) -> LaneView {
    let browsers = browsers(&app);
    browsers.allow(thread);
    emit(&app, &browsers, thread);
    browsers.view(thread)
}

/// Every tab of every lane, at quit.
pub(crate) fn close_all(app: &AppHandle) {
    for (name, window) in app.webview_windows() {
        if tab_of(&name).is_some() {
            let _ = window.destroy();
        }
    }
}

/// A step back or forward. It may be one on the same page, which loads nothing.
fn go(app: &AppHandle, window: &tauri::WebviewWindow, thread: Uuid, tab: u64, back: bool) -> Result<(), Failure> {
    let seen = browsers(app).load_asked(thread, tab, None).ok_or_else(no_tab)?;
    window
        .with_webview(move |webview| history_go(&webview, back))
        .map_err(|_| failed())?;
    watch_load(app, window, thread, tab, seen, true);
    Ok(())
}

fn navigate(app: &AppHandle, window: &tauri::WebviewWindow, thread: Uuid, tab: u64, url: Url) -> Result<(), Failure> {
    let within = window.url().is_ok_and(|from| same_document(&from, &url));
    let seen = browsers(app).load_asked(thread, tab, Some(url.clone())).ok_or_else(no_tab)?;
    window.navigate(url).map_err(|_| failed())?;
    watch_load(app, window, thread, tab, seen, within);
    Ok(())
}

/// Loads the tab's page again: the one it couldn't open, if that's why there is none.
fn reload(app: &AppHandle, window: &tauri::WebviewWindow, thread: Uuid, tab: u64) -> Result<(), Failure> {
    let browsers = browsers(app);
    if let Some(url) = browsers.failed_at(thread, tab) {
        return navigate(app, window, thread, tab, url);
    }
    let seen = browsers.load_asked(thread, tab, None).ok_or_else(no_tab)?;
    window.reload().map_err(|_| failed())?;
    watch_load(app, window, thread, tab, seen, false);
    Ok(())
}

/// Going from one to the other only moves to a place on the page.
fn same_document(from: &Url, to: &Url) -> bool {
    let whole = |url: &Url| {
        let mut url = url.clone();
        url.set_fragment(None);
        url
    };
    to.fragment().is_some() && whole(from) == whole(to)
}

/// Follows a load just asked for, after `seen` others, to its end. A page that can't be had (nothing answers, a refused
/// address) ends in nothing Tauri hears of, so WebKit itself is asked whether it still loads. `within`: the step may have
/// been one on the same page.
fn watch_load(app: &AppHandle, window: &tauri::WebviewWindow, thread: Uuid, tab: u64, seen: u64, within: bool) {
    let browsers = browsers(app);
    emit(app, &browsers, thread);
    let (app, window) = (app.clone(), window.clone());
    tauri::async_runtime::spawn(async move {
        let (mut quiet, mut pause) = (0, LOAD_LOOK);
        // Twice: WebKit may be between the end of one step and its word about it.
        while quiet < 2 {
            tokio::time::sleep(pause).await;
            pause = (pause + pause / 8).min(LOAD_LOOKS_APART);
            if browsers.loads(thread, tab).is_none_or(|loads| *loads.borrow() != seen) {
                return;
            }
            quiet = match is_loading(&window).await {
                Some(false) => quiet + 1,
                Some(true) => 0,
                None => return,
            };
        }
        let at = window.url().ok().filter(|_| within);
        if browsers.load_ended(thread, tab, seen, at.as_ref()) {
            emit(&app, &browsers, thread);
        }
    });
}

#[cfg(target_os = "macos")]
async fn is_loading(window: &tauri::WebviewWindow) -> Option<bool> {
    let (send, answer) = oneshot::channel();
    window
        .with_webview(move |webview| {
            let _ = send.send(macos::loading(webview.inner()));
        })
        .ok()?;
    tokio::time::timeout(SCRIPT_WAIT, answer).await.ok()?.ok()
}

#[cfg(not(target_os = "macos"))]
async fn is_loading(_window: &tauri::WebviewWindow) -> Option<bool> {
    None
}

/// The size the page has, in points. Tauri measures a window by its web view, and the one the main window draws is smaller
/// than the page: only the page's own window knows.
async fn page_points(app: &AppHandle, window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    {
        let own = window.ns_window().ok()? as usize;
        let (send, answer) = oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = send.send(macos::content_size(own as *mut std::ffi::c_void));
        })
        .ok()?;
        answer.await.ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        let size = window.inner_size().ok()?.to_logical::<f64>(window.scale_factor().ok()?);
        Some((size.width, size.height))
    }
}

/// Gives the page's window another size; where the main window draws the page, it's drawn at that size there.
async fn resize(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    thread: Uuid,
    tab: u64,
    size: impl Into<tauri::Size>,
) -> Result<(), Failure> {
    window.set_size(size).map_err(|_| failed())?;
    crate::browser_tabs::again(app, thread, tab).await;
    Ok(())
}

#[cfg(target_os = "macos")]
fn history_go(webview: &tauri::webview::PlatformWebview, back: bool) {
    macos::go(webview.inner(), back);
}

#[cfg(not(target_os = "macos"))]
fn history_go(_webview: &tauri::webview::PlatformWebview, _back: bool) {}

#[cfg(target_os = "macos")]
fn history_of(webview: &tauri::webview::PlatformWebview) -> (bool, bool) {
    macos::history(webview.inner())
}

#[cfg(not(target_os = "macos"))]
fn history_of(_webview: &tauri::webview::PlatformWebview) -> (bool, bool) {
    (false, false)
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum World {
    /// Vix Code's own content world: the page's scripts can't see or call it.
    Own,
    /// The page's own world (the console recorder lives there).
    Page,
}

/// Runs a fixed script in the tab's main frame with plain string arguments, and answers its string (None when it
/// answered nothing).
#[cfg(target_os = "macos")]
async fn script(
    window: &tauri::WebviewWindow,
    world: World,
    body: &'static str,
    arguments: Vec<(&'static str, String)>,
) -> Result<Option<String>, Failure> {
    let (send, answer) = oneshot::channel();
    window
        .with_webview(move |webview| {
            macos::run(webview.inner(), body, &arguments, world, move |answer| {
                let _ = send.send(answer);
            })
        })
        .map_err(|_| failed())?;
    match tokio::time::timeout(SCRIPT_WAIT, answer).await {
        Ok(Ok(Answer::Text(text))) => Ok(Some(text)),
        Ok(Ok(Answer::Nothing)) => Ok(None),
        Ok(Ok(Answer::Navigated)) => Err(Failure::new(
            "browserNoPage",
            "The page changed while Vix Code was reading it. Try again.",
        )),
        Ok(Ok(Answer::Failed)) | Ok(Err(_)) => Err(failed()),
        Err(_) => Err(Failure::new("browserTimeout", "The page didn't answer in time.")),
    }
}

#[cfg(not(target_os = "macos"))]
async fn script(
    _window: &tauri::WebviewWindow,
    _world: World,
    _body: &'static str,
    _arguments: Vec<(&'static str, String)>,
) -> Result<Option<String>, Failure> {
    let _ = (PAGE, World::Own, World::Page);
    Err(unavailable())
}

/// What an agent's call uses of a tab's window (a test gives it a page of its own).
trait Page: Sync {
    /// The address the window is at now, or is going to; None when nothing is loaded.
    fn address(&self) -> Option<Url>;
    fn run(
        &self,
        world: World,
        body: &'static str,
        arguments: Vec<(&'static str, String)>,
    ) -> impl Future<Output = Result<Option<String>, Failure>> + Send;
}

impl Page for tauri::WebviewWindow {
    fn address(&self) -> Option<Url> {
        self.url().ok()
    }

    async fn run(&self, world: World, body: &'static str, arguments: Vec<(&'static str, String)>) -> Result<Option<String>, Failure> {
        script(self, world, body, arguments).await
    }
}

/// The tab one agent call uses. The person can go anywhere in it at any time, so its page is checked right before each
/// use (`check`), by the script itself once it runs in the page (`origin`), and again before anything read is answered.
struct AgentTab<'a, P> {
    id: u64,
    page: P,
    own: &'a [Url],
    origins: &'a Origins,
}

impl<P: Page> AgentTab<'_, P> {
    /// The page's origin, when the agent may use the page the tab is on now.
    fn check(&self) -> Result<String, Failure> {
        let address = self.page.address().ok_or_else(|| {
            Failure::new(
                "browserNoPage",
                "Your tab has no page loaded. Go to one with vixentio_web_navigate.",
            )
        })?;
        policy::agent_page(&address, self.own, self.origins)
    }

    /// The person is on a page of their own there.
    fn is_the_persons(&self) -> bool {
        self.page
            .address()
            .is_some_and(|address| policy::agent_page(&address, self.own, self.origins).is_err())
    }

    /// Runs one operation of the agent's script.
    async fn act(&self, op: &str, fill: &[(&'static str, String)]) -> Result<Value, Failure> {
        page_op(&self.page, &self.check()?, op, fill).await
    }

    /// The same for what the agent gets to read: thrown away when the tab has left the page meanwhile.
    async fn read(&self, op: &str, fill: &[(&'static str, String)]) -> Result<Value, Failure> {
        let answer = self.act(op, fill).await?;
        self.check()?;
        Ok(answer)
    }

    async fn console(&self, after: u64, levels: &[String]) -> Result<policy::ConsoleRead, Failure> {
        let read = read_console(&self.page, &self.check()?, after, levels, 100).await?;
        self.check()?;
        Ok(read)
    }
}

/// The agent's script with its arguments; every argument is always given (the script reads each by name).
async fn page_op(page: &impl Page, origin: &str, op: &str, fill: &[(&'static str, String)]) -> Result<Value, Failure> {
    let mut arguments: Vec<(&'static str, String)> = [
        "op",
        "origin",
        "ref",
        "text",
        "submit",
        "key",
        "direction",
        "amount",
        "option",
        "to",
    ]
    .into_iter()
    .map(|name| (name, String::new()))
    .collect();
    arguments[0].1 = op.to_string();
    arguments[1].1 = origin.to_string();
    for (name, value) in fill {
        if let Some(slot) = arguments.iter_mut().find(|(key, _)| key == name) {
            slot.1 = value.clone();
        }
    }
    let raw = page.run(World::Own, PAGE, arguments).await?.ok_or_else(failed)?;
    if raw.len() > policy::SNAPSHOT_RAW {
        return Err(failed());
    }
    let value: Value = serde_json::from_str(&raw).map_err(|_| failed())?;
    match value.get("error").and_then(Value::as_str) {
        None => Ok(value),
        Some(error) => Err(page_refusal(error)),
    }
}

/// The agent's script's refusals, as the agent reads them.
pub(crate) fn page_refusal(error: &str) -> Failure {
    match error {
        "moved" => Failure::new(
            "browserNoPage",
            "Your tab was going to another page, so nothing was read or done. Wait for the page, then try again.",
        ),
        "stale" => Failure::new("browserStaleRef", "That element isn't on the page any more. Take a new snapshot."),
        "file" => Failure::new(
            "browserFileInput",
            "Choosing files is the person's to do: Vix Code doesn't click file choosers for an agent.",
        ),
        "secret" => Failure::new(
            "browserSecretField",
            "That's a password, payment or one-time code field. Vix Code never types into those for an agent; ask the person to fill it in.",
        ),
        "notEditable" => Failure::new(
            "browserFailed",
            "That element doesn't take typing. Pick a text field from the snapshot.",
        ),
        "useSelect" => Failure::new(
            "browserFailed",
            "That's a drop-down list. Choose one of its options with vixentio_web_select.",
        ),
        "notSelect" => Failure::new(
            "browserFailed",
            "That isn't a native drop-down list. Click it, take a new snapshot and click the option.",
        ),
        "noOption" => Failure::new(
            "browserFailed",
            "The list has no option with that label or value. The snapshot shows its options.",
        ),
        "disabled" => Failure::new("browserFailed", "The page has that turned off, so it can't be chosen."),
        "noDrop" => Failure::new("browserFailed", "The page didn't accept the drop there."),
        _ => failed(),
    }
}

/// `browser.call` from the engine: an agent's call the guard has allowed, checked again here and run in the lane's
/// browser.
pub(crate) async fn handle_call(app: &AppHandle, params: Value) -> Result<Value, Failure> {
    let call = policy::parse_call(&params)?;
    if !cfg!(target_os = "macos") {
        return Err(unavailable());
    }
    // Only a lane this app knows: started, forked or put back by this session, or with a copy on disk.
    let known_to_engine = match app.try_state::<AppState>() {
        Some(state) => match state.engine.session().await {
            Ok(session) => session.project_of(call.thread).await.is_some(),
            Err(_) => false,
        },
        None => false,
    };
    let has_copy = app
        .try_state::<Arc<crate::terminal::Terminals>>()
        .is_some_and(|terminals| terminals.lane_copy(call.thread).is_some());
    if !known_to_engine && !has_copy {
        return Err(Failure::new("browserUnavailable", "Vix Code doesn't know that agent."));
    }
    let browsers = browsers(app);
    let (turn, stop) = browsers.lane(call.thread, |lane| (lane.turn.clone(), lane.stop.clone()));
    let _turn = turn.lock().await;
    let stopping = stop.notified();
    tokio::pin!(stopping);
    stopping.as_mut().enable();
    let acting = browsers.agent_acts(call.thread, call.origins.clone(), call.tool.action())?;
    emit(app, &browsers, call.thread);
    draw_unseen(app, call.thread, true);
    crate::browser_tabs::hold(app, call.thread).await;
    browsers.set_typing(call.thread, crate::browser_tabs::typing_in(app, call.thread).await);
    let patience = if call.tool.starts_server() { SERVER_CALL_WAIT } else { CALL_WAIT };
    let answer = tokio::select! {
        answer = tokio::time::timeout(patience, run(app, &browsers, &call)) => {
            answer.unwrap_or_else(|_| Err(Failure::new("browserTimeout", "The browser didn't finish that in time.")))
        }
        _ = &mut stopping => Err(stopped()),
    };
    crate::browser_tabs::release(app, call.thread).await;
    browsers.set_typing(call.thread, false);
    drop(acting);
    expire_later(app.clone(), call.thread);
    answer
}

/// Once an agent has been quiet for `AGENT_FOR`, the window and the title say so, and its pages rest.
fn expire_later(app: AppHandle, thread: Uuid) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AGENT_FOR + Duration::from_secs(1)).await;
        let browsers = browsers(&app);
        if !browsers.view(thread).agent.using {
            draw_unseen(&app, thread, false);
            emit(&app, &browsers, thread);
        }
    });
}

/// Waits for the load asked for since `loads` was taken to end, for at most `patience`: true when its page is there. One
/// that failed is known as soon as it did (`watch_load`).
async fn wait_load(browsers: &Browsers, thread: Uuid, tab: u64, mut loads: watch::Receiver<u64>, patience: Duration) -> bool {
    let ended = async {
        while browsers.loading(thread, tab) {
            if loads.changed().await.is_err() {
                return false;
            }
        }
        browsers.loaded(thread, tab)
    };
    tokio::time::timeout(patience, ended).await.unwrap_or(false)
}

/// After a click, a key or typing: when the page started loading, wait for it.
async fn settle(browsers: &Browsers, thread: Uuid, tab: u64, loads: watch::Receiver<u64>, before: &str) -> bool {
    tokio::time::sleep(SETTLE).await;
    if browsers.loading(thread, tab) {
        wait_load(browsers, thread, tab, loads, LOAD_WAIT).await;
    }
    browsers.tab_page(thread, tab).0 != before
}

/// The lane's dev server's port and state (`policy::server_note`), when the lane has an environment.
async fn server_state(app: &AppHandle, thread: Uuid) -> Option<(u16, &'static str)> {
    let state = app.try_state::<AppState>()?;
    let session = state.engine.session().await.ok()?;
    let (port, word) = session.environments.server(thread)?;
    let stopped = session.environments.stopped_by_person(thread);
    Some((port, if stopped { "stoppedByPerson" } else { word }))
}

/// The same for a navigation's answer (`policy::dev_server`).
async fn dev_server(app: &AppHandle, thread: Uuid) -> Option<Value> {
    server_state(app, thread).await.map(|(port, word)| policy::dev_server(port, word))
}

/// The lane's own page without its server (it stops when a request is published) can't load again or show the change:
/// the agent hears at once what to do, rather than after a wait that can't end.
async fn needs_server(app: &AppHandle, thread: Uuid, tab: &AgentTab<'_, tauri::WebviewWindow>) -> Result<(), Failure> {
    let Some((port, word)) = server_state(app, thread).await else {
        return Ok(());
    };
    match policy::server_note(word) {
        Some(note) if tab.page.address().is_some_and(|url| policy::is_lanes_app(&url, Some(port))) => {
            Err(Failure::new("browserNoPage", note))
        }
        _ => Ok(()),
    }
}

fn add_dev_server(answer: &mut Value, dev_server: Option<Value>) {
    if let Some(dev_server) = dev_server {
        answer["devServer"] = dev_server;
    }
}

/// The lane's dev server for an agent: started when it's stopped (only the dev command the person approved), waited for
/// until it answers. Err only when Vix Code won't start it; a server that failed or still starts is an answer.
async fn started_server(app: &AppHandle, thread: Uuid, patience: Duration) -> Result<(u16, &'static str, Value), Failure> {
    let state = app.try_state::<AppState>().ok_or_else(failed)?;
    let variables = app.try_state::<Arc<crate::personal_env::PersonalEnv>>().ok_or_else(failed)?;
    let (port, word, output) = crate::environments::agent_start(&state, &variables, thread, patience).await?;
    Ok((port, word, policy::started_server(port, word, &output)))
}

/// What an agent on its way to its lane's own app does about a server that isn't running.
#[derive(Debug, PartialEq)]
enum OwnServer {
    Start,
    Wait,
    Tell,
}

/// The engine let the agent go to an address. That is no yes to running the copy's dev command, which it decides and may
/// ask the person about (`start_server`, `open` without an address), so only Bypass Permissions, where nothing is asked,
/// starts one here. One that is starting already was decided on.
fn own_server(word: &str, origins: &policy::Origins) -> OwnServer {
    match (word, origins) {
        (_, policy::Origins::Any) => OwnServer::Start,
        ("starting", _) => OwnServer::Wait,
        _ => OwnServer::Tell,
    }
}

/// Takes the agent to `url` and waits for its page. Its lane's own app needs the lane's dev server first (`own_server`);
/// one that doesn't answer is told instead of a page.
/// `tab`: where it goes, unless the person is on a page of their own there. Then, and for None, it gets a new tab.
async fn agent_go(
    app: &AppHandle,
    browsers: &Arc<Browsers>,
    call: &Call,
    own: &[Url],
    url: Url,
    tab: Option<u64>,
) -> Result<Value, Failure> {
    let thread = call.thread;
    let server = server_state(app, thread).await;
    let mut patience = LOAD_WAIT;
    if let Some((port, word)) = server.filter(|_| needs_start(&url, server)) {
        if !answers(&url).await {
            let (word, server) = match own_server(word, &call.origins) {
                OwnServer::Tell => (word, policy::dev_server(port, word)),
                OwnServer::Start => {
                    let (_, word, server) = started_server(app, thread, OWN_SERVER_WAIT).await?;
                    (word, server)
                }
                OwnServer::Wait => {
                    let state = app.try_state::<AppState>().ok_or_else(failed)?;
                    let (port, word, output) = state.engine.session().await?.wait_for_agent(thread, OWN_SERVER_WAIT).await?;
                    (word, policy::started_server(port, word, &output))
                }
            };
            if word != "running" {
                return Ok(json!({ "loaded": false, "devServer": server }));
            }
            patience = OWN_LOAD_WAIT;
        }
    }
    // Asked again: a server's start takes long enough for the person to begin typing in a page meanwhile.
    browsers.set_typing(thread, crate::browser_tabs::typing_in(app, thread).await);
    let page = match tab {
        Some(id) => Some(AgentTab {
            id,
            page: tab_window(app, thread, id)?,
            own,
            origins: &call.origins,
        })
        .filter(|tab| !tab.is_the_persons()),
        None => None,
    };
    let (tab, loads) = match page {
        Some(tab) => {
            browsers.set_agent_tab(thread, tab.id);
            let loads = browsers.loads(thread, tab.id).ok_or_else(no_tab)?;
            navigate(app, &tab.page, thread, tab.id, url)?;
            (tab.id, loads)
        }
        None => {
            let tab = open_tab(app, thread, url, false, true)?;
            browsers.set_agent_tab(thread, tab);
            (tab, browsers.loads(thread, tab).ok_or_else(no_tab)?)
        }
    };
    let loaded = wait_load(browsers, thread, tab, loads, patience).await;
    let mut answer = page_answer(browsers, call, own, tab);
    answer["loaded"] = json!(loaded);
    answer_blocked(browsers, thread, &mut answer);
    add_dev_server(&mut answer, dev_server(app, thread).await);
    Ok(answer)
}

/// Whether the address is the lane's own app while its server (`server_state`) isn't running.
fn needs_start(url: &Url, server: Option<(u16, &'static str)>) -> bool {
    server.is_some_and(|(port, word)| word != "running" && policy::is_lanes_app(url, Some(port)))
}

/// Something answers there already: the agent may have started the app by a command of its own, and a second server would
/// find the port taken.
async fn answers(url: &Url) -> bool {
    let at = (url.host_str().unwrap_or_default(), url.port_or_known_default().unwrap_or_default());
    let knock = tokio::time::timeout(LOCAL_WAIT, tokio::net::TcpStream::connect(at));
    matches!(knock.await, Ok(Ok(_)))
}

/// What the agent's tab shows now, as the JPEG an agent gets.
async fn agent_picture(tab: &AgentTab<'_, tauri::WebviewWindow>) -> Result<(Vec<u8>, u64, u64), Failure> {
    // The click ring is Vix Code's, not the page's: it goes before the picture. The script also checks the page,
    // before the picture and after it.
    tab.act("clear", &[]).await?;
    let picture = viewport_picture(&tab.page)
        .await
        .ok_or_else(|| Failure::new("browserFailed", "The picture couldn't be taken."))?;
    tab.read("clear", &[]).await?;
    Ok(picture)
}

fn with_picture(mut answer: Value, (bytes, width, height): (Vec<u8>, u64, u64)) -> Value {
    use base64::Engine as _;
    answer["width"] = json!(width);
    answer["height"] = json!(height);
    answer["image"] = json!({ "mimeType": "image/jpeg", "data": base64::engine::general_purpose::STANDARD.encode(bytes) });
    answer
}

/// Proof is of the lane's own app only: the page the tab is on now must be its dev server's.
async fn lanes_app(app: &AppHandle, thread: Uuid, tab: &AgentTab<'_, tauri::WebviewWindow>) -> Result<(), Failure> {
    let port = match app.try_state::<AppState>() {
        Some(state) => state.engine.session().await?.environments.server(thread).map(|(port, _)| port),
        None => None,
    };
    if tab.page.address().is_some_and(|url| policy::is_lanes_app(&url, port)) {
        Ok(())
    } else {
        Err(Failure::new(
            "browserRefused",
            "Proof is of this agent's own app only. Open it with vixentio_web_open and no address.",
        ))
    }
}

fn page_answer(browsers: &Browsers, call: &Call, own: &[Url], tab: u64) -> Value {
    browsers.lane(call.thread, |lane| {
        lane.tab(tab)
            .map(|tab| tab.for_agent(own, &call.origins))
            .unwrap_or_else(|| json!({ "tab": tab, "url": "", "title": "" }))
    })
}

async fn run(app: &AppHandle, browsers: &Arc<Browsers>, call: &Call) -> Result<Value, Failure> {
    let thread = call.thread;
    let own = preview_window::own_origins(app);
    let own = own.as_slice();
    let agents = |id: u64| {
        Ok::<_, Failure>(AgentTab {
            id,
            page: tab_window(app, thread, id)?,
            own,
            origins: &call.origins,
        })
    };
    // The agent's tab, on a page it may use.
    let current = || {
        let id = browsers.agent_tab(thread).ok_or_else(|| {
            Failure::new(
                "browserNoPage",
                "You have no tab open. Open one with vixentio_web_open, or go on in one of vixentio_web_tabs with vixentio_web_switch_tab.",
            )
        })?;
        let tab = agents(id)?;
        tab.check()?;
        Ok::<_, Failure>(tab)
    };
    match &call.tool {
        Tool::StartServer => {
            let (_, _, server) = started_server(app, thread, SERVER_WAIT).await?;
            Ok(json!({ "devServer": server }))
        }
        Tool::Open(None) => {
            let (port, word, server) = started_server(app, thread, SERVER_WAIT).await?;
            if word != "running" {
                return Ok(json!({ "loaded": false, "devServer": server }));
            }
            let url = agent_address(&format!("http://127.0.0.1:{port}/"), own, &call.origins)?;
            agent_go(app, browsers, call, own, url, browsers.agents_own_tab(thread)).await
        }
        Tool::Open(Some(address)) => {
            let url = agent_address(address, own, &call.origins)?;
            agent_go(app, browsers, call, own, url, browsers.agents_own_tab(thread)).await
        }
        Tool::Navigate(address) => {
            let url = agent_address(address, own, &call.origins)?;
            agent_go(app, browsers, call, own, url, browsers.agent_tab(thread)).await
        }
        Tool::Tabs => Ok(json!({ "tabs": browsers.agent_tabs(thread, own, &call.origins) })),
        Tool::SwitchTab(id) => {
            if !browsers.has_tab(thread, *id) {
                return Err(no_such_tab());
            }
            // The page there is one the agent may use, as if it had opened it.
            agents(*id)?.check()?;
            browsers.set_agent_tab(thread, *id);
            emit(app, browsers, thread);
            Ok(page_answer(browsers, call, own, *id))
        }
        Tool::CloseTab(id) => {
            browsers.agent_may_close(thread, *id)?;
            let tab = agents(*id)?;
            if tab.is_the_persons() {
                return Err(Failure::new("browserRefused", "The person is using that tab now, so it stays."));
            }
            crate::browser_tabs::leave(app, thread, Some(*id)).await;
            tab.page.destroy().map_err(|_| failed())?;
            browsers.tab_closed(thread, *id);
            emit(app, browsers, thread);
            Ok(json!({ "closed": true, "tabs": browsers.agent_tabs(thread, own, &call.origins) }))
        }
        Tool::PageSize(size) => {
            let tab = current()?;
            let (width, height) = policy::agent_size(size, crate::browser_tabs::seen(app)).ok_or_else(failed)?;
            resize(app, &tab.page, thread, tab.id, tauri::LogicalSize::new(width, height)).await?;
            tokio::time::sleep(SETTLE).await;
            // What the page got, not what was asked for: a small screen may give less height.
            let seen = tab.read("viewport", &[]).await?;
            let mut answer = page_answer(browsers, call, own, tab.id);
            answer["width"] = seen["width"].clone();
            answer["height"] = seen["height"].clone();
            // How far the page scrolls sideways at that width, and because of what.
            answer["sideways"] = seen["sideways"].clone();
            if seen["sideways"].as_u64().is_some_and(|by| by > 0) {
                answer["widest"] = seen["widest"].clone();
            }
            Ok(answer)
        }
        Tool::Back | Tool::Forward | Tool::Reload => {
            let tab = current()?;
            if call.tool == Tool::Reload {
                needs_server(app, thread, &tab).await?;
            }
            let loads = browsers.loads(thread, tab.id).ok_or_else(no_tab)?;
            let before = tab.page.address();
            if call.tool == Tool::Reload {
                reload(app, &tab.page, thread, tab.id)?;
            } else {
                go(app, &tab.page, thread, tab.id, call.tool == Tool::Back)?;
            }
            // A step to nowhere leaves the page as it is.
            let loaded =
                wait_load(browsers, thread, tab.id, loads, LOAD_WAIT).await && (call.tool == Tool::Reload || tab.page.address() != before);
            let mut answer = page_answer(browsers, call, own, tab.id);
            answer["loaded"] = json!(loaded);
            answer_blocked(browsers, thread, &mut answer);
            add_dev_server(&mut answer, dev_server(app, thread).await);
            Ok(answer)
        }
        Tool::Snapshot => {
            let tab = current()?;
            let raw = tab.read("snapshot", &[]).await?;
            let (text, refs, truncated) = clean_snapshot(&raw.to_string()).ok_or_else(failed)?;
            let mut answer = page_answer(browsers, call, own, tab.id);
            answer["text"] = json!(text);
            answer["refs"] = json!(refs);
            answer["truncated"] = json!(truncated);
            Ok(answer)
        }
        Tool::Click(_)
        | Tool::Hover(_)
        | Tool::Select { .. }
        | Tool::Drag { .. }
        | Tool::Type { .. }
        | Tool::Press(_)
        | Tool::Scroll { .. } => {
            let tab = current()?;
            let loads = browsers.loads(thread, tab.id).ok_or_else(no_tab)?;
            let before = browsers.tab_page(thread, tab.id).0;
            let tabs = browsers.tab_ids(thread);
            browsers.take_chooser(thread);
            match &call.tool {
                Tool::Click(target) => tab.act("click", &[("ref", target.clone())]).await?,
                Tool::Hover(target) => tab.act("hover", &[("ref", target.clone())]).await?,
                Tool::Select { target, option } => tab.act("select", &[("ref", target.clone()), ("option", option.clone())]).await?,
                Tool::Drag { target, onto } => tab.act("drag", &[("ref", target.clone()), ("to", onto.clone())]).await?,
                Tool::Type { target, text, submit } => {
                    tab.act(
                        "type",
                        &[("ref", target.clone()), ("text", text.clone()), ("submit", submit.to_string())],
                    )
                    .await?
                }
                Tool::Press(key) => tab.act("press", &[("key", key.clone())]).await?,
                Tool::Scroll { direction, amount, target } => {
                    tab.act(
                        "scroll",
                        &[
                            ("ref", target.clone().unwrap_or_default()),
                            ("direction", direction.clone().unwrap_or_default()),
                            ("amount", amount.to_string()),
                        ],
                    )
                    .await?
                }
                _ => unreachable!(),
            };
            let navigated = settle(browsers, thread, tab.id, loads, &before).await;
            // The page's own button for one: it was told that nothing was chosen.
            if browsers.take_chooser(thread) {
                return Err(page_refusal("file"));
            }
            let mut answer = page_answer(browsers, call, own, tab.id);
            answer["navigated"] = json!(navigated);
            // A link that opens a new tab opens it beside this one; the agent goes there with vixentio_web_switch_tab.
            if let Some(opened) = browsers.opened_for_agent(thread, &tabs) {
                answer["openedTab"] = json!(opened);
            }
            answer_blocked(browsers, thread, &mut answer);
            Ok(answer)
        }
        Tool::Screenshot => {
            let tab = current()?;
            let picture = agent_picture(&tab).await?;
            Ok(with_picture(page_answer(browsers, call, own, tab.id), picture))
        }
        Tool::Proof(size) => {
            let tab = current()?;
            needs_server(app, thread, &tab).await?;
            // The lane's own app before the picture and after it: a page may move while it's taken.
            lanes_app(app, thread, &tab).await?;
            let earlier = match size {
                Some(size) => {
                    let (width, height) = policy::agent_size(size, crate::browser_tabs::seen(app)).ok_or_else(failed)?;
                    let (wide, tall) = page_points(app, &tab.page).await.ok_or_else(failed)?;
                    let earlier = tauri::LogicalSize::new(wide, tall);
                    resize(app, &tab.page, thread, tab.id, tauri::LogicalSize::new(width, height)).await?;
                    tokio::time::sleep(SETTLE).await;
                    Some(earlier)
                }
                None => None,
            };
            let picture = agent_picture(&tab).await;
            // Back to the size the person sees, whatever came of the picture.
            if let Some(earlier) = earlier {
                let _ = resize(app, &tab.page, thread, tab.id, earlier).await;
            }
            lanes_app(app, thread, &tab).await?;
            Ok(with_picture(page_answer(browsers, call, own, tab.id), picture?))
        }
        Tool::Console { after, levels } => {
            let tab = current()?;
            let read = tab.console(*after, levels).await?;
            let mut answer = page_answer(browsers, call, own, tab.id);
            answer["entries"] = json!(read.entries);
            answer["next"] = json!(read.next);
            answer["dropped"] = json!(read.dropped);
            Ok(answer)
        }
        Tool::Wait(wait) => {
            let tab = current()?;
            let met = match wait {
                Wait::Time(ms) => {
                    tokio::time::sleep(Duration::from_millis(*ms)).await;
                    true
                }
                Wait::Text(text) => {
                    poll(|| async {
                        tab.check()?;
                        // A page still loading has no text yet: the next look decides.
                        Ok(tab
                            .read("hasText", &[("text", text.clone())])
                            .await
                            .is_ok_and(|answer| answer["met"] == true))
                    })
                    .await?
                }
                Wait::Url(part) => {
                    poll(|| async {
                        tab.check()?;
                        Ok(tab
                            .page
                            .address()
                            .is_some_and(|url| policy::agent_page(&url, own, &call.origins).is_ok() && url.as_str().contains(part)))
                    })
                    .await?
                }
            };
            let mut answer = page_answer(browsers, call, own, tab.id);
            answer["met"] = json!(met);
            Ok(answer)
        }
    }
}

fn answer_blocked(browsers: &Browsers, thread: Uuid, answer: &mut Value) {
    if let Some(origin) = browsers.take_blocked(thread) {
        answer["blocked"] = json!(origin);
        answer["note"] = json!(format!(
            "The page tried to go to {origin}, which the person hasn't allowed. To ask them, call vixentio_web_navigate with that address."
        ));
    }
}

/// Checks `met` every quarter second for up to 10 seconds, or until it refuses.
async fn poll<F, Fut>(mut met: F) -> Result<bool, Failure>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<bool, Failure>>,
{
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        if met().await? {
            return Ok(true);
        }
        if Instant::now() >= until {
            return Ok(false);
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[cfg(target_os = "macos")]
pub(crate) async fn viewport_picture(window: &tauri::WebviewWindow) -> Option<(Vec<u8>, u64, u64)> {
    let (send, answer) = oneshot::channel();
    window
        .with_webview(move |webview| {
            macos::viewport_jpeg(webview.inner(), move |picture| {
                let _ = send.send(picture);
            })
        })
        .ok()?;
    tokio::time::timeout(SCRIPT_WAIT, answer).await.ok()?.ok()?
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn viewport_picture(_window: &tauri::WebviewWindow) -> Option<(Vec<u8>, u64, u64)> {
    None
}

/// WKWebView and NSWindow on the main thread, through objc2's `msg_send!` as `preview_window.rs` does. Scripts run with
/// `callAsyncJavaScript` (`preview_window::macos::call`) in Vix Code's own content world (`worldWithName:`) or the
/// page's (`pageWorld`); history is WebKit's own (`goBack`, `canGoBack`); the agent's picture is
/// `takeSnapshotWithConfiguration` of what the tab shows, made a JPEG through AppKit; a lane's tabs are merged with
/// `addTabbedWindow:ordered:`; and its kept sign-ins are deleted with `removeDataStoreForIdentifier:` (macOS 14).
#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSError, NSRect, NSString};
    use uuid::Uuid;

    use super::{Answer, World};
    use crate::browser_policy::{SCREENSHOT_BYTES, SCREENSHOT_WIDTH};

    const WORLD: &str = "VixCodeBrowser";
    /// `NSBitmapImageFileTypeJPEG`.
    const JPEG: usize = 3;
    /// `NSWindowAbove`.
    const ABOVE: isize = 1;
    /// `NSWindowTabbingModeDisallowed`.
    const NEVER_A_TAB: isize = 2;
    /// `NSWindowCollectionBehaviorFullScreenPrimary`, as Tauri gives a window.
    const FULL_SCREEN: usize = 1 << 7;
    /// On every space, never in Mission Control or in the turn of ⌘`, and beside a full-screen window.
    const STAYS_OUT: usize = 1 | 1 << 4 | 1 << 6 | 1 << 8;

    thread_local! {
        /// Vix Code's content world, made once and kept for the app's life (scripts run on the main thread only).
        /// WebKit forgets a named world as soon as the last `WKContentWorld` for it is released, and the next
        /// `worldWithName:` with the same name is a new world with an empty global: made per call, everything the
        /// agent's script keeps between calls (its refs) was gone by the next call, and every click by ref read as
        /// stale. `scripts/check-lane-browser-webkit.swift` shows both in real WebKit.
        static OWN_WORLD: Retained<AnyObject> = {
            let name = NSString::from_str(WORLD);
            // SAFETY: a class method on a live class, with a string Rust made.
            unsafe { msg_send![class!(WKContentWorld), worldWithName: &*name] }
        };
    }

    /// Vix Code's own content world: the same object on every call.
    pub(super) fn own_world() -> Retained<AnyObject> {
        OWN_WORLD.with(Retained::clone)
    }

    pub fn run(webview: *mut c_void, body: &str, arguments: &[(&'static str, String)], world: World, done: impl FnOnce(Answer) + 'static) {
        // SAFETY: class methods on live classes, with strings Rust made, on the main thread.
        let (world, dictionary): (Retained<AnyObject>, Retained<AnyObject>) = unsafe {
            let world: Retained<AnyObject> = match world {
                World::Own => own_world(),
                World::Page => msg_send![class!(WKContentWorld), pageWorld],
            };
            let dictionary: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), dictionary];
            for (key, value) in arguments {
                let key = NSString::from_str(key);
                let value = NSString::from_str(value);
                let _: () = msg_send![&*dictionary, setObject: &*value, forKey: &*key];
            }
            (world, dictionary)
        };
        crate::preview_window::macos::call(webview, body, Some(&dictionary), &world, done);
    }

    pub fn go(webview: *mut c_void, back: bool) {
        // SAFETY: Tauri's live WKWebView on the main thread.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let _: *mut AnyObject = if back {
                msg_send![webview, goBack]
            } else {
                msg_send![webview, goForward]
            };
        }
    }

    /// Loads `address` with `form` as the body of a POST.
    pub fn post(webview: *mut c_void, address: &str, form: &str) {
        let Some(request) = form_request(address, form) else { return };
        // SAFETY: Tauri's live WKWebView on the main thread, with a live NSMutableURLRequest.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let _: *mut AnyObject = msg_send![webview, loadRequest: &*request];
        }
    }

    pub(super) fn form_request(address: &str, form: &str) -> Option<Retained<AnyObject>> {
        let (address, post) = (NSString::from_str(address), NSString::from_str("POST"));
        let (kind, field) = (
            NSString::from_str("application/x-www-form-urlencoded"),
            NSString::from_str("Content-Type"),
        );
        // SAFETY: class methods on live classes, with strings Rust made; NSData copies the bytes.
        unsafe {
            let url: Option<Retained<AnyObject>> = msg_send![class!(NSURL), URLWithString: &*address];
            let request: Retained<AnyObject> = msg_send![class!(NSMutableURLRequest), requestWithURL: &*url?];
            let body: Retained<AnyObject> = msg_send![class!(NSData), dataWithBytes: form.as_ptr().cast::<c_void>(), length: form.len()];
            let _: () = msg_send![&*request, setHTTPMethod: &*post];
            let _: () = msg_send![&*request, setValue: &*kind, forHTTPHeaderField: &*field];
            let _: () = msg_send![&*request, setHTTPBody: &*body];
            Some(request)
        }
    }

    /// Whether the web view is loading a page, or about to.
    pub fn loading(webview: *mut c_void) -> bool {
        // SAFETY: Tauri's live WKWebView on the main thread.
        let loading: Bool = unsafe { msg_send![&*(webview as *mut AnyObject), isLoading] };
        loading.as_bool()
    }

    /// Makes a tab's window one that is never seen, though its page is drawn like any other: animations run, pictures and
    /// clicks work. WebKit stops drawing in a window that isn't ordered in, and in one it can tell nobody sees. So this one is
    /// ordered in (`draw`), at the back and fully transparent, and WebKit doesn't look whether it's covered
    /// (`_setWindowOcclusion…` is WebKit's own and may go; the page then only draws when a picture is taken). `scripts/check-agent-page-webkit.swift`
    /// shows both in real WebKit.
    pub fn unseen(window: *mut c_void, webview: *mut c_void) {
        // SAFETY: Tauri's live NSWindow and WKWebView on the main thread; the private setter takes a BOOL and is only
        // called where WebKit has it.
        unsafe {
            let (window, webview) = (&*(window as *mut AnyObject), &*(webview as *mut AnyObject));
            let can: Bool = msg_send![webview, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
            if can.as_bool() {
                let _: () = msg_send![webview, _setWindowOcclusionDetectionEnabled: Bool::NO];
            }
            let _: () = msg_send![window, setAlphaValue: 0.0_f64];
            let _: () = msg_send![window, setIgnoresMouseEvents: Bool::YES];
            let _: () = msg_send![window, setExcludedFromWindowsMenu: Bool::YES];
            let _: () = msg_send![window, setCanHide: Bool::NO];
            let _: () = msg_send![window, setTabbingMode: NEVER_A_TAB];
            let _: () = msg_send![window, setCollectionBehavior: STAYS_OUT];
        }
    }

    /// How large the window's inside is, whichever window its page is drawn in.
    pub fn content_size(window: *mut c_void) -> (f64, f64) {
        // SAFETY: Tauri's live NSWindow on the main thread.
        unsafe {
            let window = &*(window as *mut AnyObject);
            let frame: NSRect = msg_send![window, frame];
            let inside: NSRect = msg_send![window, contentRectForFrameRect: frame];
            (inside.size.width, inside.size.height)
        }
    }

    /// Orders an unseen window in, behind every other, or out. Neither brings the app forward.
    pub fn draw(window: *mut c_void, draw: bool) {
        // SAFETY: Tauri's live NSWindow on the main thread.
        unsafe {
            let window = &*(window as *mut AnyObject);
            let nobody = std::ptr::null::<AnyObject>();
            if draw {
                let _: () = msg_send![window, orderBack: nobody];
            } else {
                let _: () = msg_send![window, orderOut: nobody];
            }
        }
    }

    /// The person wants to see it: an ordinary window again.
    pub fn seen(window: *mut c_void) {
        // SAFETY: Tauri's live NSWindow on the main thread.
        unsafe {
            let window = &*(window as *mut AnyObject);
            let _: () = msg_send![window, setAlphaValue: 1.0_f64];
            let _: () = msg_send![window, setIgnoresMouseEvents: Bool::NO];
            let _: () = msg_send![window, setExcludedFromWindowsMenu: Bool::NO];
            let _: () = msg_send![window, setCanHide: Bool::YES];
            let _: () = msg_send![window, setTabbingMode: 0_isize];
            let _: () = msg_send![window, setCollectionBehavior: FULL_SCREEN];
        }
    }

    pub fn history(webview: *mut c_void) -> (bool, bool) {
        // SAFETY: Tauri's live WKWebView on the main thread.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let back: Bool = msg_send![webview, canGoBack];
            let forward: Bool = msg_send![webview, canGoForward];
            (back.as_bool(), forward.as_bool())
        }
    }

    pub fn add_tab(existing: *mut c_void, added: *mut c_void) {
        // SAFETY: two live NSWindows Tauri made, on the main thread.
        unsafe {
            let existing = &*(existing as *mut AnyObject);
            let added = &*(added as *mut AnyObject);
            let _: () = msg_send![existing, addTabbedWindow: added, ordered: ABOVE];
        }
    }

    /// What the tab shows, at most `SCREENSHOT_WIDTH` points wide, as a JPEG within `SCREENSHOT_BYTES` (a second,
    /// smaller try at lower quality), with its pixel size.
    pub fn viewport_jpeg(webview: *mut c_void, done: impl FnOnce(Option<(Vec<u8>, u64, u64)>) + 'static) {
        let done = Mutex::new(Some(done));
        let handler = RcBlock::new(move |image: *mut AnyObject, _error: *mut NSError| {
            let Some(done) = done.lock().unwrap().take() else { return };
            // SAFETY: WebKit passes a live NSImage (or nil) for the handler's duration.
            done(unsafe { image.as_ref().and_then(|image| jpeg(image)) });
        });
        // SAFETY: Tauri's live WKWebView on the main thread; WebKit copies the handler and keeps the configuration.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let bounds: NSRect = msg_send![webview, bounds];
            // The page's own width, also where the main window draws it smaller.
            let zoom: f64 = msg_send![webview, pageZoom];
            let wide = if zoom > 0.0 { bounds.size.width / zoom } else { bounds.size.width };
            let configuration: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
            let width: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithDouble: wide.round().min(SCREENSHOT_WIDTH)];
            let _: () = msg_send![&*configuration, setSnapshotWidth: &*width];
            let _: () = msg_send![&*configuration, setAfterScreenUpdates: Bool::YES];
            let _: () = msg_send![webview, takeSnapshotWithConfiguration: &*configuration, completionHandler: &*handler];
        }
    }

    unsafe fn jpeg(image: &AnyObject) -> Option<(Vec<u8>, u64, u64)> {
        let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
        let rep: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
        let rep = rep?;
        let width: isize = msg_send![&*rep, pixelsWide];
        let height: isize = msg_send![&*rep, pixelsHigh];
        for quality in [0.6, 0.35] {
            let key = NSString::from_str("NSImageCompressionFactor");
            let factor: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithDouble: quality];
            let properties: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionaryWithObject: &*factor, forKey: &*key];
            let data: Option<Retained<AnyObject>> = msg_send![&*rep, representationUsingType: JPEG, properties: &*properties];
            let Some(data) = data else { continue };
            let length: usize = msg_send![&*data, length];
            let bytes: *const u8 = msg_send![&*data, bytes];
            if !bytes.is_null() && length > 0 && length <= SCREENSHOT_BYTES {
                return Some((
                    std::slice::from_raw_parts(bytes, length).to_vec(),
                    width.max(0) as u64,
                    height.max(0) as u64,
                ));
            }
        }
        None
    }

    /// Deletes the store a lane's own profile used. `done(true)` once WebKit removed it (or there was none).
    pub fn forget(thread: Uuid, done: impl FnOnce(bool) + 'static) {
        let done = Mutex::new(Some(done));
        let Some(store) = AnyClass::get(c"WKWebsiteDataStore") else {
            if let Some(done) = done.lock().unwrap().take() {
                done(false);
            }
            return;
        };
        // SAFETY: a class method check on a live class.
        let can: Bool = unsafe { msg_send![store, respondsToSelector: sel!(removeDataStoreForIdentifier:completionHandler:)] };
        if !can.as_bool() {
            if let Some(done) = done.lock().unwrap().take() {
                done(false);
            }
            return;
        }
        let handler = RcBlock::new(move |error: *mut NSError| {
            if let Some(done) = done.lock().unwrap().take() {
                done(error.is_null());
            }
        });
        // SAFETY: an NSUUID made from Rust's string and a class method on a live class, on the main thread.
        unsafe {
            let text = NSString::from_str(&thread.as_hyphenated().to_string().to_uppercase());
            let allocated: Allocated<AnyObject> = msg_send![class!(NSUUID), alloc];
            let uuid: Option<Retained<AnyObject>> = msg_send![allocated, initWithUUIDString: &*text];
            let Some(uuid) = uuid else { return };
            let _: () = msg_send![store, removeDataStoreForIdentifier: &*uuid, completionHandler: &*handler];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_name_one_lane_and_tab_in_one_exact_form() {
        let thread = Uuid::parse_str("6F1C8A2E-1D2B-4C3D-8E4F-5A6B7C8D9E0F").unwrap();
        assert_eq!(label(thread, 7), "browser-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f-7");
        assert_eq!(tab_of(&label(thread, 7)), Some((thread, 7)));
        for other in [
            "main",
            "browser-",
            "browser-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f",
            "browser-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f-",
            "browser-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f-07",
            "browser-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f-x",
            "browser-6F1C8A2E-1D2B-4C3D-8E4F-5A6B7C8D9E0F-7",
            "preview-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f",
            "xbrowser-6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f-7",
        ] {
            assert_eq!(tab_of(other), None, "{other}");
        }
        // A tab window is never a preview window, and the reverse.
        assert_eq!(preview_window::thread_of(&label(thread, 7)), None);
        assert_eq!(tab_of(&preview_window::label(thread)), None);
    }

    /// The ticket goes in the body, never in the address.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_posted_form_is_the_requests_body_and_not_its_address() {
        use objc2::runtime::AnyObject;
        use objc2::{msg_send, rc::Retained};
        use objc2_foundation::NSString;
        let request = macos::form_request("https://sb-1.preview.example/__vixentio/enter", "ticket=vxg1.abc").unwrap();
        // SAFETY: getters of a live NSMutableURLRequest.
        let (method, kind, address, length) = unsafe {
            let method: Retained<NSString> = msg_send![&*request, HTTPMethod];
            let kind: Retained<NSString> = msg_send![&*request, valueForHTTPHeaderField: &*NSString::from_str("Content-Type")];
            let url: Retained<AnyObject> = msg_send![&*request, URL];
            let address: Retained<NSString> = msg_send![&*url, absoluteString];
            let body: Retained<AnyObject> = msg_send![&*request, HTTPBody];
            let length: usize = msg_send![&*body, length];
            (method, kind, address, length)
        };
        assert_eq!(method.to_string(), "POST");
        assert_eq!(kind.to_string(), "application/x-www-form-urlencoded");
        assert_eq!(address.to_string(), "https://sb-1.preview.example/__vixentio/enter");
        assert_eq!(length, "ticket=vxg1.abc".len());
    }

    /// The window never gets a live preview's address or title, also while an older one of the same run is closing.
    #[test]
    fn a_live_previews_address_never_reaches_the_window() {
        let browsers = Browsers::default();
        let (run, first, second, other) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        assert_eq!(browsers.start_preview(run, first), None);
        for lane in [first, second, other] {
            browsers.add_tab(lane, 1, "https://sb-1.preview.example/", false).unwrap();
            browsers.set_title(lane, 1, "Secret plans");
        }
        assert_eq!(browsers.start_preview(run, second), Some(first));
        for lane in [first, second] {
            let view = serde_json::to_string(&browsers.view(lane)).unwrap();
            assert!(!view.contains("preview.example") && !view.contains("Secret"), "{view}");
            assert_eq!(browsers.view(lane).tabs.len(), 1);
        }
        assert_eq!(browsers.view(other).tabs[0].title, "Secret plans");
        browsers.forget_preview(first);
        assert_eq!(browsers.preview_lanes(), [second]);
    }

    #[test]
    fn a_lane_has_at_most_eight_tabs_and_closing_one_picks_another() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        for id in 1..=MAX_TABS as u64 {
            browsers.add_tab(thread, id, "http://127.0.0.1:41000/", false).unwrap();
        }
        assert_eq!(
            browsers.add_tab(thread, 99, "http://127.0.0.1:41000/", false).unwrap_err().reason,
            "browserTooManyTabs"
        );
        assert_eq!(browsers.view(thread).active, Some(8));
        browsers.set_active(thread, 3);
        browsers.set_active(thread, 42);
        assert_eq!(browsers.view(thread).active, Some(3));
        browsers.tab_closed(thread, 3);
        assert_eq!(browsers.view(thread).active, Some(8));
        assert_eq!(browsers.view(thread).tabs.len(), MAX_TABS - 1);
        // Another lane's tabs are its own.
        assert!(browsers.view(Uuid::new_v4()).tabs.is_empty());
        assert!(!browsers.has_tab(Uuid::new_v4(), 8));
    }

    #[test]
    fn the_agent_drives_with_its_origins_until_stop_or_quiet() {
        let browsers = Arc::new(Browsers::default());
        let thread = Uuid::new_v4();
        assert_eq!(browsers.agent_origins(thread), None, "nobody drives a lane's browser at first");
        let listed = Origins::Listed(["https://example.com".to_string()].into());
        browsers.agent_acts(thread, listed.clone(), "Clicked e3".into()).unwrap();
        assert_eq!(browsers.agent_origins(thread), Some(listed.clone()));
        let view = browsers.view(thread);
        assert!(view.agent.using && !view.stopped);
        assert_eq!(view.agent.action.as_deref(), Some("Clicked e3"));
        // Quiet for longer than AGENT_FOR: the person's own browsing goes anywhere again.
        browsers.lane(thread, |lane| {
            lane.agent.as_mut().unwrap().at = Instant::now().checked_sub(AGENT_FOR + Duration::from_secs(1)).unwrap()
        });
        assert_eq!(browsers.agent_origins(thread), None);
        assert!(!browsers.view(thread).agent.using);
        // Stop: control ends, a waiting call hears it, and later calls are refused until the person allows it again.
        browsers.agent_acts(thread, listed.clone(), "Read the page".into()).unwrap();
        let stop = browsers.lane(thread, |lane| lane.stop.clone());
        let heard = stop.notified();
        tokio::pin!(heard);
        heard.as_mut().enable();
        browsers.stop(thread);
        assert!(futures_util::FutureExt::now_or_never(heard).is_some());
        assert_eq!(browsers.agent_origins(thread), None);
        assert!(browsers.view(thread).stopped);
        assert_eq!(
            browsers.agent_acts(thread, listed.clone(), "x".into()).err().unwrap().reason,
            "browserStopped"
        );
        browsers.allow(thread);
        assert!(browsers.agent_acts(thread, listed, "x".into()).is_ok());
    }

    /// A call longer than `AGENT_FOR` (a server start may take 135 s) keeps the lane driven to its end, and the quiet
    /// time starts there.
    #[test]
    fn the_agent_drives_for_as_long_as_its_call_runs() {
        let browsers = Arc::new(Browsers::default());
        let thread = Uuid::new_v4();
        let ago = |by: Duration| {
            browsers.lane(thread, |lane| {
                lane.agent.as_mut().unwrap().at = Instant::now().checked_sub(by).unwrap()
            });
        };
        let only = Origins::parse(Some(&json!([]))).unwrap();
        let call = browsers.agent_acts(thread, only.clone(), "Started the dev server".into()).unwrap();
        ago(Duration::from_secs(134));
        assert_eq!(
            browsers.agent_origins(thread),
            Some(only),
            "its origins still hold for what it opens"
        );
        assert!(browsers.view(thread).agent.using, "and the person still has Stop");
        drop(call);
        assert!(browsers.view(thread).agent.using, "the 90 seconds start when the call ends");
        ago(AGENT_FOR + Duration::from_secs(1));
        assert!(!browsers.view(thread).agent.using);
        // Stop during a call ends the control at once, and the call's end doesn't bring it back.
        let call = browsers.agent_acts(thread, Origins::Any, "Started the dev server".into()).unwrap();
        browsers.stop(thread);
        assert!(!browsers.view(thread).agent.using);
        drop(call);
        browsers.allow(thread);
        assert!(!browsers.view(thread).agent.using);
        assert_eq!(browsers.agent_origins(thread), None);
    }

    #[test]
    fn an_agent_reads_its_tabs_and_closes_only_its_own() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, "https://mail.example.com/inbox?q=1", false).unwrap();
        browsers.set_title(thread, 1, "Inbox (3)");
        browsers.add_tab(thread, 2, "http://127.0.0.1:41000/form", true).unwrap();
        browsers.set_title(thread, 2, "Sign up");
        browsers.set_agent_tab(thread, 2);
        let only = Origins::parse(Some(&json!([]))).unwrap();
        assert_eq!(
            browsers.agent_tabs(thread, &[], &only),
            json!([
                { "tab": 1, "url": "https://mail.example.com", "title": "", "current": false },
                { "tab": 2, "url": "http://127.0.0.1:41000/form", "title": "Sign up", "current": true },
            ]),
            "a page the agent may not reach shows only its origin"
        );
        let any = Origins::parse(Some(&json!("any"))).unwrap();
        assert_eq!(browsers.agent_tabs(thread, &[], &any)[0]["title"], "Inbox (3)");
        assert_eq!(browsers.agent_may_close(thread, 1).unwrap_err().reason, "browserRefused");
        assert!(browsers.agent_may_close(thread, 2).is_ok());
        assert_eq!(browsers.agent_may_close(thread, 9).unwrap_err().reason, "browserNoPage");
    }

    #[test]
    fn a_refused_origin_is_reported_once_with_the_next_answer() {
        let browsers = Arc::new(Browsers::default());
        let thread = Uuid::new_v4();
        browsers.note_blocked(thread, "https://other.example".into());
        let mut answer = json!({});
        answer_blocked(&browsers, thread, &mut answer);
        assert_eq!(answer["blocked"], "https://other.example");
        assert!(answer["note"].as_str().unwrap().contains("vixentio_web_navigate"));
        let mut again = json!({});
        answer_blocked(&browsers, thread, &mut again);
        assert_eq!(again, json!({}));
        // A new call starts clean.
        browsers.note_blocked(thread, "https://other.example".into());
        browsers.agent_acts(thread, Origins::Any, "Went back".into()).unwrap();
        assert_eq!(browsers.take_blocked(thread), None);
    }

    /// After its own tab closes, an agent has none: never the person's active tab (their mail, say).
    #[test]
    fn the_agents_tab_is_its_own_never_the_persons() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        assert_eq!(browsers.agent_tab(thread), None);
        browsers.add_tab(thread, 1, "http://127.0.0.1:41000/", true).unwrap();
        browsers.add_tab(thread, 2, "https://example.com/", false).unwrap();
        assert_eq!(browsers.agent_tab(thread), None, "the person's active tab isn't the agent's");
        browsers.set_agent_tab(thread, 1);
        browsers.set_active(thread, 2);
        assert_eq!(browsers.agent_tab(thread), Some(1));
        browsers.tab_closed(thread, 1);
        assert_eq!(browsers.view(thread).active, Some(2));
        assert_eq!(browsers.agent_tab(thread), None, "closed, then snapshot: nothing to read");
    }

    /// A tab as `AgentTab` sees it: the address its window gives, the document its scripts really run in, and where the
    /// person takes it while a script runs.
    struct FakePage {
        address: Mutex<Url>,
        document: Mutex<Url>,
        then: Option<Url>,
        ran: Mutex<Vec<String>>,
    }

    impl FakePage {
        fn at(address: &str, document: &str, then: Option<&str>) -> Self {
            let url = |text: &str| Url::parse(text).unwrap();
            FakePage {
                address: Mutex::new(url(address)),
                document: Mutex::new(url(document)),
                then: then.map(url),
                ran: Mutex::default(),
            }
        }
    }

    impl Page for FakePage {
        fn address(&self) -> Option<Url> {
            Some(self.address.lock().unwrap().clone())
        }

        /// As the two scripts do: nothing happens in a document that isn't the checked one.
        async fn run(&self, world: World, _: &'static str, arguments: Vec<(&'static str, String)>) -> Result<Option<String>, Failure> {
            let given = |name: &str| {
                arguments
                    .iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| value.clone())
                    .unwrap_or_default()
            };
            if given("origin") != self.document.lock().unwrap().origin().ascii_serialization() {
                let moved = if world == World::Own { "{\"error\":\"moved\"}" } else { "moved" };
                return Ok(Some(moved.into()));
            }
            self.ran.lock().unwrap().push(given("op"));
            if let Some(then) = &self.then {
                *self.address.lock().unwrap() = then.clone();
            }
            Ok(Some("{\"ok\":true,\"entries\":[],\"next\":0,\"dropped\":0}".into()))
        }
    }

    const APP: &str = "http://127.0.0.1:41000/";
    const MAIL: &str = "https://mail.example.com/inbox?q=secret";

    /// The person can go anywhere in the agent's tab: whatever the agent then asks for reaches nothing there, whether they
    /// went before its call, between the check and the script, or while the script ran.
    #[tokio::test]
    async fn an_agent_never_reads_or_acts_on_a_page_the_person_went_to() {
        let only = Origins::parse(Some(&json!([]))).unwrap();
        let tab = |page: FakePage| AgentTab {
            id: 1,
            page,
            own: &[],
            origins: &only,
        };
        let private = |failure: Failure| {
            assert_eq!(failure.reason, "browserNotAllowed");
            assert!(
                !failure.message.contains("mail") && !failure.message.contains("secret"),
                "{}",
                failure.message
            );
        };
        // They went there before the call.
        let there = tab(FakePage::at(MAIL, MAIL, None));
        assert!(there.is_the_persons());
        for op in ["snapshot", "click", "type", "press", "clear", "hasText"] {
            private(there.act(op, &[]).await.unwrap_err());
        }
        private(there.console(0, &[]).await.unwrap_err());
        assert!(there.page.ran.lock().unwrap().is_empty());
        // A redirect after the check: the window still says the agent's page, the script finds another.
        let moved = tab(FakePage::at(APP, MAIL, None));
        for op in ["snapshot", "click", "type"] {
            assert_eq!(moved.act(op, &[]).await.unwrap_err().reason, "browserNoPage");
        }
        assert_eq!(moved.console(0, &[]).await.unwrap_err().reason, "browserNoPage");
        assert!(moved.page.ran.lock().unwrap().is_empty());
        // They went while it was read: what was read isn't answered.
        private(tab(FakePage::at(APP, APP, Some(MAIL))).read("snapshot", &[]).await.unwrap_err());
        private(tab(FakePage::at(APP, APP, Some(MAIL))).console(0, &[]).await.unwrap_err());
        // Its own page works, and so does the same page once the person allowed its site (or in Bypass Permissions).
        let own = tab(FakePage::at(APP, APP, None));
        assert!(own.read("snapshot", &[]).await.is_ok() && own.console(0, &[]).await.is_ok() && !own.is_the_persons());
        let any = Origins::Any;
        let allowed = AgentTab {
            id: 1,
            page: FakePage::at(MAIL, MAIL, None),
            own: &[],
            origins: &any,
        };
        assert!(allowed.read("snapshot", &[]).await.is_ok());
    }

    #[test]
    fn an_answer_about_a_page_the_person_went_to_names_only_its_origin() {
        let browsers = Browsers::default();
        let call =
            policy::parse_call(&json!({ "thread": Uuid::new_v4(), "tool": "click", "arguments": { "ref": "e1" }, "origins": [] })).unwrap();
        browsers.add_tab(call.thread, 1, APP, true).unwrap();
        browsers.set_title(call.thread, 1, "Acme");
        assert_eq!(
            page_answer(&browsers, &call, &[], 1),
            json!({ "tab": 1, "url": APP, "title": "Acme" })
        );
        browsers.page_started(call.thread, 1, &Url::parse(MAIL).unwrap());
        browsers.set_title(call.thread, 1, "Inbox (3)");
        let private = json!({ "tab": 1, "url": "https://mail.example.com", "title": "" });
        assert_eq!(page_answer(&browsers, &call, &[], 1), private);
        // Back on the agent's page, the last page's title is gone with it.
        browsers.page_started(call.thread, 1, &Url::parse(APP).unwrap());
        assert_eq!(page_answer(&browsers, &call, &[], 1), json!({ "tab": 1, "url": APP, "title": "" }));
        // A tab the person opened meanwhile isn't offered as one the agent's click opened.
        let known = browsers.tab_ids(call.thread);
        browsers.add_tab(call.thread, 2, MAIL, false).unwrap();
        assert_eq!(browsers.opened_for_agent(call.thread, &known), None);
        browsers.add_tab(call.thread, 3, APP, true).unwrap();
        assert_eq!(browsers.opened_for_agent(call.thread, &known), Some(3));
    }

    #[test]
    fn loads_titles_and_history_are_kept_per_tab() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, "http://127.0.0.1:41000/", false).unwrap();
        let mut loads = browsers.loads(thread, 1).unwrap();
        browsers.page_started(thread, 1, &Url::parse("http://127.0.0.1:41000/next").unwrap());
        assert!(browsers.loading(thread, 1));
        browsers.page_finished(thread, 1, &Url::parse("http://127.0.0.1:41000/next").unwrap());
        assert!(loads.has_changed().unwrap());
        assert_eq!(*loads.borrow_and_update(), 1);
        browsers.set_title(thread, 1, "Next\u{202E} page\n");
        browsers.set_history(thread, 1, true, false);
        // A step the page made itself loads nothing: the address and Back follow it, on this site only.
        let at = |browsers: &Browsers| browsers.view(thread).tabs[0].url.clone();
        let url = |url: &str| Url::parse(url).unwrap();
        assert!(browsers.stepped(thread, 1, Some(&url("http://127.0.0.1:41000/budget")), true, true));
        assert!(
            !browsers.stepped(thread, 1, Some(&url("http://127.0.0.1:41000/budget")), true, true),
            "no news"
        );
        assert_eq!(at(&browsers), "http://127.0.0.1:41000/budget");
        assert!(browsers.stepped(thread, 1, Some(&url("https://elsewhere.example/")), true, false));
        assert_eq!(at(&browsers), "http://127.0.0.1:41000/budget", "a load says where it went itself");
        assert!(browsers.stepped(thread, 1, Some(&url("http://127.0.0.1:41000/next")), true, false));
        assert!(!browsers.stepped(thread, 9, None, true, true));
        assert_eq!(*loads.borrow_and_update(), 1, "none of it was a load");
        assert_eq!(browsers.view(thread).tabs[0].width, 1200);
        assert!(browsers.set_width(thread, 1, 390));
        assert!(!browsers.set_width(thread, 1, 390), "the same width again is no news");
        assert!(!browsers.set_width(thread, 9, 390));
        let view = browsers.view(thread);
        assert_eq!(
            view.tabs,
            [TabView {
                id: 1,
                url: "http://127.0.0.1:41000/next".into(),
                title: "Next page".into(),
                loading: false,
                can_back: true,
                can_forward: false,
                width: 390,
                started: true,
                failed: false,
                window: false
            }]
        );
        let sent = serde_json::to_value(&view).unwrap();
        assert_eq!(sent["tabs"][0]["canBack"], true);
        assert_eq!(sent["agent"], json!({"using": false, "action": null, "at": null}));
    }

    /// The code above the tests, without its comments.
    fn code() -> String {
        let source = include_str!("browser.rs");
        let code = &source[..source.find(concat!("#[cfg(test)]\n", "mod tests")).unwrap()];
        code.lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// One function of it.
    fn function<'a>(code: &'a str, start: &str) -> &'a str {
        let body = &code[code.find(start).unwrap_or_else(|| panic!("{start}"))..];
        &body[..body.find("\n}\n").unwrap()]
    }

    /// Whatever opens a page for an agent, no window shows and none takes the keyboard. The person's own page is in the
    /// Browser view they open it from too, never in a window over the app.
    #[test]
    fn a_page_gets_a_window_only_when_it_is_to_come_forward() {
        assert!(shows_window(false, false, true));
        for (inside, by_agent, focus) in [(false, false, false), (false, true, true), (true, false, true), (true, true, true)] {
            assert!(!shows_window(inside, by_agent, focus), "{inside} {by_agent} {focus}");
        }
        let code = code();
        let build = function(&code, "fn build_tab(");
        assert!(function(&code, "async fn browser_open(").contains("open_tab(&app, thread, url, false, false)"));
        assert!(build.contains("let shown = shows_window(inside, by_agent, focus);"));
        for word in [".focused(shown)", ".visible(shown)", ".focusable(shown || inside)"] {
            assert_eq!(build.matches(word).count(), 1, "{word}");
        }
        assert!(build.contains("background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)"));
        // Every page an agent's call opens is opened as one, and nothing it calls shows or focuses a window.
        assert_eq!(code.matches("open_tab(app, thread, url, false, true)").count(), 1);
        for name in ["async fn handle_call(", "async fn agent_go(", "async fn run("] {
            let body = function(&code, name);
            for word in [".show()", ".set_focus()", "show_window(", "unminimize"] {
                assert!(!body.contains(word), "{name} {word}");
            }
        }
    }

    /// A tab has a window to see only once the person asked for one, and says so.
    #[test]
    fn a_tab_says_whether_it_has_a_window() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, APP, true).unwrap();
        browsers.add_tab(thread, 2, APP, false).unwrap();
        browsers.set_window(thread, 2);
        assert_eq!(browsers.unseen(thread), [1]);
        assert!(browsers.has_window(thread, 2) && !browsers.has_window(thread, 1) && !browsers.has_window(thread, 9));
        let sent = serde_json::to_value(browsers.view(thread)).unwrap();
        assert_eq!(
            (&sent["tabs"][0]["window"], &sent["tabs"][1]["window"]),
            (&json!(false), &json!(true))
        );
        let again: Vec<_> = browsers
            .to_reopen(thread)
            .into_iter()
            .map(|(_, by_agent, window)| (by_agent, window))
            .collect();
        assert_eq!(again, [(true, false), (false, true)], "a window comes back as one");
        browsers.set_window(thread, 1);
        assert!(browsers.unseen(thread).is_empty());
    }

    /// While the person types in their page, the agent's stays behind it: their next key must not land in the app's window,
    /// where a letter can answer a question.
    #[test]
    fn an_agents_page_waits_behind_the_one_the_person_types_in() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, APP, false).unwrap();
        browsers.set_typing(thread, true);
        browsers.add_tab(thread, 2, APP, true).unwrap();
        browsers.set_agent_tab(thread, 2);
        assert_eq!((browsers.view(thread).active, browsers.agent_tab(thread)), (Some(1), Some(2)));
        browsers.add_tab(thread, 3, APP, false).unwrap();
        assert_eq!(browsers.view(thread).active, Some(3), "one they open is shown");
        browsers.set_typing(thread, false);
        browsers.set_agent_tab(thread, 2);
        assert_eq!(browsers.view(thread).active, Some(2));
        browsers.set_typing(thread, true);
        assert_eq!(
            browsers.agent_may_close(thread, 2).unwrap_err().reason,
            "browserRefused",
            "they type in it"
        );
        browsers.set_typing(thread, false);
        assert!(browsers.agent_may_close(thread, 2).is_ok());
        let code = code();
        let call = function(&code, "async fn handle_call(");
        let at = |word: &str| call.find(word).unwrap_or_else(|| panic!("{word}"));
        assert!(at("typing_in(app") < at("run(app, &browsers") && at("run(app, &browsers") < at("set_typing(call.thread, false)"));
    }

    /// The system's file panel stops the app, so it comes only for the person: from a page they can see, and never because of
    /// an agent's click there, also when the page takes a moment to ask.
    #[test]
    fn a_page_asks_for_files_only_for_the_person() {
        let browsers = Arc::new(Browsers::default());
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, APP, true).unwrap();
        browsers.add_tab(thread, 2, APP, false).unwrap();
        browsers.set_agent_tab(thread, 1);
        assert!(!browsers.may_choose(thread, 1, false), "nobody sees it");
        assert!(browsers.may_choose(thread, 1, true), "the person's click in the Browser view");
        assert!(!browsers.take_chooser(thread));
        let call = browsers.agent_acts(thread, Origins::Any, "Clicked e3".into()).unwrap();
        assert!(!browsers.may_choose(thread, 1, true) && browsers.take_chooser(thread));
        assert!(!browsers.take_chooser(thread), "said once");
        assert!(browsers.may_choose(thread, 2, true), "the person's own tab meanwhile");
        drop(call);
        assert!(!browsers.may_choose(thread, 1, true), "the page asks a moment after the click");
        browsers.lane(thread, |lane| {
            lane.agent.as_mut().unwrap().at = Instant::now().checked_sub(CLICK_COUNTS).unwrap()
        });
        assert!(browsers.may_choose(thread, 1, true));
        // Every page of the lane browser gets it.
        let code = code();
        assert!(function(&code, "fn build_tab(").contains("crate::browser_files::guard("));
    }

    /// The next open of an agent goes to the tab it had, not to a new one; the person's tab is never taken for it.
    #[test]
    fn an_agents_open_goes_to_its_own_tab_again() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        assert_eq!(browsers.agents_own_tab(thread), None);
        browsers.add_tab(thread, 1, APP, false).unwrap();
        browsers.set_agent_tab(thread, 1);
        assert_eq!(browsers.agents_own_tab(thread), None, "the person's, which it only used");
        browsers.add_tab(thread, 2, APP, true).unwrap();
        browsers.set_agent_tab(thread, 2);
        assert_eq!(browsers.agents_own_tab(thread), Some(2));
        browsers.tab_closed(thread, 2);
        assert_eq!(browsers.agents_own_tab(thread), None);
    }

    /// The lane's own address needs its server, however it's asked for, and the page opens only after it.
    #[test]
    fn the_lanes_own_address_needs_its_server_first() {
        let url = |text: &str| Url::parse(text).unwrap();
        for word in ["stopped", "stoppedByPerson", "starting", "failed"] {
            assert!(needs_start(&url(APP), Some((41000, word))), "{word}");
            assert!(needs_start(&url("http://localhost:41000/cart?x=1"), Some((41000, word))));
        }
        assert!(!needs_start(&url(APP), Some((41000, "running"))));
        assert!(!needs_start(&url(APP), None), "no dev server");
        for other in ["http://127.0.0.1:41001/", "https://127.0.0.1:41000/", "http://example.com:41000/"] {
            assert!(!needs_start(&url(other), Some((41000, "stopped"))), "{other}");
        }
        let code = code();
        let go = function(&code, "async fn agent_go(");
        let at = |word: &str| go.find(word).unwrap_or_else(|| panic!("{word}"));
        assert!(at("needs_start(") < at("started_server(") && at("started_server(") < at("navigate(app"));
        assert_eq!(
            go.matches("OwnServer::Start => {\n                    let (_, word, server) = started_server(")
                .count(),
            1
        );
        assert_eq!(go.matches("started_server(app").count(), 1, "nothing else starts one");
        assert!(at("navigate(app") < at("open_tab("));
        // Open with an address, open without one, and navigate.
        assert_eq!(code.matches("agent_go(app, browsers, call, own, url, ").count(), 3);
        // The engine waits 35 s for such a call.
        assert!(OWN_SERVER_WAIT + OWN_LOAD_WAIT < Duration::from_secs(30));
    }

    /// The engine never asked whether the server may start when it let an agent go to an address, so only an agent that
    /// is asked nothing starts one that way. The others hear which call does.
    #[test]
    fn going_to_an_address_starts_a_server_only_where_nothing_is_asked() {
        let listed = policy::Origins::Listed(Default::default());
        for word in ["stopped", "stoppedByPerson", "failed"] {
            assert_eq!(own_server(word, &listed), OwnServer::Tell, "{word}");
            let told = policy::dev_server(41000, word);
            assert_eq!(told["state"], "stopped");
        }
        assert!(policy::dev_server(41000, "stopped")["note"]
            .as_str()
            .unwrap()
            .contains("vixentio_web_open without an address starts it"));
        assert_eq!(own_server("starting", &listed), OwnServer::Wait, "it was decided on");
        assert_eq!(own_server("stopped", &policy::Origins::Any), OwnServer::Start);
    }

    /// A server the agent started itself is there though Vix Code started none.
    #[tokio::test]
    async fn an_app_that_answers_already_needs_no_second_server() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        assert!(answers(&url).await);
        drop(listener);
        assert!(!answers(&url).await);
    }

    /// Tauri says nothing of a page that couldn't be had. The wait for it ends when WebKit stops loading, not at its limit.
    #[tokio::test]
    async fn a_failed_load_is_known_at_once() {
        let browsers = Arc::new(Browsers::default());
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, APP, true).unwrap();
        let ask = || browsers.load_asked(thread, 1, Some(Url::parse(APP).unwrap())).unwrap();
        let wait = || {
            let (browsers, loads) = (browsers.clone(), browsers.loads(thread, 1).unwrap());
            tokio::spawn(async move { wait_load(&browsers, thread, 1, loads, LOAD_WAIT).await })
        };
        let soon = Duration::from_secs(2);
        let seen = ask();
        let waiting = wait();
        assert!(browsers.load_ended(thread, 1, seen, None));
        assert!(!tokio::time::timeout(soon, waiting).await.expect("it waited on").unwrap());
        let tab = browsers.view(thread).tabs.remove(0);
        assert!(tab.failed && !tab.loading && tab.url == APP);
        assert_eq!(browsers.failed_at(thread, 1).unwrap().as_str(), APP, "Reload tries it again");
        // The page came after all: that's no failure, and a late look at the old load says nothing about it.
        let seen = ask();
        let waiting = wait();
        browsers.page_started(thread, 1, &Url::parse(APP).unwrap());
        browsers.page_finished(thread, 1, &Url::parse(APP).unwrap());
        assert!(tokio::time::timeout(soon, waiting).await.expect("it waited on").unwrap());
        assert!(!browsers.load_ended(thread, 1, seen, None));
        assert!(!browsers.view(thread).tabs[0].failed && browsers.failed_at(thread, 1).is_none());
        // A step to a place on the same page loads nothing and is where the tab is.
        let place = Url::parse("http://127.0.0.1:41000/#prices").unwrap();
        let seen = ask();
        assert!(browsers.load_ended(thread, 1, seen, Some(&place)));
        assert!(browsers.loaded(thread, 1));
        assert_eq!(browsers.view(thread).tabs[0].url, place.as_str());
    }

    #[test]
    fn a_place_on_the_page_is_no_new_page() {
        let same = |from: &str, to: &str| same_document(&Url::parse(from).unwrap(), &Url::parse(to).unwrap());
        assert!(same(APP, "http://127.0.0.1:41000/#a") && same("http://127.0.0.1:41000/#a", "http://127.0.0.1:41000/#b"));
        assert!(!same(APP, APP) && !same("http://127.0.0.1:41000/#a", APP) && !same(APP, "http://127.0.0.1:41000/x#a"));
    }

    /// A finished app's page as `looked` sees it: what each look finds, the last one from then on.
    struct Looks(Mutex<Vec<&'static str>>, Vec<&'static str>);

    impl Page for Looks {
        fn address(&self) -> Option<Url> {
            Url::parse(APP).ok()
        }

        async fn run(&self, _: World, script: &'static str, _: Vec<(&'static str, String)>) -> Result<Option<String>, Failure> {
            if script != LOOK {
                let entries: Vec<Value> = (self.1.iter().enumerate())
                    .map(|(at, text)| json!({ "seq": at + 1, "level": "error", "text": text, "at": 1 }))
                    .collect();
                return Ok(Some(json!({ "entries": entries, "next": entries.len(), "dropped": 0 }).to_string()));
            }
            let mut looks = self.0.lock().unwrap();
            let look = if looks.len() > 1 { looks.remove(0) } else { looks[0] };
            Ok((!look.is_empty()).then(|| look.to_string()))
        }
    }

    /// A page that never stops loading (a long poll, a picture that doesn't come) is there all the same, for the look at a
    /// finished app and for the window. One nobody answered for isn't.
    #[tokio::test]
    async fn a_page_that_never_stops_loading_is_there_all_the_same() {
        let browsers = Arc::new(Browsers::default());
        let (thread, url) = (Uuid::new_v4(), Url::parse(APP).unwrap());
        browsers.add_tab(thread, 1, APP, true).unwrap();
        let there = |wait: u64| {
            let (browsers, until) = (browsers.clone(), Instant::now() + Duration::from_millis(wait));
            tokio::spawn(async move { page_there(&browsers, thread, 1, Duration::from_millis(50), until).await })
        };
        let soon = Duration::from_secs(2);
        assert!(!there(100).await.unwrap(), "nothing came");
        let waiting = there(60_000);
        browsers.page_started(thread, 1, &url);
        assert!(tokio::time::timeout(soon, waiting).await.expect("it waited on").unwrap());
        let tab = browsers.view(thread).tabs.remove(0);
        assert!(tab.loading && tab.started);
        assert_eq!(serde_json::to_value(&tab).unwrap()["started"], true);
        // The next one is another page: the last one's being there says nothing of it.
        let seen = browsers.load_asked(thread, 1, Some(url)).unwrap();
        assert!(!browsers.view(thread).tabs[0].started);
        let waiting = there(60_000);
        assert!(browsers.load_ended(thread, 1, seen, None));
        assert!(!tokio::time::timeout(soon, waiting).await.expect("it waited on").unwrap());
    }

    #[tokio::test]
    async fn a_look_at_a_finished_page_waits_until_it_stays_the_same() {
        let origin = "http://127.0.0.1:41000";
        let look = |looks: &[&'static str], errors: &[&'static str], wait: u64| {
            let page = Looks(Mutex::new(looks.to_vec()), errors.to_vec());
            async move { looked(&page, origin, Instant::now() + Duration::from_millis(wait)).await.unwrap() }
        };
        // It drew itself only after a while, and one look got no answer.
        let shown = look(&["blank", "blank", "", "shown"], &[], 60_000).await;
        assert_eq!((shown.opened, shown.blank, shown.errors.len()), (true, false, 0));
        // Empty with an error that says why: no need to wait for more.
        let started = Instant::now();
        let broken = look(&["blank"], &["x is not defined"], 60_000).await;
        assert_eq!((broken.blank, broken.errors), (true, vec!["x is not defined".to_string()]));
        assert!(started.elapsed() < Duration::from_secs(20));
        // Empty and silent: all of the time, and no longer.
        assert!(look(&["blank"], &[], 200).await.blank);
        // It sends whoever opens it to a sign-in page elsewhere.
        assert!(!look(&["moved"], &[], 60_000).await.blank);
    }

    /// A page that still draws itself has no width to speak of, and one that went elsewhere or never stops has none at all.
    #[tokio::test]
    async fn a_pages_width_counts_once_it_stays_the_same() {
        struct Widths(Mutex<Vec<&'static str>>);
        impl Page for Widths {
            fn address(&self) -> Option<Url> {
                Url::parse(APP).ok()
            }
            async fn run(&self, _: World, script: &'static str, arguments: Vec<(&'static str, String)>) -> Result<Option<String>, Failure> {
                assert!(script == PAGE && arguments[0].1 == "viewport");
                let mut all = self.0.lock().unwrap();
                Ok(Some(if all.len() > 1 { all.remove(0) } else { all[0] }.to_string()))
            }
        }
        let width = |answers: &[&'static str]| {
            let page = Widths(Mutex::new(answers.to_vec()));
            async move {
                let origins = Origins::Listed(Default::default());
                let tab = AgentTab {
                    id: 1,
                    page,
                    own: &[],
                    origins: &origins,
                };
                settled_width(&tab, Instant::now() + Duration::from_secs(60)).await
            }
        };
        let drawn = width(&[
            r#"{"width":390,"sideways":0}"#,
            r#"{"error":"moved"}"#,
            r#"{"width":390,"sideways":193}"#,
        ])
        .await
        .unwrap();
        assert_eq!((drawn.0.as_str(), drawn.1["sideways"].as_u64()), (APP, Some(193)));
        assert!(width(&[r#"{"error":"moved"}"#]).await.is_none());
    }

    /// The hidden look at a finished app is Vix Code's own: the window hears of no such lane or tab.
    #[test]
    fn a_look_at_a_finished_app_keeps_one_lane_of_its_own() {
        let browsers = Browsers::default();
        let app = Uuid::new_v4();
        let lane = browsers.check_lane(app);
        assert!(lane != app && lane == browsers.check_lane(app) && browsers.is_check(lane) && !browsers.is_check(app));
        assert_ne!(lane, browsers.check_lane(Uuid::new_v4()));
        let code = code();
        assert!(function(&code, "fn emit(").contains("if browsers.is_check(thread) {\n        return;"));
    }

    #[test]
    fn a_navigation_ends_a_pick_and_an_older_picks_answer_is_ignored() {
        let browsers = Browsers::default();
        let thread = Uuid::new_v4();
        browsers.add_tab(thread, 1, "http://127.0.0.1:41000/", false).unwrap();
        let (send, mut answer) = oneshot::channel();
        browsers.start_pick(thread, 1, 5, send).unwrap();
        let (busy, _) = oneshot::channel();
        assert_eq!(browsers.start_pick(thread, 1, 6, busy).unwrap_err().reason, "pickBusy");
        browsers.end_pick(thread, 1, 4, Answer::Nothing);
        assert!(answer.try_recv().is_err());
        browsers.page_started(thread, 1, &Url::parse("http://127.0.0.1:41000/x").unwrap());
        assert!(matches!(answer.try_recv(), Ok(Answer::Navigated)));
        let (send, mut answer) = oneshot::channel();
        browsers.start_pick(thread, 1, 7, send).unwrap();
        browsers.tab_closed(thread, 1);
        assert!(matches!(answer.try_recv(), Ok(Answer::Nothing)));
        assert_eq!(
            browsers.start_pick(thread, 1, 8, oneshot::channel().0).unwrap_err().reason,
            "browserNoPage"
        );
    }

    #[test]
    fn kept_profiles_are_saved_per_lane_and_read_back() {
        let folder = std::env::temp_dir().join(format!("vixcode-browser-{}", Uuid::new_v4()));
        let file = folder.join("Browser").join("profiles.json");
        let thread = Uuid::new_v4();
        let browsers = Browsers::new(file.clone());
        assert!(!browsers.keeps(thread));
        browsers.set_keep(thread, true).unwrap();
        assert!(Browsers::new(file.clone()).keeps(thread));
        assert!(Browsers::new(file.clone()).view(thread).keep);
        browsers.set_keep(thread, false).unwrap();
        assert!(!Browsers::new(file.clone()).keeps(thread));
        std::fs::write(&file, b"not json").unwrap();
        assert!(!Browsers::new(file).keeps(thread));
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn titles_say_when_an_agent_is_using_the_browser() {
        assert_eq!(native_title("Settings", false), "Settings");
        assert_eq!(native_title("", false), "Browser");
        assert_eq!(native_title("Settings", true), "Agent is using the browser · Settings");
    }

    #[test]
    fn the_pages_refusals_read_as_plain_sentences() {
        assert_eq!(page_refusal("secret").reason, "browserSecretField");
        assert!(page_refusal("secret").message.contains("never types"));
        assert_eq!(page_refusal("file").reason, "browserFileInput");
        assert_eq!(page_refusal("stale").reason, "browserStaleRef");
        assert!(page_refusal("useSelect").message.contains("vixentio_web_select"));
        for word in ["notSelect", "noOption", "disabled", "noDrop", "moved"] {
            assert_ne!(page_refusal(word), failed(), "{word}");
        }
        assert_eq!(page_refusal("anything else").reason, "browserFailed");
    }

    /// The agent's script is fixed text that reads and acts in the page but never reaches the app, the network or
    /// storage, never reads a password or payment field's value, and refuses to type into one.
    #[test]
    fn the_agents_script_never_reaches_beyond_the_page_or_into_secret_fields() {
        for word in [
            "__TAURI",
            "ipc",
            "invoke",
            "postMessage",
            "fetch(",
            "XMLHttpRequest",
            "window.open",
            "localStorage",
            "sessionStorage",
            "indexedDB",
            "cookie",
            "eval(",
            "Function(",
            "innerHTML",
            "outerHTML",
            "insertAdjacentHTML",
            "location",
            "import(",
        ] {
            assert!(!PAGE.contains(word), "{word}");
        }
        // The secret check comes before any typing, and covers passwords, cards and one-time codes.
        let typing = PAGE.find("case \"type\"").unwrap();
        let check = PAGE[typing..]
            .find("if (isSecret(element)) return answer({ error: \"secret\" })")
            .unwrap();
        let set = PAGE[typing..].find("setValue(element").unwrap();
        assert!(check < set);
        assert!(PAGE.contains(r#"element.type === "password""#));
        for word in ["card", "cvc", "cvv", "one.?time", "otp", "password|cc-|one-time-code"] {
            assert!(PAGE.contains(word), "{word}");
        }
        // A secret field's value is never read into a snapshot; file choosers are the person's.
        // A payment list (a card's expiry month) is a secret field too: its options aren't read and none is chosen.
        assert!(PAGE.contains("if (!secret) for (const line of optionLines(child))"));
        let choosing = PAGE.find("case \"select\"").unwrap();
        let refused = PAGE[choosing..]
            .find("if (isSecret(element)) return answer({ error: \"secret\" })")
            .unwrap();
        assert!(refused < PAGE[choosing..].find("choose(element").unwrap());
        assert!(PAGE.contains("if (secret) parts.push(\"[secret field: typing refused]\");\n        else if"));
        assert!(PAGE.contains(r#"element.type === "file") return answer({ error: "file" })"#));
        // Its overlay takes no pointer events, and it reads every argument by name, as Rust always passes them.
        assert!(PAGE.contains("pointerEvents: \"none\""));
        for name in [
            "op",
            "origin",
            "ref",
            "text",
            "submit",
            "key",
            "direction",
            "amount",
            "option",
            "to",
        ] {
            assert!(PAGE.contains(name), "{name}");
        }
    }

    /// Refs must survive between calls: a weak reference to an element's wrapper in Vix Code's content world can be
    /// collected between two calls, which made every click and typing by ref read as stale. They're held strongly,
    /// bounded, replaced by each snapshot and dropped on a new document or address, and every op that takes a ref
    /// reads it the same way.
    #[test]
    fn the_agents_refs_are_held_strongly_bounded_and_dropped_with_the_page() {
        assert!(!PAGE.contains("WeakRef"));
        assert!(!PAGE.contains("deref("));
        assert!(PAGE.contains("state.refs.set(ref, child);"));
        assert!(PAGE.contains("const MAX_REFS = 600;"));
        assert!(PAGE.contains("INTERACTIVE.has(role) && state.refs.size < MAX_REFS"));
        let snapshot = PAGE.find("function snapshot() {").unwrap();
        assert!(PAGE[snapshot..].starts_with("function snapshot() {\n  forgetRefs();"));
        assert!(PAGE.contains("if (!state.page || state.page.document !== document || state.page.key !== pageKey()) forgetRefs();"));
        // Every op that takes a ref resolves it through `target`, and only there are refs read.
        assert_eq!(PAGE.matches("state.refs.get(").count(), 1);
        for op in [
            "case \"click\"",
            "case \"type\"",
            "case \"scroll\"",
            "case \"select\"",
            "case \"hover\"",
            "case \"drag\"",
        ] {
            let at = PAGE.find(op).unwrap();
            assert!(PAGE[at..].contains("const element = target(ref);"), "{op}");
        }
    }

    /// The agent's script keeps its refs in its world's global between calls, so the world must be one object for the
    /// app's life: WebKit makes a new, empty world for a name whose last `WKContentWorld` was released. (Making a
    /// `WKContentWorld` off the main thread ends the test process, so this reads the code; the WebKit check is
    /// `scripts/check-lane-browser-webkit.swift`.)
    #[test]
    fn vix_codes_content_world_is_made_once_and_kept() {
        let source = include_str!("browser.rs");
        let code = &source[..source.find(concat!("#[cfg(test)]\n", "mod tests")).unwrap()];
        assert_eq!(code.matches("worldWithName: &*name]").count(), 1);
        assert!(code.contains(concat!("static OWN_WORLD: Retained<AnyObject> = ", "{")));
        assert!(code.contains(concat!("World::Own => ", "own_world(),")));
        assert!(code.contains("OWN_WORLD.with(Retained::clone)"));
    }

    #[test]
    fn the_console_recorder_only_records() {
        for word in [
            "__TAURI",
            "ipc",
            "invoke",
            "postMessage",
            "fetch(",
            "XMLHttpRequest",
            "localStorage",
            "cookie",
            "eval(",
            "Function(",
        ] {
            assert!(!RECORDER.contains(word), "{word}");
        }
        assert!(RECORDER.contains("const KEEP = 300;"));
        // Dialogs never wait for anyone.
        assert!(RECORDER.contains("window.confirm = ") && RECORDER.contains("return false;") && RECORDER.contains("return null;"));
        assert!(READER.contains("Number(after)"));
        // An agent's look is checked in the page itself first; every use of the agent's script goes through `AgentTab`.
        assert!(READER.starts_with("if (origin && new URL(document.URL).origin !== origin) return \"moved\";"));
        let source = include_str!("browser.rs");
        let code = &source[..source.find(concat!("#[cfg(test)]\n", "mod tests")).unwrap()];
        assert_eq!(code.matches(concat!("page_", "op(")).count(), 2);
    }
}
