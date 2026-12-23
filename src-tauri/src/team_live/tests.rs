use super::*;
use crate::auth::{AuthClient, MemoryVault, StoredSession, Vault};
use crate::testing::{http_server, Reply};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::accept_async;

type Peer = WebSocketStream<TcpStream>;

fn room(teams: usize) -> Room {
    Room {
        user: Uuid::new_v4(),
        shares: (0..teams).map(|_| Uuid::new_v4()).collect(),
    }
}

fn reply(topic: &str, reference: &str, status: &str) -> Value {
    json!({"event":"phx_reply","topic":topic,"ref":reference,"payload":{"status":status,"response":{}}})
}

fn broadcast(topic: &str, event: &str, payload: Value) -> Value {
    json!({"event":"broadcast","topic":topic,"payload":{"type":"broadcast","event":event,"payload":payload}})
}

fn team_topic(share: Uuid) -> String {
    format!("realtime:team:{share}")
}

/// A router whose person's topic and every team answered ok.
fn live_router(room: &Room) -> Router {
    let mut router = Router::new(room);
    router.apply(&reply(&router.user_topic.clone(), "user", "ok")).unwrap();
    for (n, share) in room.shares.iter().enumerate() {
        router.apply(&reply(&team_topic(*share), &format!("team{n}"), "ok")).unwrap();
    }
    router
}

#[test]
fn the_window_names_only_its_user_and_up_to_twenty_distinct_teams() {
    let user = Uuid::new_v4();
    let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
    let input: TeamLiveInput = serde_json::from_value(json!({"user":user,"shares":[a,b,a]})).unwrap();
    assert_eq!(rooms(input).unwrap(), Some(Room { user, shares: vec![a, b] }));
    assert_eq!(rooms(TeamLiveInput { user, shares: vec![] }).unwrap(), None);
    let twenty: Vec<Uuid> = (0..20).map(|_| Uuid::new_v4()).collect();
    let mut repeated = twenty.clone();
    repeated.extend(twenty.iter().take(5));
    assert_eq!(rooms(TeamLiveInput { user, shares: repeated }).unwrap().unwrap().shares, twenty);
    let mut too_many = twenty.clone();
    too_many.push(Uuid::new_v4());
    assert_eq!(rooms(TeamLiveInput { user, shares: too_many }).unwrap_err().reason, "invalidInput");
    for invalid in [
        json!({"user":user,"shares":[a],"topic":"realtime:team:x"}),
        json!({"user":user,"shares":["not-an-id"]}),
        json!({"user":"x","shares":[a]}),
        json!({"shares":[a]}),
    ] {
        assert!(serde_json::from_value::<TeamLiveInput>(invalid).is_err());
    }
}

#[test]
fn every_topic_is_joined_and_each_team_says_when_it_is_live() {
    let room = room(2);
    let mut router = Router::new(&room);
    let topics: Vec<String> = router.joins().into_iter().map(|(topic, _)| topic).collect();
    assert_eq!(
        topics,
        vec![
            format!("realtime:user:{}", room.user),
            team_topic(room.shares[0]),
            team_topic(room.shares[1])
        ]
    );
    assert!(router.joining());
    let user = router.user_topic.clone();
    assert_eq!(router.apply(&reply(&user, "user", "ok")).unwrap(), Vec::<Value>::new());
    // A reply to another reference on a team's topic isn't its join's answer.
    assert!(router.apply(&reply(&team_topic(room.shares[0]), "team1", "ok")).unwrap().is_empty());
    assert_eq!(
        router.apply(&reply(&team_topic(room.shares[0]), "team0", "ok")).unwrap(),
        vec![json!({"kind":"status","share":room.shares[0],"live":true})]
    );
    // Its answer counts once.
    assert!(router.apply(&reply(&team_topic(room.shares[0]), "team0", "ok")).unwrap().is_empty());
    // An older server without the policy refuses one team: only that team stops being live.
    assert_eq!(
        router.apply(&reply(&team_topic(room.shares[1]), "team1", "error")).unwrap(),
        vec![json!({"kind":"status","share":room.shares[1],"live":false})]
    );
    assert!(!router.joining());
    let hint = json!({"work":Uuid::new_v4(),"run":Uuid::new_v4(),"project":null,"state":"running"});
    assert!(router
        .apply(&broadcast(&team_topic(room.shares[1]), "run", hint.clone()))
        .unwrap()
        .is_empty());
    assert_eq!(router.apply(&broadcast(&team_topic(room.shares[0]), "run", hint)).unwrap().len(), 1);
}

