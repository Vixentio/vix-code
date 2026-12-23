use super::*;

const SHA: &str = "4f2a9c1e4f2a9c1e4f2a9c1e4f2a9c1e4f2a9c1e";

#[cfg(unix)]
fn repo(host: &str) -> Repository {
    forge::remember(host);
    Repository {
        host: host.into(),
        path: "group/sub/web".into(),
    }
}

/// The fields of GitLab's documented answer that are read here.
fn mr(host: &str) -> Value {
    json!({
        "iid": 7, "title": "Partial refunds", "description": "Words.", "state": "opened", "draft": false,
        "web_url": format!("https://{host}/group/sub/web/-/merge_requests/7"), "author": { "username": "ada.l" },
        "source_branch": "ada/refunds", "target_branch": "main", "sha": SHA, "updated_at": "2026-12-21T10:00:00.000Z",
        "has_conflicts": false, "detailed_merge_status": "mergeable", "user": { "can_merge": true },
        "head_pipeline": { "id": 31, "project_id": 5, "status": "success" },
    })
}

#[test]
fn only_gitlabs_own_form_of_an_address_on_a_projects_host_is_taken() {
    forge::remember("gitlab.form.test");
    let t = target("https://gitlab.form.test/group/sub/web/-/merge_requests/7").unwrap();
    assert_eq!((t.repo.path.as_str(), t.number), ("group/sub/web", 7));
    for bad in [
        "https://gitlab.unknown.test/group/web/-/merge_requests/7",
        "http://gitlab.form.test/group/web/-/merge_requests/7",
        "https://ada@gitlab.form.test/group/web/-/merge_requests/7",
        "https://gitlab.form.test:8443/group/web/-/merge_requests/7",
        "https://gitlab.form.test/web/-/merge_requests/7",
        "https://gitlab.form.test/group/../web/-/merge_requests/7",
        "https://gitlab.form.test/group/-web/-/merge_requests/7",
        "https://gitlab.form.test/group/we%2Fb/-/merge_requests/7",
        "https://gitlab.form.test/group/web/-/merge_requests/07",
        "https://gitlab.form.test/group/web/-/merge_requests/7/diffs",
        "https://gitlab.form.test/group/web/-/merge_requests/7?a=b",
        "https://gitlab.form.test/group/web/-/merge_requests/",
        "https://github.com/group/web/-/merge_requests/7",
    ] {
        assert!(target(bad).is_err(), "{bad}");
    }
}

#[test]
fn only_gitlabs_yes_with_a_passing_pipeline_may_merge() {
    let host = "gitlab.gate.test";
    assert_eq!(blocked(&mr(host)), None);
    let mut none = mr(host);
    none["head_pipeline"] = Value::Null;
    assert_eq!(blocked(&none), None, "a project without pipelines");
    for (field, value, reason) in [
        ("draft", json!(true), "pullDraft"),
        ("state", json!("merged"), "pullNotOpen"),
        ("state", json!("new word"), "pullNotOpen"),
        ("has_conflicts", json!(true), "mergeConflicts"),
        ("head_pipeline", json!({ "status": "failed" }), "checksFailing"),
        ("head_pipeline", json!({ "status": "running" }), "checksRunning"),
        ("head_pipeline", json!({ "status": "manual" }), "checksRunning"),
        ("head_pipeline", json!({ "status": "new word" }), "mergeUnknown"),
        ("detailed_merge_status", json!("not_approved"), "mergeBlocked"),
        ("detailed_merge_status", json!("new word"), "mergeBlocked"),
        ("detailed_merge_status", json!("checking"), "mergeUnknown"),
        ("detailed_merge_status", Value::Null, "mergeUnknown"),
        ("user", Value::Null, "mergeBlocked"),
    ] {
        let mut changed = mr(host);
        changed[field] = value;
        assert_eq!(blocked(&changed).map(|(reason, _)| reason), Some(reason), "{field}");
    }
}

