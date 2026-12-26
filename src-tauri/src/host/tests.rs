use super::*;
use crate::auth::{AuthClient, MemoryVault};
use crate::config::{Backend, Environment};
use crate::projects::Projects;
use crate::testing::{http_server, Reply};
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

fn write_origin(dir: &std::path::Path, remote: &str) {
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    std::fs::write(
        dir.join(".git/config"),
        format!("[core]\n\trepositoryformatversion = 0\n[remote \"origin\"]\n\turl = {remote}\n"),
    )
    .unwrap();
}

#[tokio::test]
async fn host_and_projects_survive_each_others_writes_and_corrupt_host_data_fails_closed() {
    let folder = std::env::temp_dir().join(Uuid::new_v4().to_string());
    write_origin(&folder, "https://github.com/acme/web.git");
    let path = folder.join("settings.json");
    let registry = Projects::load(path.clone());
    let team = Uuid::new_v4();
    let mira = Uuid::new_v4();
    registry
        .update_host(|h| {
            h.is_sharing = true;
            h.owner = Some(Uuid::new_v4());
            h.awake_with_lid_closed = true;
            h.policies.insert(
                team,
                serde_json::from_value(json!({
                    "acceptance": "people",
                    "people": [{"id": mira, "name": "Mira"}],
                    "modes": ["auto"],
                    "agentLimit": 1000,
                    "hours": {"start": 480, "end": 1020}
                }))
                .unwrap(),
            );
        })
        .unwrap();
    let project = registry.add(&folder).await.unwrap();
    let pairs: Vec<_> = (0..52)
        .map(|_| Started {
            request: Uuid::new_v4(),
            task: Uuid::new_v4(),
        })
        .collect();
    registry
        .update_host(|h| {
            h.started = pairs.clone();
            h.started.push(pairs[51].clone());
        })
        .unwrap();
    assert_eq!(registry.host().started, pairs[2..]);
    let loaded = Projects::load(path.clone());
    assert_eq!(loaded.host(), registry.host());
    assert_eq!(loaded.list().await, std::slice::from_ref(&project));
    for invalid in [0, 1001] {
        assert!(registry
            .update_host(|h| h.policies.get_mut(&team).unwrap().agent_limit = Some(invalid))
            .is_err());
    }
    assert!(registry
        .update_host(|h| {
            for _ in 0..MAX_PROJECTS {
                h.policies.insert(Uuid::new_v4(), h.policies[&team].clone());
            }
        })
        .is_err());
    assert_eq!(registry.host(), loaded.host());
    let mut data: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    data["host"]["policies"][team.to_string()]["hours"]["start"] = json!(1440);
    std::fs::write(&path, data.to_string()).unwrap();
    let recovered = Projects::load(path);
    assert!(!recovered.host().is_sharing);
    assert_eq!(recovered.list().await, [project]);
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn host_policy_matches_swift_wire_encoding_including_agent_limit_and_legacy_fallback() {
    let mira = Uuid::new_v4();
    // Exact payload encoded by HostPolicy.swift when maxAgents == nil
    let swift_unlimited: HostPolicy = serde_json::from_value(json!({
        "acceptance": "people",
        "people": [{"id": mira, "name": "Mira"}],
        "agentLimit": null,
        "maxAgents": 8,
        "modes": ["alwaysAsk", "auto"],
        "hours": {"start": 540, "end": 1080}
    }))
    .unwrap();
    assert_eq!(swift_unlimited.agent_limit, None);
    let encoded = serde_json::to_value(&swift_unlimited).unwrap();
    assert_eq!(encoded["acceptance"], "people");
    assert_eq!(encoded["agentLimit"], Value::Null);
    assert_eq!(encoded["maxAgents"], 8);
    assert_eq!(encoded["hours"], json!({"start": 540, "end": 1080}));

    // Legacy build 50 default maxAgents: 2 becomes None; explicit 4 stays Some(4)
    let legacy_default: HostPolicy = serde_json::from_value(json!({
        "acceptance": "ask",
        "people": [],
        "maxAgents": 2,
        "modes": ["auto"]
    }))
    .unwrap();
    assert_eq!(legacy_default.agent_limit, None);
    let legacy_explicit: HostPolicy = serde_json::from_value(json!({
        "acceptance": "editors",
        "people": [],
        "maxAgents": 4,
        "modes": ["auto"]
    }))
    .unwrap();
    assert_eq!(legacy_explicit.agent_limit, Some(4));
    assert_eq!(serde_json::to_value(&legacy_explicit).unwrap()["agentLimit"], 4);
    assert!(serde_json::to_value(&legacy_explicit).unwrap().get("hours").is_none());
}

struct Bridge(AtomicBool);
impl platform::Bridge for Bridge {
    fn running(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
    fn terminate(&self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct FakeRecovery(Mutex<Vec<platform::GitHubRecovery>>);
impl platform::RecoveryLauncher for FakeRecovery {
    fn launch(&self, action: &platform::GitHubRecovery) -> Result<(), Failure> {
        self.0.lock().unwrap().push(action.clone());
        Ok(())
    }
}

struct Fixture {
    host: Arc<Host>,
    dir: PathBuf,
    sent: Arc<Mutex<Vec<Value>>>,
    events: Arc<Mutex<Vec<(String, Value)>>>,
    recoveries: Arc<FakeRecovery>,
    /// Capabilities a hosting engine adds to its hello.
    caps: Mutex<Vec<&'static str>>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.host.disconnected();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct SharedRecovery(Arc<FakeRecovery>);
impl platform::RecoveryLauncher for SharedRecovery {
    fn launch(&self, action: &platform::GitHubRecovery) -> Result<(), Failure> {
        self.0.launch(action)
    }
}

impl Fixture {
    fn new(bridge: bool) -> Self {
        Self::on(bridge, false)
    }

    /// `windows`: as a Windows build, where a missing capability is withheld (features.rs).
    fn on(bridge: bool, windows: bool) -> Self {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        write_origin(&dir, "https://github.com/acme/web.git");
        let events = Arc::new(Mutex::new(Vec::new()));
        let log = events.clone();
        let recoveries = Arc::new(FakeRecovery(Mutex::new(Vec::new())));
        let mut host = Host::new(
            Arc::new(Projects::load(dir.join("settings.json"))),
            Arc::new(move |method, params| log.lock().unwrap().push((method, params))),
            dir.join("host.lock"),
            None,
            Some(Uuid::new_v4()),
        );
        host.bridge = Box::new(Bridge(bridge.into()));
        host.recovery = Box::new(SharedRecovery(recoveries.clone()));
        host.windows = windows;
        Self {
            host: Arc::new(host),
            dir,
            sent: Default::default(),
            events,
            recoveries,
            caps: Mutex::default(),
        }
    }

    async fn connect(&self, supports: bool, stall: &'static str) -> Arc<Connection> {
        self.connect_with_move(supports, stall, None).await
    }

    async fn connect_with_move(&self, supports: bool, stall: &'static str, move_reply: Option<Value>) -> Arc<Connection> {
        let can_move = move_reply.is_some();
        let (client, server) = tokio::io::duplex(16384);
        let (reader, writer) = tokio::io::split(client);
        let (input, mut output) = tokio::io::split(server);
        let sent = self.sent.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                sent.lock().unwrap().push(request.clone());
                if request["method"] == stall && request["params"].get("restore").is_none() {
                    continue;
                }
                let result = if request["method"] == "host.publishPreflight" {
                    json!({
                        "remoteHost": "git.acme.test",
                        "gitHubStatus": "notSignedIn",
                        "usesSSH": true,
                        "blocker": "signed_out"
                    })
                } else if request["method"] == "host.finalMessage" {
                    json!({"text": format!("  Should I **include** the docs?\n{}  ", "é".repeat(5000))})
                } else {
                    let ok = !(stall == "rejectEnable" && request["params"]["enabled"] == true);
                    json!({"ok": ok})
                };
                let mut response = if matches!(
                    request["method"].as_str(),
                    Some("host.move" | "host.shareReview" | "host.continueWithGuidance")
                ) {
                    move_reply.clone().expect("must negotiate the capability first")
                } else {
                    json!({"result": result})
                };
                response["id"] = request["id"].clone();
                response["jsonrpc"] = json!("2.0");
                output.write_all(format!("{response}\n").as_bytes()).await.unwrap();
                if request["method"] == "shutdown" {
                    break;
                }
            }
        });
        let host = self.host.clone();
        let connection = Connection::new(reader, writer, Arc::new(move |m, p| host.notification(m, p)));
        let mut hello = if can_move {
            json!({"capabilities":["hostV1", "moveV1"]})
        } else if supports {
            json!({"capabilities":["hostV1"]})
        } else {
            json!({"capabilities":["threadsV1"]})
        };
        if supports {
            let caps = hello["capabilities"].as_array_mut().unwrap();
            caps.extend(self.caps.lock().unwrap().iter().map(|c| json!(c)));
        }
        self.host.connected(connection.clone(), &hello).await;
        connection
    }

    fn last(&self) -> Value {
        self.sent.lock().unwrap().last().unwrap().clone()
    }
}

#[tokio::test]
async fn the_engine_hears_who_is_signed_in_and_whether_memory_passes_may_run() {
    let f = Fixture::new(false);
    let h = &f.host;
    let team = |f: &Fixture| -> Vec<Value> {
        let sent = f.sent.lock().unwrap();
        let asked = sent.iter().filter(|r| r["method"] == "team.configure");
        asked.map(|r| r["params"].clone()).collect()
    };
    // An older engine is never sent it, and nothing is offered.
    f.connect(true, "").await;
    assert!(team(&f).is_empty());
    assert_eq!(h.state()["memoryPassSupported"], false);

    let ada = h.user().unwrap();
    f.caps.lock().unwrap().push("teamContextV1");
    f.connect(true, "").await;
    assert_eq!(team(&f), [json!({ "memoryPass": true, "userId": ada })]);
    assert_eq!(h.state()["memoryPassSupported"], true);
    assert_eq!(h.state()["memoryPass"], true);

    // Another sign-in starting isn't a sign-out: the engine keeps what the account has until it knows.
    h.account_changed(None).await;
    assert_eq!(team(&f).last().unwrap(), &json!({ "memoryPass": true }));
    h.account_changed(Some(ada)).await;
    h.set_memory_pass(false).await.unwrap();
    assert_eq!(team(&f).last().unwrap(), &json!({ "memoryPass": false, "userId": ada }));
    assert_eq!(h.state()["memoryPass"], false);
    h.signed_out().await;
    assert_eq!(team(&f).last().unwrap(), &json!({ "memoryPass": false, "signedOut": true }));

    // Kept across launches, and without an engine too.
    h.disconnected();
    assert!(!Projects::load(f.dir.join("settings.json")).host().memory_pass);
    h.set_memory_pass(true).await.unwrap();
    let kept: Value = serde_json::from_slice(&std::fs::read(f.dir.join("settings.json")).unwrap()).unwrap();
    assert!(kept["host"].get("memoryPass").is_none(), "an earlier version still reads the file");
}

#[tokio::test]
async fn capability_gates_both_directions_and_configure_matches_host_wire_places_and_policies() {
    let f = Fixture::new(false);
    let h = &f.host;
    f.connect(false, "").await;
    h.notification("host.state".into(), json!({"online":true}));
    assert!(f.events.lock().unwrap().is_empty());
    assert_eq!(h.set_sharing(true, false, None).await.unwrap_err().reason, "hostUnavailable");
    assert!(f.sent.lock().unwrap().is_empty());

    f.connect(true, "").await;
    assert_eq!(f.last()["method"], "host.configure");
    assert_eq!(f.last()["params"]["enabled"], false);
    assert!(f.last()["params"]["device"].as_str().is_some());
    assert_eq!(f.last()["params"]["platform"], host_platform());
    assert_eq!(f.last()["params"]["started"], json!({}));

    let project = h.projects.add(&f.dir).await.unwrap();
    let hash = repo::repository_hash(&project.root).unwrap();
    let share = Uuid::new_v4();
    let team_project_id = Uuid::new_v4();
    let viewer_share = Uuid::new_v4();
    let links = parse_team_projects(&json!({
        "projects": [
            {"share": share, "project": team_project_id, "name": "acme-web", "repository": hash, "role": "owner"},
            {"share": viewer_share, "project": Uuid::new_v4(), "name": "viewer-only", "repository": hash, "role": "viewer"},
            {"share": share, "project": Uuid::new_v4(), "name": "uncloned", "repository": "f".repeat(64), "role": "editor"}
        ]
    }));
    h.set_team_projects(links).await;
    h.projects_changed().await;
    assert_eq!(
        f.last()["params"]["places"],
        json!([{
            "share": share,
            "projects": [{
                "id": team_project_id,
                "root": project.root.to_str().unwrap(),
                "repositoryHash": hash,
                "name": "acme-web"
            }]
        }])
    );

    assert!(h
        .set_policy(share, json!({"acceptance":"ask","modes":[],"root":"/tmp"}))
        .await
        .is_err());
    h.set_policy(share, json!({"acceptance":"ask","people":[],"modes":["auto"],"agentLimit":null}))
        .await
        .unwrap();
    // Team-level policy expands onto matched project UUIDs for HostPresenceLoop.
    assert_eq!(f.last()["params"]["policies"][team_project_id.to_string()]["acceptance"], "ask");
    assert_eq!(
        f.last()["params"]["policies"][team_project_id.to_string()]["agentLimit"],
        Value::Null
    );

    h.set_sharing(true, false, None).await.unwrap();
    assert_eq!(f.last()["params"]["enabled"], true);
    let user = h.session.lock().unwrap().user;
    h.account_changed(None).await;
    assert_eq!(f.last()["params"]["enabled"], false);
    assert_eq!(f.last()["params"]["policies"], json!({}));
    assert_eq!(f.last()["params"]["started"], json!({}));
    h.account_changed(Some(Uuid::new_v4())).await;
    assert_eq!(f.last()["params"]["enabled"], false);
    h.account_changed(user).await;
    assert_eq!(f.last()["params"]["enabled"], true);
    h.disconnected();
    assert_eq!(h.state()["supported"], false);
    f.connect(true, "").await;
    assert_eq!(f.last()["params"]["enabled"], true);
    assert_eq!(f.last()["params"]["restore"], true);
    h.projects.remove(project.id).await.unwrap();
    h.projects_changed().await;
    assert_eq!(f.last()["params"]["places"], json!([]));
}

#[tokio::test]
async fn backend_origin_is_public_origin_only_and_team_projects_fetch_populates_places() {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    write_origin(&dir, "git@github.com:acme/web.git");
    let projects = Arc::new(Projects::load(dir.join("settings.json")));
    let local = projects.add(&dir).await.unwrap();
    let hash = repo::repository_hash(&local.root).unwrap();
    let share = Uuid::new_v4();
    let team_proj = Uuid::new_v4();
    let user = Uuid::new_v4();

    let server_projects = json!({
        "projects": [{
            "share": share,
            "project": team_proj,
            "name": "acme-web",
            "repository": hash,
            "role": "editor"
        }]
    });
    let mut replies = vec![Reply::json(
        200,
        json!({
            "access_token": "tok_test",
            "refresh_token": "ref_test",
            "expires_in": 3600,
            "user": { "id": user.to_string(), "email": "ada@example.test" }
        }),
    )];
    // Only a computer that knows its name (macOS) asks devicesList before claiming the hosting lock.
    if super::platform::device_name().is_some() {
        replies.push(Reply::json(200, json!({"devices": []})));
    }
    replies.push(Reply::json(200, server_projects));
    let server = http_server(replies).await;

    let base_url = server.url.clone();
    let backend = Backend {
        url: url::Url::parse(&format!("{base_url}/some/path?token=never")).unwrap(),
        functions: url::Url::parse(&format!("{base_url}/functions/v1")).unwrap(),
        publishable_key: "sb_publishable_test".into(),
        environment: Environment::Development,
    };
    let auth_backend = Backend {
        url: url::Url::parse(&base_url).unwrap(),
        functions: url::Url::parse(&format!("{base_url}/functions/v1")).unwrap(),
        publishable_key: "sb_publishable_test".into(),
        environment: Environment::Development,
    };
    let http = reqwest::Client::new();
    let signed = Arc::new(Account::new(
        AuthClient::new(http.clone(), auth_backend),
        Box::new(MemoryVault::default()),
    ));
    signed.sign_in_with_password("ada@example.test", "pw").await.unwrap();

    let events = Arc::new(Mutex::new(Vec::new()));
    let log = events.clone();
    let mut host = Host::new(
        projects,
        Arc::new(move |m, p| log.lock().unwrap().push((m, p))),
        dir.join("host.lock"),
        Some((http, backend, signed)),
        Some(user),
    );
    host.bridge = Box::new(Bridge(false.into()));
    let host = Arc::new(host);

    let sent = Arc::new(Mutex::new(Vec::new()));
    let (client, server_io) = tokio::io::duplex(16384);
    let (reader, writer) = tokio::io::split(client);
    let (input, mut output) = tokio::io::split(server_io);
    let sent_clone = sent.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(input).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let request: Value = serde_json::from_str(&line).unwrap();
            sent_clone.lock().unwrap().push(request.clone());
            let response = json!({"jsonrpc":"2.0","id": request["id"], "result":{"ok":true}});
            output.write_all(format!("{response}\n").as_bytes()).await.unwrap();
        }
    });
    let h_clone = host.clone();
    let conn = Connection::new(reader, writer, Arc::new(move |m, p| h_clone.notification(m, p)));
    host.connected(conn, &json!({"capabilities":["hostV1"]})).await;
    host.set_sharing(true, false, None).await.unwrap();

    let last = sent.lock().unwrap().last().unwrap().clone();
    assert_eq!(last["params"]["backendOrigin"], base_url);
    assert_eq!(
        last["params"]["places"],
        json!([{
            "share": share,
            "projects": [{
                "id": team_proj,
                "root": local.root.to_str().unwrap(),
                "repositoryHash": hash,
                "name": "acme-web"
            }]
        }])
    );

    host.disconnected();
    std::fs::remove_dir_all(&dir).unwrap();
}

