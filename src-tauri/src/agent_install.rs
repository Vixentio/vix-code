//! Where a coding agent's command line came from, and the one fixed command that updates it. Everything here is worked
//! out from the real path of the file the engine would run and a table written below: nothing comes from a project, a
//! server or the page. When the path doesn't say plainly how it was installed, the answer is "unknown" and Vix Code
//! updates nothing; it shows the agent's own documented command to copy instead.
//!
//! The commands are the agents' own documented ones:
//! - Claude Code: <https://code.claude.com/docs/en/setup> (own installer `claude update`; Homebrew casks `claude-code`
//!   and `claude-code@latest`; npm `install -g @anthropic-ai/claude-code@latest`, never `npm update -g`, never sudo).
//! - Codex: `codex-rs/tui/src/update_action.rs` in <https://github.com/openai/codex> (npm, pnpm, bun, Homebrew's cask,
//!   and `codex update` for its own installer, which lives under `~/.codex/packages/standalone`).
//! - OpenCode: <https://opencode.ai/docs/cli/#upgrade> (`opencode upgrade`; its installer writes `~/.opencode/bin`).
//! - Gemini CLI: `packages/cli/src/utils/installationInfo.ts` in <https://github.com/google-gemini/gemini-cli>, which
//!   also says how to tell Volta, pnpm, bun and Homebrew apart by path.
//! - The others: their package's page on npm, or their own `update` command, shown as text only.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use crate::agent_updates::{newer, plain_version};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Brew {
    Cask,
    Formula,
}

/// An agent's own installer: where it puts the real file, the launcher it makes, and its own update command.
#[derive(Debug)]
pub(crate) struct Own {
    /// The real file's folder, from the home folder.
    under: &'static str,
    launcher: &'static str,
    arguments: &'static [&'static str],
    /// The package that says its newest version, where that isn't the one npm copies have.
    package: Option<&'static str>,
    /// It puts each version in a folder of its own and only then points the launcher there, so what already runs goes on
    /// as it was. Claude Code's own background updates do the same.
    pub beside: bool,
}

#[derive(Debug)]
pub(crate) struct Row {
    /// The engine's id.
    pub agent: &'static str,
    pub program: &'static str,
    /// The package it's published as, which also says what the newest version is.
    pub package: &'static str,
    pub brew: &'static [(Brew, &'static str)],
    pub own: Option<Own>,
    /// Package managers whose update its maker documents; the others are shown, not run.
    managers: &'static [Manager],
    /// Its own documented update line, for when Vix Code can't tell how it was installed.
    pub line: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Manager {
    Npm,
    Pnpm,
    Bun,
    Volta,
}

use Manager::{Bun, Npm, Pnpm, Volta};

const fn npm_only(agent: &'static str, program: &'static str, package: &'static str, line: &'static str) -> Row {
    Row {
        agent,
        program,
        package,
        brew: &[],
        own: None,
        managers: &[Npm],
        line,
    }
}

/// The agents Vix Code can say something about. An agent that isn't here is left alone.
pub(crate) const TABLE: &[Row] = &[
    Row {
        agent: "claudeCode",
        program: "claude",
        package: "@anthropic-ai/claude-code",
        brew: &[(Brew::Cask, "claude-code"), (Brew::Cask, "claude-code@latest")],
        own: Some(Own {
            under: ".local/share/claude/versions",
            launcher: ".local/bin/claude",
            arguments: &["update"],
            package: None,
            beside: true,
        }),
        managers: &[Npm],
        line: "claude update",
    },
    Row {
        agent: "codex",
        program: "codex",
        package: "@openai/codex",
        brew: &[(Brew::Cask, "codex")],
        own: Some(Own {
            under: ".codex/packages/standalone/releases",
            launcher: ".local/bin/codex",
            arguments: &["update"],
            package: None,
            beside: false,
        }),
        managers: &[Npm, Pnpm, Bun],
        line: "codex update",
    },
    Row {
        agent: "gemini",
        program: "gemini",
        package: "@google/gemini-cli",
        brew: &[(Brew::Formula, "gemini-cli")],
        own: None,
        managers: &[Npm, Pnpm, Bun, Volta],
        line: "npm install -g @google/gemini-cli@latest",
    },
    Row {
        agent: "opencode",
        program: "opencode",
        package: "opencode-ai",
        brew: &[(Brew::Formula, "opencode")],
        own: Some(Own {
            under: ".opencode/bin",
            launcher: ".opencode/bin/opencode",
            arguments: &["upgrade", "--method", "curl"],
            // Version 2 is published under another name; `opencode-ai` stays at the last version 1.
            package: Some("@opencode/cli"),
            beside: false,
        }),
        managers: &[Npm, Pnpm, Bun],
        line: "opencode upgrade",
    },
    Row {
        brew: &[(Brew::Cask, "copilot-cli")],
        ..npm_only("copilot", "copilot", "@github/copilot", "copilot update")
    },
    Row {
        brew: &[(Brew::Formula, "qwen-code")],
        ..npm_only(
            "qwenCode",
            "qwen",
            "@qwen-code/qwen-code",
            "npm install -g @qwen-code/qwen-code@latest",
        )
    },
    Row {
        brew: &[(Brew::Formula, "cline")],
        ..npm_only("cline", "cline", "cline", "npm install -g cline@latest")
    },
    npm_only("droid", "droid", "droid", "droid update"),
    npm_only(
        "kimiCode",
        "kimi",
        "@moonshot-ai/kimi-code",
        "npm install -g @moonshot-ai/kimi-code@latest",
    ),
    npm_only("auggie", "auggie", "@augmentcode/auggie", "auggie upgrade"),
    npm_only("grokBuild", "grok", "@xai-official/grok", "grok update"),
    npm_only("kilo", "kilo", "@kilocode/cli", "npm install -g @kilocode/cli@latest"),
    npm_only(
        "qoder",
        "qodercli",
        "@qoder-ai/qodercli",
        "npm install -g @qoder-ai/qodercli@latest",
    ),
    npm_only(
        "codeBuddy",
        "codebuddy",
        "@tencent-ai/codebuddy-code",
        "npm install -g @tencent-ai/codebuddy-code@latest",
    ),
];

