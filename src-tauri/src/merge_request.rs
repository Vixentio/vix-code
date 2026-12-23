//! Merge requests on GitLab, gitlab.com or a company's own, through the person's own `glab`: a project's open ones, one's
//! page (its state, pipeline and comments), commenting on it, asking for reviewers, and merging it. The engine's Publish
//! opens one with the same rules (`gitlabPublishV1`).
//!
//! A project is GitLab's when its origin's host says so by name, or when gh isn't signed in to that host and glab is.
//! As with gh (`forge.rs`) the host comes only from a registered project's own origin, and glab is asked about one only
//! while `glab auth status --hostname <host>` says it's signed in. glab keeps the sign-in; tokens in the environment are
//! taken out of its own, since it would send those to any host. Every run is `glab api` with a fixed path of GitLab's
//! REST API, built from checked parts, outside any checkout. No answer of glab's crosses IPC as it came.
use crate::{
    commands::AppState,
    failure::Failure,
    forge::{self, Repository},
    publish::system_open,
    pull_request::{body_text, branch, is_sha, when, words},
    pull_status::{self, check_url, run_fed, Output, Run},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::State;
use tokio::process::Command;

const LIMIT: usize = 50;
const PAGE: usize = 100;
const REVIEWERS: usize = 10;
const BYTES: usize = 8 * 1024 * 1024;
const BODY_CHARS: usize = 60_000;
const SIGNED_IN: Duration = Duration::from_secs(5 * 60);

static READY: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

fn unavailable() -> Failure {
    Failure::new("glabUnavailable", "Couldn’t read GitLab. Check your GitLab CLI access.")
}

fn unconfirmed() -> Failure {
    Failure::new(
        "glabRefused",
        "GitLab didn’t confirm the merge. Its pipeline, approvals or rules may have changed; check the merge request again.",
    )
}

fn signed_out(host: &str) -> Failure {
    Failure::new(
        "glabSignedOut",
        &format!("Sign in to {host} with glab: run glab auth login --hostname {host} in Terminal, then try again."),
    )
}

fn refuse<T>(reason: &str, message: impl AsRef<str>) -> Result<T, Failure> {
    Err(Failure::new(reason, message.as_ref()))
}

pub(crate) fn glab() -> Result<Command, Failure> {
    if cfg!(debug_assertions) {
        if let Some(path) = std::env::var_os("VIXCODE_GLAB") {
            return Ok(Command::new(path));
        }
    }
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].into_iter().map(PathBuf::from))
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(if cfg!(windows) { "glab.exe" } else { "glab" }))
        .find(|file| file.is_file())
        .map(Command::new)
        .ok_or_else(|| {
            Failure::new(
                "glabMissing",
                "Install glab, GitLab’s own command line tool, and sign in with it to see merge requests and issues here.",
            )
        })
}

async fn run(command: Command, host: &str, args: &[String], how: Run) -> Result<Vec<u8>, Failure> {
    fed(command, host, args, how, None).await
}

async fn fed(command: Command, host: &str, args: &[String], how: Run, input: Option<Vec<u8>>) -> Result<Vec<u8>, Failure> {
    let mut command = command;
    command
        .current_dir(std::env::temp_dir())
        .args(args)
        .env("GITLAB_HOST", host)
        .env("NO_PROMPT", "1")
        .env("GLAB_CHECK_UPDATE", "false")
        .env("GLAB_SEND_TELEMETRY", "false");
    for name in [
        "GITLAB_TOKEN",
        "GITLAB_ACCESS_TOKEN",
        "OAUTH_TOKEN",
        "GLAB_ENABLE_CI_AUTOLOGIN",
        "GITLAB_API_HOST",
        "GITLAB_URI",
        "GL_HOST",
    ] {
        command.env_remove(name);
    }
    run_fed(command, host, how, input).await.map(|(bytes, _)| bytes)
}

