use super::*;

const PR: &str = "https://github.com/acme-org/web.ui/pull/128";
const HEAD: &str = "0123456789abcdef0123456789abcdef01234567";

fn t() -> Target {
    target(PR).unwrap()
}

fn view() -> Value {
    json!({
        "number": 128, "title": "Partial refunds\nfor EU", "body": "Adds **partial** refunds.\r\n\u{0}Done.",
        "state": "OPEN", "isDraft": false, "author": {"login": "ada"},
        "baseRefName": "main", "headRefName": "vixentio/partial-refunds-0001", "headRefOid": HEAD,
        "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": "APPROVED",
        "url": PR, "autoMergeRequest": null,
        "statusCheckRollup": [
            {"__typename":"CheckRun","name":"lint","status":"COMPLETED","conclusion":"SUCCESS"},
            {"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"SUCCESS",
             "detailsUrl":"https://github.com/acme-org/web.ui/actions/runs/7/job/9"}
        ],
        "comments": [
            {"author": {"login": "grace"}, "body": "Looks close.", "createdAt": "2026-12-19T10:00:00Z"},
            {"author": {"login": "<script>"}, "body": "x", "createdAt": "2026-12-19T12:00:00Z"}
        ],
        "reviews": [
            {"author": {"login": "linus"}, "body": "", "state": "COMMENTED", "submittedAt": "2026-12-19T11:00:00Z"},
            {"author": {"login": "linus"}, "body": "Fix the rounding.", "state": "CHANGES_REQUESTED", "submittedAt": "2026-12-19T11:30:00Z"},
            {"author": {"login": "dependabot[bot]"}, "body": "", "state": "APPROVED", "submittedAt": "2026-12-19T13:00:00Z"}
        ],
        "reviewRequests": [{"__typename": "User", "login": "grace"}, {"__typename": "Team", "name": "Payments", "slug": "payments"}]
    })
}

fn graph() -> Value {
    json!({"data": {"repository": {
        "mergeCommitAllowed": false, "squashMergeAllowed": true, "rebaseMergeAllowed": true, "autoMergeAllowed": true,
        "defaultBranchRef": {"name": "main"},
        "pullRequest": {"reviewThreads": {"nodes": [
            {"id": "T1", "isResolved": false, "isOutdated": false, "path": "src/refund.ts", "line": 42, "originalLine": 40, "diffSide": "RIGHT",
             "comments": {"nodes": [
                {"databaseId": 501, "author": {"login": "linus"}, "body": "Round half to even here.", "createdAt": "2026-12-19T11:30:00Z"},
                {"databaseId": 502, "author": {"login": "ada"}, "body": "Will do.", "createdAt": "2026-12-19T11:40:00Z"}
             ]}},
            {"id": "T2", "isResolved": true, "isOutdated": true, "path": "src/old.ts", "line": null, "originalLine": 3, "diffSide": "LEFT",
             "comments": {"nodes": [{"databaseId": 503, "author": {"login": "grace"}, "body": "Gone now.", "createdAt": "2026-12-19T09:00:00Z"}]}},
            {"id": "T3", "isResolved": false, "isOutdated": false, "path": "../../etc/passwd", "line": 1, "diffSide": "RIGHT",
             "comments": {"nodes": [{"databaseId": 504, "author": {"login": "x"}, "body": "no", "createdAt": "2026-12-19T09:00:00Z"}]}}
        ]}}
    }}})
}

/// The unit tests fail: lint passes, unit (a GitHub Actions job) fails.
fn failing_view() -> Value {
    let mut pr = view();
    pr["statusCheckRollup"][1]["conclusion"] = json!("FAILURE");
    pr
}

fn bytes(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap()
}

