//! A team project's variables on this computer (`teamEnv`): the server's rule for their names, copied exactly
//! (`private.team_env_name_ok`, `envNameAllowed` in the server's `teamSetup.ts`), and the variables a dev server may be
//! given. They go only to the app or dev server the project starts in a lane's copy (`environment.start`), never to an
//! agent or a shell; the engine checks them again and lets the project's own settings and its own keys win.

use serde_json::{Map, Value};

/// The exact names a team variable may have, besides the public prefixes.
const EXACT: &[&str] = &["NODE_ENV", "PORT", "HOST", "TZ", "LOG_LEVEL"];
/// Apps' public prefixes. All but `APP_` go to a browser bundle, so a name with one of those may end in KEY.
const PREFIXES: &[&str] = &[
    "NEXT_PUBLIC_",
    "VITE_",
    "EXPO_PUBLIC_",
    "REACT_APP_",
    "PUBLIC_",
    "NUXT_PUBLIC_",
    "VUE_APP_",
    "GATSBY_",
    "STORYBOOK_",
    "APP_",
];
/// At most this many variables a project (the server's bound).
pub const MAXIMUM: usize = 50;
/// A value's most characters (the server's bound).
pub const MAXIMUM_VALUE: usize = 1_000;

/// `^[A-Z_][A-Z0-9_]{0,63}$`.
pub fn name_shape(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_uppercase() || c == '_')
        && name.len() <= 64
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// Whether a name may be a team variable: one of the exact names, or a public prefix and something after it; never a
/// name that reads as a secret's.
pub fn name_allowed(name: &str) -> bool {
    if !name_shape(name) {
        return false;
    }
    let listed = EXACT.contains(&name) || PREFIXES.iter().any(|prefix| name.starts_with(prefix) && name.len() > prefix.len());
    if !listed {
        return false;
    }
    if ["PASSWORD", "PASSWD", "SECRET", "TOKEN", "CREDENTIAL", "PRIVATE", "COOKIE"]
        .iter()
        .any(|word| name.contains(word))
        || name.ends_with("_PWD")
    {
        return false;
    }
    let browser = PREFIXES
        .iter()
        .filter(|prefix| **prefix != "APP_")
        .any(|prefix| name.starts_with(prefix));
    browser || !reads_as_key(name)
}

/// `(API_?KEY|ACCESS_?KEY|_KEY$|^KEY$)`.
fn reads_as_key(name: &str) -> bool {
    ["APIKEY", "API_KEY", "ACCESSKEY", "ACCESS_KEY"]
        .iter()
        .any(|word| name.contains(word))
        || name.ends_with("_KEY")
        || name == "KEY"
}

/// A value a dev server may be given: one line, bounded, and not plainly a secret (a password in an address, or a long
/// run of token characters mixing lower case, upper case and digits). The server refused secrets when they were set;
/// this is a second look, never the only one.
pub fn value_allowed(value: &str) -> bool {
    value.chars().count() <= MAXIMUM_VALUE
        && !value.chars().any(char::is_control)
        && !password_in_address(value)
        && !looks_like_token(value)
}

/// `://user:password@`.
fn password_in_address(value: &str) -> bool {
    value.match_indices("://").any(|(at, _)| {
        let rest = &value[at + 3..];
        let end = rest.find(|c: char| c == '/' || c.is_whitespace()).unwrap_or(rest.len());
        let authority = &rest[..end];
        authority
            .split_once('@')
            .and_then(|(user, _)| user.split_once(':'))
            .is_some_and(|(_, password)| !password.is_empty())
    })
}

fn looks_like_token(value: &str) -> bool {
    let token = |c: char| c.is_ascii_alphanumeric() || "+/=_-".contains(c);
    value.split(|c: char| !token(c)).any(|run| {
        run.chars().count() >= 32
            && run.chars().any(|c| c.is_ascii_lowercase())
            && run.chars().any(|c| c.is_ascii_uppercase())
            && run.chars().any(|c| c.is_ascii_digit())
    })
}

