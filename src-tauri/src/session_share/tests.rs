use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;
use crate::auth::{AuthClient, MemoryVault};
use crate::testing::{http_server_with, Recorded, Reply, Server as Fake};

const USER: &str = "8f14e45f-ceea-467f-a0e6-1b0c2a3d4e5f";
const CHANNEL: &str = "11111111-2222-4333-8444-555555555555";

struct Folder(PathBuf);
impl Folder {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("vix-shares-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Folder(path)
    }
    fn file(&self) -> PathBuf {
        self.0.join("shared-sessions.json")
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

type Answer = fn(&Value, usize) -> Option<Reply>;

/// The chat function: a channel to write in, every send and delete taken; `answer` changes one by its number.
async fn fake(answer: Answer) -> Fake {
    let count = AtomicUsize::new(0);
    http_server_with(move |request: &Recorded| {
        if !request.path.starts_with("/functions/") {
            return Reply::json(
                200,
                json!({ "access_token": "access-one", "refresh_token": "refresh-one", "expires_in": 3600, "token_type": "bearer",
                    "user": { "id": USER, "email": "ada@example.test" } }),
            );
        }
        let body = request.json();
        if let Some(reply) = answer(&body, count.fetch_add(1, Ordering::SeqCst)) {
            return reply;
        }
        match body["action"].as_str() {
            Some("projectChannel") => Reply::json(
                200,
                json!({ "channel": { "id": CHANNEL, "name": "acme-web", "isPrivate": false, "canWrite": true, "share": body["share"] } }),
            ),
            Some("send") => Reply::json(200, json!({ "sent": { "seq": 1, "createdAt": "2026-12-21T00:00:00Z" } })),
            Some("delete") => Reply::json(200, json!({ "ok": true })),
            _ => Reply::json(400, json!({ "error": "invalid_action" })),
        }
    })
    .await
}

struct Signed {
    fake: Fake,
    http: reqwest::Client,
    backend: Backend,
    account: Account,
}
impl Signed {
    async fn new(answer: Answer) -> Self {
        let fake = fake(answer).await;
        let backend = Backend::validated(&fake.url, "sb_publishable_test").unwrap();
        let http = reqwest::Client::new();
        let account = Account::new(AuthClient::new(http.clone(), backend.clone()), Box::new(MemoryVault::default()));
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        Signed {
            fake,
            http,
            backend,
            account,
        }
    }
    fn server(&self) -> Server<'_> {
        Server {
            http: &self.http,
            backend: &self.backend,
            account: &self.account,
        }
    }
    async fn chat(&self) -> Vec<Value> {
        self.fake
            .requests()
            .await
            .iter()
            .filter(|request| request.path == "/functions/v1/chat")
            .map(|request| request.json())
            .collect()
    }
}

fn parts(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| word.to_string()).collect()
}
fn not_found() -> Reply {
    Reply::json(404, json!({ "error": "chat_not_found" }))
}

