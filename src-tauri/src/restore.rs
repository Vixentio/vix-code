//! Persist and restore (design § 10.5): the window's requests in `requests.json` beside `settings.json`, and the
//! engine's lanes again after a restart (engine protocol 1.8, `restoreV1`).
//!
//! The webview sends the requests it shows (the same plan, lanes and chat items it already rendered; no token or
//! credential ever lives there). Rust bounds them, trims old finished requests' chat items first, and writes the file
//! whole (owner-only, renamed into place) half a second after the last change, and at once when the app quits. A damaged
//! file is set aside, never fatal. On launch it reads them back, asks the engine which lanes it still has, and tells the
//! webview, lane by lane, what is live again, what isn't on this Mac any more and what goes back to the cloud.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::lane_history::History;

pub(crate) const VERSION: u64 = 1;
/// Requests kept; a save with more is refused (the previous file stays).
const MAX_REQUESTS: usize = 300;
/// More than a request has (`REQUEST_LANES`): one saved with a few too many still opens.
const MAX_LANES: usize = 48;
/// The whole file, and one chat item. An item over its bound is left out whole, so the bound is the engine's own line
/// (1 MiB): the longest message an agent can send (`AgentWords`, 100,000 characters) always comes back after a restart.
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_ITEM_BYTES: usize = 1024 * 1024;
/// Chat items kept per lane in this file (its request and its newest ones); old finished requests are trimmed to
/// `TRIMMED_ITEMS` first when the file grows too large. The items between go to the lane's history (lane_history.rs).
const MAX_ITEMS: usize = 400;
const TRIMMED_ITEMS: usize = 40;
/// Kept per lane when `TRIMMED_ITEMS` still don't fit (many lanes of long messages): first a few, then the request and
/// the newest item.
const FEWER_ITEMS: usize = 6;
const FEWEST_ITEMS: usize = 2;
/// When even those are too much, the longest texts are cut to these characters, one step after the other.
const SHORTENED: [usize; 3] = [20_000, 4_000, 500];
/// The line that says a lane's history took no more of its items.
const NOT_KEPT: &str = "not-kept";
/// The most items a lane's save may carry (the window holds a long run's whole conversation while it's open).
const MOST_SENT_ITEMS: usize = 100_000;
const DEBOUNCE: Duration = Duration::from_millis(500);
const QUICK: Option<Duration> = Some(Duration::from_secs(30));
const MAX_RESUME_CHARS: usize = 4_000;

fn storage() -> Failure {
    Failure::new("storage", "Vix Code couldn't save its requests.")
}

fn is_id(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.len() == 36 && Uuid::parse_str(s).is_ok() && s == s.to_lowercase())
}

/// The webview's snapshot, checked and bounded: an object with the version, requests (each with a UUID id and up to
/// 48 lanes with UUID thread ids), the layouts of known requests and the selected request. Items past the
/// file's bounds are dropped (a saved file is read this way).
pub(crate) fn prepare(snapshot: Value) -> Result<Value, Failure> {
    bound(check(snapshot)?, None)
}

/// Checked, with each lane's items as sent (within `MOST_SENT_ITEMS`).
fn check(snapshot: Value) -> Result<Value, Failure> {
    let invalid = || Failure::invalid("Those requests can't be saved.");
    let Value::Object(mut root) = snapshot else { return Err(invalid()) };
    if root.get("version").and_then(Value::as_u64) != Some(VERSION) {
        return Err(invalid());
    }
    let Some(Value::Array(mut requests)) = root.remove("requests") else {
        return Err(invalid());
    };
    if requests.len() > MAX_REQUESTS {
        return Err(Failure::new(
            "tooManyRequests",
            "Vix Code keeps up to 300 requests. Remove some, then try again.",
        ));
    }
    let mut ids = HashSet::new();
    for request in &mut requests {
        let Value::Object(fields) = request else { return Err(invalid()) };
        let id = fields
            .get("id")
            .filter(|id| is_id(id))
            .and_then(Value::as_str)
            .ok_or_else(invalid)?;
        if !ids.insert(id.to_owned()) {
            return Err(invalid());
        }
        let Some(Value::Array(lanes)) = fields.get_mut("lanes") else {
            return Err(invalid());
        };
        if lanes.len() > MAX_LANES {
            return Err(invalid());
        }
        for lane in lanes.iter_mut() {
            if !lane.get("threadId").is_some_and(is_id) {
                return Err(invalid());
            }
            if let Some(Value::Array(items)) = lane.pointer_mut("/thread/items") {
                items.retain(|item| serde_json::to_vec(item).map(|bytes| bytes.len() <= MAX_ITEM_BYTES).unwrap_or(false));
                keep_ends(items, MOST_SENT_ITEMS);
            }
            // How many earlier items the lane's history holds: a count, within its bound, or nothing.
            if let Some(Value::Object(thread)) = lane.get_mut("thread") {
                let earlier = thread.get("earlier").and_then(Value::as_u64);
                match earlier.filter(|n| *n > 0 && *n as usize <= crate::lane_history::MOST_ITEMS) {
                    Some(n) => thread.insert("earlier".into(), json!(n)),
                    None => thread.remove("earlier"),
                };
            }
            // Stop on its way doesn't survive a restart.
            if let Some(stopping) = lane.pointer_mut("/thread/stopping") {
                *stopping = json!(false);
            }
        }
    }
    let layouts = match root.remove("layouts") {
        Some(Value::Object(layouts)) => layouts
            .into_iter()
            .filter(|(id, layout)| ids.contains(id) && matches!(layout.as_str(), Some("split" | "grid")))
            .collect::<Map<_, _>>(),
        _ => Map::new(),
    };
    let selected = root.remove("selected").filter(|id| id.as_str().is_some_and(|id| ids.contains(id)));
    Ok(json!({
        "version": VERSION,
        "requests": requests,
        "layouts": layouts,
        "selected": selected.unwrap_or(Value::Null),
    }))
}

/// Within the file's bounds: each lane keeps its request and its newest `MAX_ITEMS` together, then the file fits
/// `MAX_BYTES` (`fit`). With a history, the items a lane no longer keeps here go there first, and the lane says how
/// many earlier ones it holds (`earlier`).
fn bound(mut snapshot: Value, history: Option<&History>) -> Result<Value, Failure> {
    if let Some(Value::Array(requests)) = snapshot.get_mut("requests") {
        for request in requests {
            if let Some(Value::Array(lanes)) = request.get_mut("lanes") {
                for lane in lanes {
                    spill(lane, MAX_ITEMS, history);
                }
            }
        }
    }
    fit(&mut snapshot, history)?;
    Ok(snapshot)
}

/// Keeps the first item (the request itself) and the newest `count - 1`.
fn keep_ends(items: &mut Vec<Value>, count: usize) -> Vec<Value> {
    if items.len() <= count.max(1) {
        return vec![];
    }
    items.drain(1..items.len() - (count.max(1) - 1)).collect()
}

/// A lane over `count` items keeps its request and its newest; the ones between go to its history, if there is one.
fn spill(lane: &mut Value, count: usize, history: Option<&History>) {
    let thread = lane["threadId"].as_str().and_then(|s| Uuid::parse_str(s).ok());
    let Some(Value::Array(items)) = lane.pointer_mut("/thread/items") else {
        return;
    };
    let with_note = items.len();
    items.retain(|item| item["id"] != NOT_KEPT);
    let mut noted = items.len() < with_note;
    let gone = keep_ends(items, count);
    let kept = history.zip(thread).filter(|_| !gone.is_empty()).map(|(history, thread)| {
        let held = history.append(thread, &gone);
        noted |= history.holds(thread, &gone) < gone.len();
        (held, history.holds(thread, items))
    });
    // A full history (lane_history.rs) takes no more: the thread says that some of it is missing, after its request.
    if noted {
        let text = "Some earlier messages of this agent weren't kept: its saved history is full.";
        items.insert(
            items.len().min(1),
            json!({ "kind": "notice", "id": NOT_KEPT, "tone": "info", "text": text }),
        );
    }
    let Some((held, shown)) = kept else { return };
    // The earlier items are the ones the history holds that this file doesn't show.
    let earlier = held.saturating_sub(shown);
    if let Some(Value::Object(fields)) = lane.get_mut("thread") {
        if earlier > 0 {
            fields.insert("earlier".into(), json!(earlier));
        } else {
            fields.remove("earlier");
        }
    }
}

