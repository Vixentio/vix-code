//! The pull request page and its few writes, through the person's own `gh` (6.5 to 6.9, 6.12).
//!
//! Every call is a fixed argument list built here from a checked pull request link (`publish::pull_request_url`) and
//! values Rust checks one by one; prompts are off and gh's own output never crosses IPC (`pull_status::run_with`).
//! Reads parse field by field into bounded values. Writes cover discussion, review requests, draft status, branch updates
//! and merging (including auto-merge). A merge reads the pull request again first
//! and refuses unless it is open, not a draft, has the head the person saw, no conflicts and no check failing, running or
//! unreadable, and the repository allows the method; gh then gets `--match-head-commit`. Never `--admin`, never
//! `--delete-branch`, never a push: the agent's fixes reach the branch only through Publish.
use crate::{
    avatars::{self, Avatars},
    commands::AppState,
    failure::Failure,
    forge::{self, Repository},
    merge_queue,
    publish::pull_request_url,
    pull_status::{check_result, gh, run_fed, unavailable, Output, Run, Verdict},
    terminal_saved::redact,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;
use tokio::process::Command;

const PAGE_LIMIT: usize = 2 * 1024 * 1024;
const BODY_LIMIT: usize = 20_000;
const CONVERSATION_LIMIT: usize = 200;
const THREAD_LIMIT: usize = 100;
const REPLY_LIMIT: usize = 50;
/// Of a thread's code and of a change's files: what a glance needs.
const CODE_LINES: usize = 4;
const CODE_WIDTH: usize = 240;
const FILE_LIMIT: usize = 12;
const LOG_KEEP: usize = 64 * 1024;
const LOG_MOST: usize = 16 * 1024 * 1024;
const LOG_LINES: usize = 150;
const LOG_CHARS: usize = 12_000;

/// The fields of `gh pr view` the page reads.
const VIEW_FIELDS: &str = "number,title,body,state,isDraft,author,baseRefName,headRefName,headRefOid,mergeable,\
mergeStateStatus,reviewDecision,statusCheckRollup,comments,reviews,reviewRequests,url,autoMergeRequest";

/// The repository's merge settings, its default branch and the review threads, which `gh pr view` doesn't give: read
/// again before a merge. Fixed text: only the three variables change, passed as gh's raw fields.
const THREADS_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){\
mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed defaultBranchRef{name} pullRequest(number:$number){\
reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine diffSide \
comments(first:50){nodes{databaseId author{login} body createdAt}}}}}}}";

/// The same for the page itself, with what it shows and nothing decides by: who is signed in and whether they may write,
/// which of the people are bots and where the others' pictures are (`avatars.rs`), when it was opened and merged, the size of the change with its files, its commits, and
/// the code each thread sits on. One call, so nothing here is read twice.
const PAGE_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){\
viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed defaultBranchRef{name} pullRequest(number:$number){\
author{login __typename avatarUrl(size:96)} createdAt mergedAt closedAt mergedBy{login __typename avatarUrl(size:96)} additions deletions changedFiles \
files(first:100){nodes{path additions deletions changeType}} \
commits(last:100){totalCount nodes{commit{oid messageHeadline committedDate authors(first:4){nodes{name user{login __typename avatarUrl(size:96)}}}}}} \
comments(last:100){nodes{author{login __typename avatarUrl(size:96)}}} \
reviewRequests(first:50){nodes{requestedReviewer{... on User{login __typename avatarUrl(size:96)}}}} reviews(last:100){nodes{author{login __typename avatarUrl(size:96)}}} \
reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine diffSide code:comments(first:1){nodes{diffHunk}} \
comments(first:50){nodes{databaseId author{login __typename avatarUrl(size:96)} body createdAt}}}}}}}";

/// Whether someone can push to the repository. GitHub's own answer, so an organization's member who can only read isn't
/// taken for someone who can write. Fixed text, like the other query.
const WRITER_QUERY: &str = "query($owner:String!,$name:String!,$login:String!){repository(owner:$owner,name:$name){\
collaborators(first:100,query:$login){edges{permission node{login}}}}}";

/// The most people one read asks about.
const WRITER_LIMIT: usize = 20;

/// A checked pull request: its link, host, `owner/name` and number, each already a safe single argument.
#[derive(Debug, PartialEq)]
pub(crate) struct Target {
    pub url: String,
    /// github.com, or the GitHub Enterprise host of a registered project (`forge.rs`).
    pub host: String,
    pub owner: String,
    pub name: String,
    pub number: String,
}

impl Target {
    /// `owner/name`, as an address of the API has it.
    pub(crate) fn repo(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }
    fn repository(&self) -> Repository {
        Repository {
            host: self.host.clone(),
            path: self.repo(),
        }
    }
    /// gh's `--repo`, with the host unless it's github.com.
    pub(crate) fn place(&self) -> String {
        self.repository().argument()
    }
    /// The link of another pull request of this repository.
    pub(crate) fn pull(&self, number: impl std::fmt::Display) -> String {
        self.repository().pull(number)
    }
}

pub(crate) fn target(url: &str) -> Result<Target, Failure> {
    let url = pull_request_url(url)?;
    let tail = url.strip_prefix("https://").ok_or_else(unavailable)?;
    let mut parts = tail.split('/');
    let (host, owner, name, _, number) = (parts.next(), parts.next(), parts.next(), parts.next(), parts.next());
    match (host, owner, name, number) {
        (Some(host), Some(owner), Some(name), Some(number)) => Ok(Target {
            url: url.to_string(),
            host: host.to_string(),
            owner: owner.to_string(),
            name: name.to_string(),
            number: number.to_string(),
        }),
        _ => Err(unavailable()),
    }
}

// MARK: Argument lists (pure, pinned by the tests)

