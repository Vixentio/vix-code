//! A project's terminal: the person's own shell in their own project folder, with no lane and no agent, as a tab of the
//! window's own strip (a "page", beside the requests). The rules of `terminal.rs` all hold; what's different:
//! - **Where.** The webview names a registered project by its id. The folder is the one the person chose in the native
//!   folder dialog, read from the registry (projects.rs) each time a shell starts and checked to still be that folder.
//!   A project that isn't registered any more opens nothing.
//! - **What.** Only the shell, never an agent's program or a command tab: agents work in their own copies.
//! - **Who.** A page's id is made here and is never a lane's, so nothing that works on lanes can name it, and an agent
//!   has no tool that could. What it printed reaches an agent only when the person adds a selection to a message.
//! - A page keeps one shell, or two beside each other, and goes with its last one. Pages come back after a quit as a
//!   lane's tabs do, in the same order; removing the project from Vix Code ends and forgets them.
//!
//! Also here: opening a web address the person clicked in any terminal, and only one that terminal printed.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::failure::Failure;
use crate::machine::Address;
use crate::terminal::{Book, Page, Place, Size, Terminals};
use crate::terminal_launch::Launch;

/// At most this many shells running in project folders at once.
pub(crate) const MAX_PROJECT_OPEN: usize = 8;
/// Project terminals kept, running or not.
pub(crate) const MAX_PAGES: usize = 12;
/// The longest address opened from a terminal.
const MAX_LINK: usize = 2048;

/// One project terminal as the window's strip lists it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PageInfo {
    pub id: Uuid,
    /// The project whose folder it is in, or the machine it is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine: Option<Uuid>,
    /// The address its terminal started with, while the machine has another one now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<Address>,
    pub title: String,
}

impl Terminals {
    pub(crate) fn page(&self, id: Uuid) -> Option<Page> {
        self.book.pages.lock().unwrap().get(&id).copied()
    }

    pub(crate) fn pages_at(&self, place: Place) -> Vec<Uuid> {
        let pages = self.book.pages.lock().unwrap();
        pages.iter().filter(|(_, page)| page.place == place).map(|(&id, _)| id).collect()
    }

    /// The registered project's folder, still the one the person chose: there, and not a link to somewhere else now.
    pub(crate) fn project_folder(&self, project: Uuid) -> Result<PathBuf, Failure> {
        let project =
            (self.registry)(project).ok_or_else(|| Failure::new("projectNotFound", "That project isn't in Vix Code any more."))?;
        match dunce::canonicalize(&project.root) {
            Ok(folder) if folder == project.root && folder.is_dir() => Ok(folder),
            _ => Err(Failure::new(
                "folderMissing",
                "The project folder isn't there. If it's on another disk, connect it and try again.",
            )),
        }
    }

    /// The name of a page's project or machine; None once that isn't in Vix Code.
    fn place_name(&self, place: Place) -> Option<String> {
        match place {
            Place::Project(id) => (self.registry)(id).map(|project| project.name),
            Place::Machine(id) => self.machine(id).ok().map(|machine| machine.address.host),
            Place::SignIn => None,
        }
    }

    /// A page's first name: its project's or machine's, with a number when another terminal has it.
    pub(crate) fn page_title(&self, page: Uuid, place: Place) -> String {
        let name = self
            .place_name(place)
            .and_then(|name| crate::terminal_saved::clean_title(&name))
            .unwrap_or_else(|| "Terminal".into());
        let taken: HashSet<String> = self
            .pages()
            .into_iter()
            .filter(|other| other.id != page)
            .map(|other| other.title)
            .collect();
        (1..)
            .map(|n| if n == 1 { name.clone() } else { format!("{name} {n}") })
            .find(|title| !taken.contains(title))
            .unwrap_or(name)
    }

    /// Every page, in the strip's order, named by its first tab. One whose project or machine isn't in Vix Code is left
    /// out: a project's are back with it (`close_project`), a machine's go when that is removed (`forget_machine`).
    pub(crate) fn pages(&self) -> Vec<PageInfo> {
        let mut pages: Vec<(Uuid, Page)> = self.book.pages.lock().unwrap().iter().map(|(&id, &page)| (id, page)).collect();
        pages.sort_by_key(|(_, page)| page.seq);
        let tabs = self.book.tabs.lock().unwrap();
        let mut found: Vec<PageInfo> = pages
            .into_iter()
            .filter(|(_, page)| self.place_name(page.place).is_some())
            .filter_map(|(id, page)| {
                let title = Book::lane_tabs(&tabs, id).first()?.1.title.clone();
                let (project, machine) = match page.place {
                    Place::Project(project) => (Some(project), None),
                    Place::Machine(machine) => (None, Some(machine)),
                    Place::SignIn => return None,
                };
                Some(PageInfo {
                    id,
                    project,
                    machine,
                    address: None,
                    title,
                })
            })
            .collect();
        drop(tabs);
        for page in &mut found {
            let saved = page.machine.and_then(|id| self.machine(id).ok());
            page.address = saved.and_then(|saved| Some(self.page_machine(page.id).ok()?.address).filter(|used| *used != saved.address));
        }
        found
    }