#[test]
fn jobs_and_discussions_keep_their_words_and_nothing_they_should_not() {
    let read = |value: Value| job(&value).map(|j| (j["result"].as_str().unwrap().to_string(), j["note"].is_string()));
    assert_eq!(
        read(json!({ "name": "test", "status": "success" })),
        Some(("passing".into(), false))
    );
    assert_eq!(read(json!({ "name": "test", "status": "failed" })), Some(("failing".into(), false)));
    assert_eq!(
        read(json!({ "name": "lint", "status": "failed", "allow_failure": true })),
        Some(("skipped".into(), true))
    );
    assert_eq!(
        read(json!({ "name": "deploy", "status": "manual" })),
        Some(("skipped".into(), true))
    );
    assert_eq!(read(json!({ "name": "test", "status": "new word" })), None);
    let noted = json!({ "notes": [{ "system": true, "body": "added 1 commit" }] });
    assert!(discussion(&noted).is_none());
    let said = discussion(&json!({ "notes": [
        { "body": "Round\u{0}ing?", "author": { "username": "grace" }, "created_at": "2026-12-21T10:00:00Z", "resolvable": true, "resolved": true,
          "position": { "new_path": "src/a.ts", "new_line": 4 } },
        { "body": "Fixed.", "author": { "username": "a b" }, "resolvable": true, "resolved": true },
    ] }))
    .unwrap();
    assert_eq!(
        (said["path"].as_str(), said["line"].as_u64(), said["resolved"].as_bool()),
        (Some("src/a.ts"), Some(4), Some(true))
    );
    assert_eq!(said["comments"][0]["body"], "Rounding?");
    assert!(said["comments"][1]["author"].is_null());
    let outside = json!({ "notes": [{ "body": "x", "position": { "new_path": "../a", "new_line": 4 } }] });
    let outside = discussion(&outside).unwrap();
    assert!(outside["path"].is_null() && outside["line"].is_null());
}