/// Finished: cancelled or failed, published, or every started lane done (complete, failed or stopped).
fn finished(request: &Value) -> bool {
    if matches!(request["phase"].as_str(), Some("cancelled" | "failed"))
        || request.pointer("/publication/pullRequest").is_some_and(|v| !v.is_null())
    {
        return true;
    }
    let statuses: Vec<_> = request["lanes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|lane| lane.pointer("/thread/task/status").and_then(Value::as_str))
        .collect();
    !statuses.is_empty() && statuses.iter().all(|s| matches!(*s, "complete" | "failed" | "stopped"))
}

/// Within the file's bound, whatever the chat's size: a save that failed for it would lose everything said since the
/// last one. One step at a time, each for the old finished requests first: fewer items per lane (the newest stay; the
/// others go to its history), then shorter messages (each says so where it stops), then a lane's plan and the paths it
/// wrote (the engine has them), then every other long text.
fn fit(snapshot: &mut Value, history: Option<&History>) -> Result<(), Failure> {
    let size = |value: &Value| serde_json::to_vec(value).map(|b| b.len()).unwrap_or(usize::MAX);
    let mut total = size(snapshot);
    if total <= MAX_BYTES {
        return Ok(());
    }
    let mut order: Vec<(bool, i64, usize)> = snapshot["requests"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(index, request)| (!finished(request), request["updatedAt"].as_i64().unwrap_or(0), index))
        .collect();
    // Finished before unfinished, oldest first.
    order.sort();
    let steps = [TRIMMED_ITEMS, FEWER_ITEMS, FEWEST_ITEMS]
        .map(Step::Items)
        .into_iter()
        .chain(SHORTENED.map(Step::Messages))
        .chain([Step::Plans, Step::Texts]);
    for step in steps {
        for (_, _, index) in &order {
            let request = &mut snapshot["requests"][*index];
            let before = size(request);
            step.apply(request, history);
            total = total - before + size(request);
            if total <= MAX_BYTES {
                return Ok(());
            }
        }
    }
    // Only ids, names and counts are left: more of them than 300 requests of 48 lanes come to in practice.
    Err(Failure::new(
        "requestsTooLarge",
        "Vix Code's requests are too large to save. Remove some old requests.",
    ))
}

enum Step {
    Items(usize),
    Messages(usize),
    Plans,
    Texts,
}

impl Step {
    fn apply(&self, request: &mut Value, history: Option<&History>) {
        if let Step::Texts = self {
            return shorten(request, 500, " …");
        }
        for lane in request["lanes"].as_array_mut().into_iter().flatten() {
            match self {
                Step::Items(count) => spill(lane, *count, history),
                Step::Messages(limit) => {
                    if let Some(items) = lane.pointer_mut("/thread/items") {
                        shorten(
                            items,
                            *limit,
                            "\n\n… (Vix Code shortened this message to save it. The rest isn't kept.)",
                        );
                    }
                }
                _ => {
                    if let Some(plan) = lane.pointer_mut("/thread/task/plan") {
                        *plan = Value::Null;
                    }
                    if let Some(written) = lane.pointer_mut("/thread/written") {
                        *written = json!([]);
                    }
                }
            }
        }
    }
}

/// Cuts every text in `value` longer than `limit` characters, with `mark` where it stops.
fn shorten(value: &mut Value, limit: usize, mark: &str) {
    match value {
        Value::String(text) => {
            if let Some((end, _)) = text.char_indices().nth(limit) {
                text.truncate(end);
                text.push_str(mark);
            }
        }
        Value::Array(values) => values.iter_mut().for_each(|value| shorten(value, limit, mark)),
        Value::Object(fields) => fields.values_mut().for_each(|value| shorten(value, limit, mark)),
        _ => {}
    }
}

/// Written whole to a temporary file (owner-only) beside it and renamed over it.
pub(crate) fn write_atomically(file: &Path, data: &[u8]) -> Result<(), Failure> {
    use std::io::Write;
    let folder = file.parent().ok_or_else(storage)?;
    std::fs::create_dir_all(folder).map_err(|_| storage())?;
    let temporary = folder.join(format!(".requests-{}.json", Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options.open(&temporary).and_then(|mut out| {
        out.write_all(data)?;
        out.sync_all()
    });
    if written.is_err() || std::fs::rename(&temporary, file).is_err() {
        let _ = std::fs::remove_file(&temporary);
        return Err(storage());
    }
    Ok(())
}

pub(crate) struct Loaded {
    pub snapshot: Value,
    pub set_aside: bool,
    /// The file was last written as the app quit on purpose (`"quit": true` beside the snapshot's fields).
    pub quit: bool,
}

fn empty() -> Value {
    json!({ "version": VERSION, "requests": [], "layouts": {}, "selected": null })
}

/// The saved requests, or none. A file that isn't one Vix Code wrote is moved aside (`requests.damaged-<time>.json`).
pub(crate) fn load(file: &Path) -> Loaded {
    let Ok(metadata) = std::fs::metadata(file) else {
        return Loaded {
            snapshot: empty(),
            set_aside: false,
            quit: false,
        };
    };
    if metadata.len() as usize <= MAX_BYTES {
        if let Some((snapshot, quit)) = std::fs::read(file)
            .ok()
            .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
            .and_then(|v| {
                let quit = v.get("quit") == Some(&Value::Bool(true));
                prepare(v).ok().map(|snapshot| (snapshot, quit))
            })
        {
            return Loaded {
                snapshot,
                set_aside: false,
                quit,
            };
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let folder = file.parent().unwrap_or(Path::new("."));
    let mut aside = folder.join(format!("requests.damaged-{stamp}.json"));
    let mut suffix = 1;
    while aside.exists() {
        aside = folder.join(format!("requests.damaged-{stamp}-{suffix}.json"));
        suffix += 1;
    }
    if std::fs::rename(file, &aside).is_err() {
        let _ = std::fs::remove_file(file);
    }
    Loaded {
        snapshot: empty(),
        set_aside: true,
        quit: false,
    }
}

/// One lane as the file keeps it: its request's title and its request and newest items (the ones between are in its
/// history).
pub(crate) struct SavedLane {
    pub thread: Uuid,
    pub title: String,
    pub items: Vec<Value>,
}

/// The request store: the latest snapshot in memory, written half a second after the last change, and the lanes'
/// earlier items in `LaneHistory/` beside it.
pub struct Requests {
    file: PathBuf,
    pub(crate) history: History,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    pending: Option<Value>,
    scheduled: bool,
    /// The app is quitting on purpose: every write from now on carries the mark.
    quitting: bool,
    /// Whether the app last closed by quitting, read once at this launch's first load and answered the same way
    /// for the rest of the launch: the page can load more than once (WebKit reloads it after pausing a window that
    /// isn't on screen), and each load must hear the same thing.
    closed_by_quit: Option<bool>,
    /// This launch set a damaged file aside: the lanes' histories stay until a launch reads a good one.
    keep_histories: bool,
    /// The lanes the last written file named: their histories are kept, the others' removed.
    written_lanes: Option<HashSet<Uuid>>,
}

impl Requests {
    pub fn new(file: PathBuf) -> Arc<Self> {
        let history = History::new(file.parent().unwrap_or(Path::new(".")).join("LaneHistory"));
        Arc::new(Requests {
            file,
            history,
            inner: Mutex::default(),
        })
    }

    /// The saved requests. Whether the app last closed by quitting is read at the launch's first load, forgotten on
    /// disk at once (so a crash later doesn't read as a quit), and answered the same way until the app closes.
    pub(crate) fn load(&self) -> Loaded {
        let mut loaded = load(&self.file);
        let mut inner = self.inner.lock().unwrap();
        inner.keep_histories |= loaded.set_aside;
        match inner.closed_by_quit {
            Some(quit) => loaded.quit = quit,
            None => {
                inner.closed_by_quit = Some(loaded.quit);
                if loaded.quit && inner.pending.is_none() {
                    if let Ok(data) = serde_json::to_vec(&loaded.snapshot) {
                        let _ = write_atomically(&self.file, &data);
                    }
                }
            }
        }
        loaded
    }

    /// The snapshot as it is now: what waits to be written, else the file.
    fn latest(&self) -> Option<Value> {
        let pending = self.inner.lock().unwrap().pending.clone();
        pending.or_else(|| serde_json::from_slice(&std::fs::read(&self.file).ok()?).ok())
    }

    /// The saved lanes of `project`, without those of the request `asking` belongs to: what its agent may search
    /// (session_search.rs).
    pub(crate) fn lanes_beside(&self, project: Uuid, asking: Uuid) -> Vec<SavedLane> {
        let Some(mut snapshot) = self.latest() else { return vec![] };
        let (project, asking) = (project.to_string(), asking.to_string());
        let mut found = vec![];
        for request in snapshot["requests"].as_array_mut().into_iter().flatten() {
            let own = request["lanes"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|lane| lane["threadId"] == asking.as_str());
            if own || request["projectId"] != project.as_str() {
                continue;
            }
            let title = request["title"].as_str().unwrap_or_default().to_owned();
            for lane in request["lanes"].as_array_mut().into_iter().flatten() {
                let Some(thread) = lane["threadId"].as_str().and_then(|id| Uuid::parse_str(id).ok()) else {
                    continue;
                };
                found.push(SavedLane {
                    thread,
                    title: title.clone(),
                    items: match lane.pointer_mut("/thread/items").map(Value::take) {
                        Some(Value::Array(items)) => items,
                        _ => vec![],
                    },
                });
            }
        }
        found
    }

    /// The conversations of `project` on this computer go, with their lanes' histories: the lanes they had. A team's
    /// requests are the team's, whatever folder they work in.
    pub(crate) fn forget_project(&self, project: Uuid) -> Result<Vec<Uuid>, Failure> {
        let Some(mut snapshot) = self.latest() else { return Ok(vec![]) };
        let project = project.to_string();
        let Some(requests) = snapshot["requests"].as_array_mut() else {
            return Ok(vec![]);
        };
        let (mine, others): (Vec<Value>, Vec<Value>) = std::mem::take(requests)
            .into_iter()
            .partition(|request| request["projectId"] == project.as_str() && request["cloud"].is_null());
        if mine.is_empty() {
            return Ok(vec![]);
        }
        *requests = others;
        self.inner.lock().unwrap().pending = Some(snapshot);
        self.flush()?;
        Ok(lanes_of(&json!({ "requests": mine })).into_iter().collect())
    }

    /// The issue a saved request came from, as it was kept when the request was made.
    pub(crate) fn issue_of(&self, request: Uuid) -> Option<Value> {
        let snapshot = self.latest()?;
        let id = request.to_string();
        let saved = snapshot["requests"].as_array()?.iter().find(|saved| saved["id"] == id.as_str())?;
        saved.get("issue").filter(|issue| issue.is_object()).cloned()
    }

    /// Checks and bounds the snapshot now; writes it after the quiet period (one write for a burst of changes).
    pub(crate) fn save(self: &Arc<Self>, snapshot: Value) -> Result<(), Failure> {
        let prepared = bound(check(snapshot)?, Some(&self.history))?;
        let mut inner = self.inner.lock().unwrap();
        inner.pending = Some(prepared);
        if !inner.scheduled {
            inner.scheduled = true;
            let store = self.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(DEBOUNCE).await;
                store.inner.lock().unwrap().scheduled = false;
                let _ = store.flush();
            });
        }
        Ok(())
    }

    /// Writes what's waiting, at once (the quiet period's end, or the app quitting).
    pub fn flush(&self) -> Result<(), Failure> {
        let (pending, quitting) = {
            let mut inner = self.inner.lock().unwrap();
            (inner.pending.take(), inner.quitting)
        };
        let Some(mut snapshot) = pending else {
            return Ok(());
        };
        if quitting {
            snapshot["quit"] = json!(true);
        }
        write_atomically(&self.file, &serde_json::to_vec(&snapshot).map_err(|_| storage())?)?;
        // A lane the file no longer names was removed with its request: its history goes too.
        let lanes = lanes_of(&snapshot);
        let forget = {
            let mut inner = self.inner.lock().unwrap();
            let changed = inner.written_lanes.as_ref() != Some(&lanes);
            inner.written_lanes = Some(lanes.clone());
            changed && !inner.keep_histories
        };
        if forget {
            self.history.keep_only(&lanes);
        }
        Ok(())
    }

    /// A page of a lane's earlier items, oldest first, ending just before position `before` of its history.
    pub(crate) fn history(&self, thread: Uuid, before: usize, limit: usize) -> Result<Value, Failure> {
        let (items, from) = self.history.page(thread, before, limit)?;
        Ok(json!({ "items": items, "from": from }))
    }

    /// The person quit Vix Code: what's waiting (else the file already written) is written now with the mark, so
    /// the next launch can tell a lane stopped by quitting from one stopped by an engine restart or a crash.
    pub fn flush_at_quit(&self) -> Result<(), Failure> {
        {
            let mut inner = self.inner.lock().unwrap();
            inner.quitting = true;
            if inner.pending.is_none() {
                let Ok(data) = std::fs::read(&self.file) else { return Ok(()) };
                let Ok(saved @ Value::Object(_)) = serde_json::from_slice::<Value>(&data) else {
                    return Ok(());
                };
                inner.pending = Some(saved);
            }
        }
        self.flush()
    }
}

fn lanes_of(snapshot: &Value) -> HashSet<Uuid> {
    snapshot["requests"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|request| request["lanes"].as_array().into_iter().flatten())
        .filter_map(|lane| lane["threadId"].as_str().and_then(|s| Uuid::parse_str(s).ok()))
        .collect()
}

/// What the webview needs to show each saved lane again: `live` (the engine has it; its state wins), `gone` (not on
/// this Mac any more), `cloud` (watched again from the server) or `unknown` (the engine couldn't be asked). Lanes the
/// engine has that no saved request names come back as `orphans`.
pub(crate) fn reconcile(saved: &Value, listed: Option<&[Value]>) -> Value {
    let by_thread: HashMap<&str, &Value> = listed
        .into_iter()
        .flatten()
        .filter_map(|lane| lane["thread"].as_str().map(|id| (id, lane)))
        .collect();
    let mut lanes = Map::new();
    let mut named = HashSet::new();
    for request in saved["requests"].as_array().into_iter().flatten() {
        let cloud_request = request.get("cloud").is_some_and(|c| !c.is_null());
        for lane in request["lanes"].as_array().into_iter().flatten() {
            let Some(thread) = lane["threadId"].as_str() else { continue };
            named.insert(thread);
            let started = lane.get("thread").is_some_and(|t| !t.is_null());
            let cloud = cloud_request
                || lane.get("cloud").is_some_and(|c| !c.is_null())
                || lane.pointer("/thread/cloud").is_some_and(|c| !c.is_null());
            let entry = if cloud {
                json!({ "status": "cloud" })
            } else if !started {
                continue;
            } else if listed.is_none() {
                json!({ "status": "unknown" })
            } else {
                match by_thread.get(thread) {
                    Some(found) if found.get("missing").is_none_or(Value::is_null) => json!({ "status": "live", "lane": found }),
                    Some(found) => json!({ "status": "gone", "missing": found["missing"] }),
                    None => json!({ "status": "gone" }),
                }
            };
            lanes.insert(thread.to_owned(), entry);
        }
    }
    let orphans: Vec<&Value> = by_thread
        .iter()
        .filter(|(thread, _)| !named.contains(*thread))
        .map(|(_, lane)| *lane)
        .collect();
    let mut orphans: Vec<Value> = orphans.into_iter().cloned().collect();
    orphans.sort_by(|a, b| a["createdAt"].as_str().cmp(&b["createdAt"].as_str()));
    json!({ "lanes": lanes, "orphans": orphans })
}

impl Session {
    pub(crate) async fn restoring(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        if !self.restore_v1 {
            return Err(Failure::new("protocolMismatch", "Update Vix Code to keep agents across restarts."));
        }
        self.request(method, params, deadline).await
    }

    /// The engine's lanes; each one whose project is still registered can be reviewed and published again.
    pub(crate) async fn lanes(&self, registry: &crate::projects::Projects) -> Result<Vec<Value>, Failure> {
        let listed = self.restoring("thread.list", json!({}), QUICK).await?;
        let mut lanes = listed["lanes"].as_array().cloned().unwrap_or_default();
        self.remember_modes(&lanes).await;
        for lane in &mut lanes {
            let thread = lane["thread"].as_str().and_then(|s| Uuid::parse_str(s).ok());
            let project = lane
                .pointer("/project/id")
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok());
            if let (Some(thread), Some(project), None) = (thread, project, lane.get("missing").filter(|m| !m.is_null())) {
                if registry.get(project).await.is_some() {
                    self.remember_project(thread, project).await;
                    // Its environment is routed again on the block the engine recorded (`coordinatorEnvironmentsV1`),
                    // stopped: the window shows its Dev server row, and only Start (after the trust check) runs it.
                    let block = lane["portBase"]
                        .as_u64()
                        .filter(|_| self.environments_v1 && lane["environment"] == true);
                    if let Some(port) = block.filter(|&port| self.environments.adopt(thread, project, port)) {
                        lane["environmentPort"] = json!(port);
                    }
                }
            }
        }
        Ok(lanes)
    }

    pub(crate) async fn resume(&self, thread: Uuid, text: Option<String>) -> Result<Value, Failure> {
        let mut params = json!({ "thread": thread });
        if let Some(text) = text.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()) {
            if text.chars().count() > MAX_RESUME_CHARS {
                return Err(Failure::invalid("The message is too long."));
            }
            params["text"] = json!(text);
        }
        self.restoring("thread.resume", params, QUICK).await
    }
}

/// Take the wheel opens only in a copy the engine itself named. After a restart that is `thread.list`'s `copy`, for
/// lanes of projects still in Vix Code; the terminal layer checks the folder again (inside the engine's data folder).
async fn remember_copies(lanes: &[Value], registry: &crate::projects::Projects, terminals: &crate::terminal::Terminals) {
    for lane in lanes {
        let id = |pointer: &str| lane.pointer(pointer).and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok());
        let (Some(thread), Some(project), Some(copy)) = (id("/thread"), id("/project/id"), lane["copy"].as_str()) else {
            continue;
        };
        if registry.get(project).await.is_some() {
            let _ = terminals.record(thread, project, copy);
        }
    }
}

