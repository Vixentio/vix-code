//! Trying a request in the person's own folder (`folderTryV1`): the engine puts what the request's lanes changed into the
//! project's folder, keeps the record of it on disk, and takes it out again. Nothing here reads or writes a file, and git
//! is never touched. The engine's answers are read field by field.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{change_path, AppState};
use crate::engine::{Busy, Session, REQUEST_LANES};
use crate::failure::Failure;
use crate::features::Availability;

const MOST_FILES: usize = 2_000;
const MOST_TRIES: usize = 200;

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct FolderTry {
    project: Uuid,
    threads: Vec<Uuid>,
    files: u32,
    /// Files the person changed, left as they are.
    left: Vec<String>,
}

#[derive(Deserialize)]
struct Tries {
    tries: Vec<FolderTry>,
}

fn unreadable() -> Failure {
    Failure::new("protocolMismatch", "Couldn't read the engine's answer about your folder.")
}

fn checked(tried: FolderTry) -> Result<FolderTry, Failure> {
    let fine = (1..=REQUEST_LANES).contains(&tried.threads.len())
        && tried.left.len() <= MOST_FILES
        && tried.left.iter().all(|path| change_path(path).is_ok());
    if fine {
        Ok(tried)
    } else {
        Err(unreadable())
    }
}

fn answer(raw: Value) -> Result<FolderTry, Failure> {
    checked(serde_json::from_value(raw).map_err(|_| unreadable())?)
}

fn answers(raw: Value) -> Result<Vec<FolderTry>, Failure> {
    let Tries { tries } = serde_json::from_value(raw).map_err(|_| unreadable())?;
    tries.into_iter().take(MOST_TRIES).map(checked).collect()
}

fn offered(session: &Session) -> Result<(), Failure> {
    if session.features.folder_try == Availability::Available {
        Ok(())
    } else {
        Err(Failure::new(
            "protocolMismatch",
            "Update the engine to try a request in your folder.",
        ))
    }
}

/// Puts the request's changes into its project's folder, or brings them up to date there.
#[tauri::command]
pub async fn folder_try(state: State<'_, AppState>, threads: Vec<Uuid>) -> Result<FolderTry, Failure> {
    // As Publish: one writer at a time, and an engine restart never interrupts it.
    let _git = crate::git_panel::WRITER.lock().await;
    let _writing = state.engine.busy(Busy::Publishing);
    let session = state.engine.session().await?;
    offered(&session)?;
    answer(session.review("folder.try", &threads, json!({}), &state.projects).await?)
}

/// Takes out of the project's folder what was put in. Also for a project that isn't in Vix Code any more.
#[tauri::command]
pub async fn folder_put_back(state: State<'_, AppState>, project: Uuid) -> Result<FolderTry, Failure> {
    let _git = crate::git_panel::WRITER.lock().await;
    let _writing = state.engine.busy(Busy::Publishing);
    let session = state.engine.session().await?;
    offered(&session)?;
    answer(
        session
            .request("folder.putBack", json!({ "project": project }), Some(Duration::from_secs(120)))
            .await?,
    )
}

/// What is in a project's folder now.
#[tauri::command]
pub async fn folder_tries(state: State<'_, AppState>) -> Result<Vec<FolderTry>, Failure> {
    let session = state.engine.session().await?;
    offered(&session)?;
    answers(session.request("folder.tries", json!({}), Some(Duration::from_secs(20))).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_read_field_by_field() {
        let tried = json!({"project":Uuid::new_v4(),"threads":[Uuid::new_v4()],"files":2,"left":["src/a.ts"]});
        let mut extra = tried.clone();
        extra["root"] = json!("/Users/someone/project");
        assert_eq!(serde_json::to_value(answer(extra.clone()).unwrap()).unwrap(), tried);
        assert_eq!(
            serde_json::to_value(answers(json!({"tries":[extra]})).unwrap()).unwrap(),
            json!([tried])
        );
        for (field, value) in [
            ("project", json!("acme")),
            ("threads", json!([])),
            ("threads", json!(vec![Uuid::new_v4(); REQUEST_LANES + 1])),
            ("files", json!(-1)),
            ("left", json!(null)),
            ("left", json!(["../out"])),
            ("left", json!(["/etc/hosts"])),
        ] {
            let mut wrong = tried.clone();
            wrong[field] = value.clone();
            assert_eq!(answer(wrong).unwrap_err().reason, "protocolMismatch", "{field}: {value}");
        }
    }
}
