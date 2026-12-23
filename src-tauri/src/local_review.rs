//! A result made on this computer that its team reviews before it's published (engine `macReviewV1`). The engine asks the
//! server and holds Publish; this only passes its answer on, shares the result when the person says so, and lets the
//! team's owner publish one of their own without review, after a native confirmation. The page never reaches
//! `runPublishWithoutReview` any other way.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::confirm::{self, Confirmations, Question};
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::Availability;

const READ: Option<Duration> = Some(Duration::from_secs(20));
/// Sharing sends the pictures too.
const SHARE: Option<Duration> = Some(Duration::from_secs(180));

async fn ask(session: &Session, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
    match session.features.mac_review {
        Availability::Available => session.request(method, params, deadline).await,
        Availability::Platform => Err(Failure::new("notOnWindows", "Publish isn't available on Windows yet.")),
        Availability::Engine => Err(Failure::new(
            "protocolMismatch",
            "Update the engine to follow the team's review rule here.",
        )),
    }
}

/// What the server says about publishing this lane's result now, as the engine read it.
#[tauri::command]
pub async fn thread_publish_review(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    ask(&session, "thread.publishReview", json!({ "thread": thread }), READ).await
}

/// Shares the result with the team for review: its pictures and what its checks said, never code.
#[tauri::command]
pub async fn thread_share_review(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    ask(&session, "thread.shareReview", json!({ "thread": thread }), SHARE).await
}

/// The result as the person saw it when they chose to publish it without review.
struct Seen {
    run: Uuid,
    version: Option<Uuid>,
    change: String,
}

/// What the dialog says is skipped, from the engine's fresh answer; None when nothing stands in the way any more.
fn skipped(fresh: &Value, seen: &Seen) -> Result<Option<&'static str>, Failure> {
    let id = |key: &str| fresh[key].as_str().and_then(|id| Uuid::parse_str(id).ok());
    let skipped = match fresh["state"].as_str() {
        Some("none" | "notRequired" | "waived" | "approved") => return Ok(None),
        Some("notShared") => "It hasn't been shared for review.",
        Some("waiting" | "cannotSee") => "It's waiting for a teammate's review.",
        Some("checks") => "Its checks haven't passed, so nobody can approve it yet.",
        Some("unfinished") => {
            return Err(Failure::new(
                "reviewUnfinished",
                "The latest turn changed files and didn't finish, so it has no result to publish. Continue the request.",
            ))
        }
        Some("changes") => {
            return Err(Failure::new(
                "review_changes_requested",
                "A teammate asked for changes to this result, so it can't be published without review.",
            ))
        }
        _ => {
            return Err(Failure::new(
                "reviewUnavailable",
                "Vix Code couldn't read this result's review. Try again.",
            ))
        }
    };
    if fresh["ownsTeam"] != true {
        return Err(refused("team_owner_only"));
    }
    if id("run") != Some(seen.run) || id("version") != seen.version || fresh["change"] != seen.change {
        return Err(refused("stale_review_version"));
    }
    Ok(Some(skipped))
}

fn question(project: &str, team: Option<&str>, skipped: &str) -> Question {
    let project = confirm::display_name(project, 80);
    let team = team
        .map(|team| confirm::display_name(team, 80))
        .filter(|team| !team.is_empty())
        .unwrap_or_else(|| "Your team".into());
    Question {
        title: format!("Publish {project} without review?"),
        message: format!(
            "{team} asks for a teammate's review before a result made on your own computer is published. {skipped} \
             Publishing now skips that review.\n\n\
             This covers this one result. The team can see that you chose it, and the next result needs a review again."
        ),
        allow: "Publish without review".into(),
    }
}

/// The server's refusals in plain words; any other failure as it is.
fn refused(reason: &str) -> Failure {
    let words = match reason {
        "team_owner_only" => "Only the team's owner can publish without review.",
        "run_not_host" => "Only the person whose computer made this result can publish it without review.",
        "run_not_found" => "Vixentio doesn't know this result any more. Continue the request to make a new one.",
        "review_not_required" => "This result doesn't need a review any more. Publish it.",
        "review_changes_requested" => "A teammate asked for changes to this result, so it can't be published without review.",
        "review_approved" => "This result was approved meanwhile. Publish it.",
        "stale_review_version" => "This result or its review changed since you opened it. Look at it again, then choose.",
        "run_ended" => "This result can't be published from here any more. Continue the request to make a new one.",
        "publish_started" => "This result is already being published.",
        "review_board_needed" | "review_not_shared" => "Share this result for review first.",
        _ => "Vixentio didn't allow publishing without review. Check the review, then try again.",
    };
    Failure::new(reason, words)
}