/// The saved requests, reconciled with the engine's lanes.
#[tauri::command]
pub(crate) async fn requests_restore(
    state: State<'_, AppState>,
    requests: State<'_, Arc<Requests>>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
) -> Result<Value, Failure> {
    let loaded = requests.load();
    let listed = match state.engine.session().await {
        Ok(session) => session.lanes(&state.projects).await.ok(),
        Err(_) => None,
    };
    if let Some(lanes) = &listed {
        remember_copies(lanes, &state.projects, &terminals).await;
    }
    let mut answer = reconcile(&loaded.snapshot, listed.as_deref());
    answer["saved"] = loaded.snapshot;
    answer["setAside"] = json!(loaded.set_aside);
    answer["quit"] = json!(loaded.quit);
    answer["engine"] = json!(listed.is_some());
    // Whose conversations the window leaves out of its lists until their folder is added again.
    answer["removed"] = json!(state.projects.removed().iter().map(|project| project.id).collect::<Vec<_>>());
    Ok(answer)
}

#[tauri::command]
pub(crate) async fn requests_save(requests: State<'_, Arc<Requests>>, snapshot: Value) -> Result<(), Failure> {
    requests.save(snapshot)
}

/// A lane's earlier items, a page at a time, as the person scrolls up: `{ items, from }`, where `from` is the
/// position of the first one (the next page ends there).
#[tauri::command]
pub(crate) async fn requests_history(
    requests: State<'_, Arc<Requests>>,
    thread: Uuid,
    before: u32,
    limit: Option<u32>,
) -> Result<Value, Failure> {
    let requests = requests.inner().clone();
    let limit = limit.unwrap_or(crate::lane_history::MOST_PAGE as u32) as usize;
    tauri::async_runtime::spawn_blocking(move || requests.history(thread, before as usize, limit))
        .await
        .map_err(|_| storage())?
}

