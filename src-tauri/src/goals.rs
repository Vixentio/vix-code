//! Goals (docs/goals.md): one outcome that takes several requests, with its tasks and notes, in `goals.json` beside
//! `requests.json`. Nothing here reaches the engine or the network. A goal shared with a team (`share`) lives on the
//! team's server; this file keeps it as last seen, with the parts only this computer has.
//!
//! The webview sends every goal it holds; Rust checks each field, bounds it and writes the file whole (owner-only,
//! renamed into place). A damaged file is set aside, never fatal. A file a newer Vix Code wrote is left exactly as it
//! is: the page then says so and keeps goals read-only.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use uuid::Uuid;

use crate::failure::Failure;
use crate::restore::write_atomically;

/// The newest file this app reads. Each file is written as the oldest version that holds it (`version_of`): 1, which
/// every Vix Code reads; 2 with a limit or a template; 3 with a goal shared with a team.
const VERSION: u64 = 3;
/// The whole file.
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_GOALS: usize = 100;
const MAX_TASKS: usize = 200;
const MAX_NOTES: usize = 100;
const MAX_SKIPPED: usize = 200;
const MAX_TEMPLATES: usize = 20;
const MAX_DOLLARS: f64 = 100_000.0;
const MAX_REQUESTS: u32 = 1_000;
/// Characters as the page counts them (UTF-16), as `GOAL_LIMITS` in app/src/model/goals.ts has them.
const NAME: usize = 120;
const WORDS: usize = 4_000;
const NOTE: usize = 20_000;
const KEY: usize = 300;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum TaskState {
    Todo,
    Working,
    Review,
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum NoteKind {
    Note,
    Plan,
    Decision,
    Finding,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Task {
    id: Uuid,
    text: String,
    request: Option<Uuid>,
    share: Option<Uuid>,
    set: Option<TaskState>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    request: Uuid,
    item: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Note {
    id: Uuid,
    title: String,
    text: String,
    kind: NoteKind,
    include: bool,
    from: Option<Source>,
    at: f64,
    /// Of a shared goal: a note the person hasn't given the team.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    here: bool,
}

/// What the person lets the goal use: dollars its agents report, requests, or both. `spent` and `started` are what
/// requests that are gone from the goal had used, so removing one makes no room.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Limit {
    dollars: Option<f64>,
    requests: Option<u32>,
    spent: f64,
    started: u32,
}

/// A goal to start again from: titles and descriptions, and nothing else a goal holds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    id: Uuid,
    name: String,
    outcome: String,
    tasks: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Goal {
    id: Uuid,
    name: String,
    outcome: String,
    due: Option<String>,
    project: Option<Uuid>,
    at: f64,
    tasks: Vec<Task>,
    notes: Vec<Note>,
    skipped: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    limit: Option<Limit>,
    /// The team it's shared with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    share: Option<Uuid>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u64,
    goals: Vec<Goal>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    templates: Vec<Template>,
}

/// What the page gets: the goals, and whether a damaged file was set aside or one this app can't read (a newer
/// app's) was left alone.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    goals: Vec<Goal>,
    templates: Vec<Template>,
    set_aside: bool,
    locked: bool,
}

fn storage() -> Failure {
    Failure::new("storage", "Vix Code couldn't save its goals.")
}

fn fits(text: &str, limit: usize) -> bool {
    text.encode_utf16().count() <= limit
}

/// A day, `YYYY-MM-DD`; the page checks that a calendar has it.
pub(crate) fn is_day(text: &str) -> bool {
    text.len() == 10
        && text
            .bytes()
            .enumerate()
            .all(|(at, byte)| if at == 4 || at == 7 { byte == b'-' } else { byte.is_ascii_digit() })
}

fn version_of(goals: &[Goal], templates: &[Template]) -> u64 {
    if goals
        .iter()
        .any(|goal| goal.share.is_some() || goal.notes.iter().any(|note| note.here))
    {
        3
    } else if !templates.is_empty() || goals.iter().any(|goal| goal.limit.is_some()) {
        2
    } else {
        1
    }
}

fn valid(goals: &[Goal]) -> bool {
    let mut ids = HashSet::new();
    let mut owned: HashSet<Uuid> = HashSet::new();
    goals.len() <= MAX_GOALS
        && goals.iter().all(|goal| {
            // A request belongs to one goal at most; several tasks of that goal may point at it.
            let requests: HashSet<Uuid> = goal.tasks.iter().filter_map(|task| task.request).collect();
            ids.insert(goal.id)
                && requests.iter().all(|request| owned.insert(*request))
                && !goal.name.trim().is_empty()
                && fits(&goal.name, NAME)
                && fits(&goal.outcome, WORDS)
                && goal.due.as_deref().is_none_or(is_day)
                && goal.tasks.len() <= MAX_TASKS
                && goal
                    .tasks
                    .iter()
                    .all(|task| ids.insert(task.id) && !task.text.trim().is_empty() && fits(&task.text, WORDS))
                && goal.notes.len() <= MAX_NOTES
                && goal.notes.iter().all(|note| {
                    ids.insert(note.id)
                        && fits(&note.title, NAME)
                        && fits(&note.text, NOTE)
                        && note.from.as_ref().is_none_or(|from| fits(&from.item, KEY))
                })
                && goal.skipped.len() <= MAX_SKIPPED
                && goal.skipped.iter().all(|key| fits(key, KEY))
                && goal.limit.as_ref().is_none_or(|limit| {
                    (limit.dollars.is_some() || limit.requests.is_some())
                        && limit.dollars.is_none_or(|dollars| dollars > 0.0 && dollars <= MAX_DOLLARS)
                        && limit.requests.is_none_or(|requests| (1..=MAX_REQUESTS).contains(&requests))
                        && (0.0..1e9).contains(&limit.spent)
                })
        })
}

fn valid_templates(templates: &[Template]) -> bool {
    let mut ids = HashSet::new();
    templates.len() <= MAX_TEMPLATES
        && templates.iter().all(|template| {
            ids.insert(template.id)
                && !template.name.trim().is_empty()
                && fits(&template.name, NAME)
                && fits(&template.outcome, WORDS)
                && template.tasks.len() <= MAX_TASKS
                && template.tasks.iter().all(|task| !task.trim().is_empty() && fits(task, WORDS))
        })
}

fn load(file: &Path) -> Loaded {
    let Ok(metadata) = std::fs::metadata(file) else {
        return Loaded::default();
    };
    if metadata.len() as usize <= MAX_BYTES {
        // A file that can't be read now (not a damaged one) stays where it is, and nothing is written over it.
        let Ok(data) = std::fs::read(file) else {
            return Loaded {
                locked: true,
                ..Loaded::default()
            };
        };
        let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
        if value["version"].as_u64().is_some_and(|version| version > VERSION) {
            return Loaded {
                locked: true,
                ..Loaded::default()
            };
        }
        if let Some(saved) = serde_json::from_value::<Saved>(value)
            .ok()
            .filter(|saved| (1..=VERSION).contains(&saved.version) && valid(&saved.goals) && valid_templates(&saved.templates))
        {
            return Loaded {
                goals: saved.goals,
                templates: saved.templates,
                ..Loaded::default()
            };
        }
    }
    let aside = file.with_file_name(format!("goals.damaged-{}.json", Uuid::new_v4()));
    // It couldn't be moved: it stays, and nothing is written over it.
    let kept = std::fs::rename(file, aside).is_err();
    Loaded {
        set_aside: !kept,
        locked: kept,
        ..Loaded::default()
    }
}

pub struct Goals {
    file: PathBuf,
    /// Set by the launch's first read: nothing is written before it, or over a newer app's file.
    writable: Mutex<bool>,
}

impl Goals {
    pub fn new(file: PathBuf) -> Arc<Self> {
        Arc::new(Goals {
            file,
            writable: Mutex::new(false),
        })
    }

    fn load(&self) -> Loaded {
        let mut writable = self.writable.lock().unwrap();
        let loaded = load(&self.file);
        *writable = !loaded.locked;
        loaded
    }

    fn save(&self, goals: Value, templates: Value) -> Result<(), Failure> {
        let invalid = || Failure::invalid("Those goals can't be saved.");
        let goals: Vec<Goal> = serde_json::from_value(goals).map_err(|_| invalid())?;
        let templates: Vec<Template> = serde_json::from_value(templates).map_err(|_| invalid())?;
        if !valid(&goals) || !valid_templates(&templates) {
            return Err(invalid());
        }
        let saved = Saved {
            version: version_of(&goals, &templates),
            goals,
            templates,
        };
        let data = serde_json::to_vec(&saved).map_err(|_| storage())?;
        if data.len() > MAX_BYTES {
            return Err(Failure::new(
                "goalsTooLarge",
                "Vix Code's goals are too large to save. Shorten or remove some notes.",
            ));
        }
        // Held while writing, so two saves land in the order they came.
        let writable = self.writable.lock().unwrap();
        if !*writable {
            return Err(Failure::new(
                "goalsReadOnly",
                "This version of Vix Code can't read your goals, so it left them as they are. Update it to see them.",
            ));
        }
        write_atomically(&self.file, &data).map_err(|_| storage())
    }
}

#[tauri::command]
pub fn goals_load(store: State<'_, Arc<Goals>>) -> Loaded {
    store.load()
}

#[tauri::command]
pub fn goals_save(store: State<'_, Arc<Goals>>, goals: Value, templates: Value) -> Result<(), Failure> {
    store.save(goals, templates)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vix-goals-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Folder(path)
        }
        fn file(&self) -> PathBuf {
            self.0.join("goals.json")
        }
        fn store(&self) -> Arc<Goals> {
            let store = Goals::new(self.file());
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

    /// As app/src/model/goals.ts sends one.
    fn goal(n: u32) -> Value {
        json!({
            "id": id(n), "name": "Move billing", "outcome": "Every invoice uses the new API.", "due": "2027-01-20", "project": null, "at": 1_766_000_000_000u64,
            "tasks": [{ "id": id(n + 1), "text": "Webhooks", "request": id(n + 2), "share": null, "set": null }],
            "notes": [{ "id": id(n + 3), "title": "Keep both", "text": "Until March.", "kind": "decision", "include": true,
                "from": { "request": id(n + 2), "item": "a:1" }, "at": 2 }],
            "skipped": [format!("{}:a:2", id(n + 2))],
        })
    }

    #[test]
    fn goals_come_back_as_they_were_saved_in_a_file_only_its_owner_reads() {
        let folder = Folder::new();
        assert!(folder.store().load().goals.is_empty());
        folder.store().save(json!([goal(10), goal(20)]), json!([])).unwrap();
        let loaded = folder.store().load();
        assert_eq!(loaded.goals.len(), 2);
        assert_eq!(serde_json::to_value(&loaded.goals[0].tasks).unwrap(), goal(10)["tasks"]);
        assert_eq!(serde_json::to_value(loaded.goals[0].notes[0].kind).unwrap(), "decision");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(folder.file()).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1, "no temporary file stays");
    }

    #[test]
    fn a_goal_out_of_bounds_is_refused_and_the_file_stays() {
        let folder = Folder::new();
        let store = folder.store();
        store.save(json!([goal(10)]), json!([])).unwrap();
        let before = std::fs::read(folder.file()).unwrap();
        let change = |edit: &dyn Fn(&mut Value)| {
            let mut value = goal(30);
            edit(&mut value);
            json!([value])
        };
        for wrong in [
            json!({}),
            json!([goal(10), goal(10)]),
            change(&|g| g["name"] = json!(" ")),
            change(&|g| g["name"] = json!("n".repeat(121))),
            change(&|g| g["outcome"] = json!("o".repeat(4_001))),
            change(&|g| g["due"] = json!("soon")),
            change(&|g| g["project"] = json!("/Users/someone/app")),
            change(&|g| g["tasks"][0]["text"] = json!("")),
            change(&|g| g["tasks"][0]["set"] = json!("later")),
            change(&|g| g["notes"][0]["text"] = json!("n".repeat(20_001))),
            change(&|g| g["token"] = json!("x")),
            Value::Array((0..101).map(|n| goal(1_000 + n * 10)).collect()),
        ] {
            assert_eq!(store.save(wrong, json!([])).unwrap_err().reason, "invalidInput");
        }
        assert_eq!(std::fs::read(folder.file()).unwrap(), before);
    }

    #[test]
    fn a_request_belongs_to_one_goal_at_most() {
        let folder = Folder::new();
        let (first, mut second) = (goal(10), goal(20));
        second["tasks"][0]["request"] = first["tasks"][0]["request"].clone();
        assert!(folder.store().save(json!([first, second]), json!([])).is_err());
        // Several tasks of one goal may be one request's: a coordinator takes them together.
        let mut both = goal(40);
        let mut other = both["tasks"][0].clone();
        other["id"] = json!(id(99));
        both["tasks"].as_array_mut().unwrap().push(other);
        folder.store().save(json!([both]), json!([])).unwrap();
    }

    fn written(folder: &Folder) -> Value {
        serde_json::from_slice(&std::fs::read(folder.file()).unwrap()).unwrap()
    }

    #[test]
    fn a_limit_comes_back_and_only_a_file_that_needs_it_is_a_newer_one() {
        let folder = Folder::new();
        let store = folder.store();
        store.save(json!([goal(10)]), json!([])).unwrap();
        let plain = written(&folder);
        assert_eq!(plain["version"], 1);
        assert!(plain.get("templates").is_none() && plain["goals"][0].get("limit").is_none());

        let with = |limit: Value| {
            let mut value = goal(10);
            value["limit"] = limit;
            json!([value])
        };
        let limit = json!({ "dollars": 12.5, "requests": 8, "spent": 0.75, "started": 1 });
        store.save(with(limit.clone()), json!([])).unwrap();
        assert_eq!(written(&folder)["version"], 2);
        assert_eq!(serde_json::to_value(&folder.store().load().goals[0].limit).unwrap(), limit);
        for wrong in [
            json!({ "dollars": null, "requests": null, "spent": 0, "started": 0 }),
            json!({ "dollars": 0, "requests": null, "spent": 0, "started": 0 }),
            json!({ "dollars": -1, "requests": 2, "spent": 0, "started": 0 }),
            json!({ "dollars": 1e9, "requests": null, "spent": 0, "started": 0 }),
            json!({ "dollars": null, "requests": 0, "spent": 0, "started": 0 }),
            json!({ "dollars": null, "requests": 1.5, "spent": 0, "started": 0 }),
            json!({ "dollars": null, "requests": 2, "spent": -1, "started": 0 }),
            json!({ "dollars": null, "requests": 2, "spent": 0, "started": 0, "raised": true }),
        ] {
            assert!(store.save(with(wrong), json!([])).is_err());
        }
        // Back to a file every Vix Code reads.
        store.save(json!([goal(10)]), json!([])).unwrap();
        assert_eq!(written(&folder), plain);
    }

    #[test]
    fn a_goal_shared_with_a_team_keeps_its_team_and_the_notes_only_this_computer_has() {
        let folder = Folder::new();
        let store = folder.store();
        let mut shared = goal(10);
        shared["share"] = json!(id(90));
        shared["notes"][0]["here"] = json!(true);
        store.save(json!([shared, goal(20)]), json!([])).unwrap();
        assert_eq!(written(&folder)["version"], 3);
        let loaded = serde_json::to_value(folder.store().load().goals).unwrap();
        assert_eq!(
            (&loaded[0]["share"], &loaded[0]["notes"][0]["here"]),
            (&shared["share"], &json!(true))
        );
        assert!(loaded[1].get("share").is_none() && loaded[1]["notes"][0].get("here").is_none());
        shared["share"] = json!("Acme");
        assert!(store.save(json!([shared]), json!([])).is_err());
        store.save(json!([goal(20)]), json!([])).unwrap();
        assert_eq!(written(&folder)["version"], 1);
    }

    #[test]
    fn a_template_keeps_titles_and_descriptions_and_takes_nothing_else() {
        let folder = Folder::new();
        let store = folder.store();
        let template = json!({ "id": id(1), "name": "Release", "outcome": "It is out.", "tasks": ["Notes\nWhat changed."] });
        store.save(json!([]), json!([template])).unwrap();
        assert_eq!(serde_json::to_value(&folder.store().load().templates).unwrap(), json!([template]));
        for (field, value) in [
            ("name", json!(" ")),
            ("tasks", json!([""])),
            ("tasks", json!([{ "text": "Notes", "request": id(2) }])),
            ("notes", json!(["who said what"])),
            ("project", json!(id(3))),
            ("results", json!([])),
        ] {
            let mut wrong = template.clone();
            wrong[field] = value;
            assert_eq!(store.save(json!([]), json!([wrong])).unwrap_err().reason, "invalidInput", "{field}");
        }
        assert!(store.save(json!([]), json!([template, template])).is_err());
        let many: Vec<_> = (0..21)
            .map(|n| json!({ "id": id(n), "name": "n", "outcome": "", "tasks": [] }))
            .collect();
        assert!(store.save(json!([]), json!(many)).is_err());
    }

    #[test]
    fn a_damaged_file_is_set_aside_and_goals_start_fresh() {
        let folder = Folder::new();
        std::fs::write(folder.file(), b"{\"version\":1,\"goals\":[{").unwrap();
        let store = Goals::new(folder.file());
        let loaded = store.load();
        assert!(loaded.set_aside && !loaded.locked && loaded.goals.is_empty());
        let aside = std::fs::read_dir(&folder.0).unwrap().next().unwrap().unwrap();
        assert!(aside.file_name().to_string_lossy().starts_with("goals.damaged-"));
        store.save(json!([goal(10)]), json!([])).unwrap();
        assert!(!store.load().set_aside);
    }

    #[test]
    fn a_newer_apps_file_is_left_exactly_as_it_is() {
        let folder = Folder::new();
        let newer = br#"{"version":4,"goals":[{"id":"later"}],"more":true}"#;
        std::fs::write(folder.file(), newer).unwrap();
        let store = Goals::new(folder.file());
        assert!(store.load().locked);
        assert_eq!(store.save(json!([goal(10)]), json!([])).unwrap_err().reason, "goalsReadOnly");
        assert_eq!(std::fs::read(folder.file()).unwrap(), newer);
    }

    #[test]
    fn nothing_is_written_before_the_file_was_read() {
        let folder = Folder::new();
        assert_eq!(
            Goals::new(folder.file()).save(json!([]), json!([])).unwrap_err().reason,
            "goalsReadOnly"
        );
        assert!(!folder.file().exists());
    }
}
