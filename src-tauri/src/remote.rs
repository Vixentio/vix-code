//! Agents on another Mac over SSH (`docs/remote-agents.md`, `docs/security-notes.md` › Agents on another machine): this
//! app's own engine runs there, started by the person's `ssh`, and speaks JSON-RPC on that connection's pipes.
//!
//! - Nothing here meets the local engine (`engine.rs`) or a local project: a request there is a machine and a thread
//!   together, has only the commands below, and its events go out on `EVENT`. A thread its machine's engine didn't
//!   answer or get from here is refused before anything is sent.
//! - Every answer from there is untrusted: bounded by the reader (`rpc.rs`), parsed, and only the parts used go on. Its
//!   engine can ask this app for nothing (no request handler) and is asked only for what `Ask` can say.
//! - The engine is copied only by `remote_set_up`, to a folder named by its checksum, and checked there before each run.
//! - Nothing of this computer goes along but those two files: `Machine::run_args` and `machine::environment` are the only
//!   way to `ssh`, and no token, variable or path from here is in a request.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Child;
use tokio::sync::OnceCell;
use tokio::time::timeout;
use uuid::Uuid;

use crate::checkpoints::turn;
use crate::commands::{bounded, change_path, mode_word};
use crate::confirm::{display_name, shown_whole, Confirmations};
use crate::failure::Failure;
use crate::machine::{Address, Machine, Machines};
use crate::machine_ports::{hang_up, reason, Ssh, MAX_WORDS};
use crate::restore::write_atomically;
use crate::rpc::{Connection, NotificationSink};

pub(crate) const EVENT: &str = "remote://event";
const CAPABILITY: &str = "remoteEngineV1";
/// What the engine there may say to the window; anything else is dropped.
const HEARD: [&str; 9] = [
    "thread.task",
    "thread.activity",
    "thread.question",
    "thread.questionResolved",
    "thread.filesWritten",
    "thread.checkpoints",
    "thread.startProgress",
    "thread.failed",
    "thread.usage",
];
const ANSWERS: [&str; 3] = ["allowOnce", "alwaysAllow", "deny"];
const MAX_LANES: usize = 500;
const MAX_FILES: usize = 200;
const MAX_KNOWN: usize = 8 << 20;
const QUICK: Duration = Duration::from_secs(30);
/// One script there and its answer.
const SCRIPT_FOR: Duration = Duration::from_secs(60);
/// `hello` waits while an engine of an earlier connection is asked to stop.
const HELLO_FOR: Duration = Duration::from_secs(60);
/// The engine there stops when it hears nothing for five minutes.
const ALIVE_EVERY: Duration = Duration::from_secs(20);

// MARK: What runs there. Each follows the rule of `machine.rs` › `SCRIPT`.

/// Whether file `$1` has checksum `$2`.
const OK: &str = r#"ok() { [ -f "$1" ] && [ "$(/usr/bin/shasum -a 256 < "$1" 2>/dev/null)" = "$2  -" ]; }; "#;
/// What the machine is, its home folder, and whether this app's engine is there. `$1`, `$2`: the engine's and the guard's
/// checksums.
const LOOK: &str = r#"echo "vix-code:is $(uname -s) $(uname -m) $(/usr/bin/sw_vers -productVersion 2>/dev/null)"; echo "vix-code:home $HOME"; d="$HOME/.vix-code/engine/$1"; if ok "$d/vixentio-sidecar" "$1" && ok "$d/vixentio-agent-guard" "$2"; then echo "vix-code:ready"; fi"#;
/// Takes one file on standard input. `$1`: the engine's checksum, the folder's name. `$2`: the file's name. `$3`: its own
/// checksum; a file that doesn't have it is removed.
const PUT: &str = r#"umask 077; d="$HOME/.vix-code/engine/$1"; mkdir -p "$d" || exit 65; t="$d/.$2.$$"; trap 'rm -f "$t"' EXIT; cat > "$t"; ok "$t" "$3" || exit 66; chmod 700 "$t" && mv -f "$t" "$d/$2" && echo "vix-code:done""#;
/// Checks both files again and becomes the engine. `$3`: the machine's id here, the name of its data folder.
const RUN: &str = r#"d="$HOME/.vix-code/engine/$1"; ok "$d/vixentio-sidecar" "$1" && ok "$d/vixentio-agent-guard" "$2" || exit 66; umask 077; exec "$d/vixentio-sidecar" --remote --data "$HOME/.vix-code/data/$3" --guard "$d/vixentio-agent-guard""#;
const REMOVE: &str = r#"rm -rf "$HOME/.vix-code/engine" && echo "vix-code:done""#;

const NOT_THERE: i32 = 66;

fn script(body: &str) -> String {
    format!("{OK}{body}")
}

// MARK: What the window hears and asks

/// `(machine, method, params)`.
pub(crate) type Emit = Arc<dyn Fn(Uuid, &str, Value) + Send + Sync>;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Look {
    /// Why agents can't run there; None when they can.
    refused: Option<String>,
    /// This version's engine is there.
    ready: bool,
    /// What a set up copies, in bytes, and where to.
    size: usize,
    folder: String,
}

/// All that can be asked about a request there. An unknown word or field is refused.
#[derive(Debug, Deserialize)]
#[serde(tag = "ask", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Ask {
    Answer { question: Uuid, answer: String },
    ApprovePlan {},
    Steer { text: String },
    Stop {},
    Resume { text: Option<String> },
    Archive {},
    Diff {},
    FileDiff { path: String },
    Turns {},
    TurnDiff { turn: u32 },
    TurnFileDiff { turn: u32, path: String },
    Rewind { turn: u32, preview: bool },
}

impl Ask {
    /// The engine's method and its checked params. No deadline for what waits for an agent.
    fn call(&self, thread: Uuid) -> Result<(&'static str, Value, Option<Duration>), Failure> {
        let quick = Some(QUICK);
        Ok(match self {
            Ask::Answer { question, answer } => {
                if !ANSWERS.contains(&answer.as_str()) {
                    return Err(Failure::invalid("Unknown answer."));
                }
                ("thread.answer", json!({ "question": question, "answer": answer }), quick)
            }
            Ask::ApprovePlan {} => ("thread.approvePlan", json!({ "thread": thread }), None),
            Ask::Steer { text } => (
                "thread.steer",
                json!({ "thread": thread, "text": bounded(text, 4_000, "The message")? }),
                None,
            ),
            Ask::Stop {} => ("thread.stop", json!({ "thread": thread }), quick),
            Ask::Resume { text } => {
                let mut params = json!({ "thread": thread });
                if let Some(text) = text {
                    params["text"] = json!(bounded(text, 4_000, "The message")?);
                }
                ("thread.resume", params, None)
            }
            Ask::Archive {} => ("thread.archive", json!({ "thread": thread }), Some(Duration::from_secs(120))),
            Ask::Diff {} => ("thread.diff", json!({ "thread": thread }), quick),
            Ask::FileDiff { path } => ("thread.fileDiff", json!({ "thread": thread, "path": change_path(path)? }), quick),
            Ask::Turns {} => ("thread.turns", json!({ "thread": thread }), quick),
            Ask::TurnDiff { turn: number } => ("thread.turnDiff", json!({ "thread": thread, "turn": turn(*number)? }), quick),
            Ask::TurnFileDiff { turn: number, path } => (
                "thread.turnFileDiff",
                json!({ "thread": thread, "turn": turn(*number)?, "path": change_path(path)? }),
                quick,
            ),
            Ask::Rewind { turn: number, preview } => (
                "thread.rewind",
                json!({ "thread": thread, "turn": turn(*number)?, "preview": preview }),
                Some(Duration::from_secs(120)),
            ),
        })
    }
}

/// A folder on the machine as the person typed it, checked: its whole path there, starting with `/` or `~/`.
fn folder_there(folder: &str, home: &str) -> Result<(String, String), Failure> {
    let folder = folder.trim().trim_end_matches('/');
    let whole = match folder.strip_prefix("~/") {
        Some(rest) => format!("{home}/{rest}"),
        None => folder.to_owned(),
    };
    let name = whole.rsplit('/').next().unwrap_or_default().to_owned();
    let good = whole.starts_with('/')
        && whole != home
        && !name.is_empty()
        && !whole.contains('\\')
        && !whole.split('/').any(|part| part == ".." || part == ".")
        && shown_whole(&whole, 512);
    if !good {
        return Err(Failure::invalid(
            "Enter the project folder’s whole path on that machine, such as ~/code/acme.",
        ));
    }
    Ok((whole, display_name(&name, 80)))
}