    /// A new terminal in a project's own folder: its page, its first tab and that tab's name.
    pub(crate) async fn open_page(&self, project: Uuid, size: Size) -> Result<(Uuid, Uuid, String), Failure> {
        self.project_folder(project)?;
        self.open_place(Place::Project(project), &Launch::Shell, size).await
    }

    pub(crate) async fn open_place(&self, place: Place, launch: &Launch, size: Size) -> Result<(Uuid, Uuid, String), Failure> {
        let _one = self.opening.lock().await;
        let page = Uuid::new_v4();
        {
            let mut pages = self.book.pages.lock().unwrap();
            if pages.len() >= MAX_PAGES {
                return Err(Failure::new("tooManyTerminals", "Close one of the terminal tabs to open another."));
            }
            let seq = self.book.next_seq();
            pages.insert(page, Page { place, seq });
        }
        match self.start(page, None, size, launch, None) {
            Ok((id, title)) => Ok((page, id, title)),
            Err(error) => {
                self.book.pages.lock().unwrap().remove(&page);
                Err(error)
            }
        }
    }

    /// The address to open for a link clicked in tab `id`: http or https, without a name or password in it, and in what
    /// that terminal printed. So the webview can't use this to open a page of its own choosing.
    pub(crate) fn printed_link(&self, id: Uuid, link: &str) -> Result<tauri::Url, Failure> {
        let refused = || {
            Failure::new(
                "linkRefused",
                "That isn't a web address this terminal printed, so it wasn't opened.",
            )
        };
        if link.is_empty() || link.len() > MAX_LINK || link.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(refused());
        }
        let url = tauri::Url::parse(link).map_err(|_| refused())?;
        let web = matches!(url.scheme(), "http" | "https");
        if !web || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
            return Err(refused());
        }
        let tabs = self.book.tabs.lock().unwrap();
        let printed = tabs.get(&id).ok_or_else(refused)?.scrollback.as_str();
        // As printed (a hyperlink's address sits inside its escape), or as read once the colours are taken out.
        if printed.contains(link) || plain(printed).contains(link) {
            Ok(url)
        } else {
            Err(refused())
        }
    }
}

/// Terminal output without its escape sequences (colours, cursor moves, titles).
pub(crate) fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: parameters, then one final character.
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            // OSC and the other strings: up to BEL or ESC \.
            Some(']' | 'P' | '_' | '^' | 'X') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            // A character set's name follows.
            Some('(' | ')' | '*' | '+') => {
                chars.next();
            }
            _ => {}
        }
    }
    out
}

// MARK: Commands

/// The project terminals of the window's strip, those kept from the last run included.
#[tauri::command]
pub(crate) async fn terminal_pages(terminals: State<'_, Arc<Terminals>>) -> Result<Vec<PageInfo>, Failure> {
    Ok(terminals.pages())
}

/// A new terminal in a registered project's own folder. The webview names the project; Rust knows the folder.
#[tauri::command]
pub(crate) async fn terminal_page_open(
    terminals: State<'_, Arc<Terminals>>,
    project: Uuid,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let (page, id, title) = terminals.open_page(project, Size::checked(cols, rows)?).await?;
    Ok(json!({ "page": page, "id": id, "title": title }))
}

/// An agent's own sign-in in one of the engine's profile folders, for Settings › AI accounts: a terminal in no lane, no
/// project and no strip. The webview names the agent and the profile; the program and the folder are Rust's and the engine's.
#[tauri::command]
pub(crate) async fn terminal_sign_in(
    state: State<'_, crate::commands::AppState>,
    terminals: State<'_, Arc<Terminals>>,
    agent: String,
    profile: String,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let session = state.engine.session().await.ok();
    let launch = Launch::SignIn { agent, profile }.located(session.as_ref()).await?;
    let (page, id, title) = terminals.open_place(Place::SignIn, &launch, size).await?;
    Ok(json!({ "page": page, "id": id, "title": title }))
}

