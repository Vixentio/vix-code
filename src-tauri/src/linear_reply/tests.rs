use super::*;
use crate::{
    auth::{AuthClient, MemoryVault},
    testing::{http_server_with, Recorded, Reply, Server},
};

fn at() -> IssueAt {
    IssueAt {
        workspace: "acme".into(),
        key: "ENG-12".into(),
    }
}

fn seen(state: &str) -> Value {
    json!({ "state": state, "url": "https://linear.app/acme/issue/ENG-12", "title": "Refunds fail", "open": true })
}

async fn signed_in(url: &str) -> (Backend, Account) {
    let backend = Backend::validated(url, "sb_publishable_test").unwrap();
    let account = Account::new(
        AuthClient::new(reqwest::Client::new(), backend.clone()),
        Box::new(MemoryVault::default()),
    );
    account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
    (backend, account)
}

async fn stand_in(reply: impl Fn(&Value) -> Reply + Send + Sync + 'static) -> Server {
    http_server_with(move |request: &Recorded| {
        if request.path.contains("/auth/v1/token") {
            Reply::json(
                200,
                json!({ "access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600, "user": { "id": "u1" } }),
            )
        } else {
            reply(&request.json())
        }
    })
    .await
}

async fn asked(server: &Server) -> Vec<Value> {
    let requests = server.requests().await;
    let ours = requests.into_iter().filter(|r| !r.path.contains("/auth/"));
    ours.map(|r| {
        assert!(r.path.ends_with("/functions/v1/linear-reply"), "{}", r.path);
        r.json()
    })
    .collect()
}

#[test]
fn neither_the_page_nor_the_engine_can_name_the_function() {
    for action in backend::LINEAR_REPLY_ACTIONS {
        assert!(!backend::allowed("linear-reply", action), "{action}");
        assert!(!backend::allowed_for_host("linear-reply", action), "{action}");
        assert_eq!(
            backend::prepare("linear-reply", json!({ "action": action })).unwrap_err().reason,
            "notAllowed"
        );
        assert!(!backend::CONNECTORS_ACTIONS.contains(action) || ["connect", "complete", "disconnect"].contains(action));
    }
}

#[test]
fn the_issue_is_the_saved_requests_own() {
    let dir = std::env::temp_dir().join(format!("vix-linear-reply-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
    let saved = json!({ "version": 1, "requests": [
        { "id": one.to_string(), "issue": { "source": "linear", "key": "ENG-12", "workspace": "acme", "title": "Refunds fail" } },
        { "id": two.to_string(), "issue": { "source": "github", "number": 3, "repo": "acme/web", "title": "x" } },
    ] });
    std::fs::write(dir.join("requests.json"), saved.to_string()).unwrap();
    let requests = Requests::new(dir.join("requests.json"));
    let found = IssueAt::of(requests.issue_of(one)).unwrap();
    assert_eq!(found, at());
    assert_eq!(found.url(), "https://linear.app/acme/issue/ENG-12");
    assert_eq!(IssueAt::of(requests.issue_of(two)).unwrap_err().reason, "issueUnknown");
    assert_eq!(IssueAt::of(requests.issue_of(Uuid::new_v4())).unwrap_err().reason, "issueUnknown");
    std::fs::remove_dir_all(dir).unwrap();
    for (workspace, key) in [
        ("", "ENG-12"),
        ("acme/../x", "ENG-12"),
        ("Acme", "ENG-12"),
        ("acme", "eng-12"),
        ("acme", "ENG-0"),
        ("acme", "ENG-12/x"),
        ("acme", "ENG"),
    ] {
        let issue = json!({ "source": "linear", "workspace": workspace, "key": key });
        assert_eq!(IssueAt::of(Some(issue)).unwrap_err().reason, "issueUnknown", "{workspace} {key}");
    }
}

#[tokio::test]
async fn a_press_sends_the_words_shown_once_and_reads_back_what_linear_said() {
    let server = stand_in(|_| Reply::json(200, seen("sent"))).await;
    let (backend, account) = signed_in(&server.url).await;
    let (http, press) = (reqwest::Client::new(), Uuid::new_v4());
    let now = comment(&http, &backend, &account, &at(), press, " Done.\r\nSee #7 ").await.unwrap();
    assert_eq!((now.posted, now.open, now.title.as_str()), (Some(true), true, "Refunds fail"));
    assert_eq!(
        asked(&server).await,
        [json!({ "action": "comment", "id": press.to_string(), "workspace": "acme", "key": "ENG-12", "text": "Done.\nSee #7" })]
    );
    // Words with a key, or none, never leave this computer.
    let key = format!("The key is ghp_{}", "a1B2".repeat(9));
    assert_eq!(
        comment(&http, &backend, &account, &at(), press, &key).await.unwrap_err().reason,
        "holdsSecret"
    );
    assert_eq!(
        comment(&http, &backend, &account, &at(), press, " \n").await.unwrap_err().reason,
        "invalidInput"
    );
    assert_eq!(asked(&server).await.len(), 1);
}

#[tokio::test]
async fn an_answer_that_doesnt_say_is_unclear_and_a_refusal_is_plain() {
    for (status, answer, reason) in [
        (200, seen("unsure"), "issueUnsure"),
        (200, json!({ "ok": true }), "issueUnsure"),
        (200, seen("not_sent"), "notPosted"),
        (500, json!({ "error": "server_error" }), "issueUnsure"),
        (504, json!({}), "issueUnsure"),
        (409, json!({ "error": "issue_elsewhere", "message": "token xyz" }), "issueElsewhere"),
        (409, json!({ "error": "wrong_rights" }), "wrongRights"),
        (503, json!({ "error": "not_available" }), "notAvailable"),
        (429, json!({ "error": "rate_limited" }), "rateLimited"),
        // A server without the function.
        (404, json!({ "code": "NOT_FOUND" }), "notAvailable"),
    ] {
        let shown = answer.clone();
        let server = stand_in(move |_| Reply::json(status, answer.clone())).await;
        let (backend, account) = signed_in(&server.url).await;
        let failure = comment(&reqwest::Client::new(), &backend, &account, &at(), Uuid::new_v4(), "Done.")
            .await
            .unwrap_err();
        assert_eq!(failure.reason, reason, "{status} {shown}");
        assert!(!failure.message.contains("xyz"));
        assert_eq!(asked(&server).await.len(), 1, "never asked twice");
    }
    // An answer about another issue isn't this one's.
    let elsewhere = json!({ "url": "https://linear.app/acme/issue/ENG-13", "title": "x", "open": true });
    let server = stand_in(move |_| Reply::json(200, elsewhere.clone())).await;
    let (backend, account) = signed_in(&server.url).await;
    assert_eq!(
        issue(&reqwest::Client::new(), &backend, &account, &at()).await.unwrap_err().reason,
        "server"
    );
}

#[tokio::test]
async fn it_is_off_on_a_server_that_doesnt_have_it() {
    for (status, answer, expected) in [
        (200, json!({ "state": "ready" }), Ok(Access::Ready)),
        (200, json!({ "state": "connect" }), Ok(Access::Connect)),
        (404, json!({ "code": "NOT_FOUND" }), Ok(Access::Off)),
        (200, json!({ "state": "newer" }), Err("server")),
        (500, json!({}), Err("server")),
    ] {
        let server = stand_in(move |_| Reply::json(status, answer.clone())).await;
        let (backend, account) = signed_in(&server.url).await;
        let found = access(&reqwest::Client::new(), &backend, &account).await;
        assert_eq!(found.map_err(|failure| failure.reason), expected.map_err(String::from));
    }
}

#[tokio::test]
async fn checking_only_reads_and_says_whether_the_comment_is_there() {
    for (state, expected) in [
        ("sent", Ok(Some(true))),
        ("not_sent", Ok(Some(false))),
        ("unsure", Err("issueUnsure")),
        ("x", Err("server")),
    ] {
        let server = stand_in(move |_| Reply::json(200, seen(state))).await;
        let (backend, account) = signed_in(&server.url).await;
        let found = check(&reqwest::Client::new(), &backend, &account, &at(), Uuid::new_v4(), "Done.").await;
        assert_eq!(
            found.map(|now| now.posted).map_err(|failure| failure.reason),
            expected.map_err(String::from),
            "{state}"
        );
        assert_eq!(asked(&server).await[0]["action"], "check");
    }
}

#[tokio::test]
async fn connecting_is_finished_in_fixed_words_and_signed_out_asks_nothing() {
    let server = stand_in(|body| match body["session_uri"].as_str() {
        Some("ok") => Reply::json(200, json!({ "state": "connected" })),
        _ => Reply::json(400, json!({ "error": "someone_elses_connection", "session_uri": "secret-session" })),
    })
    .await;
    let (backend, account) = signed_in(&server.url).await;
    let http = reqwest::Client::new();
    assert_eq!(complete(&http, &backend, &account, "ok").await, json!({ "state": "connected" }));
    let refused = complete(&http, &backend, &account, "secret-session").await;
    assert_eq!(refused["state"], "failed");
    assert!(!refused.to_string().contains("secret-session"));
    let before = asked(&server).await.len();
    let signed_out = Account::new(AuthClient::new(http.clone(), backend.clone()), Box::new(MemoryVault::default()));
    assert_eq!(
        comment(&http, &backend, &signed_out, &at(), Uuid::new_v4(), "Done.")
            .await
            .unwrap_err()
            .reason,
        "notSignedIn"
    );
    assert_eq!(asked(&server).await.len(), before);
}