#[tokio::test]
async fn bridge_pauses_sharing_until_takeover_or_keep_using_bridge() {
    let f = Fixture::new(true);
    let h = &f.host;
    f.connect(true, "").await;
    assert!(h.set_sharing(true, true, None).await.is_err());
    for keep in [true, false] {
        assert_eq!(h.set_sharing(true, false, None).await.unwrap_err().reason, "bridgeRunning");
        assert_eq!(f.last()["params"]["enabled"], false);
        assert_eq!(h.state()["takeover"], true);
        assert_eq!(f.events.lock().unwrap().last().unwrap().0, "host.takeover");
        if keep {
            h.set_sharing(false, false, Some(true)).await.unwrap();
            assert!(h.bridge.running());
            assert_eq!(h.state()["awakeWithLidClosed"], true);
            assert_eq!(h.state()["takeover"], false);
        }
    }
    h.set_sharing(true, true, None).await.unwrap();
    assert!(!h.bridge.running());
    assert_eq!(f.last()["params"]["enabled"], true);
    assert!(platform::acquire(&h.lock_path, Uuid::new_v4()).is_err());
    h.set_sharing(false, false, Some(true)).await.unwrap();
    assert!(platform::acquire(&h.lock_path, Uuid::new_v4()).is_ok());
}

