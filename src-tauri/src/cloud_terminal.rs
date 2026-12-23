//! A person's terminal on a running cloud run (gap 9.6; the Vixentio repository's docs/platform/cloud-environments.md § 13):
//! a shell on the run's own machine, in its copy of the project, confined as the agent's commands are there. The server
//! decides who may open one and answers a ticket for the run's gate: used once, within a minute, for a connection of three
//! minutes. Rust asks for it, connects, and asks again before each three minutes are over, so access that ended ends the
//! terminal. The tickets and the gate's address stay here: the window names a run, and gets what the terminal printed, who
//! is in it and who has the keyboard.
//! - What it prints is untrusted bytes for the window's terminal emulator, as a local terminal's is, passed on in bounded
//!   events with at most `WINDOW` unacknowledged; past that nothing more is read and the run's program waits.
//! - Nothing is kept: no scrollback, no title and nothing typed is written to disk or to a log.
//! - The app types nothing itself, and only what the person typed while they hold the keyboard is sent.
//! - Every connection ends with its window, the account and the app.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, Semaphore};
use tokio::time::{sleep_until, timeout, Instant};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{header, HeaderValue};
use tokio_tungstenite::tungstenite::{protocol::WebSocketConfig, Error, Message};
use tokio_tungstenite::{connect_async_with_config, MaybeTlsStream, WebSocketStream};
use url::Url;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::terminal::{decode, Size, MAX_WRITE, QUEUED_BYTES, WINDOW};
use crate::{backend, cloud_preview};

const EVENT: &str = "cloud-terminal://event";
const PATH: &str = "/__vixentio/terminal";
/// The gate's largest message from here (`limits.input`), and the largest taken from it: what was printed before (64 KB)
/// comes in one.
const PIECE: usize = 16 * 1024;
const MAX_MESSAGE: usize = 256 * 1024;
/// At most this many at once, one per run.
const MAX_OPEN: usize = 4;
/// The gate's connection lasts three minutes from its ticket: a new one is asked for after two, then every few seconds
/// while the server can't be reached.
const RENEW: Duration = Duration::from_secs(120);
const RENEW_AGAIN: Duration = Duration::from_secs(10);
/// How long connecting, or handing the gate one message, may take.
const PATIENCE: Duration = Duration::from_secs(20);

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
pub(crate) type Sink = Arc<dyn Fn(Value) + Send + Sync>;

/// What a ticket is for, in the server's words.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    Open,
    Renew,
    Take,
}

impl Step {
    fn word(self) -> &'static str {
        match self {
            Step::Open => "open",
            Step::Renew => "renew",
            Step::Take => "take",
        }
    }
}

/// What the server answered. No `Debug`: it holds the ticket.
enum Answer {
    Ticket {
        gate: Url,
        ticket: String,
    },
    /// Why there's none, in one word the window has words for.
    Not(&'static str),
}

/// The server's answer for `run`: the gate's address is made here from a plain https origin, never read whole.
fn read(answer: &Value, run: Uuid) -> Option<Answer> {
    let terminal = answer.get("terminal")?;
    if backend::uuid_text(terminal.get("run"))? != run.hyphenated().to_string() {
        return None;
    }
    if terminal.get("state")?.as_str()? != "awake" {
        return Some(Answer::Not(word(terminal)?));
    }
    let mut gate = cloud_preview::plain_origin(terminal.get("origin"))?;
    gate.set_scheme("wss").ok()?;
    gate.set_path(PATH);
    let ticket = terminal.get("ticket")?.as_str()?;
    let rest = ticket.strip_prefix("vxt1.")?;
    let formed = (40..=700).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    formed.then(|| Answer::Ticket {
        gate,
        ticket: ticket.to_string(),
    })
}

/// The state the server named, as one of the window's words.
fn word(terminal: &Value) -> Option<&'static str> {
    Some(match terminal.get("state")?.as_str()? {
        "awake" => "awake",
        "asleep" => "asleep",
        "sleeping" => "sleeping",
        "waking" => "waking",
        "ended" => "ended",
        "unavailable" => match terminal.get("reason").and_then(Value::as_str) {
            Some("starting") => "starting",
            Some("publishing") => "publishing",
            Some("server") => "server",
            _ => "host",
        },
        _ => return None,
    })
}

