//! One private Supabase Realtime connection for the person's teams: the database's content-free hints that a team's run
//! started, changed state or ended (`team:<share>`, `20270600000300_team_live_topic.sql`), and that a notification came
//! for the person (`user:<me>`). Nothing is sent on either topic; only ids and fixed words cross IPC, and the window
//! reads again from the server (`teamProjectStatus`, `workCards`, `assigned_read`) when a hint comes. Correctness never
//! depends on it: the window keeps polling while a team isn't live.
//!
//! A team topic an older server refuses (no policy yet) is marked not live and left alone until the next connection;
//! the socket and the other topics carry on.
use std::{sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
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

use tauri::{AppHandle, Emitter, State};

use crate::{auth::Account, backend, commands::AppState, config::Backend, failure::Failure};

const HEARTBEAT: Duration = Duration::from_secs(20);
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_MESSAGE: usize = 512 * 1024;
/// The most teams one connection follows.
pub const MAX_SHARES: usize = 20;
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// What the window asks to follow: the signed-in person and their teams (the Space shares' ids).
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct TeamLiveInput {
    pub user: Uuid,
    pub shares: Vec<Uuid>,
}

/// The teams to follow, in the window's order without repeats; None for an empty list (stop). More than 20 is refused.
fn rooms(input: TeamLiveInput) -> Result<Option<Room>, Failure> {
    let mut shares: Vec<Uuid> = Vec::with_capacity(input.shares.len());
    for share in input.shares {
        if !shares.contains(&share) {
            shares.push(share);
        }
    }
    if shares.len() > MAX_SHARES {
        return Err(Failure::invalid("Too many teams to follow."));
    }
    Ok((!shares.is_empty()).then_some(Room { user: input.user, shares }))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Room {
    user: Uuid,
    shares: Vec<Uuid>,
}

#[derive(Default)]
pub struct TeamLive {
    active: Mutex<Option<watch::Sender<Room>>>,
}

impl TeamLive {
    pub async fn stop(&self) {
        self.active.lock().await.take();
    }

    /// Follows `input`'s teams for its user, who must be the one signed in. The same input keeps the connection; a
    /// changed one replaces it; an empty list stops it.
    pub async fn follow(
        &self,
        input: TeamLiveInput,
        backend: &Backend,
        account: &Arc<Account>,
        emit: impl Fn(Value) + Send + Sync + 'static,
    ) -> Result<(), Failure> {
        let mut active = self.active.lock().await;
        let Some(room) = rooms(input)? else {
            active.take();
            return Ok(());
        };
        if !is_current(account, room.user).await {
            return Err(Failure::new("signedOut", "Sign in to follow your teams."));
        }
        if let Some(sender) = active.as_ref() {
            if *sender.borrow() == room && !sender.is_closed() {
                return Ok(());
            }
        }
        // Replacing the sender ends the previous connection, during a retry too.
        let (sender, receiver) = watch::channel(room);
        *active = Some(sender);
        tokio::spawn(run(receiver, backend.clone(), account.clone(), emit, HEARTBEAT));
        Ok(())
    }
}

/// Follows the person's teams in the main window (`team-live` events). Null, or an empty list, stops it.
#[tauri::command]
pub async fn team_live(app: AppHandle, state: State<'_, AppState>, input: Option<TeamLiveInput>) -> Result<(), Failure> {
    let Some(input) = input else {
        state.team_live.stop().await;
        return Ok(());
    };
    let (backend, account) = state.account()?;
    state
        .team_live
        .follow(input, backend, account, move |update| {
            let _ = app.emit_to("main", "team-live", update);
        })
        .await
}

async fn is_current(account: &Account, user: Uuid) -> bool {
    account.summary().await.user_id.as_deref().and_then(|id| id.parse().ok()) == Some(user)
}

fn not_live(room: &Room) -> impl Iterator<Item = Value> + '_ {
    room.shares.iter().map(|share| json!({"kind":"status","share":share,"live":false}))
}

async fn run(mut room: watch::Receiver<Room>, backend: Backend, account: Arc<Account>, emit: impl Fn(Value), heartbeat: Duration) {
    let followed = room.borrow().clone();
    let mut delay = 1;
    loop {
        let start = Instant::now();
        // Never cancel Account's single-flight refresh mid-rotation or print a transport error.
        if let Ok(token) = account.access_token().await {
            if !is_current(&account, followed.user).await || room.has_changed().is_err() {
                return;
            }
            let _ = connected(&mut room, &followed, &backend, &account, token, &emit, heartbeat).await;
        }
        if room.has_changed().is_err() {
            return;
        }
        not_live(&followed).for_each(&emit);
        if !is_current(&account, followed.user).await {
            return;
        }
        if start.elapsed() >= HEARTBEAT * 2 {
            delay = 1;
        }
        tokio::select! {
            _ = room.wait_for(|_| false) => return,
            _ = sleep(Duration::from_secs(delay)) => delay = (delay * 2).min(30),
        }
    }
}

// Phoenix v1 JSON frames. The publishable key selects the project; only the private joins carry the bearer.
async fn send(socket: &mut Socket, topic: &str, event: &str, payload: Value, reference: &str) -> Result<(), ()> {
    let frame = json!({"topic":topic,"event":event,"payload":payload,"ref":reference});
    timeout(TIMEOUT, socket.send(Message::Text(frame.to_string().into())))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

async fn connected(
    room: &mut watch::Receiver<Room>,
    followed: &Room,
    backend: &Backend,
    account: &Account,
    token: String,
    emit: &impl Fn(Value),
    heartbeat: Duration,
) -> Result<(), ()> {
    let mut url = backend.endpoint("realtime/v1/websocket");
    url.set_scheme(if url.scheme() == "https" { "wss" } else { "ws" })?;
    url.query_pairs_mut()
        .append_pair("apikey", &backend.publishable_key)
        .append_pair("vsn", "1.0.0");
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let (mut socket, _) = tokio::select! {
        _ = room.wait_for(|_| false) => return Ok(()),
        result = timeout(TIMEOUT, connect_async_with_config(url.as_str(), Some(config), false)) => result.map_err(|_| ())?.map_err(|_| ())?,
    };
    let mut router = Router::new(followed);
    for (topic, reference) in router.joins() {
        let join = json!({"access_token":token,"config":{
            "private":true, "presence":{"enabled":false,"key":""}, "broadcast":{"ack":false,"self":false}, "postgres_changes":[]
        }});
        send(&mut socket, &topic, "phx_join", join, &reference).await?;
    }

    let mut pulse = interval_at(Instant::now() + heartbeat, heartbeat);
    pulse.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let join_deadline = sleep(TIMEOUT);
    tokio::pin!(join_deadline);
    loop {
        let message = tokio::select! {
            _ = &mut join_deadline, if router.joining() => {
                // The person's own topic must answer; a team topic that never did is treated as refused.
                router.deadline_passed()?.into_iter().for_each(emit);
                continue;
            }
            changed = room.changed() => {
                // A sender only goes away (`stop`) or is replaced: this connection ends either way.
                let _ = changed;
                for (topic, reference) in router.joins() {
                    send(&mut socket, &topic, "phx_leave", json!({}), &format!("leave_{reference}")).await?;
                }
                return Ok(());
            }
            _ = pulse.tick() => {
                // A fresh join rechecks membership as well as rotating the token.
                if router.awaiting_pulse || account.access_token().await.map_err(|_| ())? != token || !is_current(account, followed.user).await {
                    return Err(());
                }
                send(&mut socket, "phoenix", "heartbeat", json!({}), "pulse").await?;
                router.awaiting_pulse = true;
                continue;
            }
            next = socket.next() => next.ok_or(())?.map_err(|_| ())?,
        };
        if room.has_changed().is_err() {
            return Ok(());
        }
        let Message::Text(text) = message else { continue };
        let frame: Value = serde_json::from_str(&text).map_err(|_| ())?;
        router.apply(&frame)?.into_iter().for_each(emit);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Join {
    Waiting,
    Live,
    Refused,
}

struct Team {
    share: Uuid,
    topic: String,
    reference: String,
    join: Join,
}

/// One connection's topics and what each frame means for the window. Pure, so every frame's handling is tested
/// without a socket: `apply` answers the updates to emit, or `Err` when the connection must start again.
struct Router {
    user_topic: String,
    listening: bool,
    teams: Vec<Team>,
    awaiting_pulse: bool,
}

impl Router {
    fn new(room: &Room) -> Self {
        Router {
            user_topic: format!("realtime:user:{}", room.user),
            listening: false,
            teams: room
                .shares
                .iter()
                .enumerate()
                .map(|(n, share)| Team {
                    share: *share,
                    topic: format!("realtime:team:{share}"),
                    reference: format!("team{n}"),
                    join: Join::Waiting,
                })
                .collect(),
            awaiting_pulse: false,
        }
    }

    /// Every topic and its join's reference: the person's own first, then each team's.
    fn joins(&self) -> Vec<(String, String)> {
        std::iter::once((self.user_topic.clone(), "user".to_string()))
            .chain(self.teams.iter().map(|team| (team.topic.clone(), team.reference.clone())))
            .collect()
    }

    fn joining(&self) -> bool {
        !self.listening || self.teams.iter().any(|team| team.join == Join::Waiting)
    }

    fn deadline_passed(&mut self) -> Result<Vec<Value>, ()> {
        if !self.listening {
            return Err(());
        }
        Ok(self
            .teams
            .iter_mut()
            .filter(|team| team.join == Join::Waiting)
            .map(|team| team.refuse())
            .collect())
    }

    fn apply(&mut self, frame: &Value) -> Result<Vec<Value>, ()> {
        let topic = frame["topic"].as_str().unwrap_or_default();
        let reference = frame["ref"].as_str();
        let payload = &frame["payload"];
        let event = frame["event"].as_str().unwrap_or_default();
        let failed = match event {
            "phx_error" | "phx_close" => true,
            "system" => payload["status"] == "error",
            "phx_reply" => payload["status"] != "ok",
            _ => false,
        };
        if topic == "phoenix" {
            if failed {
                return Err(());
            }
            if event == "phx_reply" && reference == Some("pulse") {
                self.awaiting_pulse = false;
            }
            return Ok(Vec::new());
        }
        if topic == self.user_topic {
            if failed {
                return Err(());
            }
            if event == "phx_reply" && reference == Some("user") {
                self.listening = true;
            } else if event == "broadcast" && self.listening && payload["event"] == "notification" {
                return Ok(vec![json!({"kind":"notification"})]);
            }
            return Ok(Vec::new());
        }
        // A topic this connection didn't join is someone else's business.
        let Some(team) = self.teams.iter_mut().find(|team| team.topic == topic) else {
            return Ok(Vec::new());
        };
        if failed {
            // Only its own join's reply refuses it; a stray reply with another reference changes nothing.
            let own = event != "phx_reply" || reference == Some(team.reference.as_str());
            return Ok(if own && team.join != Join::Refused {
                vec![team.refuse()]
            } else {
                Vec::new()
            });
        }
        match event {
            "phx_reply" if reference == Some(team.reference.as_str()) && team.join == Join::Waiting => {
                team.join = Join::Live;
                Ok(vec![json!({"kind":"status","share":team.share,"live":true})])
            }
            "broadcast" if team.join == Join::Live && payload["event"] == "run" => {
                Ok(run_hint(team.share, &payload["payload"]).into_iter().collect())
            }
            // A shared goal changed: its id, to read it again.
            "broadcast" if team.join == Join::Live && payload["event"] == "goal" => Ok(backend::uuid_text(payload["payload"].get("goal"))
                .map(|goal| json!({"kind":"goal","share":team.share,"goal":goal}))
                .into_iter()
                .collect()),
            _ => Ok(Vec::new()),
        }
    }
}

impl Team {
    fn refuse(&mut self) -> Value {
        self.join = Join::Refused;
        json!({"kind":"status","share":self.share,"live":false})
    }
}

/// A team's run changed: the request and run ids, the owner's project id (or null) and the run's state word. The team
/// is the topic's, never the payload's.
fn run_hint(share: Uuid, payload: &Value) -> Option<Value> {
    let work = backend::uuid_text(payload.get("work"))?;
    let run = backend::uuid_text(payload.get("run"))?;
    let project = match payload.get("project") {
        None | Some(Value::Null) => Value::Null,
        project => Value::from(backend::uuid_text(project)?),
    };
    let state = backend::state_word(payload.get("state"))?;
    Some(json!({"kind":"run","share":share,"work":work,"run":run,"project":project,"state":state}))
}

#[cfg(test)]
mod tests;
