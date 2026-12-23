//! What GitHub says was deployed from a pull request's newest commit (gap 6.18), read with the person's own `gh`, and
//! opening one in the built-in browser.
//!
//! One fixed GraphQL query through `pull_status::run_with`; its only variables are the checked pull request's. Any host
//! can be named: a deployment's address is written by whatever deployed it, so it's content. It must be a plain https
//! address of a public name, the window gets only its host to show, and Rust keeps the address: the window opens a
//! deployment by its number, only from what was read for that pull request. It opens as any page in the browser does
//! (`browser.rs`), in the request's lane when there is one, else in a window that belongs to no lane.
use crate::{
    browser,
    commands::AppState,
    failure::Failure,
    forge,
    pull_request::{gh_run, graph_repo, is_sha, target, when, words, Target},
    pull_status::{gh, unavailable, Output, Run},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tauri::{AppHandle, State};
use tokio::process::Command;
use url::{Host, Url};
use uuid::Uuid;

const QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){\
pullRequest(number:$number){commits(last:1){nodes{commit{oid \
deployments(first:50,orderBy:{field:CREATED_AT,direction:DESC}){nodes{databaseId environment state createdAt \
latestStatus{state environmentUrl createdAt}}}}}}}}}";

const BYTES: usize = 1024 * 1024;
/// Environments shown, each with its newest deployment.
const SHOWN: usize = 12;
const ENVIRONMENT_CHARS: usize = 100;
const ADDRESS_BYTES: usize = 2048;
/// Pull requests whose addresses are remembered for Open.
const REMEMBERED: usize = 40;

/// The owner of deployments opened from a page with no lane here: never a lane's id, so no agent's tool can name it.
static NO_LANE: LazyLock<Uuid> = LazyLock::new(Uuid::new_v4);
/// The addresses last read, by pull request and deployment.
static ADDRESSES: LazyLock<Mutex<HashMap<String, HashMap<u64, Url>>>> = LazyLock::new(Mutex::default);

fn args(t: &Target) -> Vec<String> {
    vec![
        "api".into(),
        "graphql".into(),
        format!("--raw-field=query={QUERY}"),
        format!("--raw-field=owner={}", t.owner),
        format!("--raw-field=name={}", t.name),
        format!("--field=number={}", t.number),
    ]
}

/// A deployment's address, when it's one to open: https on its usual port, no user or password, a public host name.
fn address(value: &Value) -> Option<Url> {
    let text = value.as_str()?;
    if text.len() > ADDRESS_BYTES || text.contains(char::is_whitespace) || text.contains(char::is_control) {
        return None;
    }
    let url = Url::parse(text).ok()?;
    let Some(Host::Domain(host)) = url.host() else { return None };
    let host = host.trim_end_matches('.');
    let local = ["localhost", "local", "internal", "home.arpa"]
        .iter()
        .any(|name| host == *name || host.ends_with(&format!(".{name}")));
    let fine = url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && host.contains('.')
        && !local;
    fine.then_some(url)
}

fn state(node: &Value) -> &'static str {
    match node["latestStatus"]["state"].as_str().or(node["state"].as_str()) {
        Some("SUCCESS" | "ACTIVE") => "ready",
        Some("IN_PROGRESS") => "deploying",
        Some("QUEUED" | "PENDING" | "WAITING") => "waiting",
        Some("FAILURE" | "ERROR") => "failed",
        Some("INACTIVE" | "ABANDONED" | "DESTROYED") => "inactive",
        _ => "unknown",
    }
}

