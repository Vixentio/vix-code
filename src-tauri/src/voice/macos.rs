//! The Mac side of `voice.rs`: starting the helper in `Contents/Helpers`, and System Settings.
//!
//! macOS charges a program's use of the microphone to the app "responsible" for it, which for anything Vix Code starts
//! is Vix Code: were that so here, the permission would be Vix Code's, and every tool an agent or a terminal runs in it
//! could use it. So the helper is started as responsible for itself (`responsibility_spawnattrs_setdisclaim`, in
//! libSystem since macOS 10.14; undocumented, used by browsers and debuggers for the same reason). Without that call
//! the helper isn't started, and it checks it too (voice/Sources/Caller.swift).
//!
//! That alone isn't enough: macOS charges an app that sits inside another one to the outer app, however it was started,
//! and refuses it without a question or a row in System Settings when the outer app doesn't declare the microphone
//! (seen on macOS 27). So the helper runs from an exact copy outside the app, in Vix Code's own data folder.

use std::ffi::{c_char, c_int, c_void, CString, OsStr};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use objc2::msg_send;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_app_kit::{NSWorkspace, NSWorkspaceWillSleepNotification};
use objc2_foundation::{NSProcessInfo, NSString};

use super::copy::{installed, HELPER, PROGRAM};
use super::{End, Helpers, Lines, Running, Voices};

/// The longest line the helper may say: a message box's words, escaped.
const LINE: u64 = 256 * 1024;
const LANGUAGES_LIMIT: Duration = Duration::from_secs(10);

pub(super) fn system() -> isize {
    NSProcessInfo::processInfo().operatingSystemVersion().majorVersion
}

/// The helper inside this app: `Contents/MacOS/vix-code` → `Contents/Helpers/…`.
pub(super) fn helper() -> Option<PathBuf> {
    let app = std::env::current_exe().ok()?.canonicalize().ok()?;
    let helper = app.parent()?.parent()?.join("Helpers").join(HELPER);
    helper.join(PROGRAM).is_file().then_some(helper)
}

/// The app's helper, run from its copy in `folder`.
pub(super) struct Bundled {
    pub(super) folder: PathBuf,
}

impl Bundled {
    fn program(&self) -> Option<PathBuf> {
        installed(&helper()?, &self.folder)
    }
}

impl Helpers for Bundled {
    fn listen(&self, language: &str, lines: Lines) -> Option<Box<dyn Running>> {
        let (mut child, output) = spawn(&self.program()?, &["listen", language])?;
        let input = child.input.take();
        let process = Arc::new(Mutex::new(child));
        let reading = process.clone();
        std::thread::spawn(move || {
            let mut output = BufReader::new(output);
            while let Some(line) = next(&mut output) {
                lines(Some(&line));
            }
            reading.lock().unwrap().kill();
            lines(None);
        });
        Some(Box::new(Listening { process, input }))
    }

    fn languages(&self) -> Option<String> {
        let (child, output) = spawn(&self.program()?, &["languages"])?;
        // Its input stays open while it works; a helper that hangs is ended after a while.
        let process = Arc::new(Mutex::new(child));
        let late = Arc::downgrade(&process);
        std::thread::spawn(move || {
            std::thread::sleep(LANGUAGES_LIMIT);
            if let Some(process) = late.upgrade() {
                process.lock().unwrap().kill();
            }
        });
        let line = next(&mut BufReader::new(output));
        process.lock().unwrap().kill();
        line
    }
}

/// The next whole line, bounded; none at the end, or for one that's too long or isn't text.
fn next(output: &mut BufReader<File>) -> Option<String> {
    let mut line = Vec::new();
    output.by_ref().take(LINE).read_until(b'\n', &mut line).ok()?;
    if line.pop() != Some(b'\n') {
        return None;
    }
    String::from_utf8(line).ok()
}

struct Listening {
    process: Arc<Mutex<Child>>,
    input: Option<File>,
}

impl Running for Listening {
    fn stop(&mut self) {
        if let Some(input) = &mut self.input {
            let _ = input.write_all(b"stop\n");
        }
    }
    fn end(&mut self) {
        self.input = None;
        self.process.lock().unwrap().kill();
    }
}

struct Child {
    /// None once it was waited for, so the number is never another program's.
    pid: Option<libc::pid_t>,
    input: Option<File>,
}

