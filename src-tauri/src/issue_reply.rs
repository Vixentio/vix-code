//! Writing back to the issue a request came from: a comment in the person's own words, and closing it once the request's
//! pull request is merged. Both run only on their press, as themselves, through their own `gh` or `glab`.
//!
//! The window names an issue; the repository is the project's own origin, read here, and an issue of any other is
//! refused. The words go to the program on its standard input, never as an argument. Before a comment is posted the
//! issue is read, and the same words by the same person are never posted a second time, so after an unclear failure (the
//! program can't say whether GitHub took it) pressing again is safe. Nothing here runs by itself or for an agent.
use crate::{
    commands::AppState,
    failure::Failure,
    forge::{self, Repository},
    issues::{gitlab_url, is_gitlab_issue},
    merge_request::{self, glab, plain_lines, username},
    pull_request::{self, body_text, gh_run, gh_run_fed, words},
    pull_status::{self, Output, Run},
    start_point::project_root,
    terminal_saved::redact,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;
use tokio::process::Command;
use uuid::Uuid;

/// One write at a time, so two presses can't both find the words missing.
static WRITER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// GitHub's own bound on a comment is 65,536; `body_text` keeps ours at 20,000.
const COMMENTS: usize = 100;
const BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    GitHub,
    GitLab,
}

/// The issue as the request keeps it: which it is, and the repository it was picked from.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IssueAt {
    source: Source,
    repo: String,
    number: u64,
}

/// What the issue is now.
#[derive(Debug, PartialEq, Serialize)]
pub struct IssueNow {
    url: String,
    open: bool,
    /// The person already posted these exact words there.
    posted: bool,
}

fn unreadable() -> Failure {
    Failure::new(
        "issueUnreadable",
        "Couldn’t read the issue. Check your connection and that you can open it, then try again.",
    )
}

fn unsure() -> Failure {
    Failure::new("issueUnsure", "It’s not clear whether the comment was posted.")
}

fn not_closed() -> Failure {
    Failure::new("issueUnsure", "It’s not clear whether the issue was closed.")
}

fn elsewhere() -> Failure {
    Failure::new(
        "issueElsewhere",
        "This issue isn’t in the repository this project’s origin names now, so Vix Code won’t write to it.",
    )
}

fn holds_secret() -> Failure {
    Failure::new(
        "holdsSecret",
        "This looks like it holds a password or key. Take it out before you post it.",
    )
}

/// The one place an issue can be written to: the project's own repository, and the issue in it.
#[derive(Debug)]
struct Place {
    source: Source,
    repo: Repository,
    number: u64,
}

impl Place {
    fn url(&self) -> String {
        match self.source {
            Source::GitHub => self.repo.issue(self.number),
            Source::GitLab => gitlab_url(&self.repo, self.number),
        }
    }

    fn rest(&self, more: &str) -> String {
        format!("/issues/{}{more}", self.number)
    }

    /// The words as this host shows them.
    fn words(&self, text: &str) -> String {
        match self.source {
            Source::GitHub => text.to_string(),
            Source::GitLab => plain_lines(text),
        }
    }
}

/// `gh issue view` with fixed fields, for this one repository.
fn view_args(place: &Place) -> Vec<String> {
    let number = place.number.to_string();
    [
        "issue",
        "view",
        &number,
        "--repo",
        &place.repo.argument(),
        "--json",
        "number,url,state,comments",
    ]
    .map(String::from)
    .to_vec()
}

/// The words come on standard input (`--body-file -`).
fn comment_args(place: &Place) -> Vec<String> {
    let number = place.number.to_string();
    ["issue", "comment", &number, "--repo", &place.repo.argument(), "--body-file", "-"]
        .map(String::from)
        .to_vec()
}

fn close_args(place: &Place) -> Vec<String> {
    ["issue", "close", &place.number.to_string(), "--repo", &place.repo.argument()]
        .map(String::from)
        .to_vec()
}