#[tokio::test]
async fn persist_merges_partial_updates_and_validates_host_wire_actions_and_recovery() {
    let f = Fixture::new(false);
    let h = &f.host;
    f.connect(true, "").await;
    h.set_sharing(true, false, None).await.unwrap();
    let (request, request2, task, task2, question, project_a, project_b, mira) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );

    // Exact HostStatePayload + HostAskPayload shapes from HostWire.swift
    let incoming_item = json!({
        "id": request,
        "share": Uuid::new_v4(),
        "work": Uuid::new_v4(),
        "workTitle": "Rate limit CSV export",
        "project": project_a,
        "projectName": "acme-api",
        "askerId": mira,
        "askerName": "Mira",
        "mode": "auto",
        "note": null,
        "isOwn": false,
        "agent": null,
        "agentName": null,
        "changesVisible": true,
        "expiresAt": "2026-12-18T00:00:00Z"
    });
    let state = json!({
        "online": true,
        "teams": [{
            "share": incoming_item["share"],
            "live": true,
            "accepts": true,
            "acceptsOwn": true,
            "runningAgents": 1,
            "maxAgents": null,
            "planAgents": true,
            "awakeWithLidClosed": false,
            "asleep": false,
            "projects": [project_a],
            "problem": null,
            "problemMessage": null
        }],
        "incoming": [incoming_item],
        "tasks": [{
            "task": task,
            "request": request,
            "share": incoming_item["share"],
            "work": incoming_item["work"],
            "project": project_a,
            "projectName": "acme-api",
            "title": "Rate limit CSV export",
            "askerName": "Mira",
            "mode": "auto",
            "agent": null,
            "agentName": null,
            "state": "executing",
            "status": "applying",
            "attention": "permission",
            "isDraft": false,
            "files": 2,
            "added": 14,
            "removed": 3,
            "model": "claude-sonnet-5-5",
            "failureCode": null,
            "publishHoldup": "signed_out",
            "pullRequestUrl": null,
            "pullRequestNumber": null
        }],
        "questions": [{
            "question": question,
            "task": task,
            "work": incoming_item["work"],
            "agentName": null,
            "summary": "Run npm test",
            "reason": "Runs project tests."
        }],
        "publishHoldups": { task.to_string(): "signed_out" },
        "holdsWork": true,
        "isAnswering": false
    });
    let ask = json!({"request": incoming_item});

    h.notification("host.state".into(), state.clone());
    h.notification("host.ask".into(), ask.clone());
    h.notification("host.backendCall".into(), json!({}));

    // Partial host.persist updates merge into saved settings without discarding prior keys.
    h.notification(
        "host.persist".into(),
        json!({
            "policies": {
                project_a.to_string(): {
                    "acceptance": "people",
                    "people": [{"id": mira, "name": "Mira"}],
                    "agentLimit": null,
                    "maxAgents": 8,
                    "modes": ["alwaysAsk", "auto"]
                }
            },
            "started": { request.to_string(): task.to_string() },
            "isSharing": true
        }),
    );
    h.notification(
        "host.persist".into(),
        json!({
            "policies": {
                project_b.to_string(): {
                    "acceptance": "editors",
                    "people": [],
                    "agentLimit": 3,
                    "maxAgents": 3,
                    "modes": ["auto"]
                }
            },
            "started": { request2.to_string(): task2.to_string() }
        }),
    );
    // Malformed persist is ignored without corrupting stored settings.
    h.notification("host.persist".into(), json!({"started": [{"request": "bad"}]}));

    let stored = Projects::load(f.dir.join("settings.json")).host();
    assert_eq!(
        stored.started,
        [
            Started { request, task },
            Started {
                request: request2,
                task: task2
            }
        ]
    );
    assert_eq!(stored.policies[&project_a].acceptance, Acceptance::People);
    assert_eq!(stored.policies[&project_a].people[0].name, "Mira");
    assert_eq!(stored.policies[&project_b].acceptance, Acceptance::Editors);
    assert_eq!(stored.policies[&project_b].agent_limit, Some(3));
    assert_eq!(h.state()["state"], state);
    assert_eq!(*f.events.lock().unwrap(), [("host.state".into(), state), ("host.ask".into(), ask)]);

    // Validation boundaries matching SidecarEngine.swift
    assert!(h.decide(request, "unknown").await.is_err());
    assert!(h.decide(Uuid::new_v4(), "accept").await.is_err());
    assert!(h.task_action(task, "answer", None, None).await.is_err());
    assert!(h.task_action(task, "stop", Some(question), Some("deny")).await.is_err());
    assert!(h.task_action(task, "answer", Some(question), Some("alwaysAllow")).await.is_err());
    assert!(h.task_action(task, "answer", Some(question), Some("bad")).await.is_err());
    assert_eq!(f.sent.lock().unwrap().len(), 2);

    h.decide(request, "alwaysAllow").await.unwrap();
    assert_eq!(f.last()["method"], "host.requestDecide");
    h.task_action(task, "answer", Some(question), Some("deny")).await.unwrap();
    assert_eq!(
        f.last()["params"],
        json!({"task":task,"action":"answer","question":question,"answer":"deny"})
    );
    h.task_action(task, "stop", None, None).await.unwrap();
    assert_eq!(f.last()["method"], "host.taskAction");
    h.pass(true).await.unwrap();
    assert_eq!(f.last()["method"], "host.pass");
    let preflight = h.publish_preflight(task).await.unwrap();
    assert_eq!(f.last()["method"], "host.publishPreflight");
    assert_eq!(preflight["blocker"], "signed_out");

    // GitHub recovery launches fixed commands using preflight's host/protocol and rejects invalid inputs.
    assert!(h.github_recovery(task, "rm -rf /").await.is_err());
    assert!(h.github_recovery(Uuid::new_v4(), "signIn").await.is_err());
    h.github_recovery(task, "signIn").await.unwrap();
    h.github_recovery(task, "installCli").await.unwrap();
    assert_eq!(
        *f.recoveries.0.lock().unwrap(),
        [
            platform::GitHubRecovery::SignIn {
                host: "git.acme.test".into(),
                uses_ssh: true
            },
            platform::GitHubRecovery::InstallCli
        ]
    );
}