#[test]
fn a_teams_run_hint_carries_only_ids_and_a_state_word() {
    let room = room(1);
    let mut router = live_router(&room);
    let topic = team_topic(room.shares[0]);
    let (work, run, project) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let payload = json!({"work":work.to_string().to_uppercase(),"run":run,"project":project,"state":"needs_review",
        "title":"Secret","share":Uuid::new_v4()});
    assert_eq!(
        router.apply(&broadcast(&topic, "run", payload)).unwrap(),
        vec![json!({"kind":"run","share":room.shares[0],"work":work,"run":run,"project":project,"state":"needs_review"})]
    );
    assert_eq!(
        router
            .apply(&broadcast(&topic, "run", json!({"work":work,"run":run,"state":"done"})))
            .unwrap(),
        vec![json!({"kind":"run","share":room.shares[0],"work":work,"run":run,"project":null,"state":"done"})]
    );
    for malformed in [
        json!({"work":"x","run":run,"project":null,"state":"done"}),
        json!({"work":work,"project":null,"state":"done"}),
        json!({"work":work,"run":run,"project":"x","state":"done"}),
        json!({"work":work,"run":run,"project":4,"state":"done"}),
        json!({"work":work,"run":run,"project":null,"state":"Done"}),
        json!({"work":work,"run":run,"project":null,"state":"a".repeat(33)}),
        json!({"work":work,"run":run,"project":null}),
        json!("done"),
    ] {
        assert!(
            router.apply(&broadcast(&topic, "run", malformed.clone())).unwrap().is_empty(),
            "{malformed}"
        );
    }
    // A goal's hint is its id and nothing else.
    assert_eq!(
        router
            .apply(&broadcast(
                &topic,
                "goal",
                json!({"goal":work.to_string().to_uppercase(),"name":"Secret","share":Uuid::new_v4()})
            ))
            .unwrap(),
        vec![json!({"kind":"goal","share":room.shares[0],"goal":work})]
    );
    assert!(router.apply(&broadcast(&topic, "goal", json!({"goal":"x"}))).unwrap().is_empty());
    // Another event on the team's topic carries nothing for the window.
    assert!(router
        .apply(&broadcast(&topic, "notification", json!({"work":work,"run":run,"state":"done"})))
        .unwrap()
        .is_empty());
}

#[test]
fn hints_count_only_on_the_topic_that_may_carry_them() {
    let room = room(1);
    let mut router = Router::new(&room);
    let user = router.user_topic.clone();
    let team = team_topic(room.shares[0]);
    let hint = json!({"work":Uuid::new_v4(),"run":Uuid::new_v4(),"project":null,"state":"running"});
    // Before either join is answered, nothing passes.
    assert!(router.apply(&broadcast(&user, "notification", json!({}))).unwrap().is_empty());
    assert!(router.apply(&broadcast(&team, "run", hint.clone())).unwrap().is_empty());
    router.apply(&reply(&user, "user", "ok")).unwrap();
    router.apply(&reply(&team, "team0", "ok")).unwrap();
    // A run on the person's topic, or for a team this connection didn't join, is ignored.
    assert!(router.apply(&broadcast(&user, "run", hint.clone())).unwrap().is_empty());
    let other = team_topic(Uuid::new_v4());
    assert!(router.apply(&broadcast(&other, "run", hint.clone())).unwrap().is_empty());
    assert!(router.apply(&reply(&other, "team0", "error")).unwrap().is_empty());
    assert!(router.apply(&broadcast("realtime:team:", "run", hint)).unwrap().is_empty());
    // A notification carries nothing, whatever its payload.
    assert_eq!(
        router
            .apply(&broadcast(&user, "notification", json!({"title":"Secret","work":Uuid::new_v4()})))
            .unwrap(),
        vec![json!({"kind":"notification"})]
    );
    assert!(router.apply(&broadcast(&team, "notification", json!({}))).unwrap().is_empty());
}

#[test]
fn a_closed_team_topic_stops_only_that_team_and_the_persons_own_topic_restarts_the_connection() {
    let room = room(2);
    let mut router = live_router(&room);
    for event in ["phx_close", "phx_error"] {
        let mut router = live_router(&room);
        let frame = json!({"event":event,"topic":team_topic(room.shares[1]),"ref":null,"payload":{}});
        assert_eq!(
            router.apply(&frame).unwrap(),
            vec![json!({"kind":"status","share":room.shares[1],"live":false})]
        );
        // Said once; a refused team isn't joined again until the next connection.
        assert!(router.apply(&frame).unwrap().is_empty());
        assert!(router.apply(&reply(&team_topic(room.shares[1]), "team1", "ok")).unwrap().is_empty());
        let user = router.user_topic.clone();
        assert_eq!(
            router.apply(&json!({"event":event,"topic":user,"payload":{}})),
            Err(()),
            "{event} on the person's topic"
        );
    }
    let system = json!({"event":"system","topic":team_topic(room.shares[0]),"payload":{"status":"error","message":"x"}});
    assert_eq!(router.apply(&system).unwrap()[0]["live"], false);
    let fine = json!({"event":"system","topic":team_topic(room.shares[1]),"payload":{"status":"ok"}});
    assert!(router.apply(&fine).unwrap().is_empty());
    assert_eq!(router.apply(&reply("phoenix", "pulse", "error")), Err(()));
    let user = router.user_topic.clone();
    assert_eq!(router.apply(&reply(&user, "user", "error")), Err(()));
    router.awaiting_pulse = true;
    router.apply(&reply("phoenix", "pulse", "ok")).unwrap();
    assert!(!router.awaiting_pulse);
}

