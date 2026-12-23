use super::*;
use crate::auth::{AuthClient, MemoryVault, Vault};
use crate::loopback::{MAX_HEAD, MAX_HEADERS};
use crate::testing::{http_server, http_server_with, Reply, Server};
use serde_json::json;
use std::sync::Mutex as StdMutex;
use tokio::io::AsyncReadExt;

const GOOD_CODE: &str = "3f1c2a8e-6b1d-4c9e-9a51-0d2b7e4f8a10";

/// A fake Auth: `/token?grant_type=pkce` answers a session only for `GOOD_CODE` with the verifier whose S256 matches
/// the challenge the browser was sent with, as GoTrue's `PKCE` grant does; `/settings` says Google is on.
async fn fake_auth(challenge: Arc<StdMutex<Option<String>>>) -> Server {
    http_server_with(move |request| {
        if request.path == "/auth/v1/settings" {
            return Reply::json(200, json!({ "external": { "google": true, "email": true } }));
        }
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/auth/v1/token?grant_type=pkce");
        assert_eq!(request.header("apikey").as_deref(), Some("sb_publishable_test"));
        let body = request.json();
        if body["auth_code"] != GOOD_CODE {
            return Reply::json(404, json!({ "error_code": "flow_state_not_found" }));
        }
        let verifier = body["code_verifier"].as_str().unwrap_or("");
        if challenge.lock().unwrap().as_deref() != Some(challenge_for(verifier).as_str()) {
            return Reply::json(400, json!({ "error_code": "bad_code_verifier" }));
        }
        Reply::json(
            200,
            json!({ "access_token": "access-g", "refresh_token": "refresh-g", "expires_in": 3600,
                    "user": { "id": "7d1e6f0a-3b2c-4d5e-8f90-a1b2c3d4e5f6", "email": "ada@example.test" } }),
        )
    })
    .await
}

fn backend(url: &str) -> Backend {
    Backend::validated(url, "sb_publishable_test").unwrap()
}

fn account(url: &str, vault: impl Vault + 'static) -> Account {
    Account::new(AuthClient::new(reqwest::Client::new(), backend(url)), Box::new(vault))
}

/// One raw request to the listener; the whole answer.
async fn send(port: u16, raw: &str) -> String {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    stream.write_all(raw.as_bytes()).await.unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer).await;
    answer
}

fn get(port: u16, target: &str) -> String {
    format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUser-Agent: test\r\n\r\n")
}

fn answers(port: u16) -> bool {
    std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_ok()
}

/// The flow let go of its port. The system may give the same number to another test or program for a moment, so one
/// answer isn't a leak; a flow that kept its port answers every time.
fn closed(port: u16) -> bool {
    (0..60).any(|_| {
        !answers(port) || {
            std::thread::sleep(Duration::from_millis(50));
            false
        }
    })
}

/// A flow started in the background: the URL it opened, and its outcome.
struct Started<T> {
    url: Url,
    port: u16,
    outcome: tokio::task::JoinHandle<Result<T, Failure>>,
}

/// Starts `run` with a fake browser that records the URL, and a fake exchange against `server`.
async fn start_flow(
    flows: Arc<GoogleFlows>,
    server_url: String,
    challenge: Arc<StdMutex<Option<String>>>,
    deadline: Duration,
) -> Started<AccountSummary> {
    let (opened, url) = oneshot::channel::<String>();
    let account = Arc::new(account(&server_url, MemoryVault::default()));
    let outcome = tokio::spawn(async move {
        let backend = backend(&server_url);
        let flow = Flow {
            flows: &flows,
            backend: &backend,
            ports: &[0],
            deadline,
        };
        run(
            &flow,
            |link: String| async move {
                let parsed = Url::parse(&link).unwrap();
                let sent = parsed.query_pairs().find(|(k, _)| k == "code_challenge").unwrap().1.into_owned();
                *challenge.lock().unwrap() = Some(sent);
                opened.send(link).unwrap();
                true
            },
            |code: String, verifier: String| {
                let account = account.clone();
                async move {
                    let pending = account
                        .exchange_google_code(&code, &verifier)
                        .await
                        .map_err(|e| Step::Refused(e.failure()))?;
                    account.adopt_pending(pending).await.map_err(Step::End)
                }
            },
        )
        .await
    });
    let url = Url::parse(&url.await.unwrap()).unwrap();
    let port = Url::parse(&url.query_pairs().find(|(k, _)| k == "redirect_to").unwrap().1)
        .unwrap()
        .port()
        .unwrap();
    Started { url, port, outcome }
}