#[tokio::test]
async fn the_messages_go_as_they_are_the_later_ones_as_replies_and_come_back_out() {
    let folder = Folder::new();
    let signed = Signed::new(|_, _| None).await;
    let shares = Shares::new(folder.file());
    let (request, share, project) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let text = parts(&["**Shared session**\n\ttabs stay", "```diff\n+one\n```"]);
    let sent = shares.send(&signed.server(), request, share, project, &text, 5.0).await.unwrap();
    assert_eq!((sent.messages, sent.sent, sent.share), (2, 2, share));

    let calls = signed.chat().await;
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0], json!({ "action": "projectChannel", "share": share, "project": project }));
    assert_eq!(
        calls[1],
        json!({ "action": "send", "id": calls[1]["id"], "channel": CHANNEL, "body": text[0] })
    );
    assert_eq!(
        calls[2],
        json!({ "action": "send", "id": calls[2]["id"], "channel": CHANNEL, "body": text[1], "parent": calls[1]["id"] })
    );
    // The file has ids only.
    let kept = std::fs::read_to_string(folder.file()).unwrap();
    assert!(!kept.contains("Shared session") && kept.contains(calls[1]["id"].as_str().unwrap()));

    // Another launch still knows it; pressing again sends nothing.
    let shares = Shares::new(folder.file());
    assert_eq!(shares.list(USER.parse().unwrap()).await.unwrap().len(), 1);
    assert!(
        shares.list(Uuid::new_v4()).await.unwrap().is_empty(),
        "another account's never show"
    );
    shares.send(&signed.server(), request, share, project, &text, 6.0).await.unwrap();
    assert_eq!(signed.chat().await.len(), 3);
    // Other text for the same request waits until the first is removed.
    let other = shares
        .send(&signed.server(), request, share, project, &parts(&["else"]), 6.0)
        .await
        .unwrap_err();
    assert_eq!(other.reason, "alreadyShared");

    shares.remove(&signed.server(), request).await.unwrap();
    let removed = signed.chat().await[3..].to_vec();
    assert_eq!(
        removed,
        [
            json!({ "action": "delete", "message": calls[2]["id"] }),
            json!({ "action": "delete", "message": calls[1]["id"] })
        ]
    );
    assert!(shares.list(USER.parse().unwrap()).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_share_that_stopped_goes_on_with_the_same_ids() {
    let folder = Folder::new();
    // The second message's answer is lost once.
    let signed = Signed::new(|_, number| (number == 2).then(|| Reply::json(503, json!({ "error": "busy" })))).await;
    let shares = Shares::new(folder.file());
    let ids = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let text = parts(&["one", "two"]);
    shares.send(&signed.server(), ids.0, ids.1, ids.2, &text, 0.0).await.unwrap_err();
    assert_eq!(shares.list(USER.parse().unwrap()).await.unwrap()[0].sent, 1);
    let sent = shares.send(&signed.server(), ids.0, ids.1, ids.2, &text, 0.0).await.unwrap();
    assert_eq!(sent.sent, 2);
    let sends: Vec<Value> = signed.chat().await.into_iter().filter(|call| call["action"] == "send").collect();
    assert_eq!(sends.len(), 3, "the first message isn't sent again");
    assert_eq!(sends[1]["id"], sends[2]["id"]);
}

#[tokio::test]
async fn nothing_is_sent_where_the_person_cant_write_or_the_team_wouldnt_all_read() {
    let ids = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let answers: [(Answer, &str); 4] = [
        (
            |body, _| {
                Some(Reply::json(
                    200,
                    json!({ "channel": { "id": CHANNEL, "isPrivate": false, "canWrite": false, "share": body["share"] } }),
                ))
            },
            "viewerOnly",
        ),
        (
            |body, _| {
                Some(Reply::json(
                    200,
                    json!({ "channel": { "id": CHANNEL, "isPrivate": true, "canWrite": true, "share": body["share"] } }),
                ))
            },
            "server",
        ),
        (
            |_, _| {
                Some(Reply::json(
                    200,
                    json!({ "channel": { "id": CHANNEL, "isPrivate": false, "canWrite": true, "share": USER } }),
                ))
            },
            "server",
        ),
        (|_, _| Some(not_found()), "chat_not_found"),
    ];
    for (answer, reason) in answers {
        let folder = Folder::new();
        let signed = Signed::new(answer).await;
        let shares = Shares::new(folder.file());
        let failure = shares
            .send(&signed.server(), ids.0, ids.1, ids.2, &parts(&["one"]), 0.0)
            .await
            .unwrap_err();
        assert_eq!(failure.reason, reason);
        assert_eq!(signed.chat().await.len(), 1);
        assert!(!folder.file().exists(), "nothing was sent, so nothing is remembered");
    }
}

#[tokio::test]
async fn text_the_preview_couldnt_have_shown_is_refused_before_any_call() {
    let folder = Folder::new();
    let signed = Signed::new(|_, _| None).await;
    let shares = Shares::new(folder.file());
    let id = Uuid::new_v4();
    let long = "a".repeat(MAX_PART + 1);
    let many = vec!["a".to_string(); MAX_PARTS + 1];
    for text in [parts(&[]), parts(&[" \n"]), parts(&["a\u{1b}[8mhidden"]), parts(&[&long]), many] {
        assert!(shares.send(&signed.server(), id, id, id, &text, 0.0).await.is_err());
    }
    assert!(signed.chat().await.is_empty());
    assert!(valid_parts(&["😀".repeat(MAX_PART / 2)]));
    assert!(!valid_parts(&["😀".repeat(MAX_PART / 2 + 1)]), "counted as the server counts");
}

#[tokio::test]
async fn remove_says_so_when_the_team_cant_be_reached_and_keeps_what_it_knows() {
    let folder = Folder::new();
    let ids = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    // Two messages went (calls 0 to 2); from then on this person isn't in the team.
    let signed = Signed::new(|_, number| (number > 2).then(not_found)).await;
    let shares = Shares::new(folder.file());
    shares
        .send(&signed.server(), ids.0, ids.1, ids.2, &parts(&["one", "two"]), 0.0)
        .await
        .unwrap();
    assert_eq!(shares.remove(&signed.server(), ids.0).await.unwrap_err().reason, "teamGone");
    assert_eq!(shares.list(USER.parse().unwrap()).await.unwrap().len(), 1);

    // A message that never arrived is no obstacle.
    let folder = Folder::new();
    let signed = Signed::new(|body, number| match number {
        2 => Some(Reply::json(503, json!({ "error": "busy" }))),
        3 if body["action"] == "delete" => Some(not_found()),
        _ => None,
    })
    .await;
    let shares = Shares::new(folder.file());
    shares
        .send(&signed.server(), ids.0, ids.1, ids.2, &parts(&["one", "two"]), 0.0)
        .await
        .unwrap_err();
    shares.remove(&signed.server(), ids.0).await.unwrap();
    assert!(shares.list(USER.parse().unwrap()).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_newer_apps_file_is_left_alone_and_a_damaged_one_is_set_aside() {
    let folder = Folder::new();
    std::fs::write(folder.file(), r#"{"version":2,"shares":[]}"#).unwrap();
    let shares = Shares::new(folder.file());
    assert_eq!(shares.list(Uuid::new_v4()).await.unwrap_err().reason, "sharesUnreadable");
    assert!(folder.file().exists());
    std::fs::write(folder.file(), "{").unwrap();
    assert!(shares.list(Uuid::new_v4()).await.unwrap().is_empty());
    assert!(!folder.file().exists());
}

#[test]
fn a_saved_files_name_has_no_folder_in_it() {
    for name in ["fix-the-totals.md", "session.md"] {
        assert!(valid_name(name));
    }
    for name in ["../x.md", "a/b.md", ".md", "a.sh", "A.md", "a b.md"] {
        assert!(!valid_name(name), "{name}");
    }
}
