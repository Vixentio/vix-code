use super::*;

const PR: &str = "https://github.com/acme/web/pull/128";
const HEAD: &str = "0123456789abcdef0123456789abcdef01234567";

fn t() -> Target {
    target(PR).unwrap()
}

fn answer(on: bool, queued: Value) -> Value {
    json!({"data":{"repository":{"pullRequest":{
        "id": "PR_kwDOAb-1_x==", "url": PR, "isMergeQueueEnabled": on, "isInMergeQueue": !queued.is_null(), "mergeQueueEntry": queued,
    }}}})
}

fn read_one(value: &Value) -> Result<Queue, Failure> {
    parse(&t(), value.to_string().as_bytes())
}

#[test]
fn the_three_texts_are_fixed_and_only_checked_values_go_in() {
    assert_eq!(
        read_args(&t()),
        [
            "api",
            "graphql",
            &format!("--raw-field=query={READ}"),
            "--raw-field=owner=acme",
            "--raw-field=name=web",
            "--field=number=128"
        ]
    );
    assert_eq!(
        add_args("PR_1", HEAD),
        [
            "api",
            "graphql",
            &format!("--raw-field=query={ADD}"),
            "--raw-field=pull=PR_1",
            &format!("--raw-field=head={HEAD}")
        ]
    );
    assert_eq!(
        remove_args("PR_1"),
        ["api", "graphql", &format!("--raw-field=query={REMOVE}"), "--raw-field=pull=PR_1"]
    );
    for bad in ["", "PR 1", "PR\n1", "@file", "a\"b", &"a".repeat(201)] {
        assert_eq!(node_id(&json!(bad)), None, "{bad:?}");
    }
}

#[test]
fn a_place_is_shown_only_when_github_gives_one() {
    let queue = read_one(&answer(true, json!({"position": 3, "state": "AWAITING_CHECKS"}))).unwrap();
    assert!(queue.on);
    assert_eq!(queue.queued, Some(json!({"place": 3, "state": "checking"})));
    assert_eq!(
        entry(&json!({"position": 0, "state": "QUEUED"})),
        json!({"place": null, "state": "waiting"})
    );
    assert_eq!(
        entry(&json!({"position": "2", "state": "<b>"})),
        json!({"place": null, "state": "unknown"})
    );
    let mut unsaid = answer(true, Value::Null);
    unsaid["data"]["repository"]["pullRequest"]["isInMergeQueue"] = json!(true);
    assert_eq!(read_one(&unsaid).unwrap().queued, Some(json!({"place": null, "state": "unknown"})));
    let none = read_one(&answer(false, Value::Null)).unwrap();
    assert!(!none.on && none.queued.is_none());
    // Another pull request's answer, or one that doesn't say, is no answer.
    let mut other = answer(true, Value::Null);
    other["data"]["repository"]["pullRequest"]["url"] = json!("https://github.com/acme/web/pull/129");
    assert!(read_one(&other).is_err());
    let mut silent = answer(true, Value::Null);
    silent["data"]["repository"]["pullRequest"]["isMergeQueueEnabled"] = Value::Null;
    assert!(read_one(&silent).is_err());
}

