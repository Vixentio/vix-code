//! Another machine over SSH: the machines a person saved, and the one way Vix Code runs `ssh`
//! (`docs/security-notes.md` › Another machine over SSH). Its terminals are pages (`terminal_page.rs`); its dev servers
//! open through `machine_ports.rs`, and agents run there through `remote.rs`.
//!
//! - Only the system's `/usr/bin/ssh`, with the person's own configuration and agent. Nothing here reads `~/.ssh`.
//! - A name, a user, a port and a folder are data: checked here, passed as arguments of their own after the options and
//!   `--`, or quoted by `quoted` in the one remote command. No password has a field.
//! - No agent, X11 or port forwarding, no shared connection made, and none of this Mac's variables but `ENVIRONMENT`.
//! - Host keys are ssh's own business: no option here changes how they are checked.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::failure::Failure;
use crate::remote::Remotes;
use crate::restore::write_atomically;
use crate::terminal::{Place, Size, Terminals};
use crate::terminal_launch::{Launch, Program};

const SSH: &str = "/usr/bin/ssh";
const VERSION: u64 = 1;
const MAXIMUM: usize = 32;
const MAX_FILE: u64 = 64 * 1024;
const MAX_FOLDER: usize = 512;

/// What a person typed, and what is saved. An unknown field is refused, so nothing else is ever kept.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Address {
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Machine {
    pub id: Uuid,
    pub address: Address,
}

fn is_word(text: &str, longest: usize) -> bool {
    (1..=longest).contains(&text.len())
        && !text.starts_with('-')
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

impl Address {
    /// Trimmed, empty fields left out, and every rule applied. A file somebody edited goes through it too.
    pub(crate) fn checked(self) -> Result<Self, Failure> {
        let filled = |text: Option<String>| text.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty());
        let address = Address {
            host: self.host.trim().to_owned(),
            user: filled(self.user),
            port: self.port,
            folder: filled(self.folder),
        };
        if address.host.contains('@') {
            return Err(Failure::invalid(
                "Enter only the machine’s name here. The user name has its own field.",
            ));
        }
        if !is_word(&address.host, 253) && address.host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(Failure::invalid(
                "Enter the name you use after ssh, such as build-box: letters, numbers, dots, dashes and underscores.",
            ));
        }
        if address.user.as_deref().is_some_and(|user| !is_word(user, 64)) {
            return Err(Failure::invalid(
                "A user name has only letters, numbers, dots, dashes and underscores, and can’t start with a dash.",
            ));
        }
        if address.port == Some(0) {
            return Err(Failure::invalid("The port has to be a number from 1 to 65535."));
        }
        let is_folder = |folder: &str| {
            folder.len() <= MAX_FOLDER
                && (folder == "~" || folder.starts_with('/') || folder.starts_with("~/"))
                && !folder.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\')
        };
        if address.folder.as_deref().is_some_and(|folder| !is_folder(folder)) {
            return Err(Failure::invalid(
                "Enter the folder’s whole path on that machine, such as ~/code/acme, without spaces.",
            ));
        }
        Ok(address)
    }
}

/// One word for the shell on the machine: in single quotes, where nothing is expanded, with each quote written `'\''`.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// What runs on the machine: go to the folder (`$1`), then the login shell there, or in it the agent's words. It has no
/// backslash, `!` or line break, so every login shell passes it on as written.
const SCRIPT: &str = r#"d=$1; shift; case $d in "~") d=$HOME ;; "~/"*) d=$HOME/${d#"~/"} ;; esac; cd -- "$d" || { echo "This folder is not on this machine: $d" >&2; exit 1; }; s=${SHELL:-/bin/sh}; if [ $# -eq 0 ]; then exec "$s" -l; fi; exec "$s" -l -i -c "exec $*""#;

fn remote_command(folder: Option<&str>, program: Option<&Program>) -> String {
    let mut words = vec![folder.unwrap_or("~")];
    if let Some(program) = program {
        words.push(&program.program);
        words.extend(program.args.iter().map(String::as_str));
    }
    let words: Vec<String> = words.into_iter().map(quoted).collect();
    format!("exec /bin/sh -c {} vixcode {}", quoted(SCRIPT), words.join(" "))
}

impl Address {
    /// Whether ssh reaches the same place with both; the folder is only where a terminal starts there.
    pub(crate) fn same_connection(&self, other: &Address) -> bool {
        (&self.host, &self.user, self.port) == (&other.host, &other.user, other.port)
    }
}

/// A tab's name after its machine's own changed from `old` to `new`: None for one the person gave it.
pub(crate) fn renamed(title: &str, old: &str, new: &str) -> Option<String> {
    if title == old {
        return Some(new.into());
    }
    let number = title.strip_prefix(old).and_then(|rest| rest.strip_prefix(' '));
    if let Some(number) = number.filter(|number| number.parse::<u32>().is_ok()) {
        return Some(format!("{new} {number}"));
    }
    let agent = title.strip_suffix(old)?.strip_suffix(" · ")?;
    Some(format!("{agent} · {new}"))
}

