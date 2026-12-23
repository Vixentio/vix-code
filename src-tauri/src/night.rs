//! Night shift (docs/night-shift.md): the one queue of drafts and goal tasks the person set to run, and what came of
//! it, in `night.json` beside `requests.json`. It stays on this computer and holds no instruction: an item names its
//! draft or its goal's task, and a short title for the report.
//!
//! The window decides what the queue does next (app/src/model/night.ts). Rust checks and writes the file whole, keeps
//! the computer awake through the existing mechanism while the queue is on (power.rs), and ticks: a timer in a hidden
//! window can be held back, an event can't. A launch never goes on by itself: reading the file turns the watch off,
//! and the window then says what happened and offers to continue.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::failure::Failure;
use crate::restore::write_atomically;

const VERSION: u64 = 1;
const MAX_BYTES: usize = 256 * 1024;
/// As `NIGHT_LIMITS` in app/src/model/night.ts has them.
const MAX_ITEMS: usize = 50;
const MAX_AT_ONCE: u32 = 4;
const MAX_COST: f64 = 10_000.0;
const TITLE: usize = 200;
/// How often the window is told to look at the queue.
const TICK: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    /// Being put together.
    Draft,
    On,
    /// It stopped by itself (a restart, sleep, the engine) and waits for Continue.
    Paused,
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    AlwaysAsk,
    Auto,
    BypassPermissions,
}

/// Why the queue ended or waits.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Why {
    All,
    End,
    Cost,
    Requests,
    Limit,
    Person,
    Restarted,
    Slept,
    Engine,
}

/// Where a request was when the queue last looked.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Stage {
    Running,
    Waiting,
    Review,
    Done,
    Failed,
    Stopped,
}

/// Why the queue itself stopped a request, or never started it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Stop {
    End,
    Cost,
    Requests,
    Limit,
    Person,
    Gone,
    Secret,
    Goal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    id: Uuid,
    /// The draft in To do, or the goal and its task: one of the two.
    todo: Option<Uuid>,
    goal: Option<Uuid>,
    task: Option<Uuid>,
    project: Uuid,
    title: String,
    mode: Mode,
    agent: String,
    /// The agent it ran on, when the queue's other agent took it.
    ran: Option<String>,
    request: Option<Uuid>,
    thread: Option<Uuid>,
    started_at: Option<f64>,
    ended_at: Option<f64>,
    cost: Option<f64>,
    active_ms: Option<f64>,
    stage: Option<Stage>,
    wait_until: Option<f64>,
    stop: Option<Stop>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Night {
    id: Uuid,
    phase: Phase,
    items: Vec<Item>,
    /// "now", or a time of day (`HH:MM`).
    start: String,
    end: String,
    at_once: u32,
    max_requests: u32,
    max_cost: Option<f64>,
    /// The agent it may go on with when a request's own is at its limit. None: never another agent.
    other: Option<String>,
    start_at: Option<f64>,
    end_at: Option<f64>,
    started_at: Option<f64>,
    ended_at: Option<f64>,
    seen_at: Option<f64>,
    why: Option<Why>,
    /// The report was marked done in Needs you.
    read: bool,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u64,
    night: Option<Night>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    night: Option<Night>,
    set_aside: bool,
    locked: bool,
}

fn storage() -> Failure {
    Failure::new("storage", "Vix Code couldn't save the night shift.")
}

fn is_time(text: &str) -> bool {
    let part = |range: std::ops::Range<usize>, below: u32| {
        text.get(range)
            .filter(|digits| digits.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|digits| digits.parse::<u32>().ok())
            .is_some_and(|number| number < below)
    };
    text.len() == 5 && text.as_bytes()[2] == b':' && part(0..2, 24) && part(3..5, 60)
}

