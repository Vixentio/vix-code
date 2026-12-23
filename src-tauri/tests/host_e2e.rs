//! End-to-end host mode check against a throwaway local Supabase stack (`scripts/host-e2e.sh` starts one on 5868x,
//! builds `vixentio-sidecar`, `vixentio-agent-guard` and `fake-claude`, creates two `@example.test` accounts in one
//! team, and tears everything down afterwards).
//!
//! Skipped unless `VIXCODE_HOST_E2E_THROWAWAY=1` is set by `scripts/host-e2e.sh`; refuses anything except a 586xx
//! loopback stack.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use uuid::Uuid;

use vix_code_lib::auth::{Account, AuthClient, MemoryVault};
use vix_code_lib::backend;
use vix_code_lib::config::Backend;
use vix_code_lib::engine::{Engine, EngineConfig};
use vix_code_lib::failure::Failure;
use vix_code_lib::host::Host;
use vix_code_lib::projects::Projects;
use vix_code_lib::rpc::RequestHandler;

async fn sharing_post(http: &reqwest::Client, functions_url: &str, token: &str, body: Value) -> Value {
    let mut payload = body;
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("protocol".into(), json!(1));
    }
    let response = http
        .post(functions_url)
        .bearer_auth(token)
        .timeout(Duration::from_secs(15))
        .json(&payload)
        .send()
        .await
        .expect("sharing request failed");
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    assert!(status.is_success(), "sharing action failed ({status}): {text}");
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

