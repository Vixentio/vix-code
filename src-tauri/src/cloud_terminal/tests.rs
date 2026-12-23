use super::*;
use base64::Engine;
use tokio::net::TcpListener;
use tokio_tungstenite::accept_hdr_async;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

const RUN: &str = "70000000-0000-4000-a000-00000000000a";
const ADA: &str = "aaaaaaaa-0000-4000-8000-000000000001";
const JUN: &str = "aaaaaaaa-0000-4000-8000-000000000002";

fn run() -> Uuid {
    RUN.parse().unwrap()
}

fn size(cols: u16, rows: u16) -> Size {
    Size::checked(cols, rows).ok().unwrap()
}

#[test]
fn a_ticket_is_taken_only_for_this_run_and_a_plain_https_origin() {
    let good =
        json!({ "run": RUN, "state": "awake", "origin": "https://sb-1.preview.example", "ticket": format!("vxt1.{}", "a".repeat(200)) });
    let Some(Answer::Ticket { gate, ticket }) = read(&json!({ "terminal": good }), run()) else {
        panic!("not taken")
    };
    assert_eq!(gate.as_str(), "wss://sb-1.preview.example/__vixentio/terminal");
    assert!(!gate.as_str().contains(&ticket));
    for (key, value) in [
        ("run", json!("70000000-0000-4000-a000-00000000000b")),
        ("origin", json!("http://sb-1.preview.example")),
        ("origin", json!("https://sb-1.preview.example/x")),
        ("origin", json!("https://127.0.0.1")),
        ("origin", json!("https://me@sb-1.preview.example")),
        ("origin", Value::Null),
        // A preview's ticket is never sent as a terminal's.
        ("ticket", json!(format!("vxg1.{}", "a".repeat(200)))),
        ("ticket", json!(format!("vxt1.{}\r\nX: y", "a".repeat(200)))),
        ("ticket", json!("vxt1.short")),
        ("state", json!("something")),
    ] {
        let mut bad = good.clone();
        bad[key] = value;
        assert!(read(&json!({ "terminal": bad }), run()).is_none(), "{key}");
    }
    for (state, why, word) in [
        ("asleep", Value::Null, "asleep"),
        ("ended", Value::Null, "ended"),
        ("unavailable", json!("publishing"), "publishing"),
        ("unavailable", json!("<b>"), "host"),
    ] {
        let Some(Answer::Not(said)) = read(&json!({ "terminal": { "run": RUN, "state": state, "reason": why } }), run()) else {
            panic!("{state}")
        };
        assert_eq!(said, word);
    }
}

#[test]
fn the_window_learns_names_and_never_ids() {
    let said = json!({ "t": "state", "yours": false, "keyboard": { "person": JUN, "name": "Ju\u{202E}n\n" }, "cols": 9000, "rows": 30, "until": 5,
        "people": [{ "person": ADA, "name": "Ada" }, { "person": JUN, "name": "" }, { "person": JUN, "name": "x".repeat(300) }] });
    let who = who(&said, ADA);
    assert_eq!(
        who,
        json!({ "yours": false, "keyboard": "Jun", "cols": 80, "rows": 30,
            "people": [{ "name": "Ada", "you": true }, { "name": "A teammate", "you": false }, { "name": "x".repeat(60), "you": false }] })
    );
    assert_eq!(reason(Some("publishing")), "publishing");
    assert_eq!(reason(Some("<script>")), "ended");
}

/// The window's side of one terminal: what Rust told it.
struct Window {
    events: mpsc::UnboundedReceiver<Value>,
    printed: String,
    outputs: usize,
    /// The terminal whose output it acknowledges as it reads, as the app's window does.
    of: Option<(Arc<CloudTerminals>, Uuid)>,
}

impl Window {
    fn new() -> (Sink, Self) {
        let (send, events) = mpsc::unbounded_channel();
        let sink: Sink = Arc::new(move |event| {
            let _ = send.send(event);
        });
        (
            sink,
            Window {
                events,
                printed: String::new(),
                outputs: 0,
                of: None,
            },
        )
    }

    async fn next(&mut self) -> Value {
        let event = timeout(Duration::from_secs(15), self.events.recv())
            .await
            .unwrap_or_else(|_| panic!("nothing more came; printed so far: {:?}", self.printed))
            .expect("an event");
        if event["kind"] == "output" {
            self.outputs += 1;
            self.printed.push_str(event["data"].as_str().unwrap());
            if let Some((terminals, id)) = &self.of {
                let _ = terminals.acknowledge(*id, 1);
            }
        }
        event
    }

    /// Reads on until an event of this kind fits.
    async fn until(&mut self, kind: &str, fits: impl Fn(&Value) -> bool) -> Value {
        loop {
            let event = self.next().await;
            if event["kind"] == kind && fits(&event) {
                return event;
            }
            assert_ne!(event["kind"], "ended", "it ended first: {event}");
        }
    }