async fn signed_in(program: &impl Fn() -> Result<Command, Failure>, host: &str) -> Result<(), Failure> {
    if READY.lock().unwrap().get(host).is_some_and(|at| at.elapsed() < SIGNED_IN) {
        return Ok(());
    }
    let how = Run {
        output: Output::Status,
        seconds: 15,
        failed: unavailable,
    };
    let args = ["auth", "status", "--hostname", host].map(String::from);
    run(program()?, host, &args, how).await.map_err(|failure| {
        if failure.reason == "ghSignedOut" {
            signed_out(host)
        } else {
            failure
        }
    })?;
    READY.lock().unwrap().insert(host.to_string(), Instant::now());
    Ok(())
}

/// A project's path: a group, any groups in it, and the project, each in GitLab's own letters.
pub(crate) fn valid_path(path: &str) -> bool {
    let part = |part: &str| {
        (1..=255).contains(&part.len())
            && part.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && !part.ends_with('.')
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
    };
    (2..=21).contains(&path.split('/').count()) && path.split('/').all(part)
}

pub(crate) fn api(repo: &Repository, rest: &str) -> Vec<String> {
    vec![
        "api".into(),
        "--hostname".into(),
        repo.host.clone(),
        format!("projects/{}{rest}", repo.path.replace('/', "%2F")),
    ]
}

fn merge_args(t: &Target, head: &str) -> Vec<String> {
    let mut args = api(&t.repo, &format!("/merge_requests/{}/merge", t.number));
    args.extend(["--method".into(), "PUT".into(), "--raw-field".into(), format!("sha={head}")]);
    args
}

pub(crate) async fn read(program: &impl Fn() -> Result<Command, Failure>, host: &str, args: &[String]) -> Result<Value, Failure> {
    signed_in(program, host).await?;
    let how = Run {
        output: Output::Bounded(BYTES),
        seconds: 30,
        failed: unavailable,
    };
    let bytes = run(program()?, host, args, how).await?;
    serde_json::from_slice(&bytes).map_err(|_| unavailable())
}

/// One write to GitLab's API: a method, a path built here, and its JSON on glab's standard input, so a person's words are
/// never an argument. Answers what GitLab says it is now.
pub(crate) async fn write(
    program: &impl Fn() -> Result<Command, Failure>,
    repo: &Repository,
    method: &str,
    rest: &str,
    body: &Value,
    failed: fn() -> Failure,
) -> Result<Value, Failure> {
    signed_in(program, &repo.host).await?;
    let mut args = api(repo, rest);
    args.extend(["--method", method, "--header", "Content-Type: application/json", "--input", "-"].map(String::from));
    let how = Run {
        output: Output::Bounded(BYTES),
        seconds: 60,
        failed,
    };
    let answer = fed(program()?, &repo.host, &args, how, Some(body.to_string().into_bytes())).await?;
    serde_json::from_slice(&answer).map_err(|_| failed())
}

