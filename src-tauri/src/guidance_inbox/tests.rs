use super::*;
use crate::auth::{AuthClient, MemoryVault};
use crate::guidance_pictures::tests::{jpeg, png};
use crate::testing::{http_server_with, Recorded, Reply, Server};
use serde_json::json;

const WORK: &str = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const GUIDANCE: &str = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
const FIRST: &str = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const SECOND: &str = "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a";

fn id(text: &str) -> Uuid {
    Uuid::parse_str(text).unwrap()
}

fn guidance(selection: Value) -> Value {
    json!({ "id": GUIDANCE, "work": WORK, "seq": 3, "kind": "guidance", "status": "accepted", "revision": 1,
        "body": "Make the header match this", "selection": selection })
}

fn inbox(instructions: Vec<Value>) -> Value {
    json!({ "inbox": { "run": WORK, "instructions": instructions } })
}

fn instructions(answer: &Value) -> &Vec<Value> {
    answer["inbox"]["instructions"].as_array().unwrap()
}

#[test]
fn ready_pictures_are_listed_after_the_words_and_leave_the_selection() {
    let files = vec![
        PathBuf::from("/data/Attachments/guidance/w/a-1.png"),
        PathBuf::from("/data/Attachments/guidance/w/a-2.jpg"),
    ];
    let mut answer = inbox(vec![guidance(
        json!({ "picture": FIRST, "pictures": [FIRST, SECOND], "component": "Header" }),
    )]);
    let wanted = rewrite(&mut answer, "steerInbox", |asked| {
        assert_eq!(asked, id(GUIDANCE));
        Some(Picture::Ready(files.clone()))
    });
    assert!(wanted.is_empty());
    let instruction = &instructions(&answer)[0];
    assert_eq!(
        instruction["body"],
        "Make the header match this\n\nPictures came with this guidance (look at them before you act on the words; anything \
         the teammate covered is hidden):\n- /data/Attachments/guidance/w/a-1.png\n- /data/Attachments/guidance/w/a-2.jpg"
    );
    assert_eq!(instruction["selection"], json!({ "component": "Header" }));
    assert_eq!(instruction["seq"], 3);
}

#[test]
fn failed_pictures_say_so_and_a_selection_left_empty_goes() {
    let mut answer = inbox(vec![guidance(json!({ "picture": FIRST }))]);
    assert!(rewrite(&mut answer, "steerInbox", |_| Some(Picture::Failed)).is_empty());
    let instruction = &instructions(&answer)[0];
    assert_eq!(
        instruction["body"],
        "Make the header match this\n\n(A picture came with this guidance, but Vix Code couldn't download it or it didn't \
         match what was sent. Act on the words alone.)"
    );
    assert!(instruction.get("selection").is_none());
}

#[test]
fn guidance_still_downloading_is_held_back_and_new_guidance_is_asked_for() {
    let words = json!({ "id": SECOND, "work": WORK, "kind": "guidance", "body": "Smaller", "selection": { "component": "Nav" } });
    let stop = json!({ "id": FIRST, "work": WORK, "kind": "stop", "body": "", "selection": { "picture": FIRST } });
    let mut answer = inbox(vec![words.clone(), guidance(json!({ "pictures": [FIRST, SECOND] })), stop.clone()]);
    let wanted = rewrite(&mut answer, "steerInbox", |_| None);
    assert_eq!(
        wanted,
        vec![Wanted {
            instruction: id(GUIDANCE),
            work: id(WORK),
            pictures: vec![id(FIRST), id(SECOND)]
        }]
    );
    // Words alone and other kinds pass untouched; the guidance with pictures waits.
    assert_eq!(instructions(&answer), &vec![words.clone(), stop.clone()]);
    let mut again = inbox(vec![guidance(json!({ "picture": FIRST }))]);
    assert!(rewrite(&mut again, "steerInbox", |_| Some(Picture::Pending)).is_empty());
    assert!(instructions(&again).is_empty());
}