    /// Reads on until this was printed.
    async fn prints(&mut self, text: &str) {
        while !self.printed.contains(text) {
            let event = self.next().await;
            assert_ne!(event["kind"], "ended", "it ended before {text}: {event}");
        }
    }
}

fn never() -> Ask {
    Box::new(|_| Box::pin(std::future::pending()))
}

fn refusing(reason: &'static str) -> Ask {
    Box::new(move |_| Box::pin(async move { Err(Failure::new(reason, "No.")) }))
}

type Peer = WebSocketStream<TcpStream>;

/// A gate that takes one connection, and what it was asked with.
#[allow(clippy::result_large_err)]
async fn gate() -> (Url, tokio::task::JoinHandle<(Peer, Vec<String>)>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("ws://{}{PATH}", listener.local_addr().unwrap())).unwrap();
    let peer = tokio::spawn(async move {
        let mut asked = Vec::new();
        let (stream, _) = listener.accept().await.unwrap();
        let peer = accept_hdr_async(stream, |request: &Request, response: Response| {
            asked.push(request.uri().to_string());
            asked.extend(
                request
                    .headers()
                    .iter()
                    .map(|(name, value)| format!("{name}: {}", value.to_str().unwrap())),
            );
            Ok(response)
        })
        .await
        .unwrap();
        (peer, asked)
    });
    (url, peer)
}

