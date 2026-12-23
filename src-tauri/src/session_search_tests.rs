//! The switches, what "Continue here" starts, and what a lane's agent can and can't reach. Every session is made up.

use serde_json::json;

use super::*;
use crate::confirm::testing;
use crate::outside_sessions::tests::{codex_message, codex_meta, Home};
use crate::session_index::tests::{index, project, said, CLAUDE, CODEX};

fn search(home: &Home) -> SessionSearch {
    SessionSearch::new(home.0.join("session-search.json"), index(home))
}

#[tokio::test]
async fn both_switches_ask_first_and_off_never_asks() {
    let home = Home::new();
    let made = search(&home);
    let (yes, asked) = testing::fake(true);
    let yes = Confirmations::new(yes);
    let (no, refused) = testing::fake(false);
    let no = Confirmations::new(no);
    // Agents alone make no sense, and aren't asked about.
    assert_eq!(made.change(&yes, None, Some(true)).await.unwrap_err().reason, "invalidInput");
    assert_eq!(made.change(&no, Some(true), None).await.unwrap_err().reason, "declined");
    assert_eq!((made.settings(), refused.lock().unwrap().len()), (Settings::default(), 1));
    assert!(!home.0.join("session-search.json").exists());

    made.change(&yes, Some(true), None).await.unwrap();
    assert!(made.settings().outside && !made.agents_may());
    made.change(&yes, None, Some(true)).await.unwrap();
    assert!(made.agents_may());
    assert_eq!(asked.lock().unwrap().len(), 2);
    // The same again asks nothing; the next launch finds them as they are.
    made.change(&no, Some(true), Some(true)).await.unwrap();
    assert!(search(&home).agents_may());
    // Off takes the agents' switch with it, and on again leaves that one off.
    made.change(&no, Some(false), None).await.unwrap();
    assert_eq!(made.settings(), Settings::default());
    made.change(&yes, Some(true), None).await.unwrap();
    assert!(!made.agents_may());
    made.change(&no, Some(false), None).await.unwrap();
    assert_eq!(asked.lock().unwrap().len(), 3);
}

#[test]
fn a_file_that_doesnt_read_is_off_and_agents_alone_dont_count() {
    let home = Home::new();
    for text in ["", "{", "[]", "{\"outside\":\"yes\"}", "{\"agents\":true}"] {
        home.write("session-search.json", text);
        assert_eq!(search(&home).settings(), Settings::default(), "{text}");
    }
}

#[test]
fn a_session_goes_on_in_its_own_folder_of_a_project_here() {
    let home = Home::new();
    let folder = home.0.join("code/acme/api");
    std::fs::create_dir_all(&folder).unwrap();
    let inside = folder.to_str().unwrap();
    home.claude(&CLAUDE.to_string(), inside, &said(CLAUDE, inside, "hello", "hi"));
    home.codex(
        &CODEX.to_string(),
        &[codex_meta(&CODEX.to_string(), inside), codex_message("user", "hello")],
    );
    let index = index(&home);
    index.look(false);
    let acme = project("Acme", home.0.join("code/acme").to_str().unwrap());
    let projects = std::slice::from_ref(&acme);
    let words = |agent: &str, session: Uuid| {
        let (project, launch) = resumable(&index, agent, session, projects).unwrap();
        assert_eq!(project, acme.id);
        assert!(matches!(&launch, Launch::Outside { folder: at, .. } if *at == folder));
        let program = launch.program().unwrap().unwrap();
        (program.program, program.args)
    };
    // A copy each time: the session itself may be open somewhere else.
    assert_eq!(
        words("claudeCode", CLAUDE),
        (
            "claude".into(),
            vec!["--resume".into(), CLAUDE.to_string(), "--fork-session".into()]
        )
    );
    assert_eq!(words("codex", CODEX), ("codex".into(), vec!["fork".into(), CODEX.to_string()]));

    let why = |session: Uuid, projects: &[Project]| resumable(&index, "claudeCode", session, projects).unwrap_err().reason;
    assert_eq!(why(CODEX, projects), "sessionNotFound");
    assert_eq!(why(CLAUDE, &[project("Other", "/elsewhere")]), "projectNotFound");
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(why(CLAUDE, projects), "folderMissing");
    std::fs::remove_dir_all(home.0.join(".claude")).unwrap();
    assert_eq!(why(CLAUDE, projects), "sessionNotFound");
    // The window can't make such a launch itself.
    for made in [
        json!({ "kind": "outside", "agent": "codex", "session": CODEX, "folder": "/" }),
        json!({ "kind": "Outside", "agent": "codex", "session": CODEX, "folder": "/" }),
    ] {
        assert!(serde_json::from_value::<Launch>(made).is_err());
    }
}