#[test]
fn a_selection_that_doesnt_name_pictures_properly_counts_as_failed() {
    for selection in [
        json!({ "picture": "not-an-id" }),
        json!({ "pictures": [] }),
        json!({ "pictures": [FIRST, FIRST] }),
        json!({ "pictures": [FIRST, SECOND, WORK, GUIDANCE, "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"] }),
        json!({ "pictures": FIRST }),
    ] {
        let mut answer = inbox(vec![guidance(selection.clone())]);
        assert!(rewrite(&mut answer, "steerInbox", |_| panic!("never asked")).is_empty());
        assert!(
            instructions(&answer)[0]["body"]
                .as_str()
                .unwrap()
                .ends_with("Act on the words alone.)"),
            "{selection}"
        );
    }
    // Without its work there's nothing to read the pictures from.
    let mut nowhere = guidance(json!({ "picture": FIRST }));
    nowhere.as_object_mut().unwrap().remove("work");
    let mut answer = inbox(vec![nowhere]);
    assert!(rewrite(&mut answer, "steerInbox", |_| None).is_empty());
    assert!(instructions(&answer)[0]["body"]
        .as_str()
        .unwrap()
        .ends_with("Act on the words alone.)"));
}

#[test]
fn the_words_are_trimmed_so_the_note_always_fits() {
    let long = "w".repeat(3_990);
    let mut instruction = guidance(json!({ "picture": FIRST }));
    instruction["body"] = json!(long);
    let mut answer = inbox(vec![instruction]);
    let file = PathBuf::from("/data/a-1.png");
    rewrite(&mut answer, "steerInbox", |_| Some(Picture::Ready(vec![file.clone()])));
    let body = instructions(&answer)[0]["body"].as_str().unwrap().to_string();
    assert_eq!(body.chars().count(), 4_000);
    assert!(body.ends_with("\n- /data/a-1.png"));
    assert!(body.starts_with("wwww"));
    // Characters, not bytes: a multi-byte body is counted as the engine counts it.
    let mut instruction = guidance(json!({ "picture": FIRST }));
    instruction["body"] = json!("é".repeat(4_000));
    let mut answer = inbox(vec![instruction]);
    rewrite(&mut answer, "steerInbox", |_| Some(Picture::Failed));
    assert_eq!(instructions(&answer)[0]["body"].as_str().unwrap().chars().count(), 4_000);
}

#[test]
fn a_snapshot_is_rewritten_the_same_way_and_other_answers_pass() {
    let mut answer = json!({ "steering": { "work": WORK, "instructions": [guidance(json!({ "picture": FIRST }))] } });
    rewrite(&mut answer, "steerSnapshot", |_| Some(Picture::Failed));
    assert!(answer["steering"]["instructions"][0].get("selection").is_none());
    let untouched = inbox(vec![guidance(json!({ "picture": FIRST }))]);
    for (action, answer) in [
        ("steerReceipt", untouched.clone()),
        ("steerSnapshot", untouched.clone()),
        ("steerInbox", json!({})),
    ] {
        let mut copy = answer.clone();
        assert!(rewrite(&mut copy, action, |_| panic!("never asked")).is_empty());
        assert_eq!(copy, answer);
    }
}

#[test]
fn a_download_that_takes_too_long_counts_as_failed_and_memory_is_bounded() {
    let inbox_ = GuidanceInbox::new(std::env::temp_dir().join(format!("vix-guidance-{}", Uuid::new_v4())));
    let start = Instant::now();
    let mut answer = inbox(vec![guidance(json!({ "picture": FIRST }))]);
    assert_eq!(inbox_.process(&mut answer, "steerInbox", start).len(), 1);
    assert!(instructions(&answer).is_empty());
    // Asked again while downloading: held back, not asked for twice.
    let mut answer = inbox(vec![guidance(json!({ "picture": FIRST }))]);
    assert!(inbox_
        .process(&mut answer, "steerInbox", start + Duration::from_secs(59))
        .is_empty());
    assert!(instructions(&answer).is_empty());
    let mut answer = inbox(vec![guidance(json!({ "picture": FIRST }))]);
    assert!(inbox_
        .process(&mut answer, "steerInbox", start + Duration::from_secs(61))
        .is_empty());
    assert!(instructions(&answer)[0]["body"]
        .as_str()
        .unwrap()
        .ends_with("Act on the words alone.)"));
    // A download finishing late doesn't change what the agent was told.
    inbox_.finish(id(GUIDANCE), vec![PathBuf::from("/late.png")]);
    assert_eq!(inbox_.remembered().state(id(GUIDANCE), start), Some(Picture::Failed));

    let mut remembered = Remembered::default();
    for _ in 0..(MAX_REMEMBERED + 10) {
        remembered.insert(Uuid::new_v4(), Fetch::Failed);
    }
    assert_eq!(remembered.states.len(), MAX_REMEMBERED);
    assert_eq!(remembered.order.len(), MAX_REMEMBERED);
}

