//! One change across repositories: each of its pull requests names the others at the end of its description.
//!
//! One read of the description and at most one write, which only adds lines Vix Code builds from checked pull request
//! links (`pull_request.rs` has the runner and the checks). What the person wrote stays as it is, a line that is already
//! there is never written again, and nothing else about the pull request changes.
use crate::{
    commands::AppState,
    failure::Failure,
    forge,
    pull_request::{gh_run, read, target, write, Target},
    pull_status::{gh, unavailable},
};
use serde_json::Value;
use tauri::State;
use tokio::process::Command;

/// The other pull requests of one change (`ACROSS_MOST` in app/src/model/across.ts, without this one).
const MOST: usize = 3;
/// GitHub takes 65,536 characters; the answer to the write has to fit the runner's 64 KB too.
const FULL: usize = 60_000;

fn body_args(t: &Target) -> Vec<String> {
    vec![
        "api".into(),
        format!("repos/{}/pulls/{}", t.repo(), t.number),
        "--jq={html_url,body}".into(),
    ]
}

/// The one write: the description, and nothing else. gh prints back the one GitHub now has.
fn describe_args(t: &Target, body: &str) -> Vec<String> {
    vec![
        "api".into(),
        "--method=PATCH".into(),
        format!("repos/{}/pulls/{}", t.repo(), t.number),
        format!("--raw-field=body={body}"),
        "--jq=.body".into(),
    ]
}

fn line(other: &Target) -> String {
    format!("Part of one change with {}", other.url)
}

/// The lines the description doesn't have yet.
fn missing<'a>(body: &str, lines: &'a [String]) -> Vec<&'a str> {
    let has = |line: &str| body.lines().any(|each| each.trim().eq_ignore_ascii_case(line));
    lines.iter().map(String::as_str).filter(|line| !has(line)).collect()
}

/// `others`: the change's other pull requests, once each has its number.
#[tauri::command]
pub async fn pull_request_link(state: State<'_, AppState>, url: String, others: Vec<String>) -> Result<(), Failure> {
    for each in std::iter::once(&url).chain(others.iter().take(MOST)) {
        forge::admit(&state, each).await;
    }
    link(&gh, &url, &others).await
}

async fn link(program: &impl Fn() -> Result<Command, Failure>, url: &str, others: &[String]) -> Result<(), Failure> {
    let t = target(url)?;
    if others.is_empty() || others.len() > MOST || others.iter().any(|other| other.eq_ignore_ascii_case(url)) {
        return Err(Failure::invalid("Choose the change’s other pull requests."));
    }
    let lines = others
        .iter()
        .map(|other| target(other).map(|other| line(&other)))
        .collect::<Result<Vec<_>, _>>()?;
    let (bytes, _) = gh_run(program, &t.host, body_args(&t), read(20)).await?;
    let answer: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    if !answer["html_url"].as_str().is_some_and(|s| t.url.eq_ignore_ascii_case(s)) {
        return Err(unavailable());
    }
    let body = match &answer["body"] {
        Value::Null => "",
        Value::String(body) => body.as_str(),
        _ => return Err(unavailable()),
    };
    let add = missing(body, &lines);
    if add.is_empty() {
        return Ok(());
    }
    let body = [&[body.trim_end()], add.as_slice()].concat().join("\n\n");
    let body = body.trim_start_matches('\n');
    if body.len() > FULL {
        return Err(Failure::new(
            "descriptionFull",
            "The pull request’s description is too long for another line. Add the links on GitHub.",
        ));
    }
    let failed = || {
        Failure::new(
            "ghRefused",
            "GitHub didn’t change the pull request’s description. You may need write access.",
        )
    };
    let (now, _) = gh_run(program, &t.host, describe_args(&t, body), write(failed)).await?;
    if !missing(&String::from_utf8_lossy(&now), &lines).is_empty() {
        return Err(failed());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
