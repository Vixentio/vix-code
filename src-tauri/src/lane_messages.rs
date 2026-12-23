//! Messages between the agents of one request (`laneMessagesV1`): the person turns them on or off for the request. The
//! engine checks each message, counts them and delivers them; nothing here sends one.

use std::collections::HashSet;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::Availability;

/// As the engine's own bounds.
const LANES: std::ops::RangeInclusive<usize> = 2..=12;
const NAME_CHARS: usize = 60;

#[derive(Debug, Deserialize)]
pub struct Lane {
    thread: Uuid,
    name: String,
}

impl Session {
    /// How many messages the lanes may send together, as the engine says.
    async fn lane_messages(&self, lanes: &[Lane], on: bool) -> Result<u64, Failure> {
        if self.features.lane_messages != Availability::Available {
            return Err(Failure::new(
                "protocolMismatch",
                "Update the engine to let agents message each other.",
            ));
        }
        let distinct: HashSet<_> = lanes.iter().map(|lane| lane.thread).collect();
        if !LANES.contains(&lanes.len()) || distinct.len() != lanes.len() {
            return Err(Failure::invalid("Choose the agents of one request."));
        }
        let lanes: Vec<_> = lanes
            .iter()
            .map(|lane| json!({ "thread": lane.thread, "name": lane.name.chars().take(NAME_CHARS).collect::<String>() }))
            .collect();
        let answer = self
            .request(
                "thread.messaging",
                json!({ "lanes": lanes, "on": on }),
                Some(Duration::from_secs(30)),
            )
            .await?;
        match (&answer["on"], answer["limit"].as_u64()) {
            (Value::Bool(now), Some(limit)) if *now == on => Ok(limit),
            _ => Err(Failure::new(
                "protocolMismatch",
                "Couldn't read the engine's answer about messages.",
            )),
        }
    }
}

#[tauri::command]
pub async fn thread_messaging(state: State<'_, AppState>, lanes: Vec<Lane>, on: bool) -> Result<u64, Failure> {
    state.engine.session().await?.lane_messages(&lanes, on).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lanes::tests::session;

    fn lane(name: &str) -> Lane {
        Lane {
            thread: Uuid::new_v4(),
            name: name.into(),
        }
    }

    #[tokio::test]
    async fn only_an_engine_that_has_them_is_asked_and_only_for_two_or_more_agents() {
        let (older, sent) = session(json!(["threadsV1"]), |_, _| json!({}));
        let two = [lane("Builder"), lane(&"é".repeat(70))];
        assert_eq!(older.lane_messages(&two, true).await.unwrap_err().reason, "protocolMismatch");
        assert!(sent.lock().unwrap().is_empty());

        let (session, sent) = session(
            json!(["threadsV1", "laneMessagesV1"]),
            |_, params| json!({ "on": params["on"], "limit": 20 }),
        );
        for bad in [vec![], vec![lane("A")], (0..13).map(|_| lane("A")).collect()] {
            assert_eq!(session.lane_messages(&bad, true).await.unwrap_err().reason, "invalidInput");
        }
        let same = lane("A");
        let twice = [
            Lane {
                thread: same.thread,
                name: "B".into(),
            },
            same,
        ];
        assert_eq!(session.lane_messages(&twice, true).await.unwrap_err().reason, "invalidInput");
        assert_eq!(session.lane_messages(&two, true).await.unwrap(), 20);
        let sent = sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["method"], "thread.messaging");
        assert_eq!(sent[0]["params"]["lanes"][0], json!({ "thread": two[0].thread, "name": "Builder" }));
        assert_eq!(sent[0]["params"]["lanes"][1]["name"].as_str().unwrap().chars().count(), 60);
    }

    #[tokio::test]
    async fn an_answer_that_says_something_else_is_not_believed() {
        let (session, _) = session(json!(["threadsV1", "laneMessagesV1"]), |_, _| json!({ "on": false, "limit": 20 }));
        let two = [lane("A"), lane("B")];
        assert_eq!(session.lane_messages(&two, true).await.unwrap_err().reason, "protocolMismatch");
        assert_eq!(session.lane_messages(&two, false).await.unwrap(), 20);
    }
}