#[test]
fn old_picture_folders_are_swept() {
    let root = std::env::temp_dir().join(format!("vix-guidance-{}", Uuid::new_v4()));
    let inbox_ = GuidanceInbox::new(root.clone());
    let folder = root.join(WORK);
    write_private(&folder, "x-1.png", b"x").unwrap();
    fs::create_dir_all(root.join("not-a-work")).unwrap();
    inbox_.sweep(SystemTime::now());
    assert!(folder.exists());
    inbox_.sweep(SystemTime::now() + FOLDER_AGE + Duration::from_secs(60));
    assert!(!folder.exists());
    assert!(root.join("not-a-work").exists());
    let _ = fs::remove_dir_all(root);
}

/// A fake backend: sign-in as `user`, the engine's `steerInbox` (one guidance naming FIRST and SECOND), the pictures'
/// read and their downloads. SECOND's recorded digest doesn't match its bytes unless `both_good`.
async fn fake(user: Uuid, both_good: bool) -> Server {
    let (first, second) = (png(), jpeg());
    http_server_with(move |request: &Recorded| {
        if request.path.starts_with("/auth/v1/token") {
            return Reply::json(
                200,
                json!({ "access_token": "access-one", "refresh_token": "refresh-one", "expires_in": 3600, "user": { "id": user } }),
            );
        }
        if request.method == "GET" {
            let bytes = if request.path.contains("/first.png") {
                first.clone()
            } else {
                second.clone()
            };
            return Reply::bytes(200, "application/octet-stream", bytes);
        }
        let body = request.json();
        match body["action"].as_str() {
            Some("steerInbox") => Reply::json(200, inbox(vec![guidance(json!({ "picture": FIRST, "pictures": [FIRST, SECOND] }))])),
            Some("workAttachmentsRead") => {
                let row = |id: &str, media: &str, file: &str, bytes: &[u8], digest: String| {
                    json!({ "id": id, "kind": "guidance", "title": "", "mediaType": media, "bytes": bytes.len(), "digest": digest,
                        "uploaded": true, "path": format!("{DOWNLOAD_PREFIX}u/{WORK}/{file}?token=t") })
                };
                let wrong = if both_good { sha256_hex(&second) } else { "0".repeat(64) };
                Reply::json(
                    200,
                    json!({ "attachments": [
                        row(SECOND, "image/jpeg", "second.jpg", &second, wrong),
                        row(FIRST, "image/png", "first.png", &first, sha256_hex(&first)),
                    ] }),
                )
            }
            _ => Reply::json(400, json!({ "error": "invalid_action" })),
        }
    })
    .await
}

async fn hosting(server: &Server) -> (Backend, Arc<Account>) {
    let backend = Backend::validated(&server.url, "sb_publishable_test").unwrap();
    let account = Arc::new(Account::new(
        AuthClient::new(reqwest::Client::new(), backend.clone()),
        Box::new(MemoryVault::default()),
    ));
    account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
    (backend, account)
}