pub(crate) fn view_args(t: &Target) -> Vec<String> {
    ["pr", "view", &t.number, "--repo", &t.place(), "--json", VIEW_FIELDS]
        .map(String::from)
        .to_vec()
}

pub(crate) fn threads_args(t: &Target) -> Vec<String> {
    query_args(t, THREADS_QUERY)
}

pub(crate) fn page_args(t: &Target) -> Vec<String> {
    query_args(t, PAGE_QUERY)
}

fn query_args(t: &Target, query: &str) -> Vec<String> {
    vec![
        "api".into(),
        "graphql".into(),
        format!("--raw-field=query={query}"),
        format!("--raw-field=owner={}", t.owner),
        format!("--raw-field=name={}", t.name),
        format!("--field=number={}", t.number),
    ]
}

pub(crate) fn writer_args(t: &Target, login: &str) -> Vec<String> {
    vec![
        "api".into(),
        "graphql".into(),
        format!("--raw-field=query={WRITER_QUERY}"),
        format!("--raw-field=owner={}", t.owner),
        format!("--raw-field=name={}", t.name),
        format!("--raw-field=login={login}"),
    ]
}

pub(crate) fn conflict_args(t: &Target, head: &str, base: &str) -> Vec<String> {
    vec![
        "api".into(),
        format!("repos/{}/compare/{head}...{base}", t.repo()),
        "--jq".into(),
        "[.files[]?.filename]".into(),
    ]
}

pub(crate) fn files_args(t: &Target) -> Vec<String> {
    ["pr", "view", &t.number, "--repo", &t.place(), "--json", "files,url"]
        .map(String::from)
        .to_vec()
}

pub(crate) fn comment_args(t: &Target, body: &str) -> Vec<String> {
    vec![
        "pr".into(),
        "comment".into(),
        t.number.clone(),
        "--repo".into(),
        t.place(),
        format!("--body={body}"),
    ]
}

pub(crate) fn reply_args(t: &Target, comment: u64, body: &str) -> Vec<String> {
    vec![
        "api".into(),
        "--method=POST".into(),
        format!("repos/{}/pulls/{}/comments/{comment}/replies", t.repo(), t.number),
        format!("--raw-field=body={body}"),
    ]
}

pub(crate) fn reviewer_args(t: &Target, reviewers: &[String]) -> Vec<String> {
    vec![
        "pr".into(),
        "edit".into(),
        t.number.clone(),
        "--repo".into(),
        t.place(),
        format!("--add-reviewer={}", reviewers.join(",")),
    ]
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Method {
    Squash,
    Merge,
    Rebase,
}

impl Method {
    fn parse(word: &str) -> Result<Self, Failure> {
        match word {
            "squash" => Ok(Method::Squash),
            "merge" => Ok(Method::Merge),
            "rebase" => Ok(Method::Rebase),
            _ => Err(Failure::invalid("Choose squash, merge or rebase.")),
        }
    }
    fn flag(self) -> &'static str {
        match self {
            Method::Squash => "--squash",
            Method::Merge => "--merge",
            Method::Rebase => "--rebase",
        }
    }
    fn allowed(self, repo: &Value) -> bool {
        let key = match self {
            Method::Squash => "squashMergeAllowed",
            Method::Merge => "mergeCommitAllowed",
            Method::Rebase => "rebaseMergeAllowed",
        };
        repo[key].as_bool() == Some(true)
    }
}

/// `auto`: GitHub merges once its rules pass. Never `--admin`, never `--delete-branch`.
pub(crate) fn merge_args(t: &Target, method: Method, head: &str, auto: bool) -> Vec<String> {
    let mut args = vec![
        "pr".into(),
        "merge".into(),
        t.number.clone(),
        "--repo".into(),
        t.place(),
        method.flag().into(),
    ];
    if auto {
        args.push("--auto".into());
    }
    args.push(format!("--match-head-commit={head}"));
    args
}

pub(crate) fn disable_auto_args(t: &Target) -> Vec<String> {
    vec![
        "pr".into(),
        "merge".into(),
        t.number.clone(),
        "--repo".into(),
        t.place(),
        "--disable-auto".into(),
    ]
}

pub(crate) fn log_args(t: &Target, job: u64) -> Vec<String> {
    vec![
        "run".into(),
        "view".into(),
        format!("--job={job}"),
        "--repo".into(),
        t.place(),
        "--log-failed".into(),
    ]
}

// MARK: Checked values

pub(crate) fn is_sha(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// A branch name as gh gives it, shown and sent as data: one line, no spaces or controls, never `..`.
pub(crate) fn branch(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    let fine = (1..=255).contains(&text.len())
        && !text.contains("..")
        && !text.starts_with('-')
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"._/-+".contains(&b));
    fine.then(|| text.to_string())
}

/// A GitHub login (bots end in `[bot]`, a company's managed ones in `_company`); anything else reads as nobody.
pub(crate) fn login(value: &Value) -> Option<String> {
    let text = value["login"].as_str()?;
    let core = text.strip_suffix("[bot]").unwrap_or(text);
    let fine = (1..=39).contains(&core.len())
        && !core.starts_with(['-', '_'])
        && core.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b));
    fine.then(|| text.to_string())
}

/// Someone's words: line breaks kept, other controls and NUL dropped, bounded.
pub(crate) fn words(value: &Value, limit: usize) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .replace("\r\n", "\n")
        .chars()
        .filter(|c| *c == '\n' || *c == '\t' || !c.is_control())
        .take(limit)
        .collect()
}

pub(crate) fn when(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    let fine = (10..=40).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit() || b"-:TZ.+".contains(&b));
    fine.then(|| text.to_string())
}