struct Lanes {
    home: Home,
    requests: Arc<Requests>,
    index: Arc<SessionIndex>,
    projects: Vec<Project>,
    asking: Uuid,
    earlier: Uuid,
}

/// Two projects. Acme: the asking request, and an earlier one whose middle message is in its history. Shop: another.
fn lanes() -> Lanes {
    let home = Home::new();
    let projects = vec![project("Acme", "/work/acme"), project("Shop", "/work/shop")];
    let [asking, earlier, other] = std::array::from_fn(|_| Uuid::new_v4());
    let request = |project: usize, title: &str, thread: Uuid, items: Value| {
        json!({ "id": Uuid::new_v4(), "projectId": projects[project].id, "title": title, "updatedAt": 1,
                "lanes": [{ "threadId": thread, "thread": { "items": items } }] })
    };
    let snapshot = json!({ "version": 1, "layouts": {}, "selected": null, "requests": [
        request(0, "Now", asking, json!([{ "kind": "you", "id": "a", "at": 9, "text": "tax table, asked now" }])),
        request(0, "Earlier", earlier, json!([
            { "kind": "you", "id": "b", "at": 1, "text": "Where is the tax table?" },
            { "kind": "tool", "id": "c", "at": 2, "summary": "Read tax table" },
            { "kind": "agent", "id": "d", "at": 5, "text": format!("The table is not about tax. password=hunter2hunter2 {}", "é".repeat(3_000)) },
        ])),
        request(1, "Shop", other, json!([{ "kind": "you", "id": "e", "at": 8, "text": "the shop's tax table" }])),
    ] });
    let file = home.0.join("requests.json");
    std::fs::write(&file, snapshot.to_string()).unwrap();
    let requests = Requests::new(file);
    requests.history.append(
        earlier,
        &[
            json!({ "kind": "you", "id": "b", "at": 1, "text": "Where is the tax table?" }),
            json!({ "kind": "agent", "id": "m", "at": 3, "text": "I moved the tax table to rates.ts" }),
        ],
    );
    requests.history.append(
        other,
        &[json!({ "kind": "agent", "id": "x", "at": 7, "text": "shop tax table, kept" })],
    );
    home.claude(
        &CLAUDE.to_string(),
        "/work/acme",
        &said(CLAUDE, "/work/acme", "outside tax table", "yes"),
    );
    home.codex(
        &CODEX.to_string(),
        &[
            codex_meta(&CODEX.to_string(), "/work/shop"),
            codex_message("user", "the shop's outside tax table"),
        ],
    );
    let index = index(&home);
    index.look(false);
    Lanes {
        home,
        requests,
        index,
        projects,
        asking,
        earlier,
    }
}

impl Lanes {
    fn asked(&self, outside: bool) -> Asked<'_> {
        Asked {
            requests: &self.requests,
            outside: outside.then_some(&*self.index),
            projects: &self.projects,
            project: self.projects[0].id,
            thread: self.asking,
        }
    }
}

