//! Read-only GitHub status. The CLI handles authentication. No diagnostic or raw response crosses IPC.
//! `pull_request.rs` runs the pull request page and its few writes through the same runner.
use crate::{
    commands::AppState,
    failure::Failure,
    forge::{self, GITHUB},
    pull_request::{gh_run, target, Target},
};
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

const LIMIT: usize = 512 * 1024;
static SLOTS: Semaphore = Semaphore::const_new(3);

pub(crate) fn unavailable() -> Failure {
    Failure::new("ghUnavailable", "Couldn’t read GitHub status.")
}

/// `ghSignedOut` in words: a GitHub Enterprise host is named.
pub(crate) fn signed_out(host: &str) -> Failure {
    if host == GITHUB {
        return Failure::new("ghSignedOut", "Sign in to GitHub with gh to see live status");
    }
    let words = format!("Sign in to {host} with gh: run gh auth login --hostname {host} in Terminal.");
    Failure::new("ghSignedOut", &words)
}

pub(crate) fn gh() -> Result<Command, Failure> {
    if cfg!(debug_assertions) {
        if let Some(path) = std::env::var_os("VIXCODE_GH") {
            return Ok(Command::new(path));
        }
    }
    // A Mac launched from Finder may not have Homebrew on PATH.
    let path = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].into_iter().map(PathBuf::from))
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(if cfg!(windows) { "gh.exe" } else { "gh" }))
        .find(|file| file.is_file());
    path.map(Command::new).ok_or_else(unavailable)
}

#[cfg(test)]
async fn bounded(reader: impl AsyncRead + Unpin) -> Result<Vec<u8>, Failure> {
    bounded_to(reader, LIMIT).await
}

async fn bounded_to(reader: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut bytes = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| unavailable())?;
    if bytes.len() > limit {
        return Err(unavailable());
    }
    Ok(bytes)
}

/// The last `keep` bytes of at most `most` read: a log's tail. True when anything before it was dropped.
pub(crate) async fn tail(mut reader: impl AsyncRead + Unpin, keep: usize, most: usize) -> Result<(Vec<u8>, bool), Failure> {
    let mut kept: Vec<u8> = Vec::new();
    let (mut total, mut chunk) = (0usize, vec![0u8; 16 * 1024]);
    while total < most {
        let want = chunk.len().min(most - total);
        let read = reader.read(&mut chunk[..want]).await.map_err(|_| unavailable())?;
        if read == 0 {
            break;
        }
        total += read;
        kept.extend_from_slice(&chunk[..read]);
        if kept.len() > keep * 2 {
            kept.drain(..kept.len() - keep);
        }
    }
    let cut = total > keep;
    if kept.len() > keep {
        kept.drain(..kept.len() - keep);
    }
    Ok((kept, cut))
}

/// What a run of gh gives back: nothing (a sign-in check), its whole output up to a limit, or the tail of a log.
pub(crate) enum Output {
    Status,
    Bounded(usize),
    /// As `Bounded`, and a refused `gh api` request (exit 1) is its answer too: `--include` prints the status it got.
    Answer(usize),
    Tail {
        keep: usize,
        most: usize,
    },
}

/// How a run reads and how long it may take, waiting for a free slot included (at most three run at once).
pub(crate) struct Run {
    pub output: Output,
    pub seconds: u64,
    /// The sentence for any failure but signing out: gh's own words never cross IPC.
    pub failed: fn() -> Failure,
}

async fn run(command: Command, auth: bool) -> Result<Vec<u8>, Failure> {
    let output = if auth { Output::Status } else { Output::Bounded(LIMIT) };
    let run_as = Run {
        output,
        seconds: 15,
        failed: unavailable,
    };
    run_with(command, GITHUB, run_as).await.map(|(bytes, _)| bytes)
}

/// `host`: github.com, or a project's own GitHub Enterprise host that gh is signed in to (`forge.rs`).
pub(crate) async fn run_with(command: Command, host: &str, how: Run) -> Result<(Vec<u8>, bool), Failure> {
    run_fed(command, host, how, None).await
}

/// The same with `input` on its standard input: a person's own words, which so are never an argument.
pub(crate) async fn run_fed(mut command: Command, host: &str, how: Run, input: Option<Vec<u8>>) -> Result<(Vec<u8>, bool), Failure> {
    let failed = how.failed;
    let deadline = Duration::from_secs(how.seconds);
    let _permit = timeout(deadline, SLOTS.acquire())
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())?;
    let status = matches!(how.output, Output::Status);
    let mut child = command
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_HOST", host)
        // gh would send these to any other host it's asked about; the sign-in it keeps for one host goes only there.
        .env_remove("GH_ENTERPRISE_TOKEN")
        .env_remove("GITHUB_ENTERPRISE_TOKEN")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(if status { Stdio::null() } else { Stdio::piped() })
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed())?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        // Beside the reading, so neither side waits on a full pipe. A program that ends first says so by its exit.
        tokio::spawn(async move {
            let _ = stdin.write_all(&input).await;
        });
    }
    timeout(deadline, async {
        let read = match (child.stdout.take(), &how.output) {
            (None, _) | (_, Output::Status) => (Vec::new(), false),
            (Some(out), Output::Bounded(limit) | Output::Answer(limit)) => (bounded_to(out, *limit).await.map_err(|_| failed())?, false),
            (Some(out), Output::Tail { keep, most }) => {
                let read = tail(out, *keep, *most).await.map_err(|_| failed())?;
                if read.1 {
                    // Past the most it reads: the rest of the log isn't needed.
                    let _ = child.start_kill();
                }
                read
            }
        };
        let exit = child.wait().await.map_err(|_| failed())?;
        match (exit.code(), status) {
            (Some(0), _) => Ok(read),
            (Some(4), _) | (Some(1), true) => Err(signed_out(host)),
            (Some(1), _) if matches!(how.output, Output::Answer(_)) && !read.0.is_empty() => Ok(read),
            // A log cut short ends gh with a broken pipe or a kill; what was read is the tail asked for.
            (_, false) if matches!(how.output, Output::Tail { .. }) && read.1 => Ok(read),
            _ => Err(failed()),
        }
    })
    .await
    .map_err(|_| failed())?
}

