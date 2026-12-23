use super::*;
use crate::base_diff;

struct Home {
    base: PathBuf,
    home: PathBuf,
    parent: PathBuf,
    projects: Projects,
}

impl Home {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("vix-new-project-{}", Uuid::new_v4()));
        std::fs::create_dir_all(base.join("home/Code")).unwrap();
        let base = dunce::canonicalize(base).unwrap();
        let home = base.join("home");
        Home {
            parent: home.join("Code"),
            projects: Projects::load(base.join("settings.json")),
            home,
            base,
        }
    }

    fn folder(&self, name: &str) -> PathBuf {
        let folder = self.parent.join(name);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn write(folder: &Path, path: &str, text: &str) {
    let path = folder.join(path);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn read(path: impl AsRef<Path>) -> String {
    std::fs::read_to_string(path).unwrap()
}

fn asked(root: &Path, args: &[&str]) -> String {
    let output = git(root).args(args).output().unwrap();
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn committed(root: &Path) -> Vec<String> {
    asked(root, &["ls-tree", "-r", "--name-only", "HEAD"])
        .lines()
        .map(str::to_owned)
        .collect()
}

fn entries(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn a_name_is_one_folder_on_every_system() {
    for name in ["shop", "My shop", "Ünïcode", "a.b-c_d", "console", "com", "com10"] {
        assert_eq!(folder_name(name).unwrap(), name);
    }
    assert_eq!(folder_name("  shop ").unwrap(), "shop");
    for name in [
        "", "  ", ".", "..", ".env", "-rf", "a/b", "a\\b", "a:b", "a*", "a?", "a\"", "a|b", "<a>", "a\nb", "a.", "CON", "nul.txt", "com1",
        "LPT9.x",
    ] {
        assert_eq!(folder_name(name).unwrap_err().reason, "projectName", "{name:?}");
    }
    assert!(folder_name(&"a".repeat(101)).is_err());
}

#[tokio::test]
async fn a_new_project_has_a_commit_on_main_by_the_person() {
    let at = Home::new();
    let folder = create(&at.parent, "My shop", &at.home).await.unwrap();
    assert_eq!(folder, at.parent.join("My shop"));
    assert_eq!(asked(&folder, &["symbolic-ref", "--short", "HEAD"]), "main");
    assert_eq!(committed(&folder), [".gitignore", "README.md"]);
    assert_eq!(
        asked(&folder, &["log", "--format=%an <%ae> %s"]),
        "Test <test@example.invalid> First commit"
    );
    assert_eq!(asked(&folder, &["status", "--porcelain"]), "");
    assert_eq!(read(folder.join("README.md")), "# My shop\n");
    assert_eq!(at.projects.add(&folder).await.unwrap().name, "My shop");
}

#[tokio::test]
async fn nothing_that_is_there_is_written_over() {
    let at = Home::new();
    let folder = at.folder("shop");
    write(&folder, "notes.txt", "mine");
    assert_eq!(create(&at.parent, "shop", &at.home).await.unwrap_err().reason, "folderTaken");
    assert_eq!(entries(&folder), ["notes.txt"]);
    std::fs::write(at.parent.join("file"), "mine").unwrap();
    assert_eq!(create(&at.parent, "file", &at.home).await.unwrap_err().reason, "folderTaken");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(at.base.join("gone"), at.parent.join("link")).unwrap();
        assert_eq!(create(&at.parent, "link", &at.home).await.unwrap_err().reason, "folderTaken");
    }
    // An empty folder is free.
    at.folder("empty");
    create(&at.parent, "empty", &at.home).await.unwrap();
}

#[tokio::test]
async fn the_usual_place_is_made_and_a_place_inside_a_repository_is_refused() {
    let at = Home::new();
    assert_eq!(usual_parent(None, &at.home), at.parent);
    std::fs::remove_dir(&at.parent).unwrap();
    let usual = usual_parent(Some(at.base.join("gone")), &at.home);
    assert_eq!(usual, at.home.join("Projects"));
    create(&usual, "shop", &at.home).await.unwrap();
    // Inside the project just made, and right in it.
    let inside = usual.join("shop/packages");
    std::fs::create_dir(&inside).unwrap();
    for parent in [&inside, &usual.join("shop")] {
        assert_eq!(create(parent, "web", &at.home).await.unwrap_err().reason, "insideRepository");
        assert!(!parent.join("web").exists());
    }
    // Dotfiles kept in the home folder don't make everything under it nested.
    std::fs::create_dir(at.home.join(".git")).unwrap();
    create(&usual, "web", &at.home).await.unwrap();
    // The place chosen is kept across launches.
    at.projects.set_new_project_parent(&usual).unwrap();
    assert_eq!(Projects::load(at.base.join("settings.json")).new_project_parent(), Some(usual));
}

#[tokio::test]
async fn a_missing_identity_names_the_settings_and_makes_up_none() {
    let at = Home::new();
    let folder = at.folder("shop");
    init(&folder).await.unwrap();
    // `git` reads no one's settings but the repository's.
    let failure = identity(|| git(&folder)).await.unwrap_err();
    assert_eq!(failure.reason, "gitIdentityMissing");
    assert!(failure.message.contains("user.name and user.email"));
    assert_eq!(failure.lines.len(), 2);
    assert!(git(&folder).args(["config", "user.name", "Ada"]).status().unwrap().success());
    let failure = identity(|| git(&folder)).await.unwrap_err();
    assert_eq!(failure.lines, ["git config --global user.email \"you@example.com\""]);
    assert!(git(&folder)
        .args(["config", "user.email", "ada@example.test"])
        .status()
        .unwrap()
        .success());
    identity(|| git(&folder)).await.unwrap();
}

async fn setup(at: &Home, new: &NewProjects, folder: &Path) -> (Uuid, usize, Vec<String>) {
    match new.open(&at.projects, folder, &at.home).await.unwrap() {
        Opened::Setup { id, files, left_out, .. } => (id, files, left_out),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_folder_with_no_git_says_what_goes_in_and_keeps_secrets_out() {
    let at = Home::new();
    let folder = at.folder("shop");
    let secrets = [
        ".env",
        ".env.local",
        "api/.env.production",
        "deploy.pem",
        "config/credentials.json",
        "keys/id_ed25519",
        ".npmrc",
        "a [b]/secrets.yml",
    ];
    for path in ["index.js", "src/app.js", "build tools.md"].iter().chain(&secrets) {
        write(&folder, path, "x");
    }
    for path in ["node_modules/left/index.js", "dist/app.js", ".DS_Store"] {
        write(&folder, path, "x");
    }
    let new = NewProjects::default();
    let (id, files, left_out) = setup(&at, &new, &folder).await;
    assert_eq!(files, 4);
    for path in ["node_modules/", "dist/", ".env", "config/credentials.json"] {
        assert!(
            left_out.iter().any(|out| out == path || path.starts_with(out.as_str())),
            "{path} {left_out:?}"
        );
    }
    // Looking writes nothing, and nothing is added before the yes.
    assert!(!folder.join(".git").exists() && !folder.join(".gitignore").exists());
    assert!(at.projects.list().await.is_empty());

    let opened = new.set_up(&at.projects, id, &at.home).await.unwrap();
    assert!(matches!(opened, Opened::Added { project } if project.root == folder));
    assert_eq!(committed(&folder), [".gitignore", "build tools.md", "index.js", "src/app.js"]);
    assert_eq!(asked(&folder, &["status", "--porcelain"]), "");
    for path in secrets {
        assert_eq!(read(folder.join(path)), "x");
    }
    // The yes counts once.
    assert_eq!(new.set_up(&at.projects, id, &at.home).await.unwrap_err().reason, "folderMissing");
    // Opened again, it is the project it now is.
    assert!(matches!(
        new.open(&at.projects, &folder, &at.home).await.unwrap(),
        Opened::Added { .. }
    ));
}

#[tokio::test]
async fn an_ignore_file_gets_only_the_lines_it_lacks() {
    let at = Home::new();
    let folder = at.folder("shop");
    let mine = "# mine\nnode_modules\n/dist\n.env*\n*.pem\n*.key\n*.p12\n.DS_Store";
    write(&folder, ".gitignore", mine);
    write(&folder, "app.js", "x");
    let new = NewProjects::default();
    let (id, files, _) = setup(&at, &new, &folder).await;
    assert_eq!(files, 2);
    new.set_up(&at.projects, id, &at.home).await.unwrap();
    let now = read(folder.join(".gitignore"));
    let added: Vec<&str> = now.strip_prefix(mine).unwrap().split_whitespace().collect();
    assert_eq!(
        added,
        [
            "build/",
            "out/",
            "target/",
            ".next/",
            "coverage/",
            "__pycache__/",
            ".venv/",
            "DerivedData/"
        ]
    );
}

#[tokio::test]
async fn a_folder_that_changed_is_shown_again_before_anything_is_committed() {
    let at = Home::new();
    let folder = at.folder("shop");
    write(&folder, ".gitignore", "node_modules\n");
    write(&folder, "app.js", "x");
    let new = NewProjects::default();
    let (id, files, _) = setup(&at, &new, &folder).await;
    write(&folder, "later.js", "x");
    let Opened::Setup { id: again, files: now, .. } = new.set_up(&at.projects, id, &at.home).await.unwrap() else {
        panic!("it was committed");
    };
    assert_eq!((files, now), (2, 3));
    assert!(!folder.join(".git").exists());
    assert_eq!(read(folder.join(".gitignore")), "node_modules\n");
    new.set_up(&at.projects, again, &at.home).await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_failed_setup_leaves_the_folder_as_it_was() {
    use std::os::unix::fs::PermissionsExt;
    let at = Home::new();
    let folder = at.folder("shop");
    write(&folder, ".gitignore", "mine");
    write(&folder, "app.js", "x");
    let new = NewProjects::default();
    let (id, ..) = setup(&at, &new, &folder).await;
    // git can't read it, so it can't be added.
    let file = folder.join("app.js");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    assert!(new.set_up(&at.projects, id, &at.home).await.is_err());
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(entries(&folder), [".gitignore", "app.js"]);
    assert_eq!(read(folder.join(".gitignore")), "mine");
    // The yes can be tried again.
    new.set_up(&at.projects, id, &at.home).await.unwrap();
}

#[tokio::test]
async fn git_is_never_set_up_in_a_home_folder_a_disk_or_another_repository() {
    let at = Home::new();
    let new = NewProjects::default();
    let refused = |folder: PathBuf| {
        let (new, at) = (&new, &at);
        async move { new.open(&at.projects, &folder, &at.home).await.unwrap_err().reason }
    };
    assert_eq!(refused(at.home.clone()).await, "homeFolder");
    assert_eq!(refused(at.base.clone()).await, "homeFolder");
    assert!(is_disk(at.base.ancestors().last().unwrap()));
    let shop = create(&at.parent, "shop", &at.home).await.unwrap();
    std::fs::create_dir(shop.join("packages")).unwrap();
    assert_eq!(refused(shop.join("packages")).await, "insideRepository");
    // A folder of projects isn't one.
    assert_eq!(refused(at.parent.clone()).await, "holdsRepositories");
    assert!(!at.parent.join(".git").exists());
}

#[test]
fn only_plain_https_and_ssh_addresses_are_cloned() {
    for (address, name) in [
        ("https://github.com/acme/web", "web"),
        (" https://github.com/acme/web.git/ ", "web"),
        ("git@github.com:acme/web.git", "web"),
        ("ssh://git@example.test:2222/acme/web.git", "web"),
    ] {
        assert_eq!(clone_address(address).unwrap(), (address.trim().to_owned(), name.to_owned()));
    }
    for address in [
        "",
        "ext::sh -c touch% /tmp/x",
        "file:///tmp/web",
        "/tmp/web",
        "../web",
        "http://github.com/acme/web",
        "git://github.com/acme/web",
        "--upload-pack=x",
        "ssh://-oProxyCommand=x/web",
        "git@-oProxyCommand=x:acme/web",
        "https://ada:secret@github.com/acme/web",
        "https://token@github.com/acme/web",
        "https://github.com",
        "https://github.com/acme/web?x=1",
        "https://github.com/acme/..",
        "https://github.com/acme/we b",
    ] {
        assert!(clone_address(address).is_err(), "{address}");
    }
    let words = clone_address("https://token@github.com/acme/web").unwrap_err().message;
    assert!(words.contains("before the @") && !words.contains("token"));
}

#[test]
fn progress_is_read_from_gits_own_lines() {
    assert_eq!(step("Receiving objects:  45% (9/20), 1.2 MiB | 3 MiB/s"), Some(("receiving", 45)));
    assert_eq!(step("Resolving deltas: 100% (3/3), done."), Some(("resolving", 100)));
    assert_eq!(step("Updating files:   7% (1/14)"), Some(("files", 7)));
    assert_eq!(step("Cloning into 'web'..."), None);
    assert_eq!(step("remote: Counting objects: 5, done."), None);
}

fn origin(at: &Home) -> (PathBuf, String) {
    let bare = at.base.join("origin.git");
    let source = at.base.join("source");
    std::fs::create_dir_all(&source).unwrap();
    let commands: [&[&str]; 4] = [
        &["init", "--quiet", "--initial-branch=main"],
        &["add", "."],
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "--quiet",
            "--message=One",
        ],
        &["clone", "--quiet", "--bare", ".", "../origin.git"],
    ];
    write(&source, "app.js", "x");
    // git's own hook folder is read from a template; one that would run on checkout must not.
    for args in commands {
        assert!(git(&source)
            .args(["-c", "protocol.file.allow=always"])
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    let address = format!("file://{}", bare.display());
    (bare, address)
}

#[tokio::test]
async fn a_clone_lands_whole_and_runs_no_hook() {
    let at = Home::new();
    let (_, address) = origin(&at);
    let folder = at.parent.join("web");
    let mut steps = Vec::new();
    clone(&address, &folder, &Notify::new(), |step, percent| steps.push((step, percent)))
        .await
        .unwrap();
    assert!(steps.contains(&("receiving", 100)), "{steps:?}");
    assert_eq!(committed(&folder), ["app.js"]);
    assert_eq!(asked(&folder, &["status", "--porcelain"]), "");
    assert!(!folder.join(".git/hooks").exists());
    assert_eq!(entries(&at.parent), ["web"]);
    // Not over it.
    let again = clone(&address, &folder, &Notify::new(), |_, _| {}).await.unwrap_err();
    assert_eq!(again.reason, "folderTaken");
}

#[tokio::test]
async fn a_stopped_or_failed_clone_leaves_nothing() {
    let at = Home::new();
    let (bare, address) = origin(&at);
    let folder = at.parent.join("web");
    let stop = Notify::new();
    stop.notify_one();
    assert_eq!(clone(&address, &folder, &stop, |_, _| {}).await.unwrap_err().reason, "cancelled");
    assert!(entries(&at.parent).is_empty());
    // Stopped while it is under way, at a different moment each time. No helper of git's makes the folder again.
    for wait in 0..12 {
        let stop = Notify::new();
        let stopping = async {
            tokio::time::sleep(Duration::from_millis(wait * 4)).await;
            stop.notify_one();
        };
        let _ = tokio::join!(clone(&address, &folder, &stop, |_, _| {}), stopping);
        let _ = std::fs::remove_dir_all(&folder);
        assert!(entries(&at.parent).is_empty());
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(entries(&at.parent).is_empty());
    std::fs::remove_dir_all(bare).unwrap();
    assert!(clone(&address, &folder, &Notify::new(), |_, _| {}).await.is_err());
    assert!(entries(&at.parent).is_empty());
}

#[test]
fn a_failed_clone_says_what_to_do_and_never_what_git_said() {
    for (said, reason) in [
        ("fatal: unable to access 'https://x/': Could not resolve host: x", "cloneOffline"),
        ("remote: Repository not found.", "cloneRefused"),
        ("git@github.com: Permission denied (publickey).", "cloneRefused"),
        (
            "Host key verification failed.\nfatal: Could not read from remote repository.",
            "cloneFailed",
        ),
        ("fatal: something else /Users/ada", "cloneFailed"),
    ] {
        let failure = clone_problem(said);
        assert_eq!(failure.reason, reason, "{said}");
        assert!(!failure.message.contains("ada"));
    }
}

/// A gh that keeps the repositories "GitHub" has as files, and says what it was asked.
#[cfg(unix)]
struct FakeGitHub {
    program: PathBuf,
    folder: PathBuf,
}

#[cfg(unix)]
impl FakeGitHub {
    fn new(at: &Home) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let folder = at.base.join("github");
        std::fs::create_dir_all(folder.join("acme")).unwrap();
        std::fs::create_dir_all(folder.join("ada")).unwrap();
        let program = at.base.join("gh");
        let script = r#"#!/bin/sh
cd "$FOLDER" || exit 9
[ "$GH_PROMPT_DISABLED" = 1 ] || exit 9
echo "$*" >> asked
answer() { printf 'HTTP/2.0 %s\r\nX: y\r\n\r\n%s' "$1" "$2"; }
[ -f signed-out ] && exit 4
case "$*" in
  "api user --jq"*) echo '["ada"]' ;;
  "api user/orgs"*) echo '["acme"]' ;;
  "api user/repos?"*page=1*) echo '[{"name":"ada/one","private":true,"pushedAt":"2026-12-01T00:00:00Z"},{"name":"-bad"}]' ;;
  "config get git_protocol"*) cat protocol 2>/dev/null || echo https ;;
  "api --include repos/"*)
    name="${3#repos/}"
    if [ -f "$name" ]; then answer "200 OK" "{\"full_name\":\"$name\"}"; else answer "404 Not Found" '{"message":"Not Found"}'; exit 1; fi ;;
  "api --include --method POST "*)
    [ -f offline ] && exit 1
    [ -f forbidden ] && { answer "403 Forbidden" '{}'; exit 1; }
    case "$5" in user/repos) owner=ada ;; *) owner="${5#orgs/}"; owner="${owner%/repos}" ;; esac
    name="$owner/${7#name=}"
    echo "$9" > "$name"
    [ -f lost ] && exit 1
    answer "201 Created" "{\"full_name\":\"$name\"}" ;;
  *) exit 3 ;;