/// Why it ended, as one of the window's words.
fn reason(said: Option<&str>) -> &'static str {
    const KNOWN: &[&str] = &[
        "exit",
        "starting",
        "publishing",
        "unavailable",
        "host",
        "idle",
        "left",
        "expired",
        "slow",
    ];
    KNOWN.iter().find(|word| Some(**word) == said).copied().unwrap_or("ended")
}

/// A teammate's name as the gate gave it: one short line with nothing in it that hides or reorders text.
fn name(value: Option<&Value>) -> String {
    let hidden =
        |c: char| c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}');
    let kept: String = value
        .and_then(Value::as_str)
        .unwrap_or_default()
        .chars()
        .filter(|c| !hidden(*c))
        .take(60)
        .collect();
    let kept = kept.trim();
    if kept.is_empty() {
        "A teammate".into()
    } else {
        kept.into()
    }
}

/// Who is in the terminal and who has the keyboard, for the window: names, never ids.
fn who(said: &Value, me: &str) -> Value {
    let people: Vec<Value> = said["people"]
        .as_array()
        .into_iter()
        .flatten()
        .take(16)
        .map(|person| json!({ "name": name(person.get("name")), "you": person["person"] == me }))
        .collect();
    let keyboard = said.get("keyboard").filter(|holder| holder.is_object());
    json!({
        "yours": said["yours"] == true,
        "keyboard": keyboard.map(|holder| name(holder.get("name"))),
        "people": people,
        "cols": said["cols"].as_u64().filter(|n| (2..=500).contains(n)).unwrap_or(80),
        "rows": said["rows"].as_u64().filter(|n| (1..=300).contains(n)).unwrap_or(24),
    })
}

type Asked = Pin<Box<dyn Future<Output = Result<Answer, Failure>> + Send>>;
/// Asks the server for a ticket for a step.
type Ask = Box<dyn Fn(Step) -> Asked + Send + Sync>;

enum Order {
    Typed(Vec<u8>),
    Size(Size),
    Take(oneshot::Sender<Result<(), Failure>>),
}

struct Open {
    id: Uuid,
    /// Dropping it ends the connection.
    orders: mpsc::UnboundedSender<Order>,
    flow: Arc<Flow>,
}

/// What's on its way: events the window hasn't acknowledged, and typed bytes the gate hasn't taken.
struct Flow {
    window: Semaphore,
    unacknowledged: AtomicUsize,
    typed: AtomicUsize,
}

/// The cloud terminals open in this app, by run.
pub struct CloudTerminals {
    open: Mutex<HashMap<Uuid, Open>>,
    /// How often everything was closed: what was still connecting then never opens.
    closed: AtomicUsize,
    renew: Duration,
}

impl Default for CloudTerminals {
    fn default() -> Self {
        CloudTerminals {
            open: Default::default(),
            closed: Default::default(),
            renew: RENEW,
        }
    }
}

fn not_open() -> Failure {
    Failure::new("terminalNotFound", "That terminal isn't open.")
}

impl CloudTerminals {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, Open>> {
        self.open.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn with<T>(&self, id: Uuid, act: impl FnOnce(&Open) -> Result<T, Failure>) -> Result<T, Failure> {
        act(self.lock().values().find(|open| open.id == id).ok_or_else(not_open)?)
    }

    fn write(&self, id: Uuid, data: &str) -> Result<(), Failure> {
        if data.len() > MAX_WRITE {
            return Err(Failure::invalid("That's too much to paste at once."));
        }
        self.with(id, |open| {
            if open.flow.typed.load(Ordering::Acquire) + data.len() > QUEUED_BYTES {
                return Err(Failure::new(
                    "terminalBusy",
                    "The terminal isn't reading what's typed. Try again in a moment.",
                ));
            }
            open.flow.typed.fetch_add(data.len(), Ordering::AcqRel);
            open.orders.send(Order::Typed(data.as_bytes().to_vec())).map_err(|_| not_open())
        })
    }

    fn resize(&self, id: Uuid, size: Size) -> Result<(), Failure> {
        self.with(id, |open| open.orders.send(Order::Size(size)).map_err(|_| not_open()))
    }

