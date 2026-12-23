//! A machine's dev server in the built-in browser (`docs/security-notes.md` › Another machine over SSH).
//!
//! `ssh -L` would open the port to every program on this Mac, agents here included. So Vix Code listens itself, on
//! 127.0.0.1, and passes a request on only when it carries a key that Vix Code gave to its own browser window. Each
//! passed connection has an `ssh -W` of its own on pipes, which nothing else can join.
//!
//! - The key is a cookie the window gets from a one-time address (`entry`); it never reaches the machine. The window's
//!   store is its own, and the port's name (`<random>.localhost`) is its own too, so no other local page gets the key.
//! - Without the key: 403, and no `ssh` starts.
//! - Ports go with their terminal's page, with the window, at quit, and with this process: the listener is its own, and
//!   an `ssh -W` whose pipes close ends.

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use http_body_util::{Either, Full};
use hyper::body::{Bytes, Incoming};
use hyper::client::conn::http1::SendRequest;
use hyper::header::{HeaderValue, CACHE_CONTROL, CONTENT_TYPE, COOKIE, HOST, LOCATION, REFERRER_POLICY, REFRESH, SET_COOKIE};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::process::{Child, Command};
use tokio::sync::{watch, Semaphore};
use tokio::time::timeout;
use url::Url;
use uuid::Uuid;

use crate::browser;
use crate::failure::Failure;
use crate::machine::{Address, Machine, Machines};
use crate::preview::prepare_headers;
use crate::terminal::Terminals;

const MAX_PORTS: usize = 4;
/// Connections from anything on this Mac, and of those the ones that may have an `ssh`.
const MAX_CONNECTIONS: usize = 128;
const MAX_STREAMS: usize = 12;
const COOKIE_NAME: &str = "vixcode-port";
const ENTRY: &str = "/__vixcode/open/";
const ENTRY_FOR: Duration = Duration::from_secs(60);
const PROBE_FOR: Duration = Duration::from_secs(25);
/// The most of ssh's own words that is read, to tell what went wrong. They are never shown.
pub(crate) const MAX_WORDS: u64 = 8 * 1024;

type Body = Either<Incoming, Full<Bytes>>;

/// How `ssh` is started: the program and all of its environment.
#[derive(Clone)]
pub(crate) struct Ssh {
    pub program: PathBuf,
    pub env: Vec<(String, String)>,
}

impl Ssh {
    pub(crate) fn command(&self, args: &[String]) -> Command {
        let mut command = Command::new(&self.program);
        command.args(args).env_clear().envs(self.env.iter().cloned());
        if let Some((_, home)) = self.env.iter().find(|(key, _)| key == "HOME") {
            command.current_dir(home);
        }
        // A group of its own, so what the person's configuration starts beside it (a ProxyCommand) ends with it.
        #[cfg(unix)]
        command.process_group(0);
        command
    }
}

/// What ssh's words mean, in the app's own.
pub(crate) fn reason(machine: &Machine, words: &str) -> Failure {
    let host = &machine.address.host;
    if words.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        return Failure::new(
            "machineKeyChanged",
            &format!("{host} has a different key than the one this Mac knows, so nothing was opened. Ask whoever runs it whether the key was changed."),
        );
    }
    if words.contains("Host key verification failed") {
        return Failure::new(
            "machineUnknown",
            &format!("This Mac doesn’t know {host} yet. Connect once in a terminal and check its key there, then try again."),
        );
    }
    if words.contains("Permission denied") || words.contains("Too many authentication failures") {
        return Failure::new(
            "machineAsks",
            &format!("{host} asks for a password or a code. Vix Code connects in the background here, where ssh can’t ask you. Set up a key for it, or unlock yours with ssh-add, then try again."),
        );
    }
    if words.contains("Could not resolve hostname") {
        return Failure::new("machineNotFound", &format!("This Mac can’t find a machine named {host}."));
    }
    Failure::new(
        "machineAway",
        &format!("{host} didn’t answer. Check that it’s on and that you can reach it."),
    )
}

/// One `ssh -W` and its group, ended when the last user of its stream is gone or its port closes.
struct Stream {
    gate: Arc<Gate>,
    group: i32,
    /// What it wrote to standard error, once it closed that.
    words: watch::Receiver<Option<String>>,
    // Unread until this is dropped, so the group's id stays this child's own for as long as it may be signalled.
    _child: Child,
}

impl Drop for Stream {
    fn drop(&mut self) {
        let mut groups = self.gate.groups.lock().unwrap();
        if groups.remove(&self.group) {
            hang_up(self.group);
        }
    }
}

pub(crate) fn hang_up(group: i32) {
    #[cfg(unix)]
    if group > 1 {
        unsafe {
            libc::killpg(group, libc::SIGTERM);
        }
    }
    #[cfg(not(unix))]
    let _ = group;
}

/// One open port: its listener's rules and what it started.
struct Gate {
    machine: Machine,
    remote: u16,
    ssh: Ssh,
    /// `<random>.localhost:<port>`, the only name it answers to.
    authority: String,
    key: String,
    /// One-time addresses: where each leads, and until when.
    entries: Mutex<HashMap<String, (String, Instant)>>,
    streams: Arc<Semaphore>,
    groups: Mutex<HashSet<i32>>,
    closed: watch::Sender<bool>,
}

fn random() -> Result<String, Failure> {
    use ring::rand::SecureRandom;
    let mut bytes = [0u8; 32];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| Failure::new("portFailed", "Vix Code couldn’t open the port."))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Whether a request carries the key, looking at every byte whatever the first difference.