fn quotes(answer: &Value) -> Vec<&str> {
    answer["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["quote"].as_str().unwrap())
        .collect()
}

#[test]
fn an_agent_finds_its_own_projects_earlier_words_and_nothing_else() {
    let lanes = lanes();
    let asked = lanes.asked(false);
    let answer = asked.search("tax table", 10);
    // Each message once, though the file and the history both hold one; the phrase before the words apart.
    let found = quotes(&answer);
    assert_eq!(found[..2], ["I moved the tax table to rates.ts", "Where is the tax table?"]);
    assert!(found.len() == 3 && found[2].starts_with("The table is not about tax. password=[redacted]"));
    assert_eq!(
        (&answer["hits"][0]["who"], &answer["hits"][0]["title"]),
        (&json!("agent"), &json!("Earlier"))
    );
    assert_eq!(asked.search("tax table", 1)["more"], true);
    assert!(quotes(&asked.search("hunter2", 10)).is_empty());

    // Each hit opens; the long one is cut around its words, and nothing taken out comes back.
    for hit in answer["hits"].as_array().unwrap() {
        let id = hit["id"].as_str().unwrap();
        assert!(id.len() <= 120, "{id}");
        let text = asked.excerpt(id).unwrap()["text"].as_str().unwrap().to_owned();
        assert!(text.chars().count() <= EXCERPT + 2 && !text.contains("hunter2"));
    }
    // An id made up for another project, this request or an outside session leads nowhere.
    let shop = Asked {
        project: lanes.projects[1].id,
        thread: Uuid::new_v4(),
        ..lanes.asked(true)
    };
    let theirs = shop.search("tax table", 10);
    assert_eq!(theirs["hits"].as_array().unwrap().len(), 3);
    for hit in theirs["hits"].as_array().unwrap() {
        assert_eq!(
            lanes.asked(true).excerpt(hit["id"].as_str().unwrap()).unwrap_err().reason,
            "historyNotFound"
        );
    }
    for id in [
        "",
        "lane",
        "lane:x:y:0",
        "../a:b:c:d",
        &format!("lane:{}:0000000000000000:0", lanes.earlier),
        &format!("claudeCode:{CLAUDE}:0:0"),
    ] {
        assert_eq!(asked.excerpt(id).unwrap_err().reason, "historyNotFound", "{id}");
    }
}

#[test]
fn outside_sessions_join_only_with_their_own_switch_and_only_of_that_project() {
    let lanes = lanes();
    let without = lanes.asked(false).search("outside tax", 10).to_string();
    assert!(!without.contains("outside"), "{without}");
    let answer = lanes.asked(true).search("outside tax", 10);
    assert_eq!(quotes(&answer), ["outside tax table"]);
    let excerpt = lanes.asked(true).excerpt(answer["hits"][0]["id"].as_str().unwrap()).unwrap();
    assert_eq!((&excerpt["text"], &excerpt["who"]), (&json!("outside tax table"), &json!("person")));
    // Turned off while a run holds the id.
    lanes.index.set(false);
    assert!(lanes.asked(true).excerpt(answer["hits"][0]["id"].as_str().unwrap()).is_err());
    assert!(lanes.home.0.join(".claude").exists());
}

#[tokio::test]
async fn only_a_personal_lane_of_this_computer_may_ask() {
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (client, server) = duplex(8192);
    let (reader, writer) = split(client);
    let connection = crate::rpc::Connection::new(reader, writer, Arc::new(|_, _| {}));
    let (input, mut output) = split(server);
    tokio::spawn(async move {
        let mut lines = BufReader::new(input).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let asked: Value = serde_json::from_str(&line).unwrap();
            let answer = json!({ "jsonrpc": "2.0", "id": asked["id"], "result": {} });
            output.write_all(format!("{answer}\n").as_bytes()).await.unwrap();
        }
    });
    let session = crate::engine::Session::new(connection, &json!({ "capabilities": ["threadsV1"] }), Default::default());
    let [own, team, fork, stranger] = std::array::from_fn(|_| Uuid::new_v4());
    let project = Uuid::new_v4();
    session.start_thread(own, project, json!({ "thread": own })).await.unwrap();
    session
        .start_thread(team, project, json!({ "thread": team, "team": { "share": Uuid::new_v4() } }))
        .await
        .unwrap();
    session.remember_fork(team, fork, None, None).await;
    assert_eq!(asking_project(&session, own).await.unwrap(), project);
    // A team's lane and its fork; a thread this session doesn't know: a hosted run, a cloud run, a bot's run.
    for thread in [team, fork, stranger] {
        assert_eq!(asking_project(&session, thread).await.unwrap_err().reason, "historyUnavailable");
    }
}
