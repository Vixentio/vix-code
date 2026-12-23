//! A comment on the Linear issue a request came from, in the person's own words and on their own press.
//!
//! Linear is reached through Vixentio's `linear-reply` function, which can read one issue and add one comment to it and
//! nothing else, over a connection the person makes for this alone; the connection bots read through stays read-only.
//! The window names a request, never an issue: the issue is the one the saved request came from (`restore.rs`). No agent
//! or bot reaches this: the engine's own calls (`backend::allowed_for_host`, `host.connectorRead`) and the page's
//! (`backend_call`) don't name the function.
//!
//! Each press has an id. The server posts a press once and never the same words on the same issue twice, so when the
//! answer was lost the issue is read (`linear_reply_check`) before the words may go again.
use crate::{
    auth::Account,
    backend::{self, Refusal},
    commands::AppState,
    config::Backend,
    connectors,
    failure::Failure,
    pull_request::body_text,
    restore::Requests,
    terminal_saved::redact,
};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, State};
use uuid::Uuid;

/// Reading the connection, the issue and Linear's answer to the comment, each within its own bound on the server.
const PATIENCE: Duration = Duration::from_secs(75);

/// The Linear issue a request came from: its workspace's name in Linear's addresses, and its key.
#[derive(Debug, PartialEq)]
pub(crate) struct IssueAt {
    workspace: String,
    key: String,
}

impl IssueAt {
    /// The saved request's issue. One picked before requests kept the workspace has no place to comment on.
    fn of(issue: Option<Value>) -> Result<Self, Failure> {
        let text = |name: &str| {
            issue
                .as_ref()
                .and_then(|issue| issue[name].as_str())
                .unwrap_or_default()
                .to_string()
        };
        let (workspace, key) = (text("workspace"), text("key"));
        let known = text("source") == "linear" && is_workspace(&workspace) && is_key(&key);
        known
            .then_some(IssueAt { workspace, key })
            .ok_or_else(|| Failure::new("issueUnknown", "Vix Code doesn’t know which Linear issue this request came from."))
    }

    fn url(&self) -> String {
        format!("https://linear.app/{}/issue/{}", self.workspace, self.key)
    }
}

fn is_workspace(text: &str) -> bool {
    (1..=64).contains(&text.len())
        && !text.starts_with('-')
        && text.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_key(text: &str) -> bool {
    let Some((team, number)) = text.split_once('-') else { return false };
    (1..=10).contains(&team.len())
        && team.starts_with(|c: char| c.is_ascii_uppercase())
        && team.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        && (1..=7).contains(&number.len())
        && !number.starts_with('0')
        && number.bytes().all(|b| b.is_ascii_digit())
}

/// Whether the person can comment from here.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Off,
    Connect,
    Ready,
}

/// The issue as Linear has it now, and whether the comment is on it (`None` when it was only read).
#[derive(Debug, PartialEq, Serialize)]
pub struct LinearNow {
    url: String,
    title: String,
    open: bool,
    posted: Option<bool>,
}

fn unreadable() -> Failure {
    Failure::new("server", "Vixentio’s answer wasn’t readable. Try again in a moment.")
}

fn unsure() -> Failure {
    Failure::new("issueUnsure", "It’s not clear whether the comment was posted.")
}

/// The server's refusal in fixed words, never its text. None for one that doesn't say the comment wasn't posted.
fn refusal((status, answer): &Refusal) -> Option<Failure> {
    let (reason, message) = match (*status, answer["error"].as_str().unwrap_or_default()) {
        (StatusCode::UNAUTHORIZED, _) => ("notSignedIn", "Sign in to Vixentio to comment on Linear issues."),
        (StatusCode::UPGRADE_REQUIRED, _) => ("updateRequired", "Vixentio needs a newer Vix Code. Update it to continue."),
        (_, "rate_limited") => ("rateLimited", "That’s many comments in an hour. Wait a while, then try again."),
        (_, "not_available") => ("notAvailable", "Commenting on Linear issues isn’t available right now."),
        // A server that doesn't have the function yet.
        (StatusCode::NOT_FOUND, "") => ("notAvailable", "Commenting on Linear issues isn’t available right now."),
        (_, "not_connected") => ("notConnected", "Connect Linear for comments first."),
        (_, "needs_attention") => ("needsAttention", "The connection for comments stopped working. Connect Linear for comments again."),
        (_, "wrong_rights") => ("wrongRights", "Linear gave this connection other rights than reading and commenting, so Vix Code won’t use it. Connect Linear for comments again."),
        (_, "issue_not_found") => ("issueNotFound", "Linear has no such issue for you. It may be deleted, or in a workspace you didn’t choose when you connected."),
        (_, "issue_elsewhere") => ("issueElsewhere", "Linear’s issue isn’t the one this request came from: it was moved, or you connected another workspace."),
        (_, "holds_secret") => ("holdsSecret", "This looks like it holds a password or key. Take it out before you post it."),
        (_, "linear_unavailable") => ("issueUnreadable", "Couldn’t read the issue in Linear. Try again in a moment."),
        (_, "someone_elses_connection") => ("someoneElses", "That sign-in belongs to another connection. Connect Linear for comments again."),
        (_, "expired") => ("expired", "The sign-in took too long. Connect Linear for comments again."),
        (_, "bad_request") => ("invalidInput", "Vixentio couldn’t use that comment."),
        (_, "busy") => ("server", "Vixentio is busy. Try again in a moment."),
        _ => return None,
    };
    Some(Failure::new(reason, message))
}