fn plain(failure: Failure) -> Failure {
    match failure.reason.as_str() {
        "offline" | "sessionEnded" | "signedOut" | "updateRequired" | "rateLimited" | "server" | "busy" => failure,
        reason => refused(reason),
    }
}

/// Reads the review again, asks natively each time, sends the waiver for the version the person saw, then tells the engine
/// which change it is of. Nothing is sent when nothing stands in the way, or when anything changed.
async fn waive<F: Future<Output = Result<Value, Failure>>>(
    session: &Session,
    confirmations: &Confirmations,
    thread: Uuid,
    seen: Seen,
    project: &str,
    team: Option<&str>,
    send: impl FnOnce(Value) -> F,
) -> Result<(), Failure> {
    let fresh = ask(session, "thread.publishReview", json!({ "thread": thread }), READ).await?;
    let Some(skipped) = skipped(&fresh, &seen)? else { return Ok(()) };
    confirmations.require(Some(question(project, team, skipped))).await?;
    send(json!({ "action": "runPublishWithoutReview", "run": seen.run, "version": seen.version }))
        .await
        .map_err(plain)?;
    ask(
        session,
        "thread.reviewWaived",
        json!({ "thread": thread, "run": seen.run, "change": seen.change }),
        READ,
    )
    .await?;
    Ok(())
}

