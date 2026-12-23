use super::*;
#[cfg(unix)]
use serde_json::json;

const API: &str = "https://github.com/acme-org/api/pull/7";
#[cfg(unix)]
const WEB: &str = "https://github.com/acme-org/web.ui/pull/8";
const LINE: &str = "Part of one change with https://github.com/acme-org/web.ui/pull/8";

/// A stand-in `gh`: answers the read from `one`, keeps the description it is given, and prints `after` (or that one).
#[cfg(unix)]
struct FakeGh {
    dir: std::path::PathBuf,
}

#[cfg(unix)]
impl FakeGh {
    fn new(body: Value, after: Option<&str>) -> Self {
        Self::at(API, body, after)
    }
    fn at(url: &str, body: Value, after: Option<&str>) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vixcode-fake-gh-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("one"), json!({"html_url": url, "body": body}).to_string()).unwrap();
        if let Some(after) = after {
            std::fs::write(dir.join("after"), after).unwrap();
        }
        let script = format!(
            r#"#!/bin/sh
d='{dir}'
test "$GH_PROMPT_DISABLED" = 1 || exit 9
echo "$1 $2 $3" >> "$d/calls"
case "$*" in
  *--method=PATCH*)
    printf '%s' "${{4#--raw-field=body=}}" > "$d/body"
    if test -e "$d/after"; then test -s "$d/after" || exit 1; cat "$d/after"; else cat "$d/body"; fi ;;
  *) cat "$d/one" ;;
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
    fn calls(&self) -> usize {
        std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default().lines().count()
    }
    fn wrote(&self) -> Option<String> {
        std::fs::read_to_string(self.dir.join("body")).ok()
    }
}

#[cfg(unix)]
impl Drop for FakeGh {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn the_write_is_one_raw_field() {
    let t = target(API).unwrap();
    assert_eq!(body_args(&t), ["api", "repos/acme-org/api/pulls/7", "--jq={html_url,body}"]);
    assert_eq!(
        describe_args(&t, "@/etc/hosts\n--method=DELETE"),
        [
            "api",
            "--method=PATCH",
            "repos/acme-org/api/pulls/7",
            "--raw-field=body=@/etc/hosts\n--method=DELETE",
            "--jq=.body"
        ]
    );
}

#[test]
fn a_longer_number_is_not_the_same_line() {
    let lines = [LINE.to_string()];
    assert_eq!(missing(&format!("Words\n\n{LINE}1"), &lines), [LINE]);
    assert!(missing(&format!("Words\r\n\r\n{LINE}  \r\n"), &lines).is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn the_lines_go_after_the_persons_words_which_stay() {
    let gh = FakeGh::new(json!("Adds refunds.\r\n\r\nCloses #3\n"), None);
    let docs = "https://github.com/acme-org/docs/pull/9".to_string();
    link(&gh.program(), API, &[WEB.into(), docs.clone()]).await.unwrap();
    assert_eq!(
        gh.wrote().unwrap(),
        format!("Adds refunds.\r\n\r\nCloses #3\n\n{LINE}\n\nPart of one change with {docs}")
    );
    let empty = FakeGh::new(Value::Null, None);
    link(&empty.program(), API, &[WEB.into()]).await.unwrap();
    assert_eq!(empty.wrote().unwrap(), LINE);
}

#[cfg(unix)]
#[tokio::test]
async fn a_line_that_is_there_is_not_written_again() {
    let gh = FakeGh::new(json!(format!("Adds refunds.\n\n{LINE}")), None);
    link(&gh.program(), API, &[WEB.into()]).await.unwrap();
    assert_eq!((gh.calls(), gh.wrote()), (1, None));
}

#[cfg(unix)]
#[tokio::test]
async fn anything_but_the_changes_pull_requests_is_refused_before_gh_runs() {
    let gh = FakeGh::new(json!("Words"), None);
    let many: Vec<String> = (1..=4).map(|n| format!("https://github.com/acme-org/web.ui/pull/{n}")).collect();
    for others in [
        vec![],
        vec![API.to_string()],
        many,
        vec!["https://github.com/acme-org/web.ui/issues/8".into()],
        vec!["https://evil.example/acme-org/web.ui/pull/8".into()],
        vec![format!("{WEB}\nmore")],
    ] {
        assert!(link(&gh.program(), API, &others).await.is_err());
    }
    assert!(link(&gh.program(), "https://github.com/acme-org/api", &[WEB.into()]).await.is_err());
    assert_eq!(gh.calls(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn an_answer_for_another_pull_request_or_a_full_description_writes_nothing() {
    let other = FakeGh::at(WEB, json!("Words"), None);
    assert!(link(&other.program(), API, &[WEB.into()]).await.is_err());
    let full = FakeGh::new(json!("a".repeat(FULL)), None);
    assert_eq!(
        link(&full.program(), API, &[WEB.into()]).await.unwrap_err().reason,
        "descriptionFull"
    );
    assert_eq!((other.wrote(), full.wrote()), (None, None));
}

#[cfg(unix)]
#[tokio::test]
async fn a_write_github_refused_or_ignored_is_said() {
    for after in ["", "Words"] {
        let gh = FakeGh::new(json!("Words"), Some(after));
        assert_eq!(link(&gh.program(), API, &[WEB.into()]).await.unwrap_err().reason, "ghRefused");
    }
}
