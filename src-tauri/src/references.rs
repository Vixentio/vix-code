//! A project variable whose value stays in the person's own vault: 1Password (`op://vault/item/field`) or AWS Secrets
//! Manager (`aws-sm://name`, `aws-sm://name#KEY` for one key of a secret that's JSON). personal_env.rs keeps the
//! reference; this looks it up when the project's dev server starts, with the person's own tool and its own sign-in.
//!
//! - Two programs, fixed arguments, no shell. What the tool prints on its error stream is dropped: it can hold anything.
//! - A value goes into that one start of the dev server (`environment.start`'s `lookedUp`) and nowhere else: not to
//!   setup, an agent, the page, a file or a log. A failure names the variable and why, and nothing starts.

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Map, Value};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::time::{timeout_at, Instant};

use crate::failure::Failure;

pub(crate) const MAXIMUM_REFERENCE: usize = 500;
/// Long enough to unlock a vault by hand; for all of a project's references together.
const PATIENCE: Duration = Duration::from_secs(90);
/// More than the longest value, as JSON.
const MAX_OUTPUT: u64 = 256 * 1024;

#[derive(Debug, PartialEq)]
pub(crate) enum Reference {
    OnePassword(String),
    Aws {
        id: String,
        region: Option<String>,
        key: Option<String>,
    },
}

/// What a reference names, or None for text that isn't one.
pub(crate) fn parse(text: &str) -> Option<Reference> {
    if text.len() > MAXIMUM_REFERENCE
        || text.chars().any(|c| {
            c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
        })
    {
        return None;
    }
    if let Some(path) = text.strip_prefix("op://") {
        let parts: Vec<&str> = path.split('/').collect();
        return ((3..=4).contains(&parts.len()) && parts.iter().all(|part| !part.trim().is_empty()))
            .then(|| Reference::OnePassword(text.into()));
    }
    let rest = text.strip_prefix("aws-sm://")?;
    let (id, key) = match rest.split_once('#') {
        Some((id, key)) if !key.is_empty() => (id, Some(key.to_owned())),
        Some(_) => return None,
        None => (rest, None),
    };
    let named = !id.is_empty() && !id.starts_with('-') && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"/_+=.@:-".contains(&b));
    if !named {
        return None;
    }
    let region = id
        .strip_prefix("arn:")
        .and_then(|arn| arn.split(':').nth(2))
        .filter(|region| !region.is_empty());
    let region = region.map(str::to_owned);
    if region
        .as_ref()
        .is_some_and(|region| !region.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') || region.starts_with('-'))
    {
        return None;
    }
    Some(Reference::Aws {
        id: id.into(),
        region,
        key,
    })
}

impl Reference {
    fn program(&self) -> &'static str {
        match self {
            Reference::OnePassword(_) => "op",
            Reference::Aws { .. } => "aws",
        }
    }

    fn vault(&self) -> &'static str {
        match self {
            Reference::OnePassword(_) => "1Password",
            Reference::Aws { .. } => "AWS Secrets Manager",
        }
    }

    fn args(&self) -> Vec<String> {
        match self {
            Reference::OnePassword(reference) => vec!["read".into(), "--no-newline".into(), reference.clone()],
            Reference::Aws { id, region, .. } => {
                let mut args: Vec<String> = [
                    "secretsmanager",
                    "get-secret-value",
                    "--query",
                    "SecretString",
                    "--output",
                    "json",
                    "--no-cli-pager",
                ]
                .map(String::from)
                .to_vec();
                args.push(format!("--secret-id={id}"));
                args.extend(region.iter().map(|region| format!("--region={region}")));
                args
            }
        }
    }

    /// The value in what the tool printed.
    fn value(&self, printed: Vec<u8>) -> Option<String> {
        let text = String::from_utf8(printed).ok()?;
        let Reference::Aws { key, .. } = self else { return Some(text) };
        let secret = serde_json::from_str::<Value>(&text).ok()?.as_str()?.to_owned();
        let Some(key) = key else { return Some(secret) };
        match serde_json::from_str::<Value>(&secret).ok()?.get(key)? {
            Value::String(value) => Some(value.clone()),
            value @ (Value::Number(_) | Value::Bool(_)) => Some(value.to_string()),
            _ => None,
        }
    }
}

fn failed(name: &str, words: String) -> Failure {
    Failure::new(
        "variableLookup",
        &format!("{name} couldn’t be looked up, so nothing started. {words}"),
    )
}

fn installed(program: &str) -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        if let Some(path) = std::env::var_os(format!("VIXCODE_{}", program.to_ascii_uppercase())) {
            return Some(path.into());
        }
    }
    // A Mac launched from Finder may not have Homebrew on PATH.
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].into_iter().map(PathBuf::from))
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(if cfg!(windows) { format!("{program}.exe") } else { program.into() }))
        .find(|file| file.is_file())
}

/// Every reference's value, one after another (a vault asks the person once), or the first one's failure.
pub(crate) async fn look_up(references: Vec<(String, String)>) -> Result<Map<String, Value>, Failure> {
    look_up_with(references, installed, PATIENCE).await
}

