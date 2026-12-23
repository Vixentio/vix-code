//! The newest base in a request that isn't published yet (`syncBaseV1`): what the base has that the request hasn't,
//! getting it into the lanes' copies, and taking it out again. The engine finds the base from where the lanes started,
//! fetches it with the person's own git into a ref of its own and merges it in the copies; nothing here commits, pushes
//! or names a branch. Its answers are read field by field, so the window gets nothing the engine didn't promise.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{change_path, AppState};
use crate::engine::{Busy, Session};
use crate::failure::Failure;
use crate::features::Availability;
use crate::projects::Projects;
use crate::publish::base_branch;

/// The files the engine names at most: with `news` (its `baseNewsFiles`) and in conflict.
const MOST_NEWS_FILES: usize = 50;
const MOST_CONFLICTS: usize = 2_000;

#[derive(Debug, PartialEq, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NewsState {
    /// Origin's branch has commits the request hasn't.
    Behind,
    /// Origin's branch no longer has the commit the request started from.
    Rewritten,
    Current,
    /// The request didn't start from a branch origin has.
    NoCounterpart,
    /// It started from commits that aren't on origin yet.
    UnpushedCommits,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct BaseNews {
    state: NewsState,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    commits: Option<u32>,
    /// How many of them touch a file the request changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    touching: Option<u32>,
    files: Vec<String>,
    /// The pull request the request started from, merged into `branch` since.
    #[serde(rename = "mergedPullRequest", skip_serializing_if = "Option::is_none")]
    merged_pull_request: Option<u32>,
}