#[test]
fn the_challenge_is_s256_of_a_fresh_verifier() {
    // RFC 7636 Appendix B.
    assert_eq!(
        challenge_for("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    let (one, two) = (Pkce::new().unwrap(), Pkce::new().unwrap());
    assert_ne!(one.verifier, two.verifier);
    for pkce in [&one, &two] {
        assert_eq!(pkce.verifier.len(), 64);
        assert!(pkce.verifier.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        assert_eq!(pkce.challenge, challenge_for(&pkce.verifier));
        assert_eq!(pkce.challenge.len(), 43);
    }
}

#[test]
fn the_authorize_url_is_built_from_the_backend_and_fixed_words_only() {
    let url = authorize_url(&backend("https://login.example.test"), 28473, "abc");
    assert_eq!(
        url.as_str(),
        "https://login.example.test/auth/v1/authorize?provider=google&redirect_to=http%3A%2F%2F127.0.0.1%3A28473%2Fauth%2Fcallback&code_challenge=abc&code_challenge_method=s256"
    );
    assert_eq!(redirect_uri(31947), "http://127.0.0.1:31947/auth/callback");
    // The documented allow-list entries are exactly these.
    assert_eq!(PORTS, [28473, 29861, 31947]);
}

#[test]
fn only_an_origin_form_get_of_the_callback_with_the_exact_host_is_a_callback() {
    let head = |text: &str| text.trim_end_matches("\r\n\r\n").as_bytes().to_vec();
    let port = 28473;
    assert_eq!(
        parse_request(&head(&get(port, "/auth/callback?code=abc-123")), port),
        Some(Callback::Code("abc-123".into()))
    );
    assert_eq!(
        parse_request(&head(&get(port, "/auth/callback?error=access_denied&error_description=x")), port),
        Some(Callback::Error("access_denied".into()))
    );
    assert_eq!(parse_request(&head(&get(port, "/auth/callback")), port), Some(Callback::Nothing));
    assert_eq!(
        parse_request(&head(&get(port, "/auth/callback?code=a%20b")), port),
        Some(Callback::Nothing)
    );
    let long = format!("/auth/callback?code={}", "a".repeat(MAX_CODE + 1));
    assert_eq!(parse_request(&head(&get(port, &long)), port), Some(Callback::Nothing));
    let refused = [
        get(port, "/auth/callback/?code=a"),
        get(port, "/other?code=a"),
        get(port, "http://127.0.0.1:28473/auth/callback?code=a"),
        get(port, "/auth/callback?code=a&code=b"),
        get(port, "/auth/callback?code=a#x"),
        "POST /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/2\r\nHost: 127.0.0.1:28473\r\n\r\n".into(),
        "GET  /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: localhost:28473\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28474\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\nHost: 127.0.0.1:28473\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\nContent-Length: 4\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\nTransfer-Encoding: chunked\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\nBad Header: x\r\n\r\n".into(),
        "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\nNo-colon\r\n\r\n".into(),
        format!(
            "GET /auth/callback?code=a HTTP/1.1\r\nHost: 127.0.0.1:28473\r\n{}\r\n",
            "X-A: b\r\n".repeat(MAX_HEADERS)
        ),
        "GET /auth/callback?code=\u{e9} HTTP/1.1\r\nHost: 127.0.0.1:28473\r\n\r\n".into(),
    ];
    for request in refused {
        assert_eq!(parse_request(&head(&request), port), None, "{request:?}");
    }
}

#[test]
fn provider_errors_become_fixed_words() {
    assert_eq!(provider_failure("access_denied").reason, "googleDenied");
    assert_eq!(provider_failure("server_error").reason, "server");
    assert_eq!(provider_failure("temporarily_unavailable").reason, "server");
    let other = provider_failure("<script>alert(1)</script>");
    assert_eq!(other.reason, "googleFailed");
    assert!(!other.message.contains("script"));
}

#[tokio::test]
async fn the_page_has_no_script_no_resource_and_is_never_cached() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        respond(&mut stream, Some(Page::SignedIn)).await.unwrap();
    });
    let answer = send(port, "").await;
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"));
    assert!(answer.contains("\r\nCache-Control: no-store\r\n"));
    assert!(answer.contains("Content-Security-Policy: default-src 'none'; style-src 'sha256-"));
    assert!(answer.contains("\r\nReferrer-Policy: no-referrer\r\n"));
    assert!(answer.contains("You're signed in. You can close this tab and return to Vix Code."));
    let body = answer.split("\r\n\r\n").nth(1).unwrap().to_ascii_lowercase();
    for forbidden in ["<script", "src=", "href=", "http", "url("] {
        assert!(!body.contains(forbidden), "{forbidden}");
    }
    // The CSP's hash is the inline style's.
    let hash = base64::engine::general_purpose::STANDARD.encode(ring::digest::digest(&ring::digest::SHA256, STYLE.as_bytes()));
    assert!(answer.contains(&format!("'sha256-{hash}'")));
}