#[tokio::test]
async fn the_ticket_goes_in_a_header_and_a_flood_waits_for_the_window() {
    let (url, peer) = gate().await;
    let (sink, mut window) = Window::new();
    let terminals = Arc::new(CloudTerminals::default());
    let id = terminals
        .connect(0, run(), ADA.into(), &url, "vxt1.secret", size(90, 30), never(), sink)
        .await
        .unwrap();
    let (mut peer, asked) = peer.await.unwrap();
    assert_eq!(asked[0], PATH, "no ticket in the address");
    assert!(asked.contains(&"authorization: Bearer vxt1.secret".to_string()));
    assert!(!asked
        .iter()
        .any(|line| line.starts_with("origin") || line.starts_with("cookie") || line.starts_with("sec-fetch")));
    assert_eq!(
        peer.next().await.unwrap().unwrap(),
        Message::Text(r#"{"cols":90,"rows":30,"t":"size"}"#.into())
    );

    // Typed text goes as it is, in the gate's pieces.
    let paste = "é".repeat(20_000);
    terminals.write(id, &paste).unwrap();
    let mut got = Vec::new();
    while got.len() < paste.len() {
        let Message::Binary(piece) = peer.next().await.unwrap().unwrap() else {
            panic!("not bytes")
        };
        assert!(piece.len() <= PIECE);
        got.extend_from_slice(&piece);
    }
    assert_eq!(got, paste.as_bytes());
    assert_eq!(terminals.write(id, &"x".repeat(MAX_WRITE + 1)).unwrap_err().reason, "invalidInput");

    // A character split between two messages comes whole; past the window's bound nothing more is passed on.
    peer.send(Message::Binary(vec![b'a', 0xC3].into())).await.unwrap();
    peer.send(Message::Binary(vec![0xA9].into())).await.unwrap();
    for _ in 0..40 {
        peer.send(Message::Binary(b"x".to_vec().into())).await.unwrap();
    }
    for _ in 0..WINDOW {
        window.next().await;
    }
    assert!(timeout(Duration::from_millis(300), window.events.recv()).await.is_err(), "it waits");
    assert!(window.printed.starts_with("aéx"));
    terminals.acknowledge(id, 1_000).unwrap();
    for _ in 0..WINDOW {
        window.next().await;
    }
    assert!(
        timeout(Duration::from_millis(300), window.events.recv()).await.is_err(),
        "acknowledging more than was sent opens no more"
    );
    terminals.acknowledge(id, WINDOW).unwrap();
    while window.outputs < 42 {
        window.next().await;
    }

    // Everything closes with the account, and nothing is open after.
    terminals.close_all();
    assert_eq!(window.until("ended", |_| true).await["reason"], "left");
    assert_eq!(terminals.write(id, "x").unwrap_err().reason, "terminalNotFound");
    assert_eq!(
        terminals
            .connect(0, run(), ADA.into(), &url, "t", size(80, 24), never(), Window::new().0)
            .await
            .unwrap_err()
            .reason,
        "terminalUnreachable"
    );
}

#[tokio::test]
async fn it_asks_again_before_its_time_is_over_and_ends_when_the_server_says_no() {
    let (url, peer) = gate().await;
    let (sink, mut window) = Window::new();
    let terminals = Arc::new(CloudTerminals {
        renew: Duration::from_millis(100),
        ..Default::default()
    });
    let asks = Arc::new(AtomicUsize::new(0));
    let ask: Ask = Box::new(move |step| {
        assert_eq!(step.word(), "renew");
        let first = asks.fetch_add(1, Ordering::AcqRel) == 0;
        let gate = Url::parse("wss://gate.example").unwrap();
        Box::pin(async move {
            if first {
                Ok(Answer::Ticket {
                    gate,
                    ticket: "vxt1.second".into(),
                })
            } else {
                Err(Failure::new("team_role_not_allowed", "No."))
            }
        })
    });
    terminals
        .connect(0, run(), ADA.into(), &url, "vxt1.first", size(80, 24), ask, sink)
        .await
        .unwrap();
    let (mut peer, _) = peer.await.unwrap();
    peer.next().await.unwrap().unwrap();
    assert_eq!(
        peer.next().await.unwrap().unwrap(),
        Message::Text(r#"{"t":"renew","ticket":"vxt1.second"}"#.into())
    );
    assert_eq!(window.until("ended", |_| true).await["reason"], "access");
    assert!(matches!(peer.next().await, Some(Ok(Message::Close(_))) | None));
}

/// The real gate and a real confined shell, started by the host's own test (`HostTerminalTests.aStandInRunForTheAppsClient`),
/// which writes where it listens and its throwaway key to the file `VIXENTIO_TERMINAL_STAND` names. Skipped without it.
#[tokio::test(flavor = "multi_thread")]
async fn with_the_real_gate_and_shell() {
    let Ok(file) = std::env::var("VIXENTIO_TERMINAL_STAND") else {
        return;
    };
    let stand: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    let its = |key: &str| stand[key].as_str().unwrap_or_default().to_string();
    let standing: Uuid = its("run").parse().unwrap();
    let secret = its("key");
    let url = Url::parse(&format!("ws://127.0.0.1:{}{PATH}", stand["port"])).unwrap();
    let now = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    };
    // What the server signs (`terminalTicket`): who, for which run and step, for how long.
    let sign = move |run: Uuid, label: &str, person: &str, name: &str, step: &str, expires: i64, until: i64| {
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let nonce = b64.encode(Uuid::new_v4().as_bytes());
        let body = format!("vxt1.{run}.{person}.{step}.{}.{expires}.{until}.{nonce}", b64.encode(name));
        let key = ring::hmac::Key::new(
            ring::hmac::HMAC_SHA256,
            &base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(&secret).unwrap(),
        );
        format!("{body}.{}", b64.encode(ring::hmac::sign(&key, format!("{label}{body}").as_bytes())))
    };
    const LABEL: &str = "vixentio.terminal-ticket.v1:";
    let fresh = {
        let sign = sign.clone();
        move |person: &str, name: &str, step: &str| sign(standing, LABEL, person, name, step, now() + 60_000, now() + 180_000)
    };
    let signing = |person: &'static str, name: &'static str| -> Ask {
        let fresh = fresh.clone();
        Box::new(move |step| {
            let ticket = fresh(person, name, step.word());
            Box::pin(async move {
                Ok(Answer::Ticket {
                    gate: Url::parse("wss://gate.example").unwrap(),
                    ticket,
                })
            })
        })
    };

    // One app each: Ada's and Jun's.
    let ada = Arc::new(CloudTerminals {
        renew: Duration::from_secs(2),
        ..Default::default()
    });
    let jun = Arc::new(CloudTerminals::default());
    let refused = |ticket: String| {
        let (jun, url) = (jun.clone(), url.clone());
        async move {
            jun.connect(0, standing, JUN.into(), &url, &ticket, size(80, 24), never(), Window::new().0)
                .await
                .unwrap_err()
                .reason
        }
    };
    // Refused at the door: out of time, another run's, a preview's, a renewal's, and altered.
    let (soon, later) = (now() + 60_000, now() + 180_000);
    assert_eq!(
        refused(sign(standing, LABEL, JUN, "Jun", "open", now() - 1_000, later)).await,
        "terminalRefused",
        "expired"
    );
    assert_eq!(
        refused(sign(Uuid::new_v4(), LABEL, JUN, "Jun", "open", soon, later)).await,
        "terminalRefused",
        "wrong run"
    );
    assert_eq!(
        refused(sign(standing, "vixentio.preview-ticket.v1:", JUN, "Jun", "open", soon, later)).await,
        "terminalRefused",
        "wrong purpose"
    );
    assert_eq!(refused(fresh(JUN, "Jun", "renew")).await, "terminalRefused", "wrong step");
    assert_eq!(
        refused(fresh(JUN, "Jun", "open").replace(JUN, ADA)).await,
        "terminalRefused",
        "altered"
    );

    // Ada types, sees what it prints, and the size is hers.
    let (sink, mut hers) = Window::new();
    let once = fresh(ADA, "Ada", "open");
    let a = ada
        .connect(0, standing, ADA.into(), &url, &once, size(101, 33), signing(ADA, "Ada"), sink)
        .await
        .unwrap();
    hers.of = Some((ada.clone(), a));
    hers.until("state", |s| s["yours"] == true && s["cols"] == 101).await;
    ada.write(a, "echo typed-$((40+2)); stty size\n").unwrap();
    hers.prints("typed-42").await;
    hers.prints("33 101").await;
    ada.resize(a, size(77, 21)).unwrap();
    hers.until("state", |s| s["cols"] == 77).await;
    ada.write(a, "echo again; stty size\n").unwrap();
    hers.prints("21 77").await;
    assert_eq!(refused(once).await, "terminalRefused", "used twice");

    // Jun joins: sees what was printed before, watches, and what he types goes nowhere.
    let (sink, mut his) = Window::new();
    let j = jun
        .connect(
            0,
            standing,
            JUN.into(),
            &url,
            &fresh(JUN, "Jun", "open"),
            size(60, 20),
            signing(JUN, "Jun"),
            sink,
        )
        .await
        .unwrap();
    his.of = Some((jun.clone(), j));
    his.prints("typed-42").await;
    let who = his.until("state", |s| s["people"].as_array().unwrap().len() == 2).await;
    assert_eq!(
        (who["yours"].clone(), who["keyboard"].clone(), who["cols"].clone()),
        (json!(false), json!("Ada"), json!(77))
    );
    jun.write(j, "echo jun-$((1+1))-typed\n").unwrap();
    ada.write(a, "echo ada-$((2+2))\n").unwrap();
    his.prints("ada-4").await;
    assert!(!his.printed.contains("jun-2-typed"));

    // He takes the keyboard: both are told, he types, she can't.
    jun.take(j).await.unwrap();
    his.until("state", |s| s["yours"] == true).await;
    hers.until("state", |s| s["keyboard"] == "Jun" && s["yours"] == false).await;
    ada.write(a, "echo ada-$((3+3))-late\n").unwrap();
    jun.write(j, "echo jun-$((5+5))\n").unwrap();
    hers.prints("jun-10").await;
    assert!(!hers.printed.contains("ada-6-late"));

    // Hers was renewed all along (every two seconds here). A connection whose person can't get another ticket ends with its time.
    let (sink, mut brief) = Window::new();
    let third = Arc::new(CloudTerminals::default());
    let ends = sign(standing, LABEL, JUN, "Jun", "open", now() + 60_000, now() + 1_500);
    third
        .connect(0, standing, JUN.into(), &url, &ends, size(80, 24), refusing("offline"), sink)
        .await
        .unwrap();
    assert_eq!(brief.until_ended().await["reason"], "expired");

    // Access that ended: the server's no at the next renewal ends it.
    let (sink, mut removed) = Window::new();
    let quick = Arc::new(CloudTerminals {
        renew: Duration::from_millis(200),
        ..Default::default()
    });
    quick
        .connect(
            0,
            standing,
            JUN.into(),
            &url,
            &fresh(JUN, "Jun", "open"),
            size(80, 24),
            refusing("work_not_found"),
            sink,
        )
        .await
        .unwrap();
    assert_eq!(removed.until_ended().await["reason"], "access");

    // He leaves; nobody has the keyboard until she takes it. Then the shell ends by itself, with its code.
    jun.close(j);
    hers.until("state", |s| s["keyboard"].is_null()).await;
    ada.take(a).await.unwrap();
    hers.until("state", |s| s["yours"] == true).await;
    ada.write(a, "exit 7\n").unwrap();
    let end = hers.until_ended().await;
    assert_eq!((end["reason"].clone(), end["code"].clone()), (json!("exit"), json!(7)));

    // The host goes: the stand ends when its file does.
    let (sink, mut last) = Window::new();
    ada.connect(
        0,
        standing,
        ADA.into(),
        &url,
        &fresh(ADA, "Ada", "open"),
        size(80, 24),
        signing(ADA, "Ada"),
        sink,
    )
    .await
    .unwrap();
    last.until("state", |s| s["yours"] == true).await;
    std::fs::remove_file(&file).unwrap();
    let reason = last.until_ended().await["reason"].clone();
    assert!(reason == "host" || reason == "lost" || reason == "ended", "{reason}");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(refused(fresh(JUN, "Jun", "open")).await, "terminalUnreachable");
}

impl Window {
    async fn until_ended(&mut self) -> Value {
        loop {
            let event = self.next().await;
            if event["kind"] == "ended" {
                return event;
            }
        }
    }
}