fn is_key(given: &str, key: &str) -> bool {
    given.len() == key.len() && given.bytes().zip(key.bytes()).fold(0, |found, (a, b)| found | (a ^ b)) == 0
}

fn page(status: StatusCode, text: &str) -> Response<Body> {
    let mut response = Response::new(Either::Right(Full::new(Bytes::from(format!("{text}\n")))));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

impl Gate {
    /// Takes the key out of the request's cookies; whether it was there.
    fn take_key(&self, request: &mut Request<Incoming>) -> bool {
        let mut found = false;
        let mut others = Vec::new();
        for header in request.headers().get_all(COOKIE) {
            for pair in header.as_bytes().split(|&b| b == b';').map(<[u8]>::trim_ascii) {
                match pair.strip_prefix(COOKIE_NAME.as_bytes()).and_then(|rest| rest.strip_prefix(b"=")) {
                    Some(value) => found |= std::str::from_utf8(value).is_ok_and(|value| is_key(value, &self.key)),
                    None if !pair.is_empty() => others.push(pair.to_vec()),
                    None => {}
                }
            }
        }
        request.headers_mut().remove(COOKIE);
        if let Ok(value) = HeaderValue::from_bytes(&others.join(&b"; "[..])) {
            if !others.is_empty() {
                request.headers_mut().insert(COOKIE, value);
            }
        }
        found
    }

    /// The window's first request: its one-time address becomes the key and the page it asked for.
    fn enter(&self, ticket: &str) -> Option<Response<Body>> {
        let (to, until) = self.entries.lock().unwrap().remove(ticket)?;
        if Instant::now() > until {
            return None;
        }
        let mut response = page(StatusCode::SEE_OTHER, "");
        let headers = response.headers_mut();
        headers.insert(LOCATION, HeaderValue::from_str(&to).ok()?);
        headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
        let cookie = format!("{COOKIE_NAME}={}; Path=/; HttpOnly; SameSite=Lax", self.key);
        headers.insert(SET_COOKIE, HeaderValue::from_str(&cookie).ok()?);
        Some(response)
    }

    /// A one-time address for `url`, which is on this port.
    fn entry(&self, url: &Url) -> Option<Url> {
        let ticket = random().ok()?;
        // The whole address: on its own, a path like `//other.site` would lead there.
        let to = format!("http://{}{}", self.authority, &url[url::Position::BeforePath..]);
        let mut entries = self.entries.lock().unwrap();
        entries.retain(|_, (_, until)| Instant::now() <= *until);
        entries.insert(ticket.clone(), (to, Instant::now() + ENTRY_FOR));
        Url::parse(&format!("http://{}{ENTRY}{ticket}", self.authority)).ok()
    }

    fn start(self: &Arc<Self>) -> std::io::Result<(Stream, impl hyper::rt::Read + hyper::rt::Write + Send + Unpin + 'static)> {
        let mut command = self.ssh.command(&self.machine.stream_args(self.remote));
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // Under the lock, so a port that closes meanwhile either refuses this or ends it.
        let mut groups = self.groups.lock().unwrap();
        if *self.closed.borrow() {
            return Err(std::io::ErrorKind::ConnectionAborted.into());
        }
        let mut child = command.spawn()?;
        let group = child.id().and_then(|id| i32::try_from(id).ok()).unwrap_or(0);
        groups.insert(group);
        drop(groups);
        let missing = || std::io::Error::from(std::io::ErrorKind::BrokenPipe);
        let pipes = child.stdin.take().zip(child.stdout.take()).zip(child.stderr.take());
        let (told, words) = watch::channel(None);
        let stream = Stream {
            gate: self.clone(),
            group,
            words,
            _child: child,
        };
        let ((stdin, stdout), stderr) = pipes.ok_or_else(missing)?;
        tokio::spawn(async move {
            let mut words = Vec::new();
            let _ = stderr.take(MAX_WORDS).read_to_end(&mut words).await;
            let _ = told.send(Some(String::from_utf8_lossy(&words).into_owned()));
        });
        Ok((stream, TokioIo::new(tokio::io::join(stdout, stdin))))
    }

    /// Why a stream gave no answer.
    async fn trouble(&self, stream: &Stream) -> Response<Body> {
        let mut words = stream.words.clone();
        let words = match timeout(Duration::from_secs(2), words.wait_for(Option::is_some)).await {
            Ok(Ok(words)) => words.clone().unwrap_or_default(),
            _ => String::new(),
        };
        let host = &self.machine.address.host;
        if words.contains("open failed") || words.contains("stdio forwarding failed") {
            let text = format!(
                "Nothing answers at port {} on {host}. Start the dev server there: this page tries again by itself.",
                self.remote
            );
            let mut response = page(StatusCode::BAD_GATEWAY, &text);
            response.headers_mut().insert(REFRESH, HeaderValue::from_static("5"));
            return response;
        }
        let text = if words.trim().is_empty() {
            format!(
                "What runs at port {} on {host} closed the connection without an answer. If it needs https, Vix Code can’t open it.",
                self.remote
            )
        } else {
            reason(&self.machine, &words).message
        };
        page(StatusCode::BAD_GATEWAY, &text)
    }

    fn close(&self) {
        self.closed.send_replace(true);
        for group in self.groups.lock().unwrap().drain() {
            hang_up(group);
        }
    }
}

/// A browser connection's stream to the machine, kept between its requests.
struct Upstream {
    sender: SendRequest<Incoming>,
    stream: Arc<Stream>,
    _slot: tokio::sync::OwnedSemaphorePermit,
}

async fn connect(gate: &Arc<Gate>) -> Result<Upstream, Response<Body>> {
    let busy = |_| {
        page(
            StatusCode::SERVICE_UNAVAILABLE,
            "Too many connections to this port are open. Reload to try again.",
        )
    };
    let slot = timeout(Duration::from_secs(30), gate.streams.clone().acquire_owned())
        .await
        .map_err(|_| busy(()))?
        .map_err(|_| busy(()))?;
    let failed = || page(StatusCode::BAD_GATEWAY, "Vix Code couldn’t start ssh.");
    let (stream, io) = gate.start().map_err(|_| failed())?;
    let stream = Arc::new(stream);
    let (sender, connection) = hyper::client::conn::http1::handshake(io).await.map_err(|_| failed())?;
    let mut closed = gate.closed.subscribe();
    let held = stream.clone();
    tokio::spawn(async move {
        tokio::select! {
            _ = closed.wait_for(|closed| *closed) => (),
            _ = connection.with_upgrades() => (),
        }
        drop(held);
    });
    Ok(Upstream {
        sender,
        stream,
        _slot: slot,
    })
}

async fn answer(gate: &Arc<Gate>, upstream: &tokio::sync::Mutex<Option<Upstream>>, mut request: Request<Incoming>) -> Response<Body> {
    let refused = || {
        page(
            StatusCode::FORBIDDEN,
            "This address opens only in Vix Code’s own browser window. Open the port again from its terminal in Vix Code.",
        )
    };
    let mut hosts = request.headers().get_all(HOST).iter();
    let named = hosts
        .next()
        .is_some_and(|host| host.as_bytes().eq_ignore_ascii_case(gate.authority.as_bytes()))
        && hosts.next().is_none();
    if !named || request.method() == Method::CONNECT || request.uri().authority().is_some() || !request.uri().path().starts_with('/') {
        return refused();
    }
    if let Some(ticket) = request.uri().path().strip_prefix(ENTRY) {
        return gate.enter(ticket).unwrap_or_else(refused);
    }
    if !gate.take_key(&mut request) {
        return refused();
    }

    // One request at a time on a browser's connection, so nothing else waits for this lock.
    let mut kept = upstream.lock().await;
    let mut last = kept.take();
    if let Some(held) = &mut last {
        // Its ssh ended meanwhile: the connection was lost, or the dev server restarted.
        if held.sender.ready().await.is_err() {
            last = None;
        }
    }
    let mut current = match last {
        Some(current) => current,
        None => match connect(gate).await {
            Ok(current) => current,
            Err(response) => return response,
        },
    };
    let browser = prepare_headers(request.headers_mut()).then(|| hyper::upgrade::on(&mut request));
    let Ok(mut response) = current.sender.send_request(request).await else {
        return gate.trouble(&current.stream).await;
    };
    let websocket = prepare_headers(response.headers_mut());
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        *kept = Some(current);
        return response.map(Either::Left);
    }
    let Some(browser) = browser.filter(|_| websocket) else {
        return page(StatusCode::BAD_GATEWAY, "The dev server gave an answer Vix Code can’t pass on.");
    };
    let machine = hyper::upgrade::on(&mut response);
    let mut closed = gate.closed.subscribe();
    tokio::spawn(async move {
        // Held until the socket ends, with its ssh.
        let _held = current;
        let Ok((browser, machine)) = tokio::try_join!(browser, machine) else {
            return;
        };
        let (mut browser, mut machine) = (TokioIo::new(browser), TokioIo::new(machine));
        tokio::select! {
            _ = closed.wait_for(|closed| *closed) => (),
            _ = tokio::io::copy_bidirectional(&mut browser, &mut machine) => (),
        }
    });
    response.map(Either::Left)
}

