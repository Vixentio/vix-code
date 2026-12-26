//! A lane's side chats, fork (and reassign), pause and usage (engine protocol 1.10; design § 3, § 6.2 and § 10.3). The
//! webview names a thread and, for a fork, a turn and the agent, model and mode it wants; Rust checks each word before
//! the engine sees it and answers `protocolMismatch` itself when the engine doesn't say the capability
//! (`sideChatV1`, `forkV1`, `pauseV1`, `usageV1`), so nothing is sent to an engine that can't do it.
//!
//! A fork is a new lane with its own copy on disk: Rust learns about it exactly as it learns about a started lane (its
//! project for review and Publish, its mode for the Bypass Permissions confirmation, its copy for Take the wheel). It
//! has no local environment, so no port block is reserved for it.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{bounded, mode_word, model_word, AppState};
use crate::confirm::{self, Confirmations};
use crate::engine::{Session, REQUEST_LANES};
use crate::failure::Failure;
use crate::features::{self, Feature};

const QUICK: Option<Duration> = Some(Duration::from_secs(30));
/// A fork clones the source's copy, as a start makes one (ten minutes for a large repository).
const FORK_DEADLINE: Option<Duration> = Some(Duration::from_secs(600));
/// The engine's limit for a side question.
const QUESTION_CHARS: usize = 4_000;

/// `thread.fork`'s params: the source, the checkpoint (absent: where the source is), and the agent, model and mode the
/// person chose (absent: the source's). `auto` is sent as a model: it means Auto, not the source's model.
pub(crate) fn fork_params(
    thread: Uuid,
    turn: Option<u32>,
    agent: Option<&str>,
    model: Option<&str>,
    mode: Option<&str>,
) -> Result<Value, Failure> {
    let mut params = json!({ "thread": thread });
    if let Some(turn) = turn {
        params["turn"] = json!(crate::checkpoints::turn(turn)?);
    }
    crate::agents::fork_agent_param(&mut params, agent)?;
    if let Some(model) = model.map(str::trim).filter(|m| !m.is_empty()) {
        params["model"] = json!(model_word(model)?);
    }
    if let Some(mode) = mode {
        params["mode"] = json!(mode_word(mode)?);
    }
    Ok(params)
}

/// `thread.rawOutput`'s params. A sequence number past what JavaScript counts exactly is never one the engine gave out,
/// so it is sent as the largest it could have (the engine answers from where it is).
pub(crate) fn raw_output_params(thread: Uuid, after: u64) -> Value {
    json!({ "thread": thread, "after": after.min(MAX_SAFE_INTEGER) })
}

/// JavaScript's `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The engine's limit for review preferences.
const PREFERENCES_CHARS: usize = 500;
/// What a review may look at: one turn, this agent's change, the whole request, or the copy against its base branch.
const REVIEW_SCOPES: [&str; 4] = ["turn", "agent", "whole", "base"];
/// The engine answers once it has the change and the agent can run (a whole request is integrated first).
const REVIEW_DEADLINE: Option<Duration> = Some(Duration::from_secs(120));

/// `thread.review`'s params, checked before the engine sees them: a known scope, a turn with `turn`, one to nine
/// distinct writers with `whole` (the thread among them), short preferences. A base comparison is never the webview's:
/// Rust adds it from the lane's copy (`base_diff::review_changes`).
pub(crate) fn review_params(
    thread: Uuid,
    scope: &str,
    turn: Option<u32>,
    threads: Option<&[Uuid]>,
    preferences: Option<&str>,
) -> Result<Value, Failure> {
    if !REVIEW_SCOPES.contains(&scope) {
        return Err(Failure::invalid("Choose what to review."));
    }
    let mut params = json!({ "thread": thread, "scope": scope });
    if scope == "turn" {
        let turn = turn.filter(|n| *n > 0).ok_or_else(|| Failure::invalid("Choose a turn."))?;
        params["turn"] = json!(crate::checkpoints::turn(turn)?);
    }
    if scope == "whole" {
        let writers = threads.unwrap_or_default();
        let distinct: std::collections::HashSet<_> = writers.iter().collect();
        if !(1..=REQUEST_LANES).contains(&writers.len()) || distinct.len() != writers.len() || !writers.contains(&thread) {
            return Err(Failure::invalid("Choose the writers of one request."));
        }
        params["threads"] = json!(writers);
    }
    if let Some(words) = preferences.map(str::trim).filter(|words| !words.is_empty()) {
        if words.chars().count() > PREFERENCES_CHARS || words.contains('\0') {
            return Err(Failure::invalid("Review preferences are limited to 500 characters."));
        }
        params["preferences"] = json!(words);
    }
    Ok(params)
}