#[test]
fn argument_lists_are_fixed_and_built_from_checked_values() {
    let t = t();
    assert_eq!(
        (t.owner.as_str(), t.name.as_str(), t.number.as_str()),
        ("acme-org", "web.ui", "128")
    );
    assert_eq!(view_args(&t)[..5], ["pr", "view", "128", "--repo", "acme-org/web.ui"]);
    let threads = threads_args(&t);
    assert_eq!(threads[..2], ["api", "graphql"]);
    assert_eq!(
        threads[3..],
        ["--raw-field=owner=acme-org", "--raw-field=name=web.ui", "--field=number=128"]
    );
    assert!(threads[2].starts_with("--raw-field=query=query($owner:String!"));
    let page = page_args(&t);
    assert_eq!((page.len(), &page[3..]), (threads.len(), &threads[3..]));
    assert!(page[2].contains("viewer{login}") && !page[2].contains("mutation"));
    assert_eq!(page[2].matches('{').count(), page[2].matches('}').count());
    assert_eq!(
        comment_args(&t, "-x --admin"),
        ["pr", "comment", "128", "--repo", "acme-org/web.ui", "--body=-x --admin"]
    );
    assert_eq!(
        reply_args(&t, 501, "@file"),
        [
            "api",
            "--method=POST",
            "repos/acme-org/web.ui/pulls/128/comments/501/replies",
            "--raw-field=body=@file"
        ]
    );
    assert_eq!(
        reviewer_args(&t, &["grace".into(), "acme-org/payments".into()]),
        [
            "pr",
            "edit",
            "128",
            "--repo",
            "acme-org/web.ui",
            "--add-reviewer=grace,acme-org/payments"
        ]
    );
    assert_eq!(
        merge_args(&t, Method::Squash, HEAD, false),
        [
            "pr",
            "merge",
            "128",
            "--repo",
            "acme-org/web.ui",
            "--squash",
            &format!("--match-head-commit={HEAD}")
        ]
    );
    assert_eq!(
        merge_args(&t, Method::Rebase, HEAD, true),
        [
            "pr",
            "merge",
            "128",
            "--repo",
            "acme-org/web.ui",
            "--rebase",
            "--auto",
            &format!("--match-head-commit={HEAD}")
        ]
    );
    assert_eq!(
        disable_auto_args(&t),
        ["pr", "merge", "128", "--repo", "acme-org/web.ui", "--disable-auto"]
    );
    assert_eq!(
        log_args(&t, 9),
        ["run", "view", "--job=9", "--repo", "acme-org/web.ui", "--log-failed"]
    );
    assert_eq!(
        conflict_args(&t, HEAD, "main")[1],
        format!("repos/acme-org/web.ui/compare/{HEAD}...main")
    );
    for args in [
        merge_args(&t, Method::Merge, HEAD, true),
        disable_auto_args(&t),
        comment_args(&t, "x"),
    ] {
        assert!(!args
            .iter()
            .any(|a| a == "--admin" || a.starts_with("--delete-branch") || a.contains("force")));
    }
    for bad in [
        "https://github.com/a/b/pull/0",
        "https://evil.test/a/b/pull/1",
        "https://github.com/-a/b/pull/1",
    ] {
        assert_eq!(target(bad).unwrap_err().reason, "invalidInput");
    }
}

#[test]
fn bodies_reviewers_and_methods_are_checked_before_gh_runs() {
    assert_eq!(body_text("a\r\nb").unwrap(), "a\nb");
    assert!(body_text(&"x".repeat(20_000)).is_ok());
    for bad in ["", "  \n", "a\0b", &"x".repeat(20_001)] {
        assert!(body_text(bad).is_err());
    }
    assert_eq!(
        reviewer_list(&["@grace".into(), "Grace".into(), "acme/web_team".into()]).unwrap(),
        ["grace", "acme/web_team"]
    );
    for bad in [
        vec![],
        vec!["-x".to_string()],
        vec!["a b".into()],
        vec!["a/b/c".into()],
        vec!["--admin".into()],
        (0..11).map(|n| format!("u{n}")).collect(),
    ] {
        assert!(reviewer_list(&bad).is_err(), "{bad:?}");
    }
    assert!(Method::parse("squash").is_ok());
    assert!(Method::parse("admin").is_err());
    assert_eq!(
        actions_job(Some("https://github.com/acme-org/web.ui/actions/runs/7/job/9"), &t()),
        Some(9)
    );
    for link in [
        "https://github.com/other/repo/actions/runs/7/job/9",
        "https://ci.example.org/jobs/2",
        "https://github.com/acme-org/web.ui/actions/runs/7",
        "https://github.com/acme-org/web.ui/actions/runs/7/job/09",
        "https://github.com/acme-org/web.ui/actions/runs/7/job/9x",
    ] {
        assert_eq!(actions_job(Some(link), &t()), None, "{link}");
    }
}