/// The job of a GitHub Actions check on this repository, from its details link; None for any other link.
pub(crate) fn actions_job(link: Option<&str>, t: &Target) -> Option<u64> {
    let path = link?.strip_prefix("https://")?.strip_prefix(&t.host)?.strip_prefix('/')?;
    let (repo, rest) = path.split_once("/actions/runs/")?;
    if !repo.eq_ignore_ascii_case(&t.repo()) {
        return None;
    }
    let (run, job) = rest.split_once("/job/")?;
    let number = |text: &str| {
        (!text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit()))
            .then(|| text.parse::<u64>().ok())
            .flatten()
    };
    number(run)?;
    number(job.split(['?', '#']).next()?)
}

pub(crate) fn body_text(body: &str) -> Result<String, Failure> {
    let trimmed = body.trim();
    if trimmed.is_empty() || body.chars().count() > BODY_LIMIT || body.contains('\0') {
        return Err(Failure::invalid("Write up to 20,000 characters."));
    }
    Ok(body.replace("\r\n", "\n"))
}

pub(crate) fn reviewer_list(reviewers: &[String]) -> Result<Vec<String>, Failure> {
    let invalid = || Failure::invalid("Name GitHub people (login) or teams (organization/team).");
    let part = |text: &str, most: usize, extra: &[u8]| {
        (1..=most).contains(&text.len())
            && !text.starts_with('-')
            && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || extra.contains(&b))
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for reviewer in reviewers {
        let reviewer = reviewer.trim().trim_start_matches('@');
        let fine = match reviewer.split_once('/') {
            Some((org, team)) => part(org, 39, b"") && part(team, 100, b"_"),
            None => part(reviewer, 39, b""),
        };
        if !fine {
            return Err(invalid());
        }
        if seen.insert(reviewer.to_ascii_lowercase()) {
            out.push(reviewer.to_string());
        }
    }
    if out.is_empty() || out.len() > 10 {
        return Err(invalid());
    }
    Ok(out)
}

// MARK: Parsing

pub(crate) fn state_of(pr: &Value) -> Result<&'static str, Failure> {
    Ok(match pr["state"].as_str() {
        Some("MERGED") => "merged",
        Some("CLOSED") => "closed",
        Some("OPEN") if pr["isDraft"].as_bool().ok_or_else(unavailable)? => "draft",
        Some("OPEN") => "open",
        _ => return Err(unavailable()),
    })
}

fn checks_of(pr: &Value, t: &Target) -> (Vec<Value>, bool) {
    let mut unknown = pr["statusCheckRollup"].as_array().is_none_or(|checks| checks.len() > 200);
    let checks = pr["statusCheckRollup"].as_array().into_iter().flatten().filter_map(|check| {
        let Some((verdict, name, url)) = check_result(check) else {
            unknown = true;
            return None;
        };
        let result = match verdict {
            Verdict::Passing => "passing",
            Verdict::Skipped => "skipped",
            Verdict::Running => "running",
            Verdict::Failing => "failing",
        };
        let job = (verdict == Verdict::Failing).then(|| actions_job(url, t)).flatten();
        Some(json!({"name":name, "result":result, "url":url, "job":job}))
    });
    let checks: Vec<Value> = checks.take(200).collect();
    (checks, unknown)
}

fn review_state(word: &Value) -> &'static str {
    match word.as_str() {
        Some("APPROVED") => "approved",
        Some("CHANGES_REQUESTED") => "changesRequested",
        Some("DISMISSED") => "dismissed",
        Some("PENDING") => "pending",
        _ => "commented",
    }
}

fn conversation(pr: &Value) -> Vec<Value> {
    let comments =
        pr["comments"].as_array().into_iter().flatten().map(
            |c| json!({"kind":"comment", "author":login(&c["author"]), "body":words(&c["body"], BODY_LIMIT), "at":when(&c["createdAt"])}),
        );
    let reviews = pr["reviews"]
        .as_array()
        .into_iter()
        .flatten()
        // A review that only holds line comments says nothing here: its comments are in the threads.
        .filter(|r| !words(&r["body"], 1).is_empty() || matches!(r["state"].as_str(), Some("APPROVED" | "CHANGES_REQUESTED")))
        .map(|r| {
            json!({"kind":"review", "author":login(&r["author"]), "body":words(&r["body"], BODY_LIMIT),
                "at":when(&r["submittedAt"]), "state":review_state(&r["state"])})
        });
    let mut items: Vec<Value> = comments.chain(reviews).collect();
    items.sort_by(|a, b| a["at"].as_str().cmp(&b["at"].as_str()));
    let skip = items.len().saturating_sub(CONVERSATION_LIMIT);
    items.drain(..skip);
    items
}