/// An agent's kind, as the engine names them: letters, digits and dashes.
fn is_agent(text: &str) -> bool {
    (1..=40).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn is_amount(number: Option<f64>) -> bool {
    number.is_none_or(|number| number.is_finite() && number >= 0.0)
}

fn valid(night: &Night) -> bool {
    let mut ids = HashSet::new();
    let mut sources = HashSet::new();
    night.items.len() <= MAX_ITEMS
        && (night.start == "now" || is_time(&night.start))
        && is_time(&night.end)
        && (1..=MAX_AT_ONCE).contains(&night.at_once)
        && (1..=MAX_ITEMS as u32).contains(&night.max_requests)
        && night.max_cost.is_none_or(|cost| cost > 0.0 && cost <= MAX_COST)
        && night.other.as_deref().is_none_or(is_agent)
        && [night.start_at, night.end_at, night.started_at, night.ended_at, night.seen_at]
            .into_iter()
            .all(is_amount)
        && night.items.iter().all(|item| {
            let source = match (item.todo, item.goal, item.task) {
                (Some(todo), None, None) => Some(todo),
                (None, Some(_), Some(task)) => Some(task),
                _ => None,
            };
            ids.insert(item.id)
                && source.is_some_and(|source| sources.insert(source))
                && !item.title.trim().is_empty()
                && item.title.encode_utf16().count() <= TITLE
                && is_agent(&item.agent)
                && item.ran.as_deref().is_none_or(is_agent)
                && [item.started_at, item.ended_at, item.cost, item.active_ms, item.wait_until]
                    .into_iter()
                    .all(is_amount)
        })
}

fn load(file: &Path) -> Loaded {
    let locked = || Loaded {
        locked: true,
        ..Loaded::default()
    };
    let Ok(metadata) = std::fs::metadata(file) else {
        return Loaded::default();
    };
    if metadata.len() as usize <= MAX_BYTES {
        // A file that can't be read now (not a damaged one) stays where it is, and nothing is written over it.
        let Ok(data) = std::fs::read(file) else {
            return locked();
        };
        let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
        if value["version"].as_u64().is_some_and(|version| version > VERSION) {
            return locked();
        }
        if let Some(saved) = serde_json::from_value::<Saved>(value)
            .ok()
            .filter(|saved| saved.version == VERSION && saved.night.as_ref().is_none_or(valid))
        {
            return Loaded {
                night: saved.night,
                ..Loaded::default()
            };
        }
    }
    let aside = file.with_file_name(format!("night.damaged-{}.json", Uuid::new_v4()));
    let kept = std::fs::rename(file, aside).is_err();
    Loaded {
        night: None,
        set_aside: !kept,
        locked: kept,
    }
}

pub struct Nights {
    file: PathBuf,
    /// Set by the launch's first read: nothing is written before it, or over a newer app's file.
    writable: Mutex<bool>,
    /// The watch now on, by number; 0 when none is. A watch whose number passed ends at its next tick.
    watch: AtomicU64,
    numbers: AtomicU64,
}

impl Nights {
    pub fn new(file: PathBuf) -> Arc<Self> {
        Arc::new(Nights {
            file,
            writable: Mutex::new(false),
            watch: AtomicU64::new(0),
            numbers: AtomicU64::new(0),
        })
    }

    fn load(&self) -> Loaded {
        let mut writable = self.writable.lock().unwrap();
        let loaded = load(&self.file);
        *writable = !loaded.locked;
        loaded
    }

    fn save(&self, night: Value) -> Result<(), Failure> {
        let refused = || Failure::invalid("That night shift can't be saved.");
        let night: Option<Night> = serde_json::from_value(night).map_err(|_| refused())?;
        if !night.as_ref().is_none_or(valid) {
            return Err(refused());
        }
        let data = serde_json::to_vec(&Saved { version: VERSION, night }).map_err(|_| storage())?;
        // Held while writing, so two saves land in the order they came.
        let writable = self.writable.lock().unwrap();
        if !*writable {
            return Err(Failure::new(
                "nightReadOnly",
                "This version of Vix Code can't read your night shift, so it left it as it is. Update it to see it.",
            ));
        }
        write_atomically(&self.file, &data).map_err(|_| storage())
    }

    /// Turns the watch on (its number) or off (`None`); nothing changes when it's already as asked.
    fn set_watch(&self, on: bool) -> Option<u64> {
        if !on {
            self.watch.store(0, Ordering::SeqCst);
            return None;
        }
        let next = self.numbers.fetch_add(1, Ordering::SeqCst) + 1;
        self.watch
            .compare_exchange(0, next, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| next)
    }

    fn watches(&self, number: u64) -> bool {
        self.watch.load(Ordering::SeqCst) == number
    }
}

#[tauri::command]
pub fn night_load(app: AppHandle, store: State<'_, Arc<Nights>>) -> Loaded {
    store.set_watch(false);
    crate::power::queue(&app, false);
    store.load()
}

#[tauri::command]
pub fn night_save(store: State<'_, Arc<Nights>>, night: Value) -> Result<(), Failure> {
    store.save(night)
}

/// While the queue is on: the computer stays awake, and the window hears `night://tick`.
#[tauri::command]
pub fn night_watch(app: AppHandle, store: State<'_, Arc<Nights>>, on: bool) {
    crate::power::queue(&app, on);
    let Some(number) = store.set_watch(on) else {
        return;
    };
    let store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(TICK).await;
            if !store.watches(number) {
                break;
            }
            let _ = app.emit("night://tick", ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vix-night-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Folder(path)
        }
        fn store(&self) -> Arc<Nights> {
            let store = Nights::new(self.0.join("night.json"));
            store.load();
            store
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn id(n: u32) -> String {
        format!("00000000-0000-4000-8000-{n:012}")
    }

    fn item(n: u32) -> Value {
        json!({ "id": id(n), "todo": id(n + 1), "goal": null, "task": null, "project": id(1), "title": "Move billing", "mode": "auto",
            "agent": "claudeCode", "ran": null, "request": id(n + 2), "thread": id(n + 3), "startedAt": 1_766_000_000_000u64, "endedAt": null,
            "cost": 1.25, "activeMs": 60_000, "stage": "running", "waitUntil": null, "stop": null })
    }

    /// As app/src/model/night.ts sends one.
    fn night() -> Value {
        json!({ "id": id(900), "phase": "on", "items": [item(10), item(20)], "start": "now", "end": "07:00", "atOnce": 2, "maxRequests": 10,
            "maxCost": 20.0, "other": null, "startAt": 1_766_000_000_000u64, "endAt": 1_766_030_000_000u64, "startedAt": 1_766_000_000_000u64,
            "endedAt": null, "seenAt": 1_766_000_000_000u64, "why": null, "read": false })
    }

    #[test]
    fn a_night_comes_back_as_it_was_saved_in_a_file_only_its_owner_reads() {
        let folder = Folder::new();
        assert!(folder.store().load().night.is_none());
        folder.store().save(night()).unwrap();
        let loaded = folder.store().load().night.unwrap();
        assert_eq!(loaded.phase, Phase::On);
        assert_eq!(loaded.items[1].stage, Some(Stage::Running));
        assert_eq!(loaded.items[0].cost, Some(1.25));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(folder.0.join("night.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1, "no temporary file stays");
        folder.store().save(Value::Null).unwrap();
        assert!(folder.store().load().night.is_none());
    }

    #[test]
    fn a_night_out_of_bounds_is_refused_and_the_file_stays() {
        let folder = Folder::new();
        let store = folder.store();
        store.save(night()).unwrap();
        let before = std::fs::read(folder.0.join("night.json")).unwrap();
        let change = |edit: &dyn Fn(&mut Value)| {
            let mut value = night();
            edit(&mut value);
            value
        };
        for wrong in [
            json!([]),
            change(&|n| n["atOnce"] = json!(0)),
            change(&|n| n["atOnce"] = json!(5)),
            change(&|n| n["maxRequests"] = json!(51)),
            change(&|n| n["maxCost"] = json!(0)),
            change(&|n| n["end"] = json!("24:00")),
            change(&|n| n["end"] = json!("7:00")),
            change(&|n| n["start"] = json!("later")),
            change(&|n| n["other"] = json!("codex; rm")),
            change(&|n| n["items"] = json!([item(10), item(10)])),
            change(&|n| n["items"][1]["todo"] = json!(id(11))),
            change(&|n| n["items"][0]["goal"] = json!(id(5))),
            change(&|n| n["items"][0]["todo"] = Value::Null),
            change(&|n| n["items"][0]["title"] = json!("t".repeat(201))),
            change(&|n| n["items"][0]["mode"] = json!("anything")),
            change(&|n| n["items"][0]["cost"] = json!(-1)),
            change(&|n| n["items"][0]["instruction"] = json!("words the file never holds")),
            change(&|n| n["items"] = Value::Array((0..51).map(|at| item(1_000 + at * 10)).collect())),
        ] {
            assert_eq!(store.save(wrong.clone()).unwrap_err().reason, "invalidInput", "{wrong}");
        }
        assert_eq!(std::fs::read(folder.0.join("night.json")).unwrap(), before);
    }

    #[test]
    fn a_damaged_file_is_set_aside_and_a_newer_one_is_left_alone() {
        let folder = Folder::new();
        let file = folder.0.join("night.json");
        std::fs::write(&file, b"{ not json").unwrap();
        let store = folder.store();
        assert!(store.save(night()).is_ok());
        assert_eq!(
            std::fs::read_dir(&folder.0).unwrap().count(),
            2,
            "the damaged one is kept beside it"
        );

        let newer = br#"{"version":2,"night":{"anything":true}}"#;
        std::fs::write(&file, newer).unwrap();
        let store = folder.store();
        assert!(store.load().locked);
        assert_eq!(store.save(night()).unwrap_err().reason, "nightReadOnly");
        assert_eq!(std::fs::read(&file).unwrap(), newer);
    }

    #[test]
    fn nothing_is_written_before_the_first_read() {
        let folder = Folder::new();
        let store = Nights::new(folder.0.join("night.json"));
        assert_eq!(store.save(night()).unwrap_err().reason, "nightReadOnly");
    }

    #[test]
    fn one_watch_at_a_time_and_off_ends_it() {
        let store = Nights::new(PathBuf::from("unused"));
        let first = store.set_watch(true).unwrap();
        assert!(store.watches(first));
        assert_eq!(store.set_watch(true), None, "the watch that is on stays the one");
        assert!(store.watches(first));
        store.set_watch(false);
        assert!(!store.watches(first));
        let second = store.set_watch(true).unwrap();
        assert!(store.watches(second) && !store.watches(first));
    }
}