#[test]
fn the_page_reads_each_field_and_drops_what_it_cannot_trust() {
    let page = page(&t(), &bytes(&view()), &bytes(&graph())).unwrap();
    assert_eq!(page["title"], "Partial refunds for EU");
    assert_eq!(page["body"], "Adds **partial** refunds.\nDone.");
    assert_eq!(
        (page["state"].as_str(), page["base"].as_str(), page["headSha"].as_str()),
        (Some("open"), Some("main"), Some(HEAD))
    );
    assert_eq!(page["defaultBranch"], "main");
    assert_eq!(page["methods"], json!({"squash": true, "merge": false, "rebase": true}));
    assert_eq!(
        page["checks"][1],
        json!({"name":"unit","result":"passing","url":"https://github.com/acme-org/web.ui/actions/runs/7/job/9","job":null})
    );
    assert_eq!(page["checksUnknown"], false);
    // Comments and reviews in time order; a review with only line comments is left to its threads; a bad login is nobody.
    let conversation = page["conversation"].as_array().unwrap();
    assert_eq!(
        conversation.iter().map(|c| c["kind"].as_str().unwrap()).collect::<Vec<_>>(),
        ["comment", "review", "comment", "review"]
    );
    assert_eq!(conversation[1]["state"], "changesRequested");
    assert!(conversation[2]["author"].is_null());
    assert_eq!(conversation[3]["author"], "dependabot[bot]");
    // Threads keep line and side; a path that climbs out is dropped.
    let threads = page["threads"].as_array().unwrap();
    assert_eq!(threads.len(), 2);
    assert_eq!(
        threads[0]["comments"][1],
        json!({"id":502,"author":"ada","body":"Will do.","at":"2026-12-19T11:40:00Z"})
    );
    assert_eq!((threads[0]["line"].as_u64(), threads[0]["side"].as_str()), (Some(42), Some("new")));
    assert_eq!(
        (
            threads[1]["line"].is_null(),
            threads[1]["side"].as_str(),
            threads[1]["resolved"].as_bool()
        ),
        (true, Some("old"), Some(true))
    );
    assert_eq!(page["reviewers"], json!(["grace", "payments"]));
    assert!(page["autoMerge"].is_null());
}

/// What only the page asks for: the people, the size, the commits and the code under a thread.
fn more_graph() -> Value {
    let mut answer = graph();
    answer["data"]["viewer"] = json!({"login": "ada"});
    let repo = &mut answer["data"]["repository"];
    repo["viewerPermission"] = json!("READ");
    let pull = &mut repo["pullRequest"];
    pull["author"] = json!({"login": "dependabot", "__typename": "Bot"});
    pull["createdAt"] = json!("2026-12-18T10:00:00Z");
    pull["mergedAt"] = json!("2026-12-19T15:00:00Z");
    pull["mergedBy"] = json!({"login": "linus", "__typename": "User", "avatarUrl": "https://avatars.githubusercontent.com/u/7?s=96"});
    (pull["additions"], pull["deletions"], pull["changedFiles"]) = (json!(30), json!(4), json!(3));
    pull["files"] = json!({"nodes": [
        {"path": "a.ts", "additions": 1, "deletions": 1, "changeType": "CHANGED"},
        {"path": "b.ts", "additions": 29, "deletions": 0, "changeType": "ADDED"},
        {"path": "../c.ts", "additions": 99, "deletions": 3, "changeType": "DELETED"}
    ]});
    pull["commits"] = json!({"totalCount": 120, "nodes": [
        {"commit": {"oid": HEAD, "messageHeadline": "Refund\nby item", "committedDate": "2026-12-19T09:00:00Z",
            "authors": {"nodes": [{"name": "Ada L", "user": {"login": "ada"}}, {"name": "Claude", "user": null}]}}},
        {"commit": {"oid": "short", "messageHeadline": "x", "committedDate": "x", "authors": {"nodes": []}}}
    ]});
    pull["comments"] = json!({"nodes": [{"author": {"login": "vercel", "__typename": "Bot"}}, {"author": {"login": "grace", "__typename": "User"}}, {"author": null}]});
    pull["reviewThreads"]["nodes"][0]["code"] = json!({"nodes": [{"diffHunk":
        format!("@@ -1,4 +1,5 @@ fn total\n one\n two\n-three\n+3{}\n+four\n\\ No newline at end of file", "x".repeat(400))}]});
    answer
}

#[test]
fn the_page_says_who_is_here_how_big_the_change_is_and_what_happened() {
    let mut view = view();
    view["author"] = json!({"login": "app/dependabot", "is_bot": true});
    let page = page(&t(), &bytes(&view), &bytes(&more_graph())).unwrap();
    assert_eq!((page["viewer"].as_str(), page["canMerge"].as_bool()), (Some("ada"), Some(false)));
    assert_eq!(page["author"], "dependabot");
    assert_eq!(page["bots"], json!(["dependabot", "vercel"]));
    assert_eq!((page["mergedBy"].as_str(), page["closedAt"].is_null()), (Some("linus"), true));
    // The largest first; a path that climbs out is dropped, and the totals stay GitHub's own.
    assert_eq!(
        page["changes"],
        json!({"count": 3, "added": 30, "removed": 4, "files": [
            {"path": "b.ts", "change": "added", "added": 29, "removed": 0}, {"path": "a.ts", "change": "modified", "added": 1, "removed": 1}
        ]})
    );
    assert_eq!(
        page["commits"],
        json!({"count": 120, "list": [{"sha": HEAD, "title": "Refund by item", "at": "2026-12-19T09:00:00Z",
            "authors": [{"login": "ada", "name": "Ada L"}, {"login": null, "name": "Claude"}]}]})
    );
    let code = page["threads"][0]["code"].as_array().unwrap();
    assert_eq!((code.len(), code[0].as_str(), code[3].as_str()), (4, Some(" two"), Some("+four")));
    assert_eq!(code[2].as_str().unwrap().len(), 240);
    assert!(page["threads"][1]["code"].is_null());
    assert_eq!(page["pictures"], json!({"linus": "https://avatars.githubusercontent.com/u/7?s=96"}));
}