/// The team's owner publishes their own computer's result without review: `run`, `version` and `change` are what the page
/// showed. It only takes the review out of the way; Publish asks the server again.
#[tauri::command]
pub async fn thread_publish_without_review(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    thread: Uuid,
    run: Uuid,
    version: Option<Uuid>,
    change: String,
) -> Result<(), Failure> {
    if run.is_nil() || version.is_some_and(|id| id.is_nil()) || change.len() != 64 || !change.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Failure::invalid("That isn't a result."));
    }
    let session = state.engine.session().await?;
    let project = match session.project_of(thread).await {
        Some(id) => state.projects.get(id).await,
        None => None,
    }
    .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    let hash = crate::host::local_repository_hash(&project.root);
    let team = state
        .host
        .team_projects()
        .into_iter()
        .find(|link| Some(&link.repository_hash) == hash.as_ref())
        .and_then(|link| state.host.team_title(link.share));
    let (backend, account) = state.account()?;
    waive(
        &session,
        &confirmations,
        thread,
        Seen { run, version, change },
        &project.name,
        team.as_deref(),
        |body| crate::backend::call_confirmed(&state.http, backend, account, body),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::confirm::{Answer, Confirmer};
    use crate::lanes::tests::session;
    use std::sync::Mutex;

    struct Fake(bool, Arc<Mutex<Vec<Question>>>);
    impl Confirmer for Fake {
        fn ask(&self, question: Question) -> Answer {
            self.1.lock().unwrap().push(question);
            let yes = self.0;
            Box::pin(async move { yes })
        }
    }

    const RUN: &str = "6b1f8c1e-3a54-4a5c-9f3e-0d8a4d1c2b3a";
    const VERSION: &str = "0c9a7f52-5d1b-4e0e-8a77-2f6f3f1f9e11";
    fn change() -> String {
        "ab".repeat(32)
    }
    fn seen(version: Option<&str>) -> Seen {
        Seen {
            run: RUN.parse().unwrap(),
            version: version.map(|id| id.parse().unwrap()),
            change: change(),
        }
    }
    fn answer(state: &str, version: Option<&str>) -> Value {
        json!({ "state": state, "run": RUN, "version": version, "change": change(), "ownsTeam": true })
    }
    fn waiting(_: &str, _: &Value) -> Value {
        answer("waiting", Some(VERSION))
    }

    /// The method names the engine got, the bodies the server got, the questions asked, and the answer.
    async fn run(
        yes: bool,
        engine: fn(&str, &Value) -> Value,
        server: Result<Value, Failure>,
    ) -> (Vec<Value>, Vec<Value>, Vec<Question>, Result<(), Failure>) {
        let (session, calls) = session(json!(["publishV1", "macReviewV1"]), engine);
        let asked = Arc::new(Mutex::new(vec![]));
        let sent = Mutex::new(vec![]);
        let answer = waive(
            &session,
            &Confirmations::new(Box::new(Fake(yes, asked.clone()))),
            Uuid::new_v4(),
            seen(Some(VERSION)),
            "acme-web",
            Some("Acme"),
            |body| {
                sent.lock().unwrap().push(body);
                async { server }
            },
        )
        .await;
        let calls = calls.lock().unwrap().clone();
        let asked = asked.lock().unwrap().clone();
        (calls, sent.into_inner().unwrap(), asked, answer)
    }

    #[tokio::test]
    async fn the_waiver_goes_out_only_after_the_native_yes_and_names_what_was_seen() {
        let (calls, sent, asked, answer) = run(false, waiting, Ok(json!({}))).await;
        assert_eq!(answer.unwrap_err().reason, "declined");
        assert!(sent.is_empty() && calls.len() == 1 && asked.len() == 1);
        assert_eq!(asked[0].title, "Publish acme-web without review?");
        assert_eq!(asked[0].allow, "Publish without review");
        for words in [
            "Acme asks",
            "waiting for a teammate's review",
            "skips that review",
            "this one result",
        ] {
            assert!(asked[0].message.contains(words), "{words}");
        }

        let (calls, sent, asked, answer) = run(true, waiting, Ok(json!({}))).await;
        answer.unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(
            sent,
            [json!({ "action": "runPublishWithoutReview", "run": RUN, "version": VERSION })]
        );
        assert_eq!(calls[1]["method"], "thread.reviewWaived");
        assert_eq!(calls[1]["params"]["change"], change());
    }

    #[tokio::test]
    async fn a_refusal_is_said_in_plain_words_and_the_engine_hears_nothing() {
        for (reason, words) in [
            ("team_owner_only", "Only the team's owner"),
            ("publish_started", "already being published"),
            ("review_changes_requested", "asked for changes"),
            ("something_new", "didn't allow"),
        ] {
            let (calls, _, _, answer) = run(true, waiting, Err(Failure::new(reason, "Vixentio refused the request."))).await;
            let failure = answer.unwrap_err();
            assert_eq!(failure.reason, reason);
            assert!(failure.message.contains(words), "{}", failure.message);
            assert_eq!(calls.len(), 1);
        }
        let (_, _, _, answer) = run(true, waiting, Err(Failure::new("offline", "Can't reach Vixentio."))).await;
        assert_eq!(answer.unwrap_err().message, "Can't reach Vixentio.");
    }

    #[tokio::test]
    async fn an_approved_result_asks_nothing_and_an_older_engine_is_sent_nothing() {
        let (_, sent, asked, answer) = run(true, |_, _| self::answer("approved", Some(VERSION)), Ok(json!({}))).await;
        answer.unwrap();
        assert!(sent.is_empty() && asked.is_empty());

        let (older, calls) = session(json!(["publishV1"]), waiting);
        let failure = ask(&older, "thread.publishReview", json!({}), READ).await.unwrap_err();
        assert!(matches!(failure.reason.as_str(), "protocolMismatch" | "notOnWindows"));
        assert!(calls.lock().unwrap().is_empty());
    }

    #[test]
    fn anything_that_changed_since_the_page_is_refused_before_asking() {
        let reason = |fresh: Value, version| skipped(&fresh, &seen(version)).unwrap_err().reason;
        assert!(skipped(&answer("notShared", None), &seen(None)).unwrap().is_some());
        assert_eq!(reason(answer("waiting", Some(VERSION)), None), "stale_review_version");
        assert_eq!(reason(answer("unfinished", Some(VERSION)), Some(VERSION)), "reviewUnfinished");
        assert_eq!(reason(answer("waiting", Some(RUN)), Some(VERSION)), "stale_review_version");
        assert_eq!(reason(answer("changes", Some(VERSION)), Some(VERSION)), "review_changes_requested");
        let mut other = answer("waiting", Some(VERSION));
        other["change"] = json!("cd".repeat(32));
        assert_eq!(reason(other.clone(), Some(VERSION)), "stale_review_version");
        other["ownsTeam"] = json!(false);
        assert_eq!(reason(other, Some(VERSION)), "team_owner_only");
        assert_eq!(reason(json!({ "state": "new" }), None), "reviewUnavailable");
    }
}