#[test]
fn teams_that_never_answer_are_not_live_and_an_unanswered_person_restarts() {
    let room = room(2);
    let mut router = Router::new(&room);
    assert_eq!(router.deadline_passed(), Err(()));
    let user = router.user_topic.clone();
    router.apply(&reply(&user, "user", "ok")).unwrap();
    router.apply(&reply(&team_topic(room.shares[0]), "team0", "ok")).unwrap();
    assert_eq!(
        router.deadline_passed().unwrap(),
        vec![json!({"kind":"status","share":room.shares[1],"live":false})]
    );
    assert!(!router.joining());
}

async fn fixture(user: Uuid, first: Uuid, second: Uuid) -> (TcpListener, Backend, Arc<Account>) {
    let answers = [first, second].map(|id| {
        Reply::json(
            200,
            json!({"access_token":id,"refresh_token":Uuid::new_v4(),"expires_in":3600,"user":{"id":user}}),
        )
    });
    let auth = http_server(answers.into()).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let local = format!("sb_publishable_{}", Uuid::new_v4());
    let backend = Backend::validated(&format!("http://{}", listener.local_addr().unwrap()), &local).unwrap();
    let client = AuthClient::new(reqwest::Client::new(), Backend::validated(&auth.url, &local).unwrap());
    let vault = MemoryVault::default();
    vault
        .save(&StoredSession {
            user_id: user.to_string(),
            email: None,
            refresh_token: Uuid::new_v4().to_string(),
        })
        .unwrap();
    let account = Arc::new(Account::new(client, Box::new(vault)));
    account.restore().await;
    (listener, backend, account)
}

