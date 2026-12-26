//! What runs on this Mac in the lanes' copies (gap 1.24): each terminal's running command with the ports it listens on,
//! and anything else that listens from inside a copy. The dev servers are the engine's own (`environments.rs`).
//!
//! Reads ids, names, working folders and listening ports, nothing else; nothing is matched by name. Only a command in
//! one of Vix Code's own terminals can be stopped here, through that terminal: the webview names a tab, never a process.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::State;
use uuid::Uuid;

use crate::failure::Failure;
use crate::terminal::{Live, Terminals};

const ROWS: usize = 200;
const LSOF_FOR: Duration = Duration::from_secs(10);
/// Shells that wait at their prompt; a terminal whose program is one of these and has nothing in front runs nothing.
const SHELLS: [&str; 8] = ["zsh", "bash", "sh", "fish", "dash", "ksh", "tcsh", "nu"];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Running {
    lane: Uuid,
    /// The terminal tab it runs in; None for a process outside Vix Code's terminals, which can't be stopped here.
    tab: Option<Uuid>,
    /// The tab's name.
    title: Option<String>,
    /// The program's name as the system has it.
    process: String,
    ports: Vec<u16>,
    /// Outside a terminal: whether Vix Code (its engine, an agent) started it.
    ours: bool,
}

/// One process as the system reports it.
#[derive(Clone, Debug)]
pub(crate) struct Process {
    pub(crate) pid: i32,
    parent: i32,
    session: i32,
    pub(crate) name: String,
    pub(crate) cwd: Option<PathBuf>,
}

/// A name for the window: no control characters, at most 40.
pub(crate) fn shown(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    if name.trim().is_empty() {
        "A program".into()
    } else {
        name
    }
}

/// `pid` or one of the processes it was started by is `ancestor`.
fn descends(processes: &HashMap<i32, Process>, pid: i32, ancestor: i32) -> bool {
    let mut at = pid;
    for _ in 0..64 {
        if at == ancestor {
            return true;
        }
        match processes.get(&at) {
            Some(process) if process.parent > 1 => at = process.parent,
            _ => return false,
        }
    }
    false
}

/// The rows, from what the system said. `me`: this app's own process.
fn rows(live: &[Live], copies: &[(Uuid, PathBuf)], processes: &[Process], ports: &HashMap<i32, Vec<u16>>, me: i32) -> Vec<Running> {
    let by_pid: HashMap<i32, Process> = processes.iter().map(|p| (p.pid, p.clone())).collect();
    let mut found = Vec::new();
    let leaders: HashSet<i32> = live.iter().map(|tab| tab.leader).collect();
    let listening = |pids: &[&Process]| {
        let mut all: Vec<u16> = pids.iter().flat_map(|p| ports.get(&p.pid).cloned().unwrap_or_default()).collect();
        all.sort_unstable();
        all.dedup();
        all
    };
    for tab in live {
        let members: Vec<&Process> = processes.iter().filter(|p| p.session == tab.leader).collect();
        let open = listening(&members);
        let leader = by_pid.get(&tab.leader).map(|p| p.name.as_str()).unwrap_or_default();
        let front = tab.foreground.filter(|&group| group != tab.leader);
        // A login shell's name starts with a dash.
        let shell = leader.is_empty() || SHELLS.contains(&leader.trim_start_matches('-'));
        if open.is_empty() && front.is_none() && shell {
            continue;
        }
        let name = front
            .and_then(|group| by_pid.get(&group))
            .or_else(|| members.iter().find(|p| ports.contains_key(&p.pid)).copied())
            .map_or(leader, |p| p.name.as_str());
        found.push(Running {
            lane: tab.lane,
            tab: Some(tab.id),
            title: Some(tab.title.clone()),
            process: shown(name),
            ports: open,
            ours: true,
        });
    }
    // Anything else that listens from inside a copy.
    for process in processes.iter().filter(|p| !leaders.contains(&p.session)) {
        let (Some(open), Some(cwd)) = (ports.get(&process.pid), &process.cwd) else {
            continue;
        };
        let Some((lane, _)) = copies.iter().find(|(_, copy)| cwd.starts_with(copy)) else {
            continue;
        };
        found.push(Running {
            lane: *lane,
            tab: None,
            title: None,
            process: shown(&process.name),
            ports: open.clone(),
            ours: descends(&by_pid, process.pid, me),
        });
    }
    found.truncate(ROWS);
    found
}

