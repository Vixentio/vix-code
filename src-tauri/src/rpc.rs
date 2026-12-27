//! JSON-RPC 2.0 with the engine, one JSON object per line (docs/plans/2026-12-17-vix-code-design.md § 10.3 in the
//! app repository). A `Connection` works over any byte stream, so tests run it against an in-process fake engine.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, watch, Mutex, Semaphore};

use crate::failure::Failure;

/// The longest line the engine may send (its own limit is 1 MiB; anything longer is dropped, never buffered).
pub const MAXIMUM_LINE: usize = 1 << 20;

/// At most this many reverse requests from the engine may run at once (§ 19.4).
pub const MAX_REVERSE_IN_FLIGHT: usize = 16;

/// Lines waiting for the writer task. A request that can't queue its line before its deadline gives up whole, so a
/// line is never half written.
const QUEUED_LINES: usize = 16;
/// How long a request without a deadline, or an answer to the engine, may wait to queue its line.
const WRITE_LIMIT: Duration = Duration::from_secs(30);

enum Line {
    /// `line` holds it, without its newline.
    Read,
    /// It was longer than `MAXIMUM_LINE` and was dropped.
    Skipped,
}

/// Reads one line of at most `MAXIMUM_LINE` bytes. None at the end of the stream. A longer line is skipped up to its
/// newline, never buffered whole.
async fn next_line(reader: &mut (impl AsyncBufRead + Unpin), line: &mut Vec<u8>) -> Option<Line> {
    line.clear();
    let read = (&mut *reader).take(MAXIMUM_LINE as u64 + 1).read_until(b'\n', line).await.ok()?;
    if read == 0 {
        return None;
    }
    if line.last() == Some(&b'\n') {
        line.pop();
        return Some(Line::Read);
    }
    if line.len() <= MAXIMUM_LINE {
        // The last line, without a newline.
        return Some(Line::Read);
    }
    // Too long: drop the rest of it without keeping it.
    line.clear();
    loop {
        let buffer = reader.fill_buf().await.ok()?;
        if buffer.is_empty() {
            return None;
        }
        match buffer.iter().position(|&byte| byte == b'\n') {
            Some(end) => {
                reader.consume(end + 1);
                return Some(Line::Skipped);
            }
            None => {
                let length = buffer.len();
                reader.consume(length);
            }
        }
    }
}

pub enum Incoming {
    Response { id: u64, outcome: Result<Value, Failure> },
    Request { id: Value, method: String, params: Value },
    Notification { method: String, params: Value },
}

pub fn request_line(id: u64, method: &str, params: Value) -> String {
    let mut line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
    line.push('\n');
    line
}

/// Encodes a JSON-RPC 2.0 success response line, or None if it exceeds `MAXIMUM_LINE`.
pub fn result_line(id: &Value, result: Value) -> Option<String> {
    let mut line = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
    line.push('\n');
    (line.len() <= MAXIMUM_LINE).then_some(line)
}

/// Encodes a JSON-RPC 2.0 error response line with `data.reason` for fixed-word handling on the engine side.
pub fn error_line(id: &Value, code: i64, failure: &Failure) -> String {
    let mut line = json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": failure.message,
            "data": { "reason": failure.reason }
        }
    })
    .to_string();
    line.push('\n');
    line
}

fn error_code(reason: &str) -> i64 {
    match reason {
        "methodNotFound" => -32601,
        "invalidInput" | "invalidParams" => -32602,
        _ => -32000,
    }
}

fn is_valid_request_id(value: &Value) -> bool {
    value.is_string() || value.is_i64() || value.is_u64()
}

