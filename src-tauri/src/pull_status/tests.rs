use super::*;

const PR: &str = "https://github.com/acme-org/web.ui/pull/128";
const SAMPLE: &str = r#"{
  "state":"OPEN","mergedAt":null,"closedAt":null,"isDraft":true,
  "reviewDecision":"CHANGES_REQUESTED","mergeable":"CONFLICTING",
  "url":"https://github.com/acme-org/web.ui/pull/128",
  "statusCheckRollup":[
    {"__typename":"CheckRun","name":"lint","status":"COMPLETED","conclusion":"SUCCESS","workflowName":"CI"},
    {"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://github.com/acme-org/web.ui/actions/runs/7/job/9"},
    {"__typename":"StatusContext","context":"deploy","state":"ERROR","targetUrl":"https://ci.example.org/jobs/2"},
    {"__typename":"CheckRun","name":"tests","status":"IN_PROGRESS","conclusion":""},
    {"__typename":"StatusContext","context":"build","state":"PENDING"},
    {"__typename":"CheckRun","name":"docs","status":"COMPLETED","conclusion":"SKIPPED"}
  ]
}"#;

#[test]
fn arguments_are_fixed_and_use_a_checked_github_target() {
    assert_eq!(
        view_args(&target(PR).unwrap()),
        [
            "pr",
            "view",
            "128",
            "--repo",
            "acme-org/web.ui",
            "--json",
            "state,mergedAt,closedAt,isDraft,reviewDecision,mergeable,statusCheckRollup,url"
        ]
    );
    for tail in [
        "-a/b/pull/1",
        "a/../pull/1",
        "a/b/pull/0",
        "a/b/pull/--help",
        "a/b/pull/18446744073709551616",
        "a/b/pull/1?x",
    ] {
        assert!(target(&format!("https://github.com/{tail}")).is_err());
    }
    assert!(target("https://other.test/a/b/pull/1").is_err());
}

#[test]
fn both_kinds_of_checks_reach_the_window_without_the_raw_response() {
    let status = parse(PR, SAMPLE.as_bytes()).unwrap();
    assert_eq!(status["state"], "draft");
    assert_eq!(status["review"], "changesRequested");
    assert_eq!(status["conflicts"], true);
    assert_eq!(status["passing"], 1);
    assert_eq!(status["running"], 2);
    assert_eq!(status["skipped"], 1);
    assert_eq!(
        status["failures"],
        json!([
            {"name":"unit", "url":"https://github.com/acme-org/web.ui/actions/runs/7/job/9"},
            {"name":"deploy","url":"https://ci.example.org/jobs/2"}
        ])
    );
}

#[test]
fn terminal_states_win_over_draft_and_mergeability() {
    for (state, expected) in [("MERGED", "merged"), ("CLOSED", "closed")] {
        let sample = SAMPLE
            .replace("OPEN", state)
            .replace("\"closedAt\":null", "\"closedAt\":\"2026-12-19T22:13:00Z\"");
        let status = parse(PR, sample.as_bytes()).unwrap();
        assert_eq!(status["state"], expected);
        assert_eq!(status["conflicts"], false);
    }
    let approved = SAMPLE.replace("true", "false").replace("CHANGES_REQUESTED", "APPROVED");
    assert_eq!(parse(PR, approved.as_bytes()).unwrap()["review"], "approved");
    assert_eq!(parse(PR, approved.as_bytes()).unwrap()["state"], "open");
}

#[test]
fn malformed_or_unrelated_data_cannot_imply_success_or_supply_an_unsafe_link() {
    for sample in [
        "{}".to_owned(),
        SAMPLE.replace("OPEN", "NEW"),
        SAMPLE.replace("/128", "/129"),
        SAMPLE.replace("true", "null"),
    ] {
        assert!(parse(PR, sample.as_bytes()).is_err());
    }
    let sample = SAMPLE
        .replace("SUCCESS", "NEW")
        .replace("https://ci.example.org/jobs/2", "file:///etc/passwd")
        .replace("unit", "x\\ny");
    let status = parse(PR, sample.as_bytes()).unwrap();
    assert_eq!(status["unknown"], true);
    assert_eq!(status["failures"][0]["name"], "x y");
    assert!(status["failures"][1]["url"].is_null());
    assert_eq!(
        parse(PR, SAMPLE.replace("CHANGES_REQUESTED", "").as_bytes()).unwrap()["review"],
        "waiting"
    );
}

#[tokio::test]
async fn reads_stop_at_the_limit() {
    assert_eq!(bounded(&b"ok"[..]).await.unwrap(), b"ok");
    assert!(bounded(vec![0; LIMIT + 1].as_slice()).await.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn gh_receives_no_input_and_failures_do_not_echo_output() {
    let mut fake = Command::new("/bin/sh");
    fake.args([
        "-c",
        "test \"$GH_PROMPT_DISABLED $GH_HOST\" = \"1 github.com\" && ! read answer && printf ok",
    ]);
    assert_eq!(run(fake, false).await.unwrap(), b"ok");
    for (auth, code, reason) in [(true, 1, "ghSignedOut"), (false, 4, "ghSignedOut"), (false, 1, "ghUnavailable")] {
        let mut fake = Command::new("/bin/sh");
        fake.args(["-c", &format!("echo private >&2; exit {code}")]);
        let error = run(fake, auth).await.unwrap_err();
        assert_eq!(error.reason, reason);
        assert!(!error.message.contains("private"));
    }
}