fn how(seconds: u64, failed: fn() -> Failure) -> Run {
    Run {
        output: Output::Bounded(BYTES),
        seconds,
        failed,
    }
}

fn same(said: &Value, text: &str) -> bool {
    said.as_str().is_some_and(|said| said.replace("\r\n", "\n").trim() == text.trim())
}

/// The person's words, as they can be posted: bounded, and without anything that looks like a password or key.
fn postable(text: &str) -> Result<String, Failure> {
    let text = body_text(text)?.trim().to_string();
    if redact(&text) != text {
        return Err(holds_secret());
    }
    Ok(text)
}

/// The programs an issue is reached through; the tests' stand-ins take their place.
struct Tools<G, L> {
    gh: G,
    glab: L,
}

impl<G, L> Tools<G, L>
where
    G: Fn() -> Result<Command, Failure>,
    L: Fn() -> Result<Command, Failure>,
{
    /// The issue's place, when it's in the repository the project's origin names now.
    async fn place(&self, root: &Path, issue: &IssueAt) -> Result<Place, Failure> {
        if !(1..=100_000_000).contains(&issue.number) {
            return Err(Failure::invalid("Choose an issue of this project."));
        }
        let gitlab = merge_request::of_project(&self.gh, &self.glab, root).await?;
        let repo = match (issue.source, gitlab) {
            (Source::GitLab, Some(repo)) => repo,
            (Source::GitHub, None) => forge::github(&self.gh, root, elsewhere).await?,
            _ => return Err(elsewhere()),
        };
        if !issue.repo.eq_ignore_ascii_case(&repo.argument()) {
            return Err(elsewhere());
        }
        Ok(Place {
            source: issue.source,
            repo,
            number: issue.number,
        })
    }

    async fn read(&self, place: &Place, text: Option<&str>) -> Result<IssueNow, Failure> {
        let words = text.map(|text| place.words(text));
        let (open, posted) = match place.source {
            Source::GitHub => {
                let (bytes, _) = gh_run(&self.gh, &place.repo.host, view_args(place), how(30, unreadable)).await?;
                let issue: Value = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
                // A pull request's number answers here too, with its own address.
                let ours =
                    issue["number"] == place.number && issue["url"].as_str().is_some_and(|url| url.eq_ignore_ascii_case(&place.url()));
                let comments = issue["comments"].as_array().filter(|_| ours).ok_or_else(unreadable)?;
                let posted = words.is_some_and(|words| {
                    comments
                        .iter()
                        .any(|comment| comment["viewerDidAuthor"] == true && same(&comment["body"], &words))
                });
                (is_open(&issue["state"], "OPEN", "CLOSED")?, posted)
            }
            Source::GitLab => {
                let host = &place.repo.host;
                let issue = merge_request::read(&self.glab, host, &merge_request::api(&place.repo, &place.rest(""))).await?;
                if !is_gitlab_issue(&issue, &place.repo, place.number) {
                    return Err(unreadable());
                }
                let mut posted = false;
                if let Some(words) = words {
                    let user = ["api", "--hostname", host, "user"].map(String::from);
                    let me = username(&merge_request::read(&self.glab, host, &user).await?).ok_or_else(unreadable)?;
                    let newest = place.rest(&format!("/notes?sort=desc&order_by=created_at&per_page={COMMENTS}"));
                    let notes = merge_request::read(&self.glab, host, &merge_request::api(&place.repo, &newest)).await?;
                    posted = notes.as_array().ok_or_else(unreadable)?.iter().any(|note| {
                        note["system"] != true && username(&note["author"]).as_deref() == Some(me.as_str()) && same(&note["body"], &words)
                    });
                }
                (is_open(&issue["state"], "opened", "closed")?, posted)
            }
        };
        Ok(IssueNow {
            url: place.url(),
            open,
            posted,
        })
    }

    async fn comment(&self, place: &Place, text: &str) -> Result<IssueNow, Failure> {
        let text = postable(text)?;
        let _writer = WRITER.lock().await;
        let now = self.read(place, Some(&text)).await?;
        if now.posted {
            return Ok(now);
        }
        let words = place.words(&text);
        match place.source {
            Source::GitHub => {
                gh_run_fed(&self.gh, &place.repo.host, comment_args(place), how(60, unsure), words.into_bytes()).await?;
            }
            Source::GitLab => {
                let note = merge_request::write(
                    &self.glab,
                    &place.repo,
                    "POST",
                    &place.rest("/notes"),
                    &json!({ "body": words }),
                    unsure,
                )
                .await?;
                if !note["id"].is_u64() {
                    return Err(unsure());
                }
            }
        }
        Ok(IssueNow { posted: true, ..now })
    }

    /// Closes it, only while the pull request the request became is merged.
    async fn close(&self, place: &Place, pull: &str) -> Result<IssueNow, Failure> {
        let merged = match place.source {
            Source::GitHub => {
                let t = pull_request::target(pull)?;
                if t.host != place.repo.host || !t.repo().eq_ignore_ascii_case(&place.repo.path) {
                    return Err(Failure::invalid("That pull request isn’t in this project’s repository."));
                }
                let args = ["pr", "view", &t.number, "--repo", &t.place(), "--json", "state"]
                    .map(String::from)
                    .to_vec();
                let (bytes, _) = gh_run(&self.gh, &t.host, args, how(30, unreadable)).await?;
                serde_json::from_slice::<Value>(&bytes).map_err(|_| unreadable())?["state"] == "MERGED"
            }
            Source::GitLab => merge_request::is_merged(&self.glab, &place.repo, pull).await?,
        };
        if !merged {
            return Err(Failure::new(
                "pullNotMerged",
                "The change isn’t merged yet, so the issue stays open.",
            ));
        }
        let now = self.read(place, None).await?;
        if !now.open {
            return Ok(now);
        }
        match place.source {
            Source::GitHub => {
                gh_run(&self.gh, &place.repo.host, close_args(place), how(60, not_closed)).await?;
            }
            Source::GitLab => {
                let issue = merge_request::write(
                    &self.glab,
                    &place.repo,
                    "PUT",
                    &place.rest(""),
                    &json!({ "state_event": "close" }),
                    not_closed,
                )
                .await?;
                if issue["state"] != "closed" {
                    return Err(not_closed());
                }
            }
        }
        Ok(IssueNow { open: false, ..now })
    }
}

