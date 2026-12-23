use super::*;
use crate::auth::{AuthClient, MemoryVault, StoredSession, Vault};
use crate::testing::{http_server, Reply};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::accept_async;

type Peer = WebSocketStream<TcpStream>;

fn focus() -> Focus {
    Focus {
        user: Uuid::new_v4(),
        share: Uuid::new_v4(),
        work: Uuid::new_v4(),
        lane: Some(Uuid::new_v4()),
        tab: Tab::Thread,
        typing: false,
    }
}

#[test]
fn focus_is_only_ids_and_a_known_tab() {
    let room = focus();
    let input = json!({"user":room.user,"share":room.share,"work":room.work,"lane":room.lane,"tab":"thread"});
    assert!(serde_json::from_value::<Focus>(input.clone()).unwrap() == room);
    for field in ["user", "share", "work", "lane", "tab", "typing", "topic", "content"] {
        let mut invalid = input.clone();
        invalid[field] = json!("arbitrary");
        assert!(serde_json::from_value::<Focus>(invalid).is_err());
    }
}

async fn fixture(room: Focus, first: Uuid, second: Uuid) -> (TcpListener, Backend, Arc<Account>) {
    let answers = [first, second].map(|id| {
        Reply::json(
            200,
            json!({
                "access_token":id,"refresh_token":Uuid::new_v4(),"expires_in":3600,"user":{"id":room.user}
            }),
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
            user_id: room.user.to_string(),
            email: None,
            refresh_token: Uuid::new_v4().to_string(),
        })
        .unwrap();
    let account = Arc::new(Account::new(client, Box::new(vault)));
    account.restore().await;
    (listener, backend, account)
}

async fn read(peer: &mut Peer) -> Value {
    let message = peer.next().await.unwrap().unwrap();
    serde_json::from_str(message.to_text().unwrap()).unwrap()
}

async fn write(peer: &mut Peer, frame: Value) {
    peer.send(Message::Text(frame.to_string().into())).await.unwrap();
}

async fn join(listener: &TcpListener, room: Focus, expected: Uuid) -> Peer {
    let (stream, _) = listener.accept().await.unwrap();
    let mut peer = accept_async(stream).await.unwrap();
    for topic in [
        format!("realtime:work:{}:{}", room.share, room.work),
        format!("realtime:user:{}", room.user),
    ] {
        let frame = read(&mut peer).await;
        assert_eq!(frame["event"], "phx_join");
        assert_eq!(frame["topic"], topic);
        assert_eq!(frame["payload"]["config"]["private"], true);
        assert!(frame["payload"]["access_token"] == expected.to_string());
        write(
            &mut peer,
            json!({"event":"phx_reply","topic":topic,"ref":frame["ref"],"payload":{"status":"ok"}}),
        )
        .await;
    }
    tracked(&mut peer, room).await;
    peer
}

async fn tracked(peer: &mut Peer, room: Focus) {
    let frame = read(peer).await;
    assert_eq!(frame["event"], "presence");
    assert_eq!(frame["topic"], format!("realtime:work:{}:{}", room.share, room.work));
    let mut place = json!({"user":room.user,"lane":room.lane,"tab":room.tab});
    if room.typing {
        place["typing"] = json!(true);
    }
    assert_eq!(frame["payload"], json!({"type":"presence","event":"track","payload":place}));
}

#[tokio::test]
async fn private_joins_retrack_and_only_forward_ids_and_matching_user_hints() {
    timeout(TIMEOUT, async {
        let mut room = focus();
        let first = Uuid::new_v4();
        let (listener, backend, account) = fixture(room, first, Uuid::new_v4()).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let service = Presence::default();
        assert!(service.follow(focus(), &backend, &account, |_| unreachable!()).await.is_err());
        service
            .follow(room, &backend, &account, move |update| tx.send(update).unwrap())
            .await
            .unwrap();
        let mut peer = join(&listener, room, first).await;
        room.lane = None;
        room.tab = Tab::Grid;
        for typing in [true, false] {
            room.typing = typing;
            service.follow(room, &backend, &account, |_| unreachable!()).await.unwrap();
            tracked(&mut peer, room).await;
        }

        let work = format!("realtime:work:{}:{}", room.share, room.work);
        let user = format!("realtime:user:{}", room.user);
        let other = Uuid::new_v4();
        let lane = Uuid::new_v4();
        let meta = json!({"user":other,"phx_ref":"a","name":"ignored"});
        let state = json!({"one":{"metas":[meta,{"phx_ref":"x","user":"invalid"}]}});
        write(&mut peer, json!({"event":"presence_state","topic":work,"payload":state})).await;
        assert_eq!(
            rx.recv().await.unwrap(),
            json!({"work":room.work,"share":room.share,"people":[{"user":other,"lane":null,"tab":null}]})
        );

        let added = json!({"one":{"metas":[{"user":other,"lane":lane,"tab":"diff","typing":true,"text":"ignored","phx_ref":"b"}]}});
        write(
            &mut peer,
            json!({"event":"presence_diff","topic":work,"payload":{"leaves":state,"joins":added}}),
        )
        .await;
        assert_eq!(
            rx.recv().await.unwrap()["people"],
            json!([{"user":other,"lane":lane,"tab":"diff","typing":true}])
        );
        write(&mut peer, json!({"event":"presence_diff","topic":work,"payload":{"leaves":added}})).await;
        assert_eq!(rx.recv().await.unwrap()["people"], json!([]));

        for (topic, id) in [(&work, room.work), (&user, Uuid::new_v4())] {
            write(
                &mut peer,
                json!({"event":"broadcast","topic":topic,"payload":{"event":"work","payload":{"work":id}}}),
            )
            .await;
        }
        // A presence event is a barrier after the two invalid hints.
        write(&mut peer, json!({"event":"presence_state","topic":work,"payload":{}})).await;
        assert_eq!(rx.recv().await.unwrap()["people"], json!([]));
        write(
            &mut peer,
            json!({"event":"broadcast","topic":user,"payload":{"event":"work_handoff","payload":{"work":room.work,"text":"ignored"}}}),
        )
        .await;
        assert_eq!(rx.recv().await.unwrap(), json!({"work":room.work,"share":room.share,"hint":true}));
        service.stop().await;
        for topic in [work, user] {
            let frame = read(&mut peer).await;
            assert_eq!(frame["topic"], topic);
            assert_eq!(frame["event"], "phx_leave");
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn rejoin_after_disconnect_and_again_when_the_session_rotates() {
    timeout(TIMEOUT, async {
        let room = focus();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let (listener, backend, account) = fixture(room, first, second).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (sender, receiver) = watch::channel(room);
        let task = tokio::spawn(run(
            receiver,
            backend,
            account.clone(),
            move |update| tx.send(update).unwrap(),
            Duration::from_millis(200),
        ));
        let peer = join(&listener, room, first).await;
        drop(peer);
        let disconnected = Instant::now();
        assert_eq!(rx.recv().await.unwrap()["people"], json!([]));
        let mut peer = join(&listener, room, first).await;
        assert!(disconnected.elapsed() >= Duration::from_millis(900));
        let pulse = read(&mut peer).await;
        assert_eq!(pulse["event"], "heartbeat");
        write(
            &mut peer,
            json!({"topic":"phoenix","event":"phx_reply","ref":pulse["ref"],"payload":{"status":"ok"}}),
        )
        .await;
        account.forget_access_token().await;
        assert_eq!(rx.recv().await.unwrap()["people"], json!([]));
        let _next = join(&listener, room, second).await;
        drop(sender);
        task.await.unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn denied_join_never_tracks_or_retries_after_close() {
    timeout(TIMEOUT, async {
        let room = focus();
        let (listener, backend, account) = fixture(room, Uuid::new_v4(), Uuid::new_v4()).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let service = Presence::default();
        service
            .follow(room, &backend, &account, move |update| tx.send(update).unwrap())
            .await
            .unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        let mut peer = accept_async(stream).await.unwrap();
        let denied = read(&mut peer).await;
        let _user_join = read(&mut peer).await;
        write(
            &mut peer,
            json!({"topic":denied["topic"],"ref":denied["ref"],"event":"phx_reply","payload":{"status":"error"}}),
        )
        .await;
        assert_eq!(rx.recv().await.unwrap()["people"], json!([]));
        assert!(!matches!(peer.next().await, Some(Ok(Message::Text(_)))));
        service.stop().await;
        assert_eq!(rx.recv().await, None);
    })
    .await
    .unwrap();
}

#[test]
fn run_hints_carry_only_an_id_a_state_word_and_a_seq() {
    let run = Uuid::new_v4();
    let upper = run.to_string().to_uppercase();
    assert_eq!(
        run_hint(&json!({"run":upper,"state":"running","seq":12,"step":"editing secret.ts"})),
        Some(json!({"run":run,"state":"running","seq":12}))
    );
    assert_eq!(run_hint(&json!({"run":run,"state":"done","seq":0})).unwrap()["seq"], 0);
    assert!(run_hint(&json!({"run":run,"state":"done","seq":9_007_199_254_740_991u64})).is_some());
    for invalid in [
        json!({"run":"not-an-id","state":"running","seq":1}),
        json!({"run":run,"state":"Running","seq":1}),
        json!({"run":run,"state":"","seq":1}),
        json!({"run":run,"state":"a".repeat(33),"seq":1}),
        json!({"run":run,"state":"running","seq":-1}),
        json!({"run":run,"state":"running","seq":1.5}),
        json!({"run":run,"state":"running","seq":9_007_199_254_740_992u64}),
        json!({"run":run,"state":"running"}),
        json!({"state":"running","seq":1}),
        json!("running"),
    ] {
        assert_eq!(run_hint(&invalid), None, "{invalid}");
    }
}

#[tokio::test]
async fn run_hints_on_the_requests_topic_reach_the_window_and_others_are_dropped() {
    timeout(TIMEOUT, async {
        let room = focus();
        let first = Uuid::new_v4();
        let (listener, backend, account) = fixture(room, first, Uuid::new_v4()).await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let service = Presence::default();
        service
            .follow(room, &backend, &account, move |update| tx.send(update).unwrap())
            .await
            .unwrap();
        let mut peer = join(&listener, room, first).await;
        let work = format!("realtime:work:{}:{}", room.share, room.work);
        let user = format!("realtime:user:{}", room.user);
        let run = Uuid::new_v4();
        let hint = json!({"type":"broadcast","event":"run","payload":{"run":run,"state":"running","seq":3}});
        // Malformed, on the user topic, or another event: none of them reach the window.
        for (topic, payload) in [
            (
                &work,
                json!({"type":"broadcast","event":"run","payload":{"run":run,"state":"Bad","seq":3}}),
            ),
            (&user, hint.clone()),
            (
                &work,
                json!({"type":"broadcast","event":"runs","payload":{"run":run,"state":"running","seq":3}}),
            ),
        ] {
            write(&mut peer, json!({"event":"broadcast","topic":topic,"payload":payload})).await;
        }
        write(&mut peer, json!({"event":"broadcast","topic":work,"payload":hint})).await;
        assert_eq!(
            rx.recv().await.unwrap(),
            json!({"share":room.share,"work":room.work,"run":{"run":run,"state":"running","seq":3}})
        );
        service.stop().await;
    })
    .await
    .unwrap();
}