/// Opens a web address the person clicked in a terminal, in their browser. One of another machine's own ports opens
/// from that machine, in the built-in browser.
#[tauri::command]
pub(crate) async fn terminal_open_link(
    app: tauri::AppHandle,
    terminals: State<'_, Arc<Terminals>>,
    id: Uuid,
    url: String,
) -> Result<(), Failure> {
    let link = terminals.printed_link(id, &url)?;
    if crate::machine_ports::open_link(&app, id, &link).await? {
        return Ok(());
    }
    if crate::publish::system_open(link.as_str()).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::projects::Project;
    use crate::terminal::{Event, NativePty, Shell, MAX_OPEN};
    use std::path::Path;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    const SIZE: Size = Size { cols: 80, rows: 24 };

    struct Fixture {
        terminals: Terminals,
        events: Arc<Mutex<Vec<Event>>>,
        projects: Arc<Mutex<Vec<Project>>>,
        root: PathBuf,
    }

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vix-page-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dunce::canonicalize(&dir).unwrap()
    }

    /// Real shells, the engine's folder under `root`, and a registry the test edits.
    fn fixture_in(root: &Path, saved: Option<&Path>, projects: &Arc<Mutex<Vec<Project>>>) -> Fixture {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let known = projects.clone();
        std::fs::create_dir_all(root.join("Engine")).unwrap();
        let mut terminals = Terminals::new(
            Some(root.join("Engine")),
            Box::new(NativePty),
            Arc::new(move |event| sink.lock().unwrap().push(event)),
            Shell {
                program: "/bin/sh".into(),
                args: Vec::new(),
            },
            Box::new(|key| std::env::var(key).ok()),
        )
        .with_projects(Box::new(move |id| known.lock().unwrap().iter().find(|p| p.id == id).cloned()));
        if let Some(saved) = saved {
            terminals = terminals.saving_to(saved.to_path_buf());
        }
        Fixture {
            terminals,
            events,
            projects: projects.clone(),
            root: root.to_path_buf(),
        }
    }

    fn fixture() -> Fixture {
        fixture_in(&scratch(), None, &Default::default())
    }

    fn project(f: &Fixture, name: &str) -> Uuid {
        let root = f.root.join("code").join(name);
        std::fs::create_dir_all(&root).unwrap();
        let id = Uuid::new_v4();
        f.projects.lock().unwrap().push(Project {
            id,
            name: name.into(),
            root,
        });
        id
    }

    fn output(f: &Fixture, id: Uuid) -> String {
        f.terminals.ack(id, crate::terminal::WINDOW).ok();
        f.events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|event| match event {
                Event::Output { id: from, data } if *from == id => Some(data.as_str()),
                _ => None,
            })
            .collect()
    }

    fn eventually(what: &str, mut check: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !check() {
            assert!(Instant::now() < deadline, "waited for {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[tokio::test]
    async fn a_projects_terminal_opens_in_its_registered_folder_and_nowhere_else() {
        let f = fixture();
        let web = project(&f, "acme-web");
        let (page, id, title) = f.terminals.open_page(web, SIZE).await.unwrap();
        assert_eq!(title, "acme-web", "the tab is named after the folder");
        f.terminals.write(id, "echo \"at-$(pwd -P)-${PORT:-none}\"\r").unwrap();
        let expected = format!("at-{}-none", f.root.join("code/acme-web").display());
        eventually("the folder", || output(&f, id).contains(&expected));
        assert_eq!(
            f.terminals.pages(),
            [PageInfo {
                id: page,
                project: Some(web),
                machine: None,
                address: None,
                title: "acme-web".into()
            }]
        );

        // Not a project, and a project that was removed: nothing opens.
        let unknown = f.terminals.open_page(Uuid::new_v4(), SIZE).await.unwrap_err();
        assert_eq!(unknown.reason, "projectNotFound");
        // The folder went, or is now a link to another place: refused, and no page is left behind.
        let gone = project(&f, "gone");
        std::fs::remove_dir(f.root.join("code/gone")).unwrap();
        assert_eq!(f.terminals.open_page(gone, SIZE).await.unwrap_err().reason, "folderMissing");
        std::os::unix::fs::symlink(&f.root, f.root.join("code/gone")).unwrap();
        assert_eq!(f.terminals.open_page(gone, SIZE).await.unwrap_err().reason, "folderMissing");
        assert_eq!(f.terminals.pages().len(), 1);
    }

    #[tokio::test]
    async fn a_sign_in_opens_in_its_own_folder_outside_the_strip_and_isnt_kept() {
        use std::os::unix::fs::PermissionsExt;
        let (root, saved) = (scratch(), scratch());
        let f = fixture_in(&root, Some(&saved), &Default::default());
        let profile = Uuid::new_v4().to_string();
        let agent = "custom0123456789ab";
        let folder = root.join("Engine/AgentProfiles").join(agent).join(&profile);
        std::fs::create_dir_all(&folder).unwrap();
        // An agent the person added, whose program is a whole path.
        let program = root.join("sign in");
        std::fs::write(&program, "#!/bin/sh\necho \"in-$(pwd -P)-home-$HOME\"\nread answer\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let agents = json!({ "version": 1, "agents": [{ "id": agent, "name": "Mine", "argv": [program] }] });
        std::fs::write(root.join("Engine/CustomAgents.json"), agents.to_string()).unwrap();
        let launch = Launch::SignIn {
            agent: agent.into(),
            profile,
        };
        let (page, id, title) = f.terminals.open_place(Place::SignIn, &launch, SIZE).await.unwrap();
        assert_eq!(title, "Sign in · Mine");
        let expected = format!("in-{0}-home-{0}", folder.display());
        eventually("the folder", || output(&f, id).replace("\r\n", "").contains(&expected));
        assert_eq!(f.terminals.pages(), []);
        // Nothing else runs in it, and no agent or shell opens this way.
        for other in [Launch::Shell, Launch::Agent { agent: "codex".into() }] {
            for refused in [
                f.terminals.open_place(Place::SignIn, &other, SIZE).await.map(|_| ()),
                f.terminals.create(page, None, SIZE, &other, None).await.map(|_| ()),
            ] {
                assert_eq!(refused.unwrap_err().reason, "invalidInput");
            }
        }
        f.terminals.write(id, "\r").unwrap();
        eventually("the end", || {
            let ended = |event: &Event| matches!(event, Event::Exit { id: from, .. } if *from == id);
            f.events.lock().unwrap().iter().any(ended)
        });
        drop(f);
        assert_eq!(std::fs::read_dir(&saved).unwrap().count(), 0, "nothing of it is kept");
        assert!(fixture_in(&root, Some(&saved), &Default::default()).terminals.pages().is_empty());
    }

    #[tokio::test]
    async fn nothing_that_works_on_lanes_reaches_a_projects_terminal() {
        let f = fixture();
        let web = project(&f, "acme-web");
        let (page, id, _) = f.terminals.open_page(web, SIZE).await.unwrap();
        // The files, the diff, `@`'s files, the browser and Open in editor all start from a lane's copy.
        for known in [page, id, web] {
            assert!(f.terminals.lane_copy(known).is_none());
            assert!(f.terminals.lane_project(known).is_none());
        }
        // A project's id isn't a terminal's, and a lane call never opens in its folder.
        assert_eq!(f.terminals.open(web, None, SIZE).await.unwrap_err().reason, "laneNotFound");
        // Only the person's shell: no agent's program, no command tab.
        for launch in [Launch::Agent { agent: "codex".into() }, Launch::Command { argv: vec!["ls".into()] }] {
            let refused = f.terminals.create(page, None, SIZE, &launch, None).await.unwrap_err();
            assert_eq!(refused.reason, "invalidInput");
        }
    }

    #[tokio::test]
    async fn several_project_terminals_are_open_at_once_and_a_split_stays_in_its_page() {
        let f = fixture();
        let (web, api) = (project(&f, "acme-web"), project(&f, "acme-api"));
        let (first, shell, _) = f.terminals.open_page(web, SIZE).await.unwrap();
        let (_, _, second) = f.terminals.open_page(web, SIZE).await.unwrap();
        assert_eq!(second, "acme-web 2");
        let (_, _, third) = f.terminals.open_page(api, SIZE).await.unwrap();
        assert_eq!(third, "acme-api");
        let (beside, title) = f.terminals.create(first, None, SIZE, &Launch::Shell, None).await.unwrap();
        assert_eq!(title, "Shell");
        let titles = |f: &Fixture| f.terminals.pages().into_iter().map(|p| p.title).collect::<Vec<_>>();
        assert_eq!(titles(&f), ["acme-web", "acme-web 2", "acme-api"], "the strip's order");
        f.terminals.rename(shell, "server").unwrap();
        assert_eq!(titles(&f)[0], "server");
        // Closing one of the two keeps the page; closing the last takes it away.
        f.terminals.close(shell).unwrap();
        assert_eq!(titles(&f)[0], "Shell");
        f.terminals.close(beside).unwrap();
        assert_eq!(titles(&f), ["acme-web 2", "acme-api"]);
        // The caps count apart from the lanes' own.
        for _ in 2..MAX_PROJECT_OPEN {
            f.terminals.open_page(web, SIZE).await.unwrap();
        }
        assert_eq!(f.terminals.open_page(web, SIZE).await.unwrap_err().reason, "tooManyTerminals");
        assert_eq!(f.terminals.pages().len(), MAX_PROJECT_OPEN, "a refused one leaves no tab");
        for _ in 0..MAX_OPEN {
            let lane = Uuid::new_v4();
            let copy = f.root.join("Engine").join(lane.to_string());
            std::fs::create_dir_all(&copy).unwrap();
            f.terminals.record(lane, web, copy.to_str().unwrap()).unwrap();
            f.terminals.open(lane, None, SIZE).await.unwrap();
        }
        // Forgetting the project ends its terminals and leaves the other project's.
        f.terminals.forget_project(web);
        assert_eq!(titles(&f), ["acme-api"]);
        assert_eq!(f.terminals.open_count(), 1);
    }

    #[tokio::test]
    async fn project_terminals_come_back_after_a_quit_in_order() {
        let root = scratch();
        let saved = root.join("Terminals");
        let projects = Default::default();
        let f = fixture_in(&root, Some(&saved), &projects);
        let (web, api) = (project(&f, "acme-web"), project(&f, "acme-api"));
        let mut pages = Vec::new();
        for id in [web, api, web] {
            pages.push(f.terminals.open_page(id, SIZE).await.unwrap());
        }
        f.terminals.rename(pages[1].1, "server").unwrap();
        f.terminals.close_all_at_quit(Duration::from_millis(500));
        drop(f);
        let f = fixture_in(&root, Some(&saved), &projects);
        let listed: Vec<_> = f.terminals.pages().into_iter().map(|p| (p.id, p.project, p.title)).collect();
        assert_eq!(
            listed,
            [
                (pages[0].0, Some(web), "acme-web".to_string()),
                (pages[1].0, Some(api), "server".to_string()),
                (pages[2].0, Some(web), "acme-web 2".to_string()),
            ]
        );
        assert_eq!(f.terminals.open_count(), 0, "no shell starts until its tab is shown");
        let tabs = f.terminals.tabs(pages[1].0).unwrap();
        assert_eq!((tabs[0].id, tabs[0].state), (pages[1].1, "waiting"));
        let (fresh, title) = f
            .terminals
            .create(pages[1].0, None, SIZE, &Launch::Shell, Some(pages[1].1))
            .await
            .unwrap();
        assert_eq!(title, "server");
        f.terminals.write(fresh, "echo \"at-$(pwd -P)\"\r").unwrap();
        let expected = format!("at-{}", root.join("code/acme-api").display());
        eventually("the same folder", || output(&f, fresh).contains(&expected));
        // The folder is away: the tab still lists and says why it can't start.
        std::fs::rename(root.join("code/acme-web"), root.join("code/moved")).unwrap();
        assert_eq!(f.terminals.tabs(pages[0].0).unwrap().len(), 1);
        let away = f
            .terminals
            .create(pages[0].0, None, SIZE, &Launch::Shell, Some(pages[0].1))
            .await
            .unwrap_err();
        assert_eq!(away.reason, "folderMissing");
        assert_eq!(f.terminals.pages().len(), 3, "its tab isn't lost");
        // Its data removed for good: its tabs and files go.
        f.terminals.forget_project(web);
        assert_eq!(f.terminals.pages().len(), 1);
        assert_eq!(std::fs::read_dir(&saved).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn a_removed_projects_programs_end_and_its_tabs_are_back_with_it_after_a_restart() {
        let root = scratch();
        let saved = root.join("Terminals");
        let projects = Default::default();
        let f = fixture_in(&root, Some(&saved), &projects);
        let (web, api) = (project(&f, "acme-web"), project(&f, "acme-api"));
        let (page, _, _) = f.terminals.open_page(web, SIZE).await.unwrap();
        f.terminals.open_page(api, SIZE).await.unwrap();
        let gone = {
            let mut listed = f.projects.lock().unwrap();
            let at = listed.iter().position(|p| p.id == web).unwrap();
            listed.remove(at)
        };
        f.terminals.close_project(web);
        assert_eq!((f.terminals.open_count(), f.terminals.pages().len()), (1, 1), "only its own");
        drop(f);
        let f = fixture_in(&root, Some(&saved), &projects);
        assert_eq!(f.terminals.pages().len(), 1);
        f.projects.lock().unwrap().push(gone);
        assert_eq!(f.terminals.pages()[0].id, page);
        assert_eq!(f.terminals.tabs(page).unwrap()[0].state, "waiting");
    }

    #[tokio::test]
    async fn closing_can_say_what_still_runs() {
        let f = fixture();
        let web = project(&f, "acme-web");
        let (page, id, _) = f.terminals.open_page(web, SIZE).await.unwrap();
        f.terminals.write(id, "echo ready-$((1+1))\r").unwrap();
        eventually("the prompt", || output(&f, id).contains("ready-2"));
        eventually("an idle shell", || f.terminals.running(id).is_none());
        f.terminals.write(id, "sleep 300\r").unwrap();
        eventually("the program", || f.terminals.running(id).as_deref() == Some("sleep"));
        f.terminals.write(id, "\x03").unwrap();
        eventually("the prompt again", || f.terminals.running(id).is_none());
        f.terminals.close(id).unwrap();
        assert_eq!(f.terminals.running(id), None);
        assert!(f.terminals.page(page).is_none());
        // A command tab's program is what it runs, even when a shell would look idle.
        let lane = Uuid::new_v4();
        let copy = f.root.join("Engine").join("copy");
        std::fs::create_dir_all(&copy).unwrap();
        f.terminals.record(lane, web, copy.to_str().unwrap()).unwrap();
        let words = Launch::Command {
            argv: vec!["sleep".into(), "300".into()],
        };
        let (tab, _) = f.terminals.create(lane, None, SIZE, &words, None).await.unwrap();
        assert_eq!(f.terminals.running(tab).as_deref(), Some("sleep"));
    }

    #[tokio::test]
    async fn a_program_that_is_running_hears_the_new_size() {
        let f = fixture();
        let web = project(&f, "acme-web");
        let (_, id, _) = f.terminals.open_page(web, SIZE).await.unwrap();
        // As vim and htop do: a program in the foreground that redraws when it's told the size changed.
        f.terminals
            .write(
                id,
                "sh -c 'trap \"echo now; stty size\" WINCH; echo set; while :; do sleep 0.1; done'\r",
            )
            .unwrap();
        // The echoed command has no line end after `set`; the program's own word does.
        eventually("the program", || output(&f, id).contains("set\r\n"));
        for size in [Size { cols: 61, rows: 19 }, Size { cols: 132, rows: 43 }] {
            f.terminals.resize(id, size).unwrap();
            let told = format!("now\r\n{} {}", size.rows, size.cols);
            eventually("the new size", || output(&f, id).contains(&told));
        }
    }

    #[tokio::test]
    async fn only_a_web_address_the_terminal_printed_is_opened() {
        let f = fixture();
        let web = project(&f, "acme-web");
        let (_, id, _) = f.terminals.open_page(web, SIZE).await.unwrap();
        let say =
            "printf 'at http://localhost:\\033[1m5173\\033[22m/app and \\033]8;;https://vite.dev/guide\\033\\\\docs\\033]8;;\\033\\\\ \
                   https://ada:pw@acme.test/ file:///etc/passwd done\\n'\r";
        f.terminals.write(id, say).unwrap();
        // Typed text echoes too; the colours are only in what printf wrote.
        eventually("the output", || output(&f, id).contains("\x1b[1m5173"));
        for good in ["http://localhost:5173/app", "https://vite.dev/guide"] {
            assert_eq!(f.terminals.printed_link(id, good).unwrap().as_str(), good);
        }
        for bad in [
            "https://elsewhere.test/",
            "https://ada:pw@acme.test/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "http://localhost:5173/app and",
            "-a",
            "",
        ] {
            assert_eq!(f.terminals.printed_link(id, bad).unwrap_err().reason, "linkRefused", "{bad}");
        }
        assert!(f.terminals.printed_link(Uuid::new_v4(), "http://localhost:5173/app").is_err());
        assert_eq!(plain("a\x1b[1;32mb\x1b[0m\x1b]0;title\x07c\x1b(Bd\x1b]8;;u\x1b\\e"), "abcde");
    }
}
