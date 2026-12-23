//! What a new terminal tab runs (gaps 2.4 and 8.4): the person's shell, an agent's own terminal interface, or a
//! command the person wrote. Nothing here is a shell string built from text:
//! - An agent is named by its id; the program and its arguments come from the fixed table below, never the webview.
//! - A custom command arrives as a list of words the person typed (split in the webview, checked again here). Each word
//!   is one argument; nothing is expanded, globbed or piped.
//! - On this computer an agent's program is the file the engine runs it from (`located`), wherever it's installed: an
//!   agent the app found may not be on the PATH of the shell that starts it.
//! - Both run through the person's login shell only so their PATH is the one their own terminal has, with one fixed
//!   script (`EXEC`) that runs its parameters as given. The program and its arguments are the script's parameters.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::failure::Failure;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Launch {
    Shell,
    Agent {
        agent: String,
    },
    Command {
        argv: Vec<String>,
    },
    /// The agent's own sign-in in one of the engine's profile folders (`agentProfilesV1`): the program, its arguments and
    /// the variable that points it at the folder come from `SIGN_INS`; the folder is the engine's, from the profile's id.
    SignIn {
        agent: String,
        profile: String,
    },
    /// The agent's own sign-out in one of those folders, for an agent that keeps its sign-in outside the folder
    /// (`SIGN_OUTS`), so removing the profile alone would leave it.
    SignOut {
        agent: String,
        profile: String,
    },
    /// A copy of the lane's Claude Code conversation in Claude Code's own interface (`ownTerminalV1`). The webview only
    /// asks for it: which conversation, and in whose folder, is the engine's answer (`with_conversation`).
    Conversation {
        #[serde(skip)]
        of: Option<Conversation>,
    },
    /// A copy of a session the person had in the agent's own CLI, in the folder it worked in (session_search.rs). Only
    /// Rust makes one, from its own list of sessions: the webview can't name a folder or an agent this way.
    #[serde(skip)]
    Outside {
        agent: String,
        session: uuid::Uuid,
        folder: PathBuf,
    },
    /// One of the above for an agent, whose program the engine found (`located`).
    #[serde(skip)]
    Located {
        launch: Box<Launch>,
        found: Found,
    },
}

/// An agent's program on this computer, as the engine's runs start it (`agents.locate`).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub(crate) struct Found {
    path: String,
    version: Option<String>,
}

impl Found {
    fn usable(&self) -> bool {
        Path::new(&self.path).is_absolute() && self.path.len() <= MAX_ARGV && !self.path.chars().any(char::is_control)
    }

    /// What to run in place of the agent's bare name.
    fn program(found: Option<&Found>, name: String) -> String {
        found.map_or(name, |found| found.path.clone())
    }
}

/// How each agent's CLI goes on from a copy of a session, leaving the session itself as it was: safe while another window
/// has it open. The session's id comes last or before the flag, as each takes it.
fn copy_of(agent: &str, session: uuid::Uuid) -> Option<Program> {
    let id = session.to_string();
    let (program, args, title) = match agent {
        "claudeCode" => ("claude", vec!["--resume".into(), id, "--fork-session".into()], "Claude Code"),
        "codex" => ("codex", vec!["fork".into(), id], "Codex"),
        _ => return None,
    };
    Some(Program {
        program: program.into(),
        args,
        title: title.into(),
    })
}

/// The conversation a lane's Claude Code keeps, as the engine says it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub(crate) struct Conversation {
    session: uuid::Uuid,
    /// The sign-in whose folder holds it; None: the person's usual one.
    profile: Option<uuid::Uuid>,
}