/// GitLab runs a line that starts with `/word` as a command (`/close`, `/merge`), even in a comment. A backslash keeps
/// the line's words as words, and it reads the same there.
pub(crate) fn plain_lines(text: &str) -> String {
    let command = |line: &str| {
        line.strip_prefix('/')
            .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic()))
    };
    let lines = text.split('\n').map(|line| {
        let words = line.trim_start();
        if command(words) {
            format!("{}\\{words}", &line[..line.len() - words.len()])
        } else {
            line.to_string()
        }
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// Whether the merge request at this address is merged, asked again; only one of `repo`'s own.
pub(crate) async fn is_merged(program: &impl Fn() -> Result<Command, Failure>, repo: &Repository, url: &str) -> Result<bool, Failure> {
    let t = target(url)?;
    if t.repo != *repo {
        return Err(Failure::invalid("That merge request isn’t in this project’s repository."));
    }
    let mr = read(program, &repo.host, &one_args(&t)).await?;
    Ok(is_this(&mr, repo, t.number) && mr["state"] == "merged")
}

/// The project's repository when it's on GitLab; None when it's anything else, for `gh` to answer.
pub(crate) async fn of_project(
    gh: &impl Fn() -> Result<Command, Failure>,
    glab: &impl Fn() -> Result<Command, Failure>,
    root: &Path,
) -> Result<Option<Repository>, Failure> {
    let named = forge::named(root).await;
    if named.is_some_and(|name| name != "GitLab") {
        return Ok(None);
    }
    let Some(repo) = forge::repository(root).await?.filter(|repo| valid_path(&repo.path)) else {
        return Ok(None);
    };
    if named.is_some() {
        return signed_in(glab, &repo.host).await.map(|_| Some(repo));
    }
    let ours = repo.host != forge::GITHUB && forge::signed_in(gh, &repo.host).await.is_err() && signed_in(glab, &repo.host).await.is_ok();
    Ok(ours.then_some(repo))
}

/// Before Publish: a project on a host it doesn't work with is refused here, so nothing is pushed first. A project
/// without an origin, or on any other host, is the engine's to check: it asks gh about that host. `gitlab`: this engine
/// opens merge requests; `push_only`: it publishes to Bitbucket and Azure DevOps by pushing the branch alone. An older one
/// would push and fail.
pub(crate) async fn publishes(root: &Path, gitlab: bool, push_only: bool) -> Result<(), Failure> {
    publishes_with(&pull_status::gh, &glab, root, gitlab, push_only).await
}

async fn publishes_with(
    gh: &impl Fn() -> Result<Command, Failure>,
    glab: &impl Fn() -> Result<Command, Failure>,
    root: &Path,
    gitlab: bool,
    push_only: bool,
) -> Result<(), Failure> {
    if let Some(name) = forge::named(root).await {
        let works = if name == "GitLab" { gitlab } else { push_only };
        return if works { Ok(()) } else { Err(forge::no_publish(name)) };
    }
    if gitlab {
        return Ok(());
    }
    match of_project(gh, glab, root).await {
        Ok(Some(_)) => Err(forge::no_publish("GitLab")),
        _ => Ok(()),
    }
}

#[derive(Debug)]
struct Target {
    repo: Repository,
    number: u64,
}

impl Target {
    fn url(&self) -> String {
        address(&self.repo, self.number)
    }
}

fn address(repo: &Repository, number: u64) -> String {
    format!("https://{}/{}/-/merge_requests/{number}", repo.host, repo.path)
}

fn number(text: &str) -> Option<u64> {
    let fine = !text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit());
    text.parse().ok().filter(|n| fine && (1..=100_000_000).contains(n))
}

/// Only GitLab's own form of a merge request's address, on the host of a registered project's origin.
fn target(url: &str) -> Result<Target, Failure> {
    let found = || {
        let (place, last) = url.strip_prefix("https://")?.split_once("/-/merge_requests/")?;
        let (host, path) = place.split_once('/')?;
        let number = number(last)?;
        (host != forge::GITHUB && forge::known(host) && valid_path(path)).then(|| Target {
            repo: Repository {
                host: host.into(),
                path: path.into(),
            },
            number,
        })
    };
    found().ok_or_else(|| Failure::invalid("That isn’t a GitLab merge request link."))
}

pub(crate) fn username(value: &Value) -> Option<String> {
    let text = value["username"].as_str()?;
    let fine = (1..=255).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b));
    fine.then(|| text.to_string())
}

fn title(value: &Value) -> String {
    words(value, 256).split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_draft(mr: &Value) -> bool {
    mr["draft"].as_bool().or(mr["work_in_progress"].as_bool()).unwrap_or(false)
}

fn state_of(mr: &Value) -> Result<&'static str, Failure> {
    match mr["state"].as_str() {
        Some("opened") if is_draft(mr) => Ok("draft"),
        // GitLab locks one for the moment it's being merged.
        Some("opened" | "locked") => Ok("open"),
        Some("merged") => Ok("merged"),
        Some("closed") => Ok("closed"),
        _ => Err(unavailable()),
    }
}

/// It names the project and number asked for: a moved project, or another web address of the same host, is refused.
fn is_this(mr: &Value, repo: &Repository, number: u64) -> bool {
    mr["iid"].as_u64() == Some(number)
        && mr["web_url"]
            .as_str()
            .is_some_and(|url| url.eq_ignore_ascii_case(&address(repo, number)))
}