impl Row {
    /// The package that says the newest version of this copy.
    pub fn published(&self, install: &Install) -> &'static str {
        match (&self.own, install) {
            (Some(own), Install::Own) => own.package.unwrap_or(self.package),
            _ => self.package,
        }
    }

    /// Whether this copy can be updated while something runs it.
    pub fn beside(&self, install: &Install) -> bool {
        *install == Install::Own && self.own.as_ref().is_some_and(|own| own.beside)
    }
}

pub(crate) fn row(agent: &str) -> Option<&'static Row> {
    TABLE.iter().find(|row| row.agent == agent)
}

/// This computer, as far as finding and updating an agent goes. Tests make one in a temporary folder.
#[derive(Clone, Debug, Default)]
pub(crate) struct Place {
    pub home: PathBuf,
    /// Folders searched for a program, in order, as the engine searches them.
    pub folders: Vec<PathBuf>,
    /// Where Node's version managers and package managers put programs, searched after those for Claude Code only. A shell
    /// often learns of them in a file only an interactive one reads, and its package is a program that needs no Node.
    pub nodes: Vec<PathBuf>,
    /// The projects in Vix Code: nothing inside one is ever run from here.
    pub projects: Vec<PathBuf>,
    /// Homebrew's own prefixes.
    pub brews: Vec<PathBuf>,
    /// What the login shell sets.
    pub environment: BTreeMap<String, String>,
}

impl Place {
    /// The engine's order: the login shell's PATH, then where the agents' installers put them. A relative folder in
    /// PATH means "wherever you are", so it's dropped.
    pub fn new(home: PathBuf, environment: BTreeMap<String, String>, projects: Vec<PathBuf>) -> Self {
        let mut folders: Vec<PathBuf> = Vec::new();
        let path = environment.get("PATH").cloned().unwrap_or_default();
        let usual = [
            home.join(".local/bin"),
            home.join(".claude/local"),
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
            home.join(".opencode/bin"),
        ];
        for folder in std::env::split_paths(&path).chain(usual) {
            if folder.is_absolute() && !folders.contains(&folder) {
                folders.push(folder);
            }
        }
        let nodes = node_folders(&home);
        Place {
            home,
            folders,
            nodes,
            projects,
            brews: ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"]
                .map(PathBuf::from)
                .to_vec(),
            environment,
        }
    }

    /// Whether `path` is in one of the person's projects, by its name or once its links are followed.
    pub fn in_project(&self, path: &Path) -> bool {
        let real = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        self.projects.iter().any(|project| {
            let root = project.canonicalize().unwrap_or_else(|_| project.clone());
            path.starts_with(project) || path.starts_with(&root) || real.starts_with(&root)
        })
    }

    /// A program Vix Code would start itself: a real file that no other account can replace, outside every project.
    fn sound(&self, program: &Path) -> bool {
        let Ok(real) = program.canonicalize() else { return false };
        executable(program) && !self.in_project(program) && !open_to_others(&real) && !real.parent().is_some_and(open_to_others)
    }

    /// `name` where it's expected, else the first one in the search folders.
    fn tool(&self, expected: &Path, name: &str) -> Option<PathBuf> {
        std::iter::once(expected.to_path_buf())
            .chain(self.folders.iter().map(|folder| folder.join(name)))
            .find(|program| executable(program))
            .filter(|program| self.sound(program))
    }
}

#[cfg(unix)]
fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|found| found.is_file() && found.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn executable(path: &Path) -> bool {
    path.is_file()
}

/// Whether every account on this computer may write it.
#[cfg(unix)]
fn open_to_others(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|found| found.permissions().mode() & 0o002 != 0)
}