/// Agents whose CLI takes another home for a second sign-in: the engine's id, the program, its sign-in arguments and the
/// variable that names the folder (as the engine's `AgentProfileSupport`).
pub(crate) const SIGN_INS: &[(&str, &str, &[&str], &str)] = &[
    ("claudeCode", "claude", &["auth", "login"], "CLAUDE_CONFIG_DIR"),
    ("codex", "codex", &["login"], "CODEX_HOME"),
    ("gemini", "gemini", &[], "GEMINI_CLI_HOME"),
    ("opencode", "opencode", &["auth", "login"], "XDG_DATA_HOME"),
    // The agents of the engine's table (`ACPAgentTable`): each signs in with the folder as its home. No arguments: the agent
    // asks when it starts.
    ("qwenCode", "qwen", &[], "HOME"),
    ("kimiCode", "kimi", &["login"], "HOME"),
    ("pi", "pi", &[], "HOME"),
    ("hermes", "hermes", &["setup"], "HOME"),
    ("glm", "glm-acp-agent", &["--setup"], "HOME"),
    ("dirac", "dirac", &["auth"], "HOME"),
    ("cline", "cline", &["auth"], "HOME"),
    ("miniMaxCode", "mcode", &["login"], "HOME"),
    ("devin", "devin", &[], "HOME"),
    ("cursor", "cursor-agent", &["login"], "HOME"),
    ("copilot", "copilot", &["login"], "HOME"),
    ("goose", "goose", &["configure"], "HOME"),
    ("amp", "amp", &["login"], "HOME"),
    ("kiro", "kiro-cli", &["login"], "HOME"),
    ("droid", "droid", &[], "HOME"),
    ("auggie", "auggie", &["login"], "HOME"),
    ("mistralVibe", "vibe", &["--setup"], "HOME"),
    ("junie", "junie", &[], "HOME"),
    ("grokBuild", "grok", &[], "HOME"),
    ("gitlabDuo", "duo", &[], "HOME"),
    ("antigravity", "antigravity", &[], "HOME"),
    ("qoder", "qodercli", &[], "HOME"),
    ("poolside", "pool", &[], "HOME"),
    ("openHands", "openhands", &[], "HOME"),
    ("museCode", "muse", &[], "HOME"),
    ("codeBuddy", "codebuddy", &[], "HOME"),
    ("autohand", "autohand", &[], "HOME"),
    ("bob", "bob", &[], "HOME"),
    ("cortexCode", "cortex", &[], "HOME"),
    ("corust", "corust-agent-acp", &[], "HOME"),
    ("crow", "crow-cli", &[], "HOME"),
    ("dimCode", "dimcode", &[], "HOME"),
    ("fastAgent", "fast-agent", &[], "HOME"),
    ("harn", "harn", &[], "HOME"),
    ("kimchi", "kimchi", &[], "HOME"),
    ("minionCode", "minion-code", &[], "HOME"),
    ("nova", "nova", &[], "HOME"),
    ("sigit", "sigit", &[], "HOME"),
    ("stakpak", "stakpak", &[], "HOME"),
    ("vtCode", "vtcode", &[], "HOME"),
    ("kilo", "kilo", &["auth", "login"], "HOME"),
];

/// OpenCode 2's `auth login` asks the person's own background server, which would keep the sign-in in their usual database;
/// this keeps it in the folder. OpenCode 1 has no such option.
fn opencode_sign_in_option(found: Option<&Found>) -> Option<&'static str> {
    let version = found.and_then(|found| found.version.as_deref()).unwrap_or_default();
    let major = version
        .trim_start_matches('v')
        .split('.')
        .next()
        .and_then(|major| major.parse::<u32>().ok());
    (!matches!(major, Some(0 | 1))).then_some("--standalone")
}

/// Claude Code keeps each folder's sign-in in the Keychain (docs: Authentication), so only its own command removes it.
pub(crate) const SIGN_OUTS: &[(&str, &[&str])] = &[("claudeCode", &["auth", "logout"])];
/// What else a sign-in needs so it stays in its folder: Goose keeps keys in the Keychain otherwise, where a sandboxed agent
/// can't read them.
const SIGN_IN_SETTINGS: &[(&str, &str)] = &[("goose", "GOOSE_DISABLE_KEYRING=1")];

/// The program of an agent the person added (`agents.add`), from the engine's own file in its data folder. Its sign-in is
/// the program alone: an agent asks when it starts.
fn added_program(data: &Path, agent: &str) -> Option<(String, String)> {
    #[derive(Deserialize)]
    struct Added {
        id: String,
        name: String,
        argv: Vec<String>,
        #[serde(default)]
        removed: bool,
    }
    #[derive(Deserialize)]
    struct File {
        agents: Vec<Added>,
    }
    let digits = agent.strip_prefix("custom")?;
    if digits.len() != 12 || !digits.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let file: File = serde_json::from_slice(&std::fs::read(data.join("CustomAgents.json")).ok()?).ok()?;
    let added = file.agents.into_iter().find(|added| added.id == agent && !added.removed)?;
    let program = added.argv.into_iter().next()?;
    let plain = |c: char| c.is_ascii_alphanumeric() || "._-".contains(c);
    let named = program.chars().all(plain) && !program.starts_with(['-', '.']);
    let path = program.starts_with('/') && !program.chars().any(char::is_control);
    let title = crate::terminal_saved::clean_title(&added.name)?;
    (!program.is_empty() && (named || path)).then_some((program, title))
}