/// What the window shows, and the addresses kept here: each environment's newest deployment of the newest commit.
fn parse(bytes: &[u8]) -> Result<(Value, HashMap<u64, Url>), Failure> {
    let repo = graph_repo(bytes)?;
    let commit = &repo["pullRequest"]["commits"]["nodes"][0]["commit"];
    let sha = commit["oid"].as_str().filter(|sha| is_sha(sha)).ok_or_else(unavailable)?;
    let nodes = commit["deployments"]["nodes"].as_array().ok_or_else(unavailable)?;
    let (mut shown, mut addresses, mut seen) = (Vec::new(), HashMap::new(), Vec::new());
    for node in nodes {
        let Some(id) = node["databaseId"].as_u64() else { continue };
        let name = words(&node["environment"], ENVIRONMENT_CHARS);
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if seen.contains(&name) {
            continue;
        }
        if shown.len() == SHOWN {
            break;
        }
        let state = state(node);
        let url = address(&node["latestStatus"]["environmentUrl"]);
        let host = url.as_ref().and_then(Url::host_str).map(String::from);
        let at = when(&node["latestStatus"]["createdAt"]).or_else(|| when(&node["createdAt"]));
        shown.push(json!({ "id": id, "environment": name, "state": state, "host": host, "at": at }));
        if let Some(url) = url {
            addresses.insert(id, url);
        }
        seen.push(name);
    }
    Ok((json!({ "sha": sha, "deployments": shown }), addresses))
}

async fn read(program: impl Fn() -> Result<Command, Failure>, t: &Target) -> Result<(Value, HashMap<u64, Url>), Failure> {
    let how = Run {
        output: Output::Bounded(BYTES),
        seconds: 20,
        failed: unavailable,
    };
    parse(&gh_run(&program, &t.host, args(t), how).await?.0)
}

fn remember(all: &mut HashMap<String, HashMap<u64, Url>>, url: &str, addresses: HashMap<u64, Url>) {
    if all.len() >= REMEMBERED && !all.contains_key(url) {
        all.clear();
    }
    all.insert(url.to_string(), addresses);
}

/// The deployments of the pull request's newest commit: environment, state, host and when. Never an address.
#[tauri::command]
pub async fn pull_request_deployments(state: State<'_, AppState>, url: String) -> Result<Value, Failure> {
    forge::admit(&state, &url).await;
    let t = target(&url)?;
    let (shown, addresses) = read(gh, &t).await?;
    remember(&mut ADDRESSES.lock().unwrap(), &t.url, addresses);
    Ok(shown)
}

