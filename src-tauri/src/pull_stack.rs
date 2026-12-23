//! Pull requests that build on each other: which one comes first, and moving the upper one once the lower one ended.
//!
//! The order is GitHub's own base and head branches, never a guess. Reads are fixed GraphQL queries and one fixed
//! compare; names and numbers go as raw fields or checked path parts (`pull_request.rs` has the runner and the checks).
//! The one write changes a pull request's base, after a fresh read. Vix Code never rebases or removes a branch: after a
//! squash the lower commits stay in the upper branch until the newest base is merged into it (`thread_merge_base`).
use crate::{
    commands::AppState,
    failure::Failure,
    forge,
    pull_request::{branch, gh_run, graph_repo, is_sha, read, state_of, target, words, write, Target},
    pull_status::{gh, unavailable},
};
use serde_json::{json, Value};
use tauri::State;
use tokio::process::Command;

/// The upper pull requests listed; the rest are counted.
const ABOVE: usize = 10;

macro_rules! fields {
    () => {
        "number title url state isDraft createdAt closedAt baseRefName headRefName headRefOid isCrossRepository mergeCommit{oid parents(first:2){totalCount}}"
    };
}

const ONE_QUERY: &str = concat!(
    "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){defaultBranchRef{name} ",
    "pullRequest(number:$number){viewerDidAuthor baseRef{name} ",
    fields!(),
    "}}}"
);

/// The pull requests from this one's base branch, and the open ones into its head branch.
const NEAR_QUERY: &str = concat!(
    "query($owner:String!,$name:String!,$base:String!,$head:String!){repository(owner:$owner,name:$name){",
    "below:pullRequests(headRefName:$base,first:20,orderBy:{field:CREATED_AT,direction:DESC}){nodes{",
    fields!(),
    "}} above:pullRequests(baseRefName:$head,states:[OPEN],first:20,orderBy:{field:CREATED_AT,direction:ASC}){totalCount nodes{",
    fields!(),
    "}}}}"
);

fn one_args(t: &Target, number: &str) -> Vec<String> {
    vec![
        "api".into(),
        "graphql".into(),
        format!("--raw-field=query={ONE_QUERY}"),
        format!("--raw-field=owner={}", t.owner),
        format!("--raw-field=name={}", t.name),
        format!("--field=number={number}"),
    ]
}

fn near_args(t: &Target, base: &str, head: &str) -> Vec<String> {
    vec![
        "api".into(),
        "graphql".into(),
        format!("--raw-field=query={NEAR_QUERY}"),
        format!("--raw-field=owner={}", t.owner),
        format!("--raw-field=name={}", t.name),
        format!("--raw-field=base={base}"),
        format!("--raw-field=head={head}"),
    ]
}

/// How many commits up to `commit` the head doesn't have: 0 when the branch contains it.
fn contains_args(t: &Target, commit: &str, head: &str) -> Vec<String> {
    vec![
        "api".into(),
        format!("repos/{}/compare/{commit}...{head}", t.repo()),
        "--jq=.behind_by".into(),
    ]
}

/// The one write: the pull request's base, and nothing else about it. gh prints back only the base GitHub now has.
fn retarget_args(t: &Target, to: &str) -> Vec<String> {
    vec![
        "api".into(),
        "--method=PATCH".into(),
        format!("repos/{}/pulls/{}", t.repo(), t.number),
        format!("--raw-field=base={to}"),
        "--jq=.base.ref".into(),
    ]
}

/// One pull request beside this one. Its address is built here from the repository and its number.
fn neighbour(t: &Target, pr: &Value) -> Option<Value> {
    let number = pr["number"].as_u64().filter(|n| *n > 0)?;
    let url = t.pull(number);
    if !pr["url"].as_str().is_some_and(|s| url.eq_ignore_ascii_case(s)) {
        return None;
    }
    Some(json!({
        "number": number, "url": url, "title": words(&pr["title"], 256).replace(['\n', '\t'], " "), "state": state_of(pr).ok()?,
        "base": branch(&pr["baseRefName"]), "head": branch(&pr["headRefName"]),
    }))
}