/// One call to the function. `Err(None)`: it isn't known what the call did.
async fn call(http: &reqwest::Client, backend: &Backend, account: &Account, body: Value) -> Result<Value, Option<Failure>> {
    if !account.summary().await.signed_in {
        return Err(Some(Failure::new(
            "notSignedIn",
            "Sign in to Vixentio to comment on Linear issues.",
        )));
    }
    match backend::call_linear_reply(http, backend, account, body, PATIENCE).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(refused)) => Err(refusal(&refused)),
        Err(failure) => Err(matches!(
            failure.reason.as_str(),
            "signedOut" | "sessionEnded" | "notConfigured" | "notAllowed" | "invalidInput"
        )
        .then_some(failure)),
    }
}

/// A call that changes nothing on the issue: not knowing is only a failure to read.
async fn read(http: &reqwest::Client, backend: &Backend, account: &Account, body: Value) -> Result<Value, Failure> {
    call(http, backend, account, body).await.map_err(|failure| {
        failure.unwrap_or_else(|| Failure::new("server", "Vixentio couldn’t answer. Check your connection and try again."))
    })
}

fn now(answer: &Value, at: &IssueAt, posted: Option<bool>) -> Option<LinearNow> {
    let title: String = answer["title"].as_str()?.chars().filter(|c| !c.is_control()).take(300).collect();
    (answer["url"] == at.url()).then_some(LinearNow {
        url: at.url(),
        title,
        open: answer["open"].as_bool()?,
        posted,
    })
}

/// The person's words as they are posted: what they see, bounded, without anything that looks like a password or key.
fn postable(text: &str) -> Result<String, Failure> {
    let text = body_text(text)?.trim().to_string();
    if redact(&text) != text {
        return Err(Failure::new(
            "holdsSecret",
            "This looks like it holds a password or key. Take it out before you post it.",
        ));
    }
    Ok(text)
}

fn press_body(action: &str, at: &IssueAt, press: Uuid, text: &str) -> Value {
    json!({ "action": action, "id": press.to_string(), "workspace": at.workspace, "key": at.key, "text": text })
}

async fn issue(http: &reqwest::Client, backend: &Backend, account: &Account, at: &IssueAt) -> Result<LinearNow, Failure> {
    let body = json!({ "action": "issue", "workspace": at.workspace, "key": at.key });
    now(&read(http, backend, account, body).await?, at, None).ok_or_else(unreadable)
}

async fn comment(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    at: &IssueAt,
    press: Uuid,
    text: &str,
) -> Result<LinearNow, Failure> {
    let answer = call(http, backend, account, press_body("comment", at, press, &postable(text)?))
        .await
        .map_err(|failure| failure.unwrap_or_else(unsure))?;
    match answer["state"].as_str() {
        Some("sent") => now(&answer, at, Some(true)).ok_or_else(unsure),
        Some("not_sent") => Err(Failure::new("notPosted", "Linear didn’t take the comment. You can post it again.")),
        _ => Err(unsure()),
    }
}

