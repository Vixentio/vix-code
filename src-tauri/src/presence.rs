//! One private Supabase Realtime connection for the request on screen. Presence is ephemeral and
//! untrusted. Only ids, fixed tab words and whether someone is typing (never what) cross IPC. Driver authority always comes from a server read.
use std::{collections::BTreeMap, sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::sync::{watch, Mutex};
use tokio::time::{interval_at, sleep, timeout, Instant, MissedTickBehavior};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};
use uuid::Uuid;

use crate::{auth::Account, config::Backend, failure::Failure};

const HEARTBEAT: Duration = Duration::from_secs(20);
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_MESSAGE: usize = 512 * 1024;
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Tab {
    Thread,
    Grid,
    Diff,
    Terminal,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Focus {
    user: Uuid,
    share: Uuid,
    work: Uuid,
    lane: Option<Uuid>,
    tab: Tab,
    #[serde(default)]
    typing: bool,
}

#[derive(Default)]
pub struct Presence {
    active: Mutex<Option<watch::Sender<Focus>>>,
}

impl Presence {
    pub async fn stop(&self) {
        self.active.lock().await.take();
    }

    pub async fn follow(
        &self,
        focus: Focus,
        backend: &Backend,
        account: &Arc<Account>,
        emit: impl Fn(Value) + Send + Sync + 'static,
    ) -> Result<(), Failure> {
        let mut active = self.active.lock().await;
        if !is_current(account, focus.user).await {
            return Err(Failure::new("signedOut", "Sign in to see who is here."));
        }
        if let Some(sender) = active.as_ref() {
            let current = *sender.borrow();
            if (current.user, current.share, current.work) == (focus.user, focus.share, focus.work) && !sender.is_closed() {
                if focus != current {
                    sender.send_replace(focus);
                }
                return Ok(());
            }
        }
        // Replacing the sender also cancels the previous request, including during retry.
        let (sender, receiver) = watch::channel(focus);
        *active = Some(sender);
        tokio::spawn(run(receiver, backend.clone(), account.clone(), emit, HEARTBEAT));
        Ok(())
    }
}

async fn is_current(account: &Account, user: Uuid) -> bool {
    account.summary().await.user_id.as_deref().and_then(|id| id.parse().ok()) == Some(user)
}

async fn run(mut focus: watch::Receiver<Focus>, backend: Backend, account: Arc<Account>, emit: impl Fn(Value), heartbeat: Duration) {
    let room = *focus.borrow();
    let mut delay = 1;
    loop {
        let start = Instant::now();
        // Never cancel Account's single-flight refresh mid-rotation or print a transport error.
        if let Ok(token) = account.access_token().await {
            if !is_current(&account, room.user).await || focus.has_changed().is_err() {
                return;
            }
            let _ = connected(&mut focus, &backend, &account, token, &emit, heartbeat).await;
        }
        if focus.has_changed().is_err() {
            return;
        }
        emit(json!({"share":room.share,"work":room.work,"people":[]}));
        if !is_current(&account, room.user).await {
            return;
        }
        if start.elapsed() >= HEARTBEAT * 2 {
            delay = 1;
        }
        tokio::select! {
            _ = focus.wait_for(|_| false) => return,
            _ = sleep(Duration::from_secs(delay)) => delay = (delay * 2).min(30),
        }
    }
}

// Phoenix v1 JSON frames. The publishable key selects the project. Only the private joins carry the bearer.
async fn send(socket: &mut Socket, topic: &str, event: &str, payload: Value, reference: &str) -> Result<(), ()> {
    let frame = json!({"topic":topic,"event":event,"payload":payload,"ref":reference});
    timeout(TIMEOUT, socket.send(Message::Text(frame.to_string().into())))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

async fn track(socket: &mut Socket, topic: &str, focus: Focus) -> Result<(), ()> {
    let mut payload = json!({"type":"presence","event":"track","payload":{"user":focus.user,"lane":focus.lane,"tab":focus.tab}});
    if focus.typing {
        payload["payload"]["typing"] = json!(true);
    }
    send(socket, topic, "presence", payload, "track").await
}

async fn connected(
    focus: &mut watch::Receiver<Focus>,
    backend: &Backend,
    account: &Account,
    token: String,
    emit: &impl Fn(Value),
    heartbeat: Duration,
) -> Result<(), ()> {
    let room = *focus.borrow();
    let mut url = backend.endpoint("realtime/v1/websocket");
    url.set_scheme(if url.scheme() == "https" { "wss" } else { "ws" })?;
    url.query_pairs_mut()
        .append_pair("apikey", &backend.publishable_key)
        .append_pair("vsn", "1.0.0");
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let (mut socket, _) = tokio::select! {
        _ = focus.wait_for(|_| false) => return Ok(()),
        result = timeout(TIMEOUT, connect_async_with_config(url.as_str(), Some(config), false)) => result.map_err(|_| ())?.map_err(|_| ())?,
    };
    let work = format!("realtime:work:{}:{}", room.share, room.work);
    let user = format!("realtime:user:{}", room.user);
    for (topic, reference, presence) in [
        (&work, "work", json!({"enabled":true,"key":room.user})),
        (&user, "user", json!({"enabled":false,"key":""})),
    ] {
        let join = json!({"access_token":token,"config":{
            "private":true, "presence":presence, "broadcast":{"ack":false,"self":false}, "postgres_changes":[]
        }});
        send(&mut socket, topic, "phx_join", join, reference).await?;
    }

    let mut roster = Roster::default();
    let (mut watching, mut listening, mut awaiting_reply) = (false, false, false);
    let mut pulse = interval_at(Instant::now() + heartbeat, heartbeat);
    pulse.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let join_deadline = sleep(TIMEOUT);
    tokio::pin!(join_deadline);
    loop {
        let message = tokio::select! {
            _ = &mut join_deadline, if !watching || !listening => return Err(()),
            changed = focus.changed() => {
                if changed.is_err() {
                    send(&mut socket, &work, "phx_leave", json!({}), "leave").await?;
                    send(&mut socket, &user, "phx_leave", json!({}), "leave_user").await?;
                    return Ok(());
                }
                if watching {
                    let next = *focus.borrow_and_update();
                    track(&mut socket, &work, next).await?;
                }
                continue;
            }
            _ = pulse.tick() => {
                // A fresh join rechecks membership as well as rotating the token. A silent peer
                // must not keep faces on screen indefinitely.
                if awaiting_reply || account.access_token().await.map_err(|_| ())? != token || !is_current(account, room.user).await {
                    return Err(());
                }
                send(&mut socket, "phoenix", "heartbeat", json!({}), "pulse").await?;
                awaiting_reply = true;
                continue;
            }
            next = socket.next() => next.ok_or(())?.map_err(|_| ())?,
        };
        if focus.has_changed().is_err() {
            return Ok(());
        }
        let Message::Text(text) = message else { continue };
        let frame: Value = serde_json::from_str(&text).map_err(|_| ())?;
        let topic = frame["topic"].as_str().unwrap_or_default();
        let payload = &frame["payload"];
        let event = frame["event"].as_str().unwrap_or_default();
        match event {
            "phx_error" | "phx_close" => return Err(()),
            "system" if payload["status"] == "error" => return Err(()),
            "phx_reply" if payload["status"] != "ok" => return Err(()),
            "phx_reply" if topic == "phoenix" && frame["ref"] == "pulse" => awaiting_reply = false,
            "phx_reply" if topic == work && frame["ref"] == "work" => {
                watching = true;
                let current = *focus.borrow_and_update();
                track(&mut socket, &work, current).await?;
            }
            "phx_reply" if topic == user && frame["ref"] == "user" => listening = true,
            "presence_state" | "presence_diff" if watching && topic == work => {
                roster.apply(event, payload)?;
                emit(json!({"share":room.share,"work":room.work,"people":roster.people()}));
            }
            "broadcast" if watching && topic == work && payload["event"] == "run" => {
                if let Some(run) = run_hint(&payload["payload"]) {
                    emit(json!({"share":room.share,"work":room.work,"run":run}));
                }
            }
            "broadcast" if listening && topic == user && payload["payload"]["work"] == room.work.to_string() => {
                emit(json!({"share":room.share,"work":room.work,"hint":true}));
            }
            _ => {}
        }
    }
}

/// The largest whole number JavaScript holds exactly: a `seq` above it can't reach the window intact.
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// The request's run changed (`20270710000000_run_live_status.sql`): its id, its state word and its revision, which is
/// at least its newest event's `seq`, so the window reads `runEvents` after the last one it has. Nothing else crosses.
fn run_hint(payload: &Value) -> Option<Value> {
    let run = payload["run"]
        .as_str()
        .filter(|id| id.len() == 36)
        .and_then(|id| Uuid::parse_str(id).ok())?;
    let state = payload["state"]
        .as_str()
        .filter(|word| (1..=32).contains(&word.len()) && word.chars().all(|c| c.is_ascii_lowercase() || c == '_'))?;
    let seq = payload["seq"].as_u64().filter(|seq| *seq <= MAX_SAFE_INTEGER)?;
    Some(json!({"run":run,"state":state,"seq":seq}))
}

#[derive(Deserialize, Serialize)]
struct Person {
    user: Uuid,
    lane: Option<Uuid>,
    tab: Option<Tab>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    typing: bool,
}

/// Multiple devices may track the same key. A lane change joins a new phx_ref and leaves the old one.
#[derive(Default)]
struct Roster(BTreeMap<(String, String), Person>);

impl Roster {
    fn apply(&mut self, event: &str, payload: &Value) -> Result<(), ()> {
        if event == "presence_state" {
            self.0.clear();
            self.update(payload, true)?;
        } else {
            self.update(&payload["leaves"], false)?;
            self.update(&payload["joins"], true)?;
        }
        Ok(())
    }

    fn update(&mut self, entries: &Value, join: bool) -> Result<(), ()> {
        let Some(entries) = entries.as_object() else { return Ok(()) };
        for (key, state) in entries {
            let Some(metas) = state["metas"].as_array() else { continue };
            for meta in metas {
                let Some(reference) = meta["phx_ref"].as_str() else { continue };
                if key.len() > 128 || reference.len() > 128 {
                    continue;
                }
                let id = (key.clone(), reference.to_owned());
                if !join {
                    self.0.remove(&id);
                } else if let Ok(person) = Person::deserialize(meta) {
                    self.0.insert(id, person);
                    if self.0.len() > 2048 {
                        return Err(());
                    }
                }
            }
        }
        Ok(())
    }

    fn people(&self) -> Vec<&Person> {
        self.0.values().collect()
    }
}

#[cfg(test)]
mod tests;