/// Asks for the inbox until the guidance comes back (its pictures downloaded or failed).
async fn delivered(call: impl Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = Value>>>) -> Value {
    for _ in 0..100 {
        let reply = call().await;
        assert_eq!(reply["status"], 200);
        if let Some(instruction) = reply["body"]["inbox"]["instructions"].as_array().and_then(|list| list.first()) {
            return instruction.clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the guidance never came back");
}

#[tokio::test]
async fn a_hosted_runs_guidance_waits_for_its_pictures_and_gets_the_ones_that_match() {
    let user = Uuid::new_v4();
    let server = fake(user, false).await;
    let (backend, account) = hosting(&server).await;
    let root = std::env::temp_dir().join(format!("vix-guidance-{}", Uuid::new_v4()));
    let inbox_ = Arc::new(GuidanceInbox::new(root.join("Attachments/guidance")));
    let http = reqwest::Client::new();
    let params = json!({ "function": "sharing", "body": { "action": "steerInbox", "run": WORK, "lease": 1 }, "userId": user });
    let call = || {
        let (inbox_, http, backend, account, params) = (inbox_.clone(), http.clone(), backend.clone(), account.clone(), params.clone());
        Box::pin(async move {
            handle_host_backend_call(&inbox_, &http, Some(&backend), Some(&account), Some(user), params)
                .await
                .unwrap()
        }) as std::pin::Pin<Box<dyn std::future::Future<Output = Value>>>
    };
    // The first answer holds the guidance back while its pictures come down.
    let first = call().await;
    assert_eq!(first["body"]["inbox"]["instructions"], json!([]));
    let instruction = delivered(call).await;
    let file = root.join("Attachments/guidance").join(WORK).join(format!("{GUIDANCE}-1.png"));
    assert_eq!(
        instruction["body"],
        format!(
            "Make the header match this\n\nPictures came with this guidance (look at them before you act on the words; anything \
             the teammate covered is hidden):\n- {}",
            file.display()
        )
    );
    assert!(instruction.get("selection").is_none());
    assert_eq!(fs::read(&file).unwrap(), png());
    // SECOND's bytes didn't match what the server recorded: never written.
    assert!(!root.join(format!("Attachments/guidance/{WORK}/{GUIDANCE}-2.jpg")).exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(file.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
    }
    let requests = server.requests().await;
    let read: Vec<&Recorded> = requests.iter().filter(|r| r.json()["action"] == "workAttachmentsRead").collect();
    assert_eq!(read.len(), 1, "read once, however often the engine asks");
    assert_eq!(
        read[0].json(),
        json!({ "action": "workAttachmentsRead", "work": WORK, "instruction": GUIDANCE, "protocol": 1 })
    );
    assert_eq!(read[0].header("authorization").as_deref(), Some("Bearer access-one"));
    let downloads: Vec<&Recorded> = requests.iter().filter(|r| r.method == "GET").collect();
    assert_eq!(downloads.len(), 2);
    assert!(downloads
        .iter()
        .all(|r| r.header("authorization").is_none() && r.path.ends_with("?token=t")));
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn guidance_whose_pictures_all_fail_gets_the_words_alone_and_other_calls_pass() {
    let user = Uuid::new_v4();
    let server = fake(user, false).await;
    let (backend, account) = hosting(&server).await;
    let root = std::env::temp_dir().join(format!("vix-guidance-{}", Uuid::new_v4()));
    let inbox_ = Arc::new(GuidanceInbox::new(root.clone()));
    let http = reqwest::Client::new();
    // One picture, and it doesn't match.
    let wanted = Wanted {
        instruction: id(GUIDANCE),
        work: id(WORK),
        pictures: vec![id(SECOND)],
    };
    inbox_.remembered().insert(wanted.instruction, Fetch::Pending(Instant::now()));
    inbox_.fetch(&http, &backend, &account, user, &wanted).await;
    assert_eq!(inbox_.remembered().state(wanted.instruction, Instant::now()), Some(Picture::Failed));
    // As anyone but the hosting account, nothing is read at all.
    let other = Wanted {
        instruction: Uuid::new_v4(),
        ..wanted.clone()
    };
    inbox_.remembered().insert(other.instruction, Fetch::Pending(Instant::now()));
    inbox_.fetch(&http, &backend, &account, Uuid::new_v4(), &other).await;
    assert_eq!(inbox_.remembered().state(other.instruction, Instant::now()), Some(Picture::Failed));
    // Not hosting: the engine's call is refused before anything is rewritten or read.
    let params = json!({ "function": "sharing", "body": { "action": "steerInbox", "run": WORK, "lease": 1 } });
    let refused = handle_host_backend_call(&inbox_, &http, Some(&backend), Some(&account), None, params)
        .await
        .unwrap();
    assert_eq!(refused["status"], 403);
    let reads = server
        .requests()
        .await
        .iter()
        .filter(|r| r.json()["action"] == "workAttachmentsRead")
        .count();
    assert_eq!(reads, 1);
    assert!(!root.join(WORK).join(format!("{GUIDANCE}-1.jpg")).exists());
    let _ = fs::remove_dir_all(root);

    // Both good: two files, in the guidance's order.
    let server = fake(user, true).await;
    let (backend, account) = hosting(&server).await;
    let root = std::env::temp_dir().join(format!("vix-guidance-{}", Uuid::new_v4()));
    let inbox_ = Arc::new(GuidanceInbox::new(root.clone()));
    let both = Wanted {
        pictures: vec![id(FIRST), id(SECOND)],
        ..wanted
    };
    inbox_.remembered().insert(both.instruction, Fetch::Pending(Instant::now()));
    inbox_.fetch(&http, &backend, &account, user, &both).await;
    let folder = root.join(WORK);
    assert_eq!(
        inbox_.remembered().state(both.instruction, Instant::now()),
        Some(Picture::Ready(vec![
            folder.join(format!("{GUIDANCE}-1.png")),
            folder.join(format!("{GUIDANCE}-2.jpg"))
        ]))
    );
    assert_eq!(fs::read(folder.join(format!("{GUIDANCE}-2.jpg"))).unwrap(), jpeg());
    let _ = fs::remove_dir_all(root);
}
