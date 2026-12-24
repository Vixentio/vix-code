//! Scheduled tasks: what the person wrote for an agent to do every day, week or month in one project, in
//! `scheduled.json` beside `requests.json`. It stays on this computer. A run is an ordinary request in that project.
//!
//! The window decides when one is due and starts it (app/src/model/scheduled.ts, app/src/scheduledStore.ts). Rust checks
//! and writes the file whole, and ticks while one is on: a timer in a hidden window can be held back, an event can't.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::failure::Failure;
use crate::restore::write_atomically;

const VERSION: u64 = 1;
const MAX_BYTES: usize = 2 * 1024 * 1024;
/// As `SCHEDULED_LIMITS` in app/src/model/scheduled.ts has them.
const MAX_TASKS: usize = 50;
const MAX_RUNS: usize = 20;
const TITLE: usize = 120;
const TEXT: usize = 8_000;
const TICK: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Repeat {
    Hourly,
    Daily,
    Weekdays,
    Weekly,
    Monthly,
}

/// "Never ask" isn't one of them: nobody is there to say yes to it when a run starts.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    AlwaysAsk,
    Auto,
}

/// Why a run that was due made no request.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Why {
    /// The run before it was still at work.
    Busy,
    /// Its project is no longer in Vix Code.
    Gone,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Run {
    at: f64,
    request: Option<Uuid>,
    why: Option<Why>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Task {
    id: Uuid,
    title: String,
    text: String,
    project: Uuid,
    agent: String,
    mode: Mode,
    repeat: Repeat,
    hour: u8,
    minute: u8,
    /// 0 is Sunday.
    weekday: u8,
    /// Day of the month; a shorter month runs on its last day.
    day: u8,
    enabled: bool,
    created_at: f64,
    next_at: f64,
    /// Newest first.
    runs: Vec<Run>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Saved {
    version: u64,
    tasks: Vec<Task>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    tasks: Vec<Task>,
    /// A newer app's file, or one that couldn't be read: left as it is, and nothing is written.
    locked: bool,
}

fn storage() -> Failure {
    Failure::new(
        "storage",
        "Vix Code couldn't save your scheduled tasks. Check the free space on this computer.",
    )
}

fn is_agent(text: &str) -> bool {
    (1..=40).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn is_time(number: f64) -> bool {
    number.is_finite() && number >= 0.0
}

fn valid(tasks: &[Task]) -> bool {
    let mut ids = HashSet::new();
    let words = |text: &str, most: usize| !text.trim().is_empty() && text.encode_utf16().count() <= most;
    tasks.len() <= MAX_TASKS
        && tasks.iter().all(|task| {
            ids.insert(task.id)
                && words(&task.title, TITLE)
                && words(&task.text, TEXT)
                && is_agent(&task.agent)
                && task.hour < 24
                && task.minute < 60
                && task.weekday < 7
                && (1..=31).contains(&task.day)
                && is_time(task.created_at)
                && is_time(task.next_at)
                && task.runs.len() <= MAX_RUNS
                && task.runs.iter().all(|run| is_time(run.at))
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
            .filter(|saved| saved.version == VERSION && valid(&saved.tasks))
        {
            return Loaded {
                tasks: saved.tasks,
                locked: false,
            };
        }
    }
    let aside = file.with_file_name(format!("scheduled.damaged-{}.json", Uuid::new_v4()));
    Loaded {
        locked: std::fs::rename(file, aside).is_err(),
        ..Loaded::default()
    }
}

pub struct ScheduledTasks {
    file: PathBuf,
    /// Set by the launch's first read: nothing is written before it, or over a newer app's file.
    writable: Mutex<bool>,
    /// Whether a task is on, so the window is told the time.
    on: AtomicBool,
    ticking: AtomicBool,
}

impl ScheduledTasks {
    pub fn new(file: PathBuf) -> Arc<Self> {
        Arc::new(ScheduledTasks {
            file,
            writable: Mutex::new(false),
            on: AtomicBool::new(false),
            ticking: AtomicBool::new(false),
        })
    }

    fn load(&self) -> Loaded {
        let mut writable = self.writable.lock().unwrap();
        let loaded = load(&self.file);
        *writable = !loaded.locked;
        self.on.store(loaded.tasks.iter().any(|task| task.enabled), Ordering::SeqCst);
        loaded
    }

    fn save(&self, tasks: Value) -> Result<(), Failure> {
        let tasks: Vec<Task> = serde_json::from_value(tasks)
            .ok()
            .filter(|tasks: &Vec<Task>| valid(tasks))
            .ok_or_else(|| Failure::invalid("That scheduled task can't be saved."))?;
        let on = tasks.iter().any(|task| task.enabled);
        let data = serde_json::to_vec(&Saved { version: VERSION, tasks }).map_err(|_| storage())?;
        // Held while writing, so two saves land in the order they came.
        let writable = self.writable.lock().unwrap();
        if !*writable {
            return Err(Failure::new(
                "scheduledReadOnly",
                "This version of Vix Code can't read your scheduled tasks, so it left them as they are. Update it to see them.",
            ));
        }
        write_atomically(&self.file, &data).map_err(|_| storage())?;
        self.on.store(on, Ordering::SeqCst);
        Ok(())
    }
}

#[tauri::command]
pub fn scheduled_load(app: AppHandle, store: State<'_, Arc<ScheduledTasks>>) -> Loaded {
    if !store.ticking.swap(true, Ordering::SeqCst) {
        let store = store.inner().clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(TICK).await;
                if store.on.load(Ordering::SeqCst) {
                    let _ = app.emit("scheduled://tick", ());
                }
            }
        });
    }
    store.load()
}

#[tauri::command]
pub fn scheduled_save(store: State<'_, Arc<ScheduledTasks>>, tasks: Value) -> Result<(), Failure> {
    store.save(tasks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let folder = std::env::temp_dir().join(format!("vix-scheduled-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&folder).unwrap();
            Folder(folder)
        }
        fn store(&self) -> Arc<ScheduledTasks> {
            ScheduledTasks::new(self.0.join("scheduled.json"))
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn task() -> Value {
        json!({
            "id": Uuid::new_v4(), "title": "Update dependencies", "text": "Update the dependencies and run the tests.",
            "project": Uuid::new_v4(), "agent": "claudeCode", "mode": "auto", "repeat": "weekly", "hour": 9, "minute": 0,
            "weekday": 1, "day": 1, "enabled": true, "createdAt": 1.0, "nextAt": 2.0,
            "runs": [{ "at": 1.0, "request": Uuid::new_v4(), "why": null }, { "at": 1.0, "request": null, "why": "busy" }],
        })
    }

    #[test]
    fn tasks_come_back_as_saved_and_turn_the_tick_on() {
        let folder = Folder::new();
        let store = folder.store();
        assert_eq!(store.save(json!([])).unwrap_err().reason, "scheduledReadOnly");
        assert!(store.load().tasks.is_empty());
        let saved = json!([task()]);
        store.save(saved.clone()).unwrap();
        assert!(store.on.load(Ordering::SeqCst));
        let loaded = serde_json::to_value(folder.store().load()).unwrap();
        assert_eq!(loaded, json!({ "tasks": saved, "locked": false }));
        store.save(json!([])).unwrap();
        assert!(!store.on.load(Ordering::SeqCst));
    }

    #[test]
    fn a_task_out_of_bounds_is_refused_and_the_file_stays() {
        let folder = Folder::new();
        let store = folder.store();
        store.load();
        let good = json!([task()]);
        store.save(good.clone()).unwrap();
        for (key, value) in [
            ("hour", json!(24)),
            ("minute", json!(60)),
            ("weekday", json!(7)),
            ("day", json!(0)),
            ("text", json!(" ")),
            ("text", json!("a".repeat(TEXT + 1))),
            ("mode", json!("bypassPermissions")),
            ("agent", json!("../x")),
            ("nextAt", json!(-1)),
            ("extra", json!(1)),
        ] {
            let mut bad = task();
            bad[key] = value;
            assert!(store.save(json!([bad])).is_err(), "{key}");
        }
        assert_eq!(serde_json::to_value(folder.store().load()).unwrap()["tasks"], good);
    }

    #[test]
    fn a_damaged_file_is_set_aside_and_a_newer_one_is_left_alone() {
        let folder = Folder::new();
        let file = folder.0.join("scheduled.json");
        std::fs::write(&file, b"{ not json").unwrap();
        let store = folder.store();
        assert!(!store.load().locked);
        assert!(!file.exists());
        std::fs::write(&file, br#"{"version":2,"tasks":[]}"#).unwrap();
        let store = folder.store();
        assert!(store.load().locked);
        assert!(store.save(json!([])).is_err());
        assert!(file.exists());
    }
}
