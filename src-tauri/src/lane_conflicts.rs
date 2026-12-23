//! Two agents of one request that changed the same lines (`laneConflictsV1`): which lanes, in which files and whose agent
//! can resolve them; bringing the other lane's change into that lane's copy; and taking it out again. The engine merges in
//! the one copy; nothing here commits, pushes or names a branch. Its answers are read field by field, as `sync_base.rs`'s.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{change_path, AppState};
use crate::engine::Busy;
use crate::failure::Failure;
use crate::features::{refusal, Availability, Feature};

/// The files the engine names at most in one answer.
const MOST_FILES: usize = 2_000;

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct LaneConflict {
    /// The earlier lane, then the later one.
    threads: [Uuid; 2],
    files: Vec<String>,
    /// Which of the two can take the other's change.
    resolvers: Vec<Uuid>,
}

/// A lane that already has another's change, as in the preflight.
#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct LaneJoin {
    into: Uuid,
    from: Uuid,
    conflicts: Vec<String>,
    undo: bool,
    /// Bringing it in, or taking it out, was cut short.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    unfinished: Option<Unfinished>,
}

#[derive(Debug, PartialEq, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Unfinished {
    Join,
    Undo,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct LaneConflicts {
    conflicts: Vec<LaneConflict>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    joins: Vec<LaneJoin>,
}

#[derive(Debug, PartialEq, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum JoinState {
    Joined,
    Undone,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct JoinAnswer {
    state: JoinState,
    into: Uuid,
    from: Uuid,
    /// The files a marker is still in.
    conflicts: Vec<String>,
}

fn unreadable() -> Failure {
    Failure::new("protocolMismatch", "Couldn't read the engine's answer about these agents' changes.")
}

fn are_paths(files: &[String]) -> bool {
    files.len() <= MOST_FILES && files.iter().all(|file| change_path(file).is_ok())
}

/// A pair outside the request, or one without files, would leave the person with nothing to choose.
fn conflicts(raw: Value, threads: &[Uuid]) -> Result<LaneConflicts, Failure> {
    let found: LaneConflicts = serde_json::from_value(raw).map_err(|_| unreadable())?;
    let pairs = found.conflicts.iter().all(|pair| {
        pair.threads[0] != pair.threads[1]
            && pair.threads.iter().all(|thread| threads.contains(thread))
            && pair.resolvers.iter().all(|thread| pair.threads.contains(thread))
            && !pair.files.is_empty()
            && are_paths(&pair.files)
    });
    let joins = found.joins.iter().all(|join| {
        join.into != join.from && [join.into, join.from].iter().all(|thread| threads.contains(thread)) && are_paths(&join.conflicts)
    });
    if pairs && joins {
        Ok(found)
    } else {
        Err(unreadable())
    }
}

fn answer(raw: Value, threads: &[Uuid], into: Uuid) -> Result<JoinAnswer, Failure> {
    let answer: JoinAnswer = serde_json::from_value(raw).map_err(|_| unreadable())?;
    if answer.into == into && answer.from != into && threads.contains(&answer.from) && are_paths(&answer.conflicts) {
        Ok(answer)
    } else {
        Err(unreadable())
    }
}

async fn ask(state: &AppState, method: &str, threads: &[Uuid], params: Value) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    match session.features.lane_conflicts {
        Availability::Available => session.review(method, threads, params, &state.projects).await,
        Availability::Platform => Err(refusal(Feature::Publish, Availability::Platform).expect("a platform refusal")),
        Availability::Engine => Err(Failure::new(
            "protocolMismatch",
            "Update the engine to resolve conflicts between a request's agents.",
        )),
    }
}

/// The lanes whose changes can't be put together. Reads only.
#[tauri::command]
pub async fn thread_lane_conflicts(state: State<'_, AppState>, threads: Vec<Uuid>) -> Result<LaneConflicts, Failure> {
    conflicts(ask(&state, "thread.laneConflicts", &threads, json!({})).await?, &threads)
}