/// The agents a tab can start: the engine's id, the program, its fixed arguments and the tab's title. Only agents whose
/// interactive program is known are here; the webview offers one only when the engine reports it installed.
pub(crate) const AGENT_PROGRAMS: &[(&str, &str, &[&str], &str)] = &[
    ("claudeCode", "claude", &[], "Claude Code"),
    ("codex", "codex", &[], "Codex"),
    ("gemini", "gemini", &[], "Gemini CLI"),
    ("opencode", "opencode", &[], "OpenCode"),
    ("qwenCode", "qwen", &[], "Qwen Code"),
    ("aider", "aider", &[], "Aider"),
    ("goose", "goose", &["session"], "Goose"),
    ("amp", "amp", &[], "Amp"),
    ("copilot", "copilot", &[], "Copilot CLI"),
    ("kiro", "kiro-cli", &[], "Kiro CLI"),
    ("crush", "crush", &[], "Crush"),
    ("cursor", "cursor-agent", &[], "Cursor CLI"),
    ("hermes", "hermes", &[], "Hermes"),
    ("kimiCode", "kimi", &[], "Kimi Code"),
    ("devin", "devin", &[], "Devin"),
    ("pi", "pi", &[], "Pi"),
    ("kilo", "kilo", &[], "Kilo Code"),
    ("cline", "cline", &[], "Cline"),
    ("droid", "droid", &[], "Factory Droid"),
    ("grokBuild", "grok", &[], "Grok Build"),
    ("mistralVibe", "vibe", &[], "Mistral Vibe"),
    ("junie", "junie", &[], "Junie"),
    ("auggie", "auggie", &[], "Auggie"),
    ("antigravity", "antigravity", &[], "Antigravity"),
    ("openHands", "openhands", &[], "OpenHands"),
    ("miniMaxCode", "mcode", &[], "MiniMax Code"),
    ("gitlabDuo", "duo", &[], "GitLab Duo"),
    ("qoder", "qodercli", &[], "Qoder CLI"),
    ("poolside", "pool", &[], "Poolside"),
    ("museCode", "muse", &[], "Muse Code"),
    ("codeBuddy", "codebuddy", &[], "CodeBuddy"),
    ("dirac", "dirac", &[], "Dirac"),
    ("openClaw", "openclaw", &["tui"], "OpenClaw"),
];

/// A custom command's bounds: words, bytes per word and bytes in all.
pub(crate) const MAX_ARGS: usize = 32;
pub(crate) const MAX_ARG: usize = 1024;
pub(crate) const MAX_ARGV: usize = 4096;

/// The one script a program runs through: its first parameter is the program, the rest its arguments, as given.
pub(crate) const EXEC: &str = "exec \"$0\" \"$@\"";

/// Shells that run `EXEC` as written (POSIX parameters). Another login shell (fish, nu, csh) isn't asked to.
const POSIX_SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "ksh", "mksh", "yash"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Program {
    pub program: String,
    pub args: Vec<String>,
    pub title: String,
}

impl Launch {
    /// The launch with the engine's answer in it, for the one kind that needs it. The lane's own conversation isn't touched:
    /// Claude Code makes a new one from it (`--fork-session`).
    pub(crate) async fn with_conversation(self, session: Option<&crate::engine::Session>, lane: uuid::Uuid) -> Result<Launch, Failure> {
        if !matches!(self, Launch::Conversation { .. }) {
            return Ok(self);
        }
        let session = session
            .filter(|session| session.features.own_terminal == crate::features::Availability::Available)
            .ok_or_else(|| {
                Failure::new(
                    "protocolMismatch",
                    "Update the engine to open this conversation in its own terminal.",
                )
            })?;
        let answer = session
            .request(
                "thread.conversation",
                serde_json::json!({ "thread": lane }),
                Some(std::time::Duration::from_secs(20)),
            )
            .await?;
        let of = serde_json::from_value(answer).map_err(|_| Failure::new("engineError", "The engine’s answer couldn’t be read."))?;
        Ok(Launch::Conversation { of: Some(of) })
    }

    /// The agent whose program it runs; None for the shell and the person's own command.
    fn agent(&self) -> Option<&str> {
        match self {
            Launch::Shell | Launch::Command { .. } => None,
            Launch::Agent { agent } | Launch::SignIn { agent, .. } | Launch::SignOut { agent, .. } | Launch::Outside { agent, .. } => {
                Some(agent)
            }
            Launch::Conversation { .. } => Some("claudeCode"),
            Launch::Located { launch, .. } => launch.agent(),
        }
    }

    /// What it is, wherever its program was found.
    pub(crate) fn kind(&self) -> &Launch {
        match self {
            Launch::Located { launch, .. } => launch.kind(),
            launch => launch,
        }
    }

    /// The launch with its agent's program as the engine finds it on this computer. An engine that can't say (none, or one
    /// before `agents.locate`) or doesn't know the agent leaves the name, found on the login shell's PATH. Never for a
    /// terminal on another machine: the program there is that machine's.
    pub(crate) async fn located(self, session: Option<&crate::engine::Session>) -> Result<Launch, Failure> {
        let (Some(agent), Some(session)) = (self.agent(), session) else {
            return Ok(self);
        };
        let asked = serde_json::json!({ "agent": agent });
        let answer = match session
            .request("agents.locate", asked, Some(std::time::Duration::from_secs(30)))
            .await
        {
            Err(failure) if ["methodNotFound", "invalidParams"].contains(&failure.reason.as_str()) => return Ok(self),
            answer => answer?,
        };
        let found = serde_json::from_value(answer)
            .ok()
            .filter(Found::usable)
            .ok_or_else(|| Failure::new("engineError", "The engine’s answer couldn’t be read."))?;
        Ok(Launch::Located {
            launch: Box::new(self),
            found,
        })
    }

