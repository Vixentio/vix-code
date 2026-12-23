//! The sleep helper: a launchd daemon that runs this same signed binary as root (`main.rs` hands over before anything
//! else starts), registered by `SMAppService` from `Contents/Library/LaunchDaemons/ai.vixentio.code.power.plist` and
//! allowed once by the person in System Settings › General › Login Items.
//!
//! It does one fixed thing: `/usr/bin/pmset -a disablesleep 1` or `0`. Nothing else crosses its boundary: an XPC
//! message is accepted only when it holds exactly one key, `awake`, whose value is a boolean, and only from a process
//! of the person at the console that is signed as Vix Code by Vixentio's team. It allows sleep again when it starts
//! (so after a reboot or a crash), when it's stopped, when the app's connection drops, and when the app stops renewing
//! its lease.

/// The launchd label and the helper's Mach service name.
pub const SERVICE: &str = "ai.vixentio.code.power";
/// The plist's name in `Contents/Library/LaunchDaemons/` (`SMAppService.daemon(plistName:)`).
pub const PLIST: &str = "ai.vixentio.code.power.plist";
/// The argument launchd starts the helper with (the plist's `ProgramArguments`).
pub const ARGUMENT: &str = "--sleep-helper";
/// Both sides of the connection: Vix Code, signed with a Developer ID certificate of Vixentio's team.
pub const REQUIREMENT: &str = r#"anchor apple generic and identifier "ai.vixentio.code" and certificate leaf[subject.OU] = "W49S3K9V48""#;
/// The app renews every `power::RENEW` (15 s); a lease not renewed for this long allows sleep again.
pub const LEASE_SECONDS: u64 = 45;
/// An absolute path, so nothing on `PATH` can stand in for it.
pub const PMSET: &str = "/usr/bin/pmset";

/// The command's fixed arguments: only the boolean chooses between them.
pub fn pmset_arguments(awake: bool) -> [&'static str; 3] {
    ["-a", "disablesleep", if awake { "1" } else { "0" }]
}

/// A message's `awake` value, as XPC typed it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    Bool(bool),
    Other,
}

/// A request is exactly `{ awake: <bool> }`: anything else (more keys, another type, no key) is refused.
pub fn parse_request(keys: usize, awake: Option<Field>) -> Option<bool> {
    match (keys, awake) {
        (1, Some(Field::Bool(value))) => Some(value),
        _ => None,
    }
}

/// Who last asked to keep the Mac awake, until when, and what `pmset` was last set to. `perform` runs the command
/// and answers whether it worked; tests pass a recording one.
#[derive(Debug, Default)]
pub struct Lease {
    applied: bool,
    owner: Option<u64>,
    expires: Option<u64>,
    needs_restore: bool,
}

impl Lease {
    pub fn applied(&self) -> bool {
        self.applied
    }

    pub fn request(&mut self, peer: u64, awake: bool, now: u64, perform: &mut dyn FnMut(bool) -> bool) -> bool {
        if !awake {
            return self.release(perform);
        }
        self.owner = Some(peer);
        self.expires = Some(now.saturating_add(LEASE_SECONDS));
        if self.applied {
            return true;
        }
        let done = perform(true);
        self.applied = done;
        done
    }

    /// Allowing sleep is always written, even when it's believed allowed already: at start, after a reboot, the
    /// setting may still be on from before.
    pub fn release(&mut self, perform: &mut dyn FnMut(bool) -> bool) -> bool {
        self.owner = None;
        self.expires = None;
        let done = perform(false);
        if done {
            self.applied = false;
        }
        self.needs_restore = !done;
        done
    }

    /// The connection that holds the lease is gone: the app quit, crashed or was replaced.
    pub fn disconnected(&mut self, peer: u64, perform: &mut dyn FnMut(bool) -> bool) {
        if self.owner == Some(peer) {
            self.release(perform);
        }
    }

    /// Every few seconds: an expired lease allows sleep; a restore that failed is tried again.
    pub fn tick(&mut self, now: u64, perform: &mut dyn FnMut(bool) -> bool) {
        if self.expires.is_some_and(|at| now >= at) || (self.owner.is_none() && (self.applied || self.needs_restore)) {
            self.release(perform);
        }
    }
}

/// `main.rs`: started as root, this process is only ever the helper; anything else exits.
#[cfg(target_os = "macos")]
pub fn run_as_root() -> ! {
    daemon::run()
}

#[cfg(target_os = "macos")]
mod daemon {
    use std::ffi::CString;
    use std::os::unix::fs::MetadataExt;
    use std::process::{Command, Stdio};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use super::super::macos::xpc;
    use super::{parse_request, pmset_arguments, Field, Lease, ARGUMENT, PMSET, REQUIREMENT, SERVICE};

