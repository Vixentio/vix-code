//! Against a throwaway local Supabase stack (scripts/local-stack-check.sh starts one, makes a test account, a team and
//! two requests, and removes it all afterwards): the real sign-in, the real `sharing` function through the core's
//! proxy, the allowlist, and a team's goals between two accounts. Skipped unless the script set the variables; refuses anything but a 586xx loopback stack.

use serde_json::{json, Value};
use vix_code_lib::auth::{Account, AuthClient, MemoryVault};
use vix_code_lib::backend;
use vix_code_lib::config::Backend;

#[tokio::test]
async fn signs_in_and_lists_the_teams_work_on_a_throwaway_stack() {
    let variable = |name: &str| std::env::var(name).ok();
    let (Some(url), Some(key), Some(functions), Some(email), Some(password), Some(titles)) = (
        variable("VIXCODE_STACK_URL"),
        variable("VIXCODE_STACK_KEY"),
        variable("VIXCODE_STACK_FUNCTIONS"),
        variable("VIXCODE_STACK_EMAIL"),
        variable("VIXCODE_STACK_PASSWORD"),
        variable("VIXCODE_STACK_WORK"),
    ) else {
        return;
    };
    assert!(url.starts_with("http://127.0.0.1:586"), "only a throwaway local stack");
    let backend = Backend::validated(&url, &key).unwrap().with_local_functions(&functions).unwrap();
    let http = reqwest::Client::new();
    let account = Account::new(AuthClient::new(http.clone(), backend.clone()), Box::new(MemoryVault::default()));

    let wrong = account.sign_in_with_password(&email, "not-the-password").await.unwrap_err();
    assert_eq!(wrong.reason, "invalidCredentials");
    let summary = account.sign_in_with_password(&email, &password).await.unwrap();
    assert!(summary.signed_in);
    assert_eq!(summary.email.as_deref(), Some(email.as_str()));

    let answer = backend::call(
        &http,
        &backend,
        &account,
        "sharing",
        json!({ "action": "workList", "archived": false, "limit": 50 }),
    )
    .await
    .unwrap();
    let listed: Vec<String> = answer["work"]
        .as_array()
        .expect("a work list")
        .iter()
        .filter_map(|row| row["title"].as_str().map(str::to_string))
        .collect();
    for title in titles.split('|') {
        assert!(listed.iter().any(|t| t == title), "missing {title} in {listed:?}");
    }
    assert!(answer["work"][0]["teamTitle"].is_string() && answer["work"][0]["state"].is_string());

    // A write the core doesn't allow never leaves the computer, even with a valid session.
    let refused = backend::call(&http, &backend, &account, "sharing", json!({ "action": "goalDelete" }))
        .await
        .unwrap_err();
    assert_eq!(refused.reason, "notAllowed");

    account.sign_out().await;
    assert!(!account.summary().await.signed_in);
}

