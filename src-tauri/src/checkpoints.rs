//! A lane's turns and Rewind to here (engine protocol 1.6, `checkpointsV1`; design § 4.4 and § 6.2). The webview names
//! a thread, a turn number and, for one file's diff, a path of the change; the engine finds the copy and its
//! checkpoints itself. An engine without the capability answers `protocolMismatch`, so the app can say why.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{change_path, AppState};
use crate::engine::Session;
use crate::failure::Failure;

const QUICK: Option<Duration> = Some(Duration::from_secs(30));
/// The engine keeps at most 200 checkpoints a lane, numbered upward even after rewinds.
const MAXIMUM_TURN: u32 = 1_600;

pub(crate) fn turn(number: u32) -> Result<u32, Failure> {
    if number > MAXIMUM_TURN {
        return Err(Failure::invalid("That isn't a checkpoint of this conversation."));
    }
    Ok(number)
}

impl Session {
    async fn checkpoints(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        if !self.checkpoints_v1 {
            return Err(Failure::new(
                "protocolMismatch",
                "This engine doesn't keep checkpoints. Update Vix Code to rewind a conversation.",
            ));
        }
        self.request(method, params, deadline).await
    }

    pub(crate) async fn turns(&self, thread: Uuid) -> Result<Value, Failure> {
        self.checkpoints("thread.turns", json!({ "thread": thread }), QUICK).await
    }

    pub(crate) async fn turn_diff(&self, thread: Uuid, number: u32) -> Result<Value, Failure> {
        self.checkpoints("thread.turnDiff", json!({ "thread": thread, "turn": turn(number)? }), QUICK)
            .await
    }

    pub(crate) async fn turn_file_diff(&self, thread: Uuid, number: u32, path: &str) -> Result<Value, Failure> {
        let path = change_path(path)?;
        self.checkpoints(
            "thread.turnFileDiff",
            json!({ "thread": thread, "turn": turn(number)?, "path": path }),
            QUICK,
        )
        .await
    }

    /// Who wrote each line of a file of the lane (`lineAuthorsV1`): as a turn left it, as the recorded change has it, or
    /// as it is now. The window asks only an engine that says it has this.
    pub(crate) async fn line_authors(&self, thread: Uuid, path: &str, number: Option<u32>, recorded: bool) -> Result<Value, Failure> {
        let mut params = json!({ "thread": thread, "path": change_path(path)? });
        if let Some(number) = number {
            params["turn"] = json!(turn(number)?);
        } else if recorded {
            params["recorded"] = json!(true);
        }
        self.checkpoints("thread.lineAuthors", params, QUICK).await
    }

    /// Rewinding a large copy reads and writes many files; a preview only reads.
    pub(crate) async fn rewind(&self, thread: Uuid, number: u32, preview: bool) -> Result<Value, Failure> {
        let params = json!({ "thread": thread, "turn": turn(number)?, "preview": preview });
        self.checkpoints("thread.rewind", params, Some(Duration::from_secs(120))).await
    }
}

#[tauri::command]
pub async fn thread_turns(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.turns(thread).await
}

#[tauri::command]
pub async fn thread_turn_diff(state: State<'_, AppState>, thread: Uuid, turn: u32) -> Result<Value, Failure> {
    state.engine.session().await?.turn_diff(thread, turn).await
}

#[tauri::command]
pub async fn thread_turn_file_diff(state: State<'_, AppState>, thread: Uuid, turn: u32, path: String) -> Result<Value, Failure> {
    state.engine.session().await?.turn_file_diff(thread, turn, &path).await
}

#[tauri::command]
pub async fn thread_rewind(state: State<'_, AppState>, thread: Uuid, turn: u32, preview: bool) -> Result<Value, Failure> {
    state.engine.session().await?.rewind(thread, turn, preview).await
}

#[tauri::command]
pub async fn thread_line_authors(
    state: State<'_, AppState>,
    thread: Uuid,
    path: String,
    turn: Option<u32>,
    recorded: bool,
) -> Result<Value, Failure> {
    state.engine.session().await?.line_authors(thread, &path, turn, recorded).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use std::sync::{Arc, Mutex};
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// A fake engine that echoes each request's params and records what it was sent.
    fn session(capabilities: Value) -> (Session, Arc<Mutex<Vec<Value>>>) {
        let (client, server) = duplex(8192);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, mut output) = split(server);
        let requests = Arc::new(Mutex::new(vec![]));
        let log = requests.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                log.lock().unwrap().push(request.clone());
                let response = result_line(&request["id"], request["params"].clone()).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let session = Session::new(connection, &json!({ "capabilities": capabilities }), Default::default());
        (session, requests)
    }

    #[tokio::test]
    async fn an_engine_without_checkpoints_is_told_apart_and_sent_nothing() {
        let (session, requests) = session(json!(["threadsV1", "environmentsV1"]));
        let thread = Uuid::new_v4();
        assert_eq!(session.turns(thread).await.unwrap_err().reason, "protocolMismatch");
        assert_eq!(session.rewind(thread, 1, false).await.unwrap_err().reason, "protocolMismatch");
        assert!(requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn requests_carry_only_checked_words_to_the_engine() {
        let (session, requests) = session(json!(["checkpointsV1"]));
        let thread = Uuid::new_v4();
        session.turns(thread).await.unwrap();
        session.turn_diff(thread, 2).await.unwrap();
        session.turn_file_diff(thread, 2, " src/app.ts ").await.unwrap();
        session.rewind(thread, 0, true).await.unwrap();
        session.rewind(thread, 3, false).await.unwrap();
        let sent = requests.lock().unwrap().clone();
        let methods: Vec<_> = sent.iter().map(|request| request["method"].as_str().unwrap().to_string()).collect();
        assert_eq!(
            methods,
            [
                "thread.turns",
                "thread.turnDiff",
                "thread.turnFileDiff",
                "thread.rewind",
                "thread.rewind"
            ]
        );
        assert_eq!(sent[2]["params"]["path"], "src/app.ts");
        assert_eq!(sent[3]["params"], json!({ "thread": thread, "turn": 0, "preview": true }));
        assert_eq!(sent[4]["params"]["preview"], false);

        // Paths that leave the change and impossible turn numbers never reach the engine.
        for path in ["../secret", "/etc/hosts", "", "C:\\x"] {
            assert_eq!(session.turn_file_diff(thread, 1, path).await.unwrap_err().reason, "invalidInput");
        }
        assert_eq!(
            session.rewind(thread, MAXIMUM_TURN + 1, false).await.unwrap_err().reason,
            "invalidInput"
        );
        assert_eq!(session.turn_diff(thread, u32::MAX).await.unwrap_err().reason, "invalidInput");
        assert_eq!(requests.lock().unwrap().len(), 5);

        session.line_authors(thread, "a.ts", Some(2), true).await.unwrap();
        session.line_authors(thread, "a.ts", None, true).await.unwrap();
        session.line_authors(thread, "a.ts", None, false).await.unwrap();
        assert_eq!(
            session.line_authors(thread, "../a", None, false).await.unwrap_err().reason,
            "invalidInput"
        );
        let sent = requests.lock().unwrap().clone();
        assert_eq!(sent[5]["params"], json!({ "thread": thread, "path": "a.ts", "turn": 2 }));
        assert_eq!(sent[6]["params"], json!({ "thread": thread, "path": "a.ts", "recorded": true }));
        assert_eq!(sent[7]["params"], json!({ "thread": thread, "path": "a.ts" }));
    }
}