    /// The engine's folder of a sign-in, while it is there.
    pub(crate) fn sign_in_folder(&self, data: Option<&Path>) -> Result<PathBuf, Failure> {
        let refused = || Failure::invalid("That sign-in can't be started here.");
        let (Launch::SignIn { agent, profile } | Launch::SignOut { agent, profile }) = self.kind() else {
            return Err(refused());
        };
        let data = data.ok_or_else(refused)?;
        let known = SIGN_INS.iter().any(|(id, ..)| id == agent) || added_program(data, agent).is_some();
        let id = uuid::Uuid::parse_str(profile).ok().filter(|_| known).ok_or_else(refused)?;
        let folder = data.join("AgentProfiles").join(agent).join(id.to_string());
        if !folder.is_dir() {
            return Err(Failure::new("profileMissing", "That sign-in's folder isn't there any more."));
        }
        Ok(folder)
    }

    /// The program a tab runs, with the engine's data folder for a sign-in tab (None: no engine folder, so no sign-in).
    pub(crate) fn program_in(&self, data: Option<&Path>) -> Result<Option<Program>, Failure> {
        let found = match self {
            Launch::Located { found, .. } => Some(found),
            _ => None,
        };
        let launch = self.kind();
        let (agent, signing_out) = match launch {
            Launch::SignIn { agent, .. } => (agent, false),
            Launch::SignOut { agent, .. } => (agent, true),
            Launch::Conversation { of: Some(of) } => return of.program(data, found).map(Some),
            _ => {
                return Ok(launch.program()?.map(|program| Program {
                    program: Found::program(found, program.program),
                    ..program
                }))
            }
        };
        let refused = || Failure::invalid("That sign-in can't be started here.");
        let sign_out = SIGN_OUTS.iter().find(|(id, _)| id == agent).map(|(_, args)| *args);
        if signing_out && sign_out.is_none() {
            return Err(refused());
        }
        let folder = launch.sign_in_folder(data)?;
        let data = data.ok_or_else(refused)?;
        let (program, args, variable, title) = match SIGN_INS.iter().find(|(id, ..)| id == agent) {
            Some((_, program, args, variable)) => {
                let title = AGENT_PROGRAMS.iter().find(|(id, ..)| id == agent).map(|(.., title)| *title);
                (program.to_string(), *args, *variable, title.unwrap_or(program).to_string())
            }
            None => {
                let (program, title) = added_program(data, agent).ok_or_else(refused)?;
                (program, &[][..], "HOME", title)
            }
        };
        // `env` sets the variable and runs the agent's own program.
        let mut words = vec![format!("{variable}={}", folder.display())];
        words.extend(
            SIGN_IN_SETTINGS
                .iter()
                .filter(|(id, _)| id == agent)
                .map(|(_, setting)| setting.to_string()),
        );
        let args = if signing_out { sign_out.unwrap_or(args) } else { args };
        words.push(Found::program(found, program));
        words.extend(args.iter().map(|arg| arg.to_string()));
        if agent == "opencode" {
            words.extend(opencode_sign_in_option(found).map(String::from));
        }
        Ok(Some(Program {
            program: "/usr/bin/env".into(),
            args: words,
            title: format!("Sign {} · {title}", if signing_out { "out" } else { "in" }),
        }))
    }

    /// The program a tab runs and its title; None for the shell. A custom command that isn't a plain list of words,
    /// or an agent without a known program, is refused.
    pub(crate) fn program(&self) -> Result<Option<Program>, Failure> {
        match self {
            Launch::Shell => Ok(None),
            // Only with the engine's folder (`program_in`).
            Launch::SignIn { .. } | Launch::SignOut { .. } => Err(Failure::invalid("That sign-in can't be started here.")),
            Launch::Conversation { .. } => Err(Failure::invalid("That conversation can't be opened here.")),
            Launch::Located { launch, .. } => launch.program(),
            Launch::Outside { agent, session, .. } => copy_of(agent, *session)
                .map(Some)
                .ok_or_else(|| Failure::invalid("That agent's sessions can't be continued here.")),
            Launch::Agent { agent } => {
                let (_, program, args, title) = AGENT_PROGRAMS
                    .iter()
                    .find(|(id, ..)| id == agent)
                    .ok_or_else(|| Failure::invalid("That agent can't be started in a terminal."))?;
                Ok(Some(Program {
                    program: program.to_string(),
                    args: args.iter().map(|arg| arg.to_string()).collect(),
                    title: title.to_string(),
                }))
            }
            Launch::Command { argv } => {
                let refused = || Failure::invalid("That command can't be run.");
                let total: usize = argv.iter().map(String::len).sum();
                if argv.is_empty() || argv.len() > MAX_ARGS || total > MAX_ARGV {
                    return Err(refused());
                }
                if argv.iter().any(|arg| arg.len() > MAX_ARG || arg.chars().any(char::is_control)) {
                    return Err(refused());
                }
                let program = &argv[0];
                if program.trim().is_empty() || program.starts_with('-') {
                    return Err(refused());
                }
                let name = Path::new(program).file_name().and_then(|name| name.to_str()).unwrap_or(program);
                Ok(Some(Program {
                    program: program.clone(),
                    args: argv[1..].to_vec(),
                    title: crate::terminal_saved::clean_title(name).unwrap_or_else(|| "Command".into()),
                }))
            }
        }
    }
}