#[derive(Debug, PartialEq, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncState {
    UpToDate,
    Synced,
    Undone,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct LaneConflicts {
    thread: Uuid,
    files: Vec<String>,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct SyncAnswer {
    state: SyncState,
    branch: String,
    commit: String,
    conflicts: Vec<LaneConflicts>,
}

fn unreadable() -> Failure {
    Failure::new("protocolMismatch", "Couldn't read the engine's answer about this request's base.")
}

fn is_commit(commit: &str) -> bool {
    matches!(commit.len(), 40 | 64) && commit.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn are_paths(files: &[String], most: usize) -> bool {
    files.len() <= most && files.iter().all(|file| change_path(file).is_ok())
}

fn news(raw: Value) -> Result<BaseNews, Failure> {
    let news: BaseNews = serde_json::from_value(raw).map_err(|_| unreadable())?;
    let known = news.branch.is_some() && news.commit.is_some();
    let fine = news.branch.as_deref().is_none_or(|branch| base_branch(branch).is_some())
        && news.commit.as_deref().is_none_or(is_commit)
        && (known || news.state == NewsState::NoCounterpart)
        && news.merged_pull_request.is_none_or(|number| number > 0 && news.branch.is_some())
        && news.touching.unwrap_or(0) <= news.commits.unwrap_or(0)
        && are_paths(&news.files, MOST_NEWS_FILES);
    if fine {
        Ok(news)
    } else {
        Err(unreadable())
    }
}

/// `threads`: the lanes asked about. A conflict in any other lane, or one without files, would read as resolved.
fn answer(raw: Value, threads: &[Uuid]) -> Result<SyncAnswer, Failure> {
    let answer: SyncAnswer = serde_json::from_value(raw).map_err(|_| unreadable())?;
    let fine = base_branch(&answer.branch).is_some()
        && is_commit(&answer.commit)
        && answer
            .conflicts
            .iter()
            .all(|lane| threads.contains(&lane.thread) && !lane.files.is_empty() && are_paths(&lane.files, MOST_CONFLICTS));
    if fine {
        Ok(answer)
    } else {
        Err(unreadable())
    }
}

async fn ask(session: &Session, method: &str, threads: &[Uuid], projects: &Projects) -> Result<Value, Failure> {
    match session.features.sync_base {
        Availability::Available => session.review(method, threads, json!({}), projects).await,
        // On Windows `review` says that Publish isn't there yet.
        Availability::Platform => {
            Err(crate::features::refusal(crate::features::Feature::Publish, Availability::Platform).expect("a platform refusal"))
        }
        Availability::Engine => Err(Failure::new(
            "protocolMismatch",
            "Update the engine to get the latest base before publishing.",
        )),
    }
}

/// What the base has that the request hasn't: one fetch, then reads. The lanes' agents may be working.
#[tauri::command]
pub async fn thread_base_news(state: State<'_, AppState>, threads: Vec<Uuid>) -> Result<BaseNews, Failure> {
    let session = state.engine.session().await?;
    news(ask(&session, "thread.baseNews", &threads, &state.projects).await?)
}

async fn change(state: &AppState, method: &str, threads: &[Uuid]) -> Result<SyncAnswer, Failure> {
    // As Publish: one writer at a time, and an engine restart never interrupts it.
    let _git = crate::git_panel::WRITER.lock().await;
    let _publishing = state.engine.busy(Busy::Publishing);
    let session = state.engine.session().await?;
    answer(ask(&session, method, threads, &state.projects).await?, threads)
}

/// Merges the newest base into the lanes' copies, or finishes a sync that was interrupted.
#[tauri::command]
pub async fn thread_sync_base(state: State<'_, AppState>, threads: Vec<Uuid>) -> Result<SyncAnswer, Failure> {
    change(&state, "thread.syncBase", &threads).await
}

/// Takes the last sync out again, while nothing was built on it.
#[tauri::command]
pub async fn thread_undo_sync(state: State<'_, AppState>, threads: Vec<Uuid>) -> Result<SyncAnswer, Failure> {
    change(&state, "thread.undoSync", &threads).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn news_is_read_field_by_field() {
        let commit = "a".repeat(40);
        let behind = json!({"state":"behind","branch":"main","commit":commit,"commits":12,"touching":2,"files":["src/a.ts"]});
        let mut extra = behind.clone();
        extra["path"] = json!("/Users/someone/project");
        assert_eq!(serde_json::to_value(news(extra).unwrap()).unwrap(), behind);
        // A rewritten branch has no count, and a request without a branch on origin has nothing else to say.
        for fine in [
            json!({"state":"rewritten","branch":"main","commit":commit,"files":[]}),
            json!({"state":"current","branch":"feature/x","commit":"b".repeat(64),"files":[]}),
            json!({"state":"unpushedCommits","branch":"main","commit":commit,"files":[]}),
            json!({"state":"rewritten","branch":"main","commit":commit,"files":[],"mergedPullRequest":7}),
            json!({"state":"noCounterpart","files":[]}),
            json!({"state":"noCounterpart","branch":"feature","files":[]}),
        ] {
            assert_eq!(serde_json::to_value(news(fine.clone()).unwrap()).unwrap(), fine);
        }
        for (field, value) in [
            ("state", json!("ahead")),
            ("branch", json!("-x")),
            ("branch", json!(null)),
            ("commit", json!("main")),
            ("commit", json!("A".repeat(40))),
            ("commits", json!(-1)),
            ("commits", json!("12")),
            ("touching", json!(13)),
            ("mergedPullRequest", json!(0)),
            ("mergedPullRequest", json!("7")),
            ("files", json!(null)),
            ("files", json!(["../out"])),
            ("files", json!(["/etc/hosts"])),
            ("files", json!(vec!["a"; 51])),
        ] {
            let mut other = behind.clone();
            other[field] = value.clone();
            assert_eq!(news(other).unwrap_err().reason, "protocolMismatch", "{field}: {value}");
        }
    }

    #[test]
    fn a_sync_names_only_the_requests_own_lanes_and_real_files() {
        let [thread, other] = std::array::from_fn(|_| Uuid::new_v4());
        let commit = "a".repeat(40);
        let synced = json!({"state":"synced","branch":"main","commit":commit,"conflicts":[{"thread":thread,"files":["src/a.ts"]}]});
        let mut with_start = synced.clone();
        with_start["start"] = json!({"ref":"refs/heads/main"});
        assert_eq!(serde_json::to_value(answer(with_start, &[thread]).unwrap()).unwrap(), synced);
        for state in ["upToDate", "undone"] {
            let plain = json!({"state":state,"branch":"main","commit":commit,"conflicts":[]});
            assert_eq!(serde_json::to_value(answer(plain.clone(), &[thread]).unwrap()).unwrap(), plain);
        }
        for (field, value) in [
            ("state", json!("merged")),
            ("branch", json!("a..b")),
            ("commit", json!("")),
            ("conflicts", json!(null)),
            ("conflicts", json!([{"thread":other,"files":["src/a.ts"]}])),
            ("conflicts", json!([{"thread":thread,"files":[]}])),
            ("conflicts", json!([{"thread":thread,"files":["a/../../b"]}])),
        ] {
            let mut wrong = synced.clone();
            wrong[field] = value.clone();
            assert_eq!(answer(wrong, &[thread]).unwrap_err().reason, "protocolMismatch", "{field}: {value}");
        }
    }
}