/// Results of one lane a search answers: the page lists sessions, each with its newest matching lines.
const FOUND_PER_LANE: usize = 3;
/// Lanes one search may name (every request the window can hold, with all its lanes).
const MOST_NAMED: usize = 5_000;

/// Searches the lanes' earlier items on disk for `query`: `{ results: [{ thread, position, kind, id, at?, snippet, whole }],
/// truncated }`, newest first, at most `limit` (default 50, at most 200). `threads` names the only lanes to read and
/// `since` the oldest time, in milliseconds.
#[tauri::command]
pub(crate) async fn requests_search(
    requests: State<'_, Arc<Requests>>,
    query: String,
    limit: Option<u32>,
    threads: Option<Vec<Uuid>>,
    since: Option<u64>,
) -> Result<crate::lane_history::SearchAnswer, Failure> {
    if threads.as_ref().is_some_and(|threads| threads.len() > MOST_NAMED) {
        return Err(Failure::invalid("That's too many agents for one search."));
    }
    let requests = requests.inner().clone();
    let limit = limit.unwrap_or(50) as usize;
    let within = crate::lane_history::Within {
        threads: threads.map(|threads| threads.into_iter().collect()),
        since,
        per_lane: FOUND_PER_LANE,
    };
    tauri::async_runtime::spawn_blocking(move || requests.history.search(&query, limit, &within))
        .await
        .map_err(|_| storage())
}

#[tauri::command]
pub(crate) async fn thread_resume(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<crate::confirm::Confirmations>>,
    thread: Uuid,
    text: Option<String>,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    crate::confirm::bypass_lane(&session, &state.projects, &confirmations, thread).await?;
    session.resume(thread, text).await
}