/// Where a request's copy is on that machine, as words for its page ("~/.vix-code/data/…"): no command takes it back.
fn copy_there(copy: Option<&str>, home: &str) -> Option<String> {
    let inside = copy?.strip_prefix(home)?;
    (inside.starts_with("/.vix-code/data/") && shown_whole(inside, 1024)).then(|| format!("~{inside}"))
}

/// A project there: the same one each time, and never a project of this computer (those ids are random).
fn project_id(machine: Uuid, folder: &str) -> Uuid {
    let digest = ring::digest::digest(&ring::digest::SHA256, format!("{machine}\n{folder}").as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest.as_ref()[..16]);
    uuid::Builder::from_random_bytes(bytes).into_uuid()
}

fn hex_sum(bytes: &[u8]) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Whether an executable has code for Apple silicon: a Mach-O file for it, or a universal one with it inside.
fn is_for_arm(bytes: &[u8]) -> bool {
    const ARM64: u32 = 0x0100_000c;
    let word = |at: usize| bytes.get(at..at + 4).map(|four| [four[0], four[1], four[2], four[3]]);
    match word(0) {
        Some([0xcf, 0xfa, 0xed, 0xfe]) => word(4).map(u32::from_le_bytes) == Some(ARM64),
        Some([0xca, 0xfe, 0xba, 0xbe]) => {
            let count = word(4).map(u32::from_be_bytes).unwrap_or(0).min(8) as usize;
            (0..count).any(|n| word(8 + n * 20).map(u32::from_be_bytes) == Some(ARM64))
        }
        _ => false,
    }
}

/// Why agents can't run on a machine that says it's `system` `chip` `version`.
fn refusal(host: &str, is: &str) -> Option<String> {
    let mut words = is.split_whitespace();
    let (system, chip) = (words.next().unwrap_or_default(), words.next().unwrap_or_default());
    if (system, chip) != ("Darwin", "arm64") {
        return Some(format!(
            "Agents run on another Mac with Apple silicon, and {host} isn’t one. A terminal there works."
        ));
    }
    let major = words
        .next()
        .and_then(|version| version.split('.').next()?.parse::<u32>().ok())
        .unwrap_or(0);
    (major < 14).then(|| format!("Agents need macOS 14 or later, and {host} has an earlier one. A terminal there works."))
}

/// What the engine there answered when it said no: its own short words, as one plain line.
fn refused_there(failure: Failure, host: &str) -> Failure {
    match failure.reason.as_str() {
        "engineStopped" => Failure::new("remoteAway", &format!("The connection to {host} ended. Reconnect to go on.")),
        "engineTimeout" => Failure::new("remoteSlow", &format!("{host} didn’t answer in time.")),
        word => {
            let word: String = word.chars().filter(char::is_ascii_alphanumeric).take(64).collect();
            let message = display_name(&failure.message, 400);
            Failure::new(
                if word.is_empty() { "engineError" } else { &word },
                if message.is_empty() {
                    "The engine there couldn’t do that."
                } else {
                    &message
                },
            )
        }
    }
}

/// The agents there that can run a request.
fn runnable(answer: &Value) -> Vec<Value> {
    #[derive(Deserialize)]
    struct Agent {
        kind: String,
        name: String,
        installed: bool,
        supported: bool,
        version: Option<String>,
        status: Option<String>,
        level: Option<String>,
    }
    let all = answer.get("agents").and_then(Value::as_array).into_iter().flatten().take(100);
    let all = all.filter_map(|agent| serde_json::from_value::<Agent>(agent.clone()).ok());
    all.filter(|agent| agent.installed && agent.supported && agent.status.as_deref().unwrap_or("runs") == "runs" && agent_word(&agent.kind))
        .map(|agent| {
            let version = agent.version.map(|version| display_name(&version, 40));
            json!({ "kind": agent.kind, "name": display_name(&agent.name, 60), "version": version, "asksFirst": agent.level.as_deref() != Some("sandboxed") })
        })
        .collect()
}

fn agent_word(agent: &str) -> bool {
    !agent.is_empty() && agent.len() <= 64 && agent.bytes().all(|b| b.is_ascii_alphanumeric())
}

// MARK: One machine's engine

/// The requests this app may ask a machine about, and the open questions of each.
#[derive(Default)]
struct Lanes {
    threads: HashSet<Uuid>,
    questions: HashMap<Uuid, Uuid>,
    /// Those whose agent works, or waits for an answer.
    working: HashSet<Uuid>,
}

impl Lanes {
    /// What a request's task says now.
    fn task(&mut self, thread: Uuid, task: &Value) {
        let status = task.get("status").and_then(Value::as_str).unwrap_or_default();
        if ["", "needsReview", "complete", "failed", "stopped"].contains(&status) {
            self.working.remove(&thread);
        } else {
            self.working.insert(thread);
        }
    }
}

struct Session {
    machine: Machine,
    home: String,
    connection: Arc<Connection>,
    lanes: Arc<Mutex<Lanes>>,
    group: i32,
    _child: Mutex<Child>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // The whole group: ssh, and what the person's configuration started beside it. The engine there ends with it.
        hang_up(self.group);
    }
}

fn id_in(params: &Value, key: &str) -> Option<Uuid> {
    params.get(key)?.as_str()?.parse().ok()
}

impl Session {
    async fn request(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        self.connection
            .request(method, params, deadline)
            .await
            .map_err(|failure| refused_there(failure, &self.machine.address.host))
    }

    fn knows(&self, thread: Uuid) -> Result<(), Failure> {
        if self.lanes.lock().unwrap().threads.contains(&thread) {
            return Ok(());
        }
        Err(Failure::new(
            "threadNotFound",
            &format!("That request isn’t on {}.", self.machine.address.host),
        ))
    }

    /// Its requests as `thread.list` has them, each with only the parts the window uses.
    async fn list(&self) -> Result<Vec<Value>, Failure> {
        #[derive(Deserialize)]
        struct Project {
            name: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Lane {
            thread: Uuid,
            project: Project,
            branch: Option<String>,
            copy: Option<String>,
            agent: Option<String>,
            mode: Option<String>,
            task_state: Option<Value>,
            missing: Option<String>,
            #[serde(default)]
            stopped_by_restart: bool,
            question: Option<Value>,
        }
        let answer = self.request("thread.list", json!({}), Some(SCRIPT_FOR)).await?;
        let mut found = Vec::new();
        let mut lanes = self.lanes.lock().unwrap();
        for lane in answer.get("lanes").and_then(Value::as_array).into_iter().flatten().take(MAX_LANES) {
            let Ok(lane) = serde_json::from_value::<Lane>(lane.clone()) else {
                continue;
            };
            let question = lane.question.filter(|asked| id_in(asked, "thread") == Some(lane.thread));
            if let Some(id) = question.as_ref().and_then(|asked| id_in(asked, "question")) {
                lanes.questions.insert(id, lane.thread);
            }
            lanes.threads.insert(lane.thread);
            lanes.task(lane.thread, lane.task_state.as_ref().unwrap_or(&Value::Null));
            let word = |text: Option<String>| text.map(|text| display_name(&text, 200));
            found.push(json!({
                "thread": lane.thread, "name": display_name(&lane.project.name, 80), "branch": word(lane.branch), "agent": word(lane.agent),
                "mode": word(lane.mode), "task": lane.task_state.filter(Value::is_object), "missing": word(lane.missing),
                "stopped": lane.stopped_by_restart, "question": question, "copy": copy_there(lane.copy.as_deref(), &self.home),
            }));
        }
        Ok(found)
    }

    async fn ask(&self, thread: Uuid, ask: &Ask) -> Result<Value, Failure> {
        self.knows(thread)?;
        let (method, params, deadline) = ask.call(thread)?;
        if let Ask::Answer { question, .. } = ask {
            if self.lanes.lock().unwrap().questions.get(question) != Some(&thread) {
                return Err(Failure::new("questionNotFound", "That question isn’t open any more."));
            }
        }
        let mut answer = self.request(method, params, deadline).await?;
        match ask {
            Ask::Archive {} => {
                let mut lanes = self.lanes.lock().unwrap();
                lanes.threads.remove(&thread);
                lanes.working.remove(&thread);
            }
            // Only names that stay inside the change.
            Ask::Diff {} | Ask::TurnDiff { .. } => {
                if let Some(files) = answer.get_mut("files").and_then(Value::as_array_mut) {
                    files.retain(|file| {
                        file.get("path")
                            .and_then(Value::as_str)
                            .is_some_and(|path| change_path(path).is_ok())
                    });
                    files.truncate(MAX_FILES);
                }
            }
            _ => {}
        }
        Ok(answer)
    }

    /// Asks the engine there to stop, which stops its agents and keeps their changes, and ends the connection.
    async fn end(&self) {
        let _ = self.connection.request("shutdown", json!({}), Some(Duration::from_secs(15))).await;
        hang_up(self.group);
    }
}

// MARK: Every machine's

struct Sums {
    engine: String,
    guard: String,
    size: usize,
    arm: bool,
}

pub(crate) struct Remotes {
    machines: Arc<Machines>,
    /// This app's own engine and guard.
    files: Option<(PathBuf, PathBuf)>,
    /// What the window showed of each machine's requests (`<machine>.json`).
    known: PathBuf,
    env: Box<dyn Fn() -> Vec<(String, String)> + Send + Sync>,
    emit: Emit,
    sums: OnceCell<Sums>,
    sessions: Mutex<HashMap<Uuid, Arc<Session>>>,
    /// One set up, connection or removal per machine at a time.
    busy: Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>,
}

fn not_connected(host: &str) -> Failure {
    Failure::new("remoteAway", &format!("Vix Code isn’t connected to {host}. Reconnect to go on."))
}

fn unreadable() -> Failure {
    Failure::new("engineMissing", "Vix Code couldn’t read its own engine. Install Vix Code again.")
}

async fn read_file(path: PathBuf) -> Result<Vec<u8>, Failure> {
    tokio::task::spawn_blocking(move || std::fs::read(path))
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(unreadable)
}

impl Remotes {
    pub(crate) fn new(
        machines: Arc<Machines>,
        files: Option<(PathBuf, PathBuf)>,
        known: PathBuf,
        env: Box<dyn Fn() -> Vec<(String, String)> + Send + Sync>,
        emit: Emit,
    ) -> Arc<Self> {
        Arc::new(Remotes {
            machines,
            files,
            known,
            env,
            emit,
            sums: OnceCell::new(),
            sessions: Mutex::default(),
            busy: Mutex::default(),
        })
    }

