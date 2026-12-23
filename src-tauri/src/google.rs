//! Continue with Google: Supabase Auth's PKCE flow through the system browser, with a loopback redirect.
//!
//! 1. A fresh verifier (48 bytes from the OS's CSPRNG, 64 base64url characters) and its S256 challenge, held only
//!    here in memory.
//! 2. A listener on `127.0.0.1` (never `0.0.0.0`, never `localhost` by name), on the first free port of `PORTS`. Auth
//!    sends the browser back to `http://127.0.0.1:<port>/auth/callback`, which must match the server's redirect
//!    allow-list exactly; the entries are in `docs/security-notes.md`.
//! 3. `<backend>/auth/v1/authorize?provider=google&redirect_to=…&code_challenge=…&code_challenge_method=s256`, built
//!    only from the configured backend and fixed words, opened with the fixed system opener.
//! 4. One `GET /auth/callback?code=…` (or `?error=…`), bounded in time (five minutes), cancelled by
//!    `account_cancel_sign_in`, by a second start and by quitting. Every other request gets a 404 and the flow waits on.
//! 5. The code is exchanged with this flow's verifier (`grant_type=pkce`), then the session is adopted through
//!    `commands::change_account`, as a password sign-in is. A code that doesn't exchange is refused and the flow keeps
//!    waiting: PKCE binds a code to the challenge of the flow that asked for it, so a code from anywhere else can't
//!    sign anyone in here.
//!
//! The browser gets a static page with no script and no resource; nothing from the query string is shown, logged or
//! sent to the webview, which gets only the account summary.

use std::future::Future;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch, OwnedSemaphorePermit, Semaphore};
use url::Url;

use crate::auth::{Account, AccountSummary};
use crate::commands::{change_account, AppState};
use crate::config::Backend;
use crate::failure::Failure;
use crate::host::Host;
use crate::loopback::read_head;
use crate::presence::Presence;

/// The loopback ports Vix Code listens on, tried in order. Below every system's ephemeral range (Linux starts at
/// 32768, macOS and Windows at 49152) and outside the local Supabase stack's 54520–54529. The server's redirect
/// allow-list names each of them exactly (`docs/security-notes.md` › Google sign-in).
pub const PORTS: [u16; 3] = [28473, 29861, 31947];
pub const CALLBACK_PATH: &str = "/auth/callback";
/// Auth's code is valid for five minutes; the flow waits no longer.
pub const DEADLINE: Duration = Duration::from_secs(300);

/// Connections handled at once; more are closed at once.
const MAX_CONNECTIONS: usize = 16;
/// How long a connection may take to send its request.
const READ_TIME: Duration = Duration::from_secs(10);
/// How long a callback's connection waits for the exchange's outcome (Auth's own timeout is 20 s).
const ANSWER_TIME: Duration = Duration::from_secs(60);
/// The longest code accepted (Auth's are UUIDs).
const MAX_CODE: usize = 512;

pub fn redirect_uri(port: u16) -> String {
    format!("http://127.0.0.1:{port}{CALLBACK_PATH}")
}

/// RFC 7636's verifier and its S256 challenge. Never printed.
struct Pkce {
    verifier: String,
    challenge: String,
}

impl Pkce {
    fn new() -> Result<Self, Failure> {
        use ring::rand::SecureRandom;
        let mut bytes = [0u8; 48];
        ring::rand::SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| Failure::new("googleFailed", "Signing in with Google didn't finish. Try again."))?;
        let verifier = URL_SAFE_NO_PAD.encode(bytes);
        let challenge = challenge_for(&verifier);
        Ok(Pkce { verifier, challenge })
    }
}

/// `BASE64URL-ENCODE(SHA256(ASCII(code_verifier)))`, as GoTrue checks it (`security.VerifyPKCEChallenge`).
fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(ring::digest::digest(&ring::digest::SHA256, verifier.as_bytes()))
}

/// The address the browser opens: the configured backend, fixed words, the port and the challenge, nothing else.
fn authorize_url(backend: &Backend, port: u16, challenge: &str) -> Url {
    let mut url = backend.endpoint("auth/v1/authorize");
    url.query_pairs_mut()
        .append_pair("provider", "google")
        .append_pair("redirect_to", &redirect_uri(port))
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "s256");
    url
}

/// The sign-in flows: one at a time. Starting one drops the previous one's sender, which ends it as cancelled.
#[derive(Default)]
pub struct GoogleFlows {
    current: Mutex<Option<(u64, watch::Sender<()>)>>,
    next: AtomicU64,
}

/// Clears the current flow when it ends, unless a newer one took its place.
struct Running<'a> {
    flows: &'a GoogleFlows,
    id: u64,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let mut current = self.flows.current.lock().unwrap();
        if current.as_ref().is_some_and(|(id, _)| *id == self.id) {
            *current = None;
        }
    }
}

impl GoogleFlows {
    fn begin(&self) -> (Running<'_>, watch::Receiver<()>) {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = watch::channel(());
        *self.current.lock().unwrap() = Some((id, sender));
        (Running { flows: self, id }, receiver)
    }