fn threads(repo: &Value) -> Vec<Value> {
    let nodes = repo["pullRequest"]["reviewThreads"]["nodes"].as_array();
    nodes
        .into_iter()
        .flatten()
        .take(THREAD_LIMIT)
        .filter_map(|node| {
            let path = node["path"].as_str().filter(|p| same_repo_path(p))?;
            let comments: Vec<Value> = node["comments"]["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .take(REPLY_LIMIT)
                .filter_map(|c| {
                    let id = c["databaseId"].as_u64()?;
                    Some(json!({"id":id, "author":login(&c["author"]), "body":words(&c["body"], BODY_LIMIT), "at":when(&c["createdAt"])}))
                })
                .collect();
            if comments.is_empty() {
                return None;
            }
            let line = node["line"].as_u64().filter(|n| *n > 0 && *n < 10_000_000);
            Some(json!({
                "path": path, "line": line, "side": if node["diffSide"] == "LEFT" { "old" } else { "new" },
                "resolved": node["isResolved"].as_bool().unwrap_or(false), "outdated": node["isOutdated"].as_bool().unwrap_or(false),
                "comments": comments, "code": code(&node["code"]["nodes"][0]["diffHunk"]),
            }))
        })
        .collect()
}

/// The last lines of a thread's diff, up to the line it is about: each with its mark, cut to what a glance needs.
fn code(hunk: &Value) -> Value {
    let text = words(hunk, BODY_LIMIT * 4);
    let lines: Vec<&str> = text.split('\n').filter(|line| line.starts_with([' ', '+', '-'])).collect();
    let shown: Vec<String> = lines[lines.len().saturating_sub(CODE_LINES)..]
        .iter()
        .map(|line| line.chars().take(CODE_WIDTH).collect())
        .collect();
    if shown.is_empty() {
        Value::Null
    } else {
        json!(shown)
    }
}

/// Which of the people here GitHub calls bots, by login.
fn bots(pull: &Value) -> BTreeSet<String> {
    let each = |list: &Value| list["nodes"].as_array().cloned().unwrap_or_default();
    let mut authors = vec![pull["author"].clone(), pull["mergedBy"].clone()];
    authors.extend(each(&pull["comments"]).iter().map(|c| c["author"].clone()));
    authors.extend(each(&pull["reviews"]).iter().map(|r| r["author"].clone()));
    for thread in each(&pull["reviewThreads"]) {
        authors.extend(each(&thread["comments"]).iter().map(|c| c["author"].clone()));
    }
    authors.iter().filter(|a| a["__typename"] == "Bot").filter_map(login).collect()
}

fn same_repo_path(path: &str) -> bool {
    (1..=1024).contains(&path.len()) && !path.contains(char::is_control) && !path.starts_with('/') && !path.split('/').any(|s| s == "..")
}

/// How big the change is, and its largest files.
fn changes(pull: &Value) -> Value {
    let (Some(count), Some(added), Some(removed)) = (
        pull["changedFiles"].as_u64(),
        pull["additions"].as_u64(),
        pull["deletions"].as_u64(),
    ) else {
        return Value::Null;
    };
    let nodes = pull["files"]["nodes"].as_array();
    let mut files: Vec<(u64, Value)> = nodes
        .into_iter()
        .flatten()
        .filter_map(|file| {
            let path = file["path"].as_str().filter(|p| same_repo_path(p))?;
            let (added, removed) = (file["additions"].as_u64()?, file["deletions"].as_u64()?);
            let change = match file["changeType"].as_str() {
                Some("ADDED" | "COPIED") => "added",
                Some("RENAMED") => "renamed",
                Some("CHANGED" | "MODIFIED") | None => "modified",
                // The one left of GitHub's six.
                Some(_) => "removed",
            };
            Some((
                added.saturating_add(removed),
                json!({"path": path, "change": change, "added": added, "removed": removed}),
            ))
        })
        .collect();
    files.sort_by_key(|(size, _)| std::cmp::Reverse(*size));
    let files: Vec<Value> = files.into_iter().take(FILE_LIMIT).map(|(_, file)| file).collect();
    json!({"count": count, "added": added, "removed": removed, "files": files})
}

/// Its commits, oldest first: what each is called, when it was made and who wrote it (an agent's co-author line too).
fn commits(pull: &Value) -> Value {
    let Some(nodes) = pull["commits"]["nodes"].as_array() else {
        return Value::Null;
    };
    let list: Vec<Value> = nodes
        .iter()
        .filter_map(|node| {
            let commit = &node["commit"];
            let sha = commit["oid"].as_str().filter(|s| is_sha(s))?;
            let authors: Vec<Value> = commit["authors"]["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|a| {
                    let name = words(&a["name"], 100).replace(['\n', '\t'], " ");
                    json!({"login": login(&a["user"]), "name": (!name.trim().is_empty()).then_some(name)})
                })
                .collect();
            Some(
                json!({"sha": sha, "title": words(&commit["messageHeadline"], 200).replace(['\n', '\t'], " "),
                "at": when(&commit["committedDate"]), "authors": authors}),
            )
        })
        .collect();
    json!({"count": pull["commits"]["totalCount"].as_u64().unwrap_or(list.len() as u64), "list": list})
}

fn reviewers(pr: &Value) -> Vec<String> {
    let requests = pr["reviewRequests"].as_array().into_iter().flatten();
    requests
        .filter_map(|r| {
            login(r).or_else(|| {
                r["slug"]
                    .as_str()
                    .or(r["name"].as_str())
                    .map(|n| n.chars().filter(|c| !c.is_control()).take(100).collect())
            })
        })
        .take(50)
        .collect()
}

fn auto_merge(pr: &Value) -> Value {
    match pr["autoMergeRequest"]["mergeMethod"].as_str() {
        Some("SQUASH") => json!({"method":"squash"}),
        Some("MERGE") => json!({"method":"merge"}),
        Some("REBASE") => json!({"method":"rebase"}),
        _ if pr["autoMergeRequest"].is_object() => json!({"method":null}),
        _ => Value::Null,
    }
}

pub(crate) fn graph_repo(bytes: &[u8]) -> Result<Value, Failure> {
    let answer: Value = serde_json::from_slice(bytes).map_err(|_| unavailable())?;
    let repo = answer["data"]["repository"].clone();
    if !repo.is_object() {
        return Err(unavailable());
    }
    Ok(repo)
}