#[test]
fn a_page_without_the_extras_still_reads() {
    let page = page(&t(), &bytes(&view()), &bytes(&graph())).unwrap();
    assert!(["viewer", "canMerge", "createdAt", "mergedAt", "mergedBy", "changes", "commits"]
        .iter()
        .all(|field| page[*field].is_null()));
    assert_eq!(page["bots"], json!([]));
    assert_eq!(page["pictures"], json!({}));
}

#[test]
fn an_unrelated_or_malformed_answer_is_refused() {
    let other = view().to_string().replace("/128", "/129");
    assert!(page(&t(), other.as_bytes(), &bytes(&graph())).is_err());
    let mut bad_head = view();
    bad_head["headRefOid"] = json!("HEAD");
    assert!(page(&t(), &bytes(&bad_head), &bytes(&graph())).is_err());
    assert!(page(&t(), &bytes(&view()), b"{\"errors\":[]}").is_err());
    let mut merged = view();
    merged["state"] = json!("MERGED");
    merged["mergeable"] = json!("CONFLICTING");
    let page = page(&t(), &bytes(&merged), &bytes(&graph())).unwrap();
    assert_eq!(
        (page["state"].as_str(), page["mergeable"].as_str()),
        (Some("merged"), Some("unknown"))
    );
}

#[test]
fn merging_needs_an_open_pull_request_with_passing_checks_and_an_allowed_method() {
    let repo = graph()["data"]["repository"].clone();
    assert_eq!(merge_gate(&view(), &repo, Method::Squash, HEAD, false).unwrap(), "main");
    let refusal = |pr: Value, method: Method, auto: bool| merge_gate(&pr, &repo, method, HEAD, auto).unwrap_err().reason;
    assert_eq!(refusal(view(), Method::Merge, false), "methodNotAllowed");
    let with = |key: &str, value: Value| {
        let mut pr = view();
        pr[key] = value;
        pr
    };
    assert_eq!(
        merge_gate(&view(), &repo, Method::Squash, &"f".repeat(40), false)
            .unwrap_err()
            .reason,
        "headChanged"
    );
    assert_eq!(refusal(with("isDraft", json!(true)), Method::Squash, false), "pullDraft");
    assert_eq!(refusal(with("state", json!("CLOSED")), Method::Squash, false), "pullNotOpen");
    assert_eq!(refusal(with("mergeable", json!("CONFLICTING")), Method::Squash, false), "conflicts");
    let failing = failing_view();
    assert_eq!(refusal(failing.clone(), Method::Squash, false), "checksFailing");
    assert_eq!(
        refusal(failing, Method::Squash, true),
        "checksFailing",
        "auto-merge never starts on a failing check"
    );
    let running = with(
        "statusCheckRollup",
        json!([{"__typename":"CheckRun","name":"unit","status":"IN_PROGRESS"}]),
    );
    assert_eq!(refusal(running.clone(), Method::Squash, false), "checksRunning");
    assert!(
        merge_gate(&running, &repo, Method::Squash, HEAD, true).is_ok(),
        "auto-merge waits for running checks itself"
    );
    assert_eq!(
        refusal(
            with("statusCheckRollup", json!([{"__typename":"CheckRun","name":"x","status":"NEW"}])),
            Method::Squash,
            false
        ),
        "checksUnknown"
    );
    assert_eq!(
        refusal(with("statusCheckRollup", Value::Null), Method::Squash, false),
        "checksUnknown"
    );
    assert_eq!(
        refusal(with("mergeStateStatus", json!("BLOCKED")), Method::Squash, false),
        "mergeBlocked"
    );
    assert_eq!(
        refusal(with("mergeStateStatus", json!("BEHIND")), Method::Squash, false),
        "mergeBlocked"
    );
    assert_eq!(
        refusal(with("mergeStateStatus", json!("UNKNOWN")), Method::Squash, false),
        "mergeUnknown"
    );
    let mut no_auto = repo.clone();
    no_auto["autoMergeAllowed"] = json!(false);
    assert_eq!(
        merge_gate(&view(), &no_auto, Method::Squash, HEAD, true).unwrap_err().reason,
        "autoMergeNotAllowed"
    );
    // No checks at all is not a failure: GitHub's own clean state decides.
    assert!(merge_gate(&with("statusCheckRollup", json!([])), &repo, Method::Squash, HEAD, false).is_ok());
}