impl Session {
    async fn lane_control(&self, feature: Feature, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(feature, self.features.get(feature)) {
            return Err(refusal);
        }
        self.request(method, params, deadline).await
    }

    pub(crate) async fn side(&self, thread: Uuid, question: &str) -> Result<Value, Failure> {
        let question = bounded(question, QUESTION_CHARS, "The question")?;
        self.lane_control(
            Feature::SideChat,
            "thread.side",
            json!({ "thread": thread, "question": question }),
            QUICK,
        )
        .await
    }

    pub(crate) async fn side_stop(&self, thread: Uuid, side: Uuid) -> Result<Value, Failure> {
        self.lane_control(
            Feature::SideChat,
            "thread.sideStop",
            json!({ "thread": thread, "side": side }),
            QUICK,
        )
        .await
    }

    pub(crate) async fn pause(&self, thread: Uuid) -> Result<Value, Failure> {
        self.lane_control(Feature::Pause, "thread.pause", json!({ "thread": thread }), QUICK)
            .await
    }

    pub(crate) async fn continue_lane(&self, thread: Uuid) -> Result<Value, Failure> {
        self.lane_control(Feature::Pause, "thread.continue", json!({ "thread": thread }), QUICK)
            .await
    }

    /// The lane's proof pictures and its checks, each with the version it belongs to (`proofV1`).
    pub(crate) async fn proof(&self, thread: Uuid) -> Result<Value, Failure> {
        self.lane_control(Feature::Proof, "thread.proof", json!({ "thread": thread }), QUICK)
            .await
    }

    pub(crate) async fn proof_picture(&self, thread: Uuid, picture: Uuid) -> Result<Value, Failure> {
        self.lane_control(
            Feature::Proof,
            "thread.proofPicture",
            json!({ "thread": thread, "picture": picture }),
            QUICK,
        )
        .await
    }

    /// Whether agents in this project are asked to take proof on their own.
    pub(crate) async fn proof_setting(&self, project: Uuid, automatic: bool) -> Result<Value, Failure> {
        self.lane_control(
            Feature::Proof,
            "project.proof",
            json!({ "project": project, "automatic": automatic }),
            QUICK,
        )
        .await
    }

    /// What the lane's agent printed after sequence number `after` (`rawOutputV1`): the engine bounds and redacts it.
    pub(crate) async fn raw_output(&self, thread: Uuid, after: u64) -> Result<Value, Failure> {
        self.lane_control(Feature::RawOutput, "thread.rawOutput", raw_output_params(thread, after), QUICK)
            .await
    }

    /// An AI review of a lane's change (`aiReviewV1`). With `base`, the copy's comparison with its base branch goes too,
    /// read from `copy` only once the engine says it reviews (an older engine is told apart without any git).
    pub(crate) async fn ai_review(&self, mut params: Value, copy: Option<std::path::PathBuf>) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::AiReview, self.features.get(Feature::AiReview)) {
            return Err(refusal);
        }
        if params["scope"] == "base" {
            let root =
                copy.ok_or_else(|| Failure::new("comparisonUnavailable", "Couldn’t compare this agent’s copy with its base branch."))?;
            params["changes"] = crate::base_diff::review_changes(&root).await?;
        }
        self.request("thread.review", params, REVIEW_DEADLINE).await
    }

    pub(crate) async fn ai_review_stop(&self, thread: Uuid, review: Uuid) -> Result<Value, Failure> {
        self.lane_control(
            Feature::AiReview,
            "thread.reviewStop",
            json!({ "thread": thread, "review": review }),
            QUICK,
        )
        .await
    }

    pub(crate) async fn usage(&self, thread: Uuid) -> Result<Value, Failure> {
        self.lane_control(Feature::Usage, "thread.usage", json!({ "thread": thread }), QUICK)
            .await
    }

    /// Forks `source` and learns about the new lane as about a started one. Its id is the engine's.
    pub(crate) async fn fork(&self, source: Uuid, params: Value) -> Result<(Uuid, Value), Failure> {
        let mode = params["mode"].as_str().map(str::to_owned);
        let agent = params["agent"].as_str().map(str::to_owned);
        let forked = self.lane_control(Feature::Fork, "thread.fork", params, FORK_DEADLINE).await?;
        let thread = forked["thread"]
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok())
            .filter(|id| *id != source)
            .ok_or_else(|| Failure::new("engineError", "The engine's answer about the new agent wasn't readable."))?;
        self.remember_fork(source, thread, mode.as_deref(), agent.as_deref()).await;
        Ok((thread, forked))
    }
}