/// The page from `gh pr view` and the threads query. Nothing raw crosses: each field is read, checked and bounded.
pub(crate) fn page(t: &Target, view: &[u8], graph: &[u8]) -> Result<Value, Failure> {
    let pr: Value = serde_json::from_slice(view).map_err(|_| unavailable())?;
    if !pr["url"].as_str().is_some_and(|s| t.url.eq_ignore_ascii_case(s))
        || pr["number"].as_u64().map(|n| n.to_string()) != Some(t.number.clone())
    {
        return Err(unavailable());
    }
    let repo = graph_repo(graph)?;
    let pull = &repo["pullRequest"];
    let viewer = serde_json::from_slice::<Value>(graph)
        .ok()
        .and_then(|answer| login(&answer["data"]["viewer"]));
    let state = state_of(&pr)?;
    let head_sha = pr["headRefOid"].as_str().filter(|s| is_sha(s)).ok_or_else(unavailable)?;
    let (checks, unknown) = checks_of(&pr, t);
    let live = matches!(state, "open" | "draft");
    let mergeable = match pr["mergeable"].as_str() {
        Some("MERGEABLE") => "mergeable",
        Some("CONFLICTING") if live => "conflicting",
        _ => "unknown",
    };
    let merge_state = match pr["mergeStateStatus"].as_str() {
        Some("CLEAN") => "clean",
        Some("HAS_HOOKS") => "hasHooks",
        Some("UNSTABLE") => "unstable",
        Some("BLOCKED") => "blocked",
        Some("BEHIND") => "behind",
        Some("DIRTY") => "dirty",
        Some("DRAFT") => "draft",
        _ => "unknown",
    };
    let review = match pr["reviewDecision"].as_str() {
        Some("APPROVED") => "approved",
        Some("CHANGES_REQUESTED") => "changesRequested",
        Some("REVIEW_REQUIRED") => "required",
        _ => "none",
    };
    Ok(json!({
        "url": t.url, "number": pr["number"], "title": words(&pr["title"], 256).replace(['\n', '\t'], " "),
        "body": words(&pr["body"], BODY_LIMIT), "state": state,
        // gh writes a bot's login as "app/name", which isn't one: GitHub's own answer has it.
        "author": login(&pr["author"]).or_else(|| login(&pull["author"])),
        "base": branch(&pr["baseRefName"]), "head": branch(&pr["headRefName"]), "headSha": head_sha,
        "defaultBranch": branch(&repo["defaultBranchRef"]["name"]),
        "mergeable": mergeable, "mergeState": merge_state, "review": review,
        "checks": checks, "checksUnknown": unknown,
        "conversation": conversation(&pr), "threads": threads(&repo), "reviewers": reviewers(&pr),
        "methods": {
            "squash": Method::Squash.allowed(&repo), "merge": Method::Merge.allowed(&repo), "rebase": Method::Rebase.allowed(&repo),
        },
        "autoMergeAllowed": repo["autoMergeAllowed"].as_bool() == Some(true),
        "autoMerge": auto_merge(&pr),
        "conflictFiles": Value::Null,
        "viewer": viewer,
        "canMerge": match repo["viewerPermission"].as_str() {
            Some("ADMIN" | "MAINTAIN" | "WRITE") => Some(true),
            Some("TRIAGE" | "READ") => Some(false),
            _ => None,
        },
        "bots": bots(pull), "createdAt": when(&pull["createdAt"]), "mergedAt": when(&pull["mergedAt"]),
        "mergedBy": login(&pull["mergedBy"]), "closedAt": when(&pull["closedAt"]),
        "changes": changes(pull), "commits": commits(pull),
        // Addresses, by login: `Avatars::take` keeps them before the page crosses.
        "pictures": avatars::addresses(pull).into_iter().collect::<BTreeMap<_, _>>(),
    }))
}

/// Files changed on both sides since the branch started: the pull request's own and the base's since their common
/// ancestor. What GitHub calls a conflict is a subset of these; the page says so.
pub(crate) fn both_sides(files: &[u8], base_changes: &[u8]) -> Result<Vec<String>, Failure> {
    let files: Value = serde_json::from_slice(files).map_err(|_| unavailable())?;
    let changed: Value = serde_json::from_slice(base_changes).map_err(|_| unavailable())?;
    let base: BTreeSet<&str> = changed
        .as_array()
        .ok_or_else(unavailable)?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let ours = files["files"]
        .as_array()
        .ok_or_else(unavailable)?
        .iter()
        .filter_map(|f| f["path"].as_str());
    Ok(ours
        .filter(|path| base.contains(path) && path.len() <= 1024 && !path.contains(char::is_control))
        .take(50)
        .map(String::from)
        .collect())
}

fn refuse<T>(reason: &str, message: impl AsRef<str>) -> Result<T, Failure> {
    Err(Failure::new(reason, message.as_ref()))
}

/// What every way of merging asks: open, not a draft, and at the commit the person saw. The base branch's name.
fn seen_gate(pr: &Value, head: &str) -> Result<String, Failure> {
    match state_of(pr)? {
        "open" => {}
        "draft" => return refuse("pullDraft", "A draft can’t be merged. Mark it ready for review."),
        _ => return refuse("pullNotOpen", "This pull request isn’t open."),
    }
    if pr["headRefOid"].as_str() != Some(head) {
        return refuse(
            "headChanged",
            "The pull request changed since you looked. Check it again before merging.",
        );
    }
    Ok(branch(&pr["baseRefName"]).unwrap_or_else(|| "the base branch".into()))
}

/// No conflict, and no check failing or unreadable. Whether one is still running.
fn checks_gate(pr: &Value, base: &str) -> Result<bool, Failure> {
    if pr["mergeable"] == "CONFLICTING" || pr["mergeStateStatus"] == "DIRTY" {
        return refuse("conflicts", format!("The pull request conflicts with {base}."));
    }
    let checks = pr["statusCheckRollup"].as_array();
    let verdicts: Vec<Option<Verdict>> = checks.into_iter().flatten().map(|c| check_result(c).map(|r| r.0)).collect();
    if verdicts.contains(&Some(Verdict::Failing)) {
        return refuse("checksFailing", "A check is failing. Vix Code merges only when checks pass.");
    }
    if checks.is_none() || verdicts.contains(&None) {
        return refuse("checksUnknown", "Vix Code couldn’t read every check, so it won’t merge.");
    }
    Ok(verdicts.contains(&Some(Verdict::Running)))
}

