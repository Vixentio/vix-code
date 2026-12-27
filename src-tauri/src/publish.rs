//! Local review commands. The webview chooses lanes and edits PR text. The engine owns the target
//! repository, branch, integration and GitHub identity.

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{change_path, single_line, AppState};
use crate::failure::Failure;
use crate::features::{refusal, Availability, Feature};
use crate::{forge, merge_request};

/// These lanes' project is on a host Publish works with. The engine says no more than gh does, and would push first.
async fn publishes(state: &AppState, session: &crate::engine::Session, threads: &[Uuid]) -> Result<(), Failure> {
    let project = match threads.first() {
        Some(thread) => session.project_of(*thread).await,
        None => None,
    };
    match project {
        Some(id) => match state.projects.get(id).await {
            Some(project) => {
                let has = |feature: Availability| feature == Availability::Available;
                let features = &session.features;
                merge_request::publishes(&project.root, has(features.gitlab_publish), has(features.push_only_publish)).await
            }
            None => Ok(()),
        },
        None => Ok(()),
    }
}

async fn preflight(state: &AppState, threads: &[Uuid]) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    publishes(state, &session, threads).await?;
    session.review("thread.publishPreflight", threads, json!({}), &state.projects).await
}

#[tauri::command]
pub async fn thread_publish_preflight(state: State<'_, AppState>, threads: Vec<Uuid>) -> Result<Value, Failure> {
    preflight(&state, &threads).await
}

#[tauri::command]
pub async fn thread_request_diff(state: State<'_, AppState>, threads: Vec<Uuid>, path: String) -> Result<Value, Failure> {
    let path = change_path(&path)?;
    state
        .engine
        .session()
        .await?
        .review("thread.requestDiff", &threads, json!({"path":path}), &state.projects)
        .await
}

/// A branch the pull request goes into, as data: what `git check-ref-format` takes under `refs/heads/`, bounded, with no
/// whitespace, controls or invisible format characters (the engine's `LaneBaseRef.isBranchName`). Whether it's one the
/// preflight offered (`pullRequestBases`) is the engine's to check.
pub(crate) fn base_branch(name: &str) -> Option<&str> {
    let full = format!("refs/heads/{name}");
    let invisible = |c: char| matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{FEFF}');
    let fine = !name.is_empty()
        && !name.starts_with('-')
        && name != "HEAD"
        && name != "@"
        && full.len() <= 255
        && !full.ends_with('.')
        && !full.contains("..")
        && !full.contains("@{")
        && !full
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || invisible(c) || "~^:?*[\\".contains(c))
        && full
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.') && !part.ends_with(".lock"));
    fine.then_some(name)
}

fn publish_params(title: &str, body: &str, draft: bool, base: Option<&str>, note: Option<&str>) -> Result<Value, Failure> {
    let title = single_line(title, 256, "The pull request title")?;
    if body.chars().count() > 20_000 || body.contains('\0') {
        return Err(Failure::invalid("The pull request description is invalid or too long."));
    }
    let mut params = json!({"title":title, "body":body, "draft":draft});
    if let Some(base) = base {
        params["base"] = json!(base_branch(base).ok_or_else(|| Failure::invalid("Choose where the pull request goes."))?);
    }
    // What a follow-up round did, for its commit; an engine that doesn't know it leaves it.
    if let Some(note) = note {
        if note.chars().count() > 20_000 || note.contains('\0') {
            return Err(Failure::invalid("What the follow-up did is invalid or too long."));
        }
        params["note"] = json!(note);
    }
    Ok(params)
}

/// A chosen `base` goes only to an engine that takes it (`publishBaseRefV1`): an older one would publish on its own
/// pick, not the person's.
fn base_allowed(params: &Value, available: Availability) -> Result<(), Failure> {
    match (params.get("base").is_some(), available) {
        (false, _) | (true, Availability::Available) => Ok(()),
        (true, Availability::Platform) => Err(refusal(Feature::Publish, Availability::Platform).expect("a platform refusal")),
        (true, Availability::Engine) => Err(Failure::new(
            "protocolMismatch",
            "Update the engine to choose where the pull request goes.",
        )),
    }
}