    fn ssh(&self) -> Ssh {
        Ssh {
            program: self.machines.ssh.clone(),
            env: (self.env)(),
        }
    }

    fn alone(&self, machine: Uuid) -> Arc<tokio::sync::Mutex<()>> {
        self.busy.lock().unwrap().entry(machine).or_default().clone()
    }

    fn session(&self, machine: Uuid) -> Result<Arc<Session>, Failure> {
        let session = self.sessions.lock().unwrap().get(&machine).cloned();
        match session.filter(|session| !session.connection.is_closed()) {
            Some(session) => Ok(session),
            None => Err(not_connected(&self.machines.get(machine)?.address.host)),
        }
    }

    async fn sums(&self) -> Result<&Sums, Failure> {
        self.sums
            .get_or_try_init(|| async {
                let (engine, guard) = self.files.clone().ok_or_else(unreadable)?;
                let (engine, guard) = (read_file(engine).await?, read_file(guard).await?);
                tokio::task::spawn_blocking(move || Sums {
                    engine: hex_sum(&engine),
                    guard: hex_sum(&guard),
                    size: engine.len() + guard.len(),
                    arm: is_for_arm(&engine) && is_for_arm(&guard),
                })
                .await
                .map_err(|_| unreadable())
            })
            .await
    }

    /// Runs one script there. Its exit code, and the lines it wrote for this app; the rest (what the person's shell
    /// prints, say) is passed over.
    async fn run(
        &self,
        machine: &Machine,
        body: &str,
        words: &[&str],
        input: &[u8],
        sent: &(dyn Fn(usize) + Sync),
    ) -> Result<(i32, Vec<String>), Failure> {
        let mut command = self.ssh().command(&machine.run_args(&script(body), words));
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| no_ssh())?;
        let group = child.id().map_or(0, |id| id as i32);
        let (said, told) = (child.stdout.take(), child.stderr.take());
        let said = tokio::spawn(first_of(said, 64 * 1024));
        let told = tokio::spawn(first_of(told, MAX_WORDS));
        let mut fed = 0;
        let mut stuck = false;
        if let Some(mut stdin) = child.stdin.take() {
            for chunk in input.chunks(64 * 1024) {
                match timeout(SCRIPT_FOR, stdin.write_all(chunk)).await {
                    Ok(Ok(())) => {
                        fed += chunk.len();
                        sent(fed);
                    }
                    // It ended early: its answer says why.
                    Ok(Err(_)) => break,
                    Err(_) => {
                        stuck = true;
                        break;
                    }
                }
            }
            let _ = timeout(SCRIPT_FOR, stdin.shutdown()).await;
        }
        let ended = if stuck {
            None
        } else {
            timeout(SCRIPT_FOR, child.wait()).await.ok()
        };
        let Some(code) = ended.and_then(Result::ok).and_then(|status| status.code()) else {
            hang_up(group);
            return Err(reason(machine, ""));
        };
        if code == 255 {
            return Err(reason(machine, &told.await.unwrap_or_default()));
        }
        let lines = said.await.unwrap_or_default();
        let ours = lines.lines().filter_map(|line| line.strip_prefix("vix-code:")).map(str::to_owned);
        Ok((code, ours.collect()))
    }

    /// Asks the machine what it is. The home folder there comes with it.
    async fn look(&self, machine: &Machine) -> Result<(Look, String), Failure> {
        let sums = self.sums().await?;
        let host = &machine.address.host;
        let (_, lines) = self.run(machine, LOOK, &[&sums.engine, &sums.guard], &[], &|_| {}).await?;
        let line = |key: &str| lines.iter().find_map(|line| line.strip_prefix(key));
        let refused = refusal(host, line("is ").unwrap_or_default())
            .or_else(|| (!sums.arm).then(|| "This Vix Code has no engine for Apple silicon.".to_owned()));
        let home = line("home ")
            .filter(|home| home.starts_with('/') && shown_whole(home, 512))
            .unwrap_or_default()
            .to_owned();
        if home.is_empty() && refused.is_none() {
            return Err(Failure::new(
                "remoteUnclear",
                &format!("Vix Code couldn’t tell where your home folder is on {host}."),
            ));
        }
        let look = Look {
            ready: refused.is_none() && lines.iter().any(|line| line == "ready"),
            refused,
            size: sums.size,
            folder: format!("~/.vix-code/engine/{}", sums.engine),
        };
        Ok((look, home))
    }

    pub(crate) async fn check(&self, machine: Uuid) -> Result<Look, Failure> {
        Ok(self.look(&self.machines.get(machine)?).await?.0)
    }

    /// Copies the engine and its guard there, each checked on arrival. Only the person's press gets here.
    pub(crate) async fn set_up(&self, machine: Uuid) -> Result<Look, Failure> {
        let alone = self.alone(machine);
        let _alone = alone.lock().await;
        let there = self.machines.get(machine)?;
        let (look, _) = self.look(&there).await?;
        if look.ready || look.refused.is_some() {
            return Ok(look);
        }
        let sums = self.sums().await?;
        let (engine, guard) = self.files.clone().ok_or_else(unreadable)?;
        let mut before = 0;
        for (name, path, sum) in [
            ("vixentio-agent-guard", guard, &sums.guard),
            ("vixentio-sidecar", engine, &sums.engine),
        ] {
            let bytes = read_file(path).await?;
            let told = Mutex::new(0);
            let sent = |sent: usize| {
                let percent = (before + sent) * 100 / sums.size.max(1);
                if std::mem::replace(&mut *told.lock().unwrap(), percent) != percent {
                    (self.emit)(machine, "remote.copying", json!({ "percent": percent.min(100) }));
                }
            };
            let (code, lines) = self.run(&there, PUT, &[&sums.engine, name, sum], &bytes, &sent).await?;
            if code != 0 || !lines.iter().any(|line| line == "done") {
                let host = &there.address.host;
                return Err(match code {
                    NOT_THERE => Failure::new(
                        "remoteDamaged",
                        &format!("The engine didn’t arrive on {host} as it left here, so it was removed. Try again."),
                    ),
                    _ => Failure::new(
                        "remoteStorage",
                        &format!("Vix Code couldn’t write its engine on {host}. Check the free space and your home folder there."),
                    ),
                });
            }
            before += bytes.len();
        }
        Ok(self.look(&there).await?.0)
    }

    /// Ends the machine's session and deletes every engine Vix Code put there. Requests and their copies stay.
    pub(crate) async fn remove_engine(&self, machine: Uuid) -> Result<(), Failure> {
        let alone = self.alone(machine);
        let _alone = alone.lock().await;
        self.end(machine).await;
        let there = self.machines.get(machine)?;
        let (code, lines) = self.run(&there, REMOVE, &[], &[], &|_| {}).await?;
        if code == 0 && lines.iter().any(|line| line == "done") {
            return Ok(());
        }
        let host = &there.address.host;
        Err(Failure::new(
            "remoteStorage",
            &format!("Vix Code couldn’t remove its engine from {host}."),
        ))
    }