    fn acknowledge(&self, id: Uuid, count: usize) -> Result<(), Failure> {
        self.with(id, |open| {
            let unacknowledged = &open.flow.unacknowledged;
            let mut sent = unacknowledged.load(Ordering::Acquire);
            while let Err(now) = unacknowledged.compare_exchange_weak(sent, sent - count.min(sent), Ordering::AcqRel, Ordering::Acquire) {
                sent = now;
            }
            open.flow.window.add_permits(count.min(sent));
            Ok(())
        })
    }

    async fn take(&self, id: Uuid) -> Result<(), Failure> {
        let (answer, taken) = oneshot::channel();
        self.with(id, |open| open.orders.send(Order::Take(answer)).map_err(|_| not_open()))?;
        taken.await.unwrap_or_else(|_| Err(not_open()))
    }

    fn close(&self, id: Uuid) {
        self.lock().retain(|_, open| open.id != id);
    }

    /// The account, the window or the app goes.
    pub(crate) fn close_all(&self) {
        let mut open = self.lock();
        self.closed.fetch_add(1, Ordering::AcqRel);
        open.clear();
    }

    /// Connects with an `open` ticket and keeps the connection until it ends: one per run, in place of the one before.
    #[allow(clippy::too_many_arguments)]
    async fn connect(
        self: &Arc<Self>,
        began: usize,
        run: Uuid,
        me: String,
        gate: &Url,
        ticket: &str,
        size: Size,
        ask: Ask,
        sink: Sink,
    ) -> Result<Uuid, Failure> {
        {
            let mut open = self.lock();
            open.remove(&run);
            if open.len() >= MAX_OPEN {
                return Err(Failure::new("terminalLimit", "Close another cloud terminal first."));
            }
        }
        let socket = enter(gate, ticket).await?;
        let id = Uuid::new_v4();
        let flow = Arc::new(Flow {
            window: Semaphore::new(WINDOW),
            unacknowledged: AtomicUsize::new(0),
            typed: AtomicUsize::new(0),
        });
        let (orders, inbox) = mpsc::unbounded_channel();
        let _ = orders.send(Order::Size(size));
        {
            let mut open = self.lock();
            if self.closed.load(Ordering::Acquire) != began {
                return Err(not_open());
            }
            open.insert(
                run,
                Open {
                    id,
                    orders,
                    flow: flow.clone(),
                },
            );
        }
        let (terminals, every) = (Arc::downgrade(self), self.renew);
        tokio::spawn(async move {
            let tell = |kind: &str, mut event: Value| {
                event["id"] = json!(id);
                event["kind"] = json!(kind);
                sink(event);
            };
            let (reason, code) = attend(socket, inbox, &flow, &me, every, ask, &tell).await;
            if let Some(terminals) = terminals.upgrade() {
                terminals.close(id);
            }
            tell("ended", json!({ "reason": reason, "code": code }));
        });
        Ok(id)
    }
}

/// Connects to the run's gate. The ticket goes in a header, never in an address; the gate answers no redirect and none is
/// followed.
async fn enter(gate: &Url, ticket: &str) -> Result<Socket, Failure> {
    let failed = || Failure::new("terminalUnreachable", "Vix Code couldn't reach the run's machine. Try again.");
    let mut request = gate.as_str().into_client_request().map_err(|_| failed())?;
    let mut bearer = HeaderValue::from_str(&format!("Bearer {ticket}")).map_err(|_| failed())?;
    bearer.set_sensitive(true);
    request.headers_mut().insert(header::AUTHORIZATION, bearer);
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    match timeout(PATIENCE, connect_async_with_config(request, Some(config), true)).await {
        Ok(Ok((socket, _))) => Ok(socket),
        Ok(Err(Error::Http(answer))) => Err(match answer.status().as_u16() {
            401 | 403 => Failure::new("terminalRefused", "The run's machine didn't accept this. Try again."),
            429 => Failure::new("terminalFull", "Too many people are in this terminal already."),
            404 => Failure::new("terminalNone", "This run's machine has no terminal."),
            _ => failed(),
        }),
        _ => Err(failed()),
    }
}

/// Whether a renewal that failed may be asked again: the server wasn't reached or was busy. Anything else is its no.
fn passing(failure: &Failure) -> bool {
    matches!(failure.reason.as_str(), "offline" | "server" | "rateLimited" | "busy")
}

/// Passes bytes both ways until it ends; answers why, in one of the window's words, and the shell's exit code.
async fn attend(
    mut socket: Socket,
    mut inbox: mpsc::UnboundedReceiver<Order>,
    flow: &Flow,
    me: &str,
    every: Duration,
    ask: Ask,
    tell: &(impl Fn(&str, Value) + Sync),
) -> (&'static str, Option<i64>) {
    let mut carry = Vec::new();
    // Room for one more event: held until something is printed, so nothing is read that can't be passed on.
    let mut room = false;
    let mut renew = Instant::now() + every;
    let mut asking: Option<(Step, Asked)> = None;
    let mut taking: Option<oneshot::Sender<Result<(), Failure>>> = None;
    loop {
        let send = tokio::select! {
            order = inbox.recv() => match order {
                // Closed here: the tab, the window, the account or the app.
                None => {
                    let _ = timeout(Duration::from_secs(2), socket.close(None)).await;
                    return ("left", None);
                }
                Some(Order::Typed(bytes)) => {
                    let sent = async {
                        for piece in bytes.chunks(PIECE) {
                            socket.send(Message::Binary(piece.to_vec().into())).await?;
                        }
                        Ok::<(), Error>(())
                    };
                    let sent = timeout(PATIENCE, sent).await;
                    flow.typed.fetch_sub(bytes.len(), Ordering::AcqRel);
                    if !matches!(sent, Ok(Ok(()))) {
                        return ("lost", None);
                    }
                    continue;
                }
                Some(Order::Size(size)) => json!({ "t": "size", "cols": size.cols, "rows": size.rows }),
                Some(Order::Take(answer)) => {
                    // A renewal under way gives way: taking the keyboard renews too.
                    asking = Some((Step::Take, ask(Step::Take)));
                    taking = Some(answer);
                    continue;
                }
            },
            () = sleep_until(renew), if asking.is_none() => {
                asking = Some((Step::Renew, ask(Step::Renew)));
                continue;
            }
            answer = async { asking.as_mut().expect("asked").1.as_mut().await }, if asking.is_some() => {
                let step = asking.take().map_or(Step::Renew, |(step, _)| step);
                let said = taking.take();
                match answer {
                    Ok(Answer::Ticket { ticket, .. }) => {
                        renew = Instant::now() + every;
                        if let Some(said) = said {
                            let _ = said.send(Ok(()));
                        }
                        json!({ "t": step.word(), "ticket": ticket })
                    }
                    Err(failure) if passing(&failure) => {
                        renew = renew.max(Instant::now() + RENEW_AGAIN);
                        if let Some(said) = said {
                            let _ = said.send(Err(failure));
                        }
                        continue;
                    }
                    // The run's state, or the person's access, is no longer one for a terminal.
                    other => {
                        let _ = timeout(Duration::from_secs(2), socket.close(None)).await;
                        return (match other { Ok(Answer::Not(word)) => word, _ => "access" }, None);
                    }
                }
            }
            permit = flow.window.acquire(), if !room => {
                if let Ok(permit) = permit {
                    permit.forget();
                }
                room = true;
                continue;
            }
            message = socket.next(), if room => {
                match message {
                    Some(Ok(Message::Binary(bytes))) => {
                        let data = decode(&mut carry, &bytes);
                        if !data.is_empty() {
                            room = false;
                            flow.unacknowledged.fetch_add(1, Ordering::AcqRel);
                            tell("output", json!({ "data": data }));
                        }
                    }
                    Some(Ok(Message::Text(text))) => match serde_json::from_str::<Value>(&text) {
                        Ok(said) if said["t"] == "state" => tell("state", who(&said, me)),
                        Ok(said) if said["t"] == "busy" => tell("busy", json!({})),
                        Ok(said) if said["t"] == "ended" => return (reason(said["reason"].as_str()), said["code"].as_i64()),
                        _ => {}
                    },
                    // Pings are answered by the library as the stream is read and flushed.
                    Some(Ok(Message::Ping(_))) => { let _ = timeout(PATIENCE, socket.flush()).await; }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return ("lost", None),
                    Some(Ok(_)) => {}
                }
                continue;
            }
        };
        if !matches!(
            timeout(PATIENCE, socket.send(Message::Text(send.to_string().into()))).await,
            Ok(Ok(()))
        ) {
            return ("lost", None);
        }
    }
}

async fn ticket(
    http: &reqwest::Client,
    backend: &crate::config::Backend,
    account: &crate::auth::Account,
    run: Uuid,
    step: Step,
) -> Result<Answer, Failure> {
    let answer = backend::call_from_rust(
        http,
        backend,
        account,
        json!({ "action": "cloudTerminalTicket", "run": run, "step": step.word() }),
    )
    .await?;
    read(&answer, run).ok_or_else(|| Failure::new("unreadable", "Vixentio's answer about the terminal wasn't readable."))
}

/// Whether the run's team has terminals and this one can open now: `{offered, state}`, a state word and nothing else.
#[tauri::command]
pub(crate) async fn cloud_terminal_read(state: State<'_, AppState>, run: Uuid) -> Result<Value, Failure> {
    let (backend, account) = state.account()?;
    let answer = backend::call_from_rust(&state.http, backend, account, json!({ "action": "cloudTerminalRead", "run": run })).await?;
    let terminal = &answer["terminal"];
    let known = backend::uuid_text(terminal.get("run")).is_some_and(|id| id == run.hyphenated().to_string());
    let word = word(terminal).filter(|_| known);
    Ok(json!({ "offered": terminal["offered"] == true && word.is_some(), "state": word.unwrap_or("host") }))
}

/// Opens the run's terminal, or joins the one that's open. Answers `{state: "open", id}` or `{state}` with why not; never an
/// address or a ticket.
#[tauri::command]
pub(crate) async fn cloud_terminal_open(
    app: AppHandle,
    state: State<'_, AppState>,
    run: Uuid,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let (backend, account) = state.account()?;
    let began = state.cloud_terminals.closed.load(Ordering::Acquire);
    let me = account.summary().await.user_id.unwrap_or_default();
    let (gate, first) = match ticket(&state.http, backend, account, run, Step::Open).await? {
        Answer::Ticket { gate, ticket } => (gate, ticket),
        Answer::Not(word) => return Ok(json!({ "state": word })),
    };
    let (http, backend, account) = (state.http.clone(), backend.clone(), account.clone());
    let ask: Ask = Box::new(move |step| {
        let (http, backend, account) = (http.clone(), backend.clone(), account.clone());
        // On its own, so a terminal that closes meanwhile never cuts short the renewal of the session it's asked with.
        let asked = tokio::spawn(async move { ticket(&http, &backend, &account, run, step).await });
        Box::pin(async move {
            asked
                .await
                .unwrap_or_else(|_| Err(Failure::new("server", "Vixentio couldn't answer right now.")))
        })
    });
    let events = app.clone();
    let sink: Sink = Arc::new(move |event| {
        let _ = events.emit(EVENT, event);
    });
    let id = state
        .cloud_terminals
        .connect(began, run, me, &gate, &first, size, ask, sink)
        .await?;
    Ok(json!({ "state": "open", "id": id }))
}

#[tauri::command]
pub(crate) async fn cloud_terminal_write(state: State<'_, AppState>, id: Uuid, data: String) -> Result<(), Failure> {
    state.cloud_terminals.write(id, &data)
}

#[tauri::command]
pub(crate) async fn cloud_terminal_resize(state: State<'_, AppState>, id: Uuid, cols: u16, rows: u16) -> Result<(), Failure> {
    state.cloud_terminals.resize(id, Size::checked(cols, rows)?)
}

#[tauri::command]
pub(crate) async fn cloud_terminal_ack(state: State<'_, AppState>, id: Uuid, count: u32) -> Result<(), Failure> {
    state.cloud_terminals.acknowledge(id, count as usize)
}

/// Takes the keyboard from whoever has it. Everyone in the terminal is told; the server asks the person's role again and
/// writes it in the team's activity.
#[tauri::command]
pub(crate) async fn cloud_terminal_take(state: State<'_, AppState>, id: Uuid) -> Result<(), Failure> {
    state.cloud_terminals.take(id).await
}

#[tauri::command]
pub(crate) async fn cloud_terminal_close(state: State<'_, AppState>, id: Uuid) -> Result<(), Failure> {
    state.cloud_terminals.close(id);
    Ok(())
}

/// The main window or the app goes.
pub(crate) fn close_all(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.cloud_terminals.close_all();
    }
}

#[cfg(test)]
mod tests;