#[tauri::command]
pub async fn thread_side(state: State<'_, AppState>, thread: Uuid, question: String) -> Result<Value, Failure> {
    state.engine.session().await?.side(thread, &question).await
}

#[tauri::command]
pub async fn thread_side_stop(state: State<'_, AppState>, thread: Uuid, side: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.side_stop(thread, side).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn thread_fork(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    thread: Uuid,
    turn: Option<u32>,
    agent: Option<String>,
    model: Option<String>,
    mode: Option<String>,
) -> Result<Value, Failure> {
    let params = fork_params(thread, turn, agent.as_deref(), model.as_deref(), mode.as_deref())?;
    let session = state.engine.session().await?;
    if let Some(refusal) = features::refusal(Feature::Fork, session.features.fork) {
        return Err(refusal);
    }
    let project = session.project_of(thread).await;
    // Page script can't move a lane into Bypass Permissions by forking it: the person confirms it natively, as a
    // start in that mode, once per project. A fork in the source's mode was confirmed with the source.
    if mode.as_deref() == Some("bypassPermissions") {
        let project = match project {
            Some(id) => state.projects.get(id).await,
            None => None,
        }
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
        // The fork's agent: the one chosen, else its source's (unknown asks, as Run without asking's own settings do).
        let fork_agent = match params["agent"].as_str() {
            Some(chosen) => Some(chosen.to_owned()),
            None => session.agent_of(thread).await,
        };
        // A fork of a team's lane asks as the team's start did: Run without asking never covers it. A source this
        // session hasn't seen (put back after a restart) is looked up in the engine's list first.
        session.bypass_lane(thread).await?;
        let asked = if session.team_lane(thread).await {
            confirmations.bypass_asked(&state.projects, project.id, &project.name).await
        } else {
            confirmations
                .bypass(
                    &state.projects,
                    project.id,
                    &project.name,
                    fork_agent.as_deref().unwrap_or_default(),
                )
                .await
        };
        asked.map_err(confirm::bypass_declined)?;
    }
    let _starting = state.engine.busy(crate::engine::Busy::Starting);
    let (forked, answer) = session.fork(thread, params).await?;
    // Take the wheel opens only in the copy the engine reports here, as for a started lane.
    if let (Some(project), Some(copy)) = (project, answer["copy"].as_str()) {
        let _ = terminals.record(forked, project, copy);
    }
    Ok(answer)
}

#[tauri::command]
pub async fn thread_pause(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.pause(thread).await
}

#[tauri::command]
pub async fn thread_continue(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.continue_lane(thread).await
}

/// A lane's raw agent output after `after` (engine `rawOutputV1`), for the Raw view.
#[tauri::command]
pub async fn thread_raw_output(state: State<'_, AppState>, thread: Uuid, after: Option<u64>) -> Result<Value, Failure> {
    state.engine.session().await?.raw_output(thread, after.unwrap_or(0)).await
}

/// Proof of a lane's change (engine `proofV1`), for Review.
#[tauri::command]
pub async fn thread_proof(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.proof(thread).await
}

/// One proof picture, by the id the engine gave it (never a path).
#[tauri::command]
pub async fn thread_proof_picture(state: State<'_, AppState>, thread: Uuid, picture: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.proof_picture(thread, picture).await
}

#[tauri::command]
pub async fn project_proof(state: State<'_, AppState>, project: Uuid, automatic: bool) -> Result<Value, Failure> {
    state.engine.session().await?.proof_setting(project, automatic).await
}