/// One line from the engine. Anything that isn't JSON-RPC 2.0 is dropped.
pub fn parse_line(line: &str) -> Option<Incoming> {
    let value: Value = serde_json::from_str(line).ok()?;
    if value.get("jsonrpc")?.as_str()? != "2.0" {
        return None;
    }
    if let Some(method) = value.get("method").and_then(Value::as_str) {
        let params = value.get("params").cloned().unwrap_or(Value::Null);
        if let Some(id) = value.get("id") {
            if !is_valid_request_id(id) {
                return None;
            }
            return Some(Incoming::Request {
                id: id.clone(),
                method: method.to_string(),
                params,
            });
        }
        return Some(Incoming::Notification {
            method: method.to_string(),
            params,
        });
    }
    let id = value.get("id")?.as_u64()?;
    if let Some(error) = value.get("error") {
        let reason = error.pointer("/data/reason").and_then(Value::as_str).unwrap_or("engineError");
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("The engine couldn't do that.");
        let mut failure = Failure::new(reason, message);
        if matches!(
            reason,
            "baseConflict"
                | "integrationConflict"
                | "newestBaseConflict"
                | "otherLanesConflict"
                | "conflictMarkers"
                | "conflictNotText"
                | "editedInLane"
        ) {
            if let Some(files) = error.pointer("/data/files").and_then(Value::as_array) {
                failure.files = files
                    .iter()
                    .take(50)
                    .filter_map(Value::as_str)
                    .filter(|name| name.len() <= 512 && !name.chars().any(char::is_control))
                    .filter_map(|name| crate::commands::change_path(name).ok())
                    .collect();
            }
        }
        if reason == "attachmentSecrets" {
            failure.secrets = crate::attachments::secrets_from(error.pointer("/data/secrets")).into();
        }
        if reason == "setupFailed" {
            failure.lines = setup_lines(error.pointer("/data/lines"));
        }
        if reason == "startNeedsYou" {
            failure.lines = start_lines(error.pointer("/data/lines"));
            failure.accept = error
                .pointer("/data/accept")
                .and_then(Value::as_str)
                .filter(|digest| digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()))
                .map(|digest| Box::new(digest.to_string()))
                // Lines that don't all fit in the question can't be said yes to.
                .filter(|_| !failure.lines.is_empty());
        }
        return Some(Incoming::Response { id, outcome: Err(failure) });
    }
    Some(Incoming::Response {
        id,
        outcome: Ok(value.get("result").cloned().unwrap_or(Value::Null)),
    })
}

/// What a start would run (`startNeedsYou`; the engine cuts each at 600 characters): all of it, or nothing.
fn start_lines(value: Option<&Value>) -> Vec<String> {
    const MAX_LINES: usize = 24;
    const MAX_CHARS: usize = 640;
    let Some(Value::Array(lines)) = value else { return Vec::new() };
    let shown: Option<Vec<String>> = lines
        .iter()
        .map(|line| line.as_str().filter(|text| text.chars().count() <= MAX_CHARS).map(str::to_string))
        .collect();
    shown.filter(|lines| lines.len() <= MAX_LINES).unwrap_or_default()
}

/// A failed setup's last lines (the engine sends at most 20, each cleaned, cut and redacted): strings only, at most 20 of
/// at most 400 characters, control characters dropped. They are shown as text, never run or opened.
pub fn setup_lines(value: Option<&Value>) -> Vec<String> {
    output_lines(value, 20)
}

/// The last `most` lines a command printed, bounded and cleaned the same way.
pub(crate) fn output_lines(value: Option<&Value>, most: usize) -> Vec<String> {
    const MAX_CHARS: usize = 400;
    let Some(Value::Array(lines)) = value else { return Vec::new() };
    lines
        .iter()
        .rev()
        .take(most)
        .rev()
        .filter_map(Value::as_str)
        .map(|line| line.chars().filter(|c| !c.is_control()).take(MAX_CHARS).collect())
        .collect()
}

pub type NotificationSink = Arc<dyn Fn(String, Value) + Send + Sync>;

/// Handles reverse JSON-RPC requests initiated by the engine (e.g. `host.backendCall`).
pub type RequestHandler = Arc<dyn Fn(String, Value) -> Pin<Box<dyn Future<Output = Result<Value, Failure>> + Send>> + Send + Sync>;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, Failure>>>>>;

pub fn engine_stopped() -> Failure {
    Failure::new(
        "engineStopped",
        "The engine stopped. Its agents stopped too; their changes so far are kept.",
    )
}

/// A live connection: requests matched to answers by id (answers may come in any order), notifications handed to
/// the sink, and every waiting request failed when the stream ends.
pub struct Connection {
    /// Whole lines for the writer task, the only place the engine's input is written.
    lines: mpsc::Sender<String>,
    pending: Pending,
    next_id: Mutex<u64>,
    closed: watch::Receiver<bool>,
}

