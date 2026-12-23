use super::*;
use std::{os::unix::fs::PermissionsExt, path::PathBuf};

/// A project folder with an origin, and a stand-in `gh` and `glab` beside it that note what they were asked.
struct Stand(PathBuf);

impl Stand {
    fn new(origin: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("vix-reply-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let stand = Stand(dir);
        stand.origin(origin);
        stand
    }

    fn origin(&self, origin: &str) {
        for args in [vec!["init", "-q"], vec!["config", "remote.origin.url", origin]] {
            assert!(std::process::Command::new("git")
                .args(args)
                .current_dir(&self.0)
                .status()
                .unwrap()
                .success());
        }
    }

    /// A program whose `case` has these arms over its whole command line. `$0.log` has every command line, and `$0.in` what it
    /// was given on standard input.
    fn program(&self, name: &str, arms: &str) -> impl Fn() -> Result<Command, Failure> {
        let path = self.0.join(name);
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$0.log\"\ncase \"$*\" in\n  'auth status'*) exit 0 ;;\n{arms}\n  *) exit 3 ;;\nesac\n"
        );
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        move || Ok(Command::new(&path))
    }

    fn file(&self, name: &str) -> String {
        std::fs::read_to_string(self.0.join(name)).unwrap_or_default()
    }

    fn asked(&self, name: &str, words: &str) -> usize {
        self.file(&format!("{name}.log"))
            .lines()
            .filter(|line| line.contains(words))
            .count()
    }
}