impl Child {
    /// Ends it and waits, which is at once: a program can't hold off SIGKILL, and one that ended already is only waited for.
    fn kill(&mut self) {
        self.input = None;
        if let Some(pid) = self.pid.take() {
            // SAFETY: `pid` is this process's own child and hasn't been waited for yet.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
                while libc::waitpid(pid, null_mut(), 0) == -1 && *libc::__error() == libc::EINTR {}
            }
        }
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        self.kill();
    }
}

fn pipe() -> Option<(OwnedFd, OwnedFd)> {
    let mut ends: [c_int; 2] = [0; 2];
    // SAFETY: `ends` is two ints for the call to fill; on success both are new descriptors nothing else owns.
    unsafe {
        if libc::pipe(ends.as_mut_ptr()) != 0 {
            return None;
        }
        for end in ends {
            libc::fcntl(end, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        Some((OwnedFd::from_raw_fd(ends[0]), OwnedFd::from_raw_fd(ends[1])))
    }
}

type Disclaim = unsafe extern "C" fn(*mut libc::posix_spawnattr_t, c_int) -> c_int;

fn disclaim() -> Option<Disclaim> {
    // SAFETY: a lookup by a fixed name; the symbol, where there is one, has this signature.
    unsafe {
        let symbol = libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_spawnattrs_setdisclaim".as_ptr());
        (!symbol.is_null()).then(|| std::mem::transmute::<*mut c_void, Disclaim>(symbol))
    }
}

/// Starts the helper with its own pipes, no other descriptor and a bare environment, responsible for itself.
fn spawn(program: &Path, arguments: &[&str]) -> Option<(Child, File)> {
    let disclaim = disclaim()?;
    let path = CString::new(program.as_os_str().as_bytes()).ok()?;
    let mut words = vec![path.clone()];
    for argument in arguments {
        words.push(CString::new(*argument).ok()?);
    }
    let kept = ["HOME", "USER", "TMPDIR"].iter().filter_map(|name| {
        let value = std::env::var_os(name)?;
        CString::new([OsStr::new(name).as_bytes(), b"=", value.as_bytes()].concat()).ok()
    });
    let environment: Vec<CString> = kept.collect();
    let pointers =
        |strings: &[CString]| -> Vec<*mut c_char> { strings.iter().map(|one| one.as_ptr().cast_mut()).chain([null_mut()]).collect() };
    let (argv, envp) = (pointers(&words), pointers(&environment));
    let (their_input, our_input) = pipe()?;
    let (our_output, their_output) = pipe()?;
    let mut pid: libc::pid_t = 0;
    // SAFETY: the attributes and actions are initialized before use and destroyed once; every pointer outlives the call.
    let started = unsafe {
        let mut attributes: libc::posix_spawnattr_t = std::mem::zeroed();
        let mut actions: libc::posix_spawn_file_actions_t = std::mem::zeroed();
        if libc::posix_spawnattr_init(&mut attributes) != 0 {
            return None;
        }
        if libc::posix_spawn_file_actions_init(&mut actions) != 0 {
            libc::posix_spawnattr_destroy(&mut attributes);
            return None;
        }
        let mut signals: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut signals);
        let flags = libc::POSIX_SPAWN_CLOEXEC_DEFAULT | libc::POSIX_SPAWN_SETSIGMASK as c_int;
        let ready = libc::posix_spawnattr_setflags(&mut attributes, flags as libc::c_short) == 0
            && libc::posix_spawnattr_setsigmask(&mut attributes, &signals) == 0
            && libc::posix_spawn_file_actions_adddup2(&mut actions, their_input.as_raw_fd(), 0) == 0
            && libc::posix_spawn_file_actions_adddup2(&mut actions, their_output.as_raw_fd(), 1) == 0
            && libc::posix_spawn_file_actions_addopen(&mut actions, 2, c"/dev/null".as_ptr(), libc::O_WRONLY, 0) == 0
            && disclaim(&mut attributes, 1) == 0;
        let started = ready && libc::posix_spawn(&mut pid, path.as_ptr(), &actions, &attributes, argv.as_ptr(), envp.as_ptr()) == 0;
        libc::posix_spawn_file_actions_destroy(&mut actions);
        libc::posix_spawnattr_destroy(&mut attributes);
        started
    };
    // Only a helper that started has a number: 0 would be this whole process group to `kill`.
    if !started || pid <= 1 {
        return None;
    }
    let child = Child {
        pid: Some(pid),
        input: Some(File::from(our_input)),
    };
    Some((child, File::from(our_output)))
}

/// One of `Settings`' two fixed links.
pub(super) fn open(link: &'static str) {
    let Some(class) = AnyClass::get(c"NSURL") else { return };
    // SAFETY: `+[NSURL URLWithString:]` takes a string and answers a URL or nil, which `openURL:` takes.
    unsafe {
        let url: *mut AnyObject = msg_send![class, URLWithString: &*NSString::from_str(link)];
        if !url.is_null() {
            let _: bool = msg_send![&*NSWorkspace::sharedWorkspace(), openURL: url];
        }
    }
}

/// The Mac is about to sleep. The helper hears it too; whichever is first ends it.
pub(super) fn on_sleep(voices: &Arc<Voices>) {
    let voices = Arc::downgrade(voices);
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    let callback = block2::RcBlock::new(move |_: std::ptr::NonNull<objc2_foundation::NSNotification>| {
        if let Some(voices) = voices.upgrade() {
            voices.end(End::Sleep);
        }
    });
    // SAFETY: the name is a constant for the life of the process, and the center keeps its own copy of the block.
    unsafe {
        let _ = center.addObserverForName_object_queue_usingBlock(Some(NSWorkspaceWillSleepNotification), None, None, &callback);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::channel;

    use uuid::Uuid;

    use super::*;

    /// The spawn itself, with a system program in the helper's place: its lines arrive, its input closing ends it, and
    /// it answers for itself.
    #[test]
    fn a_helper_gets_its_own_pipes_and_answers_for_itself() {
        let (child, output) = spawn(Path::new("/bin/cat"), &[]).unwrap();
        let pid = child.pid.unwrap();
        // SAFETY: a lookup by a fixed name, called with this process's own child.
        let responsible = unsafe {
            let symbol = libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr());
            assert!(!symbol.is_null());
            std::mem::transmute::<*mut c_void, unsafe extern "C" fn(libc::pid_t) -> libc::pid_t>(symbol)(pid)
        };
        assert_eq!(responsible, pid);
        let mut child = child;
        child.input.as_mut().unwrap().write_all(b"one\ntwo\n").unwrap();
        let mut output = BufReader::new(output);
        assert_eq!(next(&mut output).as_deref(), Some("one"));
        assert_eq!(next(&mut output).as_deref(), Some("two"));
        child.input = None;
        assert_eq!(next(&mut output), None);
    }

    #[test]
    fn an_ended_helper_is_gone_at_once() {
        let (mut child, output) = spawn(Path::new("/bin/sleep"), &["60"]).unwrap();
        let pid = child.pid.unwrap();
        child.kill();
        // SAFETY: signal 0 only asks whether the process exists.
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(next(&mut BufReader::new(output)), None);
        child.kill();
    }

    #[test]
    fn a_missing_helper_starts_nothing() {
        assert!(spawn(Path::new("/nowhere/vix-code-voice"), &["languages"]).is_none());
        assert!(helper().is_none(), "the tests' own folder has no helper");
    }

    /// Run by hand from a signed stand-in app around the real helper (docs/releasing.md): this file's own code, the
    /// real helper, no microphone (a language macOS doesn't have ends it before anything is asked).
    #[test]
    #[ignore = "run by scripts/check-voice-bundle.sh, in a stand-in app around the built helper"]
    fn the_real_helper_answers_the_app_around_it() {
        let folder = std::env::temp_dir().join(format!("vix-voice-{}", Uuid::new_v4()));
        let bundled = Bundled { folder: folder.clone() };
        let list = super::super::languages_in(&bundled.languages().unwrap()).unwrap();
        assert!(!list.is_empty());
        println!("{list:?}");
        let (sender, lines) = channel();
        let running = bundled.listen("tlh", Box::new(move |line| sender.send(line.map(str::to_owned)).unwrap()));
        let limit = Duration::from_secs(10);
        assert_eq!(
            super::super::read(&lines.recv_timeout(limit).unwrap().unwrap()),
            Some(super::super::Said::Ended { why: End::Language })
        );
        assert_eq!(lines.recv_timeout(limit).unwrap(), None);
        drop(running);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
