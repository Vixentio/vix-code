use super::*;
use crate::{publish::pull_request_url, pull_request::target};

#[test]
fn a_host_is_a_plain_name_and_never_this_computer() {
    for good in [
        "github.com",
        "git.acme.com",
        "acme.ghe.com",
        "ghe.corp.acme-group.io",
        "git.acme.internal",
    ] {
        assert!(is_host(good), "{good}");
    }
    let long = format!("{}.com", "a".repeat(64));
    for bad in [
        "",
        "localhost",
        "git.localhost",
        "macbook.local",
        "localhost.localdomain",
        "host.docker.internal",
        "127.0.0.1",
        "2130706433",
        "0x7f.0x1",
        "10.0.0.7",
        "[::1]",
        "::1",
        "ghe",
        "git.acme.com:8443",
        "ada@git.acme.com",
        "git.acme.com.",
        ".acme.com",
        "git..com",
        "-git.acme.com",
        "git-.acme.com",
        "Git.acme.com",
        "gít.acme.com",
        "git.acme.com/x",
        "git.acme.com\n",
        &long,
    ] {
        assert!(!is_host(bad), "{bad}");
    }
}

#[test]
fn the_repository_is_read_from_every_form_an_origin_takes() {
    let of = |remote: &str| repository_of(remote).map(|r| (r.host, r.path));
    let is = |host: &str, path: &str| Some((host.to_string(), path.to_string()));
    for remote in [
        "https://git.acme.com/web/shop.git",
        "https://Git.Acme.com/web/shop/",
        "git@git.acme.com:web/shop.git",
        "ssh://git@git.acme.com/web/shop.git",
        "ssh://git@git.acme.com:2222/web/shop",
    ] {
        assert_eq!(of(remote), is("git.acme.com", "web/shop"), "{remote}");
    }
    assert_eq!(of("ssh://git@ssh.github.com:443/org/project.git"), is(GITHUB, "org/project"));
    for remote in [
        // gh takes no port, so it would ask another server than the one the origin names.
        "https://git.acme.com:8443/web/shop.git",
        "https://localhost/web/shop.git",
        "https://127.0.0.1/web/shop.git",
        "git@work:web/shop.git",
        "https://git.acme.com/",
        "file:///srv/shop.git",
    ] {
        assert_eq!(of(remote), None, "{remote}");
    }
    let ghe = repository_of("git@git.acme.com:web/shop.git").unwrap();
    assert_eq!(ghe.argument(), "git.acme.com/web/shop");
    assert_eq!(ghe.pull(4), "https://git.acme.com/web/shop/pull/4");
    assert_eq!(ghe.issue(9), "https://git.acme.com/web/shop/issues/9");
    assert_eq!(
        repository_of("https://github.com/org/project.git").unwrap().argument(),
        "org/project"
    );
}

#[test]
fn a_link_is_taken_only_on_a_host_a_projects_origin_named() {
    let link = "https://links.acme.test/web/shop/pull/4";
    assert_eq!(pull_request_url(link).unwrap_err().reason, "invalidInput");
    remember("links.acme.test");
    assert_eq!(pull_request_url(link).unwrap(), link);
    let t = target(link).unwrap();
    assert_eq!(
        (t.host.as_str(), t.place().as_str()),
        ("links.acme.test", "links.acme.test/web/shop")
    );
    assert_eq!(
        (t.repo(), t.pull(5)),
        ("web/shop".into(), "https://links.acme.test/web/shop/pull/5".into())
    );
    // A company's managed logins, and the same strict form as github.com's.
    assert!(pull_request_url("https://links.acme.test/ada_acme/shop/pull/4").is_ok());
    for bad in [
        "http://links.acme.test/web/shop/pull/4",
        "https://links.acme.test:443/web/shop/pull/4",
        "https://ada@links.acme.test/web/shop/pull/4",
        "https://links.acme.test.evil.test/web/shop/pull/4",
        "https://LINKS.acme.test/web/shop/pull/4",
        "https://links.acme.test/web/shop/pull/4?x",
        "https://links.acme.test/web/../pull/4",
        "https://github.com/ada_acme/shop/pull/4",
    ] {
        assert!(pull_request_url(bad).is_err(), "{bad}");
    }
    remember("127.0.0.1");
    remember("localhost");
    assert!(!known("127.0.0.1") && !known("localhost"));
}

#[test]
fn a_host_that_isnt_github_is_known_by_its_name_whatever_form_the_address_takes() {
    for (remote, name) in [
        ("https://ada@bitbucket.org/acme/web.git", Some("Bitbucket")),
        ("git@bitbucket.org:acme/web.git", Some("Bitbucket")),
        ("https://acme@dev.azure.com/acme/shop/_git/web", Some("Azure DevOps")),
        ("git@ssh.dev.azure.com:v3/acme/shop/web", Some("Azure DevOps")),
        ("https://acme.visualstudio.com/shop/_git/web", Some("Azure DevOps")),
        ("acme@vs-ssh.visualstudio.com:v3/acme/shop/web", Some("Azure DevOps")),
        ("https://gitlab.com/group/sub/web.git", Some("GitLab")),
        ("ssh://git@gitlab.acme.com:2222/group/web.git", Some("GitLab")),
        ("https://github.com/bitbucket.org/web.git", None),
        ("git@github.com:gitlab.com/web.git", None),
        ("https://git.acme.com/web/shop.git", None),
        ("https://notbitbucket.org/web/shop.git", None),
        ("/srv/bitbucket.org/web.git", None),
        ("", None),
    ] {
        assert_eq!(elsewhere(remote), name, "{remote}");
    }
}