impl Conversation {
    fn program(&self, data: Option<&Path>, found: Option<&Found>) -> Result<Program, Failure> {
        let claude = Found::program(found, "claude".into());
        let resume = [&claude, "--resume", &self.session.to_string(), "--fork-session"].map(String::from);
        let title = "Claude Code".to_string();
        let Some(profile) = self.profile else {
            let [program, args @ ..] = resume;
            return Ok(Program {
                program,
                args: args.to_vec(),
                title,
            });
        };
        let missing = || Failure::new("profileMissing", "That sign-in's folder isn't there any more.");
        let folder = data
            .ok_or_else(missing)?
            .join("AgentProfiles")
            .join("claudeCode")
            .join(profile.to_string());
        if !folder.is_dir() {
            return Err(missing());
        }
        let mut args = vec![format!("CLAUDE_CONFIG_DIR={}", folder.display())];
        args.extend(resume);
        Ok(Program {
            program: "/usr/bin/env".into(),
            args,
            title,
        })
    }
}

/// The shell that runs `EXEC`: the person's login shell when it's a POSIX one, otherwise the system's.
pub(crate) fn posix_shell(login: &Path) -> PathBuf {
    let name = login.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    if POSIX_SHELLS.contains(&name) {
        login.to_path_buf()
    } else if cfg!(target_os = "macos") {
        PathBuf::from("/bin/zsh")
    } else {
        PathBuf::from("/bin/sh")
    }
}