#[cfg(not(unix))]
fn open_to_others(_: &Path) -> bool {
    false
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Install {
    Own,
    Npm {
        prefix: PathBuf,
    },
    Homebrew {
        prefix: PathBuf,
        kind: Brew,
        name: &'static str,
    },
    Pnpm {
        home: PathBuf,
    },
    Bun,
    Volta,
    /// Inside a project, or where any account could replace it: found, and never run.
    Unsafe,
    Unknown,
}

impl Install {
    pub fn word(&self) -> &'static str {
        match self {
            Install::Own => "own",
            Install::Npm { .. } => "npm",
            Install::Homebrew { .. } => "homebrew",
            Install::Pnpm { .. } => "pnpm",
            Install::Bun => "bun",
            Install::Volta => "volta",
            Install::Unsafe | Install::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Found {
    /// The path the engine would run.
    pub launcher: PathBuf,
    /// Where its links lead.
    pub real: PathBuf,
    pub install: Install,
}

fn node_folders(home: &Path) -> Vec<PathBuf> {
    let versions = |under: &str, bin: &str| {
        let all = std::fs::read_dir(home.join(under)).into_iter().flatten().flatten();
        let mut all: Vec<_> = all.map(|version| version.path().join(bin)).collect();
        all.sort();
        all
    };
    [".npm-global/bin", ".bun/bin", ".volta/bin", "Library/pnpm"]
        .map(|folder| home.join(folder))
        .into_iter()
        .chain(versions(".nvm/versions/node", "bin"))
        .chain(versions(".local/share/fnm/node-versions", "installation/bin"))
        .collect()
}

/// The copy of the agent the engine runs (InstalledProgram.swift has the same rule): the newest of those here, when the
/// disk says their versions, else the first. The order of PATH alone can name an old one for good: `claude update` in a
/// terminal updates the copy that terminal finds, and an older one of another installer may come first here.
fn launcher(row: &Row, place: &Place) -> Option<PathBuf> {
    let nodes: &[PathBuf] = if row.agent == "claudeCode" { &place.nodes } else { &[] };
    let folders = place.folders.iter().chain(nodes);
    let mut copies = folders.map(|folder| folder.join(row.program)).filter(|program| executable(program));
    let first = copies.next()?;
    let others: Vec<_> = copies.collect();
    if others.is_empty() {
        return Some(first);
    }
    let Some(version) = version_on_disk(&first) else {
        return Some(first);
    };
    let mut best = (first, version);
    for other in others {
        match version_on_disk(&other) {
            Some(version) if newer(&version, &best.1) => best = (other, version),
            _ => {}
        }
    }
    Some(best.0)
}

/// The version of an installed program without starting it: its npm package's, or what its installer named after it, the
/// file or a folder over it (`…/claude/versions/2.1.3`, `Caskroom/claude-code/2.1.3/claude`, `Cellar/gemini-cli/0.9.0_1/bin/gemini`).
/// A version manager's stand-in leads to the manager's own program (mise, Volta), whose version says nothing about this one;
/// one with the platform after its name (`codex-aarch64-apple-darwin`) is the agent's.
fn version_on_disk(program: &Path) -> Option<String> {
    let real = program.canonicalize().ok()?;
    let parts: Vec<_> = real.components().collect();
    if let Some(at) = parts.iter().rposition(|part| part.as_os_str() == "node_modules") {
        let scoped = parts.get(at + 1)?.as_os_str().to_str()?.starts_with('@');
        let package: PathBuf = parts.iter().take(at + if scoped { 3 } else { 2 }).collect();
        let file = std::fs::File::open(package.join("package.json")).ok()?;
        let manifest: serde_json::Value = serde_json::from_reader(std::io::Read::take(file, 262_144)).ok()?;
        return plain_version(manifest.get("version")?.as_str()?).map(str::to_owned);
    }
    let named = |path: &Path| {
        let version = path.file_name()?.to_str()?.split(['@', '_']).next()?;
        plain_version(version).filter(|_| !version.starts_with('v')).map(str::to_owned)
    };
    if let Some(version) = named(&real) {
        return Some(version);
    }
    let (file, name) = (real.file_name()?.to_str()?, program.file_name()?.to_str()?);
    if file != name && !file.strip_prefix(name).is_some_and(|rest| rest.starts_with('-')) {
        return None;
    }
    real.ancestors().skip(1).find_map(named)
}

/// The agent's program, as the engine would find it, and how it got here.
pub(crate) fn find(row: &Row, place: &Place) -> Option<Found> {
    let launcher = launcher(row, place)?;
    let real = launcher.canonicalize().ok()?;
    let install = if place.sound(&launcher) {
        classify(row, &launcher, &real, place)
    } else {
        Install::Unsafe
    };
    Some(Found { launcher, real, install })
}

/// The file an agent's launcher leads to now. Another version is another file, so nothing has to be started to notice one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Mark {
    real: PathBuf,
    size: u64,
    changed: Option<std::time::SystemTime>,
    #[cfg(unix)]
    node: u64,
}

pub(crate) fn mark(row: &Row, place: &Place) -> Option<Mark> {
    let real = launcher(row, place)?.canonicalize().ok()?;
    let file = std::fs::metadata(&real).ok()?;
    Some(Mark {
        size: file.len(),
        changed: file.modified().ok(),
        #[cfg(unix)]
        node: std::os::unix::fs::MetadataExt::ino(&file),
        real,
    })
}

fn classify(row: &Row, launcher: &Path, real: &Path, place: &Place) -> Install {
    let home = place.home.canonicalize().unwrap_or_else(|_| place.home.clone());
    let same = |path: &Path| path.canonicalize().is_ok_and(|path| path == real);
    if let Some(own) = &row.own {
        if real.starts_with(home.join(own.under)) && same(&home.join(own.launcher)) {
            return Install::Own;
        }
    }
    for prefix in &place.brews {
        let Ok(prefix) = prefix.canonicalize() else { continue };
        for (kind, name) in row.brew {
            let folder = match kind {
                Brew::Cask => "Caskroom",
                Brew::Formula => "Cellar",
            };
            if real.starts_with(prefix.join(folder).join(name)) {
                return Install::Homebrew { prefix, kind: *kind, name };
            }
        }
    }
    if real.starts_with(home.join(".bun/install/global/node_modules").join(row.package)) {
        return Install::Bun;
    }
    // Volta's and pnpm's commands are the manager's own stand-ins, so the folder they're in says it, with the package
    // where that manager keeps it.
    if launcher
        .parent()
        .is_some_and(|folder| folder == home.join(".volta/bin") || folder == place.home.join(".volta/bin"))
        && home.join(".volta/tools/image/packages").join(row.package).is_dir()
    {
        return Install::Volta;
    }
    for kept in ["Library/pnpm", ".local/share/pnpm"] {
        let kept = home.join(kept);
        if (real.starts_with(&kept) || launcher.canonicalize().is_ok_and(|path| path.starts_with(&kept))) && pnpm_has(&kept, row.package) {
            return Install::Pnpm { home: kept };
        }
    }
    if let Some(prefix) = npm_prefix(real, row.package) {
        if same(&prefix.join("bin").join(row.program)) {
            return Install::Npm { prefix };
        }
    }
    Install::Unknown
}

fn pnpm_has(kept: &Path, package: &str) -> bool {
    std::fs::read_dir(kept.join("global")).is_ok_and(|versions| {
        versions
            .flatten()
            .any(|version| version.path().join("node_modules").join(package).exists())
    })
}

/// `<prefix>` when the real file is in `<prefix>/lib/node_modules/<package>/`, npm's place for a global package, and
/// that's the only `node_modules` before it (a package another one brought along isn't a global install).
fn npm_prefix(real: &Path, package: &str) -> Option<PathBuf> {
    let parts: Vec<Component> = real.components().collect();
    let at = parts.iter().position(|part| part.as_os_str() == "node_modules")?;
    let prefix: PathBuf = parts[..at.checked_sub(1)?].iter().collect();
    (parts[at - 1].as_os_str() == "lib" && prefix.parent().is_some() && real.starts_with(prefix.join("lib/node_modules").join(package)))
        .then_some(prefix)
}

/// Why an update can't be run, in words the page turns into a sentence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Cant {
    /// Vix Code can't tell how it was installed.
    UnknownInstall,
    /// It's in a project, or in a folder every account can write.
    UnsafePlace,
    /// Its maker doesn't document updating it this way.
    ManagerNotRun,
    /// The folder belongs to another account: it would need a password.
    NotWritable,
    /// The package manager that installed it isn't here any more.
    ToolMissing,
}

impl Cant {
    pub fn word(self) -> &'static str {
        match self {
            Cant::UnknownInstall => "unknownInstall",
            Cant::UnsafePlace => "unsafePlace",
            Cant::ManagerNotRun => "managerNotRun",
            Cant::NotWritable => "notWritable",
            Cant::ToolMissing => "toolMissing",
        }
    }
}