impl Connection {
    pub fn new(
        reader: impl AsyncRead + Send + Unpin + 'static,
        writer: impl AsyncWrite + Send + Unpin + 'static,
        sink: NotificationSink,
    ) -> Arc<Self> {
        Self::with_handler(reader, writer, sink, None)
    }

    pub fn with_handler(
        reader: impl AsyncRead + Send + Unpin + 'static,
        writer: impl AsyncWrite + Send + Unpin + 'static,
        sink: NotificationSink,
        handler: Option<RequestHandler>,
    ) -> Arc<Self> {
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (closed_tx, closed) = watch::channel(false);
        let (lines, mut queued) = mpsc::channel::<String>(QUEUED_LINES);
        tokio::spawn(async move {
            let mut writer = writer;
            while let Some(line) = queued.recv().await {
                if writer.write_all(line.as_bytes()).await.is_err() || writer.flush().await.is_err() {
                    break;
                }
            }
        });
        let connection = Arc::new(Connection {
            lines,
            pending: pending.clone(),
            next_id: Mutex::new(0),
            closed,
        });
        let weak = Arc::downgrade(&connection);
        let reverse_slots = Arc::new(Semaphore::new(MAX_REVERSE_IN_FLIGHT));
        tokio::spawn(async move {
            let mut lines = BufReader::new(reader);
            let mut bytes = Vec::new();
            // One bad line (too long, not UTF-8, not JSON-RPC) is dropped; only the end of the stream ends the
            // connection, so a stray byte never stops every agent.
            while let Some(read) = next_line(&mut lines, &mut bytes).await {
                let Line::Read = read else { continue };
                let Ok(line) = std::str::from_utf8(&bytes) else { continue };
                match parse_line(line.trim_end()) {
                    Some(Incoming::Response { id, outcome }) => {
                        if let Some(waiting) = pending.lock().await.remove(&id) {
                            let _ = waiting.send(outcome);
                        }
                    }
                    Some(Incoming::Request { id, method, params }) => {
                        let Some(conn) = weak.upgrade() else { break };
                        let Some(handler) = handler.clone() else {
                            tokio::spawn(async move {
                                conn.respond_err(&id, &Failure::new("methodNotFound", "Unknown method.")).await;
                            });
                            continue;
                        };
                        match reverse_slots.clone().try_acquire_owned() {
                            Ok(permit) => {
                                tokio::spawn(async move {
                                    let _permit = permit;
                                    match handler(method, params).await {
                                        Ok(result) => conn.respond_ok(&id, result).await,
                                        Err(failure) => conn.respond_err(&id, &failure).await,
                                    }
                                });
                            }
                            Err(_) => {
                                tokio::spawn(async move {
                                    conn.respond_err(&id, &Failure::new("tooManyRequests", "Too many host requests are running at once."))
                                        .await;
                                });
                            }
                        }
                    }
                    Some(Incoming::Notification { method, params }) => sink(method, params),
                    None => {}
                }
            }
            for (_, waiting) in pending.lock().await.drain() {
                let _ = waiting.send(Err(engine_stopped()));
            }
            let _ = closed_tx.send(true);
        });
        connection
    }

    /// Writes a JSON-RPC 2.0 success answer to an engine-initiated request.
    pub async fn respond_ok(&self, id: &Value, result: Value) {
        if *self.closed.borrow() {
            return;
        }
        let Some(line) = result_line(id, result) else {
            self.respond_err(id, &Failure::new("tooLarge", "The answer is too large to send."))
                .await;
            return;
        };
        self.write_line(&line).await;
    }

    /// Writes a JSON-RPC 2.0 error answer to an engine-initiated request.
    pub async fn respond_err(&self, id: &Value, failure: &Failure) {
        if *self.closed.borrow() {
            return;
        }
        let line = error_line(id, error_code(&failure.reason), failure);
        self.write_line(&line).await;
    }

    async fn write_line(&self, line: &str) {
        let _ = tokio::time::timeout(WRITE_LIMIT, self.lines.send(line.to_string())).await;
    }