impl Machine {
    /// The options every connection has. They come before the person's configuration, so it can't turn them back.
    fn options(&self) -> Vec<String> {
        let mut args: Vec<String> = [
            "-a",
            "-x",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "ControlMaster=no",
            "-o",
            "RemoteCommand=none",
            "-o",
            "Tunnel=no",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
        ]
        .map(String::from)
        .into();
        if let Some(port) = self.address.port {
            args.extend(["-p".into(), port.to_string()]);
        }
        if let Some(user) = &self.address.user {
            args.extend(["-l".into(), user.clone()]);
        }
        args
    }

    /// In a terminal, where ssh may ask the person itself.
    pub(crate) fn terminal_args(&self, program: Option<&Program>) -> Vec<String> {
        let mut args = self.options();
        args.extend(["-t".into(), "--".into(), self.address.host.clone()]);
        args.push(remote_command(self.address.folder.as_deref(), program));
        args
    }

    /// In the background, where it can't ask: `BatchMode` refuses instead.
    fn background(&self) -> Vec<String> {
        let mut args = self.options();
        args.extend(["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-T"].map(String::from));
        args
    }

    /// Whether the background may connect at all.
    pub(crate) fn probe_args(&self) -> Vec<String> {
        let mut args = self.background();
        args.extend(["--".into(), self.address.host.clone(), "true".into()]);
        args
    }

    /// A script of this app's own on the machine, in the background; `words` are its arguments (`$1`, …), each quoted.
    /// `script` follows the rule of `SCRIPT`: no backslash, `!` or line break.
    pub(crate) fn run_args(&self, script: &str, words: &[&str]) -> Vec<String> {
        let words: Vec<String> = words.iter().map(|word| quoted(word)).collect();
        let mut args = self.background();
        args.extend(["--".into(), self.address.host.clone()]);
        args.push(format!("exec /bin/sh -c {} vixcode {}", quoted(script), words.join(" ")));
        args
    }

    /// One stream to a port on the machine, on ssh's own standard input and output: nothing here listens for it.
    pub(crate) fn stream_args(&self, port: u16) -> Vec<String> {
        let mut args = self.background();
        args.extend(["-W".into(), format!("localhost:{port}"), "--".into(), self.address.host.clone()]);
        args
    }
}

/// All that ssh gets of this Mac's environment. No `LANG` or `LC_*`: macOS's own configuration sends those along.
const ENVIRONMENT: [&str; 7] = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "PATH", "SSH_AUTH_SOCK"];
/// Where a `ProxyCommand`'s program usually is: an app started from the Dock doesn't have these in its `PATH`.
const PROGRAMS: &str = "/opt/homebrew/bin:/usr/local/bin";

pub(crate) fn environment(get: &dyn Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = ENVIRONMENT
        .iter()
        .filter_map(|key| get(key).map(|value| (key.to_string(), value)))
        .collect();
    if let Some((_, path)) = env.iter_mut().find(|(key, _)| key == "PATH") {
        *path = format!("{path}:{PROGRAMS}");
    }
    env.push(("TERM".into(), "xterm-256color".into()));
    env
}

// MARK: The saved machines

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u64,
    machines: Vec<Machine>,
}

#[derive(Default)]
struct Held {
    machines: Vec<Machine>,
    /// A newer app's file, or one that can't be read or moved: left exactly as it is.
    locked: bool,
}

fn read(file: &Path) -> Held {
    let locked = || Held {
        locked: true,
        ..Held::default()
    };
    let Ok(metadata) = std::fs::metadata(file) else {
        return Held::default();
    };
    if metadata.len() <= MAX_FILE {
        let Ok(data) = std::fs::read(file) else { return locked() };
        let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
        if value["version"].as_u64().is_some_and(|version| version > VERSION) {
            return locked();
        }
        let good = |machine: &Machine| machine.address.clone().checked().is_ok_and(|checked| checked == machine.address);
        if let Some(saved) = serde_json::from_value::<Saved>(value)
            .ok()
            .filter(|saved| saved.version == VERSION && saved.machines.len() <= MAXIMUM && saved.machines.iter().all(good))
        {
            return Held {
                machines: saved.machines,
                ..Held::default()
            };
        }
    }
    match std::fs::rename(file, file.with_file_name(format!("machines.damaged-{}.json", Uuid::new_v4()))) {
        Ok(()) => Held::default(),
        Err(_) => locked(),
    }
}

pub(crate) fn not_found() -> Failure {
    Failure::new("machineNotFound", "That machine isn’t in Vix Code any more.")
}

pub(crate) struct Machines {
    file: PathBuf,
    /// The system's ssh; a test's stand-in.
    pub(crate) ssh: PathBuf,
    held: Mutex<Held>,
}

impl Machines {
    pub(crate) fn new(file: PathBuf) -> Arc<Self> {
        Self::with_ssh(file, SSH.into())
    }

    pub(crate) fn with_ssh(file: PathBuf, ssh: PathBuf) -> Arc<Self> {
        let held = Mutex::new(read(&file));
        Arc::new(Machines { file, ssh, held })
    }

    pub(crate) fn list(&self) -> Vec<Machine> {
        self.held.lock().unwrap().machines.clone()
    }

    pub(crate) fn get(&self, id: Uuid) -> Result<Machine, Failure> {
        self.list().into_iter().find(|machine| machine.id == id).ok_or_else(not_found)
    }