fn is_open(pr: &Value) -> bool {
    pr["state"] == "OPEN"
}

/// The pull request this one builds on: the one from its base branch in this repository. An open one wins. An ended one
/// counts only while it ended after this one was opened, and only when a single pull request was ever merged from the
/// branch: a branch merged again and again is a long-lived one, not a request below.
fn lower<'a>(one: &Value, nodes: &'a [Value]) -> Option<&'a Value> {
    let near = || {
        nodes
            .iter()
            .filter(|pr| pr["isCrossRepository"] == false && pr["number"] != one["number"])
    };
    if let Some(open) = near().find(|pr| is_open(pr)) {
        return Some(open);
    }
    let after = |pr: &Value| matches!((pr["closedAt"].as_str(), one["createdAt"].as_str()), (Some(end), Some(start)) if end > start);
    let mut merged = near().filter(|pr| pr["state"] == "MERGED");
    match (merged.next(), merged.next()) {
        (Some(_), Some(_)) => None,
        (Some(only), None) => after(only).then_some(only),
        _ => near().find(|pr| pr["state"] == "CLOSED" && after(pr)),
    }
}

struct Near {
    default: Option<String>,
    base: Option<String>,
    head: Option<String>,
    below: Option<Value>,
    above: Vec<Value>,
    more: u64,
}

async fn one(program: &impl Fn() -> Result<Command, Failure>, t: &Target, number: &str) -> Result<(Value, Value), Failure> {
    let (bytes, _) = gh_run(program, &t.host, one_args(t, number), read(20)).await?;
    let mut repo = graph_repo(&bytes)?;
    let pr = repo["pullRequest"].take();
    let url = t.pull(number);
    if !pr["url"].as_str().is_some_and(|s| url.eq_ignore_ascii_case(s))
        || pr["number"].as_u64().map(|n| n.to_string()).as_deref() != Some(number)
    {
        return Err(unavailable());
    }
    Ok((repo, pr))
}

async fn near(program: &impl Fn() -> Result<Command, Failure>, t: &Target, repo: &Value, pr: &Value) -> Result<Near, Failure> {
    let default = branch(&repo["defaultBranchRef"]["name"]);
    let (base, head) = (branch(&pr["baseRefName"]), branch(&pr["headRefName"]));
    let mut found = Near {
        default,
        base,
        head,
        below: None,
        above: Vec::new(),
        more: 0,
    };
    let (Some(base), Some(head)) = (&found.base, &found.head) else {
        return Ok(found);
    };
    let (bytes, _) = gh_run(program, &t.host, near_args(t, base, head), read(20)).await?;
    let repo = graph_repo(&bytes)?;
    let below = repo["below"]["nodes"].as_array().ok_or_else(unavailable)?;
    let above = repo["above"]["nodes"].as_array().ok_or_else(unavailable)?;
    // Everything goes into the default branch, and a fork's branch only shares its name with one here.
    if found.default.as_ref() != Some(base) {
        found.below = lower(pr, below).cloned();
    }
    if found.default.as_ref() != Some(head) && pr["isCrossRepository"] == false {
        found.above = above
            .iter()
            .filter(|p| p["number"] != pr["number"])
            .filter_map(|p| neighbour(t, p))
            .take(ABOVE)
            .collect();
        found.more = repo["above"]["totalCount"]
            .as_u64()
            .unwrap_or(0)
            .saturating_sub(found.above.len() as u64);
    }
    Ok(found)
}