fn view() -> Value {
    json!({
        "number": 128, "state": "OPEN", "isDraft": false, "baseRefName": "main", "headRefName": "work", "headRefOid": HEAD,
        "mergeable": "MERGEABLE", "mergeStateStatus": "BLOCKED", "reviewDecision": "APPROVED", "url": PR,
        "statusCheckRollup": [{"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"SUCCESS"}],
    })
}

#[test]
fn the_queue_takes_only_what_a_merge_would() {
    queue_gate(&view(), HEAD).unwrap();
    // The queue brings the base in itself.
    let mut behind = view();
    behind["mergeStateStatus"] = json!("BEHIND");
    queue_gate(&behind, HEAD).unwrap();
    for (field, value, reason) in [
        ("isDraft", json!(true), "pullDraft"),
        ("state", json!("MERGED"), "pullNotOpen"),
        ("headRefOid", json!("f".repeat(40)), "headChanged"),
        ("mergeable", json!("CONFLICTING"), "conflicts"),
        ("mergeable", json!("UNKNOWN"), "mergeUnknown"),
        ("reviewDecision", json!("CHANGES_REQUESTED"), "mergeBlocked"),
        ("reviewDecision", json!("REVIEW_REQUIRED"), "mergeBlocked"),
        ("statusCheckRollup", json!(null), "checksUnknown"),
        (
            "statusCheckRollup",
            json!([{"__typename":"CheckRun","name":"unit","status":"IN_PROGRESS"}]),
            "checksRunning",
        ),
        (
            "statusCheckRollup",
            json!([{"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"FAILURE"}]),
            "checksFailing",
        ),
    ] {
        let mut pr = view();
        pr[field] = value;
        assert_eq!(queue_gate(&pr, HEAD).unwrap_err().reason, reason, "{field}");
    }
}

#[cfg(unix)]
mod running {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    struct Fake(std::path::PathBuf);
    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    impl Fake {
        fn new(queue: Value, view: &Value) -> Self {
            let dir = std::env::temp_dir().join(format!("vixcode-queue-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("queue"), queue.to_string()).unwrap();
            std::fs::write(dir.join("view"), view.to_string()).unwrap();
            std::fs::write(
                dir.join("added"),
                json!({"data":{"enqueuePullRequest":{"mergeQueueEntry":{"position":2,"state":"QUEUED"}}}}).to_string(),
            )
            .unwrap();
            let script = format!(
                r#"#!/bin/sh
d='{}'
case "$*" in
  *enqueuePullRequest*) echo "add $*" >> "$d/calls"; cat "$d/added" ;;
  *dequeuePullRequest*) echo "remove $*" >> "$d/calls"; test ! -e "$d/refuse" ;;
  *isMergeQueueEnabled*) test ! -e "$d/old" && cat "$d/queue" ;;
  "pr view"*) cat "$d/view" ;;
  "auth status"*) : ;;
  *) echo "other $*" >> "$d/calls"; exit 1 ;;
esac
"#,
                dir.display()
            );
            let path = dir.join("gh");
            std::fs::write(&path, script).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            Fake(dir)
        }
        fn program(&self) -> impl Fn() -> Result<Command, Failure> + '_ {
            || Ok(Command::new(self.0.join("gh")))
        }
        fn put(&self, name: &str) {
            std::fs::write(self.0.join(name), "").unwrap();
        }
        fn calls(&self) -> String {
            std::fs::read_to_string(self.0.join("calls")).unwrap_or_default()
        }
    }

    #[tokio::test]
    async fn adding_reads_again_then_sends_one_fixed_change_with_the_commit_seen() {
        let gh = Fake::new(answer(true, Value::Null), &view());
        assert_eq!(status(&gh.program(), PR).await.unwrap(), json!({"on": true, "queued": null}));
        assert_eq!(add(&gh.program(), PR, HEAD).await.unwrap(), json!({"place": 2, "state": "waiting"}));
        assert_eq!(gh.calls(), format!("add {}\n", add_args("PR_kwDOAb-1_x==", HEAD).join(" ")));
        // Already there: nothing is sent again.
        let there = Fake::new(answer(true, json!({"position": 1, "state": "MERGEABLE"})), &view());
        assert_eq!(
            add(&there.program(), PR, HEAD).await.unwrap(),
            json!({"place": 1, "state": "merging"})
        );
        assert_eq!(there.calls(), "");
    }

    #[tokio::test]
    async fn nothing_is_sent_without_a_queue_past_the_gate_or_for_another_commit() {
        let none = Fake::new(answer(false, Value::Null), &view());
        assert_eq!(add(&none.program(), PR, HEAD).await.unwrap_err().reason, "noMergeQueue");
        assert_eq!(remove(&none.program(), PR).await.unwrap_err().reason, "notQueued");
        assert_eq!(add(&none.program(), PR, "main").await.unwrap_err().reason, "invalidInput");
        assert_eq!(add(&none.program(), PR, &"f".repeat(40)).await.unwrap_err().reason, "headChanged");
        assert_eq!(none.calls(), "");
        // GitHub answers without a place: it isn't in the queue, whatever gh's exit said.
        let refused = Fake::new(answer(true, Value::Null), &view());
        std::fs::write(refused.0.join("added"), "{\"data\":{\"enqueuePullRequest\":null}}").unwrap();
        assert_eq!(add(&refused.program(), PR, HEAD).await.unwrap_err().reason, "ghRefused");
    }

    #[tokio::test]
    async fn taking_out_is_one_fixed_change_and_a_refusal_is_said() {
        let gh = Fake::new(answer(true, json!({"position": 4, "state": "QUEUED"})), &view());
        remove(&gh.program(), PR).await.unwrap();
        assert_eq!(gh.calls(), format!("remove {}\n", remove_args("PR_kwDOAb-1_x==").join(" ")));
        gh.put("refuse");
        assert_eq!(remove(&gh.program(), PR).await.unwrap_err().reason, "ghRefused");
    }

    #[tokio::test]
    async fn an_enterprise_too_old_for_queues_has_none_and_github_must_say() {
        let old = Fake::new(answer(false, Value::Null), &view());
        old.put("old");
        assert!(needed(&old.program(), &t()).await.is_err());
        forge::remember("queue.acme.test");
        let there = target("https://queue.acme.test/acme/web/pull/128").unwrap();
        assert!(!needed(&old.program(), &there).await.unwrap());
        let queue = Fake::new(answer(true, Value::Null), &view());
        assert!(needed(&queue.program(), &t()).await.unwrap());
    }
}
