//! How one request of one project is split, worked out on this computer (engine `planHereV1`, docs/architecture.md ›
//! Local lanes): the read-only run behind a plan across repositories (across_plan.rs), over the request's own project.
//! The window asks for it when Vixentio's planner isn't there, and gets one answer: the proposal in the server planner's
//! shape, or a word for why there is none. Nothing starts here.
//!
//! As there, the window names the project by id and its folder comes from Rust's own registry. The proposal's fields are
//! checked by the window's one parser (`app/src/model/plan.ts`), which checks the server's too; here only its size and
//! its characters are.
//!
//! The next message of a conversation comes with the agents whose work counts and what was asked before (`FollowUp`,
//! `planFollowUpsV1`): the engine then reads a copy that has all of that work, which isn't in the project's folder yet.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::across_plan::{chosen, readable, REASONS};
use crate::commands::{bounded, AppState};
use crate::engine::{Busy, Session, REQUEST_LANES};
use crate::failure::Failure;
use crate::features::{self, Feature};
use crate::projects::Projects;

const INSTRUCTION_CHARS: usize = 20_000;
const CONTEXT_CHARS: usize = 24_000;
const SO_FAR_CHARS: usize = 12_000;
const PROPOSAL_CHARS: usize = 16_000;
/// The engine ends the run itself after 75 seconds.
const DEADLINE: Option<Duration> = Some(Duration::from_secs(100));

/// What a conversation's next message stands on: its finished agents in the order their work is put together, and what was
/// asked, built and left unfinished before.
struct FollowUp {
    after: Vec<Uuid>,
    so_far: String,
}

impl FollowUp {
    /// Both or neither.
    fn read(after: Option<Vec<Uuid>>, so_far: Option<String>) -> Result<Option<Self>, Failure> {
        let (after, so_far) = match (after, so_far) {
            (None, None) => return Ok(None),
            (Some(after), Some(so_far)) => (after, bounded(&so_far, SO_FAR_CHARS, "What was asked before")?),
            _ => return Err(Failure::invalid("Say which earlier threads count and what was asked before.")),
        };
        if !(1..REQUEST_LANES).contains(&after.len()) || after.iter().enumerate().any(|(i, id)| after[..i].contains(id)) {
            return Err(Failure::invalid(&format!(
                "Choose up to {} distinct earlier threads.",
                REQUEST_LANES - 1
            )));
        }
        Ok(Some(Self { after, so_far }))
    }
}

async fn make(
    session: &Session,
    registry: &Projects,
    plan: Uuid,
    project: Uuid,
    instruction: &str,
    context: Option<&str>,
    follow_up: Option<FollowUp>,
) -> Result<Value, Failure> {
    let instruction = bounded(instruction, INSTRUCTION_CHARS, "The request")?;
    if let Some(refusal) = features::refusal(Feature::PlanHere, session.features.plan_here) {
        return Err(refusal);
    }
    if follow_up.is_some() {
        if let Some(refusal) = features::refusal(Feature::PlanFollowUps, session.features.plan_follow_ups) {
            return Err(refusal);
        }
    }
    let project = chosen(registry, &[project]).await?.remove(0);
    let mut entry = json!({ "id": project.id, "name": project.name, "root": project.root });
    crate::lane_folders::add(&mut entry, registry, &session.features, project.id)?;
    let mut params = json!({ "plan": plan, "project": entry, "instruction": instruction });
    if let Some(context) = context.map(str::trim).filter(|text| !text.is_empty()) {
        params["context"] = json!(bounded(context, CONTEXT_CHARS, "The project's context")?);
    }
    if let Some(follow_up) = follow_up {
        params["after"] = json!(follow_up.after);
        params["soFar"] = json!(follow_up.so_far);
    }
    Ok(heard(&session.request("plan.here", params, DEADLINE).await?))
}

