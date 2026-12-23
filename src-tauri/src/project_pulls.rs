//! Every open pull request of a project (gap 6.14): all of them, the person's own, and those waiting for their review,
//! read with the person's own `gh` for the repository of the project's one origin, on github.com or on a GitHub
//! Enterprise host gh is signed in to (`forge.rs`).
//!
//! One read runs three fixed lists through `pull_status::run_with` and keeps its answer: a project is never read more
//! than once a minute, however often the window asks (`GAP`). Only bounded, checked fields cross IPC; a pull request
//! whose address isn't this repository's own is left out. Nothing here writes. A project on GitLab gets its merge
//! requests the same way (`merge_request.rs`).
use crate::{
    commands::AppState,
    failure::Failure,
    forge::{self, Repository},
    issues::valid_repo,
    merge_request,
    publish::pull_request_url,
    pull_request::{branch, gh_run, login, when, words},
    pull_status::{self, status_of, Output, Run},
    start_point::project_root,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::State;
use tokio::process::Command;
use uuid::Uuid;

/// The most of each list; the window says when GitHub had as many, since there may be more.
const LIMIT: usize = 50;
const BYTES: usize = 8 * 1024 * 1024;
const TITLE_CHARS: usize = 256;
/// The shortest time between two reads of one project.
const GAP: Duration = Duration::from_secs(60);
const FIELDS: &str = "number,title,url,author,headRefName,updatedAt,state,isDraft,reviewDecision,mergeable,statusCheckRollup";

#[derive(Clone, Copy, Debug, PartialEq)]
enum List {
    All,
    Mine,
    Review,
}

fn unreadable() -> Failure {
    Failure::new(
        "ghUnavailable",
        "Couldn’t read this project’s pull requests. Check your GitHub CLI access.",
    )
}

fn no_github() -> Failure {
    Failure::new(
        "noGitHub",
        "This project’s origin isn’t on GitHub, so it has no pull requests to list.",
    )
}

fn list_args(repo: &Repository, list: List) -> Vec<String> {
    let (limit, repo) = (LIMIT.to_string(), repo.argument());
    let mut args: Vec<String> = [
        "pr", "list", "--repo", &repo, "--state", "open", "--limit", &limit, "--json", FIELDS,
    ]
    .map(String::from)
    .to_vec();
    match list {
        List::All => {}
        List::Mine => args.extend(["--author".into(), "@me".into()]),
        List::Review => args.push("--search=review-requested:@me".into()),
    }
    args
}

/// One pull request of `repo`, or nothing for anything that isn't one.
fn pull(repo: &Repository, value: &Value) -> Option<Value> {
    let number = value["number"].as_u64().filter(|n| (1..=10_000_000).contains(n))?;
    let url = repo.pull(number);
    if !value["url"].as_str().is_some_and(|given| given.eq_ignore_ascii_case(&url)) {
        return None;
    }
    let url = pull_request_url(&url).ok()?;
    let title = words(&value["title"], TITLE_CHARS).split_whitespace().collect::<Vec<_>>().join(" ");
    let status = status_of(value).ok()?;
    Some(json!({
        "number": number, "url": url, "title": title, "author": login(&value["author"]), "branch": branch(&value["headRefName"]),
        "updatedAt": when(&value["updatedAt"]), "status": status,
    }))
}

/// gh's list, and whether it was full. A list with none of this repository's (it was renamed or moved) isn't read as
/// "no pull requests".
fn parse(repo: &Repository, bytes: &[u8]) -> Result<(Vec<Value>, bool), Failure> {
    let list: Vec<Value> = serde_json::from_slice(bytes).map_err(|_| unreadable())?;
    let found: Vec<Value> = list.iter().take(LIMIT).filter_map(|value| pull(repo, value)).collect();
    if found.is_empty() && !list.is_empty() {
        return Err(unreadable());
    }
    Ok((found, list.len() >= LIMIT))
}

/// The three lists as one: each pull request once, with the numbers of the person's own and of those waiting for them.
async fn read_with(gh: impl Fn() -> Result<Command, Failure>, repo: &Repository) -> Result<Value, Failure> {
    if !valid_repo(&repo.path) {
        return Err(no_github());
    }
    let (mut pulls, mut numbers, mut more): (Vec<Value>, Vec<Vec<u64>>, Vec<bool>) = Default::default();
    for list in [List::All, List::Mine, List::Review] {
        let how = Run {
            output: Output::Bounded(BYTES),
            seconds: 30,
            failed: unreadable,
        };
        let (found, full) = parse(repo, &gh_run(&gh, &repo.host, list_args(repo, list), how).await?.0)?;
        more.push(full);
        numbers.push(found.iter().filter_map(|each| each["number"].as_u64()).collect());
        for each in found {
            if !pulls.iter().any(|known| known["number"] == each["number"]) {
                pulls.push(each);
            }
        }
    }
    Ok(json!({
        "repo": repo.argument(), "pulls": pulls,
        "all": numbers[0], "mine": numbers[1], "review": numbers[2],
        "more": { "all": more[0], "mine": more[1], "review": more[2] },
    }))
}

type Kept = Arc<tokio::sync::Mutex<Option<(Instant, Result<Value, Failure>)>>>;

/// What each repository answered last, and when. One read at a time each; a second asker waits for the same answer.
#[derive(Default)]
struct Reads(Mutex<HashMap<String, Kept>>);

impl Reads {
    /// The last answer while it's younger than `gap`, else what `read` says now. Signed out is asked again: that
    /// check never leaves this computer, and signing in should show at once.
    async fn get<F: Future<Output = Result<Value, Failure>>>(
        &self,
        repo: &str,
        gap: Duration,
        read: impl FnOnce() -> F,
    ) -> Result<Value, Failure> {
        let kept = self.0.lock().unwrap().entry(repo.to_ascii_lowercase()).or_default().clone();
        let mut last = kept.lock().await;
        if let Some((at, answer)) = last.as_ref() {
            let signed_out = answer
                .as_ref()
                .is_err_and(|failure| matches!(failure.reason.as_str(), "ghSignedOut" | "glabSignedOut"));
            if at.elapsed() < gap && !signed_out {
                return answer.clone();
            }
        }
        let answer = read().await;
        *last = Some((Instant::now(), answer.clone()));
        answer
    }
}

static READS: LazyLock<Reads> = LazyLock::new(Reads::default);

/// The project's open pull requests on GitHub, at most a minute old and never read more often than that.
#[tauri::command]
pub async fn project_pulls(state: State<'_, AppState>, project: Uuid) -> Result<Value, Failure> {
    let root = project_root(&state, project).await?;
    if let Some(repo) = merge_request::of_project(&pull_status::gh, &merge_request::glab, &root).await? {
        return READS
            .get(&repo.argument(), GAP, || merge_request::list(&merge_request::glab, &repo))
            .await;
    }
    let repo = forge::github(&pull_status::gh, &root, no_github).await?;
    READS.get(&repo.argument(), GAP, || read_with(pull_status::gh, &repo)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "acme/web";

    fn at(host: &str, path: &str) -> Repository {
        forge::remember(host);
        Repository {
            host: host.into(),
            path: path.into(),
        }
    }

    fn repo() -> Repository {
        at(forge::GITHUB, REPO)
    }

    fn listed(number: u64, title: &str) -> Value {
        json!({
            "number": number, "title": title, "url": format!("https://github.com/acme/web/pull/{number}"),
            "author": { "login": "ada" }, "headRefName": "ada/refunds", "updatedAt": "2026-12-21T10:00:00Z",
            "state": "OPEN", "isDraft": false, "reviewDecision": "REVIEW_REQUIRED", "mergeable": "MERGEABLE",
            "statusCheckRollup": [{ "__typename": "CheckRun", "name": "Test", "status": "COMPLETED", "conclusion": "SUCCESS" }],
        })
    }

    #[test]
    fn gh_gets_three_fixed_lists_of_one_repository() {
        let base = format!("pr list --repo acme/web --state open --limit 50 --json {FIELDS}");
        assert_eq!(list_args(&repo(), List::All).join(" "), base);
        assert_eq!(list_args(&repo(), List::Mine).join(" "), format!("{base} --author @me"));
        assert_eq!(
            list_args(&repo(), List::Review).join(" "),
            format!("{base} --search=review-requested:@me")
        );
    }

    #[test]
    fn only_this_repositorys_pull_requests_cross_with_checked_fields() {
        let mut odd = listed(8, "Odd\nfields\u{7}");
        odd["author"] = json!({ "login": "<img>" });
        odd["headRefName"] = json!("a..b");
        odd["updatedAt"] = json!("<script>");
        let mut elsewhere = listed(9, "Elsewhere");
        elsewhere["url"] = json!("https://github.com/evil/web/pull/9");
        let mut unknown = listed(10, "Unknown state");
        unknown["state"] = json!("SOMETHING");
        let list = json!([listed(7, "Partial refunds"), odd, elsewhere, unknown, { "number": 0 }, "text"]);
        let (found, full) = parse(&repo(), list.to_string().as_bytes()).unwrap();
        assert_eq!((found.len(), full), (2, false));
        assert_eq!(
            found[0],
            json!({
                "number": 7, "url": "https://github.com/acme/web/pull/7", "title": "Partial refunds", "author": "ada",
                "branch": "ada/refunds", "updatedAt": "2026-12-21T10:00:00Z",
                "status": { "state": "open", "review": "waiting", "conflicts": false, "passing": 1, "running": 0, "skipped": 0,
                    "unknown": false, "failures": [] },
            })
        );
        assert_eq!(found[1]["title"], "Odd fields");
        assert_eq!(
            (&found[1]["author"], &found[1]["branch"], &found[1]["updatedAt"]),
            (&Value::Null, &Value::Null, &Value::Null)
        );
        assert_eq!(parse(&repo(), b"{}").unwrap_err().reason, "ghUnavailable");
        let many: Vec<Value> = (1..=80).map(|n| listed(n, "One")).collect();
        let (kept, full) = parse(&repo(), json!(many).to_string().as_bytes()).unwrap();
        assert_eq!((kept.len(), full), (LIMIT, true));
        // Nothing of this repository in a list that isn't empty: it moved, so nothing is claimed.
        let moved = json!([many[0]]).to_string();
        assert_eq!(
            parse(&at(forge::GITHUB, "acme/old-web"), moved.as_bytes()).unwrap_err().reason,
            "ghUnavailable"
        );
        assert_eq!(parse(&repo(), b"[]").unwrap(), (vec![], false));
    }

    #[cfg(unix)]
    fn fake_gh(script: &str) -> (std::path::PathBuf, impl Fn() -> Result<Command, Failure>) {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vix-pulls-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("gh");
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        (dir, move || Ok(Command::new(&path)))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn one_read_names_each_pull_request_once_and_which_lists_it_is_on() {
        let all = json!([listed(7, "Mine"), listed(8, "Theirs")]);
        let mine = json!([listed(7, "Mine")]);
        let review = json!([listed(8, "Theirs"), listed(3, "Older than the first list")]);
        let (dir, gh) = fake_gh(&format!(
            "[ \"$GH_PROMPT_DISABLED\" = 1 ] || exit 9\ncase \"$*\" in\n *'--author @me') printf '%s' '{mine}' ;;\n *'--search=review-requested:@me') printf '%s' '{review}' ;;\n 'pr list --repo acme/web --state open '*) printf '%s' '{all}' ;;\n *) exit 3 ;;\nesac"
        ));
        let read = read_with(gh, &repo()).await.unwrap();
        let numbers: Vec<u64> = read["pulls"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| p["number"].as_u64())
            .collect();
        assert_eq!(numbers, [7, 8, 3]);
        assert_eq!(
            (&read["all"], &read["mine"], &read["review"]),
            (&json!([7, 8]), &json!([7]), &json!([8, 3]))
        );
        assert_eq!(read["more"], json!({ "all": false, "mine": false, "review": false }));
        let _ = std::fs::remove_dir_all(dir);

        for (exit, reason) in [(4, "ghSignedOut"), (1, "ghUnavailable")] {
            let (dir, gh) = fake_gh(&format!("exit {exit}"));
            assert_eq!(read_with(gh, &repo()).await.unwrap_err().reason, reason);
            let _ = std::fs::remove_dir_all(dir);
        }
        let never = || -> Result<Command, Failure> { panic!("gh must not run") };
        assert_eq!(read_with(never, &at(forge::GITHUB, "--help")).await.unwrap_err().reason, "noGitHub");
    }

    #[tokio::test]
    async fn a_project_is_read_at_most_once_in_the_gap_and_failures_count_too() {
        let reads = Reads::default();
        let count = Mutex::new(0);
        let read = |answer: Result<Value, Failure>| {
            let count = &count;
            move || async move {
                *count.lock().unwrap() += 1;
                answer
            }
        };
        let long = Duration::from_secs(60);
        assert_eq!(reads.get(REPO, long, read(Ok(json!(1)))).await.unwrap(), 1);
        assert_eq!(reads.get("Acme/Web", long, read(Ok(json!(2)))).await.unwrap(), 1);
        assert_eq!(*count.lock().unwrap(), 1);
        // Another project has its own minute, and an old answer is read again.
        assert_eq!(
            reads.get("acme/api", long, read(Err(unreadable()))).await.unwrap_err().reason,
            "ghUnavailable"
        );
        assert_eq!(
            reads.get("acme/api", long, read(Ok(json!(3)))).await.unwrap_err().reason,
            "ghUnavailable"
        );
        assert_eq!(*count.lock().unwrap(), 2);
        assert_eq!(reads.get(REPO, Duration::ZERO, read(Ok(json!(4)))).await.unwrap(), 4);
        // Signed out never reached GitHub: signing in shows at the next look.
        let signed_out = Failure::new("ghSignedOut", "Sign in");
        assert!(reads.get("acme/cli", long, read(Err(signed_out))).await.is_err());
        assert_eq!(reads.get("acme/cli", long, read(Ok(json!(5)))).await.unwrap(), 5);
    }
}