/// `lsof -Fpn`'s answer: a `p<pid>` line, then one `n<address>:<port>` line for each socket.
fn listening_ports(text: &str) -> HashMap<i32, Vec<u16>> {
    let mut found: HashMap<i32, Vec<u16>> = HashMap::new();
    let mut pid = None;
    for line in text.lines() {
        if let Some(id) = line.strip_prefix('p') {
            pid = id.parse().ok();
        } else if let (Some(pid), Some(port)) = (pid, line.strip_prefix('n').and_then(|name| name.rsplit(':').next()?.parse().ok())) {
            let ports = found.entry(pid).or_default();
            if !ports.contains(&port) {
                ports.push(port);
            }
        }
    }
    for ports in found.values_mut() {
        ports.sort_unstable();
    }
    found
}

/// The ports these processes listen on. Fixed words and process ids; nothing from the window or a project.
pub(crate) async fn ports_of(pids: &[i32]) -> HashMap<i32, Vec<u16>> {
    let program = ["/usr/sbin/lsof", "/usr/bin/lsof"]
        .into_iter()
        .find(|path| Path::new(path).is_file());
    let (Some(program), false) = (program, pids.is_empty()) else {
        return HashMap::new();
    };
    let list = pids.iter().map(i32::to_string).collect::<Vec<_>>().join(",");
    let mut command = tokio::process::Command::new(program);
    command
        .args(["-nP", "-a", "-p", &list, "-iTCP", "-sTCP:LISTEN", "-Fpn"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    // It answers 1 when some process has no such socket; what it wrote still counts.
    match tokio::time::timeout(LSOF_FOR, command.output()).await {
        Ok(Ok(output)) => listening_ports(&String::from_utf8_lossy(&output.stdout)),
        _ => HashMap::new(),
    }
}

#[cfg(target_os = "macos")]
fn process(pid: i32) -> Option<Process> {
    use std::os::unix::ffi::OsStrExt;
    fn info<T>(pid: i32, flavor: libc::c_int) -> Option<T> {
        let size = std::mem::size_of::<T>() as libc::c_int;
        let mut value = std::mem::MaybeUninit::<T>::zeroed();
        // SAFETY: a buffer of the size it's told, plain C data, read only when the call filled all of it.
        unsafe { (libc::proc_pidinfo(pid, flavor, 0, value.as_mut_ptr().cast(), size) == size).then(|| value.assume_init()) }
    }
    let basic: libc::proc_bsdinfo = info(pid, libc::PROC_PIDTBSDINFO)?;
    let cwd = info::<libc::proc_vnodepathinfo>(pid, libc::PROC_PIDVNODEPATHINFO).and_then(|paths| {
        // SAFETY: `vip_path` is one buffer of bytes, declared in rows; it's NUL-terminated when it holds a path.
        let bytes = unsafe {
            std::slice::from_raw_parts(
                paths.pvi_cdir.vip_path.as_ptr().cast::<u8>(),
                std::mem::size_of_val(&paths.pvi_cdir.vip_path),
            )
        };
        let end = bytes.iter().position(|&b| b == 0)?;
        (end > 0).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&bytes[..end])))
    });
    let text = |raw: &[libc::c_char]| {
        let bytes: Vec<u8> = raw.iter().take_while(|&&c| c != 0).map(|&c| c as u8).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let long = text(&basic.pbi_name);
    Some(Process {
        pid,
        parent: basic.pbi_ppid as i32,
        // SAFETY: reads an id.
        session: unsafe { libc::getsid(pid) },
        name: if long.is_empty() { text(&basic.pbi_comm) } else { long },
        cwd,
    })
}