    fn change(&self, change: impl FnOnce(&mut Vec<Machine>) -> Result<(), Failure>) -> Result<(), Failure> {
        let mut held = self.held.lock().unwrap();
        if held.locked {
            return Err(Failure::new(
                "machinesReadOnly",
                "This version of Vix Code can’t read your list of machines, so it left them as they are. Update it to change them.",
            ));
        }
        let mut machines = held.machines.clone();
        change(&mut machines)?;
        let storage = |_| Failure::new("storage", "Vix Code couldn’t save your machines.");
        let saved = Saved {
            version: VERSION,
            machines,
        };
        write_atomically(&self.file, &serde_json::to_vec(&saved).unwrap_or_default()).map_err(storage)?;
        held.machines = saved.machines;
        Ok(())
    }

    pub(crate) fn add(&self, address: Address) -> Result<Machine, Failure> {
        let machine = Machine {
            id: Uuid::new_v4(),
            address: address.checked()?,
        };
        self.change(|machines| {
            if machines.iter().any(|other| other.address == machine.address) {
                return Err(Failure::invalid("That machine is already in the list."));
            }
            if machines.len() >= MAXIMUM {
                return Err(Failure::invalid("Remove a machine to add another."));
            }
            machines.push(machine.clone());
            Ok(())
        })?;
        Ok(machine)
    }

    /// Gives a saved machine another address, under the checks of a new one. What is open on it isn't touched: a terminal
    /// keeps the address it started with until it reconnects (`Tab::machine`), and an open port its own.
    pub(crate) fn edit(&self, id: Uuid, address: Address) -> Result<(), Failure> {
        let address = address.checked()?;
        self.change(|machines| {
            if machines.iter().any(|other| other.id != id && other.address == address) {
                return Err(Failure::invalid("That machine is already in the list."));
            }
            let machine = machines.iter_mut().find(|machine| machine.id == id).ok_or_else(not_found)?;
            machine.address = address;
            Ok(())
        })
    }

    pub(crate) fn remove(&self, id: Uuid) -> Result<(), Failure> {
        self.change(|machines| {
            machines.retain(|machine| machine.id != id);
            Ok(())
        })
    }
}

// MARK: Its terminals

impl Terminals {
    /// A machine's page as its terminals reach it: at the machine's own address when one of them does, else at the one
    /// they started with.
    pub(crate) fn page_machine(&self, page: Uuid) -> Result<Machine, Failure> {
        let Some(Place::Machine(id)) = self.page(page).map(|page| page.place) else {
            return Err(Failure::new("terminalNotFound", "That terminal isn't open."));
        };
        let saved = self.machine(id)?;
        let mut started = self.book.machines_of(page);
        Ok(if started.is_empty() || started.contains(&saved) {
            saved
        } else {
            started.swap_remove(0)
        })
    }

    /// Whether a page still has a use for a port at `address`: one of its terminals is there, or would be.
    pub(crate) fn page_reaches(&self, page: Uuid, address: &Address) -> bool {
        let there = |machine: &Machine| machine.address.same_connection(address);
        self.page_machine(page).is_ok_and(|machine| there(&machine)) || self.book.machines_of(page).iter().any(there)
    }

    /// The machine's page a tab is in, and the machine as that tab reaches it; None for a tab on this computer.
    pub(crate) fn machine_page_of(&self, tab: Uuid) -> Option<(Uuid, Machine)> {
        let (page, started) = {
            let tabs = self.book.tabs.lock().unwrap();
            let tab = tabs.get(&tab)?;
            (tab.lane, tab.machine.clone())
        };
        let machine = self.page_machine(page).ok()?;
        Some((page, started.unwrap_or(machine)))
    }

    /// A new terminal on a machine: the person's shell there, or an agent's program from the fixed table.
    pub(crate) async fn open_machine(&self, machine: Uuid, agent: Option<String>, size: Size) -> Result<(Uuid, Uuid, String), Failure> {
        self.machine(machine)?;
        let launch = agent.map_or(Launch::Shell, |agent| Launch::Agent { agent });
        self.open_place(Place::Machine(machine), &launch, size).await
    }

    /// The machine was removed: its terminals and their ports end and are forgotten.
    pub(crate) fn forget_machine(&self, machine: Uuid) {
        for page in self.pages_at(Place::Machine(machine)) {
            self.forget_lane(page);
        }
    }
}

// MARK: Commands

#[tauri::command]
pub(crate) async fn machines_list(machines: State<'_, Arc<Machines>>) -> Result<Vec<Machine>, Failure> {
    Ok(machines.list())
}

#[tauri::command]
pub(crate) async fn machine_add(machines: State<'_, Arc<Machines>>, address: Address) -> Result<Vec<Machine>, Failure> {
    machines.add(address)?;
    Ok(machines.list())
}

#[tauri::command]
pub(crate) async fn machine_edit(
    machines: State<'_, Arc<Machines>>,
    remotes: State<'_, Arc<Remotes>>,
    machine: Uuid,
    address: Address,
) -> Result<Vec<Machine>, Failure> {
    remotes.may_edit(machine, &address)?;
    machines.edit(machine, address)?;
    Ok(machines.list())
}