async fn look_up_with(
    references: Vec<(String, String)>,
    find: impl Fn(&str) -> Option<PathBuf>,
    patience: Duration,
) -> Result<Map<String, Value>, Failure> {
    let until = Instant::now() + patience;
    let mut values = Map::new();
    for (name, text) in references {
        let reference = parse(&text).ok_or_else(|| failed(&name, "Its reference can’t be read. Set it again.".into()))?;
        let (vault, program) = (reference.vault(), reference.program());
        let file = find(program).ok_or_else(|| {
            let words = format!("{vault}’s command-line tool ({program}) isn’t installed on this computer.");
            failed(&name, words)
        })?;
        let printed = match timeout_at(until, run(file, reference.args())).await {
            Err(_) => {
                return Err(failed(
                    &name,
                    format!("{vault} didn’t answer in time. Unlock it or sign in, then start again."),
                ))
            }
            Ok(None) => {
                let words = format!("{vault} didn’t give it. Check that you’re signed in to {program} and that the reference is right.");
                return Err(failed(&name, words));
            }
            Ok(Some(printed)) => printed,
        };
        let value = reference
            .value(printed)
            .ok_or_else(|| failed(&name, format!("What {vault} holds there isn’t a text value.")))?;
        if !crate::personal_env::value_allowed(&value) {
            return Err(failed(&name, "Its value isn’t one line of at most 2,000 characters.".into()));
        }
        values.insert(name, Value::String(value));
    }
    Ok(values)
}

/// What it printed, when it ended well and within the bound.
async fn run(file: PathBuf, args: Vec<String>) -> Option<Vec<u8>> {
    let mut command = Command::new(file);
    command
        .args(args)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().ok()?;
    let mut printed = Vec::new();
    child.stdout.take()?.take(MAX_OUTPUT + 1).read_to_end(&mut printed).await.ok()?;
    if printed.len() as u64 > MAX_OUTPUT {
        return None;
    }
    child.wait().await.ok()?.success().then_some(printed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reference_names_one_field_of_one_vault() {
        for good in ["op://Dev/Database/password", "op://My vault/API keys/section one/token"] {
            assert_eq!(parse(good), Some(Reference::OnePassword(good.into())), "{good}");
        }
        let plain = Reference::Aws {
            id: "app/dev_db".into(),
            region: None,
            key: None,
        };
        assert_eq!(parse("aws-sm://app/dev_db"), Some(plain));
        let arn = "arn:aws:secretsmanager:eu-west-1:123456789012:secret:app-AbC";
        let keyed = Reference::Aws {
            id: arn.into(),
            region: Some("eu-west-1".into()),
            key: Some("DB PASS".into()),
        };
        assert_eq!(keyed.args()[7..], [format!("--secret-id={arn}"), "--region=eu-west-1".into()]);
        assert_eq!(parse(&format!("aws-sm://{arn}#DB PASS")), Some(keyed));
        for bad in [
            "",
            "op://",
            "op://vault/item",
            "op://a//b",
            "op://a/b/c/d/e",
            "op://a/b/c\nd",
            "op://a/b/\u{202e}c",
            "aws-sm://",
            "aws-sm://-x",
            "aws-sm://a b",
            "aws-sm://a#",
            "aws-sm://arn:aws:secretsmanager:-x:1:secret:a",
            "https://example.test",
            "OP://a/b/c",
            "keychain://a/b",
            &format!("op://a/b/{}", "c".repeat(500)),
        ] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_secret_thats_json_gives_one_key() {
        let secret = |key: Option<&str>| Reference::Aws {
            id: "a".into(),
            region: None,
            key: key.map(str::to_owned),
        };
        let printed = || serde_json::to_vec(&serde_json::json!({"user": "app", "port": 5432, "list": []}).to_string()).unwrap();
        assert_eq!(secret(Some("user")).value(printed()).as_deref(), Some("app"));
        assert_eq!(secret(Some("port")).value(printed()).as_deref(), Some("5432"));
        for key in ["list", "missing"] {
            assert_eq!(secret(Some(key)).value(printed()), None);
        }
        assert_eq!(secret(None).value(b"\"plain\"\n".to_vec()).as_deref(), Some("plain"));
        assert_eq!(secret(None).value(b"null\n".to_vec()), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_persons_tool_is_asked_with_fixed_words_and_a_failure_says_which_and_why() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("vix-references-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let tool = folder.join("op");
        std::fs::write(
            &tool,
            "#!/bin/sh\n[ $# = 3 ] && [ \"$1 $2\" = 'read --no-newline' ] || exit 9\ncase \"$3\" in\n*/lines) printf 'a\\nb';;\n*/slow) exec sleep 20;;\n*/no) echo hunter2 >&2; exit 1;;\n*) printf 'value of %s' \"$3\";;\nesac\n",
        )
        .unwrap();
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o700)).unwrap();
        let find = |program: &str| (program == "op").then(|| tool.clone());
        let ask = |name: &str, reference: &str| {
            vec![
                ("FIRST".to_owned(), "op://v/$(id)/f; x".to_owned()),
                (name.to_owned(), reference.to_owned()),
            ]
        };
        let long = Duration::from_secs(30);
        let values = look_up_with(ask("DB", "op://v/i/ok"), find, long).await.unwrap();
        assert_eq!(values["FIRST"], "value of op://v/$(id)/f; x");
        assert_eq!(values["DB"], "value of op://v/i/ok");
        for (reference, patience, words) in [
            ("op://v/i/no", long, "didn’t give it"),
            ("op://v/i/lines", long, "one line"),
            ("aws-sm://a", long, "(aws) isn’t installed"),
            ("nonsense", long, "Set it again"),
            ("op://v/i/slow", Duration::from_secs(3), "didn’t answer in time"),
        ] {
            let refused = look_up_with(ask("DB", reference), find, patience).await.unwrap_err();
            assert_eq!(refused.reason, "variableLookup");
            assert!(
                refused.message.starts_with("DB couldn’t") && refused.message.contains(words),
                "{refused:?}"
            );
            assert!(!refused.message.contains("hunter2") && !refused.message.contains("value of"));
        }
        std::fs::remove_dir_all(folder).unwrap();
    }
}