/// The variables of a `teamEnv` answer a dev server may be given: allowed names with allowed values, each once, at most
/// `MAXIMUM`. Anything else is left out.
pub fn variables(answer: &Value) -> Map<String, Value> {
    let mut kept = Map::new();
    for item in answer.get("variables").and_then(Value::as_array).into_iter().flatten() {
        if kept.len() == MAXIMUM {
            break;
        }
        let (Some(name), Some(value)) = (item.get("name").and_then(Value::as_str), item.get("value").and_then(Value::as_str)) else {
            continue;
        };
        if name_allowed(name) && value_allowed(value) && !kept.contains_key(name) {
            kept.insert(name.into(), Value::from(value));
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_follow_the_servers_allowlist_and_its_vectors() {
        for good in [
            "NODE_ENV",
            "PORT",
            "HOST",
            "TZ",
            "LOG_LEVEL",
            "NEXT_PUBLIC_API_URL",
            "VITE_API_URL",
            "EXPO_PUBLIC_API_URL",
            "REACT_APP_API_URL",
            "PUBLIC_API_URL",
            "NUXT_PUBLIC_API_URL",
            "VUE_APP_API_URL",
            "GATSBY_API_URL",
            "STORYBOOK_THEME",
            "APP_DATABASE_URL",
            "APP_FEATURE_X",
            "NEXT_PUBLIC_SUPABASE_ANON_KEY",
            "VITE_MAPS_KEY",
            "STORYBOOK_KEY",
            "APP_KEYBOARD_LAYOUT",
            "PUBLIC__",
        ] {
            assert!(name_allowed(good), "{good}");
        }
        let long = format!("APP_{}", "A".repeat(61));
        let refused = [
            "CC",
            "CXX",
            "MAKEFLAGS",
            "PIP_INDEX_URL",
            "UV_INDEX_URL",
            "UV_PYTHON",
            "COREPACK_NPM_REGISTRY",
            "OPENSSL_CONF",
            "SSLKEYLOGFILE",
            "LESSOPEN",
            "BASHOPTS",
            "GCONV_PATH",
            "HOSTALIASES",
            "COMSPEC",
            "PATH",
            "HOME",
            "SHELL",
            "NODE_OPTIONS",
            "NODE_PATH",
            "NODE_TLS_REJECT_UNAUTHORIZED",
            "DYLD_INSERT_LIBRARIES",
            "LD_PRELOAD",
            "GIT_SSH_COMMAND",
            "GIT_CONFIG_GLOBAL",
            "SSH_AUTH_SOCK",
            "BASH_ENV",
            "ENV",
            "PROMPT_COMMAND",
            "PYTHONSTARTUP",
            "PERL5OPT",
            "RUBYOPT",
            "JAVA_TOOL_OPTIONS",
            "_JAVA_OPTIONS",
            "NPM_CONFIG_REGISTRY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "SSL_CERT_FILE",
            "ANTHROPIC_BASE_URL",
            "ANTHROPIC_API_KEY",
            "CLAUDE_CONFIG_DIR",
            "OPENAI_BASE_URL",
            "VIXENTIO_BACKEND_URL",
            "AWS_REGION",
            "GITHUB_TOKEN",
            "GH_HOST",
            "GOFLAGS",
            "API_URL",
            "DATABASE_URL",
            "FEATURE_X",
            "_UNDERSCORE",
            "HOSTNAME",
            "PORTS",
            "NODE_ENVIRONMENT",
            "TZDIR",
            "LOG_LEVELS",
            "NEXT_PUBLIC_",
            "VITE_",
            "APP_",
            "NEXTPUBLIC_X",
            "MY_APP_X",
            "APP_DB_PASSWORD",
            "APP_SESSION_SECRET",
            "APP_STRIPE_KEY",
            "APP_API_KEY",
            "APP_APIKEY",
            "APP_AUTH_TOKEN",
            "APP_PRIVATE_KEY_PATH",
            "APP_DB_PWD",
            "APP_S3_ACCESS_KEY",
            "NEXT_PUBLIC_SECRET",
            "VITE_TOKEN",
            "KEY",
            "lowercase",
            "1ABC",
            "A-B",
            long.as_str(),
            "",
        ];
        for bad in refused {
            assert!(!name_allowed(bad), "{bad}");
        }
        // The shape alone, for deleting a variable set before the rule: any upper-case name up to 64 characters.
        assert!(name_shape("DATABASE_URL") && name_shape(&"A".repeat(64)));
        assert!(!name_shape(&"A".repeat(65)) && !name_shape("lower") && !name_shape("1A") && !name_shape(""));
    }

    #[test]
    fn values_are_one_bounded_line_that_isnt_plainly_a_secret() {
        for good in [
            "development",
            "",
            "3000",
            "postgres://localhost:5432/dev",
            "550e8400-e29b-41d4-a716-446655440000",
            "https://example.supabase.co",
        ] {
            assert!(value_allowed(good), "{good}");
        }
        for bad in [
            "a\nb".to_string(),
            "x".repeat(1_001),
            "postgres://app:hunter2@db.example.com/prod".into(),
            "Kx8pQ2mZr7Tn4Vb9Wc3Yd6Fh1Jk5Ls0N".into(),
        ] {
            assert!(!value_allowed(&bad), "{bad}");
        }
    }

    #[test]
    fn a_dev_server_gets_only_allowed_variables_each_once_and_at_most_fifty() {
        let answer = json!({ "variables": [
            { "name": "NODE_ENV", "value": "development" },
            { "name": "NODE_OPTIONS", "value": "--require ./x.js" },
            { "name": "DATABASE_URL", "value": "postgres://localhost/dev" },
            { "name": "VITE_API_URL", "value": "https://api.example.test" },
            { "name": "VITE_API_URL", "value": "https://other.example.test" },
            { "name": "APP_URL", "value": "postgres://u:p@db/x" },
            { "name": "PORT", "value": 3000 },
            "PORT=1",
        ] });
        let kept = variables(&answer);
        assert_eq!(
            Value::Object(kept),
            json!({ "NODE_ENV": "development", "VITE_API_URL": "https://api.example.test" })
        );
        let many: Vec<Value> = (0..60).map(|i| json!({ "name": format!("APP_V{i}"), "value": "1" })).collect();
        assert_eq!(variables(&json!({ "variables": many })).len(), MAXIMUM);
        assert!(variables(&json!({})).is_empty());
    }
}