/// One row of the list, in the shape of a pull request's. GitLab's list has no pipelines or approvals, so none are given.
fn row(repo: &Repository, mr: &Value) -> Option<Value> {
    let number = mr["iid"].as_u64()?;
    let state = state_of(mr).ok().filter(|state| matches!(*state, "open" | "draft"))?;
    is_this(mr, repo, number).then(|| {
        json!({
            "number": number, "url": address(repo, number), "title": title(&mr["title"]), "author": username(&mr["author"]),
            "branch": branch(&mr["source_branch"]), "updatedAt": when(&mr["updated_at"]),
            "status": { "state": state, "review": "waiting", "conflicts": mr["has_conflicts"] == true, "passing": 0, "running": 0,
                "skipped": 0, "unknown": true, "failures": [] },
        })
    })
}

/// The project's open merge requests as `project_pulls` gives them: all, the person's own, and those they review.
pub(crate) async fn list(program: &impl Fn() -> Result<Command, Failure>, repo: &Repository) -> Result<Value, Failure> {
    let me = read(program, &repo.host, &["api", "--hostname", &repo.host, "user"].map(String::from)).await?;
    let me = username(&me).ok_or_else(unavailable)?;
    let open = format!("/merge_requests?state=opened&order_by=updated_at&per_page={LIMIT}");
    let (mut pulls, mut numbers, mut more): (Vec<Value>, Vec<Vec<u64>>, Vec<bool>) = Default::default();
    for filter in [String::new(), format!("&author_username={me}"), format!("&reviewer_username={me}")] {
        let answer = read(program, &repo.host, &api(repo, &format!("{open}{filter}"))).await?;
        let all = answer.as_array().ok_or_else(unavailable)?;
        let found: Vec<Value> = all.iter().take(LIMIT).filter_map(|mr| row(repo, mr)).collect();
        if found.is_empty() && !all.is_empty() {
            return Err(unavailable());
        }
        more.push(all.len() >= LIMIT);
        numbers.push(found.iter().filter_map(|each| each["number"].as_u64()).collect());
        for each in found {
            if !pulls.iter().any(|known| known["number"] == each["number"]) {
                pulls.push(each);
            }
        }
    }
    Ok(json!({
        "gitlab": true, "repo": format!("{}/{}", repo.host, repo.path), "pulls": pulls,
        "all": numbers[0], "mine": numbers[1], "review": numbers[2],
        "more": { "all": more[0], "mine": more[1], "review": more[2] },
    }))
}

fn pipeline(mr: &Value) -> &Value {
    if mr["head_pipeline"].is_object() {
        &mr["head_pipeline"]
    } else {
        &mr["pipeline"]
    }
}

/// A pipeline's word, with everything GitLab may add later read as unknown.
fn pipeline_state(value: &Value) -> &'static str {
    if value.is_null() {
        return "none";
    }
    match value["status"].as_str() {
        Some("success") => "passing",
        Some("skipped") => "skipped",
        Some("failed" | "canceled" | "canceling") => "failing",
        Some("manual") => "manual",
        Some("created" | "waiting_for_resource" | "preparing" | "pending" | "running" | "scheduled") => "running",
        _ => "unknown",
    }
}

fn job(value: &Value) -> Option<Value> {
    let name = title(&value["name"]);
    let allowed = value["allow_failure"] == true;
    let (result, note) = match value["status"].as_str()? {
        "success" => ("passing", None),
        "failed" if allowed => ("skipped", Some("failed, but may fail")),
        "failed" | "canceled" | "canceling" => ("failing", None),
        "manual" => ("skipped", Some("started by hand")),
        "skipped" => ("skipped", None),
        "created" | "waiting_for_resource" | "preparing" | "pending" | "running" | "scheduled" => ("running", None),
        _ => return None,
    };
    (!name.is_empty()).then(|| json!({ "name": name, "result": result, "note": note, "url": check_url(&value["web_url"]) }))
}