    async fn end(&self, machine: Uuid) {
        let session = self.sessions.lock().unwrap().remove(&machine);
        if let Some(session) = session {
            session.end().await;
        }
    }

    pub(crate) async fn disconnect(&self, machine: Uuid) {
        let alone = self.alone(machine);
        let _alone = alone.lock().await;
        self.end(machine).await;
    }

    pub(crate) fn connected(&self) -> Vec<Uuid> {
        let sessions = self.sessions.lock().unwrap();
        let live = sessions.iter().filter(|(_, session)| !session.connection.is_closed());
        live.map(|(id, _)| *id).collect()
    }

    /// How many agents work on other machines now: they stop when Vix Code quits.
    pub(crate) fn working(&self) -> usize {
        let sessions = self.sessions.lock().unwrap();
        let live = sessions.values().filter(|session| !session.connection.is_closed());
        live.map(|session| session.lanes.lock().unwrap().working.len()).sum()
    }

    /// Starts the engine there, or uses the one that runs, and says which agents and requests it has.
    pub(crate) async fn connect(self: &Arc<Self>, machine: Uuid) -> Result<Value, Failure> {
        let alone = self.alone(machine);
        let _alone = alone.lock().await;
        let session = match self.session(machine) {
            Ok(session) => session,
            Err(_) => self.start_engine(self.machines.get(machine)?).await?,
        };
        let agents = session.request("agents.list", json!({}), Some(SCRIPT_FOR)).await?;
        let lanes = session.list().await?;
        Ok(json!({ "agents": runnable(&agents), "lanes": lanes }))
    }