/// The engine's answer with the fields the window knows.
fn heard(answer: &Value) -> Value {
    let mut heard = json!({ "succeeded": false });
    if let Some(cost) = answer["usage"]["costUSD"].as_f64().filter(|cost| cost.is_finite() && *cost >= 0.0) {
        heard["costUSD"] = json!(cost);
    }
    let proposal = &answer["proposal"];
    if answer["succeeded"] != true {
        let reason = answer["reason"].as_str().filter(|word| REASONS.contains(word));
        heard["reason"] = json!(reason.unwrap_or("failed"));
    } else if proposal.is_object() && proposal.to_string().chars().count() <= PROPOSAL_CHARS && all_readable(proposal) {
        heard["succeeded"] = json!(true);
        heard["proposal"] = proposal.clone();
    } else {
        heard["reason"] = json!("refusedPlan");
    }
    heard
}

fn all_readable(value: &Value) -> bool {
    match value {
        Value::String(text) => readable(text, PROPOSAL_CHARS),
        Value::Array(items) => items.iter().all(all_readable),
        Value::Object(fields) => fields.values().all(all_readable),
        _ => true,
    }
}

/// Plans one request of one project here, and answers once the run has ended.
#[tauri::command]
pub async fn here_plan_make(
    state: State<'_, AppState>,
    plan: Uuid,
    project: Uuid,
    instruction: String,
    context: Option<String>,
    after: Option<Vec<Uuid>>,
    so_far: Option<String>,
) -> Result<Value, Failure> {
    let follow_up = FollowUp::read(after, so_far)?;
    let session = state.engine.session().await?;
    state.engine.check_new_agents()?;
    // The request starts from its answer: the engine isn't replaced under it.
    let _starting = state.engine.busy(Busy::Starting);
    make(
        &session,
        &state.projects,
        plan,
        project,
        &instruction,
        context.as_deref(),
        follow_up,
    )
    .await
}