#[tauri::command]
pub(crate) async fn thread_archive(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    attachments: State<'_, Arc<crate::attachments::Store>>,
    workspaces: State<'_, Arc<crate::workspaces::Workspaces>>,
    thread: Uuid,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    let teardown = session.remove_lane(&state.projects, workspaces.archive(), thread).await?;
    terminals.forget_lane(thread);
    attachments.forget_thread(thread);
    crate::browser_tabs::leave(&app, thread, None).await;
    crate::browser::close_unseen(&app, Some(thread));
    Ok(json!({ "teardown": teardown }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn folder() -> PathBuf {
        std::env::temp_dir().join(format!("vix-requests-{}", Uuid::new_v4()))
    }

    fn id() -> String {
        Uuid::new_v4().to_string()
    }

    fn item(n: usize) -> Value {
        json!({ "kind": "agent", "id": format!("i{n}"), "text": "x".repeat(1_000) })
    }

    fn request(request_id: &str, threads: &[&str], items: usize, status: &str, updated: i64) -> Value {
        let lanes: Vec<Value> = threads
            .iter()
            .map(|thread| {
                json!({
                    "id": "main", "threadId": thread, "name": "Claude", "started": true,
                    "thread": { "id": thread, "items": (0..items).map(item).collect::<Vec<_>>(), "stopping": true,
                                "task": { "status": status, "state": "readyForReview" } },
                })
            })
            .collect();
        json!({ "id": request_id, "projectId": id(), "instruction": "Change the greeting", "phase": "active", "updatedAt": updated, "lanes": lanes })
    }

    fn snapshot(requests: Vec<Value>) -> Value {
        json!({ "version": 1, "requests": requests, "layouts": {}, "selected": null })
    }

    #[test]
    fn a_snapshot_round_trips_owner_only_with_nothing_left_beside_it() {
        let base = folder();
        let file = base.join("requests.json");
        let (a, t) = (id(), id());
        let mut saved = snapshot(vec![request(&a, &[&t], 3, "needsReview", 1)]);
        saved["layouts"] = json!({ a.clone(): "grid", id(): "grid" });
        saved["selected"] = json!(a);
        let prepared = prepare(saved).unwrap();
        write_atomically(&file, &serde_json::to_vec(&prepared).unwrap()).unwrap();
        let loaded = load(&file);
        assert!(!loaded.set_aside);
        assert_eq!(loaded.snapshot, prepared);
        // Unknown requests' layouts are dropped; Stop on its way doesn't survive.
        assert_eq!(loaded.snapshot["layouts"], json!({ a.clone(): "grid" }));
        assert_eq!(loaded.snapshot["selected"], json!(a));
        assert_eq!(loaded.snapshot.pointer("/requests/0/lanes/0/thread/stopping"), Some(&json!(false)));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let names: Vec<_> = std::fs::read_dir(&base).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("requests.json")]);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn only_requests_vix_code_could_have_made_are_accepted() {
        let t = id();
        for bad in [
            json!([]),
            json!({ "version": 2, "requests": [] }),
            snapshot(vec![json!({ "id": "not-a-uuid", "lanes": [] })]),
            snapshot(vec![json!({ "id": id().to_uppercase(), "lanes": [] })]),
            snapshot(vec![json!({ "id": id() })]),
            snapshot(vec![json!({ "id": id(), "lanes": [{ "threadId": "../x" }] })]),
            snapshot(vec![request(&t, &[&id()], 1, "x", 0), request(&t, &[&id()], 1, "x", 0)]),
            snapshot(vec![
                json!({ "id": id(), "lanes": (0..=MAX_LANES).map(|_| json!({ "threadId": id() })).collect::<Vec<_>>() }),
            ]),
        ] {
            assert_eq!(prepare(bad).unwrap_err().reason, "invalidInput");
        }
        let many = snapshot((0..=MAX_REQUESTS).map(|_| json!({ "id": id(), "lanes": [] })).collect());
        assert_eq!(prepare(many).unwrap_err().reason, "tooManyRequests");
    }

    #[test]
    fn chat_items_are_bounded_and_old_finished_requests_are_trimmed_first() {
        let (old, open) = (id(), id());
        // Each lane over the per-lane cap keeps its request (its first item) and its latest items.
        let prepared = prepare(snapshot(vec![request(&old, &[&id()], MAX_ITEMS + 50, "complete", 1)])).unwrap();
        let items = prepared.pointer("/requests/0/lanes/0/thread/items").unwrap().as_array().unwrap();
        assert_eq!(items.len(), MAX_ITEMS);
        assert_eq!(items[0]["id"], json!("i0"));
        assert_eq!(items[1]["id"], json!("i51"));
        // An oversized item is dropped, never cut.
        let mut huge = snapshot(vec![request(&id(), &[&id()], 2, "complete", 1)]);
        huge["requests"][0]["lanes"][0]["thread"]["items"][1]["text"] = json!("y".repeat(MAX_ITEM_BYTES));
        let kept = prepare(huge).unwrap();
        assert_eq!(
            kept.pointer("/requests/0/lanes/0/thread/items").unwrap().as_array().unwrap().len(),
            1
        );
        // Too large together: the finished request is trimmed, the open one keeps everything.
        let finished_lanes: Vec<String> = (0..12).map(|_| id()).collect();
        let open_lanes: Vec<String> = (0..12).map(|_| id()).collect();
        let open_refs: Vec<&str> = open_lanes.iter().map(String::as_str).collect();
        let finished_refs: Vec<&str> = finished_lanes.iter().map(String::as_str).collect();
        let big = snapshot(vec![
            request(&open, &open_refs, 380, "running", 5),
            request(&old, &finished_refs, 400, "complete", 1),
        ]);
        let fitted = prepare(big).unwrap();
        assert!(serde_json::to_vec(&fitted).unwrap().len() <= MAX_BYTES);
        let count = |r: usize| {
            fitted
                .pointer(&format!("/requests/{r}/lanes/0/thread/items"))
                .unwrap()
                .as_array()
                .unwrap()
                .len()
        };
        assert_eq!(count(0), 380);
        assert_eq!(count(1), TRIMMED_ITEMS);
    }

    #[test]
    fn long_messages_come_back_whole_and_many_of_them_still_save() {
        // The longest message the engine sends, in the characters that take the most bytes.
        let longest = "\u{1F44D}".repeat(100_000);
        let mut one = snapshot(vec![request(&id(), &[&id()], 3, "running", 1)]);
        one["requests"][0]["lanes"][0]["thread"]["items"][1]["text"] = json!(longest);
        let kept = prepare(one).unwrap();
        assert_eq!(kept.pointer("/requests/0/lanes/0/thread/items/1/text"), Some(&json!(longest)));
        // Thirty lanes whose newest forty items are 10,000 characters each: over the file's bound, saved all the same.
        let mut many = snapshot((0..30).map(|n| request(&id(), &[&id()], 60, "running", n)).collect());
        for request in many["requests"].as_array_mut().unwrap() {
            for item in request.pointer_mut("/lanes/0/thread/items").unwrap().as_array_mut().unwrap() {
                item["text"] = json!("w".repeat(10_000));
            }
        }
        let fitted = prepare(many).unwrap();
        assert!(serde_json::to_vec(&fitted).unwrap().len() <= MAX_BYTES);
        assert_eq!(fitted["requests"].as_array().unwrap().len(), 30);
    }

    /// More long messages than the file holds even at the fewest items per lane: the save goes through all the same, each
    /// lane keeps its newest message, and a message that had to be cut says so.
    #[tokio::test]
    async fn a_save_never_fails_for_the_size_of_the_chat() {
        let base = folder();
        let store = Requests::new(base.join("requests.json"));
        let long = "w".repeat(100_000);
        let filled = |requests: usize, items: usize| {
            let mut all = snapshot(
                (0..requests)
                    .map(|n| request(&id(), &[&id()], items, "running", n as i64))
                    .collect(),
            );
            for request in all["requests"].as_array_mut().unwrap() {
                for item in request.pointer_mut("/lanes/0/thread/items").unwrap().as_array_mut().unwrap() {
                    item["text"] = json!(long);
                }
            }
            all
        };
        // 90 messages of 100,000 characters in 15 lanes: nothing is lost, the ones between are in the lanes' history.
        let sent = filled(15, 6);
        store.save(sent.clone()).unwrap();
        store.flush().unwrap();
        let saved = written(&base.join("requests.json"));
        assert!(std::fs::metadata(base.join("requests.json")).unwrap().len() as usize <= MAX_BYTES);
        for n in 0..15 {
            assert_eq!(lane_items(&saved, n).last().unwrap(), "i5", "the newest stays");
            let thread = sent.pointer(&format!("/requests/{n}/lanes/0/threadId")).unwrap().as_str().unwrap();
            let earlier = saved
                .pointer(&format!("/requests/{n}/lanes/0/thread/earlier"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            assert_eq!(earlier as usize + lane_items(&saved, n).len(), 6);
            assert_eq!(
                store.history(thread.parse().unwrap(), earlier as usize, 200).unwrap()["items"]
                    .as_array()
                    .unwrap()
                    .len(),
                earlier as usize
            );
        }
        // 120 lanes of two: even one message each is too much, so the longest are cut, the oldest lanes' first.
        store.save(filled(120, 2)).unwrap();
        store.flush().unwrap();
        assert!(std::fs::metadata(base.join("requests.json")).unwrap().len() as usize <= MAX_BYTES);
        let saved = written(&base.join("requests.json"));
        let text = |n: usize| {
            saved
                .pointer(&format!("/requests/{n}/lanes/0/thread/items/1/text"))
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned()
        };
        assert!(
            text(0).starts_with("www") && text(0).contains("shortened this message to save it"),
            "{}",
            &text(0)[text(0).len() - 200..]
        );
        assert_eq!(text(119), long, "the newest lane's stays whole");
        // Read back at the next launch as saved, not set aside.
        assert!(!load(&base.join("requests.json")).set_aside);
        // A lane whose history is full says that some of it is missing, once, and keeps its newest.
        let thread = id();
        std::fs::create_dir_all(base.join("LaneHistory")).unwrap();
        let line = |n: usize| serde_json::to_string(&json!({ "kind": "agent", "id": format!("old{n}") })).unwrap() + "\n";
        let full: String = (0..crate::lane_history::MOST_ITEMS).map(line).collect();
        std::fs::write(base.join("LaneHistory").join(format!("{thread}.jsonl")), full).unwrap();
        for _ in 0..2 {
            store
                .save(snapshot(vec![request(&id(), &[&thread], MAX_ITEMS + 5, "running", 1)]))
                .unwrap();
            store.flush().unwrap();
            let saved = written(&base.join("requests.json"));
            let ids = lane_items(&saved, 0);
            assert_eq!(
                (ids[0].as_str(), ids[1].as_str(), ids.last().unwrap().as_str()),
                ("i0", NOT_KEPT, "i404")
            );
            assert_eq!(ids.iter().filter(|id| *id == NOT_KEPT).count(), 1);
            assert_eq!(load(&base.join("requests.json")).snapshot, saved, "read back as it is");
        }
        // One lane whose plan alone is over the bound.
        let mut plan = snapshot(vec![request(&id(), &[&id()], 2, "running", 1)]);
        plan["requests"][0]["lanes"][0]["thread"]["task"]["plan"] = json!({ "goals": vec![long.clone(); 100] });
        assert!(serde_json::to_vec(&prepare(plan).unwrap()).unwrap().len() <= MAX_BYTES);
        let _ = std::fs::remove_dir_all(base);
    }

    fn lane_items(saved: &Value, request: usize) -> Vec<String> {
        saved
            .pointer(&format!("/requests/{request}/lanes/0/thread/items"))
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_owned())
            .collect()
    }

    fn written(file: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn a_long_lane_keeps_its_whole_conversation_its_earlier_items_on_disk() {
        let base = folder();
        let file = base.join("requests.json");
        let store = Requests::new(file.clone());
        let (r, t) = (id(), id());
        let thread = Uuid::parse_str(&t).unwrap();
        // The window holds 1,000 items of a long run: the file keeps the request and the newest 399.
        store.save(snapshot(vec![request(&r, &[&t], 1_000, "running", 1)])).unwrap();
        store.flush().unwrap();
        let saved = written(&file);
        let items = lane_items(&saved, 0);
        assert_eq!(items.len(), MAX_ITEMS);
        assert_eq!((items[0].as_str(), items[1].as_str()), ("i0", "i601"));
        assert_eq!(saved.pointer("/requests/0/lanes/0/thread/earlier"), Some(&json!(600)));
        // 500 more arrive; the next save adds only those that left the file.
        store.save(snapshot(vec![request(&r, &[&t], 1_500, "running", 2)])).unwrap();
        store.flush().unwrap();
        let saved = written(&file);
        assert_eq!(saved.pointer("/requests/0/lanes/0/thread/earlier"), Some(&json!(1_100)));
        assert_eq!(lane_items(&saved, 0)[1], "i1101");
        // After a restart the window reads them back, newest page first, with nothing missing or twice.
        let next = Requests::new(file.clone());
        let loaded = next.load();
        assert_eq!(loaded.snapshot.pointer("/requests/0/lanes/0/thread/earlier"), Some(&json!(1_100)));
        let mut before = 1_100;
        let mut earlier: Vec<String> = vec![];
        while before > 0 {
            let page = next.history(thread, before, 200).unwrap();
            let ids: Vec<String> = page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|i| i["id"].as_str().unwrap().to_owned())
                .collect();
            before = page["from"].as_u64().unwrap() as usize;
            earlier.splice(0..0, ids);
        }
        let expected: Vec<String> = (1..1_101).map(|n| format!("i{n}")).collect();
        assert_eq!(earlier, expected);
        // The window sends what it holds after reading pages in (its 400 and 200 earlier ones): nothing is added
        // twice, and the file still says how many are on disk only.
        let mut paged = request(&r, &[&t], 0, "running", 3);
        let items: Vec<Value> = std::iter::once(item(0)).chain((901..1_500).map(item)).collect();
        paged["lanes"][0]["thread"]["items"] = json!(items);
        paged["lanes"][0]["thread"]["earlier"] = json!(900);
        next.save(snapshot(vec![paged])).unwrap();
        next.flush().unwrap();
        assert_eq!(written(&file).pointer("/requests/0/lanes/0/thread/earlier"), Some(&json!(1_100)));
        assert_eq!(next.history.count(thread), 1_100);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn trimming_a_finished_request_to_fit_the_file_keeps_its_items_on_disk() {
        let base = folder();
        let file = base.join("requests.json");
        let store = Requests::new(file.clone());
        let finished: Vec<String> = (0..12).map(|_| id()).collect();
        let open: Vec<String> = (0..12).map(|_| id()).collect();
        fn refs(lanes: &[String]) -> Vec<&str> {
            lanes.iter().map(String::as_str).collect()
        }
        store
            .save(snapshot(vec![
                request(&id(), &refs(&open), 380, "running", 5),
                request(&id(), &refs(&finished), 400, "complete", 1),
            ]))
            .unwrap();
        store.flush().unwrap();
        let saved = written(&file);
        assert_eq!(lane_items(&saved, 1).len(), TRIMMED_ITEMS);
        assert_eq!(
            saved.pointer("/requests/1/lanes/0/thread/earlier"),
            Some(&json!(400 - TRIMMED_ITEMS))
        );
        let thread = Uuid::parse_str(&finished[0]).unwrap();
        let page = store.history(thread, 400, 1).unwrap();
        assert_eq!(page["items"][0]["id"], json!(format!("i{}", 400 - TRIMMED_ITEMS)));
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn a_removed_requests_history_goes_with_it_but_not_after_a_damaged_file() {
        let base = folder();
        let file = base.join("requests.json");
        let store = Requests::new(file.clone());
        let (keep, gone) = (id(), id());
        store
            .save(snapshot(vec![
                request(&id(), &[&keep], 450, "running", 2),
                request(&id(), &[&gone], 450, "complete", 1),
            ]))
            .unwrap();
        store.flush().unwrap();
        let history = base.join("LaneHistory");
        assert!(history.join(format!("{gone}.jsonl")).exists());
        store.save(snapshot(vec![request(&id(), &[&keep], 450, "running", 2)])).unwrap();
        store.flush().unwrap();
        assert!(!history.join(format!("{gone}.jsonl")).exists());
        assert!(history.join(format!("{keep}.jsonl")).exists());
        // A launch that had to set a damaged file aside leaves the histories alone.
        std::fs::write(&file, b"{ broken").unwrap();
        let next = Requests::new(file.clone());
        assert!(next.load().set_aside);
        next.save(snapshot(vec![])).unwrap();
        next.flush().unwrap();
        assert!(history.join(format!("{keep}.jsonl")).exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_lanes_earlier_count_is_a_bounded_number_or_nothing() {
        let t = id();
        for (sent, kept) in [
            (json!(12), Some(json!(12))),
            (json!(0), None),
            (json!(-3), None),
            (json!("12"), None),
            (json!(1.5), None),
            (json!(crate::lane_history::MOST_ITEMS + 1), None),
        ] {
            let mut saved = snapshot(vec![request(&id(), &[&t], 2, "running", 1)]);
            saved["requests"][0]["lanes"][0]["thread"]["earlier"] = sent;
            let prepared = prepare(saved).unwrap();
            assert_eq!(prepared.pointer("/requests/0/lanes/0/thread/earlier"), kept.as_ref());
        }
    }

    #[test]
    fn a_damaged_file_is_set_aside_and_the_store_starts_empty() {
        let base = folder();
        std::fs::create_dir_all(&base).unwrap();
        let file = base.join("requests.json");
        std::fs::write(&file, b"{\"version\":1,\"requests\":[ broken").unwrap();
        let loaded = load(&file);
        assert!(loaded.set_aside);
        assert_eq!(loaded.snapshot, empty());
        assert!(!file.exists());
        let names: Vec<String> = std::fs::read_dir(&base)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(names.iter().any(|n| n.starts_with("requests.damaged-")));
        // Missing is simply empty.
        let _ = std::fs::remove_dir_all(&base);
        let missing = load(&file);
        assert!(!missing.set_aside);
    }

    #[tokio::test]
    async fn quitting_on_purpose_is_answered_once_to_the_next_launch() {
        let base = folder();
        let file = base.join("requests.json");
        let store = Requests::new(file.clone());
        store.save(snapshot(vec![request(&id(), &[&id()], 1, "running", 1)])).unwrap();
        // Written without a quit (the app crashed, or the engine restarted while it ran): nothing to say.
        store.flush().unwrap();
        assert!(!Requests::new(file.clone()).load().quit);
        // Quitting marks what it writes, and a save after it (agents stopping) keeps the mark.
        store.flush_at_quit().unwrap();
        store.save(snapshot(vec![])).unwrap();
        store.flush().unwrap();
        // The mark rides in the same file, which still loads as before.
        let raw: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(raw["quit"], json!(true));
        assert!(!load(&file).set_aside);
        let next = Requests::new(file.clone());
        let first = next.load();
        assert!(first.quit);
        assert_eq!(first.snapshot["requests"], json!([]));
        assert!(first.snapshot.get("quit").is_none());
        assert!(
            next.load().quit,
            "the same answer for the rest of this launch, whichever page load asks"
        );
        assert!(!Requests::new(file.clone()).load().quit, "and forgotten on disk");
        // With nothing saved, quitting writes nothing.
        let other = base.join("other.json");
        Requests::new(other.clone()).flush_at_quit().unwrap();
        assert!(!other.exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn saves_are_written_once_after_a_quiet_period_and_flushed_at_quit() {
        let base = folder();
        let file = base.join("requests.json");
        let store = Requests::new(file.clone());
        for n in 0..5 {
            store
                .save(snapshot(vec![request(&id(), &[&id()], n, "running", n as i64)]))
                .unwrap();
        }
        assert!(!file.exists());
        tokio::time::sleep(DEBOUNCE + Duration::from_millis(300)).await;
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            saved.pointer("/requests/0/lanes/0/thread/items").unwrap().as_array().unwrap().len(),
            4
        );
        // A save right before quitting is written by the flush.
        store.save(snapshot(vec![])).unwrap();
        store.flush().unwrap();
        assert_eq!(load(&file).snapshot["requests"], json!([]));
        // A refused snapshot leaves the file as it was.
        assert!(store.save(json!({ "version": 1 })).is_err());
        store.flush().unwrap();
        assert_eq!(load(&file).snapshot["requests"], json!([]));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_forgotten_projects_conversations_go_with_their_histories_and_a_teams_and_the_others_stay() {
        let base = folder();
        let file = base.join("requests.json");
        let store = Requests::new(file.clone());
        let (project, mine, other, teams) = (Uuid::new_v4(), id(), id(), id());
        let of = |thread: &str, project: Option<Uuid>| {
            let mut request = request(&id(), &[thread], MAX_ITEMS + 5, "needsReview", 1);
            if let Some(project) = project {
                request["projectId"] = json!(project);
            }
            request
        };
        let (first, second, mut third) = (of(&mine, Some(project)), of(&other, None), of(&teams, Some(project)));
        third["cloud"] = json!({ "share": id(), "work": id(), "plan": false, "teamTitle": "Acme" });
        store.save(snapshot(vec![first, second, third])).unwrap();
        store.flush().unwrap();
        let history = |thread: &str| base.join("LaneHistory").join(format!("{thread}.jsonl")).exists();
        assert!(history(&mine) && history(&other));

        assert_eq!(store.forget_project(project).unwrap(), [Uuid::parse_str(&mine).unwrap()]);
        assert!(store.forget_project(project).unwrap().is_empty(), "once");
        let saved = std::fs::read_to_string(&file).unwrap();
        assert!(!saved.contains(&mine) && saved.contains(&other) && saved.contains(&teams));
        assert!(!history(&mine) && history(&other));
        assert!(Requests::new(base.join("none.json")).forget_project(project).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn reconcile_lets_the_engine_win_and_says_what_is_gone() {
        let (live, gone, missing, waiting, cloud, orphan) = (id(), id(), id(), id(), id(), id());
        let (local_id, remote_id) = (id(), id());
        let mut local = request(&local_id, &[&live, &gone, &missing], 1, "needsReview", 1);
        local["lanes"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "threadId": waiting, "started": false, "thread": null }));
        let mut remote = request(&remote_id, &[&cloud], 1, "running", 2);
        remote["cloud"] = json!({ "share": id(), "work": id(), "plan": false, "teamTitle": "Acme" });
        let saved = snapshot(vec![local, remote]);
        let listed = vec![
            json!({ "thread": live, "state": { "status": "stopped", "state": "interrupted" }, "stoppedByRestart": true, "createdAt": "2026-12-18T10:00:00Z" }),
            json!({ "thread": missing, "missing": "copy", "createdAt": "2026-12-18T10:00:01Z" }),
            json!({ "thread": orphan, "state": { "status": "needsReview" }, "createdAt": "2026-12-18T09:00:00Z" }),
        ];
        let answer = reconcile(&saved, Some(&listed));
        let lanes = &answer["lanes"];
        assert_eq!(lanes[&live]["status"], json!("live"));
        assert_eq!(lanes[&live]["lane"]["state"]["state"], json!("interrupted"));
        assert_eq!(lanes[&gone]["status"], json!("gone"));
        assert_eq!(lanes[&missing]["status"], json!("gone"));
        assert_eq!(lanes[&missing]["missing"], json!("copy"));
        assert_eq!(lanes[&cloud]["status"], json!("cloud"));
        assert!(lanes.get(&waiting).is_none());
        assert_eq!(answer["orphans"].as_array().unwrap().len(), 1);
        assert_eq!(answer["orphans"][0]["thread"], json!(orphan));
        // Without an engine to ask, local lanes are unknown (not gone) and cloud lanes are still watched.
        let unknown = reconcile(&saved, None);
        assert_eq!(unknown["lanes"][&live]["status"], json!("unknown"));
        assert_eq!(unknown["lanes"][&cloud]["status"], json!("cloud"));
        assert_eq!(unknown["orphans"], json!([]));
    }

    /// A fake engine that answers each request with the given result and records what it was sent.
    fn session(capabilities: Value, answer: Value) -> (Session, Arc<std::sync::Mutex<Vec<Value>>>) {
        let (client, server) = duplex(65536);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, mut output) = split(server);
        let requests = Arc::new(std::sync::Mutex::new(vec![]));
        let log = requests.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                log.lock().unwrap().push(request.clone());
                let response = result_line(&request["id"], answer.clone()).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        (
            Session::new(connection, &json!({ "capabilities": capabilities }), Default::default()),
            requests,
        )
    }

    struct Answers {
        yes: bool,
        asked: Arc<std::sync::Mutex<Vec<String>>>,
    }

    impl crate::confirm::Confirmer for Answers {
        fn ask(&self, question: crate::confirm::Question) -> crate::confirm::Answer {
            self.asked.lock().unwrap().push(question.title);
            let yes = self.yes;
            Box::pin(async move { yes })
        }
    }

    fn methods(requests: &Arc<std::sync::Mutex<Vec<Value>>>) -> Vec<String> {
        let sent = requests.lock().unwrap();
        sent.iter().map(|r| r["method"].as_str().unwrap_or_default().to_owned()).collect()
    }

    #[tokio::test]
    async fn a_restored_bypass_lane_takes_no_more_words_until_its_project_is_confirmed() {
        let base = folder();
        let registry = crate::projects::Projects::load(base.join("settings.json"));
        std::fs::create_dir_all(base.join("shop/.git")).unwrap();
        let project = registry.add(&base.join("shop")).await.unwrap().id;
        let (bypass, plain) = (Uuid::new_v4(), Uuid::new_v4());
        let listed = json!({ "lanes": [
            { "thread": bypass, "mode": "bypassPermissions", "project": { "id": project, "name": "Shop\n" } },
            { "thread": plain, "mode": "auto", "project": { "id": project, "name": "Shop" } },
        ] });

        // Declined: the question was asked from the engine's own record and the caller gets the refusal.
        let (lanes, requests) = session(json!(["threadsV1", "restoreV1"]), listed.clone());
        let asked_no = Arc::new(std::sync::Mutex::new(vec![]));
        let no = crate::confirm::Confirmations::new(Box::new(Answers {
            yes: false,
            asked: asked_no.clone(),
        }));
        let refused = crate::confirm::bypass_lane(&lanes, &registry, &no, bypass).await.unwrap_err();
        assert_eq!(refused.reason, "declined");
        assert_eq!(asked_no.lock().unwrap().as_slice(), ["Let agents in shop never ask?"]);
        assert_eq!(methods(&requests), ["thread.list"]);
        // A no isn't remembered: the next try asks again, without listing again.
        assert!(crate::confirm::bypass_lane(&lanes, &registry, &no, bypass).await.is_err());
        assert_eq!(asked_no.lock().unwrap().len(), 2);
        assert_eq!(methods(&requests), ["thread.list"]);
        // Any other mode, and a lane the engine doesn't have, never ask.
        crate::confirm::bypass_lane(&lanes, &registry, &no, plain).await.unwrap();
        crate::confirm::bypass_lane(&lanes, &registry, &no, Uuid::new_v4()).await.unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 2);

        // Confirmed: once per project, remembered across launches.
        let (lanes, requests) = session(json!(["threadsV1", "restoreV1"]), listed.clone());
        let asked = Arc::new(std::sync::Mutex::new(vec![]));
        let yes = crate::confirm::Confirmations::new(Box::new(Answers {
            yes: true,
            asked: asked.clone(),
        }));
        crate::confirm::bypass_lane(&lanes, &registry, &yes, bypass).await.unwrap();
        crate::confirm::bypass_lane(&lanes, &registry, &yes, bypass).await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1);
        assert_eq!(methods(&requests), ["thread.list"]);
        let relaunched = crate::projects::Projects::load(base.join("settings.json"));
        let (lanes, _) = session(json!(["threadsV1", "restoreV1"]), listed);
        crate::confirm::bypass_lane(&lanes, &relaunched, &no, bypass).await.unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 2, "a later launch doesn't ask again");

        // An engine that keeps no lanes has nothing to restore, so nothing is listed or asked.
        let (older, requests) = session(json!(["threadsV1"]), json!({}));
        crate::confirm::bypass_lane(&older, &registry, &no, bypass).await.unwrap();
        assert!(methods(&requests).is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn a_restored_team_lane_in_bypass_asks_even_while_run_without_asking_is_on() {
        let base = folder();
        let registry = crate::projects::Projects::load(base.join("settings.json"));
        std::fs::create_dir_all(base.join("shop/.git")).unwrap();
        let project = registry.add(&base.join("shop")).await.unwrap().id;
        let (team, own) = (Uuid::new_v4(), Uuid::new_v4());
        let block = json!({ "share": Uuid::new_v4(), "project": Uuid::new_v4(), "work": Uuid::new_v4(), "lanes": 1 });
        let listed = json!({ "lanes": [
            { "thread": team, "mode": "bypassPermissions", "agent": "claudeCode", "team": block,
              "project": { "id": project, "name": "Shop" } },
            { "thread": own, "mode": "bypassPermissions", "agent": "claudeCode",
              "project": { "id": project, "name": "Shop" } },
        ] });
        // The switch is on (asked once, natively) and the project isn't remembered.
        let on = crate::confirm::Confirmations::new(Box::new(Answers {
            yes: true,
            asked: Arc::new(std::sync::Mutex::new(vec![])),
        }));
        on.set_run_without_asking(&registry, true).await.unwrap();

        // After a restart, the engine's list says which lane is a team's: its follow-ups ask as its start did.
        let (lanes, requests) = session(json!(["threadsV1", "restoreV1"]), listed);
        let asked_no = Arc::new(std::sync::Mutex::new(vec![]));
        let no = crate::confirm::Confirmations::new(Box::new(Answers {
            yes: false,
            asked: asked_no.clone(),
        }));
        let refused = crate::confirm::bypass_lane(&lanes, &registry, &no, team).await.unwrap_err();
        assert_eq!(refused.reason, "declined");
        assert_eq!(asked_no.lock().unwrap().as_slice(), ["Let agents in shop never ask?"]);
        assert_eq!(methods(&requests), ["thread.list"]);
        // The person's own lane in the same project follows the switch and isn't asked.
        crate::confirm::bypass_lane(&lanes, &registry, &no, own).await.unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        // A yes is the start's own once-per-project answer; the switch adds nothing to it.
        let yes = crate::confirm::Confirmations::new(Box::new(Answers {
            yes: true,
            asked: Arc::new(std::sync::Mutex::new(vec![])),
        }));
        crate::confirm::bypass_lane(&lanes, &registry, &yes, team).await.unwrap();
        crate::confirm::bypass_lane(&lanes, &registry, &no, team).await.unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn a_restored_lanes_copy_is_known_to_the_terminal_only_inside_the_engine_folder() {
        let base = folder();
        let engine_data = base.join("Engine");
        let inside = engine_data.join("Agents").join("thread-a");
        let outside = base.join("elsewhere");
        let folder_of_project = base.join("project");
        for path in [&inside, &outside, &folder_of_project.join(".git")] {
            std::fs::create_dir_all(path).unwrap();
        }
        let registry = crate::projects::Projects::load(base.join("settings.json"));
        let project = registry.add(&folder_of_project).await.unwrap();
        let terminals = crate::terminal::Terminals::new(
            Some(engine_data),
            Box::new(crate::terminal::NativePty),
            Arc::new(|_| {}),
            crate::terminal::Shell {
                program: "/bin/sh".into(),
                args: Vec::new(),
            },
            Box::new(|_| None),
        );
        let (known, escaped, stranger, missing) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let lanes = [
            json!({ "thread": known, "project": { "id": project.id }, "copy": inside, "agentName": "Claude" }),
            // A copy outside the engine's folder, a project Vix Code no longer has, and a lane that is gone.
            json!({ "thread": escaped, "project": { "id": project.id }, "copy": outside }),
            json!({ "thread": stranger, "project": { "id": Uuid::new_v4() }, "copy": inside }),
            json!({ "thread": missing, "project": { "id": project.id }, "missing": "copy" }),
        ];
        remember_copies(&lanes, &registry, &terminals).await;
        assert!(terminals.knows(known));
        assert!(!terminals.knows(escaped) && !terminals.knows(stranger) && !terminals.knows(missing));
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn an_engine_without_restore_is_told_apart_and_sent_nothing() {
        let (session, requests) = session(json!(["threadsV1", "checkpointsV1"]), json!({}));
        let thread = Uuid::new_v4();
        assert_eq!(session.resume(thread, None).await.unwrap_err().reason, "protocolMismatch");
        let registry = crate::projects::Projects::load(folder().join("settings.json"));
        assert_eq!(
            session.remove_lane(&registry, &folder(), thread).await.unwrap_err().reason,
            "protocolMismatch"
        );
        assert!(requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn resume_and_archive_send_only_the_thread_and_bounded_words() {
        let (session, requests) = session(json!(["restoreV1"]), json!({ "ok": true }));
        let thread = Uuid::new_v4();
        session.resume(thread, Some("  Carry on  ".into())).await.unwrap();
        session.resume(thread, Some("   ".into())).await.unwrap();
        assert_eq!(
            session
                .resume(thread, Some("x".repeat(MAX_RESUME_CHARS + 1)))
                .await
                .unwrap_err()
                .reason,
            "invalidInput"
        );
        let registry = crate::projects::Projects::load(folder().join("settings.json"));
        session.remove_lane(&registry, &folder(), thread).await.unwrap();
        let sent = requests.lock().unwrap().clone();
        assert_eq!(sent.len(), 3);
        assert_eq!(sent[0]["method"], json!("thread.resume"));
        assert_eq!(sent[0]["params"], json!({ "thread": thread, "text": "Carry on" }));
        assert_eq!(sent[1]["params"], json!({ "thread": thread }));
        assert_eq!(sent[2]["method"], json!("thread.archive"));
        assert_eq!(sent[2]["params"], json!({ "thread": thread }));
    }

    #[tokio::test]
    async fn listed_lanes_in_registered_projects_can_be_published_again() {
        let base = folder();
        std::fs::create_dir_all(base.join("acme/.git")).unwrap();
        let registry = crate::projects::Projects::load(base.join("settings.json"));
        let project = registry.add(&base.join("acme")).await.unwrap();
        let (kept, elsewhere) = (Uuid::new_v4(), Uuid::new_v4());
        let (session, _) = session(
            json!(["restoreV1", "publishV1"]),
            json!({ "lanes": [
                { "thread": kept, "project": { "id": project.id, "name": "acme" } },
                { "thread": elsewhere, "project": { "id": Uuid::new_v4(), "name": "gone" } },
            ], "indexSetAside": false }),
        );
        assert_eq!(session.lanes(&registry).await.unwrap().len(), 2);
        // A lane of a registered project is known for review; one of a removed project isn't.
        let known = session.review("thread.publishPreflight", &[kept], json!({}), &registry).await;
        assert!(known.is_ok());
        let unknown = session.review("thread.publishPreflight", &[elsewhere], json!({}), &registry).await;
        assert_eq!(unknown.unwrap_err().reason, "threadNotFound");
        let _ = std::fs::remove_dir_all(base);
    }

    /// After a relaunch the engine lists each lane's port block (`coordinatorEnvironmentsV1`): a live lane of a
    /// registered project is routed again on it, stopped, and the window hears the block; a lane whose copy is gone,
    /// one of a removed project, an engine without environments or a block already taken get nothing.
    #[tokio::test]
    async fn a_restored_lane_gets_its_environment_back_stopped() {
        let base = folder();
        std::fs::create_dir_all(base.join("acme/.git")).unwrap();
        let registry = crate::projects::Projects::load(base.join("settings.json"));
        let project = registry.add(&base.join("acme")).await.unwrap();
        let [kept, missing, elsewhere, plain, clash] = std::array::from_fn(|_| Uuid::new_v4());
        let listed = |thread: Uuid, project: Uuid, port: u64, extra: Value| {
            let mut lane = json!({ "thread": thread, "project": { "id": project, "name": "acme" }, "environment": true, "portBase": port });
            lane.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            lane
        };
        let answer = json!({ "lanes": [
            listed(kept, project.id, 41300, json!({})),
            listed(missing, project.id, 41310, json!({ "missing": "copy" })),
            listed(elsewhere, Uuid::new_v4(), 41320, json!({})),
            listed(plain, project.id, 41330, json!({ "environment": false })),
            listed(clash, project.id, 41300, json!({})),
        ] });
        let (current, _) = session(json!(["restoreV1", "environmentsV1"]), answer.clone());
        let lanes = current.lanes(&registry).await.unwrap();
        let port = |thread: Uuid| {
            lanes
                .iter()
                .find(|l| l["thread"] == json!(thread))
                .unwrap()
                .get("environmentPort")
                .cloned()
        };
        assert_eq!(port(kept), Some(json!(41300)));
        for none in [missing, elsewhere, plain, clash] {
            assert_eq!(port(none), None);
        }
        assert_eq!(current.environments.port(kept), Some(41300));
        assert_eq!(current.environments.running_port(kept).unwrap_err().reason, "devStopped");
        // Read again (the window's next restore): the same block, still stopped.
        let again = current.lanes(&registry).await.unwrap();
        assert_eq!(again[0]["environmentPort"], 41300);

        let (older, _) = session(json!(["restoreV1"]), answer);
        let lanes = older.lanes(&registry).await.unwrap();
        assert!(lanes.iter().all(|lane| lane.get("environmentPort").is_none()));
        let _ = std::fs::remove_dir_all(base);
    }

    /// A fork waiting for its first message is listed with `forkedFrom`, its copy and no `state`: it comes back as a
    /// started lane does (live, its project known for review, its copy for Take the wheel), and the saved request's
    /// `forkedFrom` line is kept as the webview wrote it.
    #[tokio::test]
    async fn a_waiting_fork_comes_back_as_a_started_lane() {
        let base = folder();
        let engine_data = base.join("Engine");
        let copy = engine_data.join("Agents").join("thread-fork");
        std::fs::create_dir_all(&copy).unwrap();
        std::fs::create_dir_all(base.join("acme/.git")).unwrap();
        let registry = crate::projects::Projects::load(base.join("settings.json"));
        let project = registry.add(&base.join("acme")).await.unwrap();
        let (source, fork, request) = (Uuid::new_v4(), Uuid::new_v4(), id());
        let waiting = json!({
            "thread": fork, "project": { "id": project.id, "name": "acme" }, "copy": copy, "mode": "auto",
            "forkedFrom": { "thread": source, "turn": 3 }, "stoppedByRestart": false, "environment": false
        });
        let (session, _) = session(json!(["restoreV1", "publishV1", "forkV1"]), json!({ "lanes": [waiting] }));
        let lanes = session.lanes(&registry).await.unwrap();
        let terminals = crate::terminal::Terminals::new(
            Some(engine_data),
            Box::new(crate::terminal::NativePty),
            Arc::new(|_| {}),
            crate::terminal::Shell {
                program: "/bin/sh".into(),
                args: Vec::new(),
            },
            Box::new(|_| None),
        );
        remember_copies(&lanes, &registry, &terminals).await;
        assert!(terminals.knows(fork));
        assert_eq!(session.project_of(fork).await, Some(project.id));

        let saved = prepare(json!({
            "version": VERSION,
            "requests": [{
                "id": request, "title": "Fork", "status": "draft",
                "forkedFrom": { "thread": source, "turn": 3, "title": "Tidy the parser" },
                "lanes": [{ "threadId": fork.to_string(), "thread": { "items": [] } }]
            }]
        }))
        .unwrap();
        assert_eq!(saved["requests"][0]["forkedFrom"]["turn"], 3);
        let answer = reconcile(&saved, Some(&lanes));
        assert_eq!(answer["lanes"][fork.to_string()]["status"], "live");
        assert_eq!(answer["orphans"], json!([]));
        let _ = std::fs::remove_dir_all(base);
    }
}
