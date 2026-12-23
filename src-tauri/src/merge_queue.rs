//! A branch that merges through a merge queue (gap 6.6): whether a pull request's base has one, its place in it, adding
//! it and taking it out. Three fixed GraphQL texts through the person's own `gh`; only checked values go in, as raw
//! fields.
//!
//! GitHub does the merging, in the queue's own way and order. Adding is held to what a merge is held to
//! (`pull_request.rs`): the pull request is read again first and must be open, not a draft, at the commit the person
//! saw, without conflicts, and with no check failing, running or unreadable; GitHub gets that commit as the one it may
//! take. It never asks to jump the queue. A GitHub Enterprise too old for queues has none.
use crate::{
    commands::AppState,
    failure::Failure,
    forge,
    pull_request::{branch, gh_run, graph_repo, is_sha, queue_gate, read, target, view_args, write, Target},
    pull_status::{gh, unavailable},
};
use serde_json::{json, Value};
use tauri::State;
use tokio::process::Command;

const READ: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){\
pullRequest(number:$number){id url isInMergeQueue isMergeQueueEnabled mergeQueueEntry{position state}}}}";
const ADD: &str = "mutation($pull:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$pull,expectedHeadOid:$head})\
{mergeQueueEntry{position state}}}";
const REMOVE: &str = "mutation($pull:ID!){dequeuePullRequest(input:{id:$pull}){mergeQueueEntry{id}}}";

fn graph(text: &str, fields: &[String]) -> Vec<String> {
    let mut args = vec!["api".into(), "graphql".into(), format!("--raw-field=query={text}")];
    args.extend(fields.iter().cloned());
    args
}

fn read_args(t: &Target) -> Vec<String> {
    graph(
        READ,
        &[
            format!("--raw-field=owner={}", t.owner),
            format!("--raw-field=name={}", t.name),
            format!("--field=number={}", t.number),
        ],
    )
}

fn add_args(pull: &str, head: &str) -> Vec<String> {
    graph(ADD, &[format!("--raw-field=pull={pull}"), format!("--raw-field=head={head}")])
}

fn remove_args(pull: &str) -> Vec<String> {
    graph(REMOVE, &[format!("--raw-field=pull={pull}")])
}

/// GitHub's own id of a pull request: letters, digits and the few signs of its two forms.
fn node_id(value: &Value) -> Option<String> {
    let id = value.as_str()?;
    let fine = (1..=200).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-=+/".contains(&b));
    fine.then(|| id.to_string())
}

/// A place in the queue, when GitHub gives one, and what it's waiting for there.
fn entry(value: &Value) -> Value {
    let state = match value["state"].as_str() {
        Some("QUEUED") => "waiting",
        Some("AWAITING_CHECKS") => "checking",
        Some("MERGEABLE" | "LOCKED") => "merging",
        Some("UNMERGEABLE") => "stuck",
        _ => "unknown",
    };
    json!({"place": value["position"].as_u64().filter(|n| (1..100_000).contains(n)), "state": state})
}

struct Queue {
    pull: String,
    /// The base branch merges through a queue.
    on: bool,
    /// The pull request is in it.
    queued: Option<Value>,
}

fn parse(t: &Target, bytes: &[u8]) -> Result<Queue, Failure> {
    let repo = graph_repo(bytes)?;
    let pr = &repo["pullRequest"];
    if !pr["url"].as_str().is_some_and(|url| t.url.eq_ignore_ascii_case(url)) {
        return Err(unavailable());
    }
    Ok(Queue {
        pull: node_id(&pr["id"]).ok_or_else(unavailable)?,
        on: pr["isMergeQueueEnabled"].as_bool().ok_or_else(unavailable)?,
        queued: (pr["isInMergeQueue"] == true).then(|| entry(&pr["mergeQueueEntry"])),
    })
}

async fn read_queue(program: &impl Fn() -> Result<Command, Failure>, t: &Target) -> Result<Queue, Failure> {
    let (bytes, _) = gh_run(program, &t.host, read_args(t), read(20)).await?;
    parse(t, &bytes)
}

/// Whether merging goes through a queue there. github.com always says; an Enterprise that can't answer has no queues.
pub(crate) async fn needed(program: &impl Fn() -> Result<Command, Failure>, t: &Target) -> Result<bool, Failure> {
    match read_queue(program, t).await {
        Ok(queue) => Ok(queue.on),
        Err(failure) if t.host == forge::GITHUB || failure.reason == "ghSignedOut" => Err(failure),
        Err(_) => Ok(false),
    }
}

#[tauri::command]
pub async fn pull_request_queue(state: State<'_, AppState>, url: String) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    status(&gh, &url).await
}

async fn status(program: &impl Fn() -> Result<Command, Failure>, url: &str) -> Result<Value, Failure> {
    let queue = read_queue(program, &target(url)?).await?;
    Ok(json!({"on": queue.on, "queued": queue.queued}))
}

/// Adds the pull request to its base's queue, through the gate; answers its place.
#[tauri::command]
pub async fn pull_request_queue_add(state: State<'_, AppState>, url: String, head: String) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    add(&gh, &url, &head).await
}

async fn add(program: &impl Fn() -> Result<Command, Failure>, url: &str, head: &str) -> Result<Value, Failure> {
    let t = target(url)?;
    if !is_sha(head) {
        return Err(Failure::invalid("The pull request’s commit isn’t known."));
    }
    let (view, _) = gh_run(program, &t.host, view_args(&t), read(20)).await?;
    let pr: Value = serde_json::from_slice(&view).map_err(|_| unavailable())?;
    if !pr["url"].as_str().is_some_and(|s| t.url.eq_ignore_ascii_case(s)) {
        return Err(unavailable());
    }
    queue_gate(&pr, head)?;
    let queue = read_queue(program, &t).await?;
    if !queue.on {
        let base = branch(&pr["baseRefName"]).unwrap_or_else(|| "The base branch".into());
        return Err(Failure::new(
            "noMergeQueue",
            &format!("{base} has no merge queue now. Check it again."),
        ));
    }
    if let Some(there) = queue.queued {
        return Ok(there);
    }
    let failed = || {
        Failure::new(
            "ghRefused",
            "GitHub didn’t add the pull request to the queue. A review or a required check may be missing; check it again.",
        )
    };
    let (bytes, _) = gh_run(program, &t.host, add_args(&queue.pull, head), write(failed)).await?;
    let answer: Value = serde_json::from_slice(&bytes).map_err(|_| failed())?;
    let there = &answer["data"]["enqueuePullRequest"]["mergeQueueEntry"];
    if there.is_object() {
        Ok(entry(there))
    } else {
        Err(failed())
    }
}

/// Takes the pull request out of the queue. It stays open and as it is.
#[tauri::command]
pub async fn pull_request_queue_remove(state: State<'_, AppState>, url: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    remove(&gh, &url).await
}

async fn remove(program: &impl Fn() -> Result<Command, Failure>, url: &str) -> Result<(), Failure> {
    let t = target(url)?;
    let queue = read_queue(program, &t).await?;
    if queue.queued.is_none() {
        return Err(Failure::new(
            "notQueued",
            "It isn’t in the merge queue any more. It may have merged; check it again.",
        ));
    }
    let failed = || {
        Failure::new(
            "ghRefused",
            "GitHub didn’t take the pull request out of the queue. It may be merging now; check it again.",
        )
    };
    gh_run(program, &t.host, remove_args(&queue.pull), write(failed)).await.map(|_| ())
}

#[cfg(test)]
mod tests;