/// Opens one of the deployments last read, in the lane's browser or in a window of its own.
#[tauri::command]
pub async fn pull_request_open_deployment(app: AppHandle, url: String, deployment: u64, thread: Option<Uuid>) -> Result<(), Failure> {
    let t = target(&url)?;
    let known = ADDRESSES.lock().unwrap().get(&t.url).and_then(|all| all.get(&deployment)).cloned();
    let address = known.ok_or_else(|| Failure::invalid("That deployment isn’t listed any more. Read the pull request again."))?;
    browser::show_page(&app, thread.unwrap_or(*NO_LANE), address, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: u64, environment: &str, state: &str, url: &str) -> Value {
        json!({ "databaseId": id, "environment": environment, "state": "ACTIVE", "createdAt": "2026-12-21T10:00:00Z",
            "latestStatus": { "state": state, "environmentUrl": url, "createdAt": "2026-12-21T10:02:00Z" } })
    }

    fn graph(nodes: Value) -> Vec<u8> {
        json!({ "data": { "repository": { "pullRequest": { "commits": { "nodes": [{ "commit": { "oid": "a".repeat(40), "deployments": { "nodes": nodes } } }] } } } } })
            .to_string()
            .into_bytes()
    }

    #[test]
    fn the_query_is_fixed_and_names_only_the_checked_pull_request() {
        let t = target("https://github.com/acme/web/pull/128").unwrap();
        let args = args(&t);
        assert_eq!(args[..2], ["api", "graphql"]);
        assert_eq!(args[2], format!("--raw-field=query={QUERY}"));
        assert_eq!(args[3..], ["--raw-field=owner=acme", "--raw-field=name=web", "--field=number=128"]);
        assert!(!QUERY.contains("mutation"));
    }

    #[test]
    fn each_environments_newest_deployment_is_shown_by_host_and_never_by_address() {
        let (shown, addresses) = parse(&graph(json!([
            node(9, "Preview", "SUCCESS", "https://web-git-refunds.acme.example/?token=1"),
            node(8, "Preview", "SUCCESS", "https://older.acme.example"),
            node(7, "Docs\npreview", "IN_PROGRESS", ""),
            node(6, "Storybook", "FAILURE", "http://plain.acme.example"),
            node(5, "Staging", "INACTIVE", "https://staging.acme.example"),
            { "environment": "No number" },
        ])))
        .unwrap();
        assert_eq!(shown["sha"], "a".repeat(40));
        let rows = shown["deployments"].as_array().unwrap();
        let row = |i: usize| {
            (
                rows[i]["id"].as_u64().unwrap(),
                rows[i]["environment"].as_str().unwrap(),
                rows[i]["state"].as_str().unwrap(),
                rows[i]["host"].as_str(),
            )
        };
        assert_eq!(rows.len(), 4);
        assert_eq!(row(0), (9, "Preview", "ready", Some("web-git-refunds.acme.example")));
        assert_eq!(row(1), (7, "Docs preview", "deploying", None));
        assert_eq!(row(2), (6, "Storybook", "failed", None));
        assert_eq!(row(3), (5, "Staging", "inactive", Some("staging.acme.example")));
        assert!(!shown.to_string().contains("token"));
        assert_eq!(addresses[&9].as_str(), "https://web-git-refunds.acme.example/?token=1");
        assert_eq!(addresses.len(), 2);
        let many: Vec<Value> = (1..=40)
            .map(|n| node(n, &format!("e{n}"), "SUCCESS", "https://a.example"))
            .collect();
        assert_eq!(
            parse(&graph(json!(many))).unwrap().0["deployments"].as_array().unwrap().len(),
            SHOWN
        );
        assert_eq!(parse(&graph(json!([]))).unwrap().0["deployments"], json!([]));
        assert!(parse(b"{}").is_err());
        assert!(parse(&graph(Value::Null)).is_err());
    }

    #[test]
    fn only_a_plain_https_address_of_a_public_name_opens() {
        for good in [
            "https://web.acme.example",
            "https://web.acme.example/a?b=c#d",
            "https://xn--bcher-kva.example/",
        ] {
            assert!(address(&json!(good)).is_some(), "{good}");
        }
        // A look-alike name is shown as what it really is.
        assert_eq!(
            address(&json!("https://аpple.example")).unwrap().host_str(),
            Some("xn--pple-43d.example")
        );
        for bad in [
            "",
            "web.acme.example",
            "http://web.acme.example",
            "https://user@web.acme.example",
            "https://u:p@web.acme.example",
            "https://web.acme.example:8443",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://192.168.1.1/",
            "https://localhost/",
            "https://a.localhost/",
            "https://printer.local/",
            "https://db.internal./",
            "https://router/",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://web.acme.example/a b",
        ] {
            assert!(address(&json!(bad)).is_none(), "{bad}");
        }
        assert!(address(&json!(format!("https://a.example/{}", "x".repeat(ADDRESS_BYTES)))).is_none());
        assert!(address(&Value::Null).is_none());
    }

    #[test]
    fn only_so_many_pull_requests_are_remembered() {
        let mut all = HashMap::new();
        for n in 0..REMEMBERED + 5 {
            remember(&mut all, &format!("https://github.com/acme/web/pull/{n}"), HashMap::new());
        }
        assert!(all.len() <= REMEMBERED);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn gh_answers_through_the_shared_runner() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vix-deployments-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let answer = graph(json!([node(9, "Preview", "SUCCESS", "https://a.example")]));
        std::fs::write(dir.join("answer.json"), answer).unwrap();
        let path = dir.join("gh");
        let script = format!(
            "#!/bin/sh\n[ \"$GH_PROMPT_DISABLED\" = 1 ] && [ \"$1 $2 $6\" = 'api graphql --field=number=128' ] || exit 9\ncat '{}'\n",
            dir.join("answer.json").display()
        );
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        let t = target("https://github.com/acme/web/pull/128").unwrap();
        let (shown, _) = read(|| Ok(Command::new(&path)), &t).await.unwrap();
        assert_eq!(shown["deployments"][0]["host"], "a.example");
        let _ = std::fs::remove_dir_all(dir);
    }
}
