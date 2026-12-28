//! The project file's `teardown` (`teardownV1`): it runs in a lane's copy just before the engine removes the copy, when
//! the person trusted exactly that file (the same digest as `setup`'s). The engine runs it, confined like `setup` and for
//! at most two minutes, and says how it went; the copy goes either way. Every way a copy goes comes through here:
//! freeing an archived lane (its patch is saved before this), removing a request, the disk clean-up and a cancelled start.
//! The last ones' logs are kept, owner-only, in `<app data>/Archives/<environment>/teardowns.json`, since the copy they
//! ran in is gone.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::engine::Session;
use crate::failure::Failure;
use crate::projects::Projects;

const MAX_LINES: usize = 60;
/// Logs kept, newest first.
const MAX_LOGS: usize = 20;
const LOG_FILE: &str = "teardowns.json";
const MAX_LOG_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TeardownState {
    Done,
    Failed,
    TooLong,
    Refused,
    FileChanged,
    ScriptsChanged,
}

/// How a teardown went, with the last lines it printed (the engine cleaned and redacted them).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Teardown {
    pub state: TeardownState,
    pub lines: Vec<String>,
}

/// A kept log: which lane's copy, of which project, and when.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Log {
    pub thread: Uuid,
    pub project: String,
    pub at: u64,
    #[serde(flatten)]
    pub teardown: Teardown,
}

/// The kept logs, newest first; none when the file isn't there or isn't ours. Read field by field, bounded again.
pub(crate) fn logs(folder: &Path) -> Vec<Log> {
    let path = folder.join(LOG_FILE);
    let whole = std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_file() && m.len() <= MAX_LOG_BYTES);
    let Some(kept) = whole
        .then(|| std::fs::read(&path).ok())
        .flatten()
        .and_then(|bytes| serde_json::from_slice::<Vec<Value>>(&bytes).ok())
    else {
        return Vec::new();
    };
    let log = |value: &Value| {
        Some(Log {
            thread: Uuid::parse_str(value["thread"].as_str()?).ok()?,
            project: crate::confirm::display_name(value["project"].as_str()?, 120),
            at: value["at"].as_u64()?,
            teardown: read(value)?,
        })
    };
    kept.iter().take(MAX_LOGS).filter_map(log).collect()
}

static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The logs of these lanes go.
pub(crate) fn forget(folder: &Path, threads: &[Uuid]) {
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut kept = logs(folder);
    let before = kept.len();
    kept.retain(|log| !threads.contains(&log.thread));
    if kept.len() == before {
        return;
    }
    if let Ok(bytes) = serde_json::to_vec(&kept) {
        let _ = crate::workspaces::save_private(&folder.join(LOG_FILE), &bytes);
    }
}

/// Keeps one more. A log that can't be written is let go: the copy is already gone, and nothing waits for it.
pub(crate) fn keep(folder: &Path, thread: Uuid, project: String, teardown: &Teardown) {
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |now| now.as_millis() as u64);
    let mut kept = logs(folder);
    kept.insert(
        0,
        Log {
            thread,
            project,
            at,
            teardown: teardown.clone(),
        },
    );
    kept.truncate(MAX_LOGS);
    if let Ok(bytes) = serde_json::to_vec(&kept) {
        let _ = crate::workspaces::save_private(&folder.join(LOG_FILE), &bytes);
    }
}

/// The answer's `teardown`, bounded; None when there was none or it isn't one.
fn teardown_of(answer: &Value) -> Option<Teardown> {
    read(answer.get("teardown")?)
}

fn read(value: &Value) -> Option<Teardown> {
    Some(Teardown {
        state: serde_json::from_value(value.get("state")?.clone()).ok()?,
        lines: crate::rpc::output_lines(value.get("lines"), MAX_LINES),
    })
}

impl Session {
    /// The engine removes the lane and its copy, the project's trusted teardown first. An engine without `teardownV1` is
    /// sent only the lane. `logs`: the folder the teardown's log is kept in.
    pub(crate) async fn remove_lane(&self, registry: &Projects, logs: &Path, thread: Uuid) -> Result<Option<Teardown>, Failure> {
        let mut params = json!({ "thread": thread });
        let mut deadline = Duration::from_secs(120);
        let project = self.environments.project(thread);
        if self.features.teardown == crate::features::Availability::Available {
            if let Some(digest) = project.and_then(|project| registry.approved_file(project)) {
                params["teardownSha256"] = json!(digest);
                deadline += Duration::from_secs(150);
            }
        }
        let removed = self.restoring("thread.archive", params, Some(deadline)).await?;
        self.environments.release(thread);
        let teardown = teardown_of(&removed);
        if let Some(teardown) = &teardown {
            let name = match project {
                Some(project) => registry.get(project).await.map(|project| project.name),
                None => None,
            };
            keep(logs, thread, name.unwrap_or_default(), teardown);
        }
        Ok(teardown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_teardown_is_read_field_by_field_and_bounded() {
        assert_eq!(teardown_of(&json!({ "ok": true })), None);
        assert_eq!(teardown_of(&json!({ "teardown": { "state": "exploded" } })), None);
        assert_eq!(
            teardown_of(&json!({ "teardown": { "state": "tooLong" } })),
            Some(Teardown {
                state: TeardownState::TooLong,
                lines: vec![]
            })
        );
        let lines: Vec<String> = (0..80).map(|i| format!("{i}\u{1B}{}", "x".repeat(500))).collect();
        let read = teardown_of(&json!({ "teardown": { "state": "failed", "lines": lines } })).unwrap();
        assert_eq!(read.lines.len(), MAX_LINES);
        assert!(read.lines[0].starts_with("20x") && read.lines[0].len() == 400);
        assert_eq!(serde_json::to_value(&read).unwrap()["state"], "failed");
    }

    #[test]
    fn the_last_logs_are_kept_owner_only_and_read_back_whole() {
        let folder = std::env::temp_dir().join(format!("vix-teardown-{}", Uuid::new_v4()));
        assert!(logs(&folder).is_empty());
        let threads: Vec<Uuid> = (0..MAX_LOGS + 2).map(|_| Uuid::new_v4()).collect();
        for thread in &threads {
            let teardown = Teardown {
                state: TeardownState::Failed,
                lines: vec!["no database".into()],
            };
            keep(&folder, *thread, "acme".into(), &teardown);
        }
        let kept = logs(&folder);
        assert_eq!(kept.len(), MAX_LOGS);
        assert_eq!(kept[0].thread, *threads.last().unwrap());
        assert_eq!(serde_json::to_value(&kept[0]).unwrap()["lines"], json!(["no database"]));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(folder.join(LOG_FILE)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        forget(&folder, &threads[3..]);
        assert_eq!(logs(&folder).iter().map(|log| log.thread).collect::<Vec<_>>(), [threads[2]]);
        std::fs::write(folder.join(LOG_FILE), "[{\"thread\":1}, 3]").unwrap();
        assert!(logs(&folder).is_empty());
        let _ = std::fs::remove_dir_all(&folder);
    }
}