#[tauri::command]
pub async fn github_ready() -> Result<(), Failure> {
    let mut command = gh()?;
    command.args(["auth", "status", "--active", "--hostname", GITHUB]);
    run(command, true).await.map(|_| ())
}

fn view_args(t: &Target) -> Vec<String> {
    [
        "pr",
        "view",
        &t.number,
        "--repo",
        &t.place(),
        "--json",
        "state,mergedAt,closedAt,isDraft,reviewDecision,mergeable,statusCheckRollup,url",
    ]
    .map(String::from)
    .to_vec()
}

#[tauri::command]
pub async fn pull_request_status(state: State<'_, AppState>, url: String) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    read_status(&gh, &url).await
}

async fn read_status(program: &impl Fn() -> Result<Command, Failure>, url: &str) -> Result<Value, Failure> {
    let t = target(url)?;
    let how = Run {
        output: Output::Bounded(LIMIT),
        seconds: 15,
        failed: unavailable,
    };
    parse(url, &gh_run(program, &t.host, view_args(&t), how).await?.0)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Verdict {
    Passing,
    Skipped,
    Running,
    Failing,
}

/// One entry of `statusCheckRollup`: a check run or a commit status, its verdict, its one-line name and its https link.
/// None for anything it can't read.
pub(crate) fn check_result(check: &Value) -> Option<(Verdict, String, Option<&str>)> {
    let (result, name, link) = match check["__typename"].as_str() {
        Some("CheckRun") => {
            let result = match check["status"].as_str() {
                Some("COMPLETED") => check["conclusion"].as_str(),
                Some("PENDING" | "QUEUED" | "IN_PROGRESS" | "WAITING" | "REQUESTED") => Some("PENDING"),
                _ => None,
            };
            (result, "name", "detailsUrl")
        }
        Some("StatusContext") => (check["state"].as_str(), "context", "targetUrl"),
        _ => (None, "", ""),
    };
    let verdict = match result? {
        "SUCCESS" => Verdict::Passing,
        "SKIPPED" | "NEUTRAL" => Verdict::Skipped,
        "PENDING" | "EXPECTED" => Verdict::Running,
        "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" | "STALE" => Verdict::Failing,
        _ => return None,
    };
    let name = check[name].as_str().unwrap_or_default().replace(char::is_control, " ");
    Some((verdict, name.trim().chars().take(256).collect(), check_url(&check[link])))
}

pub(crate) fn check_url(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    if text.len() > 2048 || text.contains(char::is_whitespace) || text.contains(char::is_control) {
        return None;
    }
    let url = url::Url::parse(text).ok()?;
    (url.scheme() == "https" && url.username().is_empty() && url.password().is_none()).then_some(text)
}

fn parse(url: &str, bytes: &[u8]) -> Result<Value, Failure> {
    let pr: Value = serde_json::from_slice(bytes).map_err(|_| unavailable())?;
    if !pr["url"].as_str().is_some_and(|s| url.eq_ignore_ascii_case(s)) {
        return Err(unavailable());
    }
    status_of(&pr)
}

/// One pull request's state, review, conflicts and counted checks, from the fields `view_args` names.
pub(crate) fn status_of(pr: &Value) -> Result<Value, Failure> {
    let state = match pr["state"].as_str() {
        Some("MERGED") => "merged",
        Some("CLOSED") => "closed",
        Some("OPEN") if pr["isDraft"].as_bool().ok_or_else(unavailable)? => "draft",
        Some("OPEN") => "open",
        _ => return Err(unavailable()),
    };
    let conflicts = matches!(state, "open" | "draft") && pr["mergeable"] == "CONFLICTING";
    let review = match pr["reviewDecision"].as_str() {
        Some("APPROVED") => "approved",
        Some("CHANGES_REQUESTED") => "changesRequested",
        _ => "waiting",
    };
    let mut failures = Vec::new();
    let (mut passing, mut running, mut skipped, mut unknown) = (0, 0, 0, 0);
    let checks = pr["statusCheckRollup"].as_array();

    for check in checks.into_iter().flatten() {
        match check_result(check) {
            Some((Verdict::Passing, ..)) => passing += 1,
            Some((Verdict::Skipped, ..)) => skipped += 1,
            Some((Verdict::Running, ..)) => running += 1,
            Some((Verdict::Failing, name, url)) => failures.push(json!({"name":name, "url":url})),
            None => unknown += 1,
        }
    }
    Ok(
        json!({ "state":state, "review":review, "conflicts":conflicts, "passing":passing, "running":running,
        "skipped":skipped, "unknown":checks.is_none() || unknown > 0, "failures":failures }),
    )
}

#[cfg(test)]
mod tests;