#[tauri::command]
pub async fn here_plan_stop(state: State<'_, AppState>, plan: Uuid) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    session.request("plan.hereStop", json!({ "plan": plan }), DEADLINE).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::across_plan::tests::{engine_answering, registered};

    const WITH: [&str; 3] = ["threadsV1", "planHereV1", "laneFoldersV1"];

    fn proposal() -> Value {
        json!({ "status": "one_agent", "title": "Fix it", "summary": "Fixes it.", "question": "", "choices": [], "read_only": false, "agents": [] })
    }

    #[tokio::test]
    async fn the_project_goes_by_the_registrys_name_and_folder_and_one_answer_comes_back() {
        let (base, registry, ids) = registered(&["api"]).await;
        registry.set_lane_folders(ids[0], vec!["src".into()]).unwrap();
        let answer = json!({ "plan": "x", "model": "m", "succeeded": true, "proposal": proposal(), "reads": 2, "usage": { "costUSD": 0.01, "inputTokens": 5 } });
        let (session, requests) = engine_answering(json!(WITH), answer);
        let plan = Uuid::new_v4();
        let made = make(&session, &registry, plan, ids[0], " Fix it. ", Some(" Totals are in cents. "), None)
            .await
            .unwrap();
        assert_eq!(made, json!({ "succeeded": true, "proposal": proposal(), "costUSD": 0.01 }));
        make(&session, &registry, plan, ids[0], "Fix it.", Some(" "), None).await.unwrap();
        let root = dunce::canonicalize(base.join("api")).unwrap();
        let project = json!({ "id": ids[0], "name": "api", "root": root, "folders": ["src"] });
        let sent = requests.lock().unwrap().clone();
        assert_eq!(sent[0]["method"], "plan.here");
        assert_eq!(
            sent[0]["params"],
            json!({ "plan": plan, "project": project, "instruction": "Fix it.", "context": "Totals are in cents." })
        );
        assert_eq!(
            sent[1]["params"],
            json!({ "plan": plan, "project": project, "instruction": "Fix it." })
        );
        std::fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn an_older_engine_a_missing_project_and_no_words_send_nothing() {
        let (base, registry, ids) = registered(&["api"]).await;
        let (older, asked) = engine_answering(json!(["threadsV1", "planAcrossV1"]), json!({}));
        let refused = make(&older, &registry, Uuid::new_v4(), ids[0], "Go", None, None).await.unwrap_err();
        assert_eq!(
            refused,
            Failure::new("protocolMismatch", "Update the engine to plan a request on this computer.")
        );
        let (session, requests) = engine_answering(json!(WITH), json!({}));
        for (project, words, reason) in [(Uuid::new_v4(), "Go", "projectMissing"), (ids[0], "  ", "invalidInput")] {
            assert_eq!(
                make(&session, &registry, Uuid::new_v4(), project, words, None, None)
                    .await
                    .unwrap_err()
                    .reason,
                reason
            );
        }
        std::fs::remove_dir_all(base.join("api")).unwrap();
        assert_eq!(
            make(&session, &registry, Uuid::new_v4(), ids[0], "Go", None, None)
                .await
                .unwrap_err()
                .reason,
            "projectMissing"
        );
        assert!(asked.lock().unwrap().is_empty() && requests.lock().unwrap().is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn a_next_message_names_the_agents_it_stands_on_and_what_was_asked() {
        let (base, registry, ids) = registered(&["api"]).await;
        let after: Vec<_> = (0..REQUEST_LANES).map(|_| Uuid::new_v4()).collect();
        let read = |after: &[Uuid], so_far: &str| FollowUp::read(Some(after.to_vec()), Some(so_far.into()));
        let mut said = proposal();
        said["continues"] = json!(true);
        let with = json!(["threadsV1", "planHereV1", "planFollowUpsV1"]);
        let (session, requests) = engine_answering(with, json!({ "succeeded": true, "proposal": said }));
        let next = read(&after[1..], " They asked for a tracker. ").unwrap();
        let made = make(&session, &registry, Uuid::new_v4(), ids[0], "Go on", None, next)
            .await
            .unwrap();
        assert_eq!(made["proposal"]["continues"], true);
        let sent = requests.lock().unwrap()[0]["params"].clone();
        assert_eq!(
            (&sent["after"], &sent["soFar"]),
            (&json!(after[1..]), &json!("They asked for a tracker."))
        );

        // An engine that only plans first requests isn't asked: it would read a folder without the work.
        let (older, asked) = engine_answering(json!(WITH), json!({}));
        let next = read(&after[..1], "Before").unwrap();
        let refused = make(&older, &registry, Uuid::new_v4(), ids[0], "Go on", None, next)
            .await
            .unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert!(asked.lock().unwrap().is_empty());

        assert!(FollowUp::read(None, None).unwrap().is_none());
        let long = "w".repeat(SO_FAR_CHARS + 1);
        for wrong in [
            read(&[], "Before"),
            read(&after, "Before"),
            read(&[after[0], after[0]], "Before"),
            read(&after[..1], "  "),
            read(&after[..1], &long),
            FollowUp::read(Some(after[..1].to_vec()), None),
            FollowUp::read(None, Some("Before".into())),
        ] {
            assert_eq!(wrong.err().unwrap().reason, "invalidInput");
        }
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn what_isnt_a_readable_proposal_is_refused_and_known_words_say_why() {
        let long = json!({ "summary": "w".repeat(PROPOSAL_CHARS) });
        for proposal in [
            Value::Null,
            json!("x"),
            json!([]),
            json!({ "agents": [{ "brief": "a\u{202e}b" }] }),
            long,
        ] {
            assert_eq!(
                heard(&json!({ "succeeded": true, "proposal": proposal })),
                json!({ "succeeded": false, "reason": "refusedPlan" })
            );
        }
        let failed =
            |reason: &str| heard(&json!({ "succeeded": false, "reason": reason, "proposal": proposal(), "usage": { "costUSD": 0.5 } }));
        assert_eq!(
            failed("timedOut"),
            json!({ "succeeded": false, "reason": "timedOut", "costUSD": 0.5 })
        );
        assert_eq!(failed("<b>")["reason"], "failed");
    }
}