impl Drop for Stand {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn none() -> Result<Command, Failure> {
    Err(Failure::new("missing", "not here"))
}

fn at(source: Source, repo: &str, number: u64) -> IssueAt {
    IssueAt {
        source,
        repo: repo.into(),
        number,
    }
}

const POST: &str = "  'issue comment 12 --repo acme/web --body-file -') cat > \"$0.in\" ;;";

fn view(state: &str, comments: Value) -> String {
    let issue = json!({ "number": 12, "url": "https://github.com/acme/web/issues/12", "state": state, "comments": comments });
    let text = issue.to_string().replace('\'', "'\\''");
    format!("  'issue view 12 --repo acme/web --json number,url,state,comments') printf '%s' '{text}' ;;")
}

#[tokio::test]
async fn a_comment_goes_to_gh_on_standard_input_as_it_was_written() {
    let stand = Stand::new("git@github.com:acme/web.git");
    let words = "--close; $(touch pwned) `id` 'quoted' \"and\"\n-R evil/web\n/close";
    let tools = Tools {
        gh: stand.program("gh", &format!("{}\n{POST}", view("OPEN", json!([])))),
        glab: none,
    };
    let place = tools.place(&stand.0, &at(Source::GitHub, "acme/web", 12)).await.unwrap();
    let now = tools.comment(&place, words).await.unwrap();
    assert_eq!(
        now,
        IssueNow {
            url: "https://github.com/acme/web/issues/12".into(),
            open: true,
            posted: true
        }
    );
    assert_eq!(stand.file("gh.in"), words);
    assert!(!stand.file("gh.log").contains("evil") && !stand.0.join("pwned").exists());
}

#[tokio::test]
async fn the_same_words_are_posted_once_even_after_an_unclear_failure() {
    let stand = Stand::new("git@github.com:acme/web.git");
    // GitHub took the comment, and gh's answer was lost on the way back.
    let said = json!([{ "viewerDidAuthor": true, "body": "Done.\r\n" }]);
    let arms = format!(
        "  'issue view'*) if [ -f \"$0.in\" ]; then printf '%s' '{}'; else printf '%s' '{}'; fi ;;\n  'issue comment'*) cat > \"$0.in\"; exit 1 ;;",
        json!({ "number": 12, "url": "https://github.com/acme/web/issues/12", "state": "OPEN", "comments": said }),
        json!({ "number": 12, "url": "https://github.com/acme/web/issues/12", "state": "OPEN", "comments": [] }),
    );
    let tools = Tools {
        gh: stand.program("gh", &arms),
        glab: none,
    };
    let place = tools.place(&stand.0, &at(Source::GitHub, "acme/web", 12)).await.unwrap();
    assert_eq!(tools.comment(&place, "Done.").await.unwrap_err().reason, "issueUnsure");
    assert!(tools.read(&place, Some("Done.")).await.unwrap().posted);
    assert!(tools.comment(&place, "Done.").await.unwrap().posted);
    assert_eq!(stand.asked("gh", "issue comment"), 1);
}

#[tokio::test]
async fn someone_elses_same_words_are_not_the_persons() {
    let stand = Stand::new("git@github.com:acme/web.git");
    let tools = Tools {
        gh: stand.program("gh", &view("CLOSED", json!([{ "viewerDidAuthor": false, "body": "Done." }]))),
        glab: none,
    };
    let place = tools.place(&stand.0, &at(Source::GitHub, "acme/web", 12)).await.unwrap();
    let now = tools.read(&place, Some("Done.")).await.unwrap();
    assert!(!now.posted && !now.open);
}

#[tokio::test]
async fn only_an_issue_of_the_projects_own_repository_is_reached() {
    let stand = Stand::new("git@github.com:acme/web.git");
    let tools = Tools {
        gh: stand.program("gh", "  *) exit 0 ;;"),
        glab: stand.program("glab", "  *) exit 0 ;;"),
    };
    for (source, repo) in [
        (Source::GitHub, "evil/web"),
        (Source::GitHub, "github.evil.test/acme/web"),
        (Source::GitHub, "--repo=evil/web"),
        (Source::GitHub, "acme/web/../../evil/web"),
        (Source::GitHub, "acme/web;id"),
        (Source::GitLab, "acme/web"),
    ] {
        let refused = tools.place(&stand.0, &at(source, repo, 12)).await.unwrap_err();
        assert_eq!(refused.reason, "issueElsewhere", "{repo}");
    }
    assert_eq!(
        tools.place(&stand.0, &at(Source::GitHub, "acme/web", 0)).await.unwrap_err().reason,
        "invalidInput"
    );
    // The origin moved since the request started.
    stand.origin("git@github.com:acme/other.git");
    assert_eq!(
        tools.place(&stand.0, &at(Source::GitHub, "acme/web", 12)).await.unwrap_err().reason,
        "issueElsewhere"
    );
    for odd in [
        "git@evil.test\u{200b}:acme/web.git",
        "https://github.com@evil.test/acme/web.git",
        "https://-x.test/acme/web",
        "git@127.0.0.1:acme/web.git",
    ] {
        stand.origin(odd);
        assert!(tools.place(&stand.0, &at(Source::GitHub, "acme/web", 12)).await.is_err(), "{odd}");
    }
    assert!(!stand.file("gh.log").contains("issue"));
}

#[tokio::test]
async fn a_pull_requests_number_is_not_an_issue_and_a_secret_is_not_posted() {
    let stand = Stand::new("git@github.com:acme/web.git");
    let pull = json!({ "number": 12, "url": "https://github.com/acme/web/pull/12", "state": "OPEN", "comments": [] });
    let tools = Tools {
        gh: stand.program("gh", &format!("  'issue view'*) printf '%s' '{pull}' ;;\n{POST}")),
        glab: none,
    };
    let place = tools.place(&stand.0, &at(Source::GitHub, "acme/web", 12)).await.unwrap();
    assert_eq!(tools.comment(&place, "Done.").await.unwrap_err().reason, "issueUnreadable");
    let secret = format!("Done with ghp_{}", "a1B2".repeat(9));
    assert_eq!(tools.comment(&place, &secret).await.unwrap_err().reason, "holdsSecret");
    for bad in ["", "  \n ", "a\0b"] {
        assert_eq!(tools.comment(&place, bad).await.unwrap_err().reason, "invalidInput");
    }
    assert_eq!(stand.asked("gh", "issue comment"), 0);
}

#[tokio::test]
async fn an_issue_closes_only_once_its_pull_request_is_merged() {
    let stand = Stand::new("git@github.com:acme/web.git");
    let arms = |state: &str| {
        format!(
            "  'pr view 7 --repo acme/web --json state') printf '%s' '{{\"state\":\"{state}\"}}' ;;\n{}\n  'issue close 12 --repo acme/web') exit 0 ;;",
            view("OPEN", json!([]))
        )
    };
    let here = Place {
        source: Source::GitHub,
        repo: Repository {
            host: "github.com".into(),
            path: "acme/web".into(),
        },
        number: 12,
    };
    let pull = "https://github.com/acme/web/pull/7";
    let tools = Tools {
        gh: stand.program("gh", &arms("OPEN")),
        glab: none,
    };
    assert_eq!(tools.close(&here, pull).await.unwrap_err().reason, "pullNotMerged");
    for other in [
        "https://github.com/evil/web/pull/7",
        "https://github.com/acme/web/issues/7",
        "--web",
    ] {
        assert_eq!(tools.close(&here, other).await.unwrap_err().reason, "invalidInput", "{other}");
    }
    assert_eq!(stand.asked("gh", "issue close"), 0);
    let tools = Tools {
        gh: stand.program("gh", &arms("MERGED")),
        glab: none,
    };
    assert!(!tools.close(&here, pull).await.unwrap().open);
    assert_eq!(stand.asked("gh", "issue close"), 1);
}

#[tokio::test]
async fn a_gitlab_issue_is_reached_through_glab_with_its_words_as_json() {
    let stand = Stand::new("git@gitlab.com:group/sub/web.git");
    let path = "projects/group%2Fsub%2Fweb/issues/12";
    let issue = json!({ "iid": 12, "state": "opened", "web_url": "https://gitlab.com/group/sub/web/-/work_items/12" });
    let arms = format!(
        "  'api --hostname gitlab.com user') printf '%s' '{{\"username\":\"ada\"}}' ;;
  'api --hostname gitlab.com {path}') printf '%s' '{issue}' ;;
  'api --hostname gitlab.com {path}/notes?sort=desc&order_by=created_at&per_page=100') printf '%s' '[{{\"system\":true,\"author\":{{\"username\":\"ada\"}},\"body\":\"closed\"}}]' ;;
  'api --hostname gitlab.com {path}/notes --method POST --header Content-Type: application/json --input -') cat > \"$0.in\"; printf '%s' '{{\"id\":302}}' ;;
  'api --hostname gitlab.com projects/group%2Fsub%2Fweb/merge_requests/7') printf '%s' '{{\"iid\":7,\"state\":\"merged\",\"web_url\":\"https://gitlab.com/group/sub/web/-/merge_requests/7\"}}' ;;
  'api --hostname gitlab.com {path} --method PUT --header Content-Type: application/json --input -') cat > \"$0.closed\"; printf '%s' '{{\"state\":\"closed\"}}' ;;"
    );
    let tools = Tools {
        gh: none,
        glab: stand.program("glab", &arms),
    };
    let place = tools
        .place(&stand.0, &at(Source::GitLab, "gitlab.com/group/sub/web", 12))
        .await
        .unwrap();
    let now = tools.comment(&place, "Done.\n/close\n  /assign @evil").await.unwrap();
    assert_eq!(now.url, "https://gitlab.com/group/sub/web/-/issues/12");
    let sent: Value = serde_json::from_str(&stand.file("glab.in")).unwrap();
    assert_eq!(sent, json!({ "body": "Done.\n\\/close\n  \\/assign @evil" }));
    let elsewhere = "https://gitlab.com/group/other/-/merge_requests/7";
    assert_eq!(tools.close(&place, elsewhere).await.unwrap_err().reason, "invalidInput");
    let merged = "https://gitlab.com/group/sub/web/-/merge_requests/7";
    assert!(!tools.close(&place, merged).await.unwrap().open);
    assert_eq!(stand.file("glab.closed"), "{\"state_event\":\"close\"}");
}