/// One update: a program and its words, never a shell line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Command {
    pub program: PathBuf,
    pub arguments: Vec<String>,
    /// Variables the package manager needs to update the same copy.
    pub variables: Vec<(&'static str, PathBuf)>,
}

/// The line to copy, for a person who'd rather run it, or has to.
pub(crate) fn line(row: &Row, install: &Install, stable: bool) -> String {
    let package = format!("{}@{}", row.package, tag(row, stable));
    match install {
        Install::Own | Install::Unsafe | Install::Unknown => row.line.to_owned(),
        Install::Npm { .. } => format!("npm install -g {package}"),
        Install::Pnpm { .. } => format!("pnpm add -g {package}"),
        Install::Bun => format!("bun add -g {package}"),
        Install::Volta => format!("volta install {package}"),
        Install::Homebrew {
            kind: Brew::Cask, name, ..
        } => format!("brew upgrade --cask {name}"),
        Install::Homebrew {
            kind: Brew::Formula, name, ..
        } => format!("brew upgrade --formula {name}"),
    }
}

/// The registry's word for the version to take. Only Claude Code has a second channel, chosen in its own settings.
pub(crate) fn tag(row: &Row, stable: bool) -> &'static str {
    if stable && row.agent == "claudeCode" {
        "stable"
    } else {
        "latest"
    }
}

pub(crate) fn command(row: &Row, found: &Found, place: &Place, stable: bool) -> Result<Command, Cant> {
    let package = format!("{}@{}", row.package, tag(row, stable));
    let words = |words: &[&str]| words.iter().map(|word| (*word).to_owned()).collect::<Vec<_>>();
    let manager = |manager| row.managers.contains(&manager).then_some(()).ok_or(Cant::ManagerNotRun);
    let writable = |folders: &[PathBuf]| folders.iter().all(|folder| writable(folder)).then_some(()).ok_or(Cant::NotWritable);
    let home = &place.home;
    match &found.install {
        Install::Unknown => Err(Cant::UnknownInstall),
        Install::Unsafe => Err(Cant::UnsafePlace),
        Install::Own => {
            let own = row.own.as_ref().ok_or(Cant::UnknownInstall)?;
            let launcher = home.join(own.launcher);
            writable(&[home.join(own.under), launcher.parent().unwrap_or(home).to_path_buf()])?;
            Ok(Command {
                program: launcher,
                arguments: words(own.arguments),
                variables: vec![],
            })
        }
        Install::Npm { prefix } => {
            manager(Npm)?;
            let kept = prefix.join("lib/node_modules");
            let around = kept.join(row.package).parent().unwrap_or(&kept).to_path_buf();
            writable(&[kept, around, prefix.join("bin")])?;
            Ok(Command {
                program: place.tool(&prefix.join("bin/npm"), "npm").ok_or(Cant::ToolMissing)?,
                arguments: [
                    words(&["install", "-g", "--no-audit", "--no-fund", "--prefix"]),
                    vec![prefix.to_str().ok_or(Cant::UnknownInstall)?.to_owned(), package],
                ]
                .concat(),
                variables: vec![],
            })
        }
        Install::Homebrew { prefix, kind, name } => {
            let (kept, flag) = match kind {
                Brew::Cask => ("Caskroom", "--cask"),
                Brew::Formula => ("Cellar", "--formula"),
            };
            writable(&[prefix.join(kept), prefix.join(kept).join(name), prefix.join("bin")])?;
            let brew = prefix.join("bin/brew");
            Ok(Command {
                program: place.sound(&brew).then_some(brew).ok_or(Cant::ToolMissing)?,
                arguments: words(&["upgrade", flag, name]),
                variables: vec![],
            })
        }
        Install::Pnpm { home: kept } => {
            manager(Pnpm)?;
            writable(std::slice::from_ref(kept))?;
            Ok(Command {
                program: place.tool(&kept.join("pnpm"), "pnpm").ok_or(Cant::ToolMissing)?,
                arguments: words(&["add", "-g", &package]),
                variables: vec![("PNPM_HOME", kept.clone())],
            })
        }
        Install::Bun => {
            manager(Bun)?;
            let kept = home.join(".bun");
            writable(&[kept.join("install/global"), kept.join("bin")])?;
            Ok(Command {
                program: place.tool(&kept.join("bin/bun"), "bun").ok_or(Cant::ToolMissing)?,
                arguments: words(&["add", "-g", &package]),
                variables: vec![("BUN_INSTALL", kept)],
            })
        }
        Install::Volta => {
            manager(Volta)?;
            let kept = home.join(".volta");
            writable(&[kept.join("tools"), kept.join("bin")])?;
            Ok(Command {
                program: place.tool(&kept.join("bin/volta"), "volta").ok_or(Cant::ToolMissing)?,
                arguments: words(&["install", &package]),
                variables: vec![("VOLTA_HOME", kept)],
            })
        }
    }
}