async fn serve(listener: TcpListener, gate: Arc<Gate>) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let mut closed = gate.closed.subscribe();
    loop {
        let accepted = tokio::select! {
            _ = closed.wait_for(|closed| *closed) => return,
            accepted = async {
                let slot = slots.clone().acquire_owned().await;
                (slot, listener.accept().await)
            } => accepted,
        };
        let (Ok(slot), Ok((stream, _))) = accepted else {
            // Back off when the process is out of file descriptors.
            tokio::time::sleep(Duration::from_millis(250)).await;
            continue;
        };
        let (gate, mut closed) = (gate.clone(), gate.closed.subscribe());
        tokio::spawn(async move {
            let _slot = slot;
            let upstream = tokio::sync::Mutex::new(None);
            let service = service_fn(|request| async { Ok::<_, Infallible>(answer(&gate, &upstream, request).await) });
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(60))
                .max_buf_size(64 * 1024)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            tokio::select! {
                _ = closed.wait_for(|closed| *closed) => (),
                _ = connection => (),
            }
        });
    }
}

/// Listens on 127.0.0.1 alone. The same port of `::1` is kept but never listened on: a browser tries both for a
/// `.localhost` name, and no other program may answer there in its place.
fn listen() -> std::io::Result<(TcpListener, Option<tokio::net::TcpSocket>)> {
    let mut last = std::io::Error::from(std::io::ErrorKind::AddrInUse);
    for _ in 0..16 {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let kept = tokio::net::TcpSocket::new_v6().and_then(|socket| {
            socket.bind((std::net::Ipv6Addr::LOCALHOST, port).into())?;
            Ok(socket)
        });
        match kept {
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => last = error,
            // This computer has no `::1`, so nothing can answer there.
            kept => return Ok((TcpListener::from_std(listener)?, kept.ok())),
        }
    }
    Err(last)
}

struct OpenPort {
    page: Uuid,
    gate: Arc<Gate>,
    _kept: Option<tokio::net::TcpSocket>,
}