#[cfg(target_os = "linux")]
fn process(pid: i32) -> Option<Process> {
    let folder = PathBuf::from(format!("/proc/{pid}"));
    let stat = std::fs::read_to_string(folder.join("stat")).ok()?;
    // `pid (name) state ppid …`; the name may hold anything, so what follows its last bracket is read.
    let parent = stat.rsplit(')').next()?.split_whitespace().nth(1)?.parse().ok()?;
    Some(Process {
        pid,
        parent,
        // SAFETY: reads an id.
        session: unsafe { libc::getsid(pid) },
        name: std::fs::read_to_string(folder.join("comm")).ok()?.trim_end().to_owned(),
        cwd: std::fs::read_link(folder.join("cwd")).ok(),
    })
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process(_pid: i32) -> Option<Process> {
    None
}

/// Every process this person's session can read.
pub(crate) async fn processes() -> Vec<Process> {
    #[cfg(unix)]
    let pids = crate::terminal::session::pids;
    #[cfg(not(unix))]
    let pids = Vec::new;
    tauri::async_runtime::spawn_blocking(move || pids().into_iter().filter(|&pid| pid > 1).filter_map(process).collect())
        .await
        .unwrap_or_default()
}

async fn read(terminals: &Terminals) -> Vec<Running> {
    let live = terminals.live();
    // The system answers a working folder with its links resolved.
    let copies: Vec<(Uuid, PathBuf)> = terminals
        .copies()
        .into_iter()
        .filter_map(|(lane, copy)| Some((lane, dunce::canonicalize(&copy).ok()?)))
        .collect();
    if copies.is_empty() {
        return Vec::new();
    }
    let processes = processes().await;
    let leaders: HashSet<i32> = live.iter().map(|tab| tab.leader).collect();
    let ours: Vec<i32> = processes
        .iter()
        .filter(|p| {
            leaders.contains(&p.session)
                || p.cwd
                    .as_ref()
                    .is_some_and(|cwd| copies.iter().any(|(_, copy)| cwd.starts_with(copy)))
        })
        .map(|p| p.pid)
        .collect();
    let ports = ports_of(&ours).await;
    rows(&live, &copies, &processes, &ports, std::process::id() as i32)
}

/// What runs in the lanes' copies now. Reads only.
#[tauri::command]
pub(crate) async fn running_list(terminals: State<'_, Arc<Terminals>>) -> Result<Vec<Running>, Failure> {
    Ok(read(&terminals).await)
}

/// Stops a terminal tab's running command, or the tab's own program when it runs nothing else.
/// The tab and its output stay.
#[tauri::command]
pub(crate) async fn running_stop(terminals: State<'_, Arc<Terminals>>, tab: Uuid) -> Result<(), Failure> {
    let Some(leader) = terminals.live().iter().find(|open| open.id == tab).map(|open| open.leader) else {
        return Err(Failure::new("terminalNotFound", "That terminal isn't open any more."));
    };
    let members: Vec<i32> = processes().await.iter().filter(|p| p.session == leader).map(|p| p.pid).collect();
    let listening: Vec<i32> = ports_of(&members).await.into_keys().collect();
    terminals.stop_command(tab, &listening)
}

/// Opens a port something in the lane's copy listens on, in the person's browser. The port is looked up again now; the
/// address is always this computer's own.
#[tauri::command]
pub(crate) async fn running_open(terminals: State<'_, Arc<Terminals>>, lane: Uuid, port: u16) -> Result<(), Failure> {
    if !read(&terminals)
        .await
        .iter()
        .any(|row| row.lane == lane && row.ports.contains(&port))
    {
        return Err(Failure::new("portClosed", "Nothing this agent runs listens on that port any more."));
    }
    if crate::publish::system_open(&format!("http://localhost:{port}/")).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: i32, parent: i32, session: i32, name: &str, cwd: &str) -> Process {
        Process {
            pid,
            parent,
            session,
            name: name.into(),
            cwd: Some(cwd.into()),
        }
    }

    fn tab(lane: Uuid, leader: i32, foreground: Option<i32>) -> Live {
        Live {
            id: Uuid::from_u128(leader as u128),
            lane,
            title: format!("Terminal {leader}"),
            leader,
            foreground,
        }
    }

    #[test]
    fn a_terminal_at_its_prompt_runs_nothing_and_its_command_shows_with_its_ports() {
        let lane = Uuid::from_u128(1);
        let copies = [(lane, PathBuf::from("/copies/a"))];
        let processes = [
            process(10, 2, 10, "zsh", "/copies/a"),
            process(20, 2, 20, "-zsh", "/copies/a"),
            process(21, 20, 20, "npm", "/copies/a"),
            process(22, 21, 20, "node", "/copies/a"),
            process(30, 2, 30, "vite", "/copies/a"),
        ];
        let ports = HashMap::from([(22, vec![5173, 5174])]);
        let live = [tab(lane, 10, Some(10)), tab(lane, 20, Some(21)), tab(lane, 30, None)];
        let found = rows(&live, &copies, &processes, &ports, 2);
        assert_eq!(
            found
                .iter()
                .map(|r| (r.tab, r.process.as_str(), r.ports.clone()))
                .collect::<Vec<_>>(),
            [(Some(live[1].id), "npm", vec![5173, 5174]), (Some(live[2].id), "vite", vec![])]
        );
    }

    #[test]
    fn a_background_server_in_a_terminal_still_shows() {
        let lane = Uuid::from_u128(1);
        let processes = [process(10, 2, 10, "zsh", "/copies/a"), process(11, 10, 10, "python3", "/copies/a")];
        let found = rows(
            &[tab(lane, 10, Some(10))],
            &[(lane, "/copies/a".into())],
            &processes,
            &HashMap::from([(11, vec![8000])]),
            2,
        );
        assert_eq!((found[0].process.as_str(), &found[0].ports[..]), ("python3", &[8000][..]));
    }

    #[test]
    fn what_listens_from_a_copy_outside_a_terminal_shows_without_a_way_to_stop_it() {
        let lane = Uuid::from_u128(1);
        let copies = [(lane, PathBuf::from("/copies/a"))];
        let processes = [
            process(2, 1, 2, "vix-code", "/"),
            process(3, 2, 2, "vixentio-sidecar", "/"),
            process(4, 3, 4, "node", "/copies/a/web"),
            process(5, 1, 5, "ruby", "/copies/a"),
            // Another folder whose name starts the same, and one that listens elsewhere.
            process(6, 1, 6, "node", "/copies/ab"),
            process(7, 1, 7, "node", "/projects/a"),
        ];
        let ports = (4..=7).map(|pid| (pid, vec![4000 + pid as u16])).collect();
        let found = rows(&[], &copies, &processes, &ports, 2);
        assert_eq!(
            found
                .iter()
                .map(|r| (r.tab, r.process.as_str(), r.ours, r.ports[0]))
                .collect::<Vec<_>>(),
            [(None, "node", true, 4004), (None, "ruby", false, 4005)]
        );
    }

    #[test]
    fn lsof_answers_are_read_by_process() {
        let found = listening_ports("p10\nf12\nn127.0.0.1:5173\nf13\nn[::1]:5173\nf14\nn*:80\np11\nn*:*\nx\n");
        assert_eq!(found, HashMap::from([(10, vec![80, 5173])]));
        assert!(listening_ports("nothing\n").is_empty());
    }

    #[test]
    fn names_are_short_plain_words() {
        assert_eq!(shown("no\u{1b}[31mde"), "no[31mde");
        assert_eq!(shown("\n"), "A program");
        assert_eq!(shown(&"x".repeat(99)).len(), 40);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn this_process_is_read_with_its_folder_and_its_port() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let me = std::process::id() as i32;
        let read = super::process(me).unwrap();
        assert_eq!(read.cwd.unwrap(), dunce::canonicalize(std::env::current_dir().unwrap()).unwrap());
        assert!(!read.name.is_empty());
        assert!(ports_of(&[me]).await[&me].contains(&listener.local_addr().unwrap().port()));
    }
}