    async fn start_engine(self: &Arc<Self>, machine: Machine) -> Result<Arc<Session>, Failure> {
        let host = machine.address.host.clone();
        let (look, home) = self.look(&machine).await?;
        if let Some(refused) = look.refused {
            return Err(Failure::new("remoteUnsupported", &refused));
        }
        let missing = || {
            Failure::new(
                "remoteNotSetUp",
                &format!("This version’s engine isn’t on {host} yet. Set it up first."),
            )
        };
        if !look.ready {
            return Err(missing());
        }
        let sums = self.sums().await?;
        let id = machine.id.to_string();
        let mut command = self
            .ssh()
            .command(&machine.run_args(&script(RUN), &[&sums.engine, &sums.guard, &id]));
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| no_ssh())?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(no_ssh());
        };
        let told = tokio::spawn(first_of(child.stderr.take(), MAX_WORDS));
        let lanes: Arc<Mutex<Lanes>> = Arc::default();
        let connection = Connection::new(stdout, stdin, self.sink(machine.id, lanes.clone()));
        let session = Arc::new(Session {
            home,
            connection,
            lanes,
            group: child.id().map_or(0, |id| id as i32),
            _child: Mutex::new(child),
            machine,
        });
        let greeting = json!({ "protocol": 1, "client": concat!("vix-code/", env!("CARGO_PKG_VERSION")) });
        let hello = session.connection.request("hello", greeting, Some(HELLO_FOR)).await;
        let able = |hello: &Value| {
            let words = hello.get("capabilities").and_then(Value::as_array);
            words.is_some_and(|words| words.iter().any(|word| word == CAPABILITY))
        };
        match hello {
            Ok(hello) if able(&hello) => {}
            Ok(_) => {
                return Err(Failure::new(
                    "protocolMismatch",
                    "This version’s engine can’t work on another machine.",
                ))
            }
            Err(failure) if failure.reason == "engineStopped" => {
                let words = timeout(Duration::from_secs(5), told)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_default();
                return Err(match session.code().await {
                    Some(255) => reason(&session.machine, &words),
                    Some(NOT_THERE) => missing(),
                    Some(75) => Failure::new(
                        "remoteBusy",
                        &format!("An earlier engine on {host} is still stopping. Try again in a moment."),
                    ),
                    _ => Failure::new("remoteFailed", &format!("The engine didn’t start on {host}.")),
                });
            }
            Err(failure) => return Err(refused_there(failure, &host)),
        }
        self.sessions.lock().unwrap().insert(session.machine.id, session.clone());
        self.watch(&session, told);
        Ok(session)
    }

    /// Passes on what the engine there says about the requests this app knows it has.
    fn sink(&self, machine: Uuid, lanes: Arc<Mutex<Lanes>>) -> NotificationSink {
        let emit = self.emit.clone();
        Arc::new(move |method, params| {
            if !HEARD.contains(&method.as_str()) {
                return;
            }
            let Some(thread) = id_in(&params, "thread") else { return };
            {
                let mut lanes = lanes.lock().unwrap();
                if !lanes.threads.contains(&thread) {
                    return;
                }
                match (method.as_str(), id_in(&params, "question")) {
                    ("thread.question", Some(question)) => drop(lanes.questions.insert(question, thread)),
                    ("thread.questionResolved", Some(question)) => drop(lanes.questions.remove(&question)),
                    ("thread.task", _) => lanes.task(thread, &params),
                    _ => {}
                }
            }
            emit(machine, &method, params);
        })
    }

    /// Says something to the engine there now and then, and tells the window when the connection has ended.
    fn watch(self: &Arc<Self>, session: &Arc<Session>, told: tokio::task::JoinHandle<String>) {
        let connection = session.connection.clone();
        let (machine, id) = (session.machine.clone(), session.machine.id);
        let session = Arc::downgrade(session);
        let remotes = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = connection.closed() => break,
                    () = tokio::time::sleep(ALIVE_EVERY) => {
                        let _ = connection.request("remote.alive", json!({}), Some(QUICK)).await;
                    }
                }
            }
            let (Some(remotes), Some(session)) = (remotes.upgrade(), session.upgrade()) else {
                return;
            };
            let current = {
                let mut sessions = remotes.sessions.lock().unwrap();
                let current = sessions.get(&id).is_some_and(|held| Arc::ptr_eq(held, &session));
                if current {
                    sessions.remove(&id);
                }
                current
            };
            // Ended here on purpose (Disconnect, quit): the window knows.
            if !current {
                return;
            }
            let words = timeout(Duration::from_secs(5), told)
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default();
            let host = &machine.address.host;
            let why = match session.code().await {
                Some(255) | None => reason(&machine, &words).message,
                _ => format!("The engine on {host} stopped."),
            };
            (remotes.emit)(id, "remote.away", json!({ "message": why }));
        });
    }

    /// Starts a request there: a folder on that machine, never one here.
    #[allow(clippy::too_many_arguments)]
    async fn start(
        &self,
        confirmations: &Confirmations,
        machine: Uuid,
        thread: Uuid,
        folder: &str,
        instruction: &str,
        mode: &str,
        agent: Option<&str>,
    ) -> Result<Value, Failure> {
        let session = self.session(machine)?;
        let host = &session.machine.address.host;
        let (root, name) = folder_there(folder, &session.home)?;
        let mode = mode_word(mode)?;
        let mut params = json!({
            "thread": thread,
            "project": { "id": project_id(machine, &root), "name": name, "root": root },
            "instruction": bounded(instruction, 20_000, "The request")?,
            "mode": mode,
        });
        if let Some(agent) = agent {
            if !agent_word(agent) {
                return Err(Failure::invalid("Unknown agent."));
            }
            params["agent"] = json!(agent);
        }
        if mode == "bypassPermissions" {
            confirmations.bypass_there(&name, host).await?;
        }
        if !session.lanes.lock().unwrap().threads.insert(thread) {
            return Err(Failure::invalid("That request was already sent."));
        }
        match session.request("thread.start", params, None).await {
            Ok(started) => {
                let word = |key: &str| started.get(key).and_then(Value::as_str).map(|text| display_name(text, 200));
                Ok(json!({ "branch": word("branch"), "copy": copy_there(started.get("copy").and_then(Value::as_str), &session.home) }))
            }
            Err(failure) => {
                // The connection went during the start: whether the engine made it shows when it's back.
                if failure.reason != "remoteAway" {
                    session.lanes.lock().unwrap().threads.remove(&thread);
                }
                Err(failure)
            }
        }
    }

    // MARK: What was shown

    fn known_file(&self, machine: Uuid) -> PathBuf {
        self.known.join(format!("{machine}.json"))
    }

    /// What the window showed of this machine's requests, for the address it has now.
    fn known(&self, machine: Uuid) -> Result<Value, Failure> {
        let address = self.machines.get(machine)?.address;
        let file = self.known_file(machine);
        let small = std::fs::metadata(&file).is_ok_and(|data| data.len() <= (MAX_KNOWN + 4096) as u64);
        let saved = small.then(|| std::fs::read(&file).ok()).flatten();
        let saved: Option<Known> = saved.and_then(|bytes| serde_json::from_slice(&bytes).ok());
        let same = saved.filter(|saved| saved.version == 1 && saved.address.same_connection(&address));
        Ok(same.map_or(Value::Null, |saved| saved.known))
    }

    fn keep(&self, machine: Uuid, known: Value) -> Result<(), Failure> {
        let address = self.machines.get(machine)?.address;
        let bytes = serde_json::to_vec(&Known {
            version: 1,
            address,
            known,
        })
        .unwrap_or_default();
        if bytes.len() > MAX_KNOWN {
            return Err(Failure::invalid("That’s too much to keep."));
        }
        write_atomically(&self.known_file(machine), &bytes)
    }

    // MARK: The machine itself changes

    /// A machine's address can't move under agents that work there.
    pub(crate) fn may_edit(&self, machine: Uuid, address: &Address) -> Result<(), Failure> {
        let session = self.session(machine).ok();
        match session.filter(|session| !session.machine.address.same_connection(address)) {
            Some(session) => Err(Failure::invalid(&format!(
                "Vix Code is connected to {}. Disconnect on its page first, then change the address.",
                session.machine.address.host
            ))),
            None => Ok(()),
        }
    }

    pub(crate) async fn forget(&self, machine: Uuid) {
        self.disconnect(machine).await;
        let _ = std::fs::remove_file(self.known_file(machine));
    }

    /// At quit: every ssh ends, so the engine there reads the end of its input and stops its agents.
    pub(crate) fn close_all(&self) {
        let sessions = std::mem::take(&mut *self.sessions.lock().unwrap());
        for session in sessions.values() {
            hang_up(session.group);
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Known {
    version: u64,
    address: Address,
    known: Value,
}

impl Session {
    /// How ssh ended, once it has.
    async fn code(&self) -> Option<i32> {
        for _ in 0..50 {
            if let Ok(Some(status)) = self._child.lock().unwrap().try_wait() {
                return status.code();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        None
    }
}

fn no_ssh() -> Failure {
    Failure::new("sshMissing", "Vix Code couldn’t start ssh.")
}

/// The first `most` bytes of a stream; the rest is read and dropped, so the other side never waits.
async fn first_of(stream: Option<impl tokio::io::AsyncRead + Unpin>, most: u64) -> String {
    let mut words = Vec::new();
    if let Some(mut stream) = stream {
        let _ = (&mut stream).take(most).read_to_end(&mut words).await;
        let _ = tokio::io::copy(&mut stream, &mut tokio::io::sink()).await;
    }
    String::from_utf8_lossy(&words).into_owned()
}

// MARK: Commands. Each names the machine; none takes a path but the folder of a new request, which goes only there.

#[tauri::command]
pub(crate) async fn remote_connected(remotes: State<'_, Arc<Remotes>>) -> Result<Vec<Uuid>, Failure> {
    Ok(remotes.connected())
}

#[tauri::command]
pub(crate) async fn remote_check(remotes: State<'_, Arc<Remotes>>, machine: Uuid) -> Result<Look, Failure> {
    remotes.check(machine).await
}

#[tauri::command]
pub(crate) async fn remote_set_up(remotes: State<'_, Arc<Remotes>>, machine: Uuid) -> Result<Look, Failure> {
    remotes.set_up(machine).await
}

#[tauri::command]
pub(crate) async fn remote_remove_engine(remotes: State<'_, Arc<Remotes>>, machine: Uuid) -> Result<(), Failure> {
    remotes.remove_engine(machine).await
}

#[tauri::command]
pub(crate) async fn remote_connect(remotes: State<'_, Arc<Remotes>>, machine: Uuid) -> Result<Value, Failure> {
    remotes.inner().connect(machine).await
}

#[tauri::command]
pub(crate) async fn remote_disconnect(remotes: State<'_, Arc<Remotes>>, machine: Uuid) -> Result<(), Failure> {
    remotes.disconnect(machine).await;
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn remote_start(
    remotes: State<'_, Arc<Remotes>>,
    confirmations: State<'_, Arc<Confirmations>>,
    machine: Uuid,
    thread: Uuid,
    folder: String,
    instruction: String,
    mode: String,
    agent: Option<String>,
) -> Result<Value, Failure> {
    remotes
        .start(&confirmations, machine, thread, &folder, &instruction, &mode, agent.as_deref())
        .await
}

#[tauri::command]
pub(crate) async fn remote_ask(remotes: State<'_, Arc<Remotes>>, machine: Uuid, thread: Uuid, ask: Ask) -> Result<Value, Failure> {
    remotes.session(machine)?.ask(thread, &ask).await
}

#[tauri::command]
pub(crate) async fn remote_known(remotes: State<'_, Arc<Remotes>>, machine: Uuid) -> Result<Value, Failure> {
    remotes.known(machine)
}

#[tauri::command]
pub(crate) async fn remote_keep(remotes: State<'_, Arc<Remotes>>, machine: Uuid, known: Value) -> Result<(), Failure> {
    remotes.keep(machine, known)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::machine::stand_in::{address, StandIn};
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::time::Instant;

    /// Speaks just enough of the engine's protocol, and keeps what it was given in `$HOME/heard`. `$HOME/quit` ends it.
    const FAKE: &str = r#"#!/bin/bash
printf '%s\n' "$@" > "$HOME/started"
/usr/bin/env > "$HOME/environment"
say() { printf '%s\n' "$1"; }
while IFS= read -r line; do
  # Looked at before the answer: what a test does after an answer counts from its next request.
  quit=no; [ -e "$HOME/quit" ] && quit=yes
  printf '%s\n' "$line" >> "$HOME/heard"
  [[ $line =~ \"id\":([0-9]+) ]]; id=${BASH_REMATCH[1]}
  thread=; [[ $line =~ \"thread\":\"([0-9a-f-]+)\" ]] && thread=${BASH_REMATCH[1]}
  result='{"ok":true}'
  case $line in
    *'"method":"hello"'*) result='{"protocol":1,"capabilities":["remoteEngineV1"]}' ;;
    *'"method":"agents.list"'*) result='{"agents":[{"kind":"claudeCode","name":"Claude Code","installed":true,"supported":true,"path":"/x"},{"kind":"codex","name":"Codex","installed":false,"supported":false},7]}' ;;
    *'"method":"thread.list"'*) result=$(cat "$HOME/lanes" 2>/dev/null || echo '{"lanes":[]}') ;;
    *'"method":"thread.start"'*)
      [ -e "$HOME/no" ] && { say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"error\":{\"code\":-1,\"message\":\"It isn\\u202e a\\ngit repository.\",\"data\":{\"reason\":\"notClean\"}}}"; continue; }
      say "{\"jsonrpc\":\"2.0\",\"method\":\"thread.task\",\"params\":{\"thread\":\"$thread\",\"status\":\"applying\"}}"
      say "{\"jsonrpc\":\"2.0\",\"method\":\"thread.question\",\"params\":{\"thread\":\"$thread\",\"question\":\"11111111-1111-4111-8111-111111111111\"}}"
      say '{"jsonrpc":"2.0","method":"thread.task","params":{"thread":"99999999-9999-4999-8999-999999999999","status":"complete"}}'
      say "{\"jsonrpc\":\"2.0\",\"method\":\"remote.away\",\"params\":{\"thread\":\"$thread\"}}"
      say "{\"jsonrpc\":\"2.0\",\"method\":\"host.state\",\"params\":{\"thread\":\"$thread\"}}"
      say '{"jsonrpc":"2.0","id":"r1","method":"host.backendCall","params":{}}'
      result='{"copy":"/there/copy","branch":"vix/one"}' ;;
    *'"method":"thread.diff"'*) result='{"files":[{"path":"a.txt"},{"path":"../../etc/passwd"},{"path":"/etc/hosts"},{}]}' ;;
    *'"method":"shutdown"'*) echo end >> "$HOME/heard"; say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":$result}"; exit 0 ;;
  esac
  say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":$result}"
  [ $quit = yes ] && exit 3
done
echo closed >> "$HOME/heard"
"#;

    type Events = Arc<Mutex<Vec<(Uuid, String, Value)>>>;

    struct There {
        ssh: StandIn,
        remotes: Arc<Remotes>,
        machine: Uuid,
        events: Events,
    }

    impl There {
        async fn new() -> Self {
            Self::with(FAKE.as_bytes(), b"#!/bin/sh\n").await
        }

        /// `engine` and `guard`: this app's own files, taken for ones that run on Apple silicon.
        async fn with(engine: &[u8], guard: &[u8]) -> Self {
            let ssh = StandIn::new();
            let files = (ssh.root.join("engine"), ssh.root.join("guard"));
            std::fs::write(&files.0, engine).unwrap();
            std::fs::write(&files.1, guard).unwrap();
            // The machine is a Mac, whatever system runs the test.
            #[cfg(not(target_os = "macos"))]
            for (name, says) in [("uname", "[ $1 = -s ] && echo Darwin || echo arm64"), ("sw_vers", "echo 14.5")] {
                let tool = ssh.root.join("there/bin").join(name);
                std::fs::write(&tool, format!("#!/bin/sh\n{says}\n")).unwrap();
                std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o700)).unwrap();
            }
            let machines = ssh.machines();
            let machine = machines.add(address("build-box")).unwrap().id;
            let events: Events = Arc::default();
            let log = events.clone();
            let emit: Emit = Arc::new(move |machine, method, params| log.lock().unwrap().push((machine, method.into(), params)));
            let remotes = Remotes::new(
                machines,
                Some(files),
                ssh.root.join("known"),
                Box::new(|| vec![("HOME".into(), std::env::var("HOME").unwrap())]),
                emit,
            );
            let sums = Sums {
                engine: hex_sum(engine),
                guard: hex_sum(guard),
                size: engine.len() + guard.len(),
                arm: true,
            };
            assert!(remotes.sums.set(sums).is_ok());
            There {
                ssh,
                remotes,
                machine,
                events,
            }
        }

        fn home(&self) -> PathBuf {
            self.ssh.root.join("there")
        }

        fn heard(&self) -> Vec<String> {
            let text = std::fs::read_to_string(self.home().join("heard")).unwrap_or_default();
            text.lines().map(str::to_owned).collect()
        }

        fn sent(&self, method: &str) -> Vec<Value> {
            let values = self.heard();
            let values = values.iter().filter_map(|line| serde_json::from_str::<Value>(line).ok());
            values
                .filter(|line| line["method"] == method)
                .map(|line| line["params"].clone())
                .collect()
        }

        fn events(&self, method: &str) -> Vec<Value> {
            let events = self.events.lock().unwrap();
            events
                .iter()
                .filter(|event| event.1 == method)
                .map(|event| event.2.clone())
                .collect()
        }

        async fn start(&self, thread: Uuid, folder: &str) -> Result<Value, Failure> {
            self.start_as(thread, folder, "auto", true).await
        }

        async fn start_as(&self, thread: Uuid, folder: &str, mode: &str, yes: bool) -> Result<Value, Failure> {
            let confirmations = Confirmations::new(crate::confirm::testing::fake(yes).0);
            self.remotes
                .start(&confirmations, self.machine, thread, folder, "Say hi", mode, Some("claudeCode"))
                .await
        }

        async fn ask(&self, thread: Uuid, ask: Ask) -> Result<Value, Failure> {
            self.remotes.session(self.machine)?.ask(thread, &ask).await
        }
    }

    async fn until(what: &str, seconds: u64, check: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(seconds);
        while !check() {
            assert!(Instant::now() < end, "timed out waiting for {what}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    #[test]
    fn the_scripts_reach_every_shell_as_written() {
        for body in [LOOK, PUT, RUN, REMOVE] {
            assert!(!script(body).contains(['\\', '!', '\n']), "{body}");
        }
    }

    #[test]
    fn a_folder_there_is_a_whole_path_and_its_project_is_never_one_here() {
        let there = |folder: &str| folder_there(folder, "/Users/sam").map(|found| found.0);
        assert_eq!(there("~/Code Things/acme/").unwrap(), "/Users/sam/Code Things/acme");
        assert_eq!(
            folder_there("/srv/acme", "/Users/sam").unwrap(),
            ("/srv/acme".into(), "acme".into())
        );
        for folder in [
            "",
            "~",
            "~/",
            "/",
            "/Users/sam",
            "acme",
            "./acme",
            "../acme",
            "~/../ada",
            "/srv/./x",
            "~ada/x",
            "/a\nb",
            "/a\\b",
            "/a\u{202e}b",
        ] {
            assert_eq!(there(folder).unwrap_err().reason, "invalidInput", "{folder:?}");
        }
        let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
        assert_eq!(project_id(one, "/srv/acme"), project_id(one, "/srv/acme"));
        assert_ne!(project_id(one, "/srv/acme"), project_id(two, "/srv/acme"));
        assert_ne!(project_id(one, "/srv/acme"), project_id(one, "/srv/other"));
    }

    #[test]
    fn only_an_apple_silicon_mac_with_a_new_enough_macos_runs_agents() {
        assert_eq!(refusal("box", "Darwin arm64 14.5"), None);
        assert_eq!(refusal("box", "Darwin arm64 26.1"), None);
        for is in ["Linux x86_64", "Linux aarch64", "Darwin x86_64 15.1", "", "arm64 Darwin 15"] {
            assert!(refusal("box", is).unwrap().contains("isn’t one. A terminal there works."), "{is}");
        }
        for is in ["Darwin arm64 13.6", "Darwin arm64", "Darwin arm64 x"] {
            assert!(refusal("box", is).unwrap().contains("macOS 14"), "{is}");
        }
        assert!(is_for_arm(&[0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1]) && !is_for_arm(&[0xcf, 0xfa, 0xed, 0xfe, 0x07, 0, 0, 1]));
        let mut fat = vec![0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2];
        fat.extend([1, 0, 0, 7].iter().chain(&[0; 16]).chain(&[1, 0, 0, 12]).chain(&[0; 16]));
        assert!(is_for_arm(&fat) && !is_for_arm(&fat[..28]) && !is_for_arm(b"#!/bin/sh"));
    }

    /// The window's words are all that `Ask` can say.
    #[test]
    fn an_ask_is_one_of_a_requests_own_and_takes_nothing_else() {
        let ask = |value: Value| serde_json::from_value::<Ask>(value);
        assert!(ask(json!({ "ask": "steer", "text": "Go on" })).is_ok());
        assert!(ask(json!({ "ask": "rewind", "turn": 1, "preview": true })).is_ok());
        for value in [
            json!({ "ask": "publish" }),
            json!({ "ask": "host.configure" }),
            json!({ "ask": "steer", "text": "a", "attachments": ["/etc/passwd"] }),
            json!({ "ask": "stop", "method": "bots.run" }),
            json!({ "ask": "diff", "thread": Uuid::new_v4() }),
        ] {
            assert!(ask(value.clone()).is_err(), "{value}");
        }
        let thread = Uuid::new_v4();
        for path in ["../a", "/etc/hosts", ""] {
            assert!(Ask::FileDiff { path: path.into() }.call(thread).is_err());
            assert!(Ask::TurnFileDiff {
                turn: 1,
                path: path.into()
            }
            .call(thread)
            .is_err());
        }
        assert!(Ask::Answer {
            question: thread,
            answer: "always".into()
        }
        .call(thread)
        .is_err());
        assert!(Ask::Steer { text: " ".into() }.call(thread).is_err());
    }

    #[tokio::test]
    async fn nothing_is_copied_or_run_before_the_press_and_only_its_own_files_after_it() {
        let there = There::new().await;
        let look = there.remotes.check(there.machine).await.unwrap();
        assert_eq!((look.ready, &look.refused), (false, &None));
        assert!(look.folder.starts_with("~/.vix-code/engine/") && look.size > FAKE.len());
        assert_eq!(there.remotes.connect(there.machine).await.unwrap_err().reason, "remoteNotSetUp");
        assert!(!there.home().join(".vix-code").exists(), "looking leaves nothing there");

        assert!(there.remotes.set_up(there.machine).await.unwrap().ready);
        let folder = there.home().join(".vix-code/engine").join(hex_sum(FAKE.as_bytes()));
        let mut names: Vec<_> = std::fs::read_dir(&folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        names.sort();
        assert_eq!(names, ["vixentio-agent-guard", "vixentio-sidecar"]);
        assert_eq!(std::fs::read(folder.join("vixentio-sidecar")).unwrap(), FAKE.as_bytes());
        assert_eq!(
            std::fs::metadata(folder.join("vixentio-sidecar")).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(there.events("remote.copying").last().unwrap()["percent"], 100);

        // Changed there since: not run, and the page asks for a set up again.
        std::fs::write(folder.join("vixentio-agent-guard"), "#!/bin/sh\ntouch owned\n").unwrap();
        assert_eq!(there.remotes.connect(there.machine).await.unwrap_err().reason, "remoteNotSetUp");
        assert!(!there.home().join("started").exists());

        there.remotes.remove_engine(there.machine).await.unwrap();
        assert!(!there.home().join(".vix-code/engine").exists());
        // Every call was made in the one way, in the background, with nothing of this computer's in it.
        for call in there.ssh.calls() {
            assert!(call.contains(&"BatchMode=yes".into()) && call.contains(&"ClearAllForwardings=yes".into()));
            assert_eq!(call[call.len() - 3..call.len() - 1], ["--", "build-box"]);
            assert!(!call.join(" ").to_lowercase().contains("hostkey"));
        }
        for names in there.ssh.variables() {
            assert!(
                names
                    .iter()
                    .all(|name| ["HOME", "PWD", "SHLVL", "_", "PATH", "OLDPWD"].contains(&name.as_str())),
                "{names:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_copy_that_arrives_damaged_or_half_is_removed_and_said() {
        let there = There::new().await;
        let machine = there.remotes.machines.get(there.machine).unwrap();
        let wrong = hex_sum(b"something else");
        let (code, lines) = there
            .remotes
            .run(&machine, PUT, &[&wrong, "vixentio-sidecar", &wrong], b"half", &|_| {})
            .await
            .unwrap();
        assert_eq!((code, lines.len()), (NOT_THERE, 0));
        let folder = there.home().join(".vix-code/engine").join(&wrong);
        assert_eq!(std::fs::read_dir(folder).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn another_kind_of_machine_gets_one_sentence_and_no_files() {
        let there = There::new().await;
        let uname = there.home().join("bin/uname");
        std::fs::write(&uname, "#!/bin/sh\n[ $1 = -s ] && echo Linux || echo x86_64\n").unwrap();
        std::fs::set_permissions(&uname, std::fs::Permissions::from_mode(0o700)).unwrap();
        let look = there.remotes.set_up(there.machine).await.unwrap();
        assert!(!look.ready && look.refused.unwrap().starts_with("Agents run on another Mac"));
        assert_eq!(there.remotes.connect(there.machine).await.unwrap_err().reason, "remoteUnsupported");
        assert!(!there.home().join(".vix-code").exists());
    }

    #[tokio::test]
    async fn a_request_there_is_asked_about_there_alone_and_only_what_belongs_to_it_is_heard() {
        let there = There::new().await;
        there.remotes.set_up(there.machine).await.unwrap();
        // What the person's shell there prints before the engine starts is passed over.
        let connected = there.remotes.connect(there.machine).await.unwrap();
        assert_eq!(
            connected["agents"],
            json!([{ "kind": "claudeCode", "name": "Claude Code", "version": null, "asksFirst": true }])
        );
        let started = std::fs::read_to_string(there.home().join("started")).unwrap();
        let data = there.home().join(".vix-code/data").join(there.machine.to_string());
        assert!(
            started.starts_with(&format!("--remote\n--data\n{}\n--guard\n", data.display())),
            "{started}"
        );
        let environment = std::fs::read_to_string(there.home().join("environment")).unwrap();
        assert!(!environment.contains("SSH_AUTH_SOCK") && !environment.contains("CARGO"));

        let thread = Uuid::new_v4();
        // A folder with the same path exists here. The start goes there, with a path of there and an id of its own.
        assert!(there.start(thread, "../acme").await.is_err());
        let begun = there.start(thread, "~/code/acme").await.unwrap();
        assert_eq!(
            begun,
            json!({ "branch": "vix/one", "copy": null }),
            "a copy outside its own folder isn’t shown"
        );
        let sent = there.sent("thread.start").remove(0);
        assert_eq!(sent["project"]["root"], there.home().join("code/acme").to_str().unwrap());
        assert_eq!(
            sent.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["agent", "instruction", "mode", "project", "thread"]
        );

        assert_eq!(there.remotes.working(), 1);
        until("the question", 5, || !there.events("thread.question").is_empty()).await;
        let events = there.events.lock().unwrap().clone();
        assert!(events.iter().all(|event| event.0 == there.machine));
        assert!(events
            .iter()
            .filter(|event| event.1.starts_with("thread."))
            .all(|event| event.2["thread"] == json!(thread)));
        assert!(!events.iter().any(|event| ["host.state", "remote.away"].contains(&event.1.as_str())));
        until("the refusal", 5, || {
            there.heard().iter().any(|line| line.contains("methodNotFound"))
        })
        .await;

        // A request of this computer, or one the machine never had, isn't asked about there.
        let before = there.heard().len();
        for ask in [Ask::Stop {}, Ask::Diff {}, Ask::Archive {}] {
            assert_eq!(there.ask(Uuid::new_v4(), ask).await.unwrap_err().reason, "threadNotFound");
        }
        let question = "11111111-1111-4111-8111-111111111111".parse().unwrap();
        let other = Ask::Answer {
            question: Uuid::new_v4(),
            answer: "allowOnce".into(),
        };
        assert_eq!(there.ask(thread, other).await.unwrap_err().reason, "questionNotFound");
        assert_eq!(there.heard().len(), before);
        there
            .ask(
                thread,
                Ask::Answer {
                    question,
                    answer: "allowOnce".into(),
                },
            )
            .await
            .unwrap();
        assert_eq!(
            there.sent("thread.answer")[0],
            json!({ "question": question, "answer": "allowOnce" })
        );
        assert_eq!(
            there.ask(thread, Ask::Diff {}).await.unwrap()["files"],
            json!([{ "path": "a.txt" }])
        );

        // Another machine doesn't know it either.
        let second = there.remotes.machines.add(address("studio")).unwrap().id;
        assert_eq!(there.remotes.session(second).err().unwrap().reason, "remoteAway");

        // Never ask is a native question each time; a no sends nothing.
        let starts = there.sent("thread.start").len();
        let declined = there.start_as(Uuid::new_v4(), "~/code/acme", "bypassPermissions", false).await;
        assert!(declined.is_err() && there.sent("thread.start").len() == starts);
        // The engine's own words come as one plain line.
        std::fs::write(there.home().join("no"), "").unwrap();
        let refused = there.start(Uuid::new_v4(), "~/code/acme").await.unwrap_err();
        assert_eq!(
            (refused.reason.as_str(), refused.message.as_str()),
            ("notClean", "It isn a git repository.")
        );

        there.remotes.disconnect(there.machine).await;
        assert!(there.heard().contains(&"end".into()) && there.remotes.connected().is_empty());
        assert!(there.events("remote.away").is_empty(), "a Disconnect is no loss");
    }

    #[tokio::test]
    async fn a_lost_connection_is_said_and_reconnect_finds_the_requests_there() {
        let there = There::new().await;
        there.remotes.set_up(there.machine).await.unwrap();
        there.remotes.connect(there.machine).await.unwrap();
        let thread = Uuid::new_v4();
        there.start(thread, "~/code/acme").await.unwrap();
        hang_up(there.remotes.session(there.machine).unwrap().group);
        until("the loss", 15, || !there.events("remote.away").is_empty()).await;
        assert!(there.events("remote.away")[0]["message"].as_str().unwrap().contains("build-box"));
        assert_eq!(there.ask(thread, Ask::Diff {}).await.unwrap_err().reason, "remoteAway");
        assert_eq!((there.remotes.connected().len(), there.remotes.working()), (0, 0));

        // What it lists is checked: a lane without an id is left out, a question of another lane too.
        let lanes = json!({ "lanes": [
            { "thread": thread, "project": { "id": "x", "name": "ac\u{202e}me" }, "stoppedByRestart": true, "mode": "auto", "agent": "claudeCode",
              "copy": format!("{}/.vix-code/data/x/copy", there.home().display()), "taskState": { "status": "stopped" }, "question": { "thread": Uuid::new_v4(), "question": Uuid::new_v4() } },
            { "thread": "../x", "project": { "name": "acme" } }, 7,
        ] });
        std::fs::write(there.home().join("lanes"), lanes.to_string()).unwrap();
        let back = there.remotes.connect(there.machine).await.unwrap();
        assert_eq!(back["lanes"].as_array().unwrap().len(), 1);
        let lane = &back["lanes"][0];
        assert_eq!(
            (&lane["name"], &lane["stopped"], &lane["question"]),
            (&json!("acme"), &json!(true), &Value::Null)
        );
        assert_eq!(lane["copy"], "~/.vix-code/data/x/copy");
        there.ask(thread, Ask::Resume { text: None }).await.unwrap();
        assert_eq!(there.sent("thread.resume")[0], json!({ "thread": thread }));

        // The engine itself went: the connection is said to be gone, never the work to be done.
        std::fs::write(there.home().join("quit"), "").unwrap();
        there.ask(thread, Ask::Turns {}).await.unwrap();
        until("the engine's end", 15, || there.events("remote.away").len() == 2).await;
        assert_eq!(there.events("remote.away")[1]["message"], "The engine on build-box stopped.");
    }

    #[tokio::test]
    async fn an_address_cant_move_under_a_connection_and_what_was_shown_belongs_to_it() {
        let there = There::new().await;
        there.remotes.set_up(there.machine).await.unwrap();
        there.remotes.connect(there.machine).await.unwrap();
        let folder = |host: &str| Address {
            folder: Some("~/x".into()),
            ..address(host)
        };
        assert!(there.remotes.may_edit(there.machine, &folder("build-box")).is_ok());
        assert!(there
            .remotes
            .may_edit(there.machine, &folder("studio"))
            .unwrap_err()
            .message
            .contains("Disconnect"));
        there.remotes.keep(there.machine, json!([{ "thread": "x" }])).unwrap();
        assert_eq!(there.remotes.known(there.machine).unwrap(), json!([{ "thread": "x" }]));
        assert!(there.remotes.keep(there.machine, json!("x".repeat(MAX_KNOWN))).is_err());
        there.remotes.disconnect(there.machine).await;
        assert!(there.remotes.may_edit(there.machine, &folder("studio")).is_ok());
        there.remotes.machines.edit(there.machine, address("studio")).unwrap();
        assert_eq!(there.remotes.known(there.machine).unwrap(), Value::Null);
        there.remotes.forget(there.machine).await;
        assert!(!there.remotes.known_file(there.machine).exists());
    }

    #[tokio::test]
    async fn what_ssh_says_becomes_a_plain_sentence() {
        let there = There::new().await;
        for (words, reason) in [
            ("Host key verification failed.\n", "machineUnknown"),
            ("sam@build-box: Permission denied (publickey).\n", "machineAsks"),
            ("ssh: connect to host build-box port 22: Operation timed out\n", "machineAway"),
        ] {
            there.ssh.says(words);
            assert_eq!(there.remotes.check(there.machine).await.unwrap_err().reason, reason);
        }
    }

    /// The real engine and guard through the stand-in for ssh, from the set up to an agent's change in Review, a lost
    /// connection, and Resume. Set `VIXCODE_REMOTE_E2E` to a folder with a Debug build's `vixentio-sidecar`,
    /// `vixentio-agent-guard` and `fake-claude` (docs/remote-agents.md › Tests).
    ///
    /// What is installed starts that engine with the fake Claude Code and a home of its own: without both it would find
    /// this computer's real one, signed in as the person (the system's home folder doesn't follow `HOME`).
    #[tokio::test]
    async fn the_real_engine_goes_there_and_an_agents_change_comes_to_review() {
        let Some(built) = std::env::var_os("VIXCODE_REMOTE_E2E").map(PathBuf::from) else {
            return;
        };
        // The real files arrive whole; this one is never connected to.
        let read = |name: &str| std::fs::read(built.join(name)).unwrap();
        let whole = There::with(&read("vixentio-sidecar"), &read("vixentio-agent-guard")).await;
        assert!(whole.remotes.set_up(whole.machine).await.unwrap().ready);
        drop(whole);

        let fake = built.join("fake-claude");
        let engine = format!(
            "#!/bin/sh\nexport CFFIXED_USER_HOME=\"$HOME\"\nexec '{0}/vixentio-sidecar' \"$@\" --claude '{1}' --agent-env \"FAKE_CLAUDE_SCRIPT=$HOME/script.json\"\n",
            built.display(),
            fake.display()
        );
        let there = There::with(engine.as_bytes(), &read("vixentio-agent-guard")).await;
        let home = there.home();
        let git = |folder: &Path, args: &[&str]| {
            let run = std::process::Command::new("/usr/bin/git")
                .args(args)
                .current_dir(folder)
                .env("HOME", &home)
                .output()
                .unwrap();
            assert!(run.status.success(), "{args:?}: {}", String::from_utf8_lossy(&run.stderr));
        };
        let acme = home.join("code/acme");
        std::fs::write(acme.join("hello.txt"), "Hello\nWorld\n").unwrap();
        git(&acme, &["init", "-q", "-b", "main"]);
        git(&acme, &["add", "."]);
        let sam = ["-c", "user.name=Sam", "-c", "user.email=sam@example.test"];
        git(&acme, &[&sam[..], &["commit", "-q", "-m", "First"]].concat());
        let script = |runs: Value| std::fs::write(home.join("script.json"), json!({ "runs": runs }).to_string()).unwrap();
        let edit =
            |text: &str| json!({ "tool": "Edit", "input": { "file_path": "hello.txt" }, "effect": { "write": { "hello.txt": text } } });
        script(json!([{ "steps": [{ "text": "I’ll change the greeting." }, edit("Hi\nWorld\n")], "resultText": "Changed the greeting." }]));

        assert!(there.remotes.set_up(there.machine).await.unwrap().ready);
        let connected = there.remotes.connect(there.machine).await.unwrap();
        assert_eq!(connected["agents"][0]["kind"], "claudeCode");
        let thread = Uuid::new_v4();
        let begun = there.start_as(thread, "~/code/acme", "alwaysAsk", true).await.unwrap();
        let copy = home.join(begun["copy"].as_str().unwrap().strip_prefix("~/").unwrap());
        // Its guard asks before the edit, and the card's answer goes back.
        until("a permission card", 90, || !there.events("thread.question").is_empty()).await;
        let said = there.events("thread.activity");
        assert!(
            said.iter().any(|event| event["text"] == "I’ll change the greeting."),
            "not the fake’s words: {said:?}"
        );
        let question = id_in(&there.events("thread.question")[0], "question").unwrap();
        there
            .ask(
                thread,
                Ask::Answer {
                    question,
                    answer: "allowOnce".into(),
                },
            )
            .await
            .unwrap();
        let review = |many: usize| {
            let tasks = there.events("thread.task");
            tasks.iter().filter(|task| task["status"] == "needsReview").count() >= many
        };
        until("Review", 90, || review(1)).await;
        let diff = there.ask(thread, Ask::Diff {}).await.unwrap();
        assert_eq!(diff["files"][0]["path"], "hello.txt");
        let file = there.ask(thread, Ask::FileDiff { path: "hello.txt".into() }).await.unwrap();
        assert!(file["diff"].as_str().unwrap().contains("+Hi"), "{file}");
        assert_eq!(std::fs::read_to_string(copy.join("hello.txt")).unwrap(), "Hi\nWorld\n");
        assert_eq!(
            std::fs::read_to_string(acme.join("hello.txt")).unwrap(),
            "Hello\nWorld\n",
            "the person's folder there is untouched"
        );
        let turns = there.ask(thread, Ask::Turns {}).await.unwrap();
        assert!(turns["turns"].as_array().is_some_and(|turns| !turns.is_empty()), "{turns}");

        let turn = there.ask(thread, Ask::TurnDiff { turn: 1 }).await.unwrap();
        assert_eq!(
            (&turn["files"][0]["path"], &turn["files"][0]["change"]),
            (&json!("hello.txt"), &json!("modified"))
        );
        let back = there.ask(thread, Ask::Rewind { turn: 0, preview: true }).await.unwrap();
        assert_eq!((&back["turn"], &back["restoredCount"]), (&json!(0), &json!(1)), "{back}");

        // The connection goes while the agent works: its engine ends there, and Reconnect finds the request stopped.
        script(json!([{ "steps": [{ "text": "Still at it." }], "hang": true }]));
        there.ask(thread, Ask::Steer { text: "Go on".into() }).await.unwrap();
        until("the second turn", 90, || {
            there
                .events("thread.activity")
                .iter()
                .any(|event| event["text"].as_str().is_some_and(|text| text.contains("Still at it")))
        })
        .await;
        hang_up(there.remotes.session(there.machine).unwrap().group);
        until("the loss", 15, || !there.events("remote.away").is_empty()).await;
        let back = there.remotes.connect(there.machine).await.unwrap();
        assert_eq!(
            (&back["lanes"][0]["thread"], &back["lanes"][0]["stopped"]),
            (&json!(thread), &json!(true)),
            "{back}"
        );
        script(json!([{ "steps": [edit("Hey\nWorld\n")], "resultText": "Done." }]));
        there
            .ask(
                thread,
                Ask::Resume {
                    text: Some("Go on".into()),
                },
            )
            .await
            .unwrap();
        until("the next question", 90, || there.events("thread.question").len() >= 2).await;
        let question = id_in(there.events("thread.question").last().unwrap(), "question").unwrap();
        there
            .ask(
                thread,
                Ask::Answer {
                    question,
                    answer: "allowOnce".into(),
                },
            )
            .await
            .unwrap();
        until("the next Review", 90, || review(2)).await;
        there.ask(thread, Ask::Archive {}).await.unwrap();
        there.remotes.disconnect(there.machine).await;
    }
}