impl Drop for OpenPort {
    fn drop(&mut self) {
        self.gate.close();
    }
}

/// One open port as the window lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct PortInfo {
    port: u16,
}

type Closing = Box<dyn Fn(Uuid, Option<&Url>) + Send + Sync>;

/// Every open port, by its terminal's page.
#[derive(Default)]
pub(crate) struct Ports {
    open: Mutex<Vec<OpenPort>>,
    /// Closes a page's browser windows, or those at one port's address.
    closing: OnceLock<Closing>,
}

impl Ports {
    pub(crate) fn for_app(app: &AppHandle) -> Arc<Self> {
        let ports = Ports::default();
        let app = app.clone();
        let _ = ports.closing.set(Box::new(move |page, address| match address {
            Some(address) => browser::close_pages(&app, page, address),
            None => browser::close_lane(&app, page),
        }));
        Arc::new(ports)
    }

    pub(crate) fn list(&self, page: Uuid) -> Vec<PortInfo> {
        let open = self.open.lock().unwrap();
        open.iter()
            .filter(|port| port.page == page)
            .map(|port| PortInfo { port: port.gate.remote })
            .collect()
    }

    /// The machine's address a page's open port leads to.
    fn reached(&self, page: Uuid, remote: u16) -> Option<Address> {
        let open = self.open.lock().unwrap();
        let port = open.iter().find(|port| port.page == page && port.gate.remote == remote)?;
        Some(port.gate.machine.address.clone())
    }

    /// The port's own address, for `path`.
    fn address(&self, page: Uuid, remote: u16, path: &str) -> Option<Url> {
        let open = self.open.lock().unwrap();
        let port = open.iter().find(|port| port.page == page && port.gate.remote == remote)?;
        Url::parse(&format!("http://{}{path}", port.gate.authority)).ok()
    }

    /// Opens `remote` for a page, unless it is open. `still`: whether the page is there, asked once nothing can close it
    /// in between.
    async fn start(
        &self,
        page: Uuid,
        machine: Machine,
        machines: &Machines,
        env: Vec<(String, String)>,
        remote: u16,
        still: impl Fn() -> bool,
    ) -> Result<(), Failure> {
        if remote == 0 {
            return Err(Failure::invalid("The port has to be a number from 1 to 65535."));
        }
        if let Some(there) = self.reached(page, remote) {
            return if there.same_connection(&machine.address) {
                Ok(())
            } else {
                Err(Failure::invalid(&format!(
                    "Port {remote} is open here on {}. Close it to open the one on {}.",
                    there.host, machine.address.host
                )))
            };
        }
        if self.list(page).len() >= MAX_PORTS {
            return Err(Failure::invalid("Close one of this terminal’s ports to open another."));
        }
        let ssh = Ssh {
            program: machines.ssh.clone(),
            env,
        };
        probe(&ssh, &machine).await?;
        let failed = |_| Failure::new("portFailed", "Vix Code couldn’t open the port.");
        let (listener, kept) = listen().map_err(failed)?;
        let local = listener.local_addr().map_err(failed)?.port();
        let gate = Arc::new(Gate {
            machine,
            remote,
            ssh,
            authority: format!("{}.localhost:{local}", Uuid::new_v4().simple()),
            key: random()?,
            entries: Default::default(),
            streams: Arc::new(Semaphore::new(MAX_STREAMS)),
            groups: Default::default(),
            closed: watch::channel(false).0,
        });
        let mut open = self.open.lock().unwrap();
        if !still() {
            return Err(Failure::new("terminalNotFound", "That terminal isn't open."));
        }
        // Asked twice at once: the first one stays.
        if !open.iter().any(|port| port.page == page && port.gate.remote == remote) {
            tokio::spawn(serve(listener, gate.clone()));
            open.push(OpenPort { page, gate, _kept: kept });
        }
        Ok(())
    }

    /// Closes a page's ports and its browser windows, or every page's.
    pub(crate) fn close(&self, page: Option<Uuid>) {
        let mut open = self.open.lock().unwrap();
        let (closed, kept): (Vec<_>, Vec<_>) = open.drain(..).partition(|port| page.is_none_or(|page| port.page == page));
        *open = kept;
        drop(open);
        let pages: HashSet<Uuid> = closed.iter().map(|port| port.page).collect();
        drop(closed);
        if let Some(closing) = self.closing.get() {
            pages.into_iter().for_each(|page| closing(page, None));
        }
    }

    /// Closes those of a page's ports whose address it no longer has a use for, and their windows: it reconnected at
    /// another one.
    pub(crate) fn keep(&self, page: Uuid, still: impl Fn(&Address) -> bool) {
        let mut open = self.open.lock().unwrap();
        let (kept, gone): (Vec<_>, Vec<_>) = open
            .drain(..)
            .partition(|port| port.page != page || still(&port.gate.machine.address));
        *open = kept;
        drop(open);
        for port in gone {
            let address = Url::parse(&format!("http://{}/", port.gate.authority)).ok();
            drop(port);
            if let Some((closing, address)) = self.closing.get().zip(address) {
                closing(page, Some(&address));
            }
        }
    }

    fn close_port(&self, page: Uuid, remote: u16) {
        let mut open = self.open.lock().unwrap();
        open.retain(|port| !(port.page == page && port.gate.remote == remote));
    }

    /// What a new browser window of `owner` loads for `url`: a one-time address when that is one of the owner's own open
    /// ports, `url` itself otherwise. Only a machine's page owns a port, so no lane's browser is ever given a way in.
    pub(crate) fn entry(&self, owner: Uuid, url: &Url) -> Url {
        let open = self.open.lock().unwrap();
        let gate = open.iter().find(|port| port.page == owner && is_on(url, &port.gate.authority));
        gate.and_then(|port| port.gate.entry(url)).unwrap_or_else(|| url.clone())
    }
}