fn is_open(state: &Value, open: &str, closed: &str) -> Result<bool, Failure> {
    match words(state, 20) {
        state if state == open => Ok(true),
        state if state == closed => Ok(false),
        _ => Err(unreadable()),
    }
}

fn tools() -> Tools<impl Fn() -> Result<Command, Failure>, impl Fn() -> Result<Command, Failure>> {
    Tools { gh: pull_status::gh, glab }
}

/// The issue now: its address, whether it's open, and whether these words of the person's are already there. Reads only.
#[tauri::command]
pub async fn issue_now(state: State<'_, AppState>, project: Uuid, issue: IssueAt, text: Option<String>) -> Result<IssueNow, Failure> {
    let place = tools().place(&project_root(&state, project).await?, &issue).await?;
    tools().read(&place, text.as_deref()).await
}

/// Posts the person's own words on the issue, on their press.
#[tauri::command]
pub async fn issue_comment(state: State<'_, AppState>, project: Uuid, issue: IssueAt, text: String) -> Result<IssueNow, Failure> {
    let place = tools().place(&project_root(&state, project).await?, &issue).await?;
    tools().comment(&place, &text).await
}

/// Closes the issue on the person's press, once the request's pull request is merged.
#[tauri::command]
pub async fn issue_close(state: State<'_, AppState>, project: Uuid, issue: IssueAt, pull: String) -> Result<IssueNow, Failure> {
    let place = tools().place(&project_root(&state, project).await?, &issue).await?;
    forge::admit(&state, &pull).await;
    tools().close(&place, &pull).await
}

#[cfg(all(test, unix))]
mod tests;