async fn change(state: &AppState, method: &str, threads: &[Uuid], into: Uuid, params: Value) -> Result<JoinAnswer, Failure> {
    if !threads.contains(&into) {
        return Err(Failure::invalid("Choose an agent of this request."));
    }
    // As Publish: one writer at a time, and an engine restart never interrupts it.
    let _git = crate::git_panel::WRITER.lock().await;
    let _publishing = state.engine.busy(Busy::Publishing);
    answer(ask(state, method, threads, params).await?, threads, into)
}

/// Merges `from`'s change into `into`'s copy, or finishes that when it was interrupted.
#[tauri::command]
pub async fn thread_join_lanes(state: State<'_, AppState>, threads: Vec<Uuid>, into: Uuid, from: Uuid) -> Result<JoinAnswer, Failure> {
    if from == into || !threads.contains(&from) {
        return Err(Failure::invalid("Choose two agents of this request."));
    }
    change(&state, "thread.joinLanes", &threads, into, json!({"into":into,"from":from})).await
}

/// Takes it out again, while nothing was built on it.
#[tauri::command]
pub async fn thread_undo_join(state: State<'_, AppState>, threads: Vec<Uuid>, into: Uuid) -> Result<JoinAnswer, Failure> {
    change(&state, "thread.undoJoin", &threads, into, json!({"into":into})).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_conflict_names_two_lanes_of_the_request_and_real_files() {
        let [a, b, other] = std::array::from_fn(|_| Uuid::new_v4());
        let pair = json!({"threads":[a,b],"files":["src/a.ts"],"resolvers":[b,a]});
        let mut extra = pair.clone();
        extra["path"] = json!("/Users/someone/project");
        let read = |pair: Value| conflicts(json!({"conflicts":[pair]}), &[a, b]);
        assert_eq!(serde_json::to_value(read(extra).unwrap()).unwrap(), json!({"conflicts":[pair]}));
        assert!(conflicts(json!({"conflicts":[]}), &[a, b]).unwrap().conflicts.is_empty());
        assert_eq!(conflicts(json!({}), &[a, b]).unwrap_err().reason, "protocolMismatch");
        for (field, value) in [
            ("threads", json!([a, a])),
            ("threads", json!([a, other])),
            ("threads", json!([a])),
            ("files", json!([])),
            ("files", json!(["../out"])),
            ("files", json!(["/etc/hosts"])),
            ("resolvers", json!([other])),
            ("resolvers", json!(null)),
        ] {
            let mut wrong = pair.clone();
            wrong[field] = value.clone();
            assert_eq!(read(wrong).unwrap_err().reason, "protocolMismatch", "{field}: {value}");
        }
        let join = json!({"into":a,"from":b,"conflicts":[],"undo":true});
        let known = json!({"conflicts":[],"joins":[join]});
        assert_eq!(serde_json::to_value(conflicts(known.clone(), &[a, b]).unwrap()).unwrap(), known);
        for (field, value) in [
            ("from", json!(a)),
            ("into", json!(other)),
            ("unfinished", json!("sync")),
            ("conflicts", json!([".."])),
        ] {
            let mut wrong = known.clone();
            wrong["joins"][0][field] = value.clone();
            assert_eq!(
                conflicts(wrong, &[a, b]).unwrap_err().reason,
                "protocolMismatch",
                "{field}: {value}"
            );
        }
    }

    #[test]
    fn an_answer_is_about_the_lane_that_was_asked() {
        let [a, b, other] = std::array::from_fn(|_| Uuid::new_v4());
        let joined = json!({"state":"joined","into":a,"from":b,"conflicts":["src/a.ts"]});
        for fine in [joined.clone(), json!({"state":"undone","into":a,"from":b,"conflicts":[]})] {
            assert_eq!(serde_json::to_value(answer(fine.clone(), &[a, b], a).unwrap()).unwrap(), fine);
        }
        for (field, value) in [
            ("state", json!("merged")),
            ("into", json!(b)),
            ("from", json!(a)),
            ("from", json!(other)),
            ("conflicts", json!(null)),
            ("conflicts", json!(["a/../../b"])),
        ] {
            let mut wrong = joined.clone();
            wrong[field] = value.clone();
            assert_eq!(
                answer(wrong, &[a, b], a).unwrap_err().reason,
                "protocolMismatch",
                "{field}: {value}"
            );
        }
    }
}