/// Whether `url` is plain http at `authority`.
fn is_on(url: &Url, authority: &str) -> bool {
    url.scheme() == "http"
        && url.username().is_empty()
        && url.password().is_none()
        && url[url::Position::BeforeHost..url::Position::AfterPort] == *authority
}

/// Connects once in the background and ends, to say plainly why a port can't open.
async fn probe(ssh: &Ssh, machine: &Machine) -> Result<(), Failure> {
    let mut command = ssh.command(&machine.probe_args());
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let away = || reason(machine, "");
    let mut child = command
        .spawn()
        .map_err(|_| Failure::new("sshMissing", "Vix Code couldn’t start ssh."))?;
    let mut words = Vec::new();
    let told = child.stderr.take();
    let ended = timeout(PROBE_FOR, async {
        if let Some(told) = told {
            let _ = told.take(MAX_WORDS).read_to_end(&mut words).await;
        }
        child.wait().await
    })
    .await;
    match ended {
        // Any other code is what the command gave, so ssh got through.
        Ok(Ok(status)) if status.code().is_some_and(|code| code != 255) => Ok(()),
        Ok(_) => Err(reason(machine, &String::from_utf8_lossy(&words))),
        Err(_) => Err(away()),
    }
}

/// Opens `remote` of `machine`, as the page or the tab asked reaches it, and shows `path` there: in its window when it has one, else in a new one.
async fn show(app: &AppHandle, page: Uuid, machine: Machine, remote: u16, path: Option<&str>) -> Result<(), Failure> {
    let terminals = app.state::<Arc<Terminals>>();
    let (ports, machines) = (app.state::<Arc<Ports>>(), app.state::<Arc<Machines>>());
    let reached = machine.address.clone();
    let env = crate::machine::environment(&|key| std::env::var(key).ok());
    ports
        .start(page, machine, &machines, env, remote, || terminals.page_reaches(page, &reached))
        .await?;
    let address = ports
        .address(page, remote, path.unwrap_or("/"))
        .ok_or_else(|| Failure::new("portFailed", "Vix Code couldn’t open the port."))?;
    browser::show_page(app, page, address, path.is_some())
}

/// A web address a machine's terminal printed: one of that machine's own ports opens here, in the built-in browser.
/// False for any other address.
pub(crate) async fn open_link(app: &AppHandle, tab: Uuid, link: &Url) -> Result<bool, Failure> {
    let Some((page, machine)) = app.state::<Arc<Terminals>>().machine_page_of(tab) else {
        return Ok(false);
    };
    let Some(port) = own_port(link) else { return Ok(false) };
    if link.scheme() != "http" {
        return Err(Failure::invalid("Vix Code opens a machine’s http addresses, not https ones."));
    }
    show(app, page, machine, port, Some(&link[url::Position::BeforePath..]))
        .await
        .map(|()| true)
}

/// The port of an address that means "this computer" where it was printed.
fn own_port(link: &Url) -> Option<u16> {
    let own = match link.host()? {
        url::Host::Domain(name) => name == "localhost" || name.ends_with(".localhost"),
        url::Host::Ipv4(ip) => ip.is_loopback() || ip.is_unspecified(),
        url::Host::Ipv6(ip) => ip.is_loopback() || ip.is_unspecified(),
    };
    own.then(|| link.port_or_known_default()).flatten()
}

// MARK: Commands

#[tauri::command]
pub(crate) async fn machine_ports(ports: State<'_, Arc<Ports>>, page: Uuid) -> Result<Vec<PortInfo>, Failure> {
    Ok(ports.list(page))
}

/// Opens a port of the page's machine, or shows the window it already has.
#[tauri::command]
pub(crate) async fn machine_port_open(app: AppHandle, page: Uuid, port: u16) -> Result<Vec<PortInfo>, Failure> {
    let machine = app.state::<Arc<Terminals>>().page_machine(page)?;
    show(&app, page, machine, port, None).await?;
    Ok(app.state::<Arc<Ports>>().list(page))
}