#[tauri::command]
pub(crate) async fn machine_remove(
    machines: State<'_, Arc<Machines>>,
    terminals: State<'_, Arc<Terminals>>,
    remotes: State<'_, Arc<Remotes>>,
    machine: Uuid,
) -> Result<Vec<Machine>, Failure> {
    machines.remove(machine)?;
    terminals.forget_machine(machine);
    remotes.forget(machine).await;
    Ok(machines.list())
}

/// A new terminal on a saved machine. The webview names the machine and, for an agent, its id.
#[tauri::command]
pub(crate) async fn machine_open(
    terminals: State<'_, Arc<Terminals>>,
    machine: Uuid,
    agent: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let (page, id, title) = terminals.open_machine(machine, agent, Size::checked(cols, rows)?).await?;
    Ok(json!({ "page": page, "id": id, "title": title }))
}

/// A stand-in for `ssh`, for this module's tests and `machine_ports.rs`'s. No test runs the system's own, and none
/// reaches another machine: it writes down its arguments and its environment, then plays the machine itself.
#[cfg(all(test, unix))]
pub(crate) mod stand_in {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    pub(crate) struct StandIn {
        pub root: PathBuf,
        pub ssh: PathBuf,
    }

    /// `says`: what it prints before it fails with 255. `port`: where its `-W` leads instead of the machine's port.
    /// A `sw_vers` in `there/bin` answers for the machine's own, which only a Mac has.
    /// A terminal's command runs as the machine's login shell would run it, at home in `there`.
    const SCRIPT: &str = r#"#!/bin/bash
root='ROOT'
call=$(mktemp "$root/calls/XXXXXXXX")
printf '%s\0' "$@" > "$call.args"
/usr/bin/env > "$call.env"
if [ -e "$root/says" ]; then /bin/cat "$root/says" >&2; exit 255; fi
for last in "$@"; do :; done
[ "$last" = true ] && exit 0
[ -e "$root/there/bin/sw_vers" ] && last=${last//\/usr\/bin\/sw_vers/$root/there/bin/sw_vers}
case " $* " in
  *" -W "*)
    { exec 3<>"/dev/tcp/127.0.0.1/$(/bin/cat "$root/port")"; } 2>/dev/null || {
      echo 'channel 0: open failed: connect failed: Connection refused' >&2
      exit 255
    }
    /bin/cat >&3 <&0 & up=$!
    /bin/cat <&3
    kill $up 2>/dev/null
    exit 0 ;;
esac
exec /usr/bin/env -i HOME="$root/there" SHELL=/bin/sh PATH="$root/there/bin:/usr/bin:/bin" TERM=dumb /bin/sh -c "$last"
"#;