/// Whether the pull request may go into its base's merge queue now (`merge_queue.rs`). The queue brings the base in and
/// picks the way of merging itself, and GitHub calls a branch that only takes merges from its queue blocked, so those
/// don't count; what is known to be missing does, and GitHub checks its rules again when it's added.
pub(crate) fn queue_gate(pr: &Value, head: &str) -> Result<(), Failure> {
    let base = seen_gate(pr, head)?;
    if checks_gate(pr, &base)? {
        return refuse("checksRunning", "Checks are still running.");
    }
    if matches!(pr["reviewDecision"].as_str(), Some("CHANGES_REQUESTED" | "REVIEW_REQUIRED")) {
        return refuse("mergeBlocked", format!("{base}’s rules ask for an approving review first."));
    }
    if pr["mergeable"] != "MERGEABLE" {
        return refuse(
            "mergeUnknown",
            "GitHub is still working out whether this can merge. Try again in a moment.",
        );
    }
    Ok(())
}

/// Whether merging (or turning auto-merge on) may go ahead now. The base branch's name when it may.
pub(crate) fn merge_gate(pr: &Value, repo: &Value, method: Method, head: &str, auto: bool) -> Result<String, Failure> {
    let base = seen_gate(pr, head)?;
    if !method.allowed(repo) {
        return refuse("methodNotAllowed", "The repository doesn’t allow this way of merging.");
    }
    if auto && repo["autoMergeAllowed"].as_bool() != Some(true) {
        return refuse("autoMergeNotAllowed", "The repository doesn’t allow auto-merge.");
    }
    let running = checks_gate(pr, &base)?;
    if auto {
        // Auto-merge waits for running checks and branch rules itself, and never bypasses them.
        return Ok(base);
    }
    if running {
        return refuse("checksRunning", "Checks are still running.");
    }
    match pr["mergeStateStatus"].as_str() {
        Some("CLEAN" | "HAS_HOOKS") if pr["mergeable"] == "MERGEABLE" => Ok(base),
        Some("BEHIND") => refuse(
            "mergeBlocked",
            format!("The branch is behind {base}, and the repository wants it up to date first."),
        ),
        Some("BLOCKED") => refuse(
            "mergeBlocked",
            format!("{base}’s rules block this merge: a review or a required check is missing."),
        ),
        Some("UNSTABLE") => refuse("checksFailing", "A check isn’t passing. Vix Code merges only when checks pass."),
        _ => refuse(
            "mergeUnknown",
            "GitHub is still working out whether this can merge. Try again in a moment.",
        ),
    }
}

/// gh's `--log-failed` lines (`job<TAB>step<TAB>time message`) as the step's words: colour codes and controls gone,
/// anything that looks like a secret redacted, the last lines kept.
pub(crate) fn log_tail(bytes: &[u8], cut: bool) -> Value {
    let text = String::from_utf8_lossy(bytes);
    let mut lines: Vec<String> = Vec::new();
    let mut step = String::new();
    // A cut log starts mid-line: drop that part line.
    let skip_first = cut && !text.starts_with('\n');
    for (index, raw) in text.split('\n').enumerate() {
        if index == 0 && skip_first {
            continue;
        }
        let plain = strip_escapes(raw);
        let mut fields = plain.splitn(3, '\t');
        let (first, second, third) = (fields.next(), fields.next(), fields.next());
        let message = match (second, third) {
            (Some(this_step), Some(rest)) => {
                let this_step = this_step.trim();
                if this_step != step && !this_step.is_empty() {
                    step = this_step.chars().take(120).collect();
                    lines.push(format!("── {step}"));
                }
                // The timestamp gh puts before each line.
                match rest.split_once(' ') {
                    Some((stamp, words)) if stamp.len() >= 20 && stamp.as_bytes()[..4].iter().all(u8::is_ascii_digit) => words.to_string(),
                    _ => rest.to_string(),
                }
            }
            _ => first.unwrap_or_default().to_string(),
        };
        let message: String = message.chars().filter(|c| *c == '\t' || !c.is_control()).take(500).collect();
        if !(message.trim().is_empty() && lines.last().is_some_and(|l| l.trim().is_empty())) {
            lines.push(message);
        }
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    let mut dropped = cut;
    if lines.len() > LOG_LINES {
        lines.drain(..lines.len() - LOG_LINES);
        dropped = true;
    }
    let mut joined = redact(&lines.join("\n"));
    let count = joined.chars().count();
    if count > LOG_CHARS {
        joined = joined.chars().skip(count - LOG_CHARS).collect();
        dropped = true;
    }
    json!({"text": joined, "truncated": dropped})
}

fn strip_escapes(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: parameters, then a final byte from @ to ~.
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            // OSC: up to BEL or ESC \.
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\u{7}' {
                        break;
                    }
                    if c == '\u{1b}' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out.replace('\r', "")
}

// MARK: Running gh

pub(crate) fn read(seconds: u64) -> Run {
    Run {
        output: Output::Bounded(PAGE_LIMIT),
        seconds,
        failed: unavailable,
    }
}

pub(crate) fn write(failed: fn() -> Failure) -> Run {
    Run {
        output: Output::Bounded(64 * 1024),
        seconds: 60,
        failed,
    }
}

pub(crate) async fn gh_run(
    program: &impl Fn() -> Result<Command, Failure>,
    host: &str,
    args: Vec<String>,
    how: Run,
) -> Result<(Vec<u8>, bool), Failure> {
    gh_fed(program, host, args, how, None).await
}

/// The same with `input`, a person's own words, on gh's standard input.
pub(crate) async fn gh_run_fed(
    program: &impl Fn() -> Result<Command, Failure>,
    host: &str,
    args: Vec<String>,
    how: Run,
    input: Vec<u8>,
) -> Result<(Vec<u8>, bool), Failure> {
    gh_fed(program, host, args, how, Some(input)).await
}