    /// Ends the flow in progress, if any (Cancel, quitting).
    pub fn cancel(&self) {
        self.current.lock().unwrap().take();
    }
}

/// What a callback carried.
#[derive(Debug, PartialEq, Eq)]
enum Callback {
    Code(String),
    /// The provider's or Auth's error word; nothing else of the query is kept.
    Error(String),
    /// Neither a code nor an error, or a code that can't be one.
    Nothing,
}

/// The page the browser gets.
#[derive(Clone, Copy)]
enum Page {
    SignedIn,
    Failed,
}

struct Event {
    callback: Callback,
    reply: oneshot::Sender<Page>,
}

/// What one exchange attempt left: try the next callback, or end the flow.
pub(crate) enum Step {
    Refused(Failure),
    End(Failure),
}

fn failure_cancelled() -> Failure {
    Failure::new("cancelled", "Sign-in with Google was cancelled.")
}

fn failure_timed_out() -> Failure {
    Failure::new("timedOut", "Signing in with Google took too long. Try again.")
}

/// Fixed words for the error Auth puts in the redirect (GoTrue's `getErrorQueryString`).
fn provider_failure(word: &str) -> Failure {
    match word {
        "access_denied" => Failure::new(
            "googleDenied",
            "Google sign-in was cancelled or wasn't allowed. Try again, or sign in with your email.",
        ),
        "server_error" | "temporarily_unavailable" => {
            Failure::new("server", "Vixentio couldn't finish signing in with Google. Try again in a moment.")
        }
        _ => Failure::new("googleFailed", "Signing in with Google didn't finish. Try again."),
    }
}

/// Binds `127.0.0.1` on the first free port of `ports`.
fn bind(ports: &[u16]) -> Result<TcpListener, Failure> {
    for &port in ports {
        if let Ok(socket) = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
            if socket.set_nonblocking(true).is_ok() {
                if let Ok(listener) = TcpListener::from_std(socket) {
                    return Ok(listener);
                }
            }
        }
    }
    Err(Failure::new(
        "portUnavailable",
        "Vix Code couldn't wait for Google on this computer. Quit other apps using its ports, then try again.",
    ))
}

/// Where and how long a flow waits.
pub(crate) struct Flow<'a> {
    pub flows: &'a GoogleFlows,
    pub backend: &'a Backend,
    pub ports: &'a [u16],
    pub deadline: Duration,
}

/// Runs one flow: bind, open the browser, wait for the callback, exchange. `exchange` is given the code and this
/// flow's verifier; it decides whether a failed attempt ends the flow.
pub(crate) async fn run<T, Open, Opened, Exchange, Exchanged>(flow: &Flow<'_>, open: Open, mut exchange: Exchange) -> Result<T, Failure>
where
    Open: FnOnce(String) -> Opened,
    Opened: Future<Output = bool>,
    Exchange: FnMut(String, String) -> Exchanged,
    Exchanged: Future<Output = Result<T, Step>>,
{
    let (_running, mut cancelled) = flow.flows.begin();
    let pkce = Pkce::new()?;
    let listener = bind(flow.ports)?;
    let port = listener.local_addr().map_err(|_| failure_timed_out())?.port();
    if !open(authorize_url(flow.backend, port, &pkce.challenge).into()).await {
        return Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."));
    }
    let (events, mut received) = mpsc::channel::<Event>(MAX_CONNECTIONS);
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let expiry = tokio::time::sleep(flow.deadline);
    tokio::pin!(expiry);
    // A refused exchange keeps the flow waiting; if the time runs out, its failure says why (offline, say).
    let mut last: Option<Failure> = None;
    loop {
        tokio::select! {
            _ = &mut expiry => return Err(last.unwrap_or_else(failure_timed_out)),
            _ = cancelled.changed() => return Err(failure_cancelled()),
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                // Past the limit the connection is closed at once.
                if let Ok(slot) = slots.clone().try_acquire_owned() {
                    tokio::spawn(serve(stream, port, events.clone(), slot));
                }
            }
            Some(Event { callback, reply }) = received.recv() => match callback {
                Callback::Code(code) => match exchange(code, pkce.verifier.clone()).await {
                    Ok(value) => {
                        let _ = reply.send(Page::SignedIn);
                        return Ok(value);
                    }
                    Err(Step::Refused(failure)) => {
                        let _ = reply.send(Page::Failed);
                        last = Some(failure);
                    }
                    Err(Step::End(failure)) => {
                        let _ = reply.send(Page::Failed);
                        return Err(failure);
                    }
                },
                Callback::Error(word) => {
                    let _ = reply.send(Page::Failed);
                    return Err(provider_failure(&word));
                }
                Callback::Nothing => {
                    let _ = reply.send(Page::Failed);
                }
            },
        }
    }
}