#[cfg(unix)]
mod running {
    use super::*;
    use crate::pull_request::{gh_run, read};
    use std::os::unix::fs::PermissionsExt;

    struct Fake(std::path::PathBuf);
    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    impl Fake {
        fn new(script: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("vixcode-forge-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("gh");
            let log = dir.join("calls");
            std::fs::write(
                &path,
                format!(
                    "#!/bin/sh\nprintf '%s | %s\\n' \"$GH_HOST\" \"$*\" >> '{}'\n{script}\n",
                    log.display()
                ),
            )
            .unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            Fake(dir)
        }
        fn program(&self) -> impl Fn() -> Result<Command, Failure> + '_ {
            || {
                let mut command = Command::new(self.0.join("gh"));
                command
                    .env("GH_ENTERPRISE_TOKEN", "test-value")
                    .env("GITHUB_ENTERPRISE_TOKEN", "test-value");
                Ok(command)
            }
        }
        fn calls(&self) -> String {
            std::fs::read_to_string(self.0.join("calls")).unwrap_or_default()
        }
    }

    #[tokio::test]
    async fn another_host_is_asked_only_once_gh_says_it_is_signed_in_there() {
        let out = Fake::new("[ \"$1\" = auth ] && exit 1; echo reached");
        let failure = gh_run(&out.program(), "out.acme.test", vec!["pr".into()], read(5))
            .await
            .unwrap_err();
        assert_eq!(failure.reason, "ghSignedOut");
        assert!(failure.message.contains("gh auth login --hostname out.acme.test"));
        assert_eq!(out.calls(), "out.acme.test | auth status --active --hostname out.acme.test\n");

        let signed_in = Fake::new("[ -z \"$GH_ENTERPRISE_TOKEN$GITHUB_ENTERPRISE_TOKEN\" ] || exit 9\necho reached");
        for _ in 0..2 {
            let (bytes, _) = gh_run(&signed_in.program(), "in.acme.test", vec!["pr".into()], read(5))
                .await
                .unwrap();
            assert_eq!(bytes, b"reached\n");
        }
        // Checked once for a page's several runs.
        assert_eq!(
            signed_in.calls(),
            "in.acme.test | auth status --active --hostname in.acme.test\nin.acme.test | pr\nin.acme.test | pr\n"
        );
        // github.com is never checked first: gh says so itself.
        let home = Fake::new("echo reached");
        gh_run(&home.program(), GITHUB, vec!["pr".into()], read(5)).await.unwrap();
        assert_eq!(home.calls(), "github.com | pr\n");
    }

    #[tokio::test]
    async fn a_projects_origin_names_its_host_and_what_to_do_when_gh_is_not_signed_in() {
        let dir = std::env::temp_dir().join(format!("vixcode-forge-repo-{}", uuid::Uuid::new_v4()));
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
        git(&["config", "remote.origin.url", "git@project.acme.test:web/shop.git"]);
        let none = || Failure::new("noGitHub", "No GitHub here.");
        let out = Fake::new("exit 1");
        let failure = github(&out.program(), &dir, none).await.unwrap_err();
        assert_eq!(failure.reason, "ghSignedOut");
        assert!(failure.message.starts_with("This project’s origin is on project.acme.test."));
        assert!(known("project.acme.test"));
        let signed_in = Fake::new("exit 0");
        let repo = github(&signed_in.program(), &dir, none).await.unwrap();
        assert_eq!(repo.argument(), "project.acme.test/web/shop");
        // Not a repository gh could name, and no host at all.
        for remote in ["git@project.acme.test:group/sub/shop.git", "git@work:web/shop.git"] {
            git(&["config", "remote.origin.url", remote]);
            assert_eq!(
                github(&signed_in.program(), &dir, none).await.unwrap_err().reason,
                "noGitHub",
                "{remote}"
            );
        }
        // A host known not to be GitHub is said by name, with what works, before gh is asked anything.
        let never = || -> Result<Command, Failure> { panic!("gh must not run") };
        for (remote, name) in [
            ("https://ada:secret-value@bitbucket.org/acme/web.git", "Bitbucket"),
            ("https://acme@dev.azure.com/acme/shop/_git/web", "Azure DevOps"),
        ] {
            git(&["config", "remote.origin.url", remote]);
            let list = github(&never, &dir, none).await.unwrap_err();
            assert_eq!(named(&dir).await, Some(name));
            let publish = no_publish(name);
            assert_eq!((list.reason.as_str(), publish.reason.as_str()), ("noGitHub", "unsupportedHost"));
            for failure in [list, publish] {
                assert!(failure.message.starts_with(&format!("This project is on {name}.")));
                assert!(!failure.message.contains("ada") && !failure.message.contains("secret-value"));
            }
        }
        // Any other host, and a project without an origin, are the engine's to check.
        git(&["config", "remote.origin.url", "git@project.acme.test:web/shop.git"]);
        assert_eq!(named(&dir).await, None);
        git(&["config", "--unset", "remote.origin.url"]);
        assert_eq!(named(&dir).await, None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
