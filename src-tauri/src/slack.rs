//! The Slack app (`@Vixentio` in a workspace, the server's `slack-app` function). It isn't a bot's connected Slack
//! account: that one is connectors.rs.
//!
//! - The window reads a team's connection (`state`) and which requests a Slack message started (`playbookList`,
//!   `playbookRunRead`), through `backend_call` in checked forms; the answers are narrowed here to closed shapes. No
//!   Slack token exists in any of them, and Slack people, channels, threads and message text never reach the window.
//! - Connecting, moving and taking off a workspace happen on vixentio.ai: a fixed page of Rust's, built from a team's id.
//! - A request's Slack thread opens from the request's id alone. Rust reads the request's source again, checks each
//!   part, and builds the `https://<workspace>.slack.com` address itself; an address in an answer is never used.
//! - A finished request's result goes to Slack only when the person sends it: the server writes the message and chooses
//!   the place (`resultPreview`), the window shows both, and sending (`resultSend`) names that preview and nothing else.
//!   A text that isn't exactly what a reader would see is refused here, never tidied up.

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::auth::Account;
use crate::backend::{self, bounded_line, state_word, uuid_text};
use crate::commands::AppState;
use crate::config::Backend;
use crate::failure::Failure;

/// The person's own connected apps, where they connect their Slack account.
const OWN_PAGE: &str = "https://vixentio.ai/app/settings/connections";
/// A team's Connections page (`teamSettingsPath`, website `src/editor/router.js`), for the team's id.
const TEAM_PAGE: &str = "https://vixentio.ai/app/settings/teams?view=connections&team=";
/// The most workspaces of one answer, and the most requests of one project's read (the server answers 20).
const MOST_WORKSPACES: usize = 10;
const MOST_REQUESTS: usize = 50;

fn list<'a>(value: Option<&'a Value>, name: &str) -> &'a [Value] {
    value
        .and_then(|v| v.get(name))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn or_null(value: Option<String>) -> Value {
    value.map(Value::from).unwrap_or(Value::Null)
}

/// A Slack id as the server writes one: one of `kinds`, then 2 to 20 capitals and digits.
fn slack_id(value: Option<&Value>, kinds: &str) -> Option<String> {
    let id = value?.as_str()?;
    let rest = id.strip_prefix(|c: char| kinds.contains(c))?;
    ((2..=20).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())).then(|| id.to_string())
}