/// What the PTY is asked to start for a program: on Unix the login shell with `EXEC` and the program as parameters; on
/// Windows the program itself, found on PATH.
pub(crate) fn command_line(login_shell: &Path, program: &Program) -> (PathBuf, Vec<String>) {
    if cfg!(windows) {
        return (PathBuf::from(&program.program), program.args.clone());
    }
    let mut args = vec!["-l".to_string(), "-c".to_string(), EXEC.to_string(), program.program.clone()];
    args.extend(program.args.iter().cloned());
    (posix_shell(login_shell), args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(words: &[&str]) -> Launch {
        Launch::Command {
            argv: words.iter().map(|w| w.to_string()).collect(),
        }
    }

    #[tokio::test]
    async fn a_conversation_is_the_engines_to_name_and_opens_as_a_copy() {
        use crate::lanes::tests::session;
        use serde_json::json;
        let asked: Launch = serde_json::from_value(json!({ "kind": "conversation", "of": { "session": "x" } })).unwrap();
        assert_eq!(asked, Launch::Conversation { of: None }, "the webview can't name one");
        assert_eq!(asked.program_in(None).unwrap_err().reason, "invalidInput");
        const ID: &str = "6f1d2c3b-4a59-4e68-8f70-1a2b3c4d5e6f";
        const PROFILE: &str = "0b9a8c7d-6e5f-4d4c-9b3a-2f1e0d9c8b7a";
        let lane = uuid::Uuid::new_v4();
        let (older, sent) = session(json!(["threadsV1"]), |_, _| json!({}));
        let refused = asked.clone().with_conversation(Some(&older), lane).await.unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert!(sent.lock().unwrap().is_empty());
        let (engine, _) = session(json!(["threadsV1", "ownTerminalV1"]), |_, _| json!({ "session": ID }));
        let program = asked
            .clone()
            .with_conversation(Some(&engine), lane)
            .await
            .unwrap()
            .program_in(None)
            .unwrap()
            .unwrap();
        assert_eq!((program.program.as_str(), program.title.as_str()), ("claude", "Claude Code"));
        assert_eq!(program.args, ["--resume", ID, "--fork-session"]);
        // On another sign-in, with its folder; without the folder, not at all.
        let data = std::env::temp_dir().join(format!("vx-conversation-{}", uuid::Uuid::new_v4()));
        let (engine, _) = session(
            json!(["threadsV1", "ownTerminalV1"]),
            |_, _| json!({ "session": ID, "profile": PROFILE }),
        );
        let launch = asked.clone().with_conversation(Some(&engine), lane).await.unwrap();
        assert_eq!(launch.program_in(Some(&data)).unwrap_err().reason, "profileMissing");
        let folder = data.join("AgentProfiles").join("claudeCode").join(PROFILE);
        std::fs::create_dir_all(&folder).unwrap();
        let program = launch.program_in(Some(&data)).unwrap().unwrap();
        assert_eq!(
            program.args[..3],
            [
                format!("CLAUDE_CONFIG_DIR={}", folder.display()),
                "claude".into(),
                "--resume".into()
            ]
        );
        std::fs::remove_dir_all(&data).unwrap();
        // Anything but ids is refused, so nothing else becomes an argument.
        let (odd, _) = session(
            json!(["threadsV1", "ownTerminalV1"]),
            |_, _| json!({ "session": "--dangerously-skip-permissions" }),
        );
        assert_eq!(asked.with_conversation(Some(&odd), lane).await.unwrap_err().reason, "engineError");
    }

    #[test]
    fn a_sign_in_runs_the_agents_own_login_in_the_engines_profile_folder() {
        let data = std::env::temp_dir().join(format!("vx-signin-{}", uuid::Uuid::new_v4()));
        let id = uuid::Uuid::new_v4();
        let folder = data.join("AgentProfiles").join("codex").join(id.to_string());
        std::fs::create_dir_all(&folder).unwrap();
        let launch = Launch::SignIn {
            agent: "codex".into(),
            profile: id.to_string(),
        };
        let program = launch.program_in(Some(&data)).unwrap().unwrap();
        assert_eq!(program.program, "/usr/bin/env");
        assert_eq!(
            program.args,
            [format!("CODEX_HOME={}", folder.display()), "codex".into(), "login".into()]
        );
        assert_eq!(program.title, "Sign in · Codex");
        // Only the table's agents, a real profile id and a folder the engine made; never a path from the webview.
        for (agent, profile) in [
            ("aider", id.to_string()),
            ("codex", "../../etc".into()),
            ("codex", "default".into()),
            ("sh", id.to_string()),
        ] {
            let refused = Launch::SignIn {
                agent: agent.into(),
                profile,
            }
            .program_in(Some(&data))
            .unwrap_err();
            assert_eq!(refused.reason, "invalidInput");
        }
        let missing = Launch::SignIn {
            agent: "gemini".into(),
            profile: id.to_string(),
        }
        .program_in(Some(&data))
        .unwrap_err();
        assert_eq!(missing.reason, "profileMissing");
        assert_eq!(launch.program_in(None).unwrap_err().reason, "invalidInput");
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn claude_code_signs_in_and_out_of_its_own_folder_and_only_it_signs_out() {
        let data = std::env::temp_dir().join(format!("vx-signout-{}", uuid::Uuid::new_v4()));
        let id = uuid::Uuid::new_v4();
        let folder = data.join("AgentProfiles").join("claudeCode").join(id.to_string());
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::create_dir_all(data.join("AgentProfiles").join("codex").join(id.to_string())).unwrap();
        let (agent, profile) = ("claudeCode".to_string(), id.to_string());
        let folder = format!("CLAUDE_CONFIG_DIR={}", folder.display());
        let sign_in = Launch::SignIn {
            agent: agent.clone(),
            profile: profile.clone(),
        };
        let sign_out = Launch::SignOut { agent, profile };
        let started = sign_in.program_in(Some(&data)).unwrap().unwrap();
        assert_eq!(started.args, [folder.as_str(), "claude", "auth", "login"]);
        assert_eq!(started.title, "Sign in · Claude Code");
        let ended = sign_out.program_in(Some(&data)).unwrap().unwrap();
        assert_eq!(ended.args, [folder.as_str(), "claude", "auth", "logout"]);
        assert_eq!(ended.title, "Sign out · Claude Code");
        // Never the person's usual sign-in, and never an agent whose sign-in is a file in the folder.
        for (agent, profile) in [("claudeCode", "default".to_string()), ("codex", id.to_string())] {
            let launch = Launch::SignOut {
                agent: agent.into(),
                profile,
            };
            assert_eq!(launch.program_in(Some(&data)).unwrap_err().reason, "invalidInput");
        }
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn a_sandboxed_agent_signs_in_with_the_folder_as_its_home_and_an_added_one_with_its_own_program() {
        let data = std::env::temp_dir().join(format!("vx-signin-home-{}", uuid::Uuid::new_v4()));
        let id = uuid::Uuid::new_v4();
        let added = "custom0123456789ab";
        for agent in ["devin", "goose", added, "custom0123456789ac", "custom0123456789ad"] {
            std::fs::create_dir_all(data.join("AgentProfiles").join(agent).join(id.to_string())).unwrap();
        }
        let sign_in = |agent: &str| {
            Launch::SignIn {
                agent: agent.into(),
                profile: id.to_string(),
            }
            .program_in(Some(&data))
        };
        let home = |agent: &str| format!("HOME={}", data.join("AgentProfiles").join(agent).join(id.to_string()).display());
        assert_eq!(sign_in("devin").unwrap().unwrap().args, [home("devin"), "devin".into()]);
        assert_eq!(
            sign_in("goose").unwrap().unwrap().args,
            [home("goose"), "GOOSE_DISABLE_KEYRING=1".into(), "goose".into(), "configure".into()]
        );
        // An added agent isn't known before the engine keeps it; its program comes from the engine's file, never the webview,
        // and only its program: not the arguments that make it speak the protocol.
        assert_eq!(sign_in(added).unwrap_err().reason, "invalidInput");
        std::fs::write(
            data.join("CustomAgents.json"),
            r#"{"version":1,"agents":[{"id":"custom0123456789ab","name":"Mine","argv":["my-agent","acp"]},
                {"id":"custom0123456789ac","name":"Gone","argv":["gone"],"removed":true},
                {"id":"custom0123456789ad","name":"Odd","argv":["-c"]}]}"#,
        )
        .unwrap();
        let program = sign_in(added).unwrap().unwrap();
        assert_eq!(program.args, [home(added), "my-agent".into()]);
        assert_eq!(program.title, "Sign in · Mine");
        for refused in [
            "custom0123456789ac",
            "custom0123456789ad",
            "custom../../../etc",
            "customzzzzzzzzzzzz",
        ] {
            assert_eq!(sign_in(refused).unwrap_err().reason, "invalidInput", "{refused}");
        }
        for (id, program, args, variable) in SIGN_INS {
            assert!(crate::agents::is_agent_id(id), "{id}");
            assert!(program.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "{program}");
            assert!(args.iter().all(|arg| !arg.contains(' ')) && !variable.is_empty());
        }
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// The live test of 2026-12-23: every sign-in ran the bare name, so an agent the engine runs from its own folder
    /// ("exec: opencode: not found") couldn't be signed in to. Run for real, with stand-ins no PATH has.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_agent_off_the_path_opens_and_signs_in_and_out_as_the_engine_runs_it() {
        use crate::lanes::tests::session;
        use serde_json::json;
        use std::os::unix::fs::PermissionsExt;
        // A name with what a shell would read, so it's clear nothing does.
        let data = std::env::temp_dir().join(format!("vix located ' $(id) {}", uuid::Uuid::new_v4()));
        let profile = uuid::Uuid::new_v4().to_string();
        let far = data.join("not on the path");
        std::fs::create_dir_all(&far).unwrap();
        for agent in ["claudeCode", "codex", "gemini", "opencode", "devin", "goose", "aider"] {
            std::fs::create_dir_all(data.join("AgentProfiles").join(agent).join(&profile)).unwrap();
            let stand_in = far.join(agent);
            std::fs::write(&stand_in, "#!/bin/sh\necho \"$0|$*\"\n").unwrap();
            std::fs::set_permissions(&stand_in, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        *PATHS.lock().unwrap() = far.display().to_string();
        static PATHS: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
        let (engine, asked) = session(json!(["threadsV1"]), |method, params| {
            assert_eq!(method, "agents.locate");
            let agent = params["agent"].as_str().unwrap();
            json!({ "path": format!("{}/{agent}", PATHS.lock().unwrap()), "version": "2.6.7" })
        });
        let sign_in = |agent: &str| Launch::SignIn {
            agent: agent.into(),
            profile: profile.clone(),
        };
        let open = |agent: &str| Launch::Agent { agent: agent.into() };
        let conversation: Conversation = serde_json::from_value(json!({ "session": profile, "profile": profile })).unwrap();
        let resumed = format!("--resume {profile} --fork-session");
        for (launch, agent, words) in [
            (sign_in("claudeCode"), "claudeCode", "auth login"),
            (sign_in("codex"), "codex", "login"),
            (sign_in("gemini"), "gemini", ""),
            (sign_in("opencode"), "opencode", "auth login --standalone"),
            (sign_in("devin"), "devin", ""),
            (sign_in("goose"), "goose", "configure"),
            (
                Launch::SignOut {
                    agent: "claudeCode".into(),
                    profile: profile.clone(),
                },
                "claudeCode",
                "auth logout",
            ),
            (open("claudeCode"), "claudeCode", ""),
            (open("codex"), "codex", ""),
            (open("gemini"), "gemini", ""),
            (open("opencode"), "opencode", ""),
            (open("goose"), "goose", "session"),
            (open("aider"), "aider", ""),
            (Launch::Conversation { of: Some(conversation) }, "claudeCode", resumed.as_str()),
        ] {
            let program = launch
                .clone()
                .located(Some(&engine))
                .await
                .unwrap()
                .program_in(Some(&data))
                .unwrap()
                .unwrap();
            let (shell, args) = command_line(Path::new("/bin/sh"), &program);
            let output = std::process::Command::new(shell)
                .args(args)
                .env("PATH", "/usr/bin:/bin")
                .output()
                .unwrap();
            let expected = format!("{}|{words}", far.join(agent).display());
            assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), expected, "{launch:?}");
        }
        // The shell and the person's own command have no agent to look for.
        let before = asked.lock().unwrap().len();
        for own in [Launch::Shell, command(&["npm", "test"])] {
            assert_eq!(own.clone().located(Some(&engine)).await.unwrap(), own);
        }
        assert_eq!(asked.lock().unwrap().len(), before);
        // Only a whole path is taken, and no engine means the login shell's own PATH, as before.
        let (odd, _) = session(json!(["threadsV1"]), |_, _| json!({ "path": "opencode" }));
        assert_eq!(open("opencode").located(Some(&odd)).await.unwrap_err().reason, "engineError");
        assert_eq!(open("opencode").located(None).await.unwrap(), open("opencode"));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn opencodes_sign_in_stays_in_its_folder_whatever_its_version() {
        for (version, option) in [
            (Some("1.20.0"), None),
            (Some("v1.20.1"), None),
            (Some("2.6.7"), Some("--standalone")),
            (Some("12.0.0"), Some("--standalone")),
            (None, Some("--standalone")),
        ] {
            let found = Found {
                path: "/opt/opencode".into(),
                version: version.map(String::from),
            };
            assert_eq!(opencode_sign_in_option(Some(&found)), option, "{version:?}");
        }
        assert_eq!(opencode_sign_in_option(None), Some("--standalone"));
    }

    #[test]
    fn an_agent_runs_its_fixed_program_and_nothing_else() {
        let claude = Launch::Agent {
            agent: "claudeCode".into(),
        }
        .program()
        .unwrap()
        .unwrap();
        assert_eq!((claude.program.as_str(), claude.title.as_str()), ("claude", "Claude Code"));
        assert!(claude.args.is_empty());
        let goose = Launch::Agent { agent: "goose".into() }.program().unwrap().unwrap();
        assert_eq!(goose.args, vec!["session"]);
        for unknown in ["deepseek", "claude", "claudeCode; rm -rf /", ""] {
            let error = Launch::Agent { agent: unknown.into() }.program().unwrap_err();
            assert_eq!(error.reason, "invalidInput", "{unknown}");
        }
        assert_eq!(Launch::Shell.program().unwrap(), None);
        // Every id is one the engine uses, and every program is a bare name.
        for (id, program, args, title) in AGENT_PROGRAMS {
            assert!(crate::agents::is_agent_id(id), "{id}");
            assert!(program.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "{program}");
            assert!(args.iter().all(|arg| !arg.contains(' ')));
            assert!(!title.is_empty());
        }
    }

    #[test]
    fn a_custom_command_is_words_checked_and_bounded() {
        let npm = command(&["npm", "run", "dev -- --port 3000"]).program().unwrap().unwrap();
        assert_eq!(npm.program, "npm");
        assert_eq!(npm.args, vec!["run", "dev -- --port 3000"], "a word with spaces stays one argument");
        assert_eq!(npm.title, "npm");
        let local = command(&["./node_modules/.bin/vitest", "--watch"]).program().unwrap().unwrap();
        assert_eq!(local.title, "vitest");
        let long_word = "x".repeat(MAX_ARG + 1);
        let too_many: Vec<&str> = vec!["echo"; MAX_ARGS + 1];
        let total: Vec<String> = (0..5).map(|_| "y".repeat(MAX_ARG)).collect();
        for refused in [
            command(&[]),
            command(&[""]),
            command(&["  "]),
            command(&["-c", "ls"]),
            command(&["ls", "a\nb"]),
            command(&["ls\u{0}"]),
            command(&["ls", &long_word]),
            command(&too_many),
            Launch::Command { argv: total },
        ] {
            assert_eq!(refused.program().unwrap_err().reason, "invalidInput", "{refused:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_program_runs_through_the_fixed_script_with_its_words_as_parameters() {
        let program = command(&["echo", "$HOME", "a;b", "`x`"]).program().unwrap().unwrap();
        let (shell, args) = command_line(Path::new("/bin/zsh"), &program);
        assert_eq!(shell, PathBuf::from("/bin/zsh"));
        assert_eq!(args, vec!["-l", "-c", EXEC, "echo", "$HOME", "a;b", "`x`"]);
        // A shell that doesn't read POSIX parameters isn't given the script.
        let (fallback, _) = command_line(Path::new("/opt/homebrew/bin/fish"), &program);
        assert_ne!(fallback, PathBuf::from("/opt/homebrew/bin/fish"));
        assert_eq!(posix_shell(Path::new("/bin/bash")), PathBuf::from("/bin/bash"));
    }

    /// The script really runs its parameters as given: nothing in a word is expanded or run.
    #[cfg(unix)]
    #[test]
    fn the_script_never_expands_a_word() {
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", EXEC, "printf", "%s|", "$HOME", "a;b", "`id`", "*"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout), "$HOME|a;b|`id`|*|");
    }
}