/// Ship it can add a commit to this pull request through Publish. The engine still owns the branch and push guard.
#[derive(serde::Deserialize)]
pub struct RoundTarget {
    url: String,
    head: String,
}

fn round_allowed(expected: &RoundTarget, setup: &Value, page: &Value) -> Result<(), Failure> {
    let pull = &setup["pullRequest"];
    if pull["url"] != expected.url
        || pull["number"] != page["number"]
        || page["url"] != expected.url
        || page["headSha"] != expected.head
        || !setup["branch"].is_string()
        || setup["branch"] != page["head"]
    {
        return Err(Failure::new(
            "headChanged",
            "The pull request or branch changed. Review it before publishing.",
        ));
    }
    // A failing check, a requested change or a missing approval never blocks the commit that answers it: the pull
    // request's own rules decide the merge. Checks still running, or that couldn't be read, do. A conflict does too,
    // unless this commit brings the base in (`updateBranchV1`) and no conflict marker is left.
    let merging = setup["merge"].is_object();
    let markers = merging && setup["merge"]["conflicts"].as_array().is_none_or(|files| !files.is_empty());
    if setup["gitHubStatus"] != "ready"
        || !setup["blocker"].is_null()
        || markers
        || !(merging || setup["files"].as_array().is_some_and(|files| !files.is_empty()))
        || !matches!(page["state"].as_str(), Some("open" | "draft"))
        || !merging && (page["mergeable"] == "conflicting" || page["mergeState"] == "dirty")
        || page["checksUnknown"] != false
        || page["checks"]
            .as_array()
            .is_none_or(|checks| checks.iter().any(|check| check["result"] == "running"))
    {
        return Err(Failure::new(
            "roundBlocked",
            "Check the changes and the pull request before publishing this round.",
        ));
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn thread_publish(
    state: State<'_, AppState>,
    threads: Vec<Uuid>,
    title: String,
    body: String,
    draft: bool,
    base: Option<String>,
    note: Option<String>,
    round: Option<RoundTarget>,
) -> Result<Value, Failure> {
    let params = publish_params(&title, &body, draft, base.as_deref(), note.as_deref())?;
    // An engine restart never interrupts a Publish.
    let _git = crate::git_panel::WRITER.lock().await;
    let _publishing = state.engine.busy(crate::engine::Busy::Publishing);
    let session = state.engine.session().await?;
    base_allowed(&params, session.features.publish_base_ref)?;
    publishes(&state, &session, &threads).await?;
    if let Some(expected) = round {
        forge::admit(&state, &expected.url).await;
        let target = crate::pull_request::target(&expected.url)?;
        let setup = session
            .review("thread.publishPreflight", &threads, json!({}), &state.projects)
            .await?;
        let page = crate::pull_request::read_page(&crate::pull_status::gh, &target).await?;
        round_allowed(&expected, &setup, &page)?;
    }
    session.review("thread.publish", &threads, params, &state.projects).await
}

/// Merges the pull request's newest base into its lanes' copies (`updateBranchV1`). The engine fetches it with the person's
/// own git into a ref of its own; nothing is committed or pushed until Publish. `base` is the branch the page shows.
#[tauri::command]
pub async fn thread_merge_base(state: State<'_, AppState>, threads: Vec<Uuid>, base: Option<String>) -> Result<Value, Failure> {
    // Left out, the engine takes the one the pull request goes into, or went.
    let base = match &base {
        Some(name) => json!({"base": base_branch(name).ok_or_else(|| Failure::invalid("That isn't a branch name."))?}),
        None => json!({}),
    };
    let _git = crate::git_panel::WRITER.lock().await;
    let _publishing = state.engine.busy(crate::engine::Busy::Publishing);
    let session = state.engine.session().await?;
    if session.features.update_branch != Availability::Available {
        return Err(Failure::new("protocolMismatch", "Update the engine to update this branch here."));
    }
    session.review("thread.updateBranch", &threads, base, &state.projects).await
}

// If GitHub setup has changed since review, return the new state without opening Terminal.
pub(crate) fn recover(host: &crate::host::Host, result: Value, action: &str) -> Result<Value, Failure> {
    let expected = match action {
        "signIn" => "signed_out",
        "installCli" => "github_cli_missing",
        _ => return Err(Failure::invalid("Unknown recovery action.")),
    };
    // Another host's sign-in is the person's to do: Review says how, and Terminal is never opened with gh's for it.
    if result["blocker"] == expected && result["codeHost"].is_null() {
        host.launch_recovery(&result, action)?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn thread_github_recovery(state: State<'_, AppState>, threads: Vec<Uuid>, action: String) -> Result<Value, Failure> {
    let result = preflight(&state, &threads).await?;
    recover(&state.host, result, &action)
}

/// Match only a canonical GitHub PR link, on github.com or on the host of a registered project's own origin
/// (`forge::known`). No credentials, arbitrary paths, queries, escapes or ports.
pub(crate) fn pull_request_url(url: &str) -> Result<&str, Failure> {
    let invalid = || Failure::invalid("That isn't a GitHub pull request link.");
    let mut parts = url.strip_prefix("https://").ok_or_else(invalid)?.split('/');
    let host = parts.next().filter(|host| forge::known(host)).ok_or_else(invalid)?;
    let owner = parts.next().ok_or_else(invalid)?;
    let repo = parts.next().ok_or_else(invalid)?;
    if !(1..=39).contains(&owner.len())
        || owner.starts_with('-')
        || owner.ends_with('-')
        // A company's managed logins on GitHub Enterprise have an underscore.
        || !owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' && host != forge::GITHUB)
        || !(1..=100).contains(&repo.len())
        || matches!(repo, "." | "..")
        || !repo.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
        || parts.next() != Some("pull")
    {
        return Err(invalid());
    }
    let number = parts.next().ok_or_else(invalid)?;
    if number.starts_with('0') || !number.bytes().all(|b| b.is_ascii_digit()) || number.parse::<u64>().is_err() || parts.next().is_some() {
        return Err(invalid());
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_pull_request(state: State<'_, AppState>, url: String) -> Result<(), Failure> {
    forge::admit(&state, &url).await;
    open_with(&url, system_open).await
}

async fn open_with(url: &str, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(pull_request_url(url)?).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// Bitbucket's or Azure DevOps' own page for a new pull request, exactly as the engine builds it (`pushOnlyPublishV1`):
/// https, one of the two hosts, plain names and branch names, and nothing else. Every part is decoded, checked and put
/// together again, and only the same address comes back.
fn new_pull_request_url(url: &str) -> Result<&str, Failure> {
    let invalid = || Failure::invalid("That isn't a new pull request page on Bitbucket or Azure DevOps.");
    let decoded = |text: &str| crate::attachments::percent_decoded(text).ok_or_else(invalid);
    let branch = |text: &str| decoded(text).and_then(|name| base_branch(&name).map(encoded).ok_or_else(invalid));
    let plain = |name: &str| {
        (1..=128).contains(&name.len())
            && !name.starts_with('-')
            && !matches!(name, "." | "..")
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
    };
    let organization = |name: &str| {
        (1..=64).contains(&name.len()) && !name.starts_with('-') && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    // Azure DevOps names take spaces and any script's letters.
    let named = |text: &str| {
        let name = decoded(text)?;
        let fine = (1..=64).contains(&name.chars().count())
            && !name.starts_with(['_', '.', '-', ' '])
            && !name.ends_with(['.', ' '])
            && name.chars().all(|c| c.is_alphanumeric() || " -_.()".contains(c));
        if fine {
            Ok(encoded(&name))
        } else {
            Err(invalid())
        }
    };
    let (page, query) = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split_once('?'))
        .ok_or_else(invalid)?;
    let built = match page.split('/').collect::<Vec<_>>()[..] {
        ["bitbucket.org", workspace, repo, "pull-requests", "new"] if plain(workspace) && plain(repo) => {
            let source = branch(query.strip_prefix("source=").ok_or_else(invalid)?)?;
            format!("https://bitbucket.org/{workspace}/{repo}/pull-requests/new?source={source}")
        }
        ["dev.azure.com", org, project, "_git", repo, "pullrequestcreate"] if organization(org) => {
            let (source, target) = query
                .strip_prefix("sourceRef=")
                .and_then(|rest| rest.split_once("&targetRef="))
                .ok_or_else(invalid)?;
            let (project, repo, source, target) = (named(project)?, named(repo)?, branch(source)?, branch(target)?);
            format!("https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequestcreate?sourceRef={source}&targetRef={target}")
        }
        _ => return Err(invalid()),
    };
    if built == url {
        Ok(url)
    } else {
        Err(invalid())
    }
}

/// Percent-encoded down to the characters an address never needs to escape.
pub(crate) fn encoded(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' | b'-' | b'.' | b'_' | b'~' => char::from(b).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Opens that page in the person's browser. They create the pull request there; Vix Code never hears of it.
#[tauri::command]
pub async fn open_new_pull_request(url: String) -> Result<(), Failure> {
    open_new_with(&url, system_open).await
}

async fn open_new_with(url: &str, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(new_pull_request_url(url)?).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// The web app's page for a request (the connector links the same page: `supabase/functions/_shared/mcp/tools.ts`).
/// Rust builds the whole address from this fixed origin and path and the id; the page gives only the id.
const WEB_WORK_PAGE: &str = "https://vixentio.ai/app/work/";

fn work_web_address(work: Uuid) -> String {
    format!("{WEB_WORK_PAGE}{}", work.hyphenated())
}

/// Opens a request on vixentio.ai, where its team review is asked for and decided. Takes only the work's id.
#[tauri::command]
pub async fn open_work_on_web(work: Uuid) -> Result<(), Failure> {
    open_work_with(work, system_open).await
}

async fn open_work_with(work: Uuid, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(&work_web_address(work)).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// The website's sign-in page, where Forgot password? sends the reset email. Vix Code has no reset of its own.
const PASSWORD_RESET_PAGE: &str = "https://vixentio.ai/app/signin";

/// Opens the website's sign-in page to reset a password. A fixed address: the webview gives nothing.
#[tauri::command]
pub async fn account_open_password_reset() -> Result<(), Failure> {
    open_password_reset_with(system_open).await
}

async fn open_password_reset_with(launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(PASSWORD_RESET_PAGE).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// The website's account page, where an account is deleted. A fixed address: the webview gives nothing.
const ACCOUNT_PAGE: &str = "https://vixentio.ai/app/settings/account";

/// Opens the website's account page, from Settings › Account.
#[tauri::command]
pub async fn account_open_web() -> Result<(), Failure> {
    if system_open(ACCOUNT_PAGE).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// The website's plans page. A fixed address: the webview gives nothing.
const PLANS_PAGE: &str = "https://vixentio.ai/pricing";

/// Opens the plans page, from the line that says what the Free plan holds.
#[tauri::command]
pub async fn open_plans() -> Result<(), Failure> {
    if system_open(PLANS_PAGE).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

pub(crate) async fn system_open(link: &str) -> bool {
    // Call only with a checked pull request URL or new pull request page, Rust's own vixentio.ai request address, password reset, account or plans page, Stripe's API keys page, a
    // Rust-generated preview URL, a mail draft built from checked fields (bot_chat.rs), a checked connector or Google authorization URL, or a web address the person clicked in
    // a terminal that printed it. The webview has no shell or general opener permission.
    #[cfg(target_os = "macos")]
    let mut opener = tokio::process::Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut opener = {
        let mut command = tokio::process::Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut opener = tokio::process::Command::new("xdg-open");
    // The opener may repeat the URL in diagnostics. Keep tickets out of the app's output even on failure.
    opener.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    opener.arg(link).status().await.is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_publication_requires_the_same_follow_up_and_finished_checks() {
        let url = "https://github.com/acme/web/pull/4";
        let expected = RoundTarget {
            url: url.into(),
            head: "a".repeat(40),
        };
        let setup = json!({"pullRequest":{"url":url,"number":4},"branch":"feature","gitHubStatus":"ready",
            "files":[{"path":"one"}],"requiredChecks":["unit"]});
        let page = json!({"number":4,"url":url,"state":"open","head":"feature","headSha":expected.head,
            "mergeable":"mergeable","mergeState":"clean","review":"approved","checksUnknown":false,
            "checks":[{"name":"unit","result":"passing"}]});
        assert!(round_allowed(&expected, &setup, &page).is_ok());
        for (field, value) in [
            ("pullRequest", Value::Null),
            ("pullRequest", json!({"url":url,"number":5})),
            ("branch", json!("other")),
            ("blocker", json!("signed_out")),
            ("files", json!([])),
            ("gitHubStatus", json!("unknown")),
        ] {
            let mut other = setup.clone();
            other[field] = value;
            assert!(round_allowed(&expected, &other, &page).is_err(), "{field}");
        }
        for (field, value) in [
            ("url", json!("https://github.com/acme/other/pull/4")),
            ("headSha", json!("b".repeat(40))),
            ("state", json!("closed")),
            ("mergeable", json!("conflicting")),
            ("mergeState", json!("dirty")),
            ("checksUnknown", json!(true)),
            ("checks", Value::Null),
            (
                "checks",
                json!([{"name":"unit","result":"failing"},{"name":"lint","result":"running"}]),
            ),
        ] {
            let mut other = page.clone();
            other[field] = value;
            assert!(round_allowed(&expected, &setup, &other).is_err(), "{field}");
        }
        // What the round is there to fix never stops it.
        for (field, value) in [
            ("checks", json!([{"name":"unit","result":"failing"}])),
            ("mergeState", json!("blocked")),
            ("mergeState", json!("behind")),
            ("review", json!("required")),
            ("review", json!("changesRequested")),
            ("state", json!("draft")),
        ] {
            let mut other = page.clone();
            other[field] = value;
            assert!(round_allowed(&expected, &setup, &other).is_ok(), "{field}");
        }
    }

    #[test]
    fn a_round_that_brings_the_base_in_publishes_on_a_conflicting_pull_request_once_no_marker_is_left() {
        let url = "https://github.com/acme/web/pull/4";
        let expected = RoundTarget {
            url: url.into(),
            head: "a".repeat(40),
        };
        let page = json!({"number":4,"url":url,"state":"open","head":"feature","headSha":expected.head,
            "mergeable":"conflicting","mergeState":"dirty","review":"approved","checksUnknown":false,"checks":[]});
        let setup = |merge: Value, files: Value| {
            json!({"pullRequest":{"url":url,"number":4},"branch":"feature","gitHubStatus":"ready",
                "files":files,"requiredChecks":[],"merge":merge})
        };
        let merge = |conflicts: Value| json!({"branch":"main","commit":"b".repeat(40),"conflicts":conflicts});
        assert!(round_allowed(&expected, &setup(merge(json!([])), json!([{"path":"one"}])), &page).is_ok());
        // Only behind: the merge is the whole commit.
        assert!(round_allowed(&expected, &setup(merge(json!([])), json!([])), &page).is_ok());
        for (merge, files) in [
            (Value::Null, json!([{"path":"one"}])),
            (merge(json!(["one"])), json!([{"path":"one"}])),
            (merge(Value::Null), json!([{"path":"one"}])),
        ] {
            assert_eq!(
                round_allowed(&expected, &setup(merge, files), &page).unwrap_err().reason,
                "roundBlocked"
            );
        }
        // Someone else's push still stops it.
        let mut moved = page.clone();
        moved["headSha"] = json!("c".repeat(40));
        assert_eq!(
            round_allowed(&expected, &setup(merge(json!([])), json!([])), &moved)
                .unwrap_err()
                .reason,
            "headChanged"
        );
    }

    #[tokio::test]
    async fn only_the_two_sites_own_new_pull_request_pages_open_and_only_as_the_engine_builds_them() {
        let bitbucket = "https://bitbucket.org/acme/web.shop/pull-requests/new?source=vixentio%2Ffix-1a2b";
        let azure = "https://dev.azure.com/acme/Web%20Shop/_git/web/pullrequestcreate?sourceRef=vixentio%2Ffix-1a2b&targetRef=release%2F2";
        for good in [
            bitbucket,
            azure,
            "https://bitbucket.org/acme/web/pull-requests/new?source=a%26b%3Dc%23d%25%C3%A9",
            "https://dev.azure.com/acme/M%C3%BC%C5%9Fteri/_git/web.git/pullrequestcreate?sourceRef=a&targetRef=main",
        ] {
            let mut opened = None;
            open_new_with(good, async |link: &str| {
                opened = Some(link.to_string());
                true
            })
            .await
            .unwrap();
            assert_eq!(opened.as_deref(), Some(good));
        }
        for bad in [
            "http://bitbucket.org/acme/web/pull-requests/new?source=a",
            "https://bitbucket.org:443/acme/web/pull-requests/new?source=a",
            "https://ada:token@bitbucket.org/acme/web/pull-requests/new?source=a",
            "https://bitbucket.org@evil.test/acme/web/pull-requests/new?source=a",
            "https://evil.test/acme/web/pull-requests/new?source=a",
            "https://Bitbucket.org/acme/web/pull-requests/new?source=a",
            "https://bitbucket.org/acme/../pull-requests/new?source=a",
            "https://bitbucket.org/acme/web/pull-requests/7?source=a",
            "https://bitbucket.org/acme/web/pull-requests/new",
            "https://bitbucket.org/acme/web/pull-requests/new?source=",
            "https://bitbucket.org/acme/web/pull-requests/new?source=a/b",
            "https://bitbucket.org/acme/web/pull-requests/new?source=a%2fb",
            "https://bitbucket.org/acme/web/pull-requests/new?source=%61",
            "https://bitbucket.org/acme/web/pull-requests/new?source=a&dest=main",
            "https://bitbucket.org/acme/web/pull-requests/new?source=a#x",
            "https://bitbucket.org/acme/web/pull-requests/new?source=a%20b",
            "https://bitbucket.org/acme/web/pull-requests/new?source=a%0Ab",
            "https://bitbucket.org/acme/web/pull-requests/new?source=%FF",
            "https://dev.azure.com/acme/web/_git/web/pullrequestcreate?sourceRef=a",
            "https://dev.azure.com/acme/web/_git/web/pullrequestcreate?sourceRef=a&targetRef=b&x=1",
            "https://dev.azure.com/acme/a%2Fb/_git/web/pullrequestcreate?sourceRef=a&targetRef=b",
            "https://dev.azure.com/acme/_web/_git/web/pullrequestcreate?sourceRef=a&targetRef=b",
            "https://dev.azure.com/ac.me/web/_git/web/pullrequestcreate?sourceRef=a&targetRef=b",
            "https://acme.visualstudio.com/web/_git/web/pullrequestcreate?sourceRef=a&targetRef=b",
            "",
        ] {
            let failure = open_new_with(bad, async |_: &str| panic!("nothing opens")).await.unwrap_err();
            assert_eq!(failure.reason, "invalidInput", "{bad}");
        }
        assert_eq!(
            open_new_with(bitbucket, async |_: &str| false).await.unwrap_err().reason,
            "browserUnavailable"
        );
    }

    #[tokio::test]
    async fn forgot_password_opens_only_the_websites_own_sign_in_page() {
        let opened = std::sync::Mutex::new(Vec::new());
        open_password_reset_with(async |link: &str| {
            opened.lock().unwrap().push(link.to_string());
            true
        })
        .await
        .unwrap();
        assert_eq!(*opened.lock().unwrap(), vec!["https://vixentio.ai/app/signin".to_string()]);
        let failure = open_password_reset_with(async |_: &str| false).await.unwrap_err();
        assert_eq!(failure.reason, "browserUnavailable");
    }

    #[test]
    fn publication_limits_title_and_body_and_preserves_formatting() {
        assert_eq!(
            publish_params(" Fix ", "a\n\n  b", true, None, None).unwrap(),
            json!({"title":"Fix","body":"a\n\n  b","draft":true})
        );
        assert!(publish_params(&"x".repeat(256), "", false, None, None).is_ok());
        assert!(publish_params("Fix", &"a".repeat(20_000), false, None, None).is_ok());
        for invalid in [" ", &"x".repeat(257), "x\nsecond", "x\0", "x\r", "x\u{2028}"] {
            assert!(publish_params(invalid, "", false, None, None).is_err());
        }
        for invalid in ["a\0", &"x".repeat(20_001)] {
            assert!(publish_params("Fix", invalid, false, None, None).is_err());
            assert!(publish_params("Fix", "", false, None, Some(invalid)).is_err());
        }
        // What a follow-up round did goes along only when there is one.
        let note = publish_params("Fix", "", false, None, Some("Says Hey.")).unwrap();
        assert_eq!(note["note"], "Says Hey.");
    }

    #[test]
    fn the_branch_a_pull_request_goes_into_is_a_plain_branch_name_and_is_sent_only_when_chosen() {
        for good in ["main", "feature/stack-2", "release-1.4", "ü/ünïcode", "a+b_c", &"x".repeat(244)] {
            assert_eq!(
                publish_params("Fix", "", false, Some(good), None).unwrap(),
                json!({"title":"Fix","body":"","draft":false,"base":good}),
                "{good}"
            );
        }
        for bad in [
            "",
            "-main",
            "HEAD",
            "@",
            "a..b",
            "a@{1}",
            "a b",
            "a\tb",
            "a\nb",
            "a\0",
            "a~1",
            "a^",
            "a:b",
            "a?",
            "a*",
            "a[b",
            "a\\b",
            "a/",
            "/a",
            "a//b",
            ".a",
            "a/.b",
            "a.lock",
            "a/b.lock/c",
            "a.",
            "a\u{200B}b",
            "a\u{202E}b",
            "a\u{7F}",
            &"x".repeat(245),
        ] {
            let failure = publish_params("Fix", "", false, Some(bad), None).unwrap_err();
            assert_eq!(
                (failure.reason.as_str(), failure.message.as_str()),
                ("invalidInput", "Choose where the pull request goes."),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_chosen_branch_goes_only_to_an_engine_that_takes_it() {
        let without = publish_params("Fix", "", false, None, None).unwrap();
        let with = publish_params("Fix", "", false, Some("main"), None).unwrap();
        for available in [Availability::Available, Availability::Platform, Availability::Engine] {
            assert_eq!(base_allowed(&without, available), Ok(()));
        }
        assert_eq!(base_allowed(&with, Availability::Available), Ok(()));
        assert_eq!(
            base_allowed(&with, Availability::Engine).unwrap_err(),
            Failure::new("protocolMismatch", "Update the engine to choose where the pull request goes.")
        );
        assert_eq!(base_allowed(&with, Availability::Platform).unwrap_err().reason, "notOnWindows");
    }

    #[tokio::test]
    async fn a_request_opens_on_the_web_at_the_fixed_address_built_from_its_id_alone() {
        let work = Uuid::parse_str("0F9E8D7C-6B5A-4C3D-8E2F-1A0B9C8D7E6F").unwrap();
        let address = "https://vixentio.ai/app/work/0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
        assert_eq!(work_web_address(work), address);
        open_work_with(work, async |link| link == address).await.unwrap();
        assert_eq!(
            open_work_with(work, async |_| false).await.unwrap_err().reason,
            "browserUnavailable"
        );
        // The page can name nothing but an id: anything else fails to become one before Rust builds an address.
        for bad in [
            json!("https://evil.test/app/work/0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f"),
            json!("0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f?next=evil"),
            json!("../../settings"),
            json!(""),
            json!(42),
            json!({"work": "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f"}),
        ] {
            assert!(serde_json::from_value::<Uuid>(bad.clone()).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn the_browser_can_only_open_canonical_github_pull_request_links() {
        let good = "https://github.com/acme-org/desktop.v1_ui/pull/42";
        open_with(good, async |link| link == good).await.unwrap();
        assert_eq!(open_with(good, async |_| false).await.unwrap_err().reason, "browserUnavailable");
        for bad in [
            "http://github.com/a/b/pull/1",
            "https://github.com.example.test/a/b/pull/1",
            "https://github.com@evil.test/a/b/pull/1",
            "https://name@github.com/a/b/pull/1",
            "https://github.com:443/a/b/pull/1",
            "https://github.com/a/b/pull/1?next=evil",
            "https://github.com/a/b/pull/1/extra",
            "https://github.com/a/b/pull/1\n",
            "https://github.com/a/b/pull/0",
            "https://github.com/a/b/pull/-2",
            "https://github.com/a/b/issues/1",
            "https://github.com/a/../pull/1",
            "https://github.com/a/%2fb/pull/1",
            "https://github.com/a/b\\x/pull/1",
            "file:///tmp/x",
        ] {
            assert_eq!(
                open_with(bad, async |_| panic!("invalid link reached the opener"))
                    .await
                    .unwrap_err()
                    .reason,
                "invalidInput",
                "{bad}"
            );
        }
    }
}
