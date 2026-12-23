//! Stop one command a lane's agent left running in the background (`backgroundStopV1`), while its turn goes on. The lane
//! and the tool call that started it go to the engine, which has the agent stop its own command; no process is named
//! or signalled here.

use std::time::Duration;

use serde_json::json;
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::Availability;

/// The engine's own limit for a call's id.
const LONGEST_ID: usize = 200;

impl Session {
    /// Answers once the agent said it stopped the command.
    async fn stop_background(&self, thread: Uuid, id: &str) -> Result<(), Failure> {
        if self.features.background_stop != Availability::Available {
            return Err(Failure::new("protocolMismatch", "Update the engine to stop one command."));
        }
        if id.is_empty() || id.chars().count() > LONGEST_ID {
            return Err(Failure::new("invalidParams", "That command isn’t one of this agent’s."));
        }
        self.request(
            "thread.stopBackground",
            json!({ "thread": thread, "id": id }),
            Some(Duration::from_secs(20)),
        )
        .await?;
        Ok(())
    }
}

#[tauri::command]
pub async fn thread_stop_background(state: State<'_, AppState>, thread: Uuid, id: String) -> Result<(), Failure> {
    state.engine.session().await?.stop_background(thread, &id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lanes::tests::session;

    #[tokio::test]
    async fn only_an_engine_that_has_it_is_asked_and_only_with_the_lane_and_the_call() {
        let thread = Uuid::new_v4();
        let (older, sent) = session(json!(["threadsV1"]), |_, _| json!({}));
        assert_eq!(
            older.stop_background(thread, "call-1").await.unwrap_err().reason,
            "protocolMismatch"
        );
        assert!(sent.lock().unwrap().is_empty());
        let (session, sent) = session(json!(["threadsV1", "backgroundStopV1"]), |_, _| json!({}));
        for id in [String::new(), "x".repeat(LONGEST_ID + 1)] {
            assert_eq!(session.stop_background(thread, &id).await.unwrap_err().reason, "invalidParams");
        }
        session.stop_background(thread, "call-1").await.unwrap();
        let sent = sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["method"], "thread.stopBackground");
        assert_eq!(sent[0]["params"], json!({ "thread": thread, "id": "call-1" }));
    }
}