/// One discussion's own words: what GitLab itself noted (a push, a label) is left out.
fn discussion(value: &Value) -> Option<Value> {
    let notes: Vec<&Value> = value["notes"]
        .as_array()?
        .iter()
        .filter(|note| note["system"] != true)
        .take(50)
        .collect();
    let first = notes.first()?;
    let place = &first["position"];
    let path = place["new_path"].as_str().or(place["old_path"].as_str()).filter(|p| {
        (1..=1024).contains(&p.len()) && !p.contains(char::is_control) && !p.starts_with('/') && !p.split('/').any(|part| part == "..")
    });
    let line = place["new_line"].as_u64().or(place["old_line"].as_u64());
    let resolvable = notes.iter().any(|note| note["resolvable"] == true);
    let resolved = notes
        .iter()
        .filter(|note| note["resolvable"] == true)
        .all(|note| note["resolved"] == true);
    let comments: Vec<Value> = notes
        .iter()
        .map(|note| json!({ "author": username(&note["author"]), "body": words(&note["body"], BODY_CHARS), "at": when(&note["created_at"]) }))
        .collect();
    // A comment that was never a discussion can't take a reply through this call.
    let id = value["id"]
        .as_str()
        .filter(|id| is_discussion(id) && value["individual_note"] == false);
    Some(json!({
        "id": id, "path": path, "line": path.and(line).filter(|n| (1..10_000_000).contains(n)), "resolved": resolvable && resolved, "comments": comments,
    }))
}

/// Why it can't be merged now, or None. GitLab's own word decides, and only its yes is a yes.
fn blocked(mr: &Value) -> Option<(&'static str, &'static str)> {
    match state_of(mr) {
        Ok("open") => {}
        Ok("draft") => return Some(("pullDraft", "A draft can’t be merged. Mark it ready on GitLab.")),
        _ => return Some(("pullNotOpen", "This merge request isn’t open.")),
    }
    if mr["has_conflicts"] == true {
        return Some(("mergeConflicts", "It conflicts with the branch it goes into."));
    }
    match pipeline_state(pipeline(mr)) {
        "none" | "passing" | "skipped" => {}
        "failing" => return Some(("checksFailing", "Its pipeline isn’t passing. Vix Code merges only when it passes.")),
        "running" => return Some(("checksRunning", "Its pipeline is still running.")),
        "manual" => return Some(("checksRunning", "Its pipeline waits for someone to start a job.")),
        _ => return Some(("mergeUnknown", "Couldn’t read its pipeline.")),
    }
    match mr["detailed_merge_status"].as_str() {
        Some("mergeable") => {}
        Some("not_approved") => return Some(("mergeBlocked", "It needs an approval first.")),
        Some("requested_changes") => return Some(("mergeBlocked", "A reviewer asked for changes.")),
        Some("discussions_not_resolved") => return Some(("mergeBlocked", "Its discussions need to be resolved first.")),
        Some("need_rebase") => return Some(("mergeBlocked", "Its branch needs a rebase first.")),
        Some("checking" | "unchecked" | "preparing" | "approvals_syncing") => {
            return Some((
                "mergeUnknown",
                "GitLab is still working out whether this can merge. Try again in a moment.",
            ))
        }
        Some(_) => return Some(("mergeBlocked", "The project’s rules block this merge. GitLab says why.")),
        // Before GitLab 15.6 there was no such word.
        None => return Some(("mergeUnknown", "This GitLab doesn’t say whether it can merge. Merge it there.")),
    }
    (mr["user"]["can_merge"] != true).then_some(("mergeBlocked", "Your GitLab account can’t merge into this branch."))
}

fn one_args(t: &Target) -> Vec<String> {
    api(&t.repo, &format!("/merge_requests/{}", t.number))
}