/// What became of a press whose answer never came. Reads only.
async fn check(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    at: &IssueAt,
    press: Uuid,
    text: &str,
) -> Result<LinearNow, Failure> {
    let answer = read(http, backend, account, press_body("check", at, press, &postable(text)?)).await?;
    match answer["state"].as_str() {
        Some("sent") => now(&answer, at, Some(true)).ok_or_else(unreadable),
        Some("not_sent") => now(&answer, at, Some(false)).ok_or_else(unreadable),
        Some("unsure") => Err(Failure::new(
            "issueUnsure",
            "Linear doesn’t show it yet. Read the issue again in a minute, or look at it in Linear.",
        )),
        _ => Err(unreadable()),
    }
}

/// The browser came back from connecting for comments: finished as the signed-in person, in fixed words.
pub(crate) async fn complete(http: &reqwest::Client, backend: &Backend, account: &Account, session: &str) -> Value {
    let body = json!({ "action": "complete", "session_uri": session });
    match read(http, backend, account, body).await {
        Ok(answer) if answer["state"] == "connected" => json!({ "state": "connected" }),
        Ok(_) => json!({ "state": "failed", "message": unreadable().message }),
        Err(failure) => json!({ "state": "failed", "message": failure.message }),
    }
}

async fn access(http: &reqwest::Client, backend: &Backend, account: &Account) -> Result<Access, Failure> {
    match read(http, backend, account, json!({ "action": "state" })).await {
        Ok(answer) => serde_json::from_value(answer["state"].clone()).map_err(|_| unreadable()),
        Err(failure) if failure.reason == "notAvailable" => Ok(Access::Off),
        Err(failure) => Err(failure),
    }
}

/// Whether commenting is offered: off, waiting for its connection, or ready.
#[tauri::command]
pub async fn linear_reply_state(state: State<'_, AppState>) -> Result<Access, Failure> {
    let (backend, account) = state.account()?;
    access(&state.http, backend, account).await
}

/// Opens Linear's own page, where the person allows reading and commenting.
#[tauri::command]
pub async fn linear_reply_connect(app: AppHandle, state: State<'_, AppState>) -> Result<Option<&'static str>, Failure> {
    let (backend, account) = state.account()?;
    let answer = read(&state.http, backend, account, json!({ "action": "connect" })).await?;
    let link = answer["url"].as_str().ok_or_else(unreadable)?;
    connectors::open_page(app, &state, link, connectors::Page::LinearComments).await
}

/// Removes the connection for comments, here and in Linear. The one bots read through stays.
#[tauri::command]
pub async fn linear_reply_disconnect(state: State<'_, AppState>) -> Result<(), Failure> {
    let (backend, account) = state.account()?;
    read(&state.http, backend, account, json!({ "action": "disconnect" }))
        .await
        .map(|_| ())
}

/// The issue the request came from, as it is now. Reads only.
#[tauri::command]
pub async fn linear_reply_issue(
    state: State<'_, AppState>,
    requests: State<'_, Arc<Requests>>,
    request: Uuid,
) -> Result<LinearNow, Failure> {
    let (backend, account) = state.account()?;
    issue(&state.http, backend, account, &IssueAt::of(requests.issue_of(request))?).await
}

/// Posts the person's own words on that issue, on their press.
#[tauri::command]
pub async fn linear_reply_comment(
    state: State<'_, AppState>,
    requests: State<'_, Arc<Requests>>,
    request: Uuid,
    press: Uuid,
    text: String,
) -> Result<LinearNow, Failure> {
    let (backend, account) = state.account()?;
    let at = IssueAt::of(requests.issue_of(request))?;
    comment(&state.http, backend, account, &at, press, &text).await
}

/// What became of a press whose answer never came. Reads only.
#[tauri::command]
pub async fn linear_reply_check(
    state: State<'_, AppState>,
    requests: State<'_, Arc<Requests>>,
    request: Uuid,
    press: Uuid,
    text: String,
) -> Result<LinearNow, Failure> {
    let (backend, account) = state.account()?;
    let at = IssueAt::of(requests.issue_of(request))?;
    check(&state.http, backend, account, &at, press, &text).await
}

/// Opens the request's issue in Linear, at the address Rust builds from the saved request.
#[tauri::command]
pub async fn linear_reply_open(requests: State<'_, Arc<Requests>>, request: Uuid) -> Result<(), Failure> {
    let at = IssueAt::of(requests.issue_of(request))?;
    if crate::publish::system_open(&at.url()).await {
        return Ok(());
    }
    Err(Failure::new("openFailed", "Vix Code couldn’t open your browser."))
}

#[cfg(test)]
mod tests;