#[test]
fn local_recovery_only_launches_the_matching_action_for_a_fresh_blocker() {
    use crate::publish::recover;
    let f = Fixture::new(false);
    let ready = json!({"gitHubStatus":"ready"});
    let install = json!({"blocker":"github_cli_missing"});
    let sign_in = json!({"blocker":"signed_out","remoteHost":"git.acme.test","usesSSH":true});
    assert!(recover(&f.host, sign_in.clone(), "launch").is_err());
    assert_eq!(recover(&f.host, ready.clone(), "signIn").unwrap(), ready);
    assert_eq!(recover(&f.host, install.clone(), "signIn").unwrap(), install);
    assert_eq!(recover(&f.host, sign_in.clone(), "installCli").unwrap(), sign_in);
    // Another host's sign-in isn't gh's.
    for code in ["gitlab", "bitbucket", "azureDevOps"] {
        let other = json!({"blocker":"signed_out","remoteHost":"bitbucket.org","codeHost":code});
        assert_eq!(recover(&f.host, other.clone(), "signIn").unwrap(), other);
    }
    assert!(f.recoveries.0.lock().unwrap().is_empty());
    recover(&f.host, install, "installCli").unwrap();
    recover(&f.host, sign_in, "signIn").unwrap();
    assert_eq!(
        *f.recoveries.0.lock().unwrap(),
        [
            platform::GitHubRecovery::InstallCli,
            platform::GitHubRecovery::SignIn {
                host: "git.acme.test".into(),
                uses_ssh: true
            },
        ]
    );
}

#[test]
fn device_check_only_blocks_a_different_live_device_on_this_computer() {
    let device = Uuid::new_v4();
    let other = Uuid::new_v4();
    let devices = json!({
        "devices": [
            {"device": device, "computerName": "one", "name": "one", "sharing": true, "spaces": [{"live": true}]},
            {"device": other, "computerName": "two", "name": "two", "sharing": false, "spaces": [{"live": false}]}
        ]
    });
    assert!(!another_device(&devices, "one", device));
    assert!(!another_device(&devices, "two", device));
    assert!(another_device(&devices, "one", other));
}

