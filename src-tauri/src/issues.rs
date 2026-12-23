//! Start a request from an issue (gap 1.5): the project's open issues on GitHub (or on GitLab, through `glab` and
//! `merge_request.rs`), those assigned to the person first, read with the person's own `gh` (fixed arguments, `GH_PROMPT_DISABLED=1` through `pull_status::run_with`) for the
//! repository of the project's one origin. Only bounded plain fields cross IPC: number, title, body, labels and when it
//! changed; never gh's own words or any address. The one write here is assigning the person to an issue they chose, and only
//! when they ticked the box: `gh issue edit <n> --repo <repo> --add-assignee @me`, nothing else.

use crate::{
    commands::AppState,
    failure::Failure,
    forge::{self, Repository},
    merge_request::{self, glab},
    pull_request::gh_run,
    pull_status::{self, Output, Run},
    start_point::project_root,
};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;
use tokio::process::Command;
use uuid::Uuid;

/// gh's own bound on each list; the window shows these and says when there were more.
const ASSIGNED: usize = 30;
const OPEN: usize = 50;
const TITLE_CHARS: usize = 256;
const BODY_CHARS: usize = 8_000;
const LABELS: usize = 6;
const LABEL_CHARS: usize = 50;
const FIELDS: &str = "number,title,body,url,labels,updatedAt";

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    number: u64,
    title: String,
    body: String,
    /// The body was longer than the window keeps.
    truncated: bool,
    labels: Vec<String>,
    updated_at: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Issues {
    repo: String,
    /// Open issues assigned to the person.
    assigned: Vec<Issue>,
    /// The project's other open issues, newest first as gh lists them.
    open: Vec<Issue>,
    /// A list held as many as it asks for: there may be more on GitHub.
    more: bool,
    /// The project is on GitLab; its issues can't be assigned from here.
    gitlab: bool,
}

fn no_github() -> Failure {
    Failure::new(
        "noGitHub",
        "This project’s origin isn’t on GitHub, so it has no GitHub issues to start from.",
    )
}

fn unreadable() -> Failure {
    Failure::new(
        "issuesUnavailable",
        "Couldn’t read this project’s issues. Check your GitHub CLI access.",
    )
}

fn not_assigned() -> Failure {
    Failure::new("assignFailed", "Couldn’t assign you to the issue. The request starts anyway.")
}

