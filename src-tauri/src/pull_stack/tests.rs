use super::*;

const PR: &str = "https://github.com/acme-org/web.ui/pull/13";
const HEAD: &str = "0123456789abcdef0123456789abcdef01234567";
const MERGE: &str = "89abcdef0123456789abcdef0123456789abcdef";

fn pull(number: u64, head: &str, base: &str) -> Value {
    json!({
        "number": number, "title": format!("Change {number}"), "url": format!("https://github.com/acme-org/web.ui/pull/{number}"),
        "state": "OPEN", "isDraft": false, "createdAt": format!("2026-12-{number}T10:00:00Z"), "closedAt": null,
        "baseRefName": base, "headRefName": head, "headRefOid": HEAD, "isCrossRepository": false, "mergeCommit": null,
    })
}

fn ended(mut pr: Value, state: &str, at: &str, parents: u64) -> Value {
    pr["state"] = json!(state);
    pr["closedAt"] = json!(at);
    if state == "MERGED" {
        pr["mergeCommit"] = json!({"oid": MERGE, "parents": {"totalCount": parents}});
    }
    pr
}

/// #13 goes into #12's branch.
fn upper() -> Value {
    let mut pr = pull(13, "vixentio/b", "vixentio/a");
    pr["viewerDidAuthor"] = json!(true);
    pr["baseRef"] = json!({"name": "vixentio/a"});
    pr
}

fn lower_one() -> Value {
    pull(12, "vixentio/a", "main")
}

#[cfg(unix)]
fn repo(pr: &Value) -> Value {
    json!({"data": {"repository": {"defaultBranchRef": {"name": "main"}, "pullRequest": pr}}})
}

#[cfg(unix)]
fn beside(below: Vec<Value>, above: Vec<Value>) -> Value {
    let count = above.len();
    json!({"data": {"repository": {"below": {"nodes": below}, "above": {"totalCount": count, "nodes": above}}}})
}

/// A stand-in `gh` that writes down its arguments and answers from files named for what was asked.
#[cfg(unix)]
struct FakeGh {
    dir: std::path::PathBuf,
}