#[tokio::test]
async fn cloud_moves_require_capability_and_known_task_and_confirm_only_a_run() {
    let source = Uuid::new_v4();
    let task = Uuid::new_v4();
    let run = Uuid::new_v4();
    let live = json!({"tasks":[{"task":task,"run":source}]});
    let f = Fixture::new(false);
    let host = &f.host;
    f.connect(true, "").await;
    host.notification("host.state".into(), live.clone());
    assert_eq!(host.state()["moveSupported"], false);
    assert_eq!(
        host.move_to_cloud(task, source, false, 1).await.unwrap_err().reason,
        "protocolMismatch"
    );

    f.connect_with_move(true, "", Some(json!({"result":{"run":run,"unexpected":"discard"}})))
        .await;
    assert_eq!(host.state()["moveSupported"], true);
    host.notification("host.state".into(), live);
    assert_eq!(
        host.move_to_cloud(task, Uuid::new_v4(), false, 1).await.unwrap_err().reason,
        "invalidInput"
    );
    for (id, cap) in [(Uuid::new_v4(), 1), (task, 0), (task, 1_000_000_001)] {
        assert_eq!(host.move_to_cloud(id, source, false, cap).await.unwrap_err().reason, "invalidInput");
    }
    assert_eq!(f.last()["method"], "host.configure");
    for (include, cap) in [(false, 1), (true, 1_000_000_000)] {
        assert_eq!(host.move_to_cloud(task, source, include, cap).await.unwrap(), json!({"run":run}));
        assert_eq!(f.last()["method"], "host.move");
        assert_eq!(
            f.last()["params"],
            json!({"task":task,"sourceRun":source,"includeConversation":include,"capMilli":cap})
        );
    }
    host.notification("host.state".into(), json!({"tasks":[]}));
    assert_eq!(host.move_to_cloud(task, source, false, 1).await.unwrap_err().reason, "invalidInput");
    host.disconnected();
    assert_eq!(host.state()["moveSupported"], false);
}

#[tokio::test]
async fn a_refusal_exposes_only_its_code_and_malformed_success_is_unconfirmed() {
    for (response, expected) in [
        (
            json!({"error":{"message":"discard","data":{"reason":"cloud_unavailable"}}}),
            "cloud_unavailable",
        ),
        (
            json!({"error":{"message":"discard","data":{"reason":"do not display"}}}),
            "moveFailed",
        ),
        (json!({"result":{"run":Uuid::nil()}}), "moveUnconfirmed"),
        (json!({"result":{}}), "moveUnconfirmed"),
    ] {
        let f = Fixture::new(false);
        f.connect_with_move(true, "", Some(response)).await;
        let source = Uuid::new_v4();
        let task = Uuid::new_v4();
        f.host
            .notification("host.state".into(), json!({"tasks":[{"task":task,"run":source}]}));
        let failure = f.host.move_to_cloud(task, source, false, 2).await.unwrap_err();
        assert_eq!(failure.reason, expected);
        assert!(!failure.message.contains("discard"));
    }
}

#[tokio::test]
async fn sleep_offers_a_move_once_without_starting_one() {
    let f = Fixture::new(false);
    f.connect_with_move(true, "", Some(json!({}))).await;
    f.host.power(true).await;
    f.host.power(false).await;
    assert_eq!(*f.events.lock().unwrap(), vec![("host.willSleep".into(), json!({}))]);
    assert!(f.sent.lock().unwrap().iter().all(|request| request["method"] != "host.move"));
}

#[tokio::test]
async fn sleep_bypasses_config_changes_and_wake_forces_a_pass() {
    let f = Fixture::new(false);
    f.connect(true, "").await;
    let _busy = f.host.changes.lock().await;
    tokio::time::timeout(Duration::from_secs(3), f.host.power(true)).await.unwrap();
    assert!(f.events.lock().unwrap().is_empty());
    assert_eq!(f.last()["method"], "host.sleep");
    assert_eq!(f.last()["params"], json!({"sleeping":true}));
    f.host.power(false).await;
    assert_eq!(f.sent.lock().unwrap()[2]["params"], json!({"sleeping":false}));
    assert_eq!(f.last()["method"], "host.pass");
    assert_eq!(f.last()["params"], json!({"force":true}));
}