/// The whole flow against the fake Auth, driven by a plain TCP client: refusals and a stray code don't end it,
/// the real code signs in, and the port closes.
#[tokio::test]
async fn the_happy_path_survives_strays_and_closes_the_port() {
    let challenge = Arc::new(StdMutex::new(None));
    let server = fake_auth(challenge.clone()).await;
    let flows = Arc::new(GoogleFlows::default());
    let started = start_flow(flows.clone(), server.url.clone(), challenge, DEADLINE).await;
    let port = started.port;
    assert_eq!(started.url.host_str(), Some("127.0.0.1"));
    assert_eq!(started.url.path(), "/auth/v1/authorize");
    let pairs: Vec<(String, String)> = started.url.query_pairs().map(|(k, v)| (k.into(), v.into())).collect();
    assert_eq!(pairs[0], ("provider".into(), "google".into()));
    assert_eq!(pairs[1], ("redirect_to".into(), redirect_uri(port)));
    assert_eq!(pairs[3], ("code_challenge_method".into(), "s256".into()));

    // An idle second connection holds a slot but blocks nothing.
    let _idle = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    let not_found = "HTTP/1.1 404 Not Found\r\n";
    let wrong_host = format!("GET /auth/callback?code={GOOD_CODE} HTTP/1.1\r\nHost: evil.test\r\n\r\n");
    assert!(send(port, &wrong_host).await.starts_with(not_found));
    let post = format!("POST /auth/callback?code={GOOD_CODE} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    assert!(send(port, &post).await.starts_with(not_found));
    assert!(send(port, &get(port, &format!("/elsewhere?code={GOOD_CODE}")))
        .await
        .starts_with(not_found));
    let oversized = format!(
        "GET /auth/callback?code={GOOD_CODE} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Big: {}\r\n\r\n",
        "a".repeat(MAX_HEAD)
    );
    // Refused: a 404, or the connection reset while the rest of the request was still arriving.
    let answer = send(port, &oversized).await;
    assert!(
        answer.is_empty() || answer.starts_with(not_found),
        "{:?}",
        &answer[..answer.len().min(80)]
    );
    // A code from elsewhere doesn't exchange with this flow's verifier: refused, and the flow waits on.
    let stray = send(port, &get(port, "/auth/callback?code=stray-code")).await;
    assert!(stray.contains("Vix Code couldn't finish signing in."));
    assert!(!stray.contains("stray-code"));
    assert!(!started.outcome.is_finished());

    let done = send(port, &get(port, &format!("/auth/callback?code={GOOD_CODE}"))).await;
    assert!(done.contains("You're signed in."));
    assert!(!done.contains(GOOD_CODE));
    let summary = started.outcome.await.unwrap().unwrap();
    assert!(summary.signed_in);
    assert_eq!(summary.email.as_deref(), Some("ada@example.test"));
    assert!(closed(port));
    let tokens: Vec<_> = server.requests().await.into_iter().filter(|r| r.path.contains("token")).collect();
    assert_eq!(tokens.len(), 2);
    assert_eq!(tokens[0].json()["auth_code"], "stray-code");
}

#[tokio::test]
async fn a_provider_error_ends_the_flow_with_fixed_words_and_shows_nothing_of_the_query() {
    let challenge = Arc::new(StdMutex::new(None));
    let server = fake_auth(challenge.clone()).await;
    let started = start_flow(Arc::new(GoogleFlows::default()), server.url.clone(), challenge, DEADLINE).await;
    let page = send(
        started.port,
        &get(
            started.port,
            "/auth/callback?error=access_denied&error_description=%3Cscript%3Esecret%3C%2Fscript%3E",
        ),
    )
    .await;
    assert!(page.contains("Vix Code couldn't finish signing in."));
    assert!(!page.contains("secret"));
    let failure = started.outcome.await.unwrap().unwrap_err();
    assert_eq!(failure.reason, "googleDenied");
    assert!(!failure.message.contains("secret"));
    assert!(closed(started.port));
    assert!(server.requests().await.is_empty());
}

#[tokio::test]
async fn the_deadline_ends_the_flow_and_closes_the_port() {
    let challenge = Arc::new(StdMutex::new(None));
    let server = fake_auth(challenge.clone()).await;
    let started = start_flow(
        Arc::new(GoogleFlows::default()),
        server.url.clone(),
        challenge,
        Duration::from_millis(300),
    )
    .await;
    let failure = started.outcome.await.unwrap().unwrap_err();
    assert_eq!(failure.reason, "timedOut");
    assert!(closed(started.port));
}

#[tokio::test]
async fn a_refused_code_is_why_the_deadline_failed_and_no_secret_is_in_any_failure() {
    let challenge = Arc::new(StdMutex::new(None));
    let server = fake_auth(challenge.clone()).await;
    let started = start_flow(
        Arc::new(GoogleFlows::default()),
        server.url.clone(),
        challenge.clone(),
        Duration::from_millis(500),
    )
    .await;
    send(started.port, &get(started.port, "/auth/callback?code=spent-code")).await;
    let failure = started.outcome.await.unwrap().unwrap_err();
    assert_eq!(failure.reason, "googleFailed");
    let sent_challenge = challenge.lock().unwrap().clone().unwrap();
    let printed = format!("{failure:?}");
    for secret in ["spent-code", sent_challenge.as_str(), "access-g", "refresh-g", "ada@"] {
        assert!(!printed.contains(secret));
    }
}

#[tokio::test]
async fn cancel_and_quit_end_the_flow_and_close_the_port() {
    let challenge = Arc::new(StdMutex::new(None));
    let server = fake_auth(challenge.clone()).await;
    let flows = Arc::new(GoogleFlows::default());
    let started = start_flow(flows.clone(), server.url.clone(), challenge, DEADLINE).await;
    assert!(answers(started.port));
    // `account_cancel_sign_in` and quitting (lib.rs) both call `cancel`.
    flows.cancel();
    assert_eq!(started.outcome.await.unwrap().unwrap_err().reason, "cancelled");
    assert!(closed(started.port));
    assert!(flows.current.lock().unwrap().is_none());
}

#[tokio::test]
async fn a_second_start_cancels_the_first() {
    let challenge = Arc::new(StdMutex::new(None));
    let server = fake_auth(challenge.clone()).await;
    let flows = Arc::new(GoogleFlows::default());
    let first = start_flow(flows.clone(), server.url.clone(), challenge.clone(), DEADLINE).await;
    let second = start_flow(flows.clone(), server.url.clone(), challenge, DEADLINE).await;
    assert_eq!(first.outcome.await.unwrap().unwrap_err().reason, "cancelled");
    assert!(closed(first.port));
    // The first one ending doesn't clear the second.
    assert!(flows.current.lock().unwrap().is_some());
    let done = send(second.port, &get(second.port, &format!("/auth/callback?code={GOOD_CODE}"))).await;
    assert!(done.contains("You're signed in."));
    assert!(second.outcome.await.unwrap().unwrap().signed_in);
}

#[tokio::test]
async fn a_busy_port_falls_through_to_the_next_and_none_free_fails_plainly() {
    let busy = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let taken = busy.local_addr().unwrap().port();
    let listener = bind(&[taken, 0]).unwrap();
    assert_ne!(listener.local_addr().unwrap().port(), taken);
    assert!(listener.local_addr().unwrap().ip().is_loopback());
    assert_eq!(bind(&[taken]).unwrap_err().reason, "portUnavailable");
}

#[tokio::test]
async fn a_browser_that_doesnt_open_ends_the_flow() {
    let flows = GoogleFlows::default();
    let backend = backend("http://127.0.0.1:9");
    let flow = Flow {
        flows: &flows,
        backend: &backend,
        ports: &[0],
        deadline: DEADLINE,
    };
    let failure = run(&flow, |_| async { false }, |_, _| async { Ok::<(), Step>(()) })
        .await
        .unwrap_err();
    assert_eq!(failure.reason, "browserUnavailable");
}

#[tokio::test]
async fn the_google_option_comes_from_auths_settings_and_is_false_on_any_failure() {
    let on = http_server(vec![Reply::json(200, json!({ "external": { "google": true } }))]).await;
    let account_on = account(&on.url, MemoryVault::default());
    assert!(account_on.google_enabled().await);
    // Kept for the app session.
    assert!(account_on.google_enabled().await);
    let requests = on.requests().await;
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "GET");
    assert_eq!(requests[0].path, "/auth/v1/settings");
    assert_eq!(requests[0].header("apikey").as_deref(), Some("sb_publishable_test"));

    let off = http_server(vec![Reply::json(200, json!({ "external": { "google": false, "email": true } }))]).await;
    assert!(!account(&off.url, MemoryVault::default()).google_enabled().await);
    let odd = http_server(vec![Reply::json(200, json!({ "external": { "google": "yes" } }))]).await;
    assert!(!account(&odd.url, MemoryVault::default()).google_enabled().await);

    // A failure isn't kept: the next ask tries again.
    let failing = http_server(vec![
        Reply::json(500, json!({})),
        Reply::json(200, json!({ "external": { "google": true } })),
    ])
    .await;
    let flaky = account(&failing.url, MemoryVault::default());
    assert!(!flaky.google_enabled().await);
    assert!(flaky.google_enabled().await);
    assert!(!account("http://127.0.0.1:9", MemoryVault::default()).google_enabled().await);
}

#[tokio::test]
async fn the_exchange_sends_the_code_and_verifier_and_refusals_are_fixed_words() {
    let server = http_server(vec![
        Reply::json(
            400,
            json!({ "error_code": "bad_code_verifier", "msg": "code challenge does not match" }),
        ),
        Reply::json(429, json!({ "error_code": "over_request_rate_limit" })),
        Reply::json(502, json!({})),
    ])
    .await;
    let account = account(&server.url, MemoryVault::default());
    for expected in ["googleFailed", "rateLimited", "server"] {
        let error = account.exchange_google_code("code-1", "verifier-1").await.unwrap_err();
        assert_eq!(error.failure().reason, expected);
    }
    let request = &server.requests().await[0];
    assert_eq!(request.path, "/auth/v1/token?grant_type=pkce");
    assert_eq!(request.json(), json!({ "auth_code": "code-1", "code_verifier": "verifier-1" }));
    assert!(request.header("authorization").is_none());
    assert!(!account.summary().await.signed_in);
}