esac
"#;
        std::fs::write(&program, script.replace("$FOLDER", &folder.display().to_string())).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        FakeGitHub { program, folder }
    }

    fn gh(&self) -> impl Fn() -> Result<tokio::process::Command, Failure> + use<> {
        let program = self.program.clone();
        move || Ok(tokio::process::Command::new(&program))
    }

    fn set(&self, flag: &str) {
        std::fs::write(self.folder.join(flag), "").unwrap();
    }

    fn unset(&self, flag: &str) {
        std::fs::remove_file(self.folder.join(flag)).unwrap();
    }

    fn made(&self) -> usize {
        read(self.folder.join("asked")).matches("--method POST").count()
    }

    /// A project whose https://github.com/… goes to a bare folder, there when `reachable`.
    async fn project(&self, at: &Home) -> (Project, PathBuf) {
        let folder = create(&at.parent, "shop", &at.home).await.unwrap();
        let bare = at.base.join("remote");
        let key = format!("url.file://{}/.insteadOf", bare.display());
        assert!(git(&folder)
            .args(["config", &key, "https://github.com/"])
            .status()
            .unwrap()
            .success());
        (at.projects.add(&folder).await.unwrap(), bare)
    }

    fn reachable(bare: &Path, repository: &str) -> PathBuf {
        let folder = bare.join(format!("{repository}.git"));
        std::fs::create_dir_all(&folder).unwrap();
        assert!(git(&folder).args(["init", "--quiet", "--bare"]).status().unwrap().success());
        folder
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_project_goes_on_github_private_with_its_commit() {
    let at = Home::new();
    let github = FakeGitHub::new(&at);
    let (project, bare) = github.project(&at).await;
    let remote = FakeGitHub::reachable(&bare, "acme/shop");
    let done = publish(&github.gh(), &at.projects, project.id, "acme", "shop", true).await.unwrap();
    assert_eq!((done.repository.as_str(), done.branch.as_str()), ("acme/shop", "main"));
    assert_eq!(read(github.folder.join("acme/shop")).trim(), "private=true");
    assert_eq!(
        start_point::origin(&project.root).await.unwrap(),
        "https://github.com/acme/shop.git"
    );
    let head = asked(&project.root, &["rev-parse", "HEAD"]);
    assert_eq!(asked(&remote, &["rev-parse", "refs/heads/main"]), head);
    assert_eq!(asked(&project.root, &["rev-parse", "refs/remotes/origin/main"]), head);
    assert_eq!(at.projects.github_started(project.id), None);
    // It has a remote now.
    let again = publish(&github.gh(), &at.projects, project.id, "acme", "other", true)
        .await
        .unwrap_err();
    assert_eq!((again.reason.as_str(), github.made()), ("remoteExists", 1));
}

#[cfg(unix)]
#[tokio::test]
async fn trying_again_goes_on_with_the_repository_that_was_made() {
    let at = Home::new();
    let github = FakeGitHub::new(&at);
    let (project, bare) = github.project(&at).await;
    let gh = github.gh();
    let publish = |name: &'static str| publish(&gh, &at.projects, project.id, "ada", name, false);

    // No answer at all: nothing was made, and the project is as it was.
    github.set("offline");
    assert_eq!(publish("shop").await.unwrap_err().reason, "githubUnavailable");
    assert!(at.projects.get(project.id).await.is_some());
    assert_eq!(committed(&project.root), [".gitignore", "README.md"]);
    github.unset("offline");

    // Made, but the answer was lost: another name doesn't make another repository.
    github.set("lost");
    assert_eq!(publish("shop").await.unwrap_err().reason, "githubUnavailable");
    github.unset("lost");
    let made = github.made();
    // Its commits don't get there yet.
    assert_eq!(publish("other").await.unwrap_err().reason, "githubPushFailed");
    let remote = FakeGitHub::reachable(&bare, "ada/shop");
    assert_eq!(publish("shop").await.unwrap().repository, "ada/shop");
    assert_eq!(github.made(), made);
    assert_eq!(entries(&github.folder.join("ada")), ["shop"]);
    assert_eq!(read(github.folder.join("ada/shop")).trim(), "private=false");
    assert_eq!(asked(&remote, &["log", "--format=%s", "main"]), "First commit");
}

#[cfg(unix)]
#[tokio::test]
async fn a_repository_that_is_not_ours_is_left_alone() {
    let at = Home::new();
    let github = FakeGitHub::new(&at);
    let (project, _) = github.project(&at).await;
    let gh = github.gh();
    let publish = |owner: &'static str, name: &'static str| publish(&gh, &at.projects, project.id, owner, name, true);
    github.set("acme/shop");
    assert_eq!(publish("acme", "shop").await.unwrap_err().reason, "repositoryTaken");
    assert_eq!(at.projects.github_started(project.id), None);
    github.set("forbidden");
    assert_eq!(publish("acme", "web").await.unwrap_err().reason, "repositoryRefused");
    assert_eq!(at.projects.github_started(project.id), None);
    for (owner, name) in [
        ("acme/x", "web"),
        ("-acme", "web"),
        ("acme", "a b"),
        ("acme", "../x"),
        ("acme", "-x"),
        ("acme", "x.git"),
        ("acme", ""),
    ] {
        assert_eq!(publish(owner, name).await.unwrap_err().reason, "repositoryName");
    }
    github.set("signed-out");
    assert_eq!(publish("acme", "web").await.unwrap_err().reason, "ghSignedOut");
    assert!(start_point::origin_text(&project.root).await.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn accounts_and_repositories_come_from_the_persons_gh() {
    let at = Home::new();
    let github = FakeGitHub::new(&at);
    assert_eq!(owners(&github.gh()).await.unwrap(), ["ada", "acme"]);
    let list = repositories(&github.gh()).await.unwrap();
    assert_eq!(list["more"], false);
    assert_eq!(list["repositories"].as_array().unwrap().len(), 1);
    assert_eq!(github_address(&github.gh(), "ada/one").await, "https://github.com/ada/one.git");
    std::fs::write(github.folder.join("protocol"), "ssh\n").unwrap();
    assert_eq!(github_address(&github.gh(), "ada/one").await, "git@github.com:ada/one.git");
    github.set("signed-out");
    assert_eq!(owners(&github.gh()).await.unwrap_err().reason, "ghSignedOut");
}

#[tokio::test]
async fn a_project_with_no_commit_is_not_put_on_github() {
    let repo = base_diff::tests::Repo::new();
    assert_eq!(branch(&repo.0).await.unwrap(), asked(&repo.0, &["symbolic-ref", "--short", "HEAD"]));
    let at = Home::new();
    let folder = at.folder("bare");
    init(&folder).await.unwrap();
    assert_eq!(branch(&folder).await.unwrap_err().reason, "noCommits");
}