/// Whether the lower one's commits, as they were before it was squashed or rebased, still show in this one. None when it
/// can't be told or doesn't apply: a merge commit keeps them, and they're then on the base too.
async fn carries(program: &impl Fn() -> Result<Command, Failure>, t: &Target, pr: &Value, lower: &Value) -> Option<bool> {
    let head = pr["headRefOid"].as_str().filter(|s| is_sha(s))?;
    if !is_open(pr) || lower["state"] != "MERGED" || lower["baseRefName"] != pr["baseRefName"] {
        return None;
    }
    if lower["mergeCommit"]["parents"]["totalCount"].as_u64()? > 1 {
        return Some(false);
    }
    let commit = lower["mergeCommit"]["oid"].as_str().filter(|s| is_sha(s))?;
    let (bytes, _) = gh_run(program, &t.host, contains_args(t, commit, head), read(20)).await.ok()?;
    std::str::from_utf8(&bytes)
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()
        .map(|behind| behind > 0)
}

/// `from`: the pull request this one's request started from, when Vix Code knows it. Once its base has moved, nothing on
/// GitHub says the two belonged together.
#[tauri::command]
pub async fn pull_request_stack(state: State<'_, AppState>, url: String, from: Option<u32>) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    stack(&gh, &url, from).await
}

async fn stack(program: &impl Fn() -> Result<Command, Failure>, url: &str, from: Option<u32>) -> Result<Value, Failure> {
    let t = target(url)?;
    let (repo, pr) = one(program, &t, &t.number).await?;
    let found = near(program, &t, &repo, &pr).await?;
    let started = match from.filter(|n| *n > 0).map(|n| n.to_string()) {
        Some(number) if number != t.number && found.below.is_none() => Some(one(program, &t, &number).await?.1),
        _ => None,
    };
    let carried = match &started {
        Some(lower) => carries(program, &t, &pr, lower).await,
        None => None,
    };
    Ok(json!({
        "number": pr["number"], "state": state_of(&pr)?, "base": found.base, "head": found.head, "headSha": pr["headRefOid"].as_str().filter(|s| is_sha(s)),
        "defaultBranch": found.default, "fork": pr["isCrossRepository"] != false, "mine": pr["viewerDidAuthor"] == true,
        "baseGone": pr["baseRef"].is_null(),
        "below": found.below.as_ref().and_then(|p| neighbour(&t, p)), "above": found.above, "more": found.more,
        "started": started.as_ref().and_then(|p| neighbour(&t, p)), "carries": carried,
    }))
}

#[tauri::command]
pub async fn pull_request_retarget(state: State<'_, AppState>, url: String, head: String, from: String, to: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    retarget(&gh, &url, &head, &from, &to).await
}

/// Moves a pull request from the branch of a lower one that ended to the branch that one went into. Everything the person
/// saw is read again first, and only that target is taken.
async fn retarget(program: &impl Fn() -> Result<Command, Failure>, url: &str, head: &str, from: &str, to: &str) -> Result<(), Failure> {
    let t = target(url)?;
    let named = |name: &str| branch(&json!(name)).is_some();
    if !is_sha(head) || !named(from) || !named(to) || from == to {
        return Err(Failure::invalid("Choose a pull request and the branch it moves to."));
    }
    let changed = || {
        Failure::new(
            "pullChanged",
            "The pull request changed since you looked. Refresh it and try again.",
        )
    };
    let (repo, pr) = one(program, &t, &t.number).await?;
    if !is_open(&pr) || pr["headRefOid"] != head || pr["baseRefName"] != from || pr["headRefName"] == to {
        return Err(changed());
    }
    let lower = near(program, &t, &repo, &pr).await?.below.ok_or_else(changed)?;
    if is_open(&lower) {
        return Err(Failure::new(
            "lowerOpen",
            "The pull request below this one is open again. Merge that one first.",
        ));
    }
    if lower["baseRefName"] != to {
        return Err(changed());
    }
    let failed = || {
        Failure::new(
            "ghRefused",
            "GitHub didn’t move the pull request. You may need write access, or the branch may be gone. Refresh to check.",
        )
    };
    let (now, _) = gh_run(program, &t.host, retarget_args(&t, to), write(failed)).await?;
    if std::str::from_utf8(&now).map(str::trim) != Ok(to) {
        return Err(failed());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