/// The lane's own agent reviews a change read-only (engine `aiReviewV1`); findings follow as `thread.reviewActivity`.
#[tauri::command]
pub async fn thread_review(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    thread: Uuid,
    scope: String,
    turn: Option<u32>,
    threads: Option<Vec<Uuid>>,
    preferences: Option<String>,
) -> Result<Value, Failure> {
    let params = review_params(thread, &scope, turn, threads.as_deref(), preferences.as_deref())?;
    let copy = if scope == "base" { terminals.lane_copy(thread) } else { None };
    state.engine.session().await?.ai_review(params, copy).await
}

#[tauri::command]
pub async fn thread_review_stop(state: State<'_, AppState>, thread: Uuid, review: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.ai_review_stop(thread, review).await
}

#[tauri::command]
pub async fn thread_usage(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.usage(thread).await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use std::sync::Mutex;
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// A fake engine that answers each request with `answer(method, params)` and records what it was sent.
    pub(crate) fn session(capabilities: Value, answer: fn(&str, &Value) -> Value) -> (Session, Arc<Mutex<Vec<Value>>>) {
        let (client, server) = duplex(16384);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, mut output) = split(server);
        let requests = Arc::new(Mutex::new(vec![]));
        let log = requests.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                log.lock().unwrap().push(request.clone());
                let method = request["method"].as_str().unwrap_or_default().to_owned();
                let response = result_line(&request["id"], answer(&method, &request["params"])).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let hello = json!({ "capabilities": capabilities });
        (Session::new(connection, &hello, Default::default()), requests)
    }

    fn echo(_: &str, params: &Value) -> Value {
        params.clone()
    }

    const ALL: [&str; 6] = ["threadsV1", "restoreV1", "sideChatV1", "forkV1", "pauseV1", "usageV1"];

    #[tokio::test]
    async fn an_engine_without_the_words_is_told_apart_and_sent_nothing() {
        let (session, requests) = session(json!(["threadsV1", "checkpointsV1", "restoreV1"]), echo);
        let thread = Uuid::new_v4();
        for refused in [
            session.side(thread, "Why?").await,
            session.side_stop(thread, Uuid::new_v4()).await,
            session.pause(thread).await,
            session.continue_lane(thread).await,
            session.usage(thread).await,
            session.fork(thread, json!({ "thread": thread })).await.map(|(_, v)| v),
        ] {
            assert_eq!(refused.unwrap_err().reason, "protocolMismatch");
        }
        assert!(requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn side_chats_pause_and_usage_carry_only_checked_words() {
        let (session, requests) = session(json!(ALL), echo);
        let thread = Uuid::new_v4();
        let side = Uuid::new_v4();
        session.side(thread, "  What does the parser do?  ").await.unwrap();
        session.side_stop(thread, side).await.unwrap();
        session.pause(thread).await.unwrap();
        session.continue_lane(thread).await.unwrap();
        session.usage(thread).await.unwrap();
        // An empty or too long question never reaches the engine; 4,000 characters do.
        for question in ["", "   \n", &"x".repeat(QUESTION_CHARS + 1)] {
            assert_eq!(session.side(thread, question).await.unwrap_err().reason, "invalidInput");
        }
        session.side(thread, &"é".repeat(QUESTION_CHARS)).await.unwrap();
        let sent = requests.lock().unwrap().clone();
        let calls: Vec<_> = sent
            .iter()
            .map(|r| (r["method"].as_str().unwrap().to_owned(), r["params"].clone()))
            .collect();
        assert_eq!(
            calls[..5],
            [
                (
                    "thread.side".into(),
                    json!({ "thread": thread, "question": "What does the parser do?" })
                ),
                ("thread.sideStop".into(), json!({ "thread": thread, "side": side })),
                ("thread.pause".into(), json!({ "thread": thread })),
                ("thread.continue".into(), json!({ "thread": thread })),
                ("thread.usage".into(), json!({ "thread": thread })),
            ]
        );
        assert_eq!(sent.len(), 6);
    }

    #[tokio::test]
    async fn proof_goes_only_to_an_engine_that_says_it() {
        let (thread, picture, project) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (older, sent) = session(json!(["threadsV1", "laneBrowserV1", "rawOutputV1"]), echo);
        for refused in [
            older.proof(thread).await,
            older.proof_picture(thread, picture).await,
            older.proof_setting(project, false).await,
        ] {
            let refused = refused.unwrap_err();
            assert_eq!(refused.reason, "protocolMismatch");
            assert_eq!(refused.message, "Update the engine to see proof of a change.");
        }
        assert!(sent.lock().unwrap().is_empty());

        let (session, sent) = session(json!(["threadsV1", "proofV1"]), echo);
        session.proof(thread).await.unwrap();
        session.proof_picture(thread, picture).await.unwrap();
        session.proof_setting(project, false).await.unwrap();
        let sent: Vec<_> = sent
            .lock()
            .unwrap()
            .iter()
            .map(|r| (r["method"].clone(), r["params"].clone()))
            .collect();
        assert_eq!(
            sent,
            [
                (json!("thread.proof"), json!({ "thread": thread })),
                (json!("thread.proofPicture"), json!({ "thread": thread, "picture": picture })),
                (json!("project.proof"), json!({ "project": project, "automatic": false })),
            ]
        );
    }

    #[tokio::test]
    async fn raw_output_goes_only_to_an_engine_that_says_it() {
        let thread = Uuid::new_v4();
        let (older, sent) = session(json!(["threadsV1", "usageV1"]), echo);
        let refused = older.raw_output(thread, 0).await.unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert_eq!(refused.message, "Update the engine to show the agent's own output.");
        assert!(sent.lock().unwrap().is_empty());

        let (session, sent) = session(json!(["threadsV1", "rawOutputV1"]), echo);
        assert_eq!(
            session.raw_output(thread, 0).await.unwrap(),
            json!({ "thread": thread, "after": 0 })
        );
        assert_eq!(
            session.raw_output(thread, 41).await.unwrap(),
            json!({ "thread": thread, "after": 41 })
        );
        // Past what the webview can count exactly: never a number the engine gave out.
        session.raw_output(thread, u64::MAX).await.unwrap();
        let methods: Vec<_> = sent
            .lock()
            .unwrap()
            .iter()
            .map(|r| (r["method"].clone(), r["params"]["after"].clone()))
            .collect();
        assert_eq!(
            methods,
            [
                (json!("thread.rawOutput"), json!(0)),
                (json!("thread.rawOutput"), json!(41)),
                (json!("thread.rawOutput"), json!(9_007_199_254_740_991_u64)),
            ]
        );
    }

    #[test]
    fn review_params_are_checked_before_the_engine_sees_them() {
        let thread = Uuid::new_v4();
        let other = Uuid::new_v4();
        assert_eq!(
            review_params(thread, "agent", None, None, Some("  focus on security  ")).unwrap(),
            json!({ "thread": thread, "scope": "agent", "preferences": "focus on security" })
        );
        assert_eq!(
            review_params(thread, "turn", Some(3), None, Some("   ")).unwrap(),
            json!({ "thread": thread, "scope": "turn", "turn": 3 })
        );
        assert_eq!(
            review_params(thread, "whole", None, Some(&[other, thread]), None).unwrap(),
            json!({ "thread": thread, "scope": "whole", "threads": [other, thread] })
        );
        assert_eq!(
            review_params(thread, "base", Some(9), Some(&[other]), None).unwrap(),
            json!({ "thread": thread, "scope": "base" })
        );
        review_params(thread, "agent", None, None, Some(&"é".repeat(PREFERENCES_CHARS))).unwrap();
        // Eight agents and the one that settles what they made; a tenth is nobody's request.
        let mut writers: Vec<_> = (1..9).map(|_| Uuid::new_v4()).chain([thread]).collect();
        review_params(thread, "whole", None, Some(&writers), None).unwrap();
        writers.push(Uuid::new_v4());
        for refused in [
            review_params(thread, "everything", None, None, None),
            review_params(thread, "turn", None, None, None),
            review_params(thread, "turn", Some(0), None, None),
            review_params(thread, "whole", None, None, None),
            review_params(thread, "whole", None, Some(&[other]), None),
            review_params(thread, "whole", None, Some(&[thread, thread]), None),
            review_params(thread, "whole", None, Some(&writers), None),
            review_params(thread, "agent", None, None, Some(&"x".repeat(PREFERENCES_CHARS + 1))),
            review_params(thread, "agent", None, None, Some("a\0b")),
        ] {
            assert_eq!(refused.unwrap_err().reason, "invalidInput");
        }
    }

    #[tokio::test]
    async fn a_review_goes_only_to_an_engine_that_says_it_and_a_base_review_carries_the_comparison() {
        let thread = Uuid::new_v4();
        let (older, sent) = session(json!(["threadsV1", "sideChatV1"]), echo);
        let params = review_params(thread, "base", None, None, None).unwrap();
        // An older engine is told apart before any git runs (no copy needed).
        let refused = older.ai_review(params.clone(), None).await.unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert_eq!(refused.message, "Update the engine to review a change with your agent.");
        assert_eq!(
            older.ai_review_stop(thread, Uuid::new_v4()).await.unwrap_err().reason,
            "protocolMismatch"
        );
        assert!(sent.lock().unwrap().is_empty());

        let (session, sent) = session(json!(["threadsV1", "aiReviewV1"]), echo);
        let agent = review_params(thread, "agent", None, None, Some("Names")).unwrap();
        assert_eq!(session.ai_review(agent.clone(), None).await.unwrap(), agent);
        assert_eq!(
            session.ai_review(params.clone(), None).await.unwrap_err().reason,
            "comparisonUnavailable"
        );
        let repo = crate::base_diff::tests::Repo::new();
        repo.git(&["branch", "main"]);
        repo.write("file", b"changed\n");
        let sent_base = session.ai_review(params, Some(repo.0.clone())).await.unwrap();
        assert_eq!(sent_base["changes"][0]["path"], "file");
        assert!(sent_base["changes"][0]["diff"].as_str().unwrap().contains("+changed"));
        let review = Uuid::new_v4();
        session.ai_review_stop(thread, review).await.unwrap();
        let calls: Vec<_> = sent
            .lock()
            .unwrap()
            .iter()
            .map(|r| r["method"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(calls, ["thread.review", "thread.review", "thread.reviewStop"]);
        assert_eq!(sent.lock().unwrap()[2]["params"], json!({ "thread": thread, "review": review }));
    }

    #[test]
    fn fork_params_are_checked_and_absent_words_stay_the_sources() {
        let thread = Uuid::new_v4();
        assert_eq!(fork_params(thread, None, None, None, None).unwrap(), json!({ "thread": thread }));
        assert_eq!(
            fork_params(thread, Some(3), Some("codex"), Some(" gpt-6.3 "), Some("auto")).unwrap(),
            json!({ "thread": thread, "turn": 3, "agent": "codex", "model": "gpt-6.3", "mode": "auto" })
        );
        // Turn 0 is the start; Auto is sent as a word (the source's model otherwise); Claude Code is named.
        assert_eq!(
            fork_params(thread, Some(0), Some("claudeCode"), Some("auto"), None).unwrap(),
            json!({ "thread": thread, "turn": 0, "agent": "claudeCode", "model": "auto" })
        );
        assert_eq!(
            fork_params(thread, None, None, Some(""), None).unwrap(),
            json!({ "thread": thread })
        );
        for refused in [
            fork_params(thread, Some(1_601), None, None, None),
            fork_params(thread, None, Some("codex --yolo"), None, None),
            fork_params(thread, None, None, Some("model; rm"), None),
            fork_params(thread, None, None, Some(&"m".repeat(101)), None),
            fork_params(thread, None, None, None, Some("dangerouslySkip")),
            fork_params(thread, None, None, None, Some("")),
        ] {
            assert_eq!(refused.unwrap_err().reason, "invalidInput");
        }
    }

    fn forked(method: &str, params: &Value) -> Value {
        match method {
            "thread.start" => json!({ "thread": params["thread"], "copy": "/data/copy" }),
            "thread.fork" => json!({
                "thread": "6f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d", "task": "8a0e2f0c-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
                "copy": "/data/thread-6f1c", "agent": "codex", "forkedFrom": { "thread": params["thread"], "turn": 2 }
            }),
            _ => json!({}),
        }
    }

    #[tokio::test]
    async fn a_fork_is_known_as_a_started_lane_is() {
        let (session, requests) = session(json!(ALL), forked);
        let project = Uuid::new_v4();
        let source = Uuid::new_v4();
        let start = json!({ "thread": source, "project": { "id": project, "name": "Shop", "root": "/r" }, "mode": "bypassPermissions" });
        session.start_thread(source, project, start).await.unwrap();

        // In the source's mode: the source's project, and its Bypass Permissions record.
        let (fork, answer) = session
            .fork(source, fork_params(source, Some(2), None, None, None).unwrap())
            .await
            .unwrap();
        assert_eq!(fork.to_string(), "6f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d");
        assert_eq!(answer["forkedFrom"]["turn"], 2);
        assert_eq!(session.project_of(fork).await, Some(project));
        assert_eq!(session.bypass_lane(fork).await.unwrap(), Some((project, "Shop".to_owned())));
        // And its source's agent (Claude Code when the start named none).
        assert_eq!(session.agent_of(source).await.as_deref(), Some("claudeCode"));
        assert_eq!(session.agent_of(fork).await.as_deref(), Some("claudeCode"));

        // In another mode it is known not to bypass, without asking the engine's list.
        let (session, requests_b) = session_with_source(project, source).await;
        let (fork, _) = session
            .fork(source, fork_params(source, None, Some("codex"), None, Some("auto")).unwrap())
            .await
            .unwrap();
        assert_eq!(session.bypass_lane(fork).await.unwrap(), None);
        assert_eq!(session.agent_of(fork).await.as_deref(), Some("codex"), "the agent it was given");
        assert!(!methods(&requests_b).contains(&"thread.list".to_owned()));
        assert_eq!(session.project_of(fork).await, Some(project));
        assert!(!methods(&requests).contains(&"thread.list".to_owned()));
    }

    async fn session_with_source(project: Uuid, source: Uuid) -> (Session, Arc<Mutex<Vec<Value>>>) {
        let (session, requests) = session(json!(ALL), forked);
        let start = json!({ "thread": source, "project": { "id": project, "name": "Shop", "root": "/r" }, "mode": "bypassPermissions" });
        session.start_thread(source, project, start).await.unwrap();
        (session, requests)
    }

    fn methods(requests: &Arc<Mutex<Vec<Value>>>) -> Vec<String> {
        requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r["method"].as_str().unwrap().to_owned())
            .collect()
    }

    fn listed(method: &str, params: &Value) -> Value {
        match method {
            "thread.list" => json!({ "lanes": [{
                "thread": "6f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d", "mode": "bypassPermissions", "agent": "gemini",
                "project": { "id": "0b6f5c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e", "name": "Shop" }
            }] }),
            other => forked(other, params),
        }
    }

    #[tokio::test]
    async fn a_fork_into_bypass_is_checked_against_the_engines_own_record() {
        let (session, requests) = session(json!(ALL), listed);
        let project: Uuid = "0b6f5c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e".parse().unwrap();
        let source = Uuid::new_v4();
        let start = json!({ "thread": source, "project": { "id": project, "name": "Shop", "root": "/r" }, "mode": "auto" });
        session.start_thread(source, project, start).await.unwrap();
        let params = fork_params(source, None, None, None, Some("bypassPermissions")).unwrap();
        let (fork, _) = session.fork(source, params).await.unwrap();
        // Not the source's record (it doesn't bypass): the engine's list says the fork does.
        assert_eq!(session.bypass_lane(fork).await.unwrap(), Some((project, "Shop".to_owned())));
        assert_eq!(methods(&requests), ["thread.start", "thread.fork", "thread.list"]);
        // Its agent is the engine's record too.
        assert_eq!(session.agent_of(fork).await.as_deref(), Some("gemini"));
    }

    fn unreadable(_: &str, _: &Value) -> Value {
        json!({ "thread": "not an id" })
    }

    #[tokio::test]
    async fn an_unreadable_fork_answer_is_not_a_lane() {
        let (session, _) = session(json!(ALL), unreadable);
        let source = Uuid::new_v4();
        let refused = session.fork(source, json!({ "thread": source })).await.unwrap_err();
        assert_eq!(refused.reason, "engineError");
    }
}