async fn wait_for<F>(label: &str, limit: Duration, mut check: F)
where
    F: FnMut() -> bool,
{
    let deadline = Instant::now() + limit;
    loop {
        if check() {
            return;
        }
        assert!(Instant::now() < deadline, "timed out waiting for: {label}");
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

#[tokio::test]
async fn hosts_editor_request_with_steering_until_ready_for_review_and_closes() {
    if std::env::var("VIXCODE_HOST_E2E_THROWAWAY").as_deref() != Ok("1") {
        return;
    }
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("missing env {name}"));
    let url = env("VIXCODE_E2E_URL");
    let key = env("VIXCODE_E2E_KEY");
    let functions = env("VIXCODE_E2E_FUNCTIONS");
    let owner_email = env("VIXCODE_E2E_OWNER_EMAIL");
    let owner_password = env("VIXCODE_E2E_OWNER_PASSWORD");
    let editor_email = env("VIXCODE_E2E_EDITOR_EMAIL");
    let editor_password = env("VIXCODE_E2E_EDITOR_PASSWORD");
    let share: Uuid = env("VIXCODE_E2E_SHARE").parse().unwrap();
    let project_id: Uuid = env("VIXCODE_E2E_PROJECT").parse().unwrap();
    let repo_dir = PathBuf::from(env("VIXCODE_E2E_REPO"));
    let work_dir = PathBuf::from(env("VIXCODE_E2E_WORK"));
    let sidecar = PathBuf::from(env("VIXCODE_E2E_SIDECAR"));
    let guard = PathBuf::from(env("VIXCODE_E2E_GUARD"));
    let fake_claude = PathBuf::from(env("VIXCODE_E2E_FAKE_CLAUDE"));

    assert!(
        url.starts_with("http://127.0.0.1:586") || url.starts_with("http://localhost:586"),
        "refusing: only a throwaway 586xx loopback stack is allowed ({url})"
    );
    assert!(
        functions.starts_with("http://127.0.0.1:") || functions.starts_with("http://localhost:"),
        "refusing: functions URL must be loopback ({functions})"
    );

    let backend = Backend::validated(&url, &key).unwrap().with_local_functions(&functions).unwrap();
    let http = reqwest::Client::new();

    // 1. Sign in owner (host) and editor (asker) on the throwaway stack.
    let owner_account = Arc::new(Account::new(
        AuthClient::new(http.clone(), backend.clone()),
        Box::new(MemoryVault::default()),
    ));
    let owner_summary = owner_account
        .sign_in_with_password(&owner_email, &owner_password)
        .await
        .expect("owner sign in");
    let owner_id: Uuid = owner_summary.user_id.as_deref().unwrap().parse().unwrap();

    let editor_account = Arc::new(Account::new(
        AuthClient::new(http.clone(), backend.clone()),
        Box::new(MemoryVault::default()),
    ));
    editor_account
        .sign_in_with_password(&editor_email, &editor_password)
        .await
        .expect("editor sign in");
    let editor_token = editor_account.access_token().await.unwrap();
    let owner_token = owner_account.access_token().await.unwrap();

    // 2. Write the fake-claude script: edits index.html in the agent's copy, then reads one steering message.
    let script_path = work_dir.join("fake-claude-script.json");
    let input_path = work_dir.join("fake-claude-input.txt");
    let script = json!({
        "runs": [{
            "steps": [
                {
                    "tool": "Edit",
                    "input": { "file_path": "index.html" },
                    "effect": { "write": { "index.html": "<h1>Hosted and steered</h1>\n" } }
                },
                {
                    "readInput": true,
                    "text": "Applied team steering guidance."
                }
            ],
            "resultText": "Ready for review."
        }]
    });
    std::fs::write(&script_path, script.to_string()).unwrap();

    // 3. Register the scratch repo in Projects, wire Host + Engine + reverse RPC exactly like lib.rs.
    let projects = Arc::new(Projects::load(work_dir.join("settings.json")));
    projects.add(&repo_dir).await.expect("add scratch repo");

    let notifications: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let notif_log = notifications.clone();
    let emit: vix_code_lib::rpc::NotificationSink = Arc::new(move |method, params| {
        notif_log.lock().unwrap().push((method, params));
    });

    let host = Arc::new(
        Host::new(
            projects.clone(),
            emit.clone(),
            work_dir.join("host.lock"),
            Some((http.clone(), backend.clone(), owner_account.clone())),
            Some(owner_id),
        )
        .with_isolated_bridge(),
    );

    let req_http = http.clone();
    let req_backend = backend.clone();
    let req_account = owner_account.clone();
    let req_host = Arc::downgrade(&host);
    let host_requests: RequestHandler = Arc::new(move |method, params| {
        let http = req_http.clone();
        let backend = req_backend.clone();
        let account = req_account.clone();
        let fence = req_host.upgrade().and_then(|host| host.user());
        Box::pin(async move {
            if method == "host.backendCall" {
                backend::handle_host_backend_call(&http, Some(&backend), Some(account.as_ref()), fence, params).await
            } else {
                Err(Failure::new("methodNotFound", "Unknown method."))
            }
        })
    });

    let engine_config = EngineConfig {
        executable: sidecar,
        guard,
        data: work_dir.join("engine-data"),
        claude: Some(fake_claude),
        agent_environment: vec![
            format!("FAKE_CLAUDE_SCRIPT={}", script_path.display()),
            format!("FAKE_CLAUDE_INPUT={}", input_path.display()),
        ],
        gh: None,
        git_environment: Vec::new(),
    };
    let engine = Engine::start(engine_config, emit, Arc::new(|_| {}), Some(host_requests), Some(host.clone()));

    // Wait for engine to connect and advertise hostV1.
    wait_for("engine hostV1 connected", Duration::from_secs(20), || {
        host.state()["supported"] == true
    })
    .await;

    // 4. Enable hosting and verify the host lease opens on the server.
    host.set_sharing(true, false, None).await.expect("enable hosting");
    wait_for("host lease online", Duration::from_secs(25), || {
        host.state()["state"]["online"] == true
    })
    .await;
    let device: Uuid = host.state()["device"].as_str().unwrap().parse().unwrap();

    let devices = sharing_post(&http, &functions, &owner_token, json!({ "action": "devicesList" })).await;
    let is_live = |answer: &Value| {
        answer["devices"].as_array().is_some_and(|list| {
            list.iter().any(|d| {
                let id = d.get("device").or_else(|| d.get("id")).and_then(Value::as_str);
                let live = d["spaces"]
                    .as_array()
                    .is_some_and(|spaces| spaces.iter().any(|s| s["live"] == true));
                id.and_then(|s| Uuid::parse_str(s).ok()) == Some(device) && live
            })
        })
    };
    assert!(is_live(&devices), "device lease not online on server: {devices}");

    // 5. Editor creates a work item and asks the owner's Mac to run it.
    let work_id = Uuid::new_v4();
    let work_created = sharing_post(
        &http,
        &functions,
        &editor_token,
        json!({
            "action": "workCreate",
            "operation": Uuid::new_v4(),
            "work": work_id,
            "share": share,
            "project": project_id,
            "schema": 1,
            "title": "Update landing heading",
            "brief": "Update index.html heading and follow any team steering.",
            "state": "ready"
        }),
    )
    .await;
    let work_revision = work_created["work"]["revision"].as_i64().unwrap_or(1);

    let request_id = Uuid::new_v4();
    sharing_post(
        &http,
        &functions,
        &editor_token,
        json!({
            "action": "runRequestCreate",
            "request": request_id,
            "work": work_id,
            "host": owner_id,
            "device": device,
            "mode": "auto"
        }),
    )
    .await;

    // Trigger pickup and verify both host.state incoming and host.ask notification arrive.
    host.pass(true).await.expect("host.pass");
    wait_for("incoming ask received", Duration::from_secs(20), || {
        host.state()["state"]["incoming"]
            .as_array()
            .is_some_and(|items| items.iter().any(|r| r["id"] == request_id.to_string()))
    })
    .await;
    wait_for("host.ask notification received", Duration::from_secs(15), || {
        notifications
            .lock()
            .unwrap()
            .iter()
            .any(|(m, p)| m == "host.ask" && p["request"]["id"] == request_id.to_string())
    })
    .await;

    // 6. Owner accepts the request; verify the run starts and is reported to the server.
    host.decide(request_id, "accept").await.expect("accept request");
    wait_for("hosted task running", Duration::from_secs(30), || {
        host.state()["state"]["tasks"]
            .as_array()
            .is_some_and(|tasks| tasks.iter().any(|t| t["request"] == request_id.to_string()))
    })
    .await;

    // Wait for RunPublisher to report the live run on the server.
    let mut reported_run = false;
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        let snap = sharing_post(
            &http,
            &functions,
            &editor_token,
            json!({ "action": "runSnapshot", "work": work_id }),
        )
        .await;
        if snap["runs"].as_array().is_some_and(|runs| !runs.is_empty()) {
            reported_run = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert!(reported_run, "hosted run was not reported to runSnapshot");

    // 7. Editor proposes a steering message; accept if needed and verify it reaches fake-claude.
    let instruction_id = Uuid::new_v4();
    let steer_text = "Keep the H1 concise and semantic";
    let proposed = sharing_post(
        &http,
        &functions,
        &editor_token,
        json!({
            "action": "steerPropose",
            "instruction": instruction_id,
            "work": work_id,
            "schema": 1,
            "kind": "guidance",
            "baseRevision": work_revision,
            "body": steer_text
        }),
    )
    .await;
    let instruction_row = proposed["steering"]["instructions"]
        .as_array()
        .and_then(|list| list.iter().find(|i| i["id"] == instruction_id.to_string()));
    if let Some(inst) = instruction_row {
        if inst["status"].as_str() != Some("accepted") {
            let rev = inst["revision"].as_i64().unwrap_or(1);
            let driver_id = proposed["steering"]["authority"]["driver"].as_str();
            let driver_token = if driver_id == Some(&owner_id.to_string()) {
                &owner_token
            } else {
                &editor_token
            };
            sharing_post(
                &http,
                &functions,
                driver_token,
                json!({
                    "action": "steerDecide",
                    "work": work_id,
                    "operation": Uuid::new_v4(),
                    "instruction": instruction_id,
                    "expected": rev,
                    "accept": true
                }),
            )
            .await;
        }
    }

    // 8. Verify steering reaches fake-claude and the run ends Ready for review.
    wait_for("task reaches readyForReview", Duration::from_secs(45), || {
        host.state()["state"]["tasks"].as_array().is_some_and(|tasks| {
            tasks
                .iter()
                .any(|t| t["request"] == request_id.to_string() && t["state"] == "readyForReview")
        })
    })
    .await;

    let heard = std::fs::read_to_string(&input_path).expect("fake-claude input file");
    assert!(heard.contains(steer_text), "steering message did not reach fake-claude: {heard}");
    let task_row = host.state()["state"]["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["request"] == request_id.to_string())
        .unwrap()
        .clone();
    assert_eq!(task_row["status"], "needsReview");
    assert!(task_row["files"].as_u64().unwrap_or(0) >= 1);

    // Verify original repo checkout was not overwritten by the agent's isolated copy.
    let original_index = std::fs::read_to_string(repo_dir.join("index.html")).unwrap();
    assert_eq!(
        original_index, "<h1>Original</h1>\n",
        "hosted agent must run in its own copy, never modifying the user's folder"
    );

    // 9. Close hosting cleanly and verify the lease closes on the server.
    host.set_sharing(false, false, None).await.expect("disable hosting");
    wait_for("host offline", Duration::from_secs(15), || host.state()["state"]["online"] == false).await;
    engine.shutdown().await;

    let devices_after = sharing_post(&http, &functions, &owner_token, json!({ "action": "devicesList" })).await;
    assert!(
        !is_live(&devices_after),
        "device lease stayed online after closing hosting: {devices_after}"
    );
}
