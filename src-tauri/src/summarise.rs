//! Make room in a lane's conversation (`summariseV1`): the engine has the lane's own agent summarise it, in the same
//! session. Only the lane's id goes there; the engine says when it can't, and `thread.summary` says how it went.

use std::time::Duration;

use serde_json::json;
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::Availability;

impl Session {
    /// Answers once the summary began.
    async fn summarise(&self, thread: Uuid) -> Result<(), Failure> {
        if self.features.summarise != Availability::Available {
            return Err(Failure::new("protocolMismatch", "Update the engine to summarise a conversation."));
        }
        self.request("thread.summarise", json!({ "thread": thread }), Some(Duration::from_secs(60)))
            .await?;
        Ok(())
    }
}

#[tauri::command]
pub async fn thread_summarise(state: State<'_, AppState>, thread: Uuid) -> Result<(), Failure> {
    state.engine.session().await?.summarise(thread).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lanes::tests::session;

    #[tokio::test]
    async fn only_an_engine_that_has_it_is_asked_and_only_with_the_lane() {
        let thread = Uuid::new_v4();
        let (older, sent) = session(json!(["threadsV1"]), |_, _| json!({}));
        assert_eq!(older.summarise(thread).await.unwrap_err().reason, "protocolMismatch");
        assert!(sent.lock().unwrap().is_empty());
        let (session, sent) = session(json!(["threadsV1", "summariseV1"]), |_, _| json!({}));
        session.summarise(thread).await.unwrap();
        let sent = sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["method"], "thread.summarise");
        assert_eq!(sent[0]["params"], json!({ "thread": thread }));
    }
}