async fn read(peer: &mut Peer) -> Value {
    loop {
        let message = peer.next().await.unwrap().unwrap();
        if let Message::Text(text) = message {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

async fn write(peer: &mut Peer, frame: Value) {
    peer.send(Message::Text(frame.to_string().into())).await.unwrap();
}

/// Accepts a connection and reads its joins: the person's topic, then each team's, all private, presence off, with
/// `token`. Answers the person's topic ok and each team with `answers` (in order).
async fn join(listener: &TcpListener, room: &Room, token: Uuid, answers: &[&str]) -> Peer {
    let (stream, _) = listener.accept().await.unwrap();
    let mut peer = accept_async(stream).await.unwrap();
    let topics: Vec<String> = std::iter::once(format!("realtime:user:{}", room.user))
        .chain(room.shares.iter().map(|share| team_topic(*share)))
        .collect();
    let mut references = Vec::new();
    for topic in &topics {
        let frame = read(&mut peer).await;
        assert_eq!(frame["event"], "phx_join");
        assert_eq!(&frame["topic"], topic);
        let config = &frame["payload"]["config"];
        assert_eq!(config["private"], true);
        assert_eq!(config["presence"]["enabled"], false);
        assert_eq!(config["broadcast"], json!({"ack":false,"self":false}));
        assert_eq!(frame["payload"]["access_token"], token.to_string());
        references.push(frame["ref"].as_str().unwrap().to_string());
    }
    write(&mut peer, reply(&topics[0], &references[0], "ok")).await;
    for (n, answer) in answers.iter().enumerate() {
        write(&mut peer, reply(&topics[n + 1], &references[n + 1], answer)).await;
    }
    peer
}

#[tokio::test]
async fn one_socket_follows_every_team_survives_a_refusal_and_says_when_it_drops() {
    timeout(Duration::from_secs(20), async {
        let room = room(2);
        let first = Uuid::new_v4();
        let (listener, backend, account) = fixture(room.user, first, Uuid::new_v4()).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let service = TeamLive::default();
        let input = TeamLiveInput {
            user: room.user,
            shares: room.shares.clone(),
        };
        // Someone else's teams are refused before anything connects.
        let other = TeamLiveInput {
            user: Uuid::new_v4(),
            shares: room.shares.clone(),
        };
        assert_eq!(
            service
                .follow(other, &backend, &account, |_| unreachable!())
                .await
                .unwrap_err()
                .reason,
            "signedOut"
        );
        service
            .follow(input.clone(), &backend, &account, move |update| tx.send(update).unwrap())
            .await
            .unwrap();
        let mut peer = join(&listener, &room, first, &["ok", "error"]).await;
        assert_eq!(
            rx.recv().await.unwrap(),
            json!({"kind":"status","share":room.shares[0],"live":true})
        );
        assert_eq!(
            rx.recv().await.unwrap(),
            json!({"kind":"status","share":room.shares[1],"live":false})
        );
        // The same input keeps this connection.
        service.follow(input.clone(), &backend, &account, |_| unreachable!()).await.unwrap();

        let (work, run) = (Uuid::new_v4(), Uuid::new_v4());
        let hint = json!({"work":work,"run":run,"project":null,"state":"running"});
        write(&mut peer, broadcast(&team_topic(room.shares[1]), "run", hint.clone())).await;
        write(&mut peer, broadcast(&format!("realtime:user:{}", room.user), "run", hint.clone())).await;
        write(&mut peer, broadcast(&team_topic(room.shares[0]), "run", hint)).await;
        assert_eq!(
            rx.recv().await.unwrap(),
            json!({"kind":"run","share":room.shares[0],"work":work,"run":run,"project":null,"state":"running"})
        );
        write(
            &mut peer,
            broadcast(
                &format!("realtime:user:{}", room.user),
                "notification",
                json!({"id":Uuid::new_v4()}),
            ),
        )
        .await;
        assert_eq!(rx.recv().await.unwrap(), json!({"kind":"notification"}));

        // The socket drops: every team is not live, then it connects again and joins every topic, the refused one too.
        drop(peer);
        for share in &room.shares {
            assert_eq!(rx.recv().await.unwrap(), json!({"kind":"status","share":share,"live":false}));
        }
        let mut peer = join(&listener, &room, first, &["ok", "ok"]).await;
        assert_eq!(rx.recv().await.unwrap()["live"], true);
        assert_eq!(rx.recv().await.unwrap()["live"], true);

        // An empty list stops it: every topic is left and nothing more reaches the window.
        service
            .follow(
                TeamLiveInput {
                    user: room.user,
                    shares: vec![],
                },
                &backend,
                &account,
                |_| unreachable!(),
            )
            .await
            .unwrap();
        for _ in 0..3 {
            assert_eq!(read(&mut peer).await["event"], "phx_leave");
        }
        assert_eq!(rx.recv().await, None);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_rotated_token_joins_again_and_a_changed_list_replaces_the_connection() {
    timeout(Duration::from_secs(20), async {
        let room = room(1);
        let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
        let (listener, backend, account) = fixture(room.user, first, second).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (sender, receiver) = watch::channel(room.clone());
        let task = tokio::spawn(run(
            receiver,
            backend.clone(),
            account.clone(),
            move |update| tx.send(update).unwrap(),
            Duration::from_millis(200),
        ));
        let mut peer = join(&listener, &room, first, &["ok"]).await;
        assert_eq!(rx.recv().await.unwrap()["live"], true);
        let pulse = read(&mut peer).await;
        assert_eq!(pulse["event"], "heartbeat");
        write(&mut peer, reply("phoenix", pulse["ref"].as_str().unwrap(), "ok")).await;
        account.forget_access_token().await;
        assert_eq!(rx.recv().await.unwrap()["live"], false);
        let _next = join(&listener, &room, second, &["ok"]).await;
        assert_eq!(rx.recv().await.unwrap()["live"], true);
        drop(sender);
        task.await.unwrap();

        // Through the service: a new list ends the old connection (its topics are left) and opens one for the new list.
        let service = TeamLive::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let tx2 = tx.clone();
        service
            .follow(
                TeamLiveInput {
                    user: room.user,
                    shares: room.shares.clone(),
                },
                &backend,
                &account,
                move |update| tx.send(update).unwrap(),
            )
            .await
            .unwrap();
        let mut old = join(&listener, &room, second, &["ok"]).await;
        assert_eq!(rx.recv().await.unwrap()["live"], true);
        let wider = Room {
            user: room.user,
            shares: vec![room.shares[0], Uuid::new_v4()],
        };
        service
            .follow(
                TeamLiveInput {
                    user: wider.user,
                    shares: wider.shares.clone(),
                },
                &backend,
                &account,
                move |update| tx2.send(update).unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(read(&mut old).await["event"], "phx_leave");
        let _new = join(&listener, &wider, second, &["ok", "ok"]).await;
        assert_eq!(rx.recv().await.unwrap()["share"], json!(wider.shares[0]));
        service.stop().await;
    })
    .await
    .unwrap();
}