    /// Sends a request and waits for its answer (or the deadline, or the end of the stream).
    pub async fn request(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        if *self.closed.borrow() {
            return Err(engine_stopped());
        }
        let id = {
            let mut next = self.next_id.lock().await;
            *next += 1;
            *next
        };
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().await.insert(id, sender);
        // The deadline covers queueing the line too: an engine that stopped reading its input can't hold a caller.
        let started = tokio::time::Instant::now();
        let timed_out = || Failure::new("engineTimeout", "The engine didn't answer in time.");
        let queued = tokio::time::timeout(deadline.unwrap_or(WRITE_LIMIT), self.lines.send(request_line(id, method, params))).await;
        match queued {
            Ok(Ok(())) => {}
            Ok(Err(_)) => {
                self.pending.lock().await.remove(&id);
                return Err(engine_stopped());
            }
            Err(_) => {
                self.pending.lock().await.remove(&id);
                return Err(timed_out());
            }
        }
        let answer = match deadline {
            Some(deadline) => match tokio::time::timeout_at(started + deadline, receiver).await {
                Ok(answer) => answer,
                Err(_) => {
                    self.pending.lock().await.remove(&id);
                    return Err(timed_out());
                }
            },
            None => receiver.await,
        };
        answer.unwrap_or_else(|_| Err(engine_stopped()))
    }

    /// Whether the engine's output has ended.
    pub fn is_closed(&self) -> bool {
        *self.closed.borrow()
    }