    impl StandIn {
        pub(crate) fn new() -> Self {
            let root = std::env::temp_dir().join(format!("vix-ssh-{}", Uuid::new_v4()));
            for folder in ["calls", "there/bin", "there/code/acme"] {
                std::fs::create_dir_all(root.join(folder)).unwrap();
            }
            let root = root.canonicalize().unwrap();
            let ssh = root.join("ssh");
            std::fs::write(&ssh, SCRIPT.replace("ROOT", root.to_str().unwrap())).unwrap();
            std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o700)).unwrap();
            StandIn { root, ssh }
        }

        pub(crate) fn machines(&self) -> Arc<Machines> {
            Machines::with_ssh(self.root.join("machines.json"), self.ssh.clone())
        }

        pub(crate) fn says(&self, words: &str) {
            std::fs::write(self.root.join("says"), words).unwrap();
        }

        fn read(&self, extension: &str) -> Vec<String> {
            let mut files: Vec<PathBuf> = std::fs::read_dir(self.root.join("calls"))
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.extension().is_some_and(|found| found == extension))
                .collect();
            files.sort_by_key(|path| std::fs::metadata(path).unwrap().modified().unwrap());
            files.iter().map(|path| std::fs::read_to_string(path).unwrap()).collect()
        }

        /// Every call's arguments, oldest first.
        pub(crate) fn calls(&self) -> Vec<Vec<String>> {
            let words = |text: String| text.split_terminator('\0').map(String::from).collect();
            self.read("args").into_iter().map(words).collect()
        }

        /// The names of every call's variables.
        pub(crate) fn variables(&self) -> Vec<Vec<String>> {
            let names = |text: String| text.lines().filter_map(|line| Some(line.split_once('=')?.0.to_owned())).collect();
            self.read("env").into_iter().map(names).collect()
        }
    }

    impl Drop for StandIn {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    pub(crate) fn address(host: &str) -> Address {
        Address {
            host: host.into(),
            user: None,
            port: None,
            folder: None,
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::stand_in::{address, StandIn};
    use super::*;
    use crate::machine_ports::Ports;
    use crate::terminal::{Event, NativePty, Shell, WINDOW};
    use std::time::{Duration, Instant};

    const SIZE: Size = Size { cols: 120, rows: 24 };
    const HOSTILE: [&str; 13] = [
        "-oProxyCommand=touch owned",
        "--",
        "a;touch owned",
        "$(touch owned)",
        "`touch owned`",
        "a'; touch owned; '",
        "a\"; touch owned; \"",
        "a\ntouch owned",
        "a b",
        "a\0b",
        "a|touch owned",
        "a&touch owned",
        "a\\",
    ];

    fn machine(address: Address) -> Machine {
        Machine {
            id: Uuid::new_v4(),
            address: address.checked().unwrap(),
        }
    }

    #[test]
    fn only_plain_names_users_ports_and_folders_are_taken() {
        for good in ["build-box", "10.0.0.7", "box.acme.com", "my_box", "fe80::1", " build-box "] {
            assert_eq!(address(good).checked().unwrap().host, good.trim());
        }
        for bad in HOSTILE.into_iter().chain(["", "-", "ada@box", "box:22", "ssh://box", "bóx", "%h"]) {
            assert_eq!(address(bad).checked().unwrap_err().reason, "invalidInput", "{bad:?}");
            let user = Address {
                user: Some(bad.into()),
                ..address("box")
            };
            assert!(user.checked().map_or(true, |kept| kept.user.is_none() && bad.is_empty()), "{bad:?}");
            for folder in [bad.to_owned(), format!("~/{bad}")] {
                let place = Address {
                    folder: Some(folder.clone()),
                    ..address("box")
                };
                // In a folder, quoting makes the rest of a shell's characters plain text (below); spaces, line breaks,
                // control characters and backslashes are refused.
                let odd = folder.contains(|c: char| c.is_whitespace() || c.is_control() || c == '\\');
                let whole = folder.starts_with("~/");
                assert_eq!(place.checked().is_err(), !folder.is_empty() && (odd || !whole), "{folder:?}");
            }
        }
        for bad in ["code", "~ada/code", "./code", "../x", "$HOME"] {
            let place = Address {
                folder: Some(bad.into()),
                ..address("box")
            };
            assert!(place.checked().is_err(), "{bad}");
        }
        let zero = Address {
            port: Some(0),
            ..address("box")
        };
        assert!(zero.checked().is_err());
        assert!(address(&"a".repeat(254)).checked().is_err());
        // What isn't one of the four fields is refused, a password first of all.
        assert!(serde_json::from_value::<Address>(json!({ "host": "box", "password": "x" })).is_err());
    }

    #[test]
    fn the_arguments_are_fixed_and_the_name_comes_after_them() {
        let box_ = machine(Address {
            user: Some("ada".into()),
            port: Some(2222),
            folder: Some("~/code/acme".into()),
            ..address("build-box")
        });
        let always = [
            "-a",
            "-x",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "ControlMaster=no",
            "-o",
            "RemoteCommand=none",
            "-o",
            "Tunnel=no",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "-p",
            "2222",
            "-l",
            "ada",
        ];
        let quiet = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-T"];
        let terminal = box_.terminal_args(None);
        assert_eq!(terminal[..always.len()], always);
        assert_eq!(terminal[always.len()..always.len() + 3], ["-t", "--", "build-box"]);
        assert_eq!(terminal.len(), always.len() + 4, "one remote command, as one argument");
        assert!(terminal.last().unwrap().ends_with(" vixcode '~/code/acme'"));
        assert_eq!(box_.probe_args(), [&always[..], &quiet, &["--", "build-box", "true"]].concat());
        assert_eq!(
            box_.stream_args(5173),
            [&always[..], &quiet, &["-W", "localhost:5173", "--", "build-box"]].concat()
        );
        // Nothing here touches how a host key is checked, forwards an agent or X11, or opens a port.
        for args in [terminal, box_.probe_args(), box_.stream_args(5173)] {
            for word in [
                "HostKey",
                "KnownHosts",
                "Password",
                "-A",
                "-X",
                "-Y",
                "-L",
                "-R",
                "-D",
                "-f",
                "ForwardAgent",
            ] {
                assert!(
                    !args.iter().any(|arg| arg == word || arg.contains("=") && arg.contains(word)),
                    "{word}"
                );
            }
        }
    }

    #[test]
    fn a_quoted_word_stays_one_word_in_every_shell() {
        let stand_in = StandIn::new();
        let shells = ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash", "/bin/ksh"];
        for shell in shells.into_iter().filter(|shell| Path::new(shell).exists()) {
            for word in HOSTILE.into_iter().filter(|word| !word.contains('\0')) {
                let output = std::process::Command::new(shell)
                    .args(["-c", &format!("printf '%s|' {}", quoted(word))])
                    .current_dir(&stand_in.root)
                    .output()
                    .unwrap();
                assert_eq!(String::from_utf8(output.stdout).unwrap(), format!("{word}|"), "{shell}");
            }
        }
        assert!(!stand_in.root.join("owned").exists());
        assert!(
            !SCRIPT.contains(['\\', '!', '\n']),
            "a login shell that isn't sh passes it on as written"
        );
        for (_, program, args, _) in crate::terminal_launch::AGENT_PROGRAMS {
            for word in std::iter::once(program).chain(args.iter()) {
                assert!(is_word(word, 64), "{word} is joined into a command there");
            }
        }
    }

    #[test]
    fn a_folder_with_shell_characters_is_only_a_folder() {
        let stand_in = StandIn::new();
        let there = stand_in.root.join("there");
        for name in ["$(touch${IFS}owned)", "a;touch${IFS}owned", "it's", "`id`", "-rf"] {
            std::fs::create_dir_all(there.join(name)).unwrap();
            let place = machine(Address {
                folder: Some(format!("~/{name}")),
                ..address("box")
            });
            let pwd = Program {
                program: "pwd".into(),
                args: vec!["-P".into()],
                title: String::new(),
            };
            for shell in ["/bin/sh", "/bin/zsh", "/bin/tcsh"]
                .into_iter()
                .filter(|shell| Path::new(shell).exists())
            {
                let output = std::process::Command::new(shell)
                    .args(["-c", place.terminal_args(Some(&pwd)).last().unwrap()])
                    .env_clear()
                    .env("HOME", &there)
                    .env("PATH", "/usr/bin:/bin")
                    .env("SHELL", "/bin/sh")
                    .current_dir(&stand_in.root)
                    .output()
                    .unwrap();
                let said = String::from_utf8_lossy(&output.stdout).into_owned();
                assert_eq!(said.trim_end(), there.join(name).to_str().unwrap(), "{shell}: {output:?}");
            }
        }
        assert!(!there.join("owned").exists() && !stand_in.root.join("owned").exists());
    }

    #[test]
    fn the_list_is_kept_checked_and_left_alone_when_newer() {
        let stand_in = StandIn::new();
        let machines = stand_in.machines();
        let added = machines.add(address("build-box")).unwrap();
        assert_eq!(machines.add(address("build-box")).unwrap_err().reason, "invalidInput", "once each");
        assert_eq!(machines.add(address("-oProxyCommand=x")).unwrap_err().reason, "invalidInput");
        assert_eq!(stand_in.machines().list(), std::slice::from_ref(&added), "after a restart");
        machines.remove(added.id).unwrap();
        assert_eq!(machines.get(added.id).unwrap_err().reason, "machineNotFound");

        // A name somebody put into the file by hand is checked like a typed one.
        let file = stand_in.root.join("machines.json");
        let bad = json!({ "version": 1, "machines": [{ "id": Uuid::new_v4(), "address": { "host": "-oProxyCommand=x" } }] });
        std::fs::write(&file, bad.to_string()).unwrap();
        assert!(stand_in.machines().list().is_empty());
        assert!(!file.exists(), "set aside");

        let newer = json!({ "version": 2, "machines": [] }).to_string();
        std::fs::write(&file, &newer).unwrap();
        assert_eq!(stand_in.machines().add(address("box")).unwrap_err().reason, "machinesReadOnly");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), newer);
    }

    #[test]
    fn a_saved_machine_is_changed_with_the_checks_of_a_new_one() {
        let stand_in = StandIn::new();
        let machines = stand_in.machines();
        let added = machines.add(address("build-box")).unwrap();
        machines.add(address("studio")).unwrap();
        for bad in HOSTILE.into_iter().chain(["", "ada@box"]) {
            assert_eq!(machines.edit(added.id, address(bad)).unwrap_err().reason, "invalidInput", "{bad:?}");
        }
        assert_eq!(
            machines.edit(added.id, address("studio")).unwrap_err().message,
            "That machine is already in the list."
        );
        assert_eq!(machines.get(added.id).unwrap(), added, "a refusal changes nothing");
        machines.edit(added.id, address("build-box")).unwrap();
        let moved = Address {
            port: Some(2222),
            ..address(" render-02 ")
        };
        machines.edit(added.id, moved).unwrap();
        let hosts = |machines: &Machines| machines.list().iter().map(|m| m.address.host.clone()).collect::<Vec<_>>();
        assert_eq!(hosts(&machines), ["render-02", "studio"], "it keeps its place");
        let again = stand_in.machines();
        assert_eq!(again.get(added.id).unwrap().address.port, Some(2222), "after a restart");
        assert_eq!(
            machines.edit(Uuid::new_v4(), address("other")).unwrap_err().reason,
            "machineNotFound"
        );

        let newer = json!({ "version": 2, "machines": [] }).to_string();
        std::fs::write(stand_in.root.join("machines.json"), &newer).unwrap();
        assert_eq!(
            stand_in.machines().edit(added.id, address("box")).unwrap_err().reason,
            "machinesReadOnly"
        );
        assert_eq!(std::fs::read_to_string(stand_in.root.join("machines.json")).unwrap(), newer);
    }

    #[test]
    fn a_tab_named_after_its_machine_takes_the_new_name_and_the_persons_own_stays() {
        let named = |title: &str| renamed(title, "build-box", "studio");
        assert_eq!(named("build-box").as_deref(), Some("studio"));
        assert_eq!(named("build-box 2").as_deref(), Some("studio 2"));
        assert_eq!(named("Goose · build-box").as_deref(), Some("Goose · studio"));
        for own in ["build-box logs", "my build-box", "deploy", "build-box-2", "build-box "] {
            assert_eq!(named(own), None, "{own}");
        }
    }

    struct Fixture {
        stand_in: StandIn,
        machines: Arc<Machines>,
        terminals: Terminals,
        events: Arc<Mutex<Vec<Event>>>,
    }

    fn fixture(stand_in: StandIn) -> Fixture {
        let machines = stand_in.machines();
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let home = stand_in.root.to_str().unwrap().to_owned();
        // This Mac's variables, with what must never leave it.
        let variables = move |key: &str| match key {
            "HOME" => Some(home.clone()),
            "PATH" => Some("/usr/bin:/bin".into()),
            _ => Some(format!("mine-{key}")),
        };
        let shell = Shell {
            program: "/bin/sh".into(),
            args: Vec::new(),
        };
        let sink = Arc::new(move |event| sink.lock().unwrap().push(event));
        let terminals = Terminals::new(None, Box::new(NativePty), sink, shell, Box::new(variables))
            .with_machines(machines.clone(), Arc::new(Ports::default()))
            .saving_to(stand_in.root.join("Terminals"));
        Fixture {
            stand_in,
            machines,
            terminals,
            events,
        }
    }

    impl Fixture {
        fn output(&self, id: Uuid) -> String {
            self.terminals.ack(id, WINDOW).ok();
            let events = self.events.lock().unwrap();
            let data = events.iter().filter_map(|event| match event {
                Event::Output { id: from, data } if *from == id => Some(data.as_str()),
                _ => None,
            });
            data.collect()
        }

        fn ended(&self, id: Uuid) -> Option<Option<u32>> {
            self.events.lock().unwrap().iter().find_map(|event| match event {
                Event::Exit { id: from, code } if *from == id => Some(*code),
                _ => None,
            })
        }
    }

    fn eventually(what: &str, mut check: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !check() {
            assert!(Instant::now() < deadline, "waited for {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[tokio::test]
    async fn a_machines_terminal_is_a_shell_in_its_folder_there() {
        let f = fixture(StandIn::new());
        let added = f
            .machines
            .add(Address {
                folder: Some("~/code/acme".into()),
                ..address("build-box")
            })
            .unwrap();
        let (page, id, title) = f.terminals.open_machine(added.id, None, SIZE).await.unwrap();
        assert_eq!(title, "build-box");
        f.terminals.write(id, "echo \"at-$(pwd -P)\"\r").unwrap();
        let expected = format!("at-{}/there/code/acme", f.stand_in.root.display());
        eventually("the folder there", || f.output(id).contains(&expected));
        let info = &f.terminals.pages()[0];
        assert_eq!((info.id, info.project, info.machine), (page, None, Some(added.id)));

        // None of this Mac's variables go along, apart from what ssh itself needs.
        let mut names = f.stand_in.variables().remove(0);
        names.retain(|name| !matches!(name.as_str(), "PWD" | "SHLVL" | "_"));
        names.sort();
        assert_eq!(
            names,
            ["HOME", "LOGNAME", "PATH", "SHELL", "SSH_AUTH_SOCK", "TERM", "TMPDIR", "USER"]
        );

        // Closing asks, even at the prompt: what runs there isn't known here.
        assert_eq!(f.terminals.running(id).as_deref(), Some("ssh build-box"));
        // It is no lane: no tool, file list, diff or browser call of an agent's resolves it.
        for known in [page, id, added.id] {
            assert!(f.terminals.lane_copy(known).is_none() && f.terminals.lane_project(known).is_none());
        }
        // Only a shell or an agent from the table runs there, never the webview's own words.
        let refused = f
            .terminals
            .create(page, None, SIZE, &Launch::Command { argv: vec!["ls".into()] }, None)
            .await;
        assert_eq!(refused.unwrap_err().reason, "invalidInput");
        let unknown = f.terminals.open_machine(added.id, Some("claude; id".into()), SIZE).await;
        assert_eq!(unknown.unwrap_err().reason, "invalidInput");
        assert_eq!(f.terminals.pages().len(), 1, "a refused one leaves no tab");
        assert_eq!(f.stand_in.calls().len(), 1);

        // Removing the machine ends its terminals.
        f.machines.remove(added.id).unwrap();
        f.terminals.forget_machine(added.id);
        assert!(f.terminals.pages().is_empty() && f.terminals.open_count() == 0);
        assert_eq!(
            f.terminals.open_machine(added.id, None, SIZE).await.unwrap_err().reason,
            "machineNotFound"
        );
    }

    #[tokio::test]
    async fn an_agent_starts_there_from_the_fixed_table() {
        let f = fixture(StandIn::new());
        let added = f.machines.add(address("build-box")).unwrap();
        let goose = f.stand_in.root.join("there/bin/goose");
        std::fs::write(&goose, "#!/bin/sh\necho \"goose-$1-$PWD\"\nsleep 30\n").unwrap();
        std::fs::set_permissions(&goose, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        let (_, id, title) = f.terminals.open_machine(added.id, Some("goose".into()), SIZE).await.unwrap();
        assert_eq!(title, "Goose · build-box");
        let expected = format!("goose-session-{}/there", f.stand_in.root.display());
        eventually("the agent there", || f.output(id).contains(&expected));
        // One that isn't installed there: the shell's own code for it.
        let (_, id, _) = f.terminals.open_machine(added.id, Some("codex".into()), SIZE).await.unwrap();
        eventually("its end", || f.ended(id).is_some());
        assert_eq!(f.ended(id), Some(Some(127)), "{}", f.output(id));
    }

    #[tokio::test]
    async fn a_lost_connection_is_told_and_starts_again_only_when_asked() {
        let f = fixture(StandIn::new());
        let added = f.machines.add(address("build-box")).unwrap();
        f.stand_in.says("client_loop: send disconnect: Broken pipe\n");
        let (page, id, _) = f.terminals.open_machine(added.id, None, SIZE).await.unwrap();
        eventually("the end", || f.ended(id).is_some());
        assert_eq!(f.ended(id), Some(Some(255)));
        let tabs = f.terminals.tabs(page).unwrap();
        assert_eq!((tabs[0].id, tabs[0].state), (id, "ended"), "the tab stays, with what it showed");
        assert!(tabs[0].scrollback.contains("Broken pipe"));
        assert_eq!(f.stand_in.calls().len(), 1, "nothing connects by itself");

        std::fs::remove_file(f.stand_in.root.join("says")).unwrap();
        let (again, title) = f.terminals.create(page, None, SIZE, &Launch::Shell, Some(id)).await.unwrap();
        assert_eq!(title, "build-box");
        assert!(f.terminals.tabs(page).unwrap()[0].scrollback.contains("Connecting again"));
        f.terminals.write(again, "echo back-$((1+1))\r").unwrap();
        eventually("the new shell", || f.output(again).contains("back-2"));

        // After a quit the page is there, and still nothing connects by itself.
        f.terminals.close_all_at_quit(Duration::from_millis(500));
        let calls = f.stand_in.calls().len();
        let Fixture { stand_in, terminals, .. } = f;
        drop(terminals);
        let f = fixture(stand_in);
        assert_eq!(f.terminals.pages()[0].machine, Some(added.id));
        assert_eq!(f.terminals.tabs(page).unwrap()[0].state, "waiting");
        assert_eq!(f.stand_in.calls().len(), calls);
    }

    #[tokio::test]
    async fn a_terminal_keeps_its_address_until_it_reconnects() {
        let f = fixture(StandIn::new());
        let added = f.machines.add(address("build-box")).unwrap();
        let (page, id, _) = f.terminals.open_machine(added.id, None, SIZE).await.unwrap();
        assert_eq!(f.terminals.pages()[0].address, None, "it's on the machine's own");
        let moved = Address {
            user: Some("sam".into()),
            ..address("studio")
        };
        f.machines.edit(added.id, moved.clone()).unwrap();

        // What runs goes on where it is, and says so: its name, its question and what its ports use.
        f.terminals.write(id, "echo still-$((1+1))\r").unwrap();
        eventually("the same shell", || f.output(id).contains("still-2"));
        assert_eq!(f.stand_in.calls().len(), 1);
        let info = &f.terminals.pages()[0];
        assert_eq!((info.title.as_str(), &info.address), ("build-box", &Some(address("build-box"))));
        assert_eq!(f.terminals.running(id).as_deref(), Some("ssh build-box"));
        assert_eq!(f.terminals.page_machine(page).unwrap().address, address("build-box"));
        assert_eq!(f.terminals.machine_page_of(id).unwrap().1.address, address("build-box"));
        // A new terminal is on the new address, beside it too.
        let (other, _, title) = f.terminals.open_machine(added.id, None, SIZE).await.unwrap();
        assert_eq!((title.as_str(), f.terminals.pages()[1].address.clone()), ("studio", None));
        let at_new = |count: usize| {
            let calls = f.stand_in.calls();
            let last = calls.last().unwrap();
            calls.len() == count && ["sam", "studio"].iter().all(|word| last.iter().any(|arg| arg == word))
        };
        eventually("its connection", || at_new(2));
        f.terminals.forget_lane(other);

        f.terminals.write(id, "exit\r").unwrap();
        eventually("its end", || f.ended(id).is_some());
        assert_eq!(
            f.terminals.page_machine(page).unwrap().address,
            address("build-box"),
            "until it reconnects"
        );
        let (again, title) = f.terminals.create(page, None, SIZE, &Launch::Shell, Some(id)).await.unwrap();
        assert_eq!(title, "studio");
        eventually("the new address", || at_new(3));
        assert_eq!(f.terminals.pages()[0].address, None);
        assert_eq!(f.terminals.page_machine(page).unwrap().address, moved);
        assert_eq!(f.terminals.running(again).as_deref(), Some("ssh studio"));

        // The person's own name for a tab stays.
        f.terminals.rename(again, "deploy").unwrap();
        f.machines.edit(added.id, address("build-box")).unwrap();
        f.terminals.write(again, "exit\r").unwrap();
        eventually("its end", || f.ended(again).is_some());
        let (_, title) = f.terminals.create(page, None, SIZE, &Launch::Shell, Some(again)).await.unwrap();
        assert_eq!(title, "deploy");
    }

    #[tokio::test]
    async fn a_folder_that_is_not_there_is_said() {
        let f = fixture(StandIn::new());
        let added = f
            .machines
            .add(Address {
                folder: Some("~/gone".into()),
                ..address("build-box")
            })
            .unwrap();
        let (_, id, _) = f.terminals.open_machine(added.id, None, SIZE).await.unwrap();
        eventually("its end", || f.ended(id).is_some());
        assert_eq!(f.ended(id), Some(Some(1)));
        assert!(f.output(id).contains("This folder is not on this machine: "));
    }
}