async fn gh_fed(
    program: &impl Fn() -> Result<Command, Failure>,
    host: &str,
    args: Vec<String>,
    how: Run,
    input: Option<Vec<u8>>,
) -> Result<(Vec<u8>, bool), Failure> {
    forge::signed_in(program, host).await?;
    let mut command: Command = program()?;
    // Never inside a checkout: gh may otherwise read or change the repository it is run from.
    command.current_dir(std::env::temp_dir()).args(args);
    run_fed(command, host, how, input).await
}

pub(crate) async fn read_page(program: &impl Fn() -> Result<Command, Failure>, t: &Target) -> Result<Value, Failure> {
    let (view, _) = gh_run(program, &t.host, view_args(t), read(20)).await?;
    // The code under a hundred threads can be long: this one answer may be twice the size of the others.
    let more = Run {
        output: Output::Bounded(PAGE_LIMIT * 2),
        ..read(20)
    };
    let (graph, _) = gh_run(program, &t.host, page_args(t), more).await?;
    let mut page = page(t, &view, &graph)?;
    if page["mergeable"] == "conflicting" {
        if let (Some(head), Some(base)) = (page["headSha"].as_str(), page["base"].as_str()) {
            let changed = gh_run(program, &t.host, conflict_args(t, head, base), read(20)).await;
            let files = gh_run(program, &t.host, files_args(t), read(20)).await;
            if let (Ok((changed, _)), Ok((files, _))) = (changed, files) {
                page["conflictFiles"] = json!(both_sides(&files, &changed).unwrap_or_default());
            }
        }
    }
    Ok(page)
}

#[tauri::command]
pub async fn pull_request_page(state: State<'_, AppState>, pictures: State<'_, Avatars>, url: String) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    let mut page = read_page(&gh, &target(&url)?).await?;
    pictures.take(&mut page);
    Ok(page)
}

/// Which of these people can push to the repository: only their comments start a round of Keep it moving. Anyone GitHub
/// doesn't list is left out, and a read that fails is a failure, never an answer.
#[tauri::command]
pub async fn pull_request_writers(state: State<'_, AppState>, url: String, logins: Vec<String>) -> Result<Vec<String>, Failure> {
    forge::admit(&state, &url).await;
    writers(&gh, &url, &logins).await
}