#[test]
fn a_log_tail_is_plain_bounded_and_redacted() {
    let log = "unit\tRun tests\t2026-12-19T10:00:00.1234567Z \u{1b}[31mFAIL\u{1b}[0m refund.test.ts\r\n\
unit\tRun tests\t2026-12-19T10:00:01.0000000Z   expected 10.00, got 9.99\n\
unit\tRun tests\t2026-12-19T10:00:02.0000000Z GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n\
unit\tPost\t2026-12-19T10:00:03.0000000Z \u{1b}]8;;https://x\u{7}link\u{1b}]8;;\u{7} done\n\n";
    let tail = log_tail(log.as_bytes(), false);
    let text = tail["text"].as_str().unwrap();
    assert!(
        text.starts_with("── Run tests\nFAIL refund.test.ts\n  expected 10.00, got 9.99\n"),
        "{text}"
    );
    assert!(
        !text.contains("ghp_abcdefghijklmnopqrstuvwxyz0123456789") && text.contains("[redacted]"),
        "{text}"
    );
    assert!(text.ends_with("── Post\nlink done"), "{text}");
    assert_eq!(tail["truncated"], false);
    let long: String = (0..400)
        .map(|n| format!("job\tstep\t2026-12-19T10:00:00.0000000Z line {n}\n"))
        .collect();
    let tail = log_tail(format!("partial line\n{long}").as_bytes(), true);
    let text = tail["text"].as_str().unwrap();
    assert_eq!(tail["truncated"], true);
    assert_eq!(text.lines().count(), 150);
    assert!(text.ends_with("line 399") && !text.contains("partial line"));
    assert!(log_tail(&vec![b'x'; 40_000], false)["text"].as_str().unwrap().chars().count() <= 12_000);
}

#[test]
fn conflicting_files_are_those_changed_on_both_sides() {
    let files = json!({"files": [{"path":"src/a.ts"},{"path":"src/b.ts"},{"path":"README.md"}], "url": PR});
    let base = json!(["src/b.ts", "README.md", "src/c.ts"]);
    assert_eq!(both_sides(&bytes(&files), &bytes(&base)).unwrap(), ["src/b.ts", "README.md"]);
    assert!(both_sides(b"{}", &bytes(&base)).is_err());
}

#[tokio::test]
async fn tails_keep_the_end_and_stop_at_the_most() {
    let data: Vec<u8> = (0..100_000u32).map(|n| (n % 251) as u8).collect();
    let (kept, cut) = crate::pull_status::tail(data.as_slice(), 1000, usize::MAX).await.unwrap();
    assert!(cut);
    assert_eq!(kept, data[data.len() - 1000..]);
    let (kept, cut) = crate::pull_status::tail(&b"short"[..], 1000, usize::MAX).await.unwrap();
    assert_eq!((kept.as_slice(), cut), (&b"short"[..], false));
    let (kept, cut) = crate::pull_status::tail(data.as_slice(), 10, 50).await.unwrap();
    assert_eq!((kept, cut), (data[40..50].to_vec(), true));
}

// MARK: A fake gh

#[cfg(unix)]
struct FakeGh {
    dir: std::path::PathBuf,
}

#[cfg(unix)]
impl FakeGh {
    /// A script that writes its arguments to `calls`, one per line and `---` after each call, and answers from files
    /// named for what was asked. `fail` names a subcommand that exits 1.
    fn new(view: &Value, graph: &Value, fail: &str) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vixcode-fake-gh-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("view.json"), view.to_string()).unwrap();
        std::fs::write(dir.join("graph.json"), graph.to_string()).unwrap();
        std::fs::write(
            dir.join("files.json"),
            json!({"files":[{"path":"src/refund.ts"},{"path":"src/new.ts"}],"url":PR}).to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("queue.json"),
            json!({"data":{"repository":{"pullRequest":{"id":"PR_kwDO1","url":PR,"isInMergeQueue":false,"isMergeQueueEnabled":false}}}})
                .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("compare.json"), "[\"src/refund.ts\",\"docs/x.md\"]").unwrap();
        let log: String = (0..3)
            .map(|n| format!("unit\tRun tests\t2026-12-19T10:00:0{n}.0000000Z failure {n}\n"))
            .collect();
        std::fs::write(dir.join("log.txt"), log).unwrap();
        let script = format!(
            r#"#!/bin/sh
d='{dir}'
test "$GH_PROMPT_DISABLED" = 1 || exit 9
for a in "$@"; do printf '%s\n' "$a" >> "$d/calls"; done
echo --- >> "$d/calls"
case "$1 $2" in
  "{fail}") exit 1 ;;
  "pr view") case "$*" in *files,url*) cat "$d/files.json" ;; *) cat "$d/view.json" ;; esac ;;
  "api graphql") case "$*" in *isMergeQueueEnabled*) cat "$d/queue.json" ;; *) cat "$d/graph.json" ;; esac ;;
  "api repos/"*) cat "$d/compare.json" ;;
  "run view") cat "$d/log.txt" ;;
  *) : ;;