#[cfg(unix)]
mod running {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A stand-in for glab (or gh): it logs its arguments and answers from files named after the path asked for.
    struct Fake(PathBuf);
    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    impl Fake {
        fn new(signed_in: bool) -> Self {
            let dir = std::env::temp_dir().join(format!("vixcode-glab-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let script = format!(
                "#!/bin/sh\ncd '{}'\nprintf '%s | %s\\n' \"$GITLAB_HOST\" \"$*\" >> calls\n[ -z \"$GITLAB_HOST\" ] || [ -z \"$GITLAB_TOKEN$GITLAB_ACCESS_TOKEN$OAUTH_TOKEN\" ] || exit 9\n\
                 [ \"$1\" = auth ] && exit {}\nname=$(printf '%s' \"$4\" | tr '/%?&=' '_____')\n\
                 case \"$*\" in *'--input -') cat > fed; name=\"$name.$6\";; esac\ncat \"$name\" 2>/dev/null || exit 1\n",
                dir.display(),
                i32::from(!signed_in)
            );
            std::fs::write(dir.join("glab"), script).unwrap();
            std::fs::set_permissions(dir.join("glab"), std::fs::Permissions::from_mode(0o755)).unwrap();
            Fake(dir)
        }
        fn answer(&self, path: &str, value: &Value) {
            std::fs::write(self.0.join(path.replace(['/', '%', '?', '&', '='], "_")), value.to_string()).unwrap();
        }
        fn program(&self) -> impl Fn() -> Result<Command, Failure> + '_ {
            || {
                let mut command = Command::new(self.0.join("glab"));
                for name in ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"] {
                    command.env(name, "test-value");
                }
                Ok(command)
            }
        }
        fn calls(&self) -> String {
            std::fs::read_to_string(self.0.join("calls")).unwrap_or_default()
        }
    }

    const ONE: &str = "projects/group%2Fsub%2Fweb/merge_requests/7";

    #[tokio::test]
    async fn the_lists_are_fixed_reads_of_one_project_without_a_token_of_the_environments() {
        let host = "gitlab.list.test";
        let glab = Fake::new(true);
        let open = "projects/group%2Fsub%2Fweb/merge_requests?state=opened&order_by=updated_at&per_page=50";
        let mut other = mr(host);
        other["iid"] = json!(8);
        glab.answer("user", &json!({ "username": "ada.l" }));
        glab.answer(open, &json!([mr(host), other]));
        glab.answer(&format!("{open}&author_username=ada.l"), &json!([mr(host)]));
        glab.answer(&format!("{open}&reviewer_username=ada.l"), &json!([]));
        let read = list(&glab.program(), &repo(host)).await.unwrap();
        // The one whose address names another number is left out.
        assert_eq!(read["pulls"].as_array().unwrap().len(), 1);
        assert_eq!(
            (&read["all"], &read["mine"], &read["review"]),
            (&json!([7]), &json!([7]), &json!([]))
        );
        assert_eq!(read["pulls"][0]["url"], format!("https://{host}/group/sub/web/-/merge_requests/7"));
        assert_eq!(
            glab.calls(),
            format!(
                "{host} | auth status --hostname {host}\n{host} | api --hostname {host} user\n{host} | api --hostname {host} {open}\n\
                 {host} | api --hostname {host} {open}&author_username=ada.l\n{host} | api --hostname {host} {open}&reviewer_username=ada.l\n"
            )
        );
        let out = Fake::new(false);
        let failure = list(&out.program(), &repo("gitlab.out.test")).await.unwrap_err();
        assert_eq!(failure.reason, "glabSignedOut");
        assert!(failure.message.contains("glab auth login --hostname gitlab.out.test"));
        assert_eq!(out.calls().lines().count(), 1, "a host without a sign-in is asked nothing");
    }

    #[tokio::test]
    async fn a_page_shows_what_was_read_and_says_what_was_not() {
        let host = "gitlab.page.test";
        let url = address(&repo(host), 7);
        let glab = Fake::new(true);
        glab.answer(ONE, &mr(host));
        glab.answer(
            "projects/5/pipelines/31/jobs?per_page=100",
            &json!([{ "name": "test", "status": "success" }]),
        );
        let page = read_page(&glab.program(), &url).await.unwrap();
        assert_eq!((page["state"].as_str(), page["pipeline"].as_str()), (Some("open"), Some("passing")));
        assert_eq!(page["jobs"][0]["name"], "test");
        assert!(page["blocked"].is_null() && page["discussions"].is_null());
        let mut moved = mr(host);
        moved["web_url"] = json!(format!("https://{host}/other/web/-/merge_requests/7"));
        glab.answer(ONE, &moved);
        assert!(read_page(&glab.program(), &url).await.is_err());
    }

    #[tokio::test]
    async fn a_merge_is_one_call_at_the_commit_seen_and_none_when_anything_is_in_the_way() {
        let host = "gitlab.merge.test";
        let url = address(&repo(host), 7);
        let glab = Fake::new(true);
        let merges = || glab.calls().lines().filter(|line| line.contains("/merge ")).count();
        glab.answer("projects/group%2Fsub%2Fweb", &json!({ "id": 5, "merge_trains_enabled": true }));
        glab.answer(ONE, &mr(host));
        assert_eq!(merge(&glab.program(), &url, SHA).await.unwrap_err().reason, "mergeTrain");
        glab.answer("projects/group%2Fsub%2Fweb", &json!({ "id": 5 }));
        assert_eq!(
            merge(&glab.program(), &url, &"a".repeat(40)).await.unwrap_err().reason,
            "headChanged"
        );
        let mut waits = mr(host);
        waits["detailed_merge_status"] = json!("not_approved");
        glab.answer(ONE, &waits);
        assert_eq!(merge(&glab.program(), &url, SHA).await.unwrap_err().reason, "mergeBlocked");
        assert_eq!(merges(), 0);
        glab.answer(ONE, &mr(host));
        assert_eq!(merge(&glab.program(), &url, SHA).await.unwrap_err().reason, "glabRefused");
        glab.answer(&format!("{ONE}/merge"), &json!({ "state": "opened" }));
        assert_eq!(merge(&glab.program(), &url, SHA).await.unwrap_err().reason, "glabRefused");
        glab.answer(&format!("{ONE}/merge"), &json!({ "state": "merged" }));
        merge(&glab.program(), &url, SHA).await.unwrap();
        assert_eq!(merges(), 3);
        assert!(glab.calls().ends_with(&format!(
            "{host} | api --hostname {host} {ONE}/merge --method PUT --raw-field sha={SHA}\n"
        )));
    }

    #[tokio::test]
    async fn a_comment_is_posted_once_from_standard_input_and_never_runs_a_command_of_gitlabs() {
        let host = "gitlab.comment.test";
        let url = address(&repo(host), 7);
        let glab = Fake::new(true);
        let words = "--method DELETE $(touch x)\r\n/merge\n  /close";
        assert_eq!(comment(&glab.program(), &url, None, words).await.unwrap_err().reason, "glabRefused");
        glab.answer(&format!("{ONE}/notes.POST"), &json!({ "id": 9 }));
        comment(&glab.program(), &url, None, words).await.unwrap();
        let sent: Value = serde_json::from_slice(&std::fs::read(glab.0.join("fed")).unwrap()).unwrap();
        assert_eq!(sent, json!({ "body": "--method DELETE $(touch x)\n\\/merge\n  \\/close" }));
        let call = format!("{host} | api --hostname {host} {ONE}/notes --method POST --header Content-Type: application/json --input -");
        assert_eq!(glab.calls().lines().filter(|line| *line == call).count(), 2);
        assert!(!glab.calls().contains("DELETE"));
        for bad in ["  ", "a\0b"] {
            assert!(comment(&glab.program(), &url, None, bad).await.is_err());
        }
        assert!(
            comment(&glab.program(), "https://gitlab.nobody.test/a/b/-/merge_requests/7", None, "Hi")
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_reply_goes_to_its_own_discussion() {
        let host = "gitlab.replies.test";
        let url = address(&repo(host), 7);
        let glab = Fake::new(true);
        let id = "6a9c1750b37d513a43987b574953fceb50b03ce7";
        for bad in [
            "",
            "notes",
            "../notes",
            "6A9C1750B37D513A43987B574953FCEB50B03CE7",
            &format!("{id}/notes"),
        ] {
            let failure = comment(&glab.program(), &url, Some(bad), "Yes").await.unwrap_err();
            assert_eq!(failure.reason, "invalidInput", "{bad:?}");
        }
        assert_eq!(glab.calls(), "");
        glab.answer(&format!("{ONE}/discussions/{id}/notes.POST"), &json!({ "id": 9 }));
        comment(&glab.program(), &url, Some(id), "Per line.\n/resolve").await.unwrap();
        let sent: Value = serde_json::from_slice(&std::fs::read(glab.0.join("fed")).unwrap()).unwrap();
        assert_eq!(sent, json!({ "body": "Per line.\n\\/resolve" }));
        // Only a discussion says where a reply goes.
        let note = |single: Value| discussion(&json!({ "id": id, "individual_note": single, "notes": [{ "body": "Why?" }] })).unwrap();
        assert_eq!(note(json!(false))["id"], id);
        assert!(note(json!(true))["id"].is_null() && note(Value::Null)["id"].is_null());
    }

    #[tokio::test]
    async fn reviewers_join_those_asked_already_and_one_gitlab_left_out_is_said() {
        let host = "gitlab.reviewers.test";
        let url = address(&repo(host), 7);
        let glab = Fake::new(true);
        let ask = async |names: &[&str]| {
            let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
            request_reviewers(&glab.program(), &url, &names)
                .await
                .map_err(|failure| failure.reason)
        };
        let with = |people: Value| {
            let mut one = mr(host);
            one["reviewers"] = people;
            one
        };
        for bad in [&["--method"][..], &["a b"], &["ada;x"], &["../x"], &[], &["a&state=all"]] {
            assert_eq!(ask(bad).await.unwrap_err(), "invalidInput", "{bad:?}");
        }
        assert_eq!(glab.calls(), "");
        let users = |name: &str| format!("projects/group%2Fsub%2Fweb/users?search={name}&per_page=100");
        // A name that only starts alike, or someone blocked, isn't the person meant.
        glab.answer(
            &users("grace"),
            &json!([{ "id": 1, "username": "grace2", "state": "active" }, { "id": 2, "username": "grace", "state": "blocked" }]),
        );
        assert_eq!(ask(&["grace"]).await.unwrap_err(), "invalidInput");
        glab.answer(&users("grace"), &json!([{ "id": 3, "username": "Grace", "state": "active" }]));
        glab.answer(ONE, &mr(host));
        assert_eq!(ask(&["grace"]).await.unwrap_err(), "glabUnavailable", "the list isn’t known");
        assert!(!glab.calls().contains("PUT"));
        glab.answer(ONE, &with(json!([{ "id": 2, "username": "mira" }])));
        glab.answer(&format!("{ONE}.PUT"), &with(json!([{ "id": 3, "username": "grace" }])));
        assert_eq!(ask(&["@grace", "Grace"]).await.unwrap_err(), "reviewersNotKept");
        glab.answer(
            &format!("{ONE}.PUT"),
            &with(json!([{ "id": 2, "username": "mira" }, { "id": 3, "username": "grace" }])),
        );
        ask(&["grace"]).await.unwrap();
        let sent: Value = serde_json::from_slice(&std::fs::read(glab.0.join("fed")).unwrap()).unwrap();
        assert_eq!(sent, json!({ "reviewer_ids": [2, 3] }));
        assert_eq!(
            read_page(&glab.program(), &url).await.unwrap()["reviewers"],
            json!(["mira"]),
            "the page names who GitLab says"
        );
    }

    #[tokio::test]
    async fn a_projects_host_is_gitlabs_by_its_name_or_when_glab_alone_is_signed_in_there() {
        let dir = std::env::temp_dir().join(format!("vixcode-glab-repo-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .args(args)
                .current_dir(&dir)
                .status()
                .unwrap()
                .success());
        };
        git(&["init", "-q"]);
        let (yes, no) = (Fake::new(true), Fake::new(false));
        let never = || -> Result<Command, Failure> { panic!("nothing may run") };
        git(&["config", "remote.origin.url", "git@gitlab.com:group/sub/web.git"]);
        let found = of_project(&never, &yes.program(), &dir).await.unwrap().unwrap();
        assert_eq!((found.host.as_str(), found.path.as_str()), ("gitlab.com", "group/sub/web"));
        assert_eq!(
            publishes_with(&never, &never, &dir, false, false).await.unwrap_err().reason,
            "unsupportedHost",
            "nothing is pushed"
        );
        publishes_with(&never, &never, &dir, true, false).await.unwrap();
        git(&["config", "remote.origin.url", "https://bitbucket.org/acme/web.git"]);
        assert!(publishes_with(&never, &never, &dir, true, false).await.is_err());
        publishes_with(&never, &never, &dir, false, true).await.unwrap();
        git(&["config", "remote.origin.url", "git@code.neither.test:group/web.git"]);
        assert!(of_project(&no.program(), &no.program(), &dir).await.unwrap().is_none());
        publishes_with(&no.program(), &no.program(), &dir, false, false).await.unwrap();
        git(&["config", "remote.origin.url", "git@code.lab.test:group/web.git"]);
        assert!(of_project(&no.program(), &yes.program(), &dir).await.unwrap().is_some());
        assert_eq!(
            publishes_with(&no.program(), &yes.program(), &dir, false, false)
                .await
                .unwrap_err()
                .reason,
            "unsupportedHost"
        );
        git(&["config", "remote.origin.url", "git@code.hub.test:group/web.git"]);
        assert!(of_project(&yes.program(), &never, &dir).await.unwrap().is_none());
        for remote in ["git@github.com:acme/web.git", "https://ada@bitbucket.org/acme/web.git"] {
            git(&["config", "remote.origin.url", remote]);
            assert!(of_project(&never, &never, &dir).await.unwrap().is_none(), "{remote}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