pub(crate) async fn writers(program: &impl Fn() -> Result<Command, Failure>, url: &str, logins: &[String]) -> Result<Vec<String>, Failure> {
    let t = target(url)?;
    let known = |name: &str| login(&json!({ "login": name }));
    if logins.is_empty() || logins.len() > WRITER_LIMIT || logins.iter().any(|name| known(name).is_none()) {
        return Err(Failure::invalid("Name one to twenty GitHub people."));
    }
    let mut out = Vec::new();
    for name in logins {
        let (answer, _) = gh_run(program, &t.host, writer_args(&t, name), read(20)).await?;
        let repo = graph_repo(&answer)?;
        let edges = repo["collaborators"]["edges"].as_array().ok_or_else(unavailable)?;
        let writes = edges.iter().any(|edge| {
            edge["node"]["login"].as_str().is_some_and(|found| found.eq_ignore_ascii_case(name))
                && matches!(edge["permission"].as_str(), Some("ADMIN" | "MAINTAIN" | "WRITE"))
        });
        if writes {
            out.push(name.clone());
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn pull_request_comment(state: State<'_, AppState>, url: String, body: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    comment(&gh, &url, &body).await
}

pub(crate) async fn comment(program: &impl Fn() -> Result<Command, Failure>, url: &str, body: &str) -> Result<(), Failure> {
    let t = target(url)?;
    let body = body_text(body)?;
    let failed = || {
        Failure::new(
            "ghRefused",
            "Couldn’t post the comment. Check the pull request on GitHub and try again.",
        )
    };
    gh_run(program, &t.host, comment_args(&t, &body), write(failed)).await.map(|_| ())
}

#[tauri::command]
pub async fn pull_request_reply(state: State<'_, AppState>, url: String, comment: u64, body: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    reply(&gh, &url, comment, &body).await
}

pub(crate) async fn reply(program: &impl Fn() -> Result<Command, Failure>, url: &str, comment: u64, body: &str) -> Result<(), Failure> {
    let t = target(url)?;
    let body = body_text(body)?;
    if comment == 0 {
        return Err(Failure::invalid("That comment can’t be answered."));
    }
    let failed = || {
        Failure::new(
            "ghRefused",
            "Couldn’t post the reply. Check the pull request on GitHub and try again.",
        )
    };
    gh_run(program, &t.host, reply_args(&t, comment, &body), write(failed))
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn pull_request_request_reviewers(state: State<'_, AppState>, url: String, reviewers: Vec<String>) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    request_reviewers(&gh, &url, &reviewers).await
}

pub(crate) async fn request_reviewers(
    program: &impl Fn() -> Result<Command, Failure>,
    url: &str,
    reviewers: &[String],
) -> Result<(), Failure> {
    let t = target(url)?;
    let reviewers = reviewer_list(reviewers)?;
    let failed = || {
        Failure::new(
            "ghRefused",
            "GitHub didn’t add those reviewers. Check the names and that they can see the repository.",
        )
    };
    gh_run(program, &t.host, reviewer_args(&t, &reviewers), write(failed))
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn pull_request_change(state: State<'_, AppState>, url: String, head: String, action: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    change_pull(&gh, &url, &head, &action).await
}

async fn change_pull(program: &impl Fn() -> Result<Command, Failure>, url: &str, head: &str, action: &str) -> Result<(), Failure> {
    let t = target(url)?;
    if !is_sha(head) || !matches!(action, "update" | "ready" | "draft") {
        return Err(Failure::invalid("Choose a pull request and an action."));
    }
    let (view, _) = gh_run(program, &t.host, view_args(&t), read(20)).await?;
    let pr: Value = serde_json::from_slice(&view).map_err(|_| unavailable())?;
    if !pr["url"].as_str().is_some_and(|s| t.url.eq_ignore_ascii_case(s))
        || pr["number"].as_u64().map(|n| n.to_string()) != Some(t.number.clone())
        || pr["headRefOid"] != head
    {
        return Err(Failure::new("headChanged", "The pull request changed. Refresh it and try again."));
    }
    let (args, failed): (Vec<String>, fn() -> Failure) = match (action, state_of(&pr)?) {
        // GitHub merges the base into the head and rejects a stale head even after our read.
        ("update", "open" | "draft") if pr["mergeStateStatus"] == "BEHIND" && pr["mergeable"] == "MERGEABLE" => (
            vec![
                "api".into(),
                format!("repos/{}/pulls/{}/update-branch", t.repo(), t.number),
                "--method".into(),
                "PUT".into(),
                "-f".into(),
                format!("expected_head_sha={head}"),
            ],
            || {
                Failure::new("ghRefused", "GitHub couldn’t update the branch. It may be protected, you may need write access, or someone pushed a new commit. Refresh to check.")
            },
        ),
        ("ready", "draft") | ("draft", "open") => {
            let mut args = vec!["pr".into(), "ready".into(), t.number.clone(), "--repo".into(), t.place()];
            if action == "draft" {
                args.push("--undo".into());
            }
            (args, || {
                Failure::new(
                    "ghRefused",
                    "GitHub couldn’t change the draft status. Check your access and refresh the pull request.",
                )
            })
        }
        _ => {
            return Err(Failure::new(
                "pullChanged",
                "That action is no longer available. Refresh the pull request.",
            ))
        }
    };
    gh_run(program, &t.host, args, write(failed)).await.map(|_| ())
}

#[tauri::command]
pub async fn pull_request_merge(
    state: State<'_, AppState>,
    url: String,
    method: String,
    head: String,
    auto: bool,
) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    merge(&gh, &url, &method, &head, auto).await
}

/// Reads the pull request and the repository's settings again, then merges only through the gate.
pub(crate) async fn merge(
    program: &impl Fn() -> Result<Command, Failure>,
    url: &str,
    method: &str,
    head: &str,
    auto: bool,
) -> Result<Value, Failure> {
    let t = target(url)?;
    let method = Method::parse(method)?;
    if !is_sha(head) {
        return Err(Failure::invalid("The pull request’s commit isn’t known."));
    }
    let (view, _) = gh_run(program, &t.host, view_args(&t), read(20)).await?;
    let (graph, _) = gh_run(program, &t.host, threads_args(&t), read(20)).await?;
    let pr: Value = serde_json::from_slice(&view).map_err(|_| unavailable())?;
    if !pr["url"].as_str().is_some_and(|s| t.url.eq_ignore_ascii_case(s)) {
        return Err(unavailable());
    }
    let base = merge_gate(&pr, &graph_repo(&graph)?, method, head, auto)?;
    // A branch that only takes merges from its queue: gh would add it there and call that a merge.
    if !auto && merge_queue::needed(program, &t).await? {
        return refuse(
            "mergeQueue",
            format!("{base} uses a merge queue. Add the pull request to it on its page."),
        );
    }
    let failed = if auto {
        || {
            Failure::new(
                "ghRefused",
                "GitHub didn’t turn on auto-merge. Its checks, reviews or branch rules may have changed; check it again.",
            )
        }
    } else {
        || {
            Failure::new(
                "ghRefused",
                "GitHub didn’t merge the pull request. Its checks, reviews or branch rules may have changed; check it again.",
            )
        }
    };
    gh_run(program, &t.host, merge_args(&t, method, head, auto), write(failed)).await?;
    Ok(json!({"base": base, "auto": auto}))
}

#[tauri::command]
pub async fn pull_request_disable_auto_merge(state: State<'_, AppState>, url: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    let t = target(&url)?;
    let failed = || Failure::new("ghRefused", "GitHub didn’t turn off auto-merge. Try again.");
    gh_run(&gh, &t.host, disable_auto_args(&t), write(failed)).await.map(|_| ())
}

#[tauri::command]
pub async fn pull_request_check_log(state: State<'_, AppState>, url: String, job: u64) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    check_log(&gh, &url, job).await
}

/// A failing check's log tail. The job must be one of this pull request's failing GitHub Actions checks, read again here.
pub(crate) async fn check_log(program: &impl Fn() -> Result<Command, Failure>, url: &str, job: u64) -> Result<Value, Failure> {
    let t = target(url)?;
    let (view, _) = gh_run(program, &t.host, view_args(&t), read(20)).await?;
    let pr: Value = serde_json::from_slice(&view).map_err(|_| unavailable())?;
    let failing = pr["statusCheckRollup"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|check| matches!(check_result(check), Some((Verdict::Failing, _, link)) if actions_job(link, &t) == Some(job)));
    if !pr["url"].as_str().is_some_and(|s| t.url.eq_ignore_ascii_case(s)) || !failing {
        return Err(Failure::new(
            "checkNotFound",
            "That check isn’t failing on this pull request any more.",
        ));
    }
    let how = Run {
        output: Output::Tail {
            keep: LOG_KEEP,
            most: LOG_MOST,
        },
        seconds: 45,
        failed: || Failure::new("logUnavailable", "Couldn’t read this check’s log."),
    };
    let (bytes, cut) = gh_run(program, &t.host, log_args(&t, job), how).await?;
    Ok(log_tail(&bytes, cut))
}

#[cfg(test)]
mod tests;