#[cfg(unix)]
impl FakeGh {
    fn new(pr: &Value, near: &Value) -> Self {
        Self::with(pr, near, &Value::Null, "3", "main")
    }
    /// `started` answers a read of #12 by number, `behind` the compare, and `base` is what GitHub says after the write.
    fn with(pr: &Value, near: &Value, started: &Value, behind: &str, base: &str) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vixcode-fake-gh-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, text) in [
            ("one", repo(pr).to_string()),
            ("near", near.to_string()),
            ("started", repo(started).to_string()),
            ("behind", behind.to_string()),
            ("base", base.to_string()),
        ] {
            std::fs::write(dir.join(name), text).unwrap();
        }
        let script = format!(
            r#"#!/bin/sh
d='{dir}'
test "$GH_PROMPT_DISABLED" = 1 || exit 9
for a in "$@"; do printf '%s\n' "$a" >> "$d/calls"; done
echo --- >> "$d/calls"
case "$*" in
  *--method=PATCH*) test -s "$d/base" || exit 1; cat "$d/base" ;;
  *below:pullRequests*) cat "$d/near" ;;
  *--field=number=12*) cat "$d/started" ;;
  "api graphql"*) cat "$d/one" ;;
  "api repos/"*/compare/*) cat "$d/behind" ;;
  *) exit 1 ;;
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
    fn wrote(&self) -> bool {
        self.calls().iter().flatten().any(|a| a.contains("PATCH"))
    }
}

#[cfg(unix)]
impl Drop for FakeGh {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn argument_lists_are_fixed_and_carry_names_as_raw_fields() {
    let t = target(PR).unwrap();
    let one = one_args(&t, "13");
    assert_eq!(one[..2], ["api", "graphql"]);
    assert_eq!(
        one[3..],
        ["--raw-field=owner=acme-org", "--raw-field=name=web.ui", "--field=number=13"]
    );
    let near = near_args(&t, "vixentio/a", "vixentio/b");
    assert_eq!(near[5..], ["--raw-field=base=vixentio/a", "--raw-field=head=vixentio/b"]);
    for query in [&one[2], &near[2]] {
        assert!(query.starts_with("--raw-field=query=query($owner:String!") && !query.contains("mutation"));
    }
    assert_eq!(
        contains_args(&t, MERGE, HEAD),
        ["api", &format!("repos/acme-org/web.ui/compare/{MERGE}...{HEAD}"), "--jq=.behind_by"]
    );
    assert_eq!(
        retarget_args(&t, "main"),
        [
            "api",
            "--method=PATCH",
            "repos/acme-org/web.ui/pulls/13",
            "--raw-field=base=main",
            "--jq=.base.ref"
        ]
    );
}

#[test]
fn the_lower_one_is_the_open_one_or_the_one_that_ended_after_this_was_opened() {
    let one = upper();
    let number = |nodes: &[Value]| lower(&one, nodes).map(|p| p["number"].as_u64().unwrap());
    let closed = |n: u64, at: &str| ended(pull(n, "vixentio/a", "main"), "CLOSED", at, 0);
    let merged = |n: u64, at: &str| ended(pull(n, "vixentio/a", "main"), "MERGED", at, 1);
    assert_eq!(number(&[lower_one()]), Some(12));
    assert_eq!(
        number(&[merged(11, "2026-12-20T10:00:00Z"), lower_one()]),
        Some(12),
        "an open one wins"
    );
    assert_eq!(number(&[merged(12, "2026-12-20T10:00:00Z")]), Some(12));
    assert_eq!(
        number(&[closed(12, "2026-12-21T10:00:00Z"), merged(11, "2026-12-20T10:00:00Z")]),
        Some(11),
        "merged before closed"
    );
    assert_eq!(number(&[closed(12, "2026-12-20T10:00:00Z")]), Some(12));
    assert_eq!(
        number(&[merged(12, "2026-12-12T10:00:00Z")]),
        None,
        "it had ended before this one was opened"
    );
    // A long-lived branch, merged again and again.
    assert_eq!(
        number(&[merged(12, "2026-12-20T10:00:00Z"), merged(11, "2026-12-11T10:00:00Z")]),
        None
    );
    // A fork's branch only shares the name.
    let mut fork = lower_one();
    fork["isCrossRepository"] = json!(true);
    assert_eq!(number(&[fork]), None);
    assert_eq!(number(&[]), None);
}

#[cfg(unix)]
#[tokio::test]
async fn the_order_comes_from_githubs_base_and_head_branches() {
    let above = vec![pull(14, "vixentio/c", "vixentio/b"), pull(15, "vixentio/d", "vixentio/b")];
    let gh = FakeGh::new(&upper(), &beside(vec![lower_one()], above));
    let found = stack(&gh.program(), PR, None).await.unwrap();
    assert_eq!(
        found["below"],
        json!({"number": 12, "url": "https://github.com/acme-org/web.ui/pull/12", "title": "Change 12", "state": "open", "base": "main", "head": "vixentio/a"})
    );
    let numbers: Vec<_> = found["above"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["number"].as_u64().unwrap())
        .collect();
    assert_eq!((numbers, found["more"].as_u64()), (vec![14, 15], Some(0)));
    assert_eq!(
        (&found["mine"], &found["fork"], &found["baseGone"]),
        (&json!(true), &json!(false), &json!(false))
    );
    assert_eq!((&found["defaultBranch"], &found["carries"]), (&json!("main"), &Value::Null));
    let t = target(PR).unwrap();
    assert_eq!(gh.calls(), vec![one_args(&t, "13"), near_args(&t, "vixentio/a", "vixentio/b")]);
}

#[cfg(unix)]
#[tokio::test]
async fn the_default_branch_and_a_fork_are_never_part_of_an_order() {
    // Into main: a pull request from main is no lower one.
    let mut plain = upper();
    plain["baseRefName"] = json!("main");
    let gh = FakeGh::new(&plain, &beside(vec![pull(9, "main", "release")], vec![]));
    assert!(stack(&gh.program(), PR, None).await.unwrap()["below"].is_null());
    // From main into a release branch: every open pull request goes into main, and none of them builds on this.
    let mut release = upper();
    release["headRefName"] = json!("main");
    let gh = FakeGh::new(&release, &beside(vec![], vec![pull(14, "x", "main")]));
    let found = stack(&gh.program(), PR, None).await.unwrap();
    assert_eq!((&found["above"], &found["more"]), (&json!([]), &json!(0)));
    let mut fork = upper();
    fork["isCrossRepository"] = json!(true);
    let gh = FakeGh::new(&fork, &beside(vec![lower_one()], vec![pull(14, "x", "vixentio/b")]));
    let found = stack(&gh.program(), PR, None).await.unwrap();
    assert_eq!((&found["fork"], &found["above"]), (&json!(true), &json!([])));
}

#[cfg(unix)]
#[tokio::test]
async fn names_github_gives_that_are_not_plain_branches_stop_the_read_there() {
    for odd in ["-x", "a..b", "a b", "a\nb", "$(id)", ""] {
        let mut pr = upper();
        pr["baseRefName"] = json!(odd);
        let gh = FakeGh::new(&pr, &beside(vec![lower_one()], vec![]));
        let found = stack(&gh.program(), PR, None).await.unwrap();
        assert!(found["base"].is_null() && found["below"].is_null(), "{odd}");
        assert_eq!(gh.calls().len(), 1, "{odd}");
    }
    // An answer about another pull request, and a neighbour whose address isn't this repository's.
    let mut other = upper();
    other["url"] = json!("https://github.com/evil/web/pull/13");
    let gh = FakeGh::new(&other, &beside(vec![], vec![]));
    assert_eq!(stack(&gh.program(), PR, None).await.unwrap_err().reason, "ghUnavailable");
    let mut elsewhere = lower_one();
    elsewhere["url"] = json!("https://evil.example/pull/12");
    let gh = FakeGh::new(&upper(), &beside(vec![elsewhere], vec![]));
    assert!(stack(&gh.program(), PR, None).await.unwrap()["below"].is_null());
}

#[cfg(unix)]
#[tokio::test]
async fn after_a_squash_the_upper_one_says_whether_it_still_carries_the_lower_commits() {
    let mut moved = upper();
    moved["baseRefName"] = json!("main");
    let squashed = ended(lower_one(), "MERGED", "2026-12-20T10:00:00Z", 1);
    for (started, behind, carries) in [
        (squashed.clone(), "3", json!(true)),
        (squashed.clone(), "0", json!(false)),
        (squashed.clone(), "not a number", Value::Null),
        // A merge commit keeps the lower commits: they're on main too, so nothing extra shows.
        (ended(lower_one(), "MERGED", "2026-12-20T10:00:00Z", 2), "3", json!(false)),
        (lower_one(), "3", Value::Null),
    ] {
        let gh = FakeGh::with(&moved, &beside(vec![], vec![]), &started, behind, "main");
        let found = stack(&gh.program(), PR, Some(12)).await.unwrap();
        assert_eq!((&found["started"]["number"], &found["carries"]), (&json!(12), &carries), "{behind}");
    }
    // While GitHub itself says which one is below, the start isn't read.
    let gh = FakeGh::new(&upper(), &beside(vec![lower_one()], vec![]));
    let found = stack(&gh.program(), PR, Some(12)).await.unwrap();
    assert!(found["started"].is_null());
    assert_eq!(gh.calls().len(), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn a_move_reads_again_then_runs_one_fixed_write() {
    let merged = ended(lower_one(), "MERGED", "2026-12-20T10:00:00Z", 1);
    let gh = FakeGh::new(&upper(), &beside(vec![merged], vec![]));
    retarget(&gh.program(), PR, HEAD, "vixentio/a", "main").await.unwrap();
    let t = target(PR).unwrap();
    assert_eq!(
        gh.calls(),
        vec![
            one_args(&t, "13"),
            near_args(&t, "vixentio/a", "vixentio/b"),
            retarget_args(&t, "main")
        ]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_move_that_does_not_match_what_the_person_saw_never_writes() {
    let merged = || ended(lower_one(), "MERGED", "2026-12-20T10:00:00Z", 1);
    let with = |field: &str, value: Value| {
        let mut pr = upper();
        pr[field] = value;
        pr
    };
    let into = |base: &str| {
        let mut pr = merged();
        pr["baseRefName"] = json!(base);
        pr
    };
    for (pr, below, reason) in [
        (upper(), vec![lower_one()], "lowerOpen"),
        (upper(), vec![], "pullChanged"),
        // The lower one went somewhere else than the page said.
        (upper(), vec![into("vixentio/z")], "pullChanged"),
        (with("state", json!("CLOSED")), vec![merged()], "pullChanged"),
        (with("headRefOid", json!("b".repeat(40))), vec![merged()], "pullChanged"),
        (with("baseRefName", json!("main")), vec![merged()], "pullChanged"),
        (with("headRefName", json!("main")), vec![merged()], "pullChanged"),
    ] {
        let gh = FakeGh::new(&pr, &beside(below, vec![]));
        let error = retarget(&gh.program(), PR, HEAD, "vixentio/a", "main").await.unwrap_err();
        assert_eq!(error.reason, reason);
        assert!(!gh.wrote(), "{reason}");
    }
    // Refused before gh runs at all.
    let gh = FakeGh::new(&upper(), &beside(vec![merged()], vec![]));
    for (head, from, to) in [
        ("HEAD", "vixentio/a", "main"),
        (HEAD, "vixentio/a", "--admin"),
        (HEAD, "vixentio/a", "a b"),
        (HEAD, "$(id)", "main"),
        (HEAD, "main", "main"),
    ] {
        assert!(retarget(&gh.program(), PR, head, from, to).await.is_err());
    }
    assert!(
        retarget(&gh.program(), "https://github.com/a/b/pull/1;x", HEAD, "vixentio/a", "main")
            .await
            .is_err()
    );
    assert!(gh.calls().is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn a_refused_move_says_a_fixed_sentence() {
    let merged = ended(lower_one(), "MERGED", "2026-12-20T10:00:00Z", 1);
    // gh failed, or GitHub answered with another base than the one asked for.
    for base in ["", "vixentio/a"] {
        let gh = FakeGh::with(&upper(), &beside(vec![merged.clone()], vec![]), &Value::Null, "0", base);
        let error = retarget(&gh.program(), PR, HEAD, "vixentio/a", "main").await.unwrap_err();
        assert_eq!(error.reason, "ghRefused");
        assert!(error.message.starts_with("GitHub didn’t move the pull request."));
    }
}