/// Goals a team shares, between two real accounts: the owner shares one, a teammate reads and changes it, a change made
/// from an older copy is refused and the goal says who changed it, a commenter reads and can't write, someone removed
/// sees nothing at once, and the switch turns it all off again.
#[tokio::test]
async fn a_team_shares_goals_on_a_throwaway_stack() {
    let variable = |name: &str| std::env::var(name).ok();
    let (Some(url), Some(key), Some(functions), Some(email), Some(password), Some(goals)) = (
        variable("VIXCODE_STACK_URL"),
        variable("VIXCODE_STACK_KEY"),
        variable("VIXCODE_STACK_FUNCTIONS"),
        variable("VIXCODE_STACK_EMAIL"),
        variable("VIXCODE_STACK_PASSWORD"),
        variable("VIXCODE_STACK_GOALS"),
    ) else {
        return;
    };
    assert!(url.starts_with("http://127.0.0.1:586"), "only a throwaway local stack");
    let given: Value = serde_json::from_str(&goals).unwrap();
    let (share, project, work) = (&given["share"], &given["project"], &given["work"]);
    let backend = Backend::validated(&url, &key).unwrap().with_local_functions(&functions).unwrap();
    let http = reqwest::Client::new();
    let person = || Account::new(AuthClient::new(http.clone(), backend.clone()), Box::new(MemoryVault::default()));
    let (owner, mate) = (person(), person());
    owner.sign_in_with_password(&email, &password).await.unwrap();
    mate.sign_in_with_password(given["mateEmail"].as_str().unwrap(), given["matePassword"].as_str().unwrap())
        .await
        .unwrap();
    let call = |account, body: Value| backend::call(&http, &backend, account, "sharing", body);
    let id = || uuid::Uuid::new_v4().to_string();

    // What only the operator does.
    let switch = |stage: &str| {
        let sql = format!("update public.feature_rollouts set stage = '{stage}' where feature = 'team_goals'");
        let done = std::process::Command::new("docker")
            .args([
                "exec",
                given["database"].as_str().unwrap(),
                "psql",
                "-U",
                "postgres",
                "-q",
                "-c",
                &sql,
            ])
            .status()
            .unwrap();
        assert!(done.success());
    };

    // Shared whole: its words, two tasks (one linked to a request) and the note the person chose.
    let (goal, task, note) = (id(), id(), id());
    let shared = call(&owner, json!({ "action": "goalSave", "operation": id(), "share": share, "goal": goal, "expected": 0, "project": project,
        "name": "Ship billing", "outcome": "Teams can pay", "due": "2027-02-01",
        "tasks": [{ "id": task, "words": "Send invoices", "state": "todo", "work": work }, { "id": id(), "words": "Write the help page", "state": "todo" }],
        "notes": [{ "id": note, "title": "Prices", "body": "In cents.", "kind": "note", "include": true }] }))
    .await
    .unwrap();
    assert_eq!((&shared["goal"]["revision"], &shared["canEdit"]), (&json!(1), &json!(true)));

    // The teammate finds it in the team's list and reads all of it.
    let listed = call(&mate, json!({ "action": "goalList", "share": share })).await.unwrap();
    assert_eq!(
        listed["goals"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|g| g["id"] == json!(goal))
            .count(),
        1
    );
    let read = call(&mate, json!({ "action": "goalRead", "goal": goal })).await.unwrap();
    assert_eq!(
        (&read["goal"]["name"], &read["goal"]["changedByName"]),
        (&json!("Ship billing"), &given["ownerName"])
    );
    assert_eq!(
        (&read["tasks"][0]["words"], &read["tasks"][0]["work"]),
        (&json!("Send invoices"), work)
    );
    assert_eq!((&read["notes"][0]["body"], &read["canEdit"]), (&json!("In cents."), &json!(true)));

    // The teammate renames it. The owner's change from the older copy is refused, and the goal says whose it is now.
    let rename = |expected: u64, name: &str| json!({ "action": "goalSave", "operation": id(), "share": share, "goal": goal, "expected": expected, "name": name, "outcome": "Teams can pay" });
    let renamed = call(&mate, rename(1, "Ship team billing")).await.unwrap();
    assert_eq!(renamed["goal"]["revision"], json!(2));
    let stale = call(&owner, rename(1, "Ship billing soon")).await.unwrap_err();
    assert_eq!(stale.reason, "stale_revision");
    let now = call(&owner, json!({ "action": "goalRead", "goal": goal })).await.unwrap();
    assert_eq!(
        (&now["goal"]["name"], &now["goal"]["changedByName"]),
        (&json!("Ship team billing"), &given["mateName"])
    );
    assert_eq!(now["goal"]["changedBy"], given["mate"]);

    // The same for a task: both change it from the same copy, and the second is refused.
    let task_save = |words: &str| json!({ "action": "goalTaskSave", "operation": id(), "goal": goal, "task": task, "expected": 1, "words": words, "state": "done", "work": work });
    call(&owner, task_save("Send invoices monthly")).await.unwrap();
    assert_eq!(
        call(&mate, task_save("Send invoices weekly")).await.unwrap_err().reason,
        "stale_revision"
    );
    let read = call(&mate, json!({ "action": "goalRead", "goal": goal })).await.unwrap();
    let kept = read["tasks"].as_array().unwrap().iter().find(|t| t["id"] == json!(task)).unwrap();
    assert_eq!(
        (&kept["words"], &kept["changedByName"]),
        (&json!("Send invoices monthly"), &given["ownerName"])
    );

    // As a commenter the teammate still reads it, and nothing they send is written.
    call(
        &owner,
        json!({ "action": "role", "share": share, "user": given["mate"], "role": "commenter" }),
    )
    .await
    .unwrap();
    let read = call(&mate, json!({ "action": "goalRead", "goal": goal })).await.unwrap();
    assert_eq!((&read["goal"]["revision"], &read["canEdit"]), (&json!(2), &json!(false)));
    for body in [
        rename(2, "Mine"),
        json!({ "action": "goalTaskSave", "operation": id(), "goal": goal, "task": id(), "expected": 0, "words": "Mine" }),
        json!({ "action": "goalNoteSave", "operation": id(), "goal": goal, "note": note, "expected": 1, "title": "Mine", "body": "", "kind": "note", "include": false }),
        json!({ "action": "goalArchive", "operation": id(), "goal": goal, "expected": 2, "archived": true }),
    ] {
        assert_eq!(call(&mate, body).await.unwrap_err().reason, "team_role_not_allowed");
    }

    // Removed while the goal is open: the next request answers nothing of it, and the team keeps it.
    call(&owner, json!({ "action": "remove", "share": share, "user": given["mate"] }))
        .await
        .unwrap();
    let gone = call(&mate, json!({ "action": "goalRead", "goal": goal })).await.unwrap_err();
    assert_eq!(gone.reason, "goal_not_found");
    assert_eq!(
        call(&mate, json!({ "action": "goalList", "share": share }))
            .await
            .unwrap_err()
            .reason,
        "not_in_team"
    );
    let kept = call(&owner, json!({ "action": "goalRead", "goal": goal })).await.unwrap();
    assert_eq!(
        (&kept["goal"]["name"], kept["tasks"].as_array().unwrap().len()),
        (&json!("Ship team billing"), 2)
    );

    // Switched off, no one reads or writes.
    switch("off");
    for body in [
        json!({ "action": "goalRead", "goal": goal }),
        json!({ "action": "goalList", "share": share }),
        rename(2, "Off"),
    ] {
        assert_eq!(call(&owner, body).await.unwrap_err().reason, "goals_unavailable");
    }
}