/// A workspace's subdomain (`acme` of acme.slack.com): one DNS label, in lowercase.
fn workspace_domain(value: Option<&Value>) -> Option<String> {
    let label = value?.as_str()?.to_ascii_lowercase();
    ((1..=63).contains(&label.len())
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
    .then_some(label)
}

/// A message's time (`1734606000.000200`) as a permalink spells it: without its dot.
fn message_digits(value: Option<&Value>) -> Option<String> {
    let (seconds, rest) = value?.as_str()?.split_once('.')?;
    let digits = |text: &str, most: usize| (1..=most).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    (digits(seconds, 12) && digits(rest, 8)).then(|| format!("{seconds}{rest}"))
}

/// What the window may see of `slack-app` › `state` (`private.slack_state`): whether the person connected their own Slack
/// account and in which workspace, that workspace's team, and the asked team's connections with, when the server says,
/// who connected them. Never a Slack person's id.
pub(crate) fn state(answer: &Value) -> Value {
    let slack = answer.get("slack");
    let identity = slack.and_then(|s| s.get("identity")).filter(|i| i.is_object());
    let workspaces: Vec<Value> = list(slack, "workspaces")
        .iter()
        .filter_map(|row| {
            Some(json!({
                "workspace": slack_id(row.get("workspace"), "T")?,
                "share": or_null(uuid_text(row.get("share"))),
                "teamTitle": or_null(bounded_line(row.get("teamTitle"), 200)),
                "canMove": row.get("canMove").and_then(Value::as_bool) == Some(true),
            }))
        })
        .take(MOST_WORKSPACES)
        .collect();
    let connections: Vec<Value> = list(slack.and_then(|s| s.get("team")), "connections")
        .iter()
        .filter_map(|row| {
            Some(json!({
                "workspace": slack_id(row.get("workspace"), "T")?,
                "status": state_word(row.get("status"))?,
                "domain": or_null(workspace_domain(row.get("domain"))),
                "connectedByName": or_null(bounded_line(row.get("connectedByName"), 100)),
            }))
        })
        .take(MOST_WORKSPACES)
        .collect();
    json!({ "slack": {
        // Only a server that says so has no Slack app; an older one says nothing.
        "configured": slack.and_then(|s| s.get("configured")).and_then(Value::as_bool) != Some(false),
        "identity": identity.map(|i| json!({
            "workspace": or_null(slack_id(i.get("workspace"), "T")),
            "domain": or_null(workspace_domain(i.get("domain"))),
        })),
        "workspaces": workspaces,
        "connections": connections,
    } })
}

/// Whether the team's work updates go to a Slack channel (`teamNotifications`). The server never says which channel or
/// its webhook; the person's own email setting isn't passed on.
pub(crate) fn work_updates(answer: &Value) -> Value {
    json!({ "slack": answer.get("slack").and_then(Value::as_bool) == Some(true) })
}

/// A playbook run (`private.playbook_run_json`) a Slack message started, as the window marks its request: the request,
/// who asked (their Vixentio name) and whether Rust can open the thread. None for a run anything else started.
fn origin(run: &Value) -> Option<Value> {
    if run.get("source")?.get("from")?.as_str()? != "slack" {
        return None;
    }
    Some(json!({
        "work": uuid_text(run.get("work"))?,
        "askedBy": or_null(bounded_line(run.get("startedByName"), 100)),
        "thread": thread_address(run).is_some(),
    }))
}

/// `playbookList`: the project's requests that came from Slack, and nothing else of its playbooks or runs.
pub(crate) fn origins(answer: &Value) -> Value {
    json!({ "slack": list(Some(answer), "runs").iter().filter_map(origin).take(MOST_REQUESTS).collect::<Vec<_>>() })
}

/// `playbookRunRead` of one request: its Slack origin, or null.
pub(crate) fn request_origin(answer: &Value) -> Value {
    json!({ "slack": answer.get("run").and_then(origin) })
}

/// The most characters of a message: a title of 200, a summary of 300, a pull request's address and the words between.
const MOST_MESSAGE: usize = 800;

/// One send of a request's result: how it went, when, by whom and to which kind of place.
fn sent(value: Option<&Value>) -> Option<Value> {
    let row = value?;
    Some(json!({
        "state": one_of(row.get("state"), &["sending", "sent", "unsure"])?,
        "at": or_null(bounded_line(row.get("at"), 40)),
        "byName": or_null(bounded_line(row.get("byName"), 100)),
        "place": one_of(row.get("place"), &["thread", "updates"])?,
    }))
}

fn one_of(value: Option<&Value>, words: &[&'static str]) -> Option<&'static str> {
    let word = value?.as_str()?;
    words.iter().copied().find(|known| *known == word)
}

/// The message a reader would see, exactly, or none: nothing hidden or changed between what is shown and what is sent.
fn message(value: Option<&Value>) -> Option<&str> {
    let text = value?.as_str()?;
    let hidden = |c: char| {
        (c.is_control() && c != '\n')
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
    };
    (!text.trim().is_empty() && text.chars().count() <= MOST_MESSAGE && !text.chars().any(hidden)).then_some(text)
}

/// `resultRead`: whether this person may send the result now, and the last send.
fn result(answer: &Value) -> Value {
    let result = answer.get("result");
    json!({
        "available": result.and_then(|r| r.get("available")).and_then(Value::as_bool) == Some(true),
        "last": sent(result.and_then(|r| r.get("last"))),
    })
}

/// `resultPreview`: the exact message, what was left out of it, and where it would go: the request's thread and its
/// workspace, or the team's updates channel (whose name the server doesn't know). Null when it can't be shown exactly.
/// The channel's id stays here.
fn preview(answer: &Value) -> Value {
    let kept = answer.get("preview").and_then(|p| {
        let place = p.get("place");
        Some(json!({
            "id": uuid_text(p.get("id"))?,
            "text": message(p.get("text"))?,
            "leftOut": list(Some(p), "leftOut").iter().filter_map(|part| one_of(Some(part), &["title", "summary"])).take(2).collect::<Vec<_>>(),
            "place": {
                "kind": one_of(place.and_then(|w| w.get("kind")), &["thread", "updates"])?,
                "domain": or_null(workspace_domain(place.and_then(|w| w.get("domain")))),
            },
            "sent": p.get("sent").and_then(Value::as_bool) == Some(true),
        }))
    });
    json!({ "preview": kept })
}

/// What the window may see of a `slack-app` answer, by the action that asked.
pub(crate) fn narrowed(action: &str, answer: &Value) -> Value {
    match action {
        "resultRead" => result(answer),
        "resultSend" => json!({ "last": sent(answer.get("result")) }),
        "resultPreview" => preview(answer),
        _ => state(answer),
    }
}

/// The thread's permalink, only from the run's own checked parts: the workspace's subdomain, a channel and the thread's
/// time (`source.slack`). None when one is missing or isn't exactly such a part.
fn thread_address(run: &Value) -> Option<String> {
    let source = run
        .get("source")
        .filter(|s| s.get("from").and_then(Value::as_str) == Some("slack"))?;
    let slack = source.get("slack")?;
    Some(format!(
        "https://{}.slack.com/archives/{}/p{}",
        workspace_domain(slack.get("domain"))?,
        slack_id(slack.get("channel"), "CDG")?,
        message_digits(slack.get("thread"))?
    ))
}

async fn open_with(link: &str, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(link).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

fn connections_address(team: Option<Uuid>) -> String {
    match team {
        Some(team) => format!("{TEAM_PAGE}{}", team.hyphenated()),
        None => OWN_PAGE.into(),
    }
}

/// Opens a team's Connections page on vixentio.ai, or the person's own without a team. Takes only the team's id.
#[tauri::command]
pub async fn slack_open_connections(team: Option<Uuid>) -> Result<(), Failure> {
    open_with(&connections_address(team), crate::publish::system_open).await
}

/// Opens the Slack thread a request came from. Takes only the request's id.
#[tauri::command]
pub async fn slack_open_thread(state: State<'_, AppState>, work: Uuid) -> Result<(), Failure> {
    let (backend, account) = state.account()?;
    open_thread_with(&state.http, backend, account, work, crate::publish::system_open).await
}

async fn open_thread_with(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    work: Uuid,
    launch: impl AsyncFnOnce(&str) -> bool,
) -> Result<(), Failure> {
    let body = json!({ "action": "playbookRunRead", "work": work.hyphenated().to_string() });
    let answer = backend::call_from_rust(http, backend, account, body).await?;
    // The answer has to be this request's own.
    let link = answer
        .get("run")
        .filter(|run| uuid_text(run.get("work")) == Some(work.hyphenated().to_string()))
        .and_then(thread_address)
        .ok_or_else(|| Failure::new("noThread", "Vixentio doesn't say where this Slack thread is."))?;
    open_with(&link, launch).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{AuthClient, MemoryVault};
    use crate::testing::{http_server, Reply};

    const WORK: &str = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
    const SHARE: &str = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";

    fn run() -> Value {
        json!({
            "id": SHARE, "work": WORK, "workTitle": "Fix the export", "startedBy": SHARE, "startedByName": " Jun\nOrtiz ",
            "source": { "from": "slack", "label": "Slack",
                "slack": { "team": "T0123ABC", "domain": "Acme", "channel": "C0456DEF", "thread": "1734606000.000200" } },
            "steps": [], "approval": null,
        })
    }

    fn with(part: &str, value: Value) -> Value {
        let mut run = run();
        run["source"]["slack"][part] = value;
        run
    }

    #[test]
    fn a_teams_state_passes_without_slack_people_or_anything_unknown() {
        let answer = json!({ "slack": {
            "identity": { "workspace": "T0123ABC", "user": "U777SECRET", "domain": "acme", "linkedAt": "2026-12-01T00:00:00Z" },
            "workspaces": [
                { "workspace": "T0123ABC", "status": "active", "share": SHARE.to_uppercase(), "teamTitle": "Beta\nLabs", "canMove": true, "token": "xoxb-1" },
                { "workspace": "https://evil.test", "status": "active" },
            ],
            "team": { "role": "owner", "connections": [
                { "workspace": "T0123ABC", "status": "active", "token": "xoxb-1" },
                { "workspace": "T0999ZZZ", "status": "suspended", "domain": "other", "connectedByName": "Ada Park" },
                { "workspace": "T0999", "status": "Broken!" },
            ] },
        }, "bot_token": "xoxb-1" });
        let kept = state(&answer);
        assert_eq!(
            kept,
            json!({ "slack": {
                "configured": true,
                "identity": { "workspace": "T0123ABC", "domain": "acme" },
                "workspaces": [{ "workspace": "T0123ABC", "share": SHARE, "teamTitle": "Beta Labs", "canMove": true }],
                "connections": [
                    { "workspace": "T0123ABC", "status": "active", "domain": null, "connectedByName": null },
                    { "workspace": "T0999ZZZ", "status": "suspended", "domain": "other", "connectedByName": "Ada Park" },
                ],
            } })
        );
        for word in ["xoxb", "U777SECRET"] {
            assert!(!kept.to_string().contains(word), "{word}");
        }
        let empty = json!({ "slack": { "configured": true, "identity": null, "workspaces": [], "connections": [] } });
        for odd in [
            json!({}),
            json!({ "slack": null }),
            json!({ "slack": { "identity": "x", "workspaces": {}, "team": [] } }),
        ] {
            assert_eq!(state(&odd), empty);
        }
        assert_eq!(state(&json!({ "slack": { "configured": false } }))["slack"]["configured"], false);
    }

    #[test]
    fn a_result_shows_exactly_what_is_sent_or_nothing_and_never_a_channel() {
        let answer = |text: &str| {
            json!({ "preview": {
                "id": WORK.to_uppercase(), "text": text, "leftOut": ["summary", "secret words"], "sent": false, "expiresAt": "2026-12-22T10:00:00Z",
                "place": { "kind": "thread", "domain": "Acme", "channel": "C0456DEF", "webhook": "https://hooks.slack.com/services/T/B/x" },
            } })
        };
        let text =
            "Needs review: \u{201c}Fix <b> *it*\u{201d}\nIt works \u{1f469}\u{1f3fd}.\nPull request: https://github.com/acme/web/pull/7";
        assert_eq!(
            narrowed("resultPreview", &answer(text)),
            json!({ "preview": { "id": WORK, "text": text, "leftOut": ["summary"], "sent": false, "place": { "kind": "thread", "domain": "acme" } } })
        );
        for hidden in ["", " \n", "a\u{202e}b", "a\u{200b}b", "a\rb", "a\tb", &"a".repeat(801)] {
            assert_eq!(narrowed("resultPreview", &answer(hidden)), json!({ "preview": null }), "{hidden:?}");
        }
        let mut elsewhere = answer(text);
        elsewhere["preview"]["place"]["kind"] = json!("C0999ZZZ");
        assert_eq!(narrowed("resultPreview", &elsewhere), json!({ "preview": null }));

        let last = json!({ "state": "sent", "at": "2026-12-22T10:00:00Z", "byName": "Ada\nPark", "place": "updates", "user": SHARE });
        let kept = json!({ "state": "sent", "at": "2026-12-22T10:00:00Z", "byName": "Ada Park", "place": "updates" });
        assert_eq!(
            narrowed(
                "resultRead",
                &json!({ "result": { "available": true, "reason": null, "last": last } })
            ),
            json!({ "available": true, "last": kept })
        );
        assert_eq!(narrowed("resultSend", &json!({ "result": last })), json!({ "last": kept }));
        for odd in [
            json!({}),
            json!({ "result": { "available": "yes", "reason": "<b>", "last": { "state": "maybe" } } }),
        ] {
            assert_eq!(narrowed("resultRead", &odd), json!({ "available": false, "last": null }));
        }
    }

    #[test]
    fn work_updates_say_only_whether_a_channel_gets_them() {
        let on = json!({ "slack": true, "email": true, "isOwner": true, "url": "https://hooks.slack.com/services/T/B/x" });
        assert_eq!(work_updates(&on), json!({ "slack": true }));
        assert_eq!(work_updates(&json!({ "slack": "yes" })), json!({ "slack": false }));
    }

    #[test]
    fn only_requests_slack_started_are_marked_and_without_slacks_ids_or_words() {
        let mut web = run();
        web["source"] = json!({ "from": "web" });
        let mut nameless = run();
        nameless["source"] = json!({ "from": "slack", "label": "Slack" });
        nameless["startedByName"] = Value::Null;
        let mut lost = run();
        lost["work"] = json!("not an id");
        let kept = origins(&json!({ "runs": [run(), web.clone(), nameless, lost], "playbooks": [{ "template": "secret words" }] }));
        assert_eq!(
            kept,
            json!({ "slack": [
                { "work": WORK, "askedBy": "Jun Ortiz", "thread": true },
                { "work": WORK, "askedBy": null, "thread": false },
            ] })
        );
        assert_eq!(request_origin(&json!({ "run": run() }))["slack"]["work"], WORK);
        assert_eq!(request_origin(&json!({ "run": web })), json!({ "slack": null }));
        assert_eq!(request_origin(&json!({ "run": null })), json!({ "slack": null }));
    }

    #[test]
    fn a_threads_address_is_built_only_from_checked_parts() {
        let address = "https://acme.slack.com/archives/C0456DEF/p1734606000000200";
        assert_eq!(thread_address(&run()).as_deref(), Some(address));
        for (part, bad) in [
            ("domain", json!("evil.test/")),
            ("domain", json!("acme.evil")),
            ("domain", json!("user@evil")),
            ("domain", json!("-acme")),
            ("domain", json!("")),
            ("domain", json!("a".repeat(64))),
            ("domain", json!("acm\u{0435}")),
            ("domain", Value::Null),
            ("channel", json!("C0456DEF/../..")),
            ("channel", json!("c0456def")),
            ("channel", json!("U0456DEF")),
            ("channel", json!("C0456DEF?x=1")),
            ("channel", json!("C")),
            ("channel", json!(7)),
            ("thread", json!("1734606000")),
            ("thread", json!("1734606000.000200#x")),
            ("thread", json!("1734606000.0002.00")),
            ("thread", json!(".000200")),
            ("thread", json!(1734606000.0002)),
        ] {
            assert_eq!(thread_address(&with(part, bad.clone())), None, "{part} {bad}");
        }
        // An address in the answer is never used, and a run from anywhere else has no thread.
        let mut linked = run();
        linked["source"] = json!({ "from": "slack", "url": address, "permalink": address });
        assert_eq!(thread_address(&linked), None);
        let mut other = run();
        other["source"]["from"] = json!("web");
        assert_eq!(thread_address(&other), None);
        // Every address it can build is https on a slack.com workspace.
        let url = reqwest::Url::parse(address).unwrap();
        assert_eq!((url.scheme(), url.host_str()), ("https", Some("acme.slack.com")));
    }

    #[tokio::test]
    async fn the_web_page_is_rusts_and_takes_only_a_teams_id() {
        let team = Uuid::parse_str(&SHARE.to_uppercase()).unwrap();
        let page = connections_address(Some(team));
        assert_eq!(
            page,
            format!("https://vixentio.ai/app/settings/teams?view=connections&team={SHARE}")
        );
        assert_eq!(connections_address(None), "https://vixentio.ai/app/settings/connections");
        open_with(&page, async |link| link == page).await.unwrap();
        assert_eq!(open_with(&page, async |_| false).await.unwrap_err().reason, "browserUnavailable");
        for bad in [json!("https://evil.test"), json!("&next=evil"), json!(4)] {
            assert!(serde_json::from_value::<Option<Uuid>>(bad).is_err());
        }
    }

    async fn opened(run: Value) -> (Result<(), Failure>, Option<String>, Value) {
        let session = json!({ "access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600, "user": { "id": "u1" } });
        let server = http_server(vec![Reply::json(200, session), Reply::json(200, json!({ "run": run }))]).await;
        let backend = Backend::validated(&server.url, "sb_publishable_test").unwrap();
        let account = Account::new(
            AuthClient::new(reqwest::Client::new(), backend.clone()),
            Box::new(MemoryVault::default()),
        );
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        let mut link = None;
        let result = open_thread_with(
            &reqwest::Client::new(),
            &backend,
            &account,
            Uuid::parse_str(WORK).unwrap(),
            async |address| {
                link = Some(address.to_string());
                true
            },
        )
        .await;
        (result, link, server.requests().await[1].json())
    }

    #[tokio::test]
    async fn a_thread_opens_from_the_requests_id_after_rust_reads_its_source_again() {
        let (result, link, sent) = opened(run()).await;
        assert_eq!(result, Ok(()));
        assert_eq!(link.as_deref(), Some("https://acme.slack.com/archives/C0456DEF/p1734606000000200"));
        assert_eq!(sent, json!({ "action": "playbookRunRead", "work": WORK, "protocol": 1 }));
        // Another request's run, a bad part or no run open nothing.
        let mut other = run();
        other["work"] = json!(SHARE);
        for refused in [other, with("domain", json!("evil.test")), Value::Null] {
            let (result, link, _) = opened(refused).await;
            assert_eq!(result.unwrap_err().reason, "noThread");
            assert_eq!(link, None);
        }
    }
}