esac
"#,
            dir = dir.display()
        );
        let path = dir.join("gh");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        FakeGh { dir }
    }
    fn program(&self) -> impl Fn() -> Result<Command, Failure> + '_ {
        move || Ok(Command::new(self.dir.join("gh")))
    }
    fn calls(&self) -> Vec<Vec<String>> {
        let text = std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default();
        text.split("---\n")
            .filter(|c| !c.is_empty())
            .map(|c| c.lines().map(String::from).collect())
            .collect()
    }
}

#[cfg(unix)]
impl Drop for FakeGh {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_merge_reads_again_then_runs_one_fixed_merge() {
    let gh = FakeGh::new(&view(), &graph(), "none");
    let merged = merge(&gh.program(), PR, "squash", HEAD, false).await.unwrap();
    assert_eq!(merged, json!({"base":"main","auto":false}));
    let calls = gh.calls();
    assert_eq!(calls.len(), 4);
    assert!(calls[2][2].contains("isMergeQueueEnabled"));
    assert_eq!(calls[0][..2], ["pr", "view"]);
    assert_eq!(calls[1][..2], ["api", "graphql"]);
    assert_eq!(calls[3], merge_args(&t(), Method::Squash, HEAD, false));

    // A branch that only takes merges from its queue: said, never added there under the name of a merge.
    std::fs::write(
        gh.dir.join("queue.json"),
        json!({"data":{"repository":{"pullRequest":{"id":"PR_kwDO1","url":PR,"isInMergeQueue":false,"isMergeQueueEnabled":true}}}})
            .to_string(),
    )
    .unwrap();
    let queued = merge(&gh.program(), PR, "squash", HEAD, false).await.unwrap_err();
    assert_eq!(queued.reason, "mergeQueue");
    assert!(!gh.calls()[4..].iter().any(|call| call[..2] == ["pr", "merge"]));
}

#[cfg(unix)]
#[tokio::test]
async fn a_merge_refused_by_the_gate_never_runs_gh_pr_merge() {
    let failing = failing_view();
    for (pr, method, head, reason) in [
        (failing, "squash", HEAD, "checksFailing"),
        (view(), "merge", HEAD, "methodNotAllowed"),
        (view(), "squash", "ffffffffffffffffffffffffffffffffffffffff", "headChanged"),
    ] {
        let gh = FakeGh::new(&pr, &graph(), "none");
        assert_eq!(merge(&gh.program(), PR, method, head, false).await.unwrap_err().reason, reason);
        assert!(gh.calls().iter().all(|call| call[..2] != ["pr", "merge"]), "{reason}");
    }
    // Refused before gh runs at all.
    let gh = FakeGh::new(&view(), &graph(), "none");
    assert_eq!(
        merge(&gh.program(), PR, "admin", HEAD, false).await.unwrap_err().reason,
        "invalidInput"
    );
    assert_eq!(
        merge(&gh.program(), PR, "squash", "HEAD", false).await.unwrap_err().reason,
        "invalidInput"
    );
    assert!(gh.calls().is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn a_refused_merge_says_a_fixed_sentence_and_never_echoes_gh() {
    let gh = FakeGh::new(&view(), &graph(), "pr merge");
    let failure = merge(&gh.program(), PR, "squash", HEAD, false).await.unwrap_err();
    assert_eq!(failure.reason, "ghRefused");
    assert!(failure.message.starts_with("GitHub didn’t merge the pull request."));
}

#[cfg(unix)]
#[tokio::test]
async fn the_page_lists_conflicting_files_only_when_github_says_it_conflicts() {
    let gh = FakeGh::new(&view(), &graph(), "none");
    let page = read_page(&gh.program(), &t()).await.unwrap();
    assert!(page["conflictFiles"].is_null());
    assert_eq!(gh.calls().len(), 2);
    let mut conflicting = view();
    conflicting["mergeable"] = json!("CONFLICTING");
    let gh = FakeGh::new(&conflicting, &graph(), "none");
    let page = read_page(&gh.program(), &t()).await.unwrap();
    assert_eq!(page["conflictFiles"], json!(["src/refund.ts"]));
    assert_eq!(gh.calls()[2], conflict_args(&t(), HEAD, "main"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_log_is_read_only_for_a_failing_check_of_this_pull_request() {
    let failing = failing_view();
    let gh = FakeGh::new(&failing, &graph(), "none");
    let log = check_log(&gh.program(), PR, 9).await.unwrap();
    assert_eq!(log["text"], "── Run tests\nfailure 0\nfailure 1\nfailure 2");
    assert_eq!(gh.calls()[1], log_args(&t(), 9));
    let gh = FakeGh::new(&failing, &graph(), "none");
    assert_eq!(check_log(&gh.program(), PR, 10).await.unwrap_err().reason, "checkNotFound");
    assert_eq!(gh.calls().len(), 1, "an unknown job reads no log");
    let gh = FakeGh::new(&view(), &graph(), "none");
    assert_eq!(
        check_log(&gh.program(), PR, 9).await.unwrap_err().reason,
        "checkNotFound",
        "a passing check has no log to send"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn writes_pass_the_words_as_one_argument() {
    let gh = FakeGh::new(&view(), &graph(), "none");
    reply(&gh.program(), PR, 501, "Fixed in 3b1.\n`--admin` is not a flag here")
        .await
        .unwrap();
    comment(&gh.program(), PR, "Thanks").await.unwrap();
    request_reviewers(&gh.program(), PR, &["grace".into()]).await.unwrap();
    let calls = gh.calls();
    // The fake splits on newlines: the body arrives as one argument whose words follow `body=`.
    assert_eq!(
        calls[0][..3],
        ["api", "--method=POST", "repos/acme-org/web.ui/pulls/128/comments/501/replies"]
    );
    assert_eq!(calls[0][3..], ["--raw-field=body=Fixed in 3b1.", "`--admin` is not a flag here"]);
    assert_eq!(calls[1], comment_args(&t(), "Thanks"));
    assert_eq!(calls[2], reviewer_args(&t(), &["grace".into()]));
    assert_eq!(reply(&gh.program(), PR, 0, "x").await.unwrap_err().reason, "invalidInput");
    assert_eq!(
        request_reviewers(&gh.program(), PR, &["a;rm".into()]).await.unwrap_err().reason,
        "invalidInput"
    );
    assert_eq!(gh.calls().len(), 3);
}

#[cfg(unix)]
#[tokio::test]
async fn updating_a_behind_branch_pins_the_head_and_never_rebases() {
    let mut pr = view();
    pr["mergeStateStatus"] = json!("BEHIND");
    let gh = FakeGh::new(&pr, &graph(), "none");
    change_pull(&gh.program(), PR, HEAD, "update").await.unwrap();
    assert_eq!(
        gh.calls(),
        vec![
            view_args(&t()),
            vec![
                "api".into(),
                "repos/acme-org/web.ui/pulls/128/update-branch".into(),
                "--method".into(),
                "PUT".into(),
                "-f".into(),
                format!("expected_head_sha={HEAD}"),
            ]
        ]
    );
    let refused = FakeGh::new(&pr, &graph(), "api repos/acme-org/web.ui/pulls/128/update-branch");
    let error = change_pull(&refused.program(), PR, HEAD, "update").await.unwrap_err();
    assert!(error.message.contains("protected"));
}

#[cfg(unix)]
#[tokio::test]
async fn draft_changes_are_explicit_in_both_directions() {
    for (draft, action) in [(true, "ready"), (false, "draft")] {
        let mut pr = view();
        pr["isDraft"] = json!(draft);
        let gh = FakeGh::new(&pr, &graph(), "none");
        change_pull(&gh.program(), PR, HEAD, action).await.unwrap();
        let mut args = vec!["pr", "ready", "128", "--repo", "acme-org/web.ui"];
        if !draft {
            args.push("--undo");
        }
        assert_eq!(gh.calls()[1], args);
        let refused = FakeGh::new(&pr, &graph(), "pr ready");
        assert_eq!(
            change_pull(&refused.program(), PR, HEAD, action).await.unwrap_err().reason,
            "ghRefused"
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn stale_or_invalid_changes_never_write() {
    let gh = FakeGh::new(&view(), &graph(), "none");
    for (head, action) in [(HEAD, "--force"), ("HEAD", "draft")] {
        assert!(change_pull(&gh.program(), PR, head, action).await.is_err());
    }
    assert!(gh.calls().is_empty());
    for (head, action) in [(HEAD, "ready"), (HEAD, "update"), (&"b".repeat(40), "draft")] {
        assert!(change_pull(&gh.program(), PR, head, action).await.is_err());
    }
    assert_eq!(gh.calls(), vec![view_args(&t()); 3]);
    for (field, value) in [("state", json!("CLOSED")), ("url", json!("elsewhere")), ("number", json!(9))] {
        let mut pr = view();
        pr[field] = value;
        let gh = FakeGh::new(&pr, &graph(), "none");
        assert!(change_pull(&gh.program(), PR, HEAD, "draft").await.is_err());
        assert_eq!(gh.calls().len(), 1);
    }
}

#[test]
fn incomplete_checks_cannot_look_green() {
    let mut pr = view();
    let check = pr["statusCheckRollup"][0].clone();
    pr["statusCheckRollup"] = json!(vec![check; 201]);
    assert_eq!(page(&t(), &bytes(&pr), &bytes(&graph())).unwrap()["checksUnknown"], true);
}

#[cfg(unix)]
#[tokio::test]
async fn only_people_who_can_push_are_writers() {
    let edges = json!([
        {"permission":"WRITE","node":{"login":"Linus"}},
        {"permission":"READ","node":{"login":"reader"}},
        {"permission":"TRIAGE","node":{"login":"triager"}},
        {"permission":"ADMIN","node":{"login":"stranger-admin"}},
    ]);
    let answer = json!({"data":{"repository":{"collaborators":{"edges":edges}}}});
    let gh = FakeGh::new(&view(), &answer, "none");
    let asked: Vec<String> = ["linus", "reader", "triager", "stranger", "ci[bot]"].map(String::from).to_vec();
    assert_eq!(writers(&gh.program(), PR, &asked).await.unwrap(), ["linus"]);
    assert_eq!(gh.calls()[0], writer_args(&t(), "linus"));
    assert_eq!(gh.calls()[0][5], "--raw-field=login=linus");
    // A read that fails, or an answer without the list (no push access), is never taken for "nobody".
    let refused = FakeGh::new(&view(), &answer, "api graphql");
    assert!(writers(&refused.program(), PR, &asked).await.is_err());
    let hidden = FakeGh::new(&view(), &json!({"data":{"repository":{"collaborators":null}}}), "none");
    assert!(writers(&hidden.program(), PR, &asked).await.is_err());
    for invalid in [vec![], vec!["a b".to_string()], vec!["-x".to_string()], vec!["a".to_string(); 21]] {
        assert_eq!(writers(&gh.program(), PR, &invalid).await.unwrap_err().reason, "invalidInput");
    }
}

/// The same page and writes on a GitHub Enterprise host: named to gh, and every address stays on it.
#[cfg(unix)]
#[tokio::test]
async fn an_enterprise_host_works_like_github_and_every_address_stays_on_it() {
    let url = "https://pages.acme.test/acme-org/web.ui/pull/128";
    crate::forge::remember("pages.acme.test");
    let there =
        |value: &Value| -> Value { serde_json::from_str(&value.to_string().replace("//github.com/", "//pages.acme.test/")).unwrap() };
    let gh = FakeGh::new(&there(&failing_view()), &graph(), "none");
    let t = target(url).unwrap();
    let page = read_page(&gh.program(), &t).await.unwrap();
    assert_eq!(
        (page["url"].as_str(), page["title"].as_str()),
        (Some(url), Some("Partial refunds for EU"))
    );
    assert_eq!(page["checks"][1]["job"], 9);
    check_log(&gh.program(), url, 9).await.unwrap();
    comment(&gh.program(), url, "Done.").await.unwrap();
    let calls = gh.calls();
    assert_eq!(calls[0], ["auth", "status", "--active", "--hostname", "pages.acme.test"]);
    for call in calls.iter().filter(|call| call.iter().any(|arg| arg == "--repo")) {
        let at = call.iter().position(|arg| arg == "--repo").unwrap();
        assert_eq!(call[at + 1], "pages.acme.test/acme-org/web.ui");
    }
    assert_eq!(calls.last().unwrap()[..2], ["pr", "comment"]);
    // A job of the same repository on github.com isn't this one's, nor the other way round.
    assert_eq!(
        actions_job(Some("https://github.com/acme-org/web.ui/actions/runs/7/job/9"), &t),
        None
    );
    assert_eq!(
        actions_job(Some("https://pages.acme.test/acme-org/web.ui/actions/runs/7/job/9"), &t),
        Some(9)
    );
    // An answer about github.com's pull request isn't this one.
    let other = FakeGh::new(&view(), &graph(), "none");
    assert!(read_page(&other.program(), &t).await.is_err());

    let ready = FakeGh::new(&there(&view()), &graph(), "none");
    merge(&ready.program(), url, "squash", HEAD, false).await.unwrap();
    assert_eq!(ready.calls().last().unwrap(), &merge_args(&t, Method::Squash, HEAD, false));
}