async fn read_page(program: &impl Fn() -> Result<Command, Failure>, url: &str) -> Result<Value, Failure> {
    let t = target(url)?;
    let host = &t.repo.host;
    let mr = read(program, host, &one_args(&t)).await?;
    if !is_this(&mr, &t.repo, t.number) {
        return Err(unavailable());
    }
    let state = state_of(&mr)?;
    let run = pipeline(&mr);
    // A fork's pipeline is in the fork. Its jobs and the comments may fail alone; the page then says so.
    let jobs = match run["id"].as_u64() {
        Some(id) => {
            let mut args = api(&t.repo, &format!("/pipelines/{id}/jobs?per_page={PAGE}"));
            if let (Some(project), Some(last)) = (run["project_id"].as_u64(), args.last_mut()) {
                *last = format!("projects/{project}/pipelines/{id}/jobs?per_page={PAGE}");
            }
            read(program, host, &args).await.ok()
        }
        None => Some(json!([])),
    };
    let talk = read(
        program,
        host,
        &api(&t.repo, &format!("/merge_requests/{}/discussions?per_page={PAGE}", t.number)),
    )
    .await
    .ok();
    let several = |value: &Option<Value>, each: fn(&Value) -> Option<Value>| {
        value
            .as_ref()
            .and_then(Value::as_array)
            .map(|all| all.iter().take(PAGE).filter_map(each).collect::<Vec<_>>())
    };
    Ok(json!({
        "url": t.url(), "number": t.number, "title": title(&mr["title"]), "body": words(&mr["description"], BODY_CHARS), "state": state,
        "author": username(&mr["author"]), "base": branch(&mr["target_branch"]), "head": branch(&mr["source_branch"]),
        "headSha": mr["sha"].as_str().filter(|sha| is_sha(sha)),
        "blocked": blocked(&mr).map(|(_, why)| why),
        "pipeline": pipeline_state(run), "jobs": several(&jobs, job), "discussions": several(&talk, discussion),
        "reviewers": reviewers(&mr).into_iter().map(|(_, name)| name).collect::<Vec<_>>(),
        "moreDiscussions": talk.as_ref().and_then(Value::as_array).is_some_and(|all| all.len() >= PAGE),
    }))
}

/// The people asked to review it, by GitLab's own id and username.
fn reviewers(mr: &Value) -> Vec<(u64, String)> {
    let all = mr["reviewers"].as_array().map(Vec::as_slice).unwrap_or_default();
    all.iter()
        .take(PAGE)
        .filter_map(|each| Some((each["id"].as_u64()?, username(each)?)))
        .collect()
}