#[tokio::test]
async fn shutdown_goes_out_with_the_drain_and_both_are_bounded() {
    for stall in ["", "host.configure", "shutdown"] {
        let f = Fixture::new(false);
        let connection = f.connect(true, stall).await;
        f.host.set_sharing(true, false, None).await.unwrap();
        let device = f.host.projects.host().device;
        let start = std::time::Instant::now();
        let shutdown = crate::engine::shutdown_connection(&connection, Some(&f.host), Duration::from_millis(400));
        let sent = f.sent.clone();
        let watch = async {
            // A drain that never answers doesn't hold shutdown back: both are sent within a moment.
            while !sent.lock().unwrap().iter().any(|r| r["method"] == "shutdown") {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            start.elapsed()
        };
        let (_, sent_after) = tokio::join!(shutdown, watch);
        assert!(sent_after < Duration::from_millis(100), "{stall}: shutdown waited {sent_after:?}");
        assert!(start.elapsed() < Duration::from_millis(800));
        let sent = f.sent.lock().unwrap();
        assert_eq!(sent[2]["method"], "host.configure");
        assert_eq!(sent[2]["params"], json!({"enabled":false,"device":device}));
        assert_eq!(sent[3]["method"], "shutdown");
        assert!(f.host.projects.host().is_sharing);
        assert!(f.host.connection().is_err());
    }
}

#[tokio::test]
async fn legacy_engine_only_sees_shutdown() {
    let f = Fixture::new(false);
    let connection = f.connect(false, "").await;
    f.host.power(true).await;
    crate::engine::shutdown_connection(&connection, Some(&f.host), Duration::from_millis(200)).await;
    assert_eq!(f.sent.lock().unwrap().len(), 1);
    assert_eq!(f.last()["method"], "shutdown");
}

#[tokio::test]
async fn rejected_enable_drains_before_releasing_the_lock_and_expiry_clears_the_user() {
    let f = Fixture::new(false);
    f.connect(true, "rejectEnable").await;
    let h = &f.host;
    let device = h.projects.host().device;
    assert_eq!(h.set_sharing(true, false, None).await.unwrap_err().reason, "hostUnavailable");
    assert_eq!(f.last()["params"], json!({"enabled":false,"device":device}));
    assert!(!h.projects.host().is_sharing);
    assert!(platform::acquire(&h.lock_path, Uuid::new_v4()).is_ok());
    h.disconnected();
    f.connect(true, "").await;
    h.set_sharing(true, false, None).await.unwrap();
    h.session_ended().await;
    assert_eq!(f.last()["params"]["enabled"], false);
    assert_eq!(f.last()["params"]["userId"], Value::Null);
    assert_eq!(h.set_sharing(true, false, None).await.unwrap_err().reason, "signedOut");
    assert!(platform::acquire(&h.lock_path, Uuid::new_v4()).is_ok());
}

/// Signing in stops hosting for the account signed in now before the new session is adopted; the new account's
/// hosting starts only after it. A sign-in that fails brings the old account's hosting back.
#[tokio::test]
async fn a_sign_in_stops_the_old_accounts_hosting_before_adopting_the_new_session() {
    use crate::auth::AccountSummary;
    let f = Fixture::new(false);
    f.connect(true, "").await;
    let h = &f.host;
    let old = h.user().unwrap();
    h.set_sharing(true, false, None).await.unwrap();
    assert_eq!(f.last()["params"]["enabled"], true);
    let presence = crate::presence::Presence::default();
    let new = Uuid::new_v4();
    let seen_at_adoption = Arc::new(Mutex::new(Value::Null));
    let seen = seen_at_adoption.clone();
    let last = || f.last();
    let summary = crate::commands::change_account(h, &presence, || {
        *seen.lock().unwrap() = last()["params"].clone();
        let user = h.user();
        async move {
            assert_eq!(user, None, "no hosting account while the new session is adopted");
            Ok(AccountSummary {
                signed_in: true,
                user_id: Some(new.to_string()),
                email: None,
            })
        }
    })
    .await
    .unwrap();
    assert_eq!(summary.user_id, Some(new.to_string()));
    let at_adoption = seen_at_adoption.lock().unwrap().clone();
    assert_eq!(at_adoption["enabled"], false);
    assert_eq!(at_adoption["userId"], Value::Null);
    assert_eq!(h.user(), Some(new));
    assert_eq!(f.last()["params"]["userId"], json!(new));
    assert_eq!(
        f.last()["params"]["enabled"],
        false,
        "the new account doesn't inherit the old one's hosting"
    );

    // A failed sign-in while the old account is still signed in gives its hosting back.
    h.account_changed(Some(old)).await;
    assert_eq!(f.last()["params"]["enabled"], true);
    let error = crate::commands::change_account(h, &presence, || async {
        Err(Failure::new(
            "invalidCredentials",
            "That email and password don't match an account.",
        ))
    })
    .await
    .unwrap_err();
    assert_eq!(error.reason, "invalidCredentials");
    assert_eq!(h.user(), Some(old));
    assert_eq!(f.last()["params"]["enabled"], true);
}

/// What the hosting confirmations read: sharing and the saved policy only for the account signed in now, and a team's
/// words only as the engine reported them.
#[tokio::test]
async fn confirmations_read_only_the_signed_in_accounts_hosting_and_the_engines_words() {
    let f = Fixture::new(false);
    f.connect(true, "").await;
    let h = &f.host;
    let team = Uuid::new_v4();
    assert!(!h.is_sharing());
    assert!(h.stored_policy(team).is_none());
    h.set_sharing(true, false, None).await.unwrap();
    h.set_policy(team, json!({"acceptance":"editors","people":[],"modes":["auto"]}))
        .await
        .unwrap();
    assert!(h.is_sharing());
    assert_eq!(h.stored_policy(team).unwrap().acceptance, Acceptance::Editors);
    let request = Uuid::new_v4();
    h.notification(
        "host.state".into(),
        json!({
            "teams": [{"share": team, "title": "Acme"}],
            "incoming": [{"request": {"id": request, "askerName": "Jun", "projectName": "acme-web", "mode": "bypassPermissions"}}],
        }),
    );
    assert_eq!(h.team_title(team).as_deref(), Some("Acme"));
    assert!(h.team_title(Uuid::new_v4()).is_none());
    let user = h.user();
    h.account_changed(Some(Uuid::new_v4())).await;
    assert!(!h.is_sharing(), "another account doesn't see this one's hosting");
    assert!(h.stored_policy(team).is_none());
    h.account_changed(user).await;
    assert!(h.is_sharing());
}

/// Google sign-in adopts its session through `change_account`: the old account's hosting has stopped when the new
/// session is stored, and a session that can't be stored gives it back.
#[tokio::test]
async fn a_google_sign_in_stops_the_old_accounts_hosting_before_adoption_and_restores_it_on_failure() {
    use crate::auth::{Account, StoredSession, Vault};
    use crate::google::{redirect_uri, sign_in, Flow, GoogleFlows};
    use crate::testing::http_server_with;
    use tokio::io::AsyncReadExt;

    /// Records which account hosting was for when the session was stored, or refuses to store it.
    struct Watching(Arc<Host>, Arc<Mutex<Vec<Option<Uuid>>>>, bool);
    impl Vault for Watching {
        fn load(&self) -> Result<Option<StoredSession>, crate::auth::AuthError> {
            Ok(None)
        }
        fn save(&self, _: &StoredSession) -> Result<(), crate::auth::AuthError> {
            self.1.lock().unwrap().push(self.0.user());
            if self.2 {
                Err(crate::auth::AuthError::Storage)
            } else {
                Ok(())
            }
        }
        fn clear(&self) -> Result<(), crate::auth::AuthError> {
            Ok(())
        }
    }

    let new = Uuid::new_v4();
    let server = http_server_with(move |_| {
        Reply::json(
            200,
            json!({ "access_token": "a", "refresh_token": "r", "expires_in": 3600, "user": { "id": new.to_string() } }),
        )
    })
    .await;
    let backend = Backend::validated(&server.url, "sb_publishable_test").unwrap();
    for failing in [false, true] {
        let f = Fixture::new(false);
        f.connect(true, "").await;
        let h = f.host.clone();
        let old = h.user().unwrap();
        h.set_sharing(true, false, None).await.unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let account = Account::new(
            AuthClient::new(reqwest::Client::new(), backend.clone()),
            Box::new(Watching(h.clone(), seen.clone(), failing)),
        );
        let presence = crate::presence::Presence::default();
        let flows = GoogleFlows::default();
        let (opened, link) = tokio::sync::oneshot::channel::<String>();
        let flow = Flow {
            flows: &flows,
            backend: &backend,
            ports: &[0],
            deadline: std::time::Duration::from_secs(30),
        };
        let browser = async {
            let link = url::Url::parse(&link.await.unwrap()).unwrap();
            let redirect = link.query_pairs().find(|(k, _)| k == "redirect_to").unwrap().1.into_owned();
            let port = url::Url::parse(&redirect).unwrap().port().unwrap();
            assert_eq!(redirect, redirect_uri(port));
            let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let request = format!("GET /auth/callback?code=c0de HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut page = String::new();
            let _ = stream.read_to_string(&mut page).await;
            page
        };
        let signing_in = sign_in(
            &flow,
            |link: String| async move {
                opened.send(link).unwrap();
                true
            },
            &account,
            &h,
            &presence,
        );
        let (result, page) = tokio::join!(signing_in, browser);
        assert_eq!(*seen.lock().unwrap(), vec![None], "no hosting account while the session is stored");
        if failing {
            assert_eq!(result.unwrap_err().reason, "storage");
            assert!(page.contains("couldn't finish signing in"));
            assert_eq!(h.user(), Some(old));
            assert_eq!(f.last()["params"]["enabled"], true, "the old account's hosting is back");
        } else {
            assert_eq!(result.unwrap().user_id, Some(new.to_string()));
            assert!(page.contains("You're signed in."));
            assert_eq!(h.user(), Some(new));
            assert_eq!(f.last()["params"]["enabled"], false, "the new account doesn't inherit hosting");
        }
    }
}

/// A sign-up Auth answers with a session (confirmations off) is adopted as a sign-in is: through `change_account`,
/// after the old account's hosting stopped. One Auth answers with no session (confirmations on): nothing changes.
#[tokio::test]
async fn a_new_account_with_a_session_is_adopted_through_change_account_and_one_to_confirm_changes_nothing() {
    use crate::auth::{Account, AccountCreated, StoredSession, Vault};
    use crate::testing::http_server_with;

    struct Watching(Arc<Host>, Arc<Mutex<Vec<Option<Uuid>>>>);
    impl Vault for Watching {
        fn load(&self) -> Result<Option<StoredSession>, crate::auth::AuthError> {
            Ok(None)
        }
        fn save(&self, _: &StoredSession) -> Result<(), crate::auth::AuthError> {
            self.1.lock().unwrap().push(self.0.user());
            Ok(())
        }
        fn clear(&self) -> Result<(), crate::auth::AuthError> {
            Ok(())
        }
    }

    let new = Uuid::new_v4();
    for confirm in [false, true] {
        let server = http_server_with(move |_| {
            if confirm {
                Reply::json(200, json!({ "id": new.to_string(), "email": "new@example.test", "identities": [] }))
            } else {
                Reply::json(
                    200,
                    json!({ "access_token": "a", "refresh_token": "r", "expires_in": 3600, "user": { "id": new.to_string() } }),
                )
            }
        })
        .await;
        let backend = Backend::validated(&server.url, "sb_publishable_test").unwrap();
        let f = Fixture::new(false);
        f.connect(true, "").await;
        let h = f.host.clone();
        let old = h.user().unwrap();
        h.set_sharing(true, false, None).await.unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let account = Account::new(
            AuthClient::new(reqwest::Client::new(), backend),
            Box::new(Watching(h.clone(), seen.clone())),
        );
        let presence = crate::presence::Presence::default();
        let outcome = crate::commands::create_account(&account, &h, &presence, "new@example.test", "correct horse")
            .await
            .unwrap();
        if confirm {
            assert_eq!(outcome, AccountCreated::ConfirmEmail);
            assert!(seen.lock().unwrap().is_empty(), "nothing stored");
            assert_eq!(h.user(), Some(old), "the signed-in account keeps hosting");
            assert!(h.is_sharing());
        } else {
            let AccountCreated::SignedIn { account: summary } = outcome else {
                panic!("expected a session")
            };
            assert_eq!(summary.user_id, Some(new.to_string()));
            assert_eq!(*seen.lock().unwrap(), vec![None], "no hosting account while the session is stored");
            assert_eq!(h.user(), Some(new));
            assert_eq!(f.last()["params"]["enabled"], false, "the new account doesn't inherit hosting");
        }
    }
}

#[tokio::test]
async fn hosted_runs_that_havent_ended_hold_an_automatic_engine_restart() {
    let f = Fixture::new(false);
    assert!(!f.host.has_run_in_progress());
    f.connect(true, "").await;
    let task = Uuid::new_v4();
    f.host
        .notification("host.state".into(), json!({"tasks":[{"task":task,"state":"executing"}]}));
    assert!(f.host.has_run_in_progress());
    f.host
        .notification("host.state".into(), json!({"tasks":[{"task":task,"state":"readyForReview"}]}));
    assert!(!f.host.has_run_in_progress());
    f.host
        .notification("host.state".into(), json!({"tasks":[{"task":task,"state":"executing"}]}));
    f.host.disconnected();
    assert!(!f.host.has_run_in_progress(), "no engine, no run");
}

/// An engine whose reaper is lost restarts by itself with nothing running: hosting is drained before (as quit does
/// it) and configured again for the new engine, with the person's preference unchanged.
#[cfg(unix)]
#[tokio::test]
async fn an_engine_restart_drains_hosting_first_and_brings_it_back_after() {
    let fake = crate::engine::fake::FakeEngine::new(&["lost", "running"], r#"["hostV1"]"#);
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&dir).unwrap();
    let user = Uuid::new_v4();
    let projects = Arc::new(Projects::load(dir.join("settings.json")));
    projects
        .update_host(|h| {
            h.owner = Some(user);
            h.is_sharing = true;
        })
        .unwrap();
    let host = Arc::new(Host::new(projects.clone(), Arc::new(|_, _| {}), dir.join("host.lock"), None, Some(user)).with_isolated_bridge());
    let engine = crate::engine::Engine::start(fake.config(), Arc::new(|_, _| {}), Arc::new(|_| {}), None, Some(host.clone()));
    crate::engine::fake::wait_until(|| fake.starts() == 2 && fake.log().iter().any(|line| line == "2 host.configure on")).await;
    let log = fake.log();
    let position = |line: &str| log.iter().position(|l| l == line).unwrap_or_else(|| panic!("{line} in {log:?}"));
    assert!(position("1 host.configure on") < position("1 host.configure off"));
    assert!(position("1 host.configure off") < position("1 shutdown -"));
    assert!(position("1 shutdown -") < position("2 hello -"));
    assert!(projects.host().is_sharing, "the person's preference stays");
    assert!(host.state()["isSharing"] == true && host.state()["supported"] == true);
    engine.shutdown().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// A Windows engine says no `hostV1` or `moveV1`: turning hosting on and moving a lane are refused with the fixed
/// sentences before anything is configured, locked or asked, and nothing reaches the engine.
#[tokio::test]
async fn windows_refuses_hosting_and_moves_with_fixed_words_before_anything_is_tried() {
    let f = Fixture::on(false, true);
    let h = &f.host;
    // Before any hello nothing is known yet: the old answer.
    assert!(h.refuse_withheld(crate::features::Feature::Hosting).is_ok());
    f.connect(false, "").await;
    let refused = h.set_sharing(true, false, None).await.unwrap_err();
    assert_eq!(
        (refused.reason.as_str(), refused.message.as_str()),
        ("notOnWindows", "Hosting isn't available on Windows yet.")
    );
    let refused = h.move_to_cloud(Uuid::new_v4(), Uuid::new_v4(), false, 1).await.unwrap_err();
    assert_eq!(
        (refused.reason.as_str(), refused.message.as_str()),
        ("notOnWindows", "Moving an agent to the cloud isn't available on Windows yet.")
    );
    assert!(f.sent.lock().unwrap().is_empty());
    assert!(!h.projects.host().is_sharing);
    assert!(platform::acquire(&h.lock_path, Uuid::new_v4()).is_ok());
    assert_eq!(h.state()["supported"], false);
    // Turning it off is never refused, and the answer survives the engine stopping.
    h.set_sharing(false, false, None).await.unwrap();
    h.disconnected();
    assert_eq!(h.set_sharing(true, false, None).await.unwrap_err().reason, "notOnWindows");

    // The same engine elsewhere is an older engine: the old words.
    let f = Fixture::on(false, false);
    f.connect(false, "").await;
    assert_eq!(f.host.set_sharing(true, false, None).await.unwrap_err().reason, "hostUnavailable");
}

#[tokio::test]
async fn the_team_is_told_the_mac_is_awake_with_its_lid_closed_only_while_hosting_and_only_when_it_changes() {
    let f = Fixture::new(false);
    let h = &f.host;
    f.connect(true, "").await;
    let before = f.sent.lock().unwrap().len();
    h.set_awake_with_lid_closed(true).await;
    assert_eq!(f.sent.lock().unwrap().len(), before, "not hosting: nothing is configured");
    h.set_sharing(true, false, None).await.unwrap();
    assert_eq!(f.last()["params"]["awakeWithLidClosed"], true);
    h.set_awake_with_lid_closed(false).await;
    assert_eq!(f.last()["method"], "host.configure");
    assert_eq!(f.last()["params"]["awakeWithLidClosed"], false);
    let count = f.sent.lock().unwrap().len();
    h.set_awake_with_lid_closed(false).await;
    assert_eq!(f.sent.lock().unwrap().len(), count);
}

#[tokio::test]
async fn final_message_reads_only_a_listed_run_from_a_capable_engine_and_bounds_the_text() {
    let f = Fixture::new(false);
    let h = &f.host;
    let (task, run, other) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let state = json!({"tasks": [{"task": task, "run": run, "state": "readyForReview"}, {"task": other, "state": "executing"}]});

    // An engine without hostFinalMessageV1 is never asked: there's no final message.
    f.connect(true, "").await;
    h.notification("host.state".into(), state.clone());
    let sent = f.sent.lock().unwrap().len();
    assert_eq!(h.final_message(task, run).await.unwrap_err().reason, "messageUnavailable");
    assert_eq!(f.sent.lock().unwrap().len(), sent);

    f.caps.lock().unwrap().push("hostFinalMessageV1");
    f.connect(true, "").await;
    h.notification("host.state".into(), state);
    // Only the run the engine's own state lists for that task.
    for (t, r) in [(task, other), (other, run), (task, Uuid::nil()), (Uuid::new_v4(), run)] {
        assert_eq!(h.final_message(t, r).await.unwrap_err().reason, "invalidInput");
    }
    let sent = f.sent.lock().unwrap().len();
    let reply = h.final_message(task, run).await.unwrap();
    assert_eq!(f.sent.lock().unwrap().len(), sent + 1);
    assert_eq!(f.last()["method"], "host.finalMessage");
    assert_eq!(f.last()["params"], json!({"task": task, "run": run}));
    let text = reply["text"].as_str().unwrap();
    assert!(text.starts_with("Should I **include** the docs?"));
    assert_eq!(text.chars().count(), 4000);
    assert_eq!(reply.as_object().unwrap().len(), 1);
}

#[tokio::test]
async fn result_actions_require_their_own_capability_and_the_exact_listed_pair() {
    let (task, run, other) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    for (action, cap, flag, method, reply) in [
        (
            ResultAction::Share,
            "hostShareReviewV1",
            "shareReviewSupported",
            "host.shareReview",
            json!({"board": task, "version": other}),
        ),
        (
            ResultAction::Continue,
            "hostContinueWithGuidanceV1",
            "continueWithGuidanceSupported",
            "host.continueWithGuidance",
            json!({"run": other, "attempt": 2}),
        ),
    ] {
        let f = Fixture::new(false);
        let h = &f.host;
        f.caps.lock().unwrap().push(cap);
        let state = json!({"tasks":[{"task":task, "run":run}, {"task":other}]});
        for (body, expected) in [
            (json!({"result": reply}), Ok(reply.clone())),
            (json!({"result": {"run":run, "attempt":0}}), Err("hostResultFailed")),
            (
                json!({"error":{"code":-32000,"message":"private","data":{"reason":"operation_conflict"}}}),
                Err("operation_conflict"),
            ),
            (
                json!({"error":{"code":-32000,"message":"private","data":{"reason":"private"}}}),
                Err("hostResultFailed"),
            ),
        ] {
            f.connect_with_move(true, "", Some(body)).await;
            h.notification("host.state".into(), state.clone());
            assert_eq!(h.state()[flag], true);
            let sent = f.sent.lock().unwrap().len();
            let absent = if cap == "hostShareReviewV1" {
                ResultAction::Continue
            } else {
                ResultAction::Share
            };
            assert!(h.result_action(absent, task, run).await.is_err());
            for (t, r) in [(task, other), (other, run), (task, Uuid::nil())] {
                assert_eq!(h.result_action(action, t, r).await.unwrap_err().reason, "invalidInput");
            }
            assert_eq!(f.sent.lock().unwrap().len(), sent);
            let result = h.result_action(action, task, run).await;
            assert_eq!(f.last()["method"], method);
            assert_eq!(f.last()["params"], json!({"task":task,"run":run}));
            match expected {
                Ok(value) => assert_eq!(result.unwrap(), value),
                Err(reason) => {
                    let err = result.unwrap_err();
                    assert_eq!(err.reason, reason);
                    assert!(!err.message.contains("private"));
                }
            }
            h.disconnected();
            assert_eq!(h.state()[flag], false);
        }
    }
}

#[test]
fn a_policy_names_a_hosted_agent_and_a_model_only_with_one() {
    let policy = |change: Value| {
        let mut wire = json!({"acceptance":"editors","people":[],"modes":["auto"],"agentLimit":null});
        wire.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        parse_policy(wire)
    };
    let chosen = policy(json!({"agent":"codex","model":"gpt-6.3-astra"})).unwrap();
    let wire = serde_json::to_value(&chosen).unwrap();
    assert_eq!((&wire["agent"], &wire["model"]), (&json!("codex"), &json!("gpt-6.3-astra")));
    assert_eq!(serde_json::from_value::<HostPolicy>(wire).unwrap(), chosen);
    let none = serde_json::to_value(policy(json!({"model":""})).unwrap()).unwrap();
    assert!(none.get("agent").is_none() && none.get("model").is_none());
    for refused in [
        json!({"agent":"cursor"}),
        json!({"model":"gpt-6.3-astra"}),
        json!({"agent":"codex","model":"a\nb"}),
        json!({"agent":"codex","model":"x".repeat(201)}),
    ] {
        assert!(policy(refused.clone()).is_err(), "{refused}");
    }
}