    static LEASE: Mutex<Lease> = Mutex::new(Lease {
        applied: false,
        owner: None,
        expires: None,
        needs_restore: false,
    });
    static STARTED: OnceLock<Instant> = OnceLock::new();

    fn now() -> u64 {
        STARTED.get_or_init(Instant::now).elapsed().as_secs()
    }

    fn apply(awake: bool) -> bool {
        let Ok(mut child) = Command::new(PMSET)
            .args(pmset_arguments(awake))
            .env_clear()
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
            }
        }
    }

    pub(super) fn run() -> ! {
        let launched = std::env::args().nth(1).as_deref() == Some(ARGUMENT) && std::env::var("XPC_SERVICE_NAME").as_deref() == Ok(SERVICE);
        // SAFETY: geteuid has no preconditions.
        if unsafe { libc::geteuid() } != 0 || !launched {
            // Vix Code never runs as root, and a person starting this binary by hand changes nothing.
            std::process::exit(78);
        }
        STARTED.get_or_init(Instant::now);
        // Stopped by launchd (an update, removal from Login Items, shutdown): allow sleep, then go. The signal is
        // blocked before any thread starts, so only the waiting thread takes it.
        // SAFETY: plain signal-set calls on a local set.
        unsafe {
            let mut set: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut set);
            libc::sigaddset(&mut set, libc::SIGTERM);
            libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
            std::thread::spawn(move || {
                let mut signal = 0;
                libc::sigwait(&set, &mut signal);
                LEASE.lock().unwrap().release(&mut apply);
                std::process::exit(0);
            });
        }
        LEASE.lock().unwrap().release(&mut apply);
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_secs(5));
            LEASE.lock().unwrap().tick(now(), &mut apply);
        });
        let name = CString::new(SERVICE).unwrap();
        // SAFETY: the listener lives for the process; the handler block is copied by XPC.
        unsafe {
            let listener = xpc::xpc_connection_create_mach_service(name.as_ptr(), std::ptr::null_mut(), xpc::MACH_SERVICE_LISTENER);
            let handler = block2::RcBlock::new(|peer: xpc::Object| accept(peer));
            xpc::xpc_connection_set_event_handler(listener, &handler);
            xpc::xpc_connection_resume(listener);
            xpc::dispatch_main()
        }
    }

    /// The uid of the person logged in at the screen.
    fn console_user() -> Option<u32> {
        std::fs::metadata("/dev/console").ok().map(|m| m.uid()).filter(|&uid| uid != 0)
    }

    unsafe fn accept(peer: xpc::Object) {
        if xpc::xpc_get_type(peer) != xpc::type_connection() {
            return;
        }
        let requirement = CString::new(REQUIREMENT).unwrap();
        let person = console_user();
        if person != Some(xpc::xpc_connection_get_euid(peer))
            || xpc::xpc_connection_set_peer_code_signing_requirement(peer, requirement.as_ptr()) != 0
        {
            xpc::xpc_connection_cancel(peer);
            return;
        }
        // Kept until XPC says the connection is gone (`handle`).
        xpc::xpc_retain(peer);
        let id = peer as usize as u64;
        let peer_address = peer as usize;
        let handler = block2::RcBlock::new(move |message: xpc::Object| handle(peer_address as xpc::Object, id, message));
        xpc::xpc_connection_set_event_handler(peer, &handler);
        xpc::xpc_connection_resume(peer);
    }

    unsafe fn handle(peer: xpc::Object, id: u64, message: xpc::Object) {
        let kind = xpc::xpc_get_type(message);
        if kind == xpc::type_error() {
            // Invalidated or interrupted: the app quit, crashed, or failed the signature check.
            LEASE.lock().unwrap().disconnected(id, &mut apply);
            if message == xpc::error_connection_invalid() {
                xpc::xpc_release(peer);
            }
            return;
        }
        if kind != xpc::type_dictionary() {
            return;
        }
        let value = xpc::xpc_dictionary_get_value(message, c"awake".as_ptr());
        let field = (!value.is_null()).then(|| {
            if xpc::xpc_get_type(value) == xpc::type_bool() {
                Field::Bool(xpc::xpc_bool_get_value(value))
            } else {
                Field::Other
            }
        });
        let reply = xpc::xpc_dictionary_create_reply(message);
        if reply.is_null() {
            return;
        }
        let (ok, applied) = {
            let mut lease = LEASE.lock().unwrap();
            let ok = match parse_request(xpc::xpc_dictionary_get_count(message), field) {
                Some(awake) => lease.request(id, awake, now(), &mut apply),
                None => false,
            };
            (ok, lease.applied())
        };
        xpc::xpc_dictionary_set_bool(reply, c"ok".as_ptr(), ok);
        xpc::xpc_dictionary_set_bool(reply, c"awake".as_ptr(), applied);
        xpc::xpc_connection_send_message(peer, reply);
        xpc::xpc_release(reply);
    }
}