/// Whether `id` is a discussion's, as GitLab names them.
fn is_discussion(id: &str) -> bool {
    id.len() == 40 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Posts one comment as the person, on standard input: on the whole change, or as a reply in one of its discussions.
/// Nothing is tried again.
async fn comment(program: &impl Fn() -> Result<Command, Failure>, url: &str, discussion: Option<&str>, body: &str) -> Result<(), Failure> {
    let t = target(url)?;
    if discussion.is_some_and(|id| !is_discussion(id)) {
        return Err(Failure::invalid("That discussion isn’t known. Read the merge request again."));
    }
    let body = plain_lines(&body_text(body)?);
    let failed = || {
        Failure::new(
            "glabRefused",
            "GitLab didn’t confirm the comment. Check the merge request before you post it again.",
        )
    };
    let thread = discussion.map(|id| format!("/discussions/{id}")).unwrap_or_default();
    let rest = format!("/merge_requests/{}{thread}/notes", t.number);
    let note = write(program, &t.repo, "POST", &rest, &json!({ "body": body }), failed).await?;
    if note["id"].is_u64() {
        Ok(())
    } else {
        Err(failed())
    }
}

fn people(names: &[String]) -> Result<Vec<String>, Failure> {
    let mut out: Vec<String> = Vec::new();
    for name in names {
        let name = name.trim().trim_start_matches('@');
        let known = username(&json!({ "username": name })).filter(|name| !name.starts_with(['-', '.']));
        let Some(name) = known else {
            return Err(Failure::invalid("Name GitLab people by their username."));
        };
        if !out.iter().any(|other| other.eq_ignore_ascii_case(&name)) {
            out.push(name);
        }
    }
    if out.is_empty() || out.len() > REVIEWERS {
        return Err(Failure::invalid("Name one to ten GitLab people."));
    }
    Ok(out)
}

/// Asks people of the project to review it, beside those already asked. GitLab takes the whole list by id, so each name is
/// looked up in the project first, and the list is read just before; what it kept is what is said.
async fn request_reviewers(program: &impl Fn() -> Result<Command, Failure>, url: &str, names: &[String]) -> Result<(), Failure> {
    let t = target(url)?;
    let names = people(names)?;
    let mut asked = Vec::new();
    for name in &names {
        let found = read(
            program,
            &t.repo.host,
            &api(&t.repo, &format!("/users?search={name}&per_page={PAGE}")),
        )
        .await?;
        let person = found.as_array().ok_or_else(unavailable)?.iter().find(|each| {
            each["state"].as_str().is_none_or(|state| state == "active")
                && username(each).is_some_and(|found| found.eq_ignore_ascii_case(name))
        });
        let Some(id) = person.and_then(|each| each["id"].as_u64()) else {
            return Err(Failure::invalid(&format!(
                "{name} isn’t in this project on GitLab. Nobody was asked."
            )));
        };
        asked.push(id);
    }
    let mr = read(program, &t.repo.host, &one_args(&t)).await?;
    // Without the list as it is now, setting it would take people off it.
    if !is_this(&mr, &t.repo, t.number) || !mr["reviewers"].is_array() {
        return Err(unavailable());
    }
    if !matches!(state_of(&mr)?, "open" | "draft") {
        return refuse("pullNotOpen", "This merge request isn’t open.");
    }
    let mut ids: Vec<u64> = reviewers(&mr).into_iter().map(|(id, _)| id).collect();
    ids.extend(&asked);
    ids.sort_unstable();
    ids.dedup();
    let failed = || {
        Failure::new(
            "glabRefused",
            "GitLab didn’t confirm the reviewers. Check the merge request on GitLab.",
        )
    };
    let rest = format!("/merge_requests/{}", t.number);
    let now = write(program, &t.repo, "PUT", &rest, &json!({ "reviewer_ids": ids }), failed).await?;
    if !is_this(&now, &t.repo, t.number) {
        return Err(failed());
    }
    let kept: Vec<u64> = reviewers(&now).into_iter().map(|(id, _)| id).collect();
    if ids.iter().all(|id| kept.contains(id)) {
        return Ok(());
    }
    refuse(
        "reviewersNotKept",
        "GitLab didn’t keep every reviewer. Some GitLab plans take only one. Check the list here before you ask again.",
    )
}

/// Merges it at the commit the person saw, in the project's own way. Everything is read again first, and GitLab gets that
/// commit as the one it may take. A project with a merge train is left to GitLab: this call would go past the train.
async fn merge(program: &impl Fn() -> Result<Command, Failure>, url: &str, head: &str) -> Result<(), Failure> {
    let t = target(url)?;
    if !is_sha(head) {
        return Err(Failure::invalid("The merge request’s commit isn’t known."));
    }
    let project = read(program, &t.repo.host, &api(&t.repo, "")).await?;
    if !project["id"].is_u64() {
        return Err(unavailable());
    }
    if project["merge_trains_enabled"] == true {
        return refuse(
            "mergeTrain",
            "This project merges through a merge train. Add it to the train on GitLab.",
        );
    }
    let mr = read(program, &t.repo.host, &one_args(&t)).await?;
    if !is_this(&mr, &t.repo, t.number) {
        return Err(unavailable());
    }
    if mr["sha"].as_str() != Some(head) {
        return refuse(
            "headChanged",
            "The merge request changed since you looked. Check it again before merging.",
        );
    }
    if let Some((reason, why)) = blocked(&mr) {
        return refuse(reason, why);
    }
    let how = Run {
        output: Output::Bounded(BYTES),
        seconds: 60,
        failed: unconfirmed,
    };
    let answer = run(program()?, &t.repo.host, &merge_args(&t, head), how).await?;
    let answer: Value = serde_json::from_slice(&answer).map_err(|_| unconfirmed())?;
    if answer["state"] == "merged" {
        Ok(())
    } else {
        Err(unconfirmed())
    }
}

#[tauri::command]
pub async fn merge_request_page(state: State<'_, AppState>, url: String) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    read_page(&glab, &url).await
}

#[tauri::command]
pub async fn merge_request_merge(state: State<'_, AppState>, url: String, head: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    merge(&glab, &url, &head).await
}

#[tauri::command]
pub async fn merge_request_comment(state: State<'_, AppState>, url: String, body: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    comment(&glab, &url, None, &body).await
}

#[tauri::command]
pub async fn merge_request_reply(state: State<'_, AppState>, url: String, discussion: String, body: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    comment(&glab, &url, Some(&discussion), &body).await
}

#[tauri::command]
pub async fn merge_request_request_reviewers(state: State<'_, AppState>, url: String, reviewers: Vec<String>) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    request_reviewers(&glab, &url, &reviewers).await
}

#[tauri::command]
pub async fn merge_request_open(state: State<'_, AppState>, url: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    if system_open(&target(&url)?.url()).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

#[cfg(test)]
mod tests;