#[tauri::command]
pub(crate) async fn machine_port_close(app: AppHandle, page: Uuid, port: u16) -> Result<Vec<PortInfo>, Failure> {
    let ports = app.state::<Arc<Ports>>();
    let address = ports.address(page, port, "/");
    ports.close_port(page, port);
    if let Some(address) = address {
        browser::close_pages(&app, page, &address);
    }
    Ok(ports.list(page))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::machine::stand_in::{address, StandIn};
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpStream;

    const DEADLINE: Duration = Duration::from_secs(10);

    struct Fixture {
        stand_in: StandIn,
        machines: Arc<Machines>,
        machine: Machine,
        ports: Ports,
    }

    fn fixture() -> Fixture {
        let stand_in = StandIn::new();
        let machines = stand_in.machines();
        let machine = machines.add(address("build-box")).unwrap();
        Fixture {
            stand_in,
            machines,
            machine,
            ports: Ports::default(),
        }
    }

    impl Fixture {
        async fn start(&self, page: Uuid, remote: u16) -> Result<(), Failure> {
            let env = vec![
                ("HOME".into(), self.stand_in.root.to_str().unwrap().into()),
                ("PATH".into(), "/usr/bin:/bin".into()),
            ];
            self.ports
                .start(page, self.machine.clone(), &self.machines, env, remote, || true)
                .await
        }

        /// The stand-in's `-W` leads to this listener.
        async fn dev_server(&self) -> TcpListener {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            std::fs::write(self.stand_in.root.join("port"), port.to_string()).unwrap();
            listener
        }

        fn url(&self, page: Uuid, path: &str) -> Url {
            self.ports.address(page, 5173, path).unwrap()
        }

        fn streams(&self) -> usize {
            self.stand_in.calls().iter().filter(|call| call.contains(&"-W".into())).count()
        }
    }

    async fn open(url: &Url) -> TcpStream {
        TcpStream::connect((Ipv4Addr::LOCALHOST, url.port().unwrap())).await.unwrap()
    }

    async fn head(socket: &mut TcpStream) -> String {
        let read = async {
            let mut bytes = Vec::new();
            while !bytes.ends_with(b"\r\n\r\n") {
                bytes.push(socket.read_u8().await.unwrap());
            }
            String::from_utf8(bytes).unwrap()
        };
        timeout(DEADLINE, read).await.unwrap()
    }

    /// A whole exchange with `headers` after the host, or with another host when they name one.
    async fn get(url: &Url, headers: &str) -> String {
        let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
        let host = if headers.starts_with("Host:") {
            String::new()
        } else {
            format!("Host: {host}\r\n")
        };
        let mut socket = open(url).await;
        let request = format!(
            "GET {} HTTP/1.1\r\n{host}{headers}Connection: close\r\n\r\n",
            &url[url::Position::BeforePath..]
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut reply = String::new();
        timeout(DEADLINE, socket.read_to_string(&mut reply)).await.unwrap().unwrap();
        reply
    }

    /// What the page's own window does: the one-time address, then the key it was given.
    async fn key(f: &Fixture, page: Uuid) -> String {
        let reply = get(&f.ports.entry(page, &f.url(page, "/")), "").await;
        let cookie = reply.lines().find_map(|line| line.strip_prefix("set-cookie: ")).unwrap();
        cookie.split(';').next().unwrap().to_owned()
    }

    #[tokio::test]
    async fn only_the_window_with_the_key_reaches_the_machine() {
        let f = fixture();
        let server = f.dev_server().await;
        let page = Uuid::new_v4();
        f.start(page, 5173).await.unwrap();
        let url = f.url(page, "/app?q=1");

        // Another program of this Mac's, a lane's browser and a guess: refused, and no ssh starts for them.
        let host = url[url::Position::BeforeHost..url::Position::AfterPort].to_owned();
        let port = url.port().unwrap();
        for headers in [
            String::new(),
            "Cookie: vixcode-port=\r\n".into(),
            format!("Cookie: vixcode-port={}\r\n", "0".repeat(64)),
            format!("Host: 127.0.0.1:{port}\r\n"),
            format!("Host: localhost:{port}\r\n"),
            format!("Host: {host}\r\nHost: {host}\r\n"),
        ] {
            assert!(get(&url, &headers).await.starts_with("HTTP/1.1 403"), "{headers}");
        }
        let guess = f.url(page, "/__vixcode/open/00");
        assert!(get(&guess, "").await.starts_with("HTTP/1.1 403"));
        assert_eq!(f.streams(), 0);

        // A window of any other owner is given the address as it is; the page's own a one-time address.
        assert_eq!(f.ports.entry(Uuid::new_v4(), &url), url);
        let elsewhere = Url::parse("https://example.test/").unwrap();
        assert_eq!(f.ports.entry(page, &elsewhere), elsewhere);
        let entry = f.ports.entry(page, &url);
        let reply = get(&entry, "").await;
        assert!(
            reply.starts_with("HTTP/1.1 303") && reply.contains(&format!("\r\nlocation: http://{host}/app?q=1\r\n")),
            "{reply}"
        );
        assert!(reply.contains("; Path=/; HttpOnly; SameSite=Lax\r\n"));
        assert!(get(&entry, "").await.starts_with("HTTP/1.1 403"), "once");
        let slashes = f.ports.entry(page, &f.url(page, "//example.test/"));
        let reply = get(&slashes, "").await;
        assert!(
            reply.contains(&format!("\r\nlocation: http://{host}//example.test/\r\n")),
            "{reply}"
        );

        let key = key(&f, page).await;
        let served = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let request = head(&mut socket).await;
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello")
                .await
                .unwrap();
            request
        });
        let reply = get(&url, &format!("Cookie: a=1; {key}; b=2\r\n")).await;
        assert!(reply.starts_with("HTTP/1.1 200") && reply.ends_with("hello"), "{reply}");
        let request = served.await.unwrap();
        assert!(request.starts_with("GET /app?q=1 HTTP/1.1\r\n"));
        assert!(request.contains("cookie: a=1; b=2\r\n"), "{request}");
        assert!(!request.contains("vixcode-port"), "the key stays on this Mac");
        // The key of one port is no key to another.
        f.start(page, 3000).await.unwrap();
        let other = f.ports.address(page, 3000, "/").unwrap();
        assert!(get(&other, &format!("Cookie: {key}\r\n")).await.starts_with("HTTP/1.1 403"));

        let calls = f.stand_in.calls();
        assert!(
            calls.iter().all(|call| call.contains(&"BatchMode=yes".into())),
            "nothing in the background may ask"
        );
        assert!(f.stand_in.variables().iter().flatten().all(|name| !name.contains("ASKPASS")));
    }

    #[tokio::test]
    async fn one_connection_keeps_its_ssh_and_live_reload_ends_with_the_port() {
        let f = fixture();
        let server = f.dev_server().await;
        let page = Uuid::new_v4();
        f.start(page, 5173).await.unwrap();
        let url = f.url(page, "/");
        let host = url[url::Position::BeforeHost..url::Position::AfterPort].to_owned();
        let key = key(&f, page).await;
        let mut browser = open(&url).await;
        let mut machine = None;
        for _ in 0..2 {
            let request = format!("GET / HTTP/1.1\r\nHost: {host}\r\nCookie: {key}\r\n\r\n");
            browser.write_all(request.as_bytes()).await.unwrap();
            let socket = match &mut machine {
                Some(socket) => socket,
                None => machine.insert(server.accept().await.unwrap().0),
            };
            head(socket).await;
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").await.unwrap();
            assert!(head(&mut browser).await.starts_with("HTTP/1.1 200"));
        }
        assert_eq!(f.streams(), 1);

        let upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\n";
        let request = format!("GET /reload HTTP/1.1\r\nHost: {host}\r\nCookie: {key}\r\n{upgrade}\r\n");
        browser.write_all(request.as_bytes()).await.unwrap();
        let mut machine = machine.unwrap();
        assert!(head(&mut machine).await.to_lowercase().contains("upgrade: websocket"));
        let reply = format!("HTTP/1.1 101 Switching Protocols\r\n{upgrade}\r\nreload");
        machine.write_all(reply.as_bytes()).await.unwrap();
        assert!(head(&mut browser).await.starts_with("HTTP/1.1 101"));
        let mut word = [0; 6];
        timeout(DEADLINE, browser.read_exact(&mut word)).await.unwrap().unwrap();
        assert_eq!(&word, b"reload");

        // Closing the port ends the listener, the socket and its ssh with everything that started beside it.
        let groups: Vec<i32> = f.ports.open.lock().unwrap()[0]
            .gate
            .groups
            .lock()
            .unwrap()
            .iter()
            .copied()
            .collect();
        assert_eq!(groups.len(), 1);
        f.ports.close(Some(page));
        assert_eq!(timeout(DEADLINE, browser.read(&mut word)).await.unwrap().unwrap(), 0);
        assert_eq!(timeout(DEADLINE, machine.read(&mut word)).await.unwrap().unwrap(), 0);
        timeout(DEADLINE, async {
            while unsafe { libc::killpg(groups[0], 0) } == 0 || TcpStream::connect((Ipv4Addr::LOCALHOST, url.port().unwrap())).await.is_ok()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("ssh and the listener end");
        assert!(f.ports.list(page).is_empty());
    }

    #[tokio::test]
    async fn a_port_where_nothing_answers_says_so_and_a_restarted_server_works_again() {
        let f = fixture();
        let page = Uuid::new_v4();
        f.start(page, 5173).await.unwrap();
        let url = f.url(page, "/");
        let cookie = format!("Cookie: {}\r\n", key(&f, page).await);
        drop(f.dev_server().await);
        let reply = get(&url, &cookie).await;
        assert!(reply.starts_with("HTTP/1.1 502"), "{reply}");
        assert!(reply.contains("Nothing answers at port 5173 on build-box."), "{reply}");
        // Lost, then back: the same port, without opening it again.
        f.stand_in.says("ssh: connect to host build-box port 22: Operation timed out\n");
        assert!(get(&url, &cookie).await.contains("build-box didn’t answer."));
        std::fs::remove_file(f.stand_in.root.join("says")).unwrap();
        let server = f.dev_server().await;
        tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            head(&mut socket).await;
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nback").await.unwrap();
        });
        assert!(get(&url, &cookie).await.ends_with("back"));
    }

    #[tokio::test]
    async fn a_machine_that_would_ask_opens_no_port_and_says_what_to_do() {
        let f = fixture();
        let page = Uuid::new_v4();
        for (words, reason) in [
            (
                "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.\n",
                "machineKeyChanged",
            ),
            ("Host key verification failed.\n", "machineUnknown"),
            ("ada@build-box: Permission denied (publickey,password).\n", "machineAsks"),
            (
                "ssh: Could not resolve hostname build-box: nodename nor servname provided\n",
                "machineNotFound",
            ),
            ("ssh: connect to host build-box port 22: Connection refused\n", "machineAway"),
        ] {
            f.stand_in.says(words);
            let refused = f.start(page, 5173).await.unwrap_err();
            assert_eq!(refused.reason, reason);
            assert!(
                !refused.message.contains("nodename") && !refused.message.contains("publickey"),
                "never ssh's own words"
            );
        }
        assert!(f.ports.list(page).is_empty());
        std::fs::remove_file(f.stand_in.root.join("says")).unwrap();
        assert_eq!(f.start(page, 0).await.unwrap_err().reason, "invalidInput");
        for port in 5173..5173 + MAX_PORTS as u16 {
            f.start(page, port).await.unwrap();
            f.start(page, port).await.unwrap();
        }
        assert_eq!(f.ports.list(page).len(), MAX_PORTS, "each once");
        assert_eq!(f.start(page, 80).await.unwrap_err().reason, "invalidInput");
        // Its terminal closed while the machine was asked: no port is left behind.
        let gone = f
            .ports
            .start(Uuid::new_v4(), f.machine.clone(), &f.machines, Vec::new(), 5173, || false);
        assert_eq!(gone.await.unwrap_err().reason, "terminalNotFound");
    }

    #[tokio::test]
    async fn it_listens_on_127_0_0_1_alone_and_keeps_the_other_loopback() {
        let (listener, kept) = listen().unwrap();
        let address = listener.local_addr().unwrap();
        assert_eq!(address.ip(), Ipv4Addr::LOCALHOST);
        if kept.is_some() {
            let taken = std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, address.port()));
            assert_eq!(taken.unwrap_err().kind(), std::io::ErrorKind::AddrInUse);
        }
    }

    #[test]
    fn only_an_address_of_the_machine_itself_is_its_own_port() {
        for (link, port) in [
            ("http://localhost:5173/app", Some(5173)),
            ("http://127.0.0.1/", Some(80)),
            ("http://0.0.0.0:3000", Some(3000)),
            ("http://[::1]:8080/", Some(8080)),
            ("https://localhost/", Some(443)),
            ("http://build-box:5173/", None),
            ("http://localhost.example.test/", None),
        ] {
            assert_eq!(own_port(&Url::parse(link).unwrap()), port, "{link}");
        }
    }

    #[tokio::test]
    async fn a_terminals_ports_close_with_it_with_the_window_and_at_quit() {
        use crate::terminal::{NativePty, Shell, Size, Terminals};
        let f = fixture();
        let ports = Arc::new(f.ports);
        let home = f.stand_in.root.to_str().unwrap().to_owned();
        let shell = Shell {
            program: "/bin/sh".into(),
            args: Vec::new(),
        };
        let variables = Box::new(move |key: &str| (key == "HOME").then(|| home.clone()));
        let terminals =
            Terminals::new(None, Box::new(NativePty), Arc::new(|_| ()), shell, variables).with_machines(f.machines.clone(), ports.clone());
        let size = Size { cols: 80, rows: 24 };
        let machine = f.machine.id;
        type Way<'a> = &'a dyn Fn(&Terminals, Uuid, Uuid);
        let ways: [Way; 5] = [
            &|terminals, _, tab| terminals.close(tab).unwrap(),
            &|terminals, page, _| terminals.forget_lane(page),
            &|terminals, _, _| terminals.forget_machine(machine),
            &|terminals, _, _| terminals.close_all(),
            &|terminals, _, _| terminals.close_all_at_quit(Duration::from_millis(200)),
        ];
        for way in ways {
            let (page, tab, _) = terminals.open_machine(f.machine.id, None, size).await.unwrap();
            assert_eq!(terminals.machine_page_of(tab), Some((page, f.machine.clone())));
            let machine = terminals.page_machine(page).unwrap();
            ports.start(page, machine, &f.machines, Vec::new(), 5173, || true).await.unwrap();
            assert_eq!(ports.list(page).len(), 1);
            way(&terminals, page, tab);
            assert!(ports.list(page).is_empty());
        }
    }

    #[tokio::test]
    async fn a_port_stays_on_the_address_it_was_opened_at_until_its_terminal_reconnects() {
        use crate::terminal::{NativePty, Shell, Size};
        use crate::terminal_launch::Launch;
        let f = fixture();
        let ports = Arc::new(Ports::default());
        let closed = Arc::new(Mutex::new(Vec::new()));
        let windows = closed.clone();
        let _ = ports.closing.set(Box::new(move |page, address| {
            windows.lock().unwrap().push((page, address.cloned()))
        }));
        let home = f.stand_in.root.to_str().unwrap().to_owned();
        let shell = Shell {
            program: "/bin/sh".into(),
            args: Vec::new(),
        };
        let variables = Box::new(move |key: &str| (key == "HOME").then(|| home.clone()));
        let terminals =
            Terminals::new(None, Box::new(NativePty), Arc::new(|_| ()), shell, variables).with_machines(f.machines.clone(), ports.clone());
        let size = Size { cols: 80, rows: 24 };
        let (page, tab, _) = terminals.open_machine(f.machine.id, None, size).await.unwrap();
        let open = |remote| {
            let machine = terminals.page_machine(page).unwrap();
            ports.start(page, machine, &f.machines, Vec::new(), remote, || true)
        };
        open(5173).await.unwrap();
        let first = ports.address(page, 5173, "/").unwrap();
        let elsewhere = ports.start(Uuid::new_v4(), f.machine.clone(), &f.machines, Vec::new(), 5173, || true);
        elsewhere.await.unwrap();

        f.machines.edit(f.machine.id, address("studio")).unwrap();
        assert_eq!(ports.address(page, 5173, "/"), Some(first.clone()), "what is open stays");
        // Another one of the same terminal is where that terminal is.
        open(3000).await.unwrap();
        assert_eq!(ports.reached(page, 3000), Some(address("build-box")));
        assert!(terminals.page_reaches(page, &address("build-box")) && !terminals.page_reaches(page, &address("studio")));
        assert_eq!(ports.list(page).len(), 2);
        // The same number at two addresses is never one taken for the other.
        let new = f.machines.get(f.machine.id).unwrap();
        let refused = ports.start(page, new, &f.machines, Vec::new(), 5173, || true).await.unwrap_err();
        assert_eq!(
            refused.message,
            "Port 5173 is open here on build-box. Close it to open the one on studio."
        );

        terminals.write(tab, "exit\r").unwrap();
        let deadline = Instant::now() + DEADLINE;
        while terminals.running(tab).is_some() {
            assert!(Instant::now() < deadline, "waited for its end");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(ports.list(page).len(), 2, "a lost connection alone closes none");
        terminals.create(page, None, size, &Launch::Shell, Some(tab)).await.unwrap();
        assert!(ports.list(page).is_empty(), "reconnected at the new address");
        let closed = closed.lock().unwrap().clone();
        assert_eq!(closed.len(), 2);
        assert!(closed.contains(&(page, Some(first))), "with its window");
        assert_eq!(ports.open.lock().unwrap().len(), 1, "another terminal's stays");
        open(5173).await.unwrap();
        assert_eq!(ports.reached(page, 5173), Some(address("studio")));
    }
}