/// One connection: one request, one answer, then closed.
async fn serve(mut stream: TcpStream, port: u16, events: mpsc::Sender<Event>, _slot: OwnedSemaphorePermit) {
    let head = match tokio::time::timeout(READ_TIME, read_head(&mut stream)).await {
        Ok(Some(head)) => head,
        _ => {
            let _ = respond(&mut stream, None).await;
            return;
        }
    };
    let Some(callback) = parse_request(&head, port) else {
        let _ = respond(&mut stream, None).await;
        return;
    };
    let (reply, answer) = oneshot::channel();
    if events.send(Event { callback, reply }).await.is_err() {
        let _ = respond(&mut stream, Some(Page::Failed)).await;
        return;
    }
    let page = tokio::time::timeout(ANSWER_TIME, answer)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(Page::Failed);
    let _ = respond(&mut stream, Some(page)).await;
}

fn parse_request(head: &[u8], port: u16) -> Option<Callback> {
    let target = crate::loopback::get_target(head, port)?;
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != CALLBACK_PATH || target.contains('#') {
        return None;
    }
    let mut code = None;
    let mut error = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        let slot = match key.as_ref() {
            "code" => &mut code,
            "error" => &mut error,
            _ => continue,
        };
        // Twice is ambiguous: refuse rather than pick one.
        if slot.replace(value.into_owned()).is_some() {
            return None;
        }
    }
    Some(match (code, error) {
        (_, Some(error)) => Callback::Error(error),
        (Some(code), None) if valid_code(&code) => Callback::Code(code),
        _ => Callback::Nothing,
    })
}

fn valid_code(code: &str) -> bool {
    (1..=MAX_CODE).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
}

const STYLE: &str = "body{font:15px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;background:#0b0b0c;color:#ededef;display:flex;min-height:90vh;align-items:center;justify-content:center;margin:0}p{max-width:28em;text-align:center}";

fn page_html(page: Page) -> String {
    let sentence = match page {
        Page::SignedIn => "You're signed in. You can close this tab and return to Vix Code.",
        Page::Failed => "Vix Code couldn't finish signing in. Return to Vix Code and try again.",
    };
    format!("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Vix Code</title><style>{STYLE}</style></head><body><p>{sentence}</p></body></html>")
}

/// The answer: the page, or an empty 404. No script, no resource, nothing from the request; never cached, framed or
/// referred.
async fn respond(stream: &mut TcpStream, page: Option<Page>) -> std::io::Result<()> {
    let (status, body) = match page {
        Some(page) => ("200 OK", page_html(page)),
        None => ("404 Not Found", String::new()),
    };
    // CSP hashes are standard base64 with padding.
    let style = base64::engine::general_purpose::STANDARD.encode(ring::digest::digest(&ring::digest::SHA256, STYLE.as_bytes()));
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'sha256-{style}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n\
         X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await
}

/// A Google sign-in for `account`: the flow, then the session adopted through `change_account`. A code Auth refuses
/// keeps the flow waiting; a session that can't be stored ends it (and `change_account` gives the old account's
/// hosting back).
pub(crate) async fn sign_in<Opened: Future<Output = bool>>(
    flow: &Flow<'_>,
    open: impl FnOnce(String) -> Opened,
    account: &Account,
    host: &Host,
    presence: &Presence,
) -> Result<AccountSummary, Failure> {
    run(flow, open, |code, verifier| async move {
        let pending = account
            .exchange_google_code(&code, &verifier)
            .await
            .map_err(|error| Step::Refused(error.failure()))?;
        change_account(host, presence, || account.adopt_pending(pending))
            .await
            .map_err(Step::End)
    })
    .await
}

#[derive(Serialize)]
pub struct SignInOptions {
    pub google: bool,
}

/// Which sign-ins to offer: Google only when this backend's Auth says it's on.
#[tauri::command]
pub async fn account_sign_in_options(state: State<'_, AppState>) -> Result<SignInOptions, Failure> {
    let google = match &state.account {
        Some(account) => account.google_enabled().await,
        None => false,
    };
    Ok(SignInOptions { google })
}

#[tauri::command]
pub async fn account_sign_in_with_google(
    app: AppHandle,
    state: State<'_, AppState>,
    flows: State<'_, Arc<GoogleFlows>>,
) -> Result<AccountSummary, Failure> {
    let (backend, account) = state.account()?;
    let account = account.clone();
    let flow = Flow {
        flows: &flows,
        backend,
        ports: &PORTS,
        deadline: DEADLINE,
    };
    let result = sign_in(
        &flow,
        |link| async move { crate::publish::system_open(&link).await },
        &account,
        &state.host,
        &state.presence,
    )
    .await;
    if result.is_ok() {
        // The teams followed were the previous account's; the window follows the new one's.
        state.team_live.stop().await;
        state.cloud_terminals.close_all();
    }
    // The person comes back from the browser to the window, whatever Google answered.
    if !matches!(&result, Err(failure) if failure.reason == "cancelled" || failure.reason == "timedOut") {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    result
}

#[tauri::command]
pub fn account_cancel_sign_in(flows: State<'_, Arc<GoogleFlows>>) {
    flows.cancel();
}

#[cfg(test)]
mod tests;