/// `owner/name` with GitHub's characters only, so it can only ever be one argument naming one repository.
pub(crate) fn valid_repo(repo: &str) -> bool {
    let part = |s: &str| {
        !s.is_empty() && s.len() <= 100 && !s.starts_with(['-', '.']) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    matches!(repo.split_once('/'), Some((owner, name)) if part(owner) && part(name))
}

/// One line: control characters become spaces, runs of whitespace one space, at most `most` characters.
fn one_line(value: &Value, most: usize) -> Option<String> {
    let text: String = value.as_str()?.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then(|| text.chars().take(most).collect())
}

/// The body as Markdown text: newlines and tabs kept, other control characters dropped, at most `BODY_CHARS`.
fn body_text(value: &Value) -> (String, bool) {
    let text: String = value
        .as_str()
        .unwrap_or_default()
        .replace("\r\n", "\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect();
    let text = text.trim();
    let truncated = text.chars().count() > BODY_CHARS;
    (text.chars().take(BODY_CHARS).collect(), truncated)
}

/// gh's JSON list, each issue checked against this repository; anything else is left out.
fn parse(repo: &Repository, bytes: &[u8], most: usize) -> Result<Vec<Issue>, Failure> {
    let list: Value = serde_json::from_slice(bytes).map_err(|_| unreadable())?;
    let entries = list.as_array().ok_or_else(unreadable)?;
    let mut issues: Vec<Issue> = Vec::new();
    for entry in entries.iter().take(most) {
        let Some(number) = entry["number"].as_u64().filter(|n| (1..=10_000_000).contains(n)) else {
            continue;
        };
        // gh answers for the repository it was given; an issue of any other is not this project's.
        let canonical = repo.issue(number);
        if !entry["url"].as_str().is_some_and(|url| url.eq_ignore_ascii_case(&canonical)) {
            continue;
        }
        let Some(title) = one_line(&entry["title"], TITLE_CHARS) else {
            continue;
        };
        if issues.iter().any(|kept| kept.number == number) {
            continue;
        }
        let (body, truncated) = body_text(&entry["body"]);
        let labels = entry["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|label| one_line(&label["name"], LABEL_CHARS))
            .take(LABELS)
            .collect();
        let updated_at = entry["updatedAt"]
            .as_str()
            .filter(|s| s.len() <= 40 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-:.+".contains(&b)))
            .map(str::to_owned);
        issues.push(Issue {
            number,
            title,
            body,
            truncated,
            labels,
            updated_at,
        });
    }
    Ok(issues)
}

fn list_args(repo: &Repository, mine: bool) -> Vec<String> {
    let most = if mine { ASSIGNED } else { OPEN };
    let mut args: Vec<String> = [
        "issue",
        "list",
        "--repo",
        &repo.argument(),
        "--state",
        "open",
        "--limit",
        &most.to_string(),
        "--json",
        FIELDS,
    ]
    .map(str::to_owned)
    .to_vec();
    if mine {
        args.extend(["--assignee".into(), "@me".into()]);
    }
    args
}

fn assign_args(repo: &Repository, number: u64) -> Vec<String> {
    [
        "issue",
        "edit",
        &number.to_string(),
        "--repo",
        &repo.argument(),
        "--add-assignee",
        "@me",
    ]
    .map(str::to_owned)
    .to_vec()
}

async fn run(
    gh: &impl Fn() -> Result<Command, Failure>,
    host: &str,
    args: Vec<String>,
    failed: fn() -> Failure,
) -> Result<Vec<u8>, Failure> {
    let gh = || gh().map_err(|_| Failure::new("ghUnavailable", "Install GitHub CLI to list this project’s issues."));
    let how = Run {
        output: Output::Bounded(2 * 1024 * 1024),
        seconds: 20,
        failed,
    };
    gh_run(&gh, host, args, how).await.map(|(bytes, _)| bytes)
}

async fn list_with(gh: impl Fn() -> Result<Command, Failure>, repo: &Repository) -> Result<Issues, Failure> {
    if !valid_repo(&repo.path) {
        return Err(no_github());
    }
    let assigned = parse(repo, &run(&gh, &repo.host, list_args(repo, true), unreadable).await?, ASSIGNED)?;
    let all = parse(repo, &run(&gh, &repo.host, list_args(repo, false), unreadable).await?, OPEN)?;
    let more = assigned.len() >= ASSIGNED || all.len() >= OPEN;
    let open = all
        .into_iter()
        .filter(|issue| !assigned.iter().any(|mine| mine.number == issue.number))
        .collect();
    Ok(Issues {
        repo: repo.argument(),
        assigned,
        open,
        more,
        gitlab: false,
    })
}

/// GitLab's own address of an issue. Newer GitLabs call an issue a work item in it.
pub(crate) fn gitlab_url(repo: &Repository, number: u64) -> String {
    format!("https://{}/{}/-/issues/{number}", repo.host, repo.path)
}

/// It names the project and number asked for, in either form.
pub(crate) fn is_gitlab_issue(issue: &Value, repo: &Repository, number: u64) -> bool {
    let ours = gitlab_url(repo, number);
    issue["iid"].as_u64() == Some(number)
        && issue["web_url"]
            .as_str()
            .is_some_and(|url| url.eq_ignore_ascii_case(&ours) || url.eq_ignore_ascii_case(&ours.replace("/-/issues/", "/-/work_items/")))
}

/// GitLab's list in the shape gh's has, for the same checks.
fn from_gitlab(repo: &Repository, list: &Value, most: usize) -> Result<Vec<Issue>, Failure> {
    let entries = list.as_array().ok_or_else(unreadable)?;
    let same: Vec<Value> = entries
        .iter()
        .filter_map(|issue| {
            let number = issue["iid"].as_u64().filter(|number| is_gitlab_issue(issue, repo, *number))?;
            let labels: Vec<Value> = issue["labels"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|name| json!({ "name": name }))
                .collect();
            Some(
                json!({ "number": number, "title": issue["title"], "body": issue["description"], "url": repo.issue(number),
                "labels": labels, "updatedAt": issue["updated_at"] }),
            )
        })
        .collect();
    parse(repo, Value::Array(same).to_string().as_bytes(), most)
}

/// The project's open GitLab issues through the person's own glab, theirs first.
async fn gitlab_list(glab: impl Fn() -> Result<Command, Failure>, repo: &Repository) -> Result<Issues, Failure> {
    let ask =
        |more: String, most: usize| merge_request::api(repo, &format!("/issues?state=opened&order_by=updated_at&per_page={most}{more}"));
    let user = ["api", "--hostname", &repo.host, "user"].map(String::from);
    let me = merge_request::username(&merge_request::read(&glab, &repo.host, &user).await?).ok_or_else(unreadable)?;
    let mine = merge_request::read(&glab, &repo.host, &ask(format!("&assignee_username={me}"), ASSIGNED)).await?;
    let all = merge_request::read(&glab, &repo.host, &ask(String::new(), OPEN)).await?;
    let (assigned, all) = (from_gitlab(repo, &mine, ASSIGNED)?, from_gitlab(repo, &all, OPEN)?);
    Ok(Issues {
        repo: repo.argument(),
        more: assigned.len() >= ASSIGNED || all.len() >= OPEN,
        open: all
            .into_iter()
            .filter(|issue| !assigned.iter().any(|mine| mine.number == issue.number))
            .collect(),
        assigned,
        gitlab: true,
    })
}

async fn assign_with(gh: impl Fn() -> Result<Command, Failure>, repo: &Repository, number: u64) -> Result<(), Failure> {
    if !valid_repo(&repo.path) {
        return Err(no_github());
    }
    if !(1..=10_000_000).contains(&number) {
        return Err(Failure::invalid("Choose an issue of this project."));
    }
    run(&gh, &repo.host, assign_args(repo, number), not_assigned).await.map(|_| ())
}

async fn repo_of_project(state: &AppState, project: Uuid) -> Result<Repository, Failure> {
    forge::github(&pull_status::gh, &project_root(state, project).await?, no_github).await
}

/// The project's open issues on GitHub or GitLab, the person's first.
#[tauri::command]
pub async fn project_issues(state: State<'_, AppState>, project: Uuid) -> Result<Issues, Failure> {
    let root = project_root(&state, project).await?;
    if let Some(repo) = merge_request::of_project(&pull_status::gh, &glab, &root).await? {
        return gitlab_list(glab, &repo).await;
    }
    let repo = repo_of_project(&state, project).await?;
    list_with(pull_status::gh, &repo).await
}

/// Assigns the person to one issue of the project, when they ticked "Assign me" for the request it started.
#[tauri::command]
pub async fn project_issue_assign(state: State<'_, AppState>, project: Uuid, number: u64) -> Result<(), Failure> {
    let repo = repo_of_project(&state, project).await?;
    assign_with(pull_status::gh, &repo, number).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(path: &str) -> Repository {
        Repository {
            host: forge::GITHUB.into(),
            path: path.into(),
        }
    }

    fn repo() -> Repository {
        at("acme/web")
    }

    fn issue(number: u64, title: &str) -> Value {
        json!({ "number": number, "title": title, "body": "Steps:\r\n1. Open\u{7}\n2. See", "url": format!("https://github.com/acme/web/issues/{number}"),
                "labels": [{ "name": "bug", "color": "d73a4a" }, { "name": "  needs\ttriage " }], "updatedAt": "2026-12-19T10:00:00Z" })
    }

    #[test]
    fn only_this_repositorys_issues_cross_in_their_bounded_shape() {
        let long_body = "x".repeat(BODY_CHARS + 5);
        let list = json!([
            issue(12, "Login\nredirect loops"),
            { "number": 13, "title": "Other repo", "url": "https://github.com/evil/web/issues/13" },
            { "number": 14, "title": "No url" },
            { "number": 0, "title": "Zero", "url": "https://github.com/acme/web/issues/0" },
            { "number": 15, "title": "   ", "url": "https://github.com/acme/web/issues/15" },
            { "number": 16, "title": "Long", "body": long_body, "url": "https://github.com/acme/web/issues/16", "updatedAt": "<script>" },
            issue(12, "Again"),
        ]);
        let parsed = parse(&repo(), list.to_string().as_bytes(), 50).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(
            parsed[0],
            Issue {
                number: 12,
                title: "Login redirect loops".into(),
                body: "Steps:\n1. Open\n2. See".into(),
                truncated: false,
                labels: vec!["bug".into(), "needs triage".into()],
                updated_at: Some("2026-12-19T10:00:00Z".into()),
            }
        );
        assert_eq!(parsed[1].body.chars().count(), BODY_CHARS);
        assert!(parsed[1].truncated);
        assert_eq!(parsed[1].updated_at, None);
        assert_eq!(parse(&repo(), b"{\"not\":\"a list\"}", 50).unwrap_err().reason, "issuesUnavailable");
        assert_eq!(parse(&repo(), b"nonsense", 50).unwrap_err().reason, "issuesUnavailable");
    }

    #[test]
    fn gh_gets_fixed_arguments_and_one_repository() {
        assert_eq!(
            list_args(&repo(), true).join(" "),
            "issue list --repo acme/web --state open --limit 30 --json number,title,body,url,labels,updatedAt --assignee @me"
        );
        assert_eq!(
            list_args(&repo(), false).join(" "),
            "issue list --repo acme/web --state open --limit 50 --json number,title,body,url,labels,updatedAt"
        );
        assert_eq!(
            assign_args(&repo(), 12).join(" "),
            "issue edit 12 --repo acme/web --add-assignee @me"
        );
        for good in ["acme/web", "a-b/c.d_e", "Acme/Web2"] {
            assert!(valid_repo(good), "{good}");
        }
        for bad in [
            "acme",
            "acme/web/x",
            "-x/web",
            "acme/--help",
            "acme/we b",
            "acme/web;rm",
            "/web",
            "acme/",
            ".x/y",
        ] {
            assert!(!valid_repo(bad), "{bad}");
        }
    }

    /// A stand-in gh: prints what each fixed command line is given in `answers`, or exits as told.
    /// A folder of its own for one test's stand-in, removed when dropped.
    #[cfg(unix)]
    struct Scratch(std::path::PathBuf);
    #[cfg(unix)]
    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("vix-issues-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    #[cfg(unix)]
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    fn fake_gh(dir: &std::path::Path, script: &str) -> impl Fn() -> Result<Command, Failure> {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(format!("gh-{}", Uuid::new_v4()));
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        move || Ok(Command::new(&path))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_lists_come_from_gh_with_the_persons_issues_apart() {
        let dir = Scratch::new();
        let mine = json!([issue(12, "Mine")]).to_string();
        let all = json!([issue(12, "Mine"), issue(9, "Theirs")]).to_string();
        let script = format!(
            "[ \"$GH_PROMPT_DISABLED\" = 1 ] || exit 9\ncase \"$*\" in\n  *'--assignee @me'*) printf '%s' '{mine}' ;;\n  'issue list --repo acme/web'*) printf '%s' '{all}' ;;\n  *) exit 3 ;;\nesac"
        );
        let issues = list_with(fake_gh(dir.path(), &script), &repo()).await.unwrap();
        assert_eq!(issues.assigned.iter().map(|i| i.number).collect::<Vec<_>>(), [12]);
        assert_eq!(issues.open.iter().map(|i| i.number).collect::<Vec<_>>(), [9]);
        assert!(!issues.more);
        assert_eq!(
            list_with(fake_gh(dir.path(), "exit 4"), &repo()).await.unwrap_err().reason,
            "ghSignedOut"
        );
        assert_eq!(
            list_with(fake_gh(dir.path(), "exit 1"), &repo()).await.unwrap_err().reason,
            "issuesUnavailable"
        );
        assert_eq!(
            list_with(fake_gh(dir.path(), "exit 0"), &at("not a repo"))
                .await
                .unwrap_err()
                .reason,
            "noGitHub"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn assigning_runs_only_the_one_fixed_edit() {
        let dir = Scratch::new();
        let ok = fake_gh(
            dir.path(),
            "[ \"$*\" = 'issue edit 7 --repo acme/web --add-assignee @me' ] || exit 2",
        );
        assign_with(ok, &repo(), 7).await.unwrap();
        let refused = fake_gh(dir.path(), "exit 1");
        assert_eq!(assign_with(refused, &repo(), 7).await.unwrap_err().reason, "assignFailed");
        let never = || -> Result<Command, Failure> { panic!("gh must not run") };
        assert_eq!(assign_with(never, &repo(), 0).await.unwrap_err().reason, "invalidInput");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_gitlab_projects_issues_are_listed_in_the_same_shape() {
        let dir = Scratch::new();
        let here = Repository {
            host: "gitlab.com".into(),
            path: "group/sub/web".into(),
        };
        let one = |number: u64, title: &str, place: &str| {
            json!({ "iid": number, "title": title, "description": "Words.", "labels": ["bug"], "updated_at": "2026-12-19T10:00:00Z",
                "web_url": format!("https://gitlab.com/{place}/{number}") })
        };
        let mine = json!([one(3, "--repo=evil/web", "group/sub/web/-/issues")]);
        let all = json!([
            one(3, "--repo=evil/web", "group/sub/web/-/issues"),
            one(4, "Theirs", "group/sub/web/-/work_items"),
            one(5, "Elsewhere", "evil/web/-/issues"),
        ]);
        let script = format!(
            "case \"$*\" in\n  'auth status'*) exit 0 ;;\n  'api --hostname gitlab.com user') printf '%s' '{{\"username\":\"ada\"}}' ;;\n  'api --hostname gitlab.com projects/group%2Fsub%2Fweb/issues?state=opened&order_by=updated_at&per_page=30&assignee_username=ada') printf '%s' '{mine}' ;;\n  'api --hostname gitlab.com projects/group%2Fsub%2Fweb/issues?state=opened&order_by=updated_at&per_page=50') printf '%s' '{all}' ;;\n  *) exit 3 ;;\nesac"
        );
        let issues = gitlab_list(fake_gh(dir.path(), &script), &here).await.unwrap();
        assert_eq!((issues.repo.as_str(), issues.gitlab), ("gitlab.com/group/sub/web", true));
        assert_eq!(issues.assigned.iter().map(|i| i.number).collect::<Vec<_>>(), [3]);
        assert_eq!(issues.open.iter().map(|i| i.number).collect::<Vec<_>>(), [4]);
        assert_eq!(issues.open[0].labels, ["bug"]);
    }
}