/// Whether this account may change it. Asked with the real account, so a folder that needs a password says no.
#[cfg(unix)]
fn writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` is a valid NUL-terminated string for the length of the call.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

#[cfg(not(unix))]
fn writable(_: &Path) -> bool {
    false
}

/// What the agent's own settings say about updating it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Wishes {
    /// The person turned its own automatic updates off: Vix Code doesn't update it by itself either.
    pub automatic_off: bool,
    /// They turned every update off (Claude Code's `DISABLE_UPDATES`): the button isn't offered.
    pub all_off: bool,
    /// Claude Code's `stable` channel.
    pub stable: bool,
}

const MOST_SETTINGS: u64 = 1_048_576;

/// Reads the few keys above and keeps nothing else of the file. These are the agents' settings files, never the ones
/// they keep sign-ins in.
pub(crate) fn wishes(agent: &str, place: &Place) -> Wishes {
    let text = |path: &str| {
        let path = place.home.join(path);
        let small = std::fs::metadata(&path).is_ok_and(|found| found.is_file() && found.len() <= MOST_SETTINGS);
        small.then(|| std::fs::read_to_string(&path).ok()).flatten().unwrap_or_default()
    };
    let on = |value: &str| !matches!(value, "" | "0" | "false" | "null");
    let set = |name: &str| place.environment.get(name).is_some_and(|value| on(value.trim()));
    match agent {
        "claudeCode" => {
            let settings = text(".claude/settings.json");
            let says = |name: &str| set(name) || json_value(&settings, name).is_some_and(on);
            Wishes {
                automatic_off: says("DISABLE_AUTOUPDATER") || says("DISABLE_UPDATES"),
                all_off: says("DISABLE_UPDATES"),
                stable: json_value(&settings, "autoUpdatesChannel") == Some("stable"),
            }
        }
        "codex" => Wishes {
            automatic_off: text(".codex/config.toml").lines().any(|line| {
                line.split_once('=').is_some_and(|(key, value)| {
                    key.trim() == "check_for_update_on_startup" && value.split('#').next().unwrap_or_default().trim() == "false"
                })
            }),
            ..Wishes::default()
        },
        "gemini" => {
            let settings = text(".gemini/settings.json");
            Wishes {
                automatic_off: json_value(&settings, "enableAutoUpdate") == Some("false")
                    || json_value(&settings, "disableAutoUpdate") == Some("true"),
                ..Wishes::default()
            }
        }
        "opencode" => {
            let settings = [".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"].map(text);
            Wishes {
                automatic_off: set("OPENCODE_DISABLE_AUTOUPDATE")
                    || settings
                        .iter()
                        .any(|text| matches!(json_value(text, "autoupdate"), Some("false" | "notify"))),
                ..Wishes::default()
            }
        }
        _ => Wishes::default(),
    }
}

/// The plain value after `"key":`, wherever it is, so a file with comments still says it.
fn json_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let quoted = format!("\"{key}\"");
    text.match_indices(&quoted).find_map(|(at, _)| {
        let rest = text[at + quoted.len()..].trim_start().strip_prefix(':')?.trim_start();
        match rest.strip_prefix('"') {
            Some(rest) => rest.split('"').next(),
            None => rest.split(|c: char| !c.is_ascii_alphanumeric()).next(),
        }
    })
}

/// Whether anything running now is this agent: its file, its folder, or a bare word that would find it. `processes` is
/// what each one was started with.
pub(crate) fn runs(row: &Row, found: &Found, processes: &[String]) -> bool {
    let mut places = vec![found.launcher.clone(), found.real.clone()];
    match &found.install {
        Install::Npm { prefix } => places.push(prefix.join("lib/node_modules").join(row.package)),
        Install::Homebrew { prefix, kind, name } => places.push(
            prefix
                .join(match kind {
                    Brew::Cask => "Caskroom",
                    Brew::Formula => "Cellar",
                })
                .join(name),
        ),
        // The folder of all its versions: an older one may still be running.
        Install::Own => {
            let under = row.own.as_ref().map(|own| own.under).unwrap_or_default();
            places.extend(found.real.ancestors().find(|folder| folder.ends_with(under)).map(Path::to_path_buf));
        }
        _ => {}
    }
    let places: Vec<String> = places.iter().map(|path| path.to_string_lossy().into_owned()).collect();
    processes.iter().any(|line| {
        places.iter().any(|place| line.contains(place.as_str()))
            || line
                .split_whitespace()
                .take(4)
                .any(|word| word.trim_start_matches('-') == row.program || word.ends_with(&format!("/bin/{}", row.program)))
    })
}

#[cfg(all(test, unix))]
pub(crate) mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    /// A made-up computer in a temporary folder. Its programs are small scripts; nothing real is found or run.
    pub(crate) struct Fake {
        pub root: PathBuf,
        pub place: Place,
    }

    impl Fake {
        pub fn new() -> Self {
            let root = std::env::temp_dir().join(format!("vixcode-agents-{}", uuid::Uuid::new_v4()));
            let home = root.join("home");
            std::fs::create_dir_all(&home).unwrap();
            let root = root.canonicalize().unwrap();
            let home = root.join("home");
            let place = Place {
                folders: vec![
                    home.join(".local/bin"),
                    root.join("usr/bin"),
                    root.join("brew/bin"),
                    home.join(".opencode/bin"),
                ],
                home,
                brews: vec![root.join("brew")],
                ..Place::default()
            };
            Fake { root, place }
        }

        pub fn script(&self, path: &str, body: &str) -> PathBuf {
            let path = self.root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        pub fn link(&self, from: &str, to: &str) {
            let from = self.root.join(from);
            std::fs::create_dir_all(from.parent().unwrap()).unwrap();
            let _ = std::fs::remove_file(&from);
            symlink(self.root.join(to), from).unwrap();
        }

        /// Codex as npm installs it under `usr`, and npm beside it.
        pub fn npm_codex(&self, version: &str) {
            self.script(
                "usr/lib/node_modules/@openai/codex/bin/codex.js",
                &format!("echo codex-cli {version}"),
            );
            self.link("usr/bin/codex", "usr/lib/node_modules/@openai/codex/bin/codex.js");
            self.script("usr/bin/npm", "exit 0");
        }

        pub fn found(&self, agent: &str) -> Found {
            find(row(agent).unwrap(), &self.place).unwrap()
        }

        pub fn command(&self, agent: &str) -> Result<Command, Cant> {
            command(row(agent).unwrap(), &self.found(agent), &self.place, false)
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn shown(command: &Command) -> String {
        format!("{} {}", command.program.display(), command.arguments.join(" "))
    }

    #[test]
    fn each_way_of_installing_is_told_by_the_real_path_and_has_its_own_fixed_command() {
        let fake = Fake::new();
        let at = |path: &str| fake.root.join(path).display().to_string();
        fake.npm_codex("1.0.0");
        assert_eq!(
            fake.found("codex").install,
            Install::Npm {
                prefix: fake.root.join("usr")
            }
        );
        assert_eq!(
            shown(&fake.command("codex").unwrap()),
            format!(
                "{} install -g --no-audit --no-fund --prefix {} @openai/codex@latest",
                at("usr/bin/npm"),
                at("usr")
            )
        );

        // Its own installer.
        fake.script("home/.local/share/claude/versions/2.1.0", "echo 2.1.0");
        fake.link("home/.local/bin/claude", "home/.local/share/claude/versions/2.1.0");
        assert_eq!(fake.found("claudeCode").install, Install::Own);
        assert_eq!(
            shown(&fake.command("claudeCode").unwrap()),
            format!("{} update", at("home/.local/bin/claude"))
        );
        fake.script("home/.opencode/bin/opencode", "echo 1.0.0");
        assert_eq!(
            shown(&fake.command("opencode").unwrap()),
            format!("{} upgrade --method curl", at("home/.opencode/bin/opencode"))
        );

        // Homebrew: a formula and a cask, by the names the agent is published under.
        fake.script("brew/bin/brew", "exit 0");
        fake.script("brew/Cellar/gemini-cli/0.9.0/bin/gemini", "echo 0.9.0");
        fake.link("brew/bin/gemini", "brew/Cellar/gemini-cli/0.9.0/bin/gemini");
        assert_eq!(
            shown(&fake.command("gemini").unwrap()),
            format!("{} upgrade --formula gemini-cli", at("brew/bin/brew"))
        );
        fake.script("brew/Caskroom/copilot-cli/0.1.0/copilot", "echo 0.1.0");
        fake.link("brew/bin/copilot", "brew/Caskroom/copilot-cli/0.1.0/copilot");
        assert_eq!(
            shown(&fake.command("copilot").unwrap()),
            format!("{} upgrade --cask copilot-cli", at("brew/bin/brew"))
        );
        assert_eq!(
            line(row("gemini").unwrap(), &fake.found("gemini").install, false),
            "brew upgrade --formula gemini-cli"
        );
    }

    #[test]
    fn pnpm_bun_and_volta_are_told_apart_and_run_only_where_the_maker_documents_them() {
        let mut fake = Fake::new();
        fake.place.folders = vec![fake.root.join("home/Library/pnpm")];
        fake.script("home/Library/pnpm/gemini", "echo 0.9.0");
        assert_eq!(
            fake.found("gemini").install,
            Install::Unknown,
            "a stand-in without the package says nothing"
        );
        fake.script("home/Library/pnpm/global/5/node_modules/@google/gemini-cli/index.js", "");
        fake.script("home/Library/pnpm/pnpm", "exit 0");
        let update = fake.command("gemini").unwrap();
        assert_eq!(update.arguments, ["add", "-g", "@google/gemini-cli@latest"]);
        assert_eq!(update.variables, [("PNPM_HOME", fake.root.join("home/Library/pnpm"))]);
        // Claude Code's maker doesn't document pnpm: shown, not run.
        fake.script("home/Library/pnpm/claude", "echo 2.1.0");
        fake.script("home/Library/pnpm/global/5/node_modules/@anthropic-ai/claude-code/cli.js", "");
        assert_eq!(fake.command("claudeCode"), Err(Cant::ManagerNotRun));
        assert_eq!(
            line(row("claudeCode").unwrap(), &fake.found("claudeCode").install, false),
            "pnpm add -g @anthropic-ai/claude-code@latest"
        );

        fake.place.folders = vec![fake.root.join("home/.bun/bin")];
        fake.script("home/.bun/install/global/node_modules/@openai/codex/bin/codex.js", "echo 1");
        fake.link(
            "home/.bun/bin/codex",
            "home/.bun/install/global/node_modules/@openai/codex/bin/codex.js",
        );
        assert_eq!(fake.command("codex"), Err(Cant::ToolMissing), "bun itself is gone");
        fake.script("home/.bun/bin/bun", "exit 0");
        assert_eq!(fake.command("codex").unwrap().arguments, ["add", "-g", "@openai/codex@latest"]);

        fake.place.folders = vec![fake.root.join("home/.volta/bin")];
        fake.script("home/.volta/bin/volta-shim", "exit 0");
        fake.script("home/.volta/bin/volta", "exit 0");
        fake.link("home/.volta/bin/gemini", "home/.volta/bin/volta-shim");
        fake.script("home/.volta/tools/image/packages/@google/gemini-cli/x", "");
        assert_eq!(fake.command("gemini").unwrap().arguments, ["install", "@google/gemini-cli@latest"]);
    }

    #[test]
    fn a_path_that_only_looks_right_is_unknown_and_never_run() {
        let fake = Fake::new();
        // A link out of npm's folder (`npm link`), a package another package brought along, and a plain file.
        fake.script("elsewhere/codex/bin/codex.js", "echo 1.0.0");
        fake.link("usr/lib/node_modules/@openai/codex", "elsewhere/codex");
        fake.link("usr/bin/codex", "usr/lib/node_modules/@openai/codex/bin/codex.js");
        fake.script("usr/bin/npm", "exit 0");
        assert_eq!(fake.command("codex"), Err(Cant::UnknownInstall));
        fake.script("usr/lib/node_modules/other/node_modules/@google/gemini-cli/index.js", "echo 1");
        fake.link(
            "usr/bin/gemini",
            "usr/lib/node_modules/other/node_modules/@google/gemini-cli/index.js",
        );
        assert_eq!(fake.command("gemini"), Err(Cant::UnknownInstall));
        fake.script("usr/bin/qwen", "echo 1");
        assert_eq!(fake.command("qwenCode"), Err(Cant::UnknownInstall));
        // A package of another name isn't the agent's.
        fake.script("usr/lib/node_modules/codex-lookalike/codex.js", "echo 1");
        fake.link("usr/bin/codex", "usr/lib/node_modules/codex-lookalike/codex.js");
        assert_eq!(fake.command("codex"), Err(Cant::UnknownInstall));
        // The npm folder's copy isn't the one this command runs.
        fake.script("home/.local/share/claude/versions/2.1.0", "echo 2.1.0");
        fake.script("home/.local/bin/claude", "echo something else");
        assert_eq!(fake.command("claudeCode"), Err(Cant::UnknownInstall));
        assert_eq!(line(row("claudeCode").unwrap(), &Install::Unknown, false), "claude update");
    }

    #[test]
    fn nothing_in_a_project_is_run_whether_path_names_it_or_a_link_leads_there() {
        let mut fake = Fake::new();
        fake.place.projects = vec![fake.root.join("project")];
        // PATH names a project's folder.
        fake.script("project/bin/claude", "echo 9.9.9");
        fake.place.folders.insert(0, fake.root.join("project/bin"));
        assert_eq!(fake.found("claudeCode").install, Install::Unsafe);
        assert_eq!(fake.command("claudeCode"), Err(Cant::UnsafePlace));
        // A link in a usual folder leads into the project.
        fake.script("project/lib/node_modules/@openai/codex/bin/codex.js", "echo 9.9.9");
        fake.link("usr/bin/codex", "project/lib/node_modules/@openai/codex/bin/codex.js");
        assert_eq!(fake.command("codex"), Err(Cant::UnsafePlace));
        // The agent is fine, but the first npm is the project's: not used, and no other is tried in its place.
        fake.npm_codex("1.0.0");
        std::fs::remove_file(fake.root.join("usr/bin/npm")).unwrap();
        fake.script("project/bin/npm", "exit 0");
        assert_eq!(fake.command("codex"), Err(Cant::ToolMissing));
    }

    /// A person updates the copy their terminal finds. An older one of another installer that comes first in PATH doesn't
    /// hide it.
    #[test]
    fn of_several_copies_the_newest_is_the_one_whatever_their_order() {
        let mut fake = Fake::new();
        let used = |fake: &Fake| {
            let claude = row("claudeCode").unwrap();
            fake.found("claudeCode")
                .launcher
                .strip_prefix(&fake.root)
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned()
                + if mark(claude, &fake.place).is_some() { "" } else { " unseen" }
        };
        let npm = |fake: &Fake, prefix: &str, version: &str| {
            let package = format!("{prefix}/lib/node_modules/@anthropic-ai/claude-code");
            fake.script(&format!("{package}/bin/claude.exe"), "exit 0");
            std::fs::write(
                fake.root.join(&package).join("package.json"),
                format!(r#"{{"version":"{version}"}}"#),
            )
            .unwrap();
            fake.link(&format!("{prefix}/bin/claude"), &format!("{package}/bin/claude.exe"));
        };
        let own = |fake: &Fake, version: &str| {
            let real = format!("home/.local/share/claude/versions/bundles/{version}@b8afcb8b/claude.app/Contents/MacOS/claude");
            fake.script(&real, "exit 0");
            let _ = std::fs::remove_file(fake.root.join("home/.local/bin/claude"));
            fake.link("home/.local/bin/claude", &real);
        };
        // npm's copy comes first in PATH, then Homebrew's, then Claude Code's own.
        fake.place.folders.rotate_left(1);
        npm(&fake, "usr", "2.1.352");
        assert_eq!(used(&fake), "usr/bin/claude");
        fake.script("brew/Caskroom/claude-code/2.1.349/claude", "exit 0");
        fake.link("brew/bin/claude", "brew/Caskroom/claude-code/2.1.349/claude");
        own(&fake, "2.1.352");
        assert_eq!(used(&fake), "usr/bin/claude", "the first of the same");
        let before = mark(row("claudeCode").unwrap(), &fake.place);
        own(&fake, "2.1.358");
        assert_eq!(used(&fake), "home/.local/bin/claude");
        assert_ne!(mark(row("claudeCode").unwrap(), &fake.place), before, "noticed without a restart");
        // The one a Node version manager keeps, which PATH doesn't name here.
        npm(&fake, "home/.nvm/versions/node/v22.4.0", "2.1.360");
        npm(&fake, "home/.nvm/versions/node/v24.1.0", "2.1.359");
        assert_eq!(used(&fake), "home/.local/bin/claude");
        fake.place.nodes = node_folders(&fake.place.home);
        assert_eq!(used(&fake), "home/.nvm/versions/node/v22.4.0/bin/claude");
        // Claude Code's own installer also names the program itself after its version.
        fake.script("home/.local/share/claude/versions/2.1.361", "exit 0");
        std::fs::remove_file(fake.root.join("home/.local/bin/claude")).unwrap();
        fake.link("home/.local/bin/claude", "home/.local/share/claude/versions/2.1.361");
        assert_eq!(used(&fake), "home/.local/bin/claude");
        // mise's and Volta's stand-ins lead to the manager's program: its version isn't Claude Code's.
        fake.script("brew/Cellar/mise/2026.12.1/bin/mise", "exit 0");
        std::fs::remove_file(fake.root.join("brew/bin/claude")).unwrap();
        fake.link("brew/bin/claude", "brew/Cellar/mise/2026.12.1/bin/mise");
        assert_eq!(used(&fake), "home/.local/bin/claude");
        // Homebrew's Codex has the platform in its name.
        fake.script("brew/Caskroom/codex/0.98.0/codex-aarch64-apple-darwin", "exit 0");
        fake.link("brew/bin/codex", "brew/Caskroom/codex/0.98.0/codex-aarch64-apple-darwin");
        assert_eq!(version_on_disk(&fake.root.join("brew/bin/codex")).as_deref(), Some("0.98.0"));
        // A first one that doesn't say its version stays: nothing here tells it's older.
        std::fs::remove_file(fake.root.join("usr/bin/claude")).unwrap();
        fake.script("usr/bin/claude", "exit 0");
        assert_eq!(used(&fake), "usr/bin/claude");
    }

    #[test]
    fn a_relative_folder_in_path_is_dropped_and_the_order_is_the_engines() {
        let environment = BTreeMap::from([(
            "PATH".to_string(),
            "./node_modules/.bin::bin:/custom/bin:/usr/local/bin".to_string(),
        )]);
        let place = Place::new("/people/ada".into(), environment, vec![]);
        let folders: Vec<_> = place.folders.iter().map(|folder| folder.to_str().unwrap()).collect();
        assert_eq!(
            folders,
            [
                "/custom/bin",
                "/usr/local/bin",
                "/people/ada/.local/bin",
                "/people/ada/.claude/local",
                "/opt/homebrew/bin",
                "/people/ada/.opencode/bin"
            ]
        );
    }

    #[test]
    fn a_program_every_account_can_write_is_refused() {
        let fake = Fake::new();
        fake.npm_codex("1.0.0");
        let npm = fake.root.join("usr/bin/npm");
        std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(fake.command("codex"), Err(Cant::ToolMissing));
        let real = fake.root.join("usr/lib/node_modules/@openai/codex/bin");
        std::fs::set_permissions(real, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(fake.command("codex"), Err(Cant::UnsafePlace));
    }

    #[test]
    fn a_folder_that_would_need_a_password_is_never_updated() {
        let fake = Fake::new();
        fake.npm_codex("1.0.0");
        let kept = fake.root.join("usr/lib/node_modules");
        std::fs::set_permissions(&kept, std::fs::Permissions::from_mode(0o555)).unwrap();
        let answer = fake.command("codex");
        std::fs::set_permissions(&kept, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(answer, Err(Cant::NotWritable));
    }

    #[test]
    fn no_command_has_sudo_a_shell_or_a_word_that_came_from_outside() {
        for row in TABLE {
            assert!(crate::agents::is_agent_id(row.agent));
            assert!(
                !row.line.contains("sudo") && !row.line.contains(['|', ';', '&', '$', '`']),
                "{}",
                row.line
            );
            assert!(row
                .package
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"@/-".contains(&b)));
        }
        assert_eq!(
            TABLE.iter().map(|row| row.agent).collect::<std::collections::BTreeSet<_>>().len(),
            TABLE.len()
        );
    }

    #[test]
    fn the_agents_own_settings_are_respected_and_only_those_keys_are_read() {
        let mut fake = Fake::new();
        let write = |path: &str, text: &str| {
            let path = fake.root.join("home").join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        assert_eq!(wishes("claudeCode", &fake.place), Wishes::default());
        write(
            ".claude/settings.json",
            r#"{"env": {"DISABLE_AUTOUPDATER": "1"}, "autoUpdatesChannel": "stable"}"#,
        );
        let claude = wishes("claudeCode", &fake.place);
        assert_eq!(
            claude,
            Wishes {
                automatic_off: true,
                all_off: false,
                stable: true
            }
        );
        write(
            ".claude/settings.json",
            r#"{"env": {"DISABLE_AUTOUPDATER": "0", "DISABLE_UPDATES": "1"}}"#,
        );
        assert_eq!(
            wishes("claudeCode", &fake.place),
            Wishes {
                automatic_off: true,
                all_off: true,
                stable: false
            }
        );
        write(
            ".gemini/settings.json",
            "{\n  // mine\n  \"general\": { \"enableAutoUpdate\": false }\n}",
        );
        assert!(wishes("gemini", &fake.place).automatic_off);
        write(".codex/config.toml", "model = \"x\"\ncheck_for_update_on_startup = false # quiet\n");
        assert!(wishes("codex", &fake.place).automatic_off);
        write(".config/opencode/opencode.jsonc", "{ \"autoupdate\": \"notify\" }");
        assert!(wishes("opencode", &fake.place).automatic_off);
        std::fs::remove_dir_all(fake.root.join("home/.claude")).unwrap();
        fake.place.environment.insert("DISABLE_AUTOUPDATER".into(), "1".into());
        assert!(wishes("claudeCode", &fake.place).automatic_off);
        // The stable channel names its own version, and its own word in the command.
        assert_eq!(tag(row("claudeCode").unwrap(), true), "stable");
        assert_eq!(tag(row("codex").unwrap(), true), "latest");
    }

    #[test]
    fn a_running_agent_is_seen_however_it_was_started() {
        let fake = Fake::new();
        fake.npm_codex("1.0.0");
        let (codex, found) = (row("codex").unwrap(), fake.found("codex"));
        let at = |path: &str| fake.root.join(path).display().to_string();
        let running = |line: String| runs(codex, &found, &[line]);
        assert!(running(format!("node {} exec", at("usr/bin/codex"))));
        assert!(running(format!(
            "{} app-server",
            at("usr/lib/node_modules/@openai/codex/vendor/codex")
        )));
        assert!(running("codex resume".into()));
        assert!(running("-codex".into()));
        assert!(
            running("node /somewhere/else/bin/codex exec".into()),
            "another copy may be this one by another name"
        );
        assert!(!running("node /somewhere/server.js --name my-codex".into()));
        // An older version its own installer kept beside this one.
        fake.script(
            "home/.local/share/claude/versions/bundles/2.1.1/claude.app/Contents/MacOS/claude",
            "echo 2.1.1",
        );
        fake.link(
            "home/.local/bin/claude",
            "home/.local/share/claude/versions/bundles/2.1.1/claude.app/Contents/MacOS/claude",
        );
        assert_eq!(fake.found("claudeCode").install, Install::Own);
        let older = format!("{} -p", at("home/.local/share/claude/versions/2.1.0"));
        assert!(runs(row("claudeCode").unwrap(), &fake.found("claudeCode"), &[older]));
        assert!(!running("/Applications/Notes.app/Contents/MacOS/Notes".into()));
    }
}