    /// Resolves when the engine's output ends.
    pub async fn closed(&self) {
        let mut closed = self.closed.clone();
        while !*closed.borrow() {
            if closed.changed().await.is_err() {
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[test]
    fn only_conflicts_forward_bounded_relative_names() {
        let parse = |reason: &str, files: Value| {
            let line = json!({"jsonrpc":"2.0","id":1,"error":{"data":{"reason":reason,"files":files}}});
            let Some(Incoming::Response { outcome: Err(failure), .. }) = parse_line(&line.to_string()) else {
                panic!()
            };
            serde_json::to_value(failure).unwrap()
        };
        let bad = json!(["src/a.rs", "../a", "/tmp/b", "x".repeat(513), "a\nb", 1]);
        assert_eq!(parse("integrationConflict", bad.clone())["files"], json!(["src/a.rs"]));
        for reason in [
            "baseConflict",
            "newestBaseConflict",
            "conflictMarkers",
            "conflictNotText",
            "editedInLane",
        ] {
            assert_eq!(parse(reason, bad.clone())["files"], json!(["src/a.rs"]), "{reason}");
        }
        assert_eq!(parse("baseConflict", json!(vec!["a"; 51]))["files"].as_array().unwrap().len(), 50);
        assert!(parse("baseConflict", Value::Null).get("files").is_none());
        assert!(parse("other", json!(["a"])).get("files").is_none());
    }

    #[test]
    fn only_a_failed_setup_forwards_its_last_lines_bounded() {
        let parse = |reason: &str, lines: Value| {
            let line = json!({"jsonrpc":"2.0","id":1,"error":{"message":"Setup failed.","data":{"reason":reason,"lines":lines}}});
            let Some(Incoming::Response { outcome: Err(failure), .. }) = parse_line(&line.to_string()) else {
                panic!()
            };
            serde_json::to_value(failure).unwrap()
        };
        let failed = parse(
            "setupFailed",
            json!(["npm ERR! code ERESOLVE", "\u{1b}[31mred\u{7}", 3, "x".repeat(500)]),
        );
        assert_eq!(failed["lines"][0], "npm ERR! code ERESOLVE");
        assert_eq!(failed["lines"][1], "[31mred");
        assert_eq!(failed["lines"][2].as_str().unwrap().len(), 400);
        assert_eq!(failed["lines"].as_array().unwrap().len(), 3);
        let many: Vec<String> = (1..=30).map(|n| format!("line {n}")).collect();
        let kept = parse("setupFailed", json!(many))["lines"].clone();
        assert_eq!(
            (kept.as_array().unwrap().len(), &kept[0], &kept[19]),
            (20, &json!("line 11"), &json!("line 30"))
        );
        assert!(parse("other", json!(["a"])).get("lines").is_none());
        assert!(parse("setupFailed", json!("one")).get("lines").is_none());
        // What a start would run: all of it with its digest, or neither; the page never gets the digest.
        let start = |lines: Value, accept: &str| {
            let error = json!({"data":{"reason":"startNeedsYou","lines":lines,"accept":accept}});
            let line = json!({"jsonrpc":"2.0","id":1,"error":error});
            let Some(Incoming::Response { outcome: Err(failure), .. }) = parse_line(&line.to_string()) else {
                panic!()
            };
            assert!(serde_json::to_value(&failure).unwrap().get("accept").is_none());
            failure
        };
        let digest = "a".repeat(64);
        assert_eq!(start(json!(["Dev server: vite"]), &digest).accept, Some(Box::new(digest.clone())));
        assert_eq!(start(json!(["Dev server: vite"]), "x").accept, None);
        assert_eq!(start(json!(["Dev server: vite", "y".repeat(700)]), &digest).accept, None);
        assert_eq!(start(json!(vec!["z"; 25]), &digest).accept, None);
        assert_eq!(start(json!(["Dev server: vite", 3]), &digest).accept, None);
    }

    #[test]
    fn only_a_secrets_refusal_forwards_checked_findings() {
        let parse = |reason: &str, secrets: Value| {
            let line = json!({"jsonrpc":"2.0","id":1,"error":{"message":"No.","data":{"reason":reason,"secrets":secrets}}});
            let Some(Incoming::Response { outcome: Err(failure), .. }) = parse_line(&line.to_string()) else {
                panic!()
            };
            serde_json::to_value(failure).unwrap()
        };
        let found = json!([
            {"file":"config-1a2b3c4d.yaml","kind":"aws_access_key","confidence":"high","line":2},
            {"file":"config-1a2b3c4d.yaml","kind":"credential_assignment","confidence":"medium","line":3},
            // Dropped: a path, a kind that isn't a word, an unknown confidence, no line, a value where a kind goes.
            {"file":"../etc/passwd","kind":"aws_access_key","confidence":"high","line":1},
            {"file":"a-1a2b3c4d.txt","kind":"AKIA EXAMPLE","confidence":"high","line":1},
            {"file":"a-1a2b3c4d.txt","kind":"jwt","confidence":"certain","line":1},
            {"file":"a-1a2b3c4d.txt","kind":"jwt","confidence":"high"},
            {"file":"a-1a2b3c4d.txt","kind":"jwt","confidence":"high","line":0,"value":"secret"},
        ]);
        let failure = parse("attachmentSecrets", found.clone());
        assert_eq!(failure["secrets"], json!([found[0], found[1]]));
        assert!(!failure.to_string().contains("secret\""));
        assert!(parse("other", found).get("secrets").is_none());
        assert!(parse("attachmentSecrets", Value::Null).get("secrets").is_none());
        let many: Vec<Value> = (1..=60)
            .map(|line| json!({"file":"a-1a2b3c4d.txt","kind":"jwt","confidence":"high","line":line}))
            .collect();
        assert_eq!(parse("attachmentSecrets", json!(many))["secrets"].as_array().unwrap().len(), 50);
    }

    /// A fake engine: answers requests in reverse order, sends a notification first, then closes when told.
    async fn fake_engine(stream: tokio::io::DuplexStream, close_after: usize) {
        let (reader, mut writer) = split(stream);
        let mut lines = BufReader::new(reader).lines();
        let mut ids = Vec::new();
        while let Ok(Some(line)) = lines.next_line().await {
            let request: Value = serde_json::from_str(&line).unwrap();
            ids.push((request["id"].as_u64().unwrap(), request["method"].as_str().unwrap().to_string()));
            if ids.len() == close_after {
                break;
            }
        }
        writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"thread.activity\",\"params\":{\"kind\":\"narration\"}}\nnot json\n")
            .await
            .unwrap();
        for (id, method) in ids.iter().rev() {
            let answer = if method == "bad" {
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": "That thread isn't running here.", "data": { "reason": "threadNotFound" } } })
            } else {
                json!({ "jsonrpc": "2.0", "id": id, "result": { "method": method } })
            };
            writer.write_all(format!("{answer}\n").as_bytes()).await.unwrap();
        }
    }

    #[tokio::test]
    async fn answers_match_their_requests_in_any_order_and_notifications_reach_the_sink() {
        let (client, engine) = duplex(64 * 1024);
        tokio::spawn(fake_engine(engine, 3));
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(move |method, _| log.lock().unwrap().push(method)));
        let (a, b, c) = tokio::join!(
            connection.request("one", json!({}), None),
            connection.request("two", json!({}), None),
            connection.request("bad", json!({}), None),
        );
        assert_eq!(a.unwrap()["method"], "one");
        assert_eq!(b.unwrap()["method"], "two");
        assert_eq!(c.unwrap_err().reason, "threadNotFound");
        assert_eq!(*seen.lock().unwrap(), vec!["thread.activity".to_string()]);
    }

    #[tokio::test]
    async fn the_end_of_the_stream_fails_waiting_requests_and_later_ones() {
        let (client, engine) = duplex(1024);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let waiting = tokio::spawn({
            let connection = connection.clone();
            async move { connection.request("thread.approvePlan", json!({}), None).await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(engine);
        assert_eq!(waiting.await.unwrap().unwrap_err().reason, "engineStopped");
        connection.closed().await;
        assert_eq!(
            connection.request("hello", json!({}), None).await.unwrap_err().reason,
            "engineStopped"
        );
    }

    #[tokio::test]
    async fn a_deadline_gives_up_without_leaking_the_request() {
        let (client, _engine) = duplex(1024);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let answer = connection.request("hello", json!({}), Some(Duration::from_millis(30))).await;
        assert_eq!(answer.unwrap_err().reason, "engineTimeout");
        assert!(connection.pending.lock().await.is_empty());
    }

    /// An over-long line, invalid UTF-8 and garbage are each dropped alone: the connection keeps working, and the long
    /// line is never held whole.
    #[tokio::test]
    async fn one_bad_line_never_ends_the_connection() {
        let (client, engine) = duplex(64 * 1024);
        let (reader, writer) = split(client);
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        let connection = Connection::new(reader, writer, Arc::new(move |method, _| log.lock().unwrap().push(method)));
        let (engine_reader, mut engine_writer) = split(engine);
        let answering = tokio::spawn(async move {
            let mut requests = BufReader::new(engine_reader).lines();
            let request: Value = serde_json::from_str(&requests.next_line().await.unwrap().unwrap()).unwrap();
            // Two megabytes on one line, written in pieces as a pipe would deliver them.
            let piece = vec![b'x'; 64 * 1024];
            for _ in 0..32 {
                engine_writer.write_all(&piece).await.unwrap();
            }
            engine_writer.write_all(b"\n").await.unwrap();
            engine_writer
                .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"bad\xff\xfe\"}\n")
                .await
                .unwrap();
            engine_writer.write_all(b"\xc3\n[1,2\n").await.unwrap();
            engine_writer
                .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"thread.activity\",\"params\":{}}\n")
                .await
                .unwrap();
            let answer = json!({ "jsonrpc": "2.0", "id": request["id"], "result": { "ok": true } });
            engine_writer.write_all(format!("{answer}\n").as_bytes()).await.unwrap();
            engine_writer
        });
        let answer = tokio::time::timeout(Duration::from_secs(5), connection.request("hello", json!({}), None))
            .await
            .expect("the connection kept reading");
        assert_eq!(answer.unwrap()["ok"], true);
        assert_eq!(*seen.lock().unwrap(), vec!["thread.activity".to_string()]);
        assert!(!*connection.closed.borrow());
        drop(answering.await.unwrap());
    }

    #[tokio::test]
    async fn lines_up_to_the_limit_are_read_and_longer_ones_are_skipped_to_their_newline() {
        let mut line = Vec::new();
        let fits = format!("{}\n", "a".repeat(MAXIMUM_LINE));
        let long = format!("{}\nnext", "b".repeat(MAXIMUM_LINE + 1));
        let stream = format!("{fits}{long}");
        let mut reader = BufReader::new(stream.as_bytes());
        assert!(matches!(next_line(&mut reader, &mut line).await, Some(Line::Read)));
        assert_eq!(line.len(), MAXIMUM_LINE);
        assert!(matches!(next_line(&mut reader, &mut line).await, Some(Line::Skipped)));
        assert!(line.len() <= MAXIMUM_LINE + 1);
        assert!(matches!(next_line(&mut reader, &mut line).await, Some(Line::Read)));
        assert_eq!(line, b"next");
        assert!(next_line(&mut reader, &mut line).await.is_none());
    }

    /// An engine that stopped reading its input: the deadline covers the write too, so neither this request nor the
    /// ones behind it wait forever.
    #[tokio::test]
    async fn a_deadline_covers_a_write_the_engine_never_reads() {
        let (client, _engine) = duplex(256);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let big = json!({ "text": "x".repeat(64 * 1024) });
        let started = std::time::Instant::now();
        for _ in 0..(QUEUED_LINES + 4) {
            let answer = tokio::time::timeout(
                Duration::from_secs(5),
                connection.request("thread.steer", big.clone(), Some(Duration::from_millis(50))),
            )
            .await
            .expect("the request gave up at its deadline");
            assert_eq!(answer.unwrap_err().reason, "engineTimeout");
        }
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(connection.pending.lock().await.is_empty());
    }

    #[test]
    fn lines_that_are_not_json_rpc_are_dropped() {
        assert!(parse_line("{\"id\":1,\"result\":{}}").is_none());
        assert!(parse_line("[]").is_none());
        assert!(matches!(
            parse_line("{\"jsonrpc\":\"2.0\",\"id\":4,\"result\":null}"),
            Some(Incoming::Response {
                id: 4,
                outcome: Ok(Value::Null)
            })
        ));
        let line = request_line(2, "hello", json!({ "protocol": 1 }));
        assert!(line.ends_with('\n') && line.matches('\n').count() == 1);
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap(),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "hello", "params": { "protocol": 1 } })
        );
    }

    #[test]
    fn reverse_requests_parse_with_string_or_integer_ids_and_reject_invalid_ids() {
        assert!(matches!(
            parse_line(r#"{"jsonrpc":"2.0","id":"e-1","method":"host.backendCall","params":{"function":"sharing"}}"#),
            Some(Incoming::Request { id, method, .. }) if id == json!("e-1") && method == "host.backendCall"
        ));
        assert!(matches!(
            parse_line(r#"{"jsonrpc":"2.0","id":42,"method":"host.backendCall","params":{}}"#),
            Some(Incoming::Request { id, method, .. }) if id == json!(42) && method == "host.backendCall"
        ));
        assert!(matches!(
            parse_line(r#"{"jsonrpc":"2.0","method":"thread.task","params":{}}"#),
            Some(Incoming::Notification { method, .. }) if method == "thread.task"
        ));
        // Null or structured ids on requests are dropped rather than treated as notifications.
        assert!(parse_line(r#"{"jsonrpc":"2.0","id":null,"method":"host.backendCall"}"#).is_none());
        assert!(parse_line(r#"{"jsonrpc":"2.0","id":{},"method":"host.backendCall"}"#).is_none());
    }

    #[tokio::test]
    async fn reverse_requests_are_answered_with_ok_and_error_and_method_not_found() {
        let (client, engine) = duplex(64 * 1024);
        let (c_reader, c_writer) = split(client);
        let (e_reader, mut e_writer) = split(engine);
        let handler: RequestHandler = Arc::new(|method, params| {
            Box::pin(async move {
                if method == "host.backendCall" && params["function"] == "sharing" {
                    Ok(json!({ "status": 200, "body": { "ok": true } }))
                } else {
                    Err(Failure::new("notAllowed", "Vix Code doesn't make that host request."))
                }
            })
        });
        let _connection = Connection::with_handler(c_reader, c_writer, Arc::new(|_, _| {}), Some(handler));

        let mut engine_lines = BufReader::new(e_reader).lines();
        e_writer
            .write_all(
                concat!(
                    r#"{"jsonrpc":"2.0","id":"e-1","method":"host.backendCall","params":{"function":"sharing","body":{"action":"teamHostOpen"}}}"#,
                    "\n",
                    r#"{"jsonrpc":"2.0","id":"e-2","method":"host.backendCall","params":{"function":"chat","body":{}}}"#,
                    "\n",
                )
                .as_bytes(),
            )
            .await
            .unwrap();

        let mut replies: HashMap<String, Value> = HashMap::new();
        for _ in 0..2 {
            let line = tokio::time::timeout(Duration::from_secs(2), engine_lines.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let value: Value = serde_json::from_str(&line).unwrap();
            replies.insert(value["id"].as_str().unwrap().to_string(), value);
        }
        assert_eq!(replies["e-1"]["result"], json!({ "status": 200, "body": { "ok": true } }));
        assert_eq!(replies["e-2"]["error"]["code"], -32000);
        assert_eq!(replies["e-2"]["error"]["data"]["reason"], "notAllowed");
    }

    #[tokio::test]
    async fn reverse_requests_without_a_handler_return_method_not_found() {
        let (client, engine) = duplex(16 * 1024);
        let (c_reader, c_writer) = split(client);
        let (e_reader, mut e_writer) = split(engine);
        let _connection = Connection::new(c_reader, c_writer, Arc::new(|_, _| {}));

        let mut engine_lines = BufReader::new(e_reader).lines();
        e_writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":\"e-1\",\"method\":\"host.backendCall\",\"params\":{}}\n")
            .await
            .unwrap();
        let line = tokio::time::timeout(Duration::from_secs(2), engine_lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["id"], "e-1");
        assert_eq!(value["error"]["code"], -32601);
        assert_eq!(value["error"]["data"]["reason"], "methodNotFound");
    }

    #[tokio::test]
    async fn reverse_requests_enforce_sixteen_concurrent_cap_and_oversized_response_cap() {
        let (client, engine) = duplex(256 * 1024);
        let (c_reader, c_writer) = split(client);
        let (e_reader, mut e_writer) = split(engine);
        let (release_tx, release_rx) = watch::channel(false);
        let (started_tx, mut started_rx) = tokio::sync::mpsc::channel::<()>(MAX_REVERSE_IN_FLIGHT + 4);
        let handler: RequestHandler = Arc::new(move |method, params| {
            let mut rx = release_rx.clone();
            let started = started_tx.clone();
            Box::pin(async move {
                if method == "host.huge" {
                    return Ok(json!({ "blob": "x".repeat(MAXIMUM_LINE) }));
                }
                let _ = started.send(()).await;
                while !*rx.borrow() {
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
                Ok(json!({ "seq": params["seq"] }))
            })
        });
        let _connection = Connection::with_handler(c_reader, c_writer, Arc::new(|_, _| {}), Some(handler));
        let mut engine_lines = BufReader::new(e_reader).lines();

        // Fill all 16 reverse-request slots.
        for i in 0..MAX_REVERSE_IN_FLIGHT {
            let line = format!(r#"{{"jsonrpc":"2.0","id":"hold-{i}","method":"host.backendCall","params":{{"seq":{i}}}}}"#);
            e_writer.write_all(format!("{line}\n").as_bytes()).await.unwrap();
        }
        for _ in 0..MAX_REVERSE_IN_FLIGHT {
            tokio::time::timeout(Duration::from_secs(2), started_rx.recv())
                .await
                .unwrap()
                .unwrap();
        }

        // The 17th concurrent request is immediately refused with tooManyRequests.
        e_writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":\"overflow\",\"method\":\"host.backendCall\",\"params\":{\"seq\":99}}\n")
            .await
            .unwrap();
        let line = tokio::time::timeout(Duration::from_secs(2), engine_lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let overflow: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(overflow["id"], "overflow");
        assert_eq!(overflow["error"]["data"]["reason"], "tooManyRequests");

        // Release all 16 and verify every one succeeds.
        let _ = release_tx.send(true);
        for _ in 0..MAX_REVERSE_IN_FLIGHT {
            let line = tokio::time::timeout(Duration::from_secs(2), engine_lines.next_line())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let reply: Value = serde_json::from_str(&line).unwrap();
            assert!(reply.get("result").is_some(), "expected ok reply: {reply}");
        }

        // Once permits are returned, an oversized reply falls back to a tooLarge error instead of exceeding 1 MiB.
        e_writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":\"huge\",\"method\":\"host.huge\",\"params\":{}}\n")
            .await
            .unwrap();
        let line = tokio::time::timeout(Duration::from_secs(2), engine_lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let huge: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(huge["id"], "huge");
        assert_eq!(huge["error"]["data"]["reason"], "tooLarge");
    }
}
