//! AppKit's own termination question, `applicationShouldTerminate:`.
//!
//! tao 0.38.0's app delegate (`TaoAppDelegateParent`, tao `src/platform_impl/macos/app_delegate.rs`) implements
//! `applicationWillTerminate:` but not `applicationShouldTerminate:`, and its superclass (NSResponder) doesn't either,
//! so AppKit's default answer is "terminate now": Dock › Quit, logging out, restarting and shutting down end the app
//! at once and Tauri's `ExitRequested` never fires. `install` adds the method to that class, once, at setup. The
//! decision itself is pure (`reason`, `decide`); everything here runs on the main thread except the drain, which runs
//! on the async runtime and hands its end back to the main run loop.
use std::cell::{Cell, OnceCell};
use std::ffi::CStr;
use std::sync::atomic::Ordering;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use objc2_core_foundation::{kCFRunLoopCommonModes, CFRunLoop};
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use tauri::{AppHandle, Manager};

use super::{AppState, Attention};

/// Why AppKit asks: the `kAEQuitReason` of the quit Apple event being handled, if any.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reason {
    /// A quit event with no reason (Dock › Quit, another app's quit) or `kAEQuitAll`.
    User,
    Logout,
    Restart,
    Shutdown,
    /// No quit Apple event (an in-app `terminate:`) or a reason this code doesn't know.
    Unknown,
}

/// What to answer AppKit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decision {
    /// Nothing would be lost: terminate at once, as before.
    Now,
    /// Cancel this termination and ask the person through Quit's own path (`tray::hold_exit`).
    Ask,
    /// Answer later: stop agents and drain hosting within `BUDGET`, then terminate.
    Drain,
}

/// The longest a quit AppKit started waits for agents to stop and hosting to drain: the engine's own quit budget
/// (`Engine::shutdown`), kept well under the time the system gives an app at logout, restart and shutdown.
pub(crate) const BUDGET: Duration = Duration::from_secs(4);

const fn code(bytes: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*bytes)
}

// AppleEvents.h: kCoreEventClass, kAEQuitApplication. AERegistry.h: kAEQuitReason, whose values are kAEQuitAll,
// kAEShutDown, kAERestart and kAEReallyLogOut ('rlgo', the logout itself, not kAELogOut's request to start one).
const CORE_EVENT_CLASS: u32 = code(b"aevt");
const QUIT_APPLICATION: u32 = code(b"quit");
const QUIT_REASON: u32 = code(b"why?");

/// The reason from a quit event's class, id and `kAEQuitReason`. Any other event is Unknown.
pub(crate) fn reason(class: u32, event: u32, why: Option<u32>) -> Reason {
    if class != CORE_EVENT_CLASS || event != QUIT_APPLICATION {
        return Reason::Unknown;
    }
    match why.map(u32::to_be_bytes).as_ref() {
        None | Some(b"quia") => Reason::User,
        Some(b"rlgo") => Reason::Logout,
        Some(b"rest") => Reason::Restart,
        Some(b"shut") => Reason::Shutdown,
        Some(_) => Reason::Unknown,
    }
}

// The quit drain and the updater's idle moment read hosting the same way.
pub(crate) use crate::health::hosting_busy;

/// The decision table. Only a known session end may stop agents without asking: nobody may be at the screen to
/// answer, and a question would cancel the logout. A quit with an unknown reason is treated as the person's own
/// (asked), because no quit Apple event means it came from inside the app, where someone is.
pub(crate) fn decide(why: Reason, agents_here: bool, hosting_busy: bool) -> Decision {
    match (why, agents_here, hosting_busy) {
        (_, false, false) => Decision::Now,
        (Reason::User | Reason::Unknown, true, _) => Decision::Ask,
        _ => Decision::Drain,
    }
}

/// Where the one quit is: nothing yet, a drain Tauri's `ExitRequested` started (it exits by itself), a drain that owes
/// AppKit its reply, or done.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Running,
    Tauri,
    AppKit,
    Done,
}

// Main thread only: the delegate method, the run callback (`hold_for_shutdown`) and the completion block all run there.
thread_local! {
    static APP: OnceCell<AppHandle> = const { OnceCell::new() };
    static PHASE: Cell<Phase> = const { Cell::new(Phase::Running) };
}

/// `- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender`: NSUInteger (64-bit), self,
/// `_cmd`, an object. Pinned against objc2's encoding of the reply in the tests.
const TYPES: &CStr = c"Q@:@";
const DELEGATE_CLASS: &CStr = c"TaoAppDelegateParent";

#[derive(Debug, PartialEq, Eq)]
enum Skipped {
    AlreadyAnswered,
    NotAdded,
}

/// Adds the method to `class`. Never replaces one the class has or inherits: if a later tao answers AppKit itself,
/// its answer stands and this hook stays out (the tests and the docs say what to review then).
fn add_method(class: &AnyClass) -> Result<(), Skipped> {
    let selector = sel!(applicationShouldTerminate:);
    if class.instance_method(selector).is_some() {
        return Err(Skipped::AlreadyAnswered);
    }
    type Method = extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply;
    let method: Method = should_terminate;
    // SAFETY: `class` is a registered class; `class_addMethod` is thread-safe, copies `TYPES` and only adds (it fails
    // if the selector is already there). `TYPES` matches `Method`'s ABI: the reply is NSUInteger, then self, _cmd and
    // the sender. An `Imp` is an untyped function pointer that the runtime calls with that signature.
    let added = unsafe {
        objc2::ffi::class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            selector,
            std::mem::transmute::<Method, Imp>(method),
            TYPES.as_ptr(),
        )
    };
    if added.as_bool() {
        Ok(())
    } else {
        Err(Skipped::NotAdded)
    }
}

/// Takes part in AppKit's termination decision. Called once from setup, on the main thread, after tao set its delegate.
pub(crate) fn install(app: &AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else {
        eprintln!("vix-code: AppKit's quit hook needs the main thread; Dock and logout quits stay immediate");
        return;
    };
    if APP.with(|slot| slot.set(app.clone()).is_err()) {
        return;
    }
    let Some(delegate) = NSApplication::sharedApplication(mtm).delegate() else {
        eprintln!("vix-code: no app delegate; Dock and logout quits stay immediate");
        return;
    };
    let object: &AnyObject = delegate.as_ref();
    let class = object.class();
    // Only tao's own class: adding a method to some other delegate would change code this app doesn't know.
    if class.name() != DELEGATE_CLASS {
        eprintln!(
            "vix-code: unexpected app delegate {:?}; Dock and logout quits stay immediate",
            class.name()
        );
        return;
    }
    if let Err(skipped) = add_method(class) {
        eprintln!("vix-code: AppKit's quit hook not installed ({skipped:?}); review tao's termination handling");
    }
}

extern "C-unwind" fn should_terminate(_this: &AnyObject, _cmd: Sel, _sender: &NSApplication) -> Reply {
    // A panic must not unwind into AppKit; if one happens, quit as AppKit would without the hook.
    std::panic::catch_unwind(answer).unwrap_or(Reply::TerminateNow)
}

fn answer() -> Reply {
    let Some(app) = APP.with(|slot| slot.get().cloned()) else {
        return Reply::TerminateNow;
    };
    let why = current_reason();
    match PHASE.get() {
        Phase::Done => return Reply::TerminateNow,
        // A reply is already owed for the first request, which still terminates when the drain ends. Answering "later"
        // again would nest a second wait that one reply doesn't end.
        Phase::AppKit => return Reply::TerminateCancel,
        // Tauri's drain exits by itself; a session end can't wait for an exit request AppKit's wait may hold back,
        // so it takes over the reply.
        Phase::Tauri if matches!(why, Reason::User | Reason::Unknown) => return Reply::TerminateCancel,
        Phase::Tauri => {
            PHASE.set(Phase::AppKit);
            return Reply::TerminateLater;
        }
        Phase::Running => {}
    }
    let agents = app
        .try_state::<Attention>()
        .is_some_and(|attention| attention.summary.lock().is_ok_and(|summary| summary.local_agents > 0))
        || super::agents_there(&app) > 0;
    let busy = app
        .try_state::<AppState>()
        .is_some_and(|state| hosting_busy(&state.host.state()["state"]));
    match decide(why, agents, busy) {
        Decision::Now => {
            PHASE.set(Phase::Done);
            crate::close_local(&app, Duration::ZERO);
            Reply::TerminateNow
        }
        Decision::Ask => {
            // Quit's own path: `ExitRequested` runs `hold_exit` (the question, once) and then `hold_for_shutdown`.
            super::request_quit(&app);
            Reply::TerminateCancel
        }
        Decision::Drain => {
            start(&app, Phase::AppKit);
            Reply::TerminateLater
        }
    }
}

fn current_reason() -> Reason {
    let Some(event) = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent() else {
        return Reason::Unknown;
    };
    event_reason(&event)
}

fn event_reason(event: &NSAppleEventDescriptor) -> Reason {
    // SAFETY: NSAppleEventDescriptor.h: `eventClass` and `eventID` return AEEventClass/AEEventID (FourCharCode, UInt32),
    // and both lookups take an AEKeyword (UInt32) and return a nullable descriptor. objc2-foundation gates their typed
    // bindings behind the Core Services crate, which this app doesn't otherwise build.
    unsafe {
        let class: u32 = msg_send![event, eventClass];
        let id: u32 = msg_send![event, eventID];
        // Apple's documented place is the attribute; read the parameter too, as AERegistry.h words it.
        let attribute: Option<Retained<NSAppleEventDescriptor>> = msg_send![event, attributeDescriptorForKeyword: QUIT_REASON];
        let why = attribute.or_else(|| msg_send![event, paramDescriptorForKeyword: QUIT_REASON]);
        reason(class, id, why.map(|value| value.enumCodeValue()))
    }
}

/// Called for every `ExitRequested` that `hold_exit` let through. True while the exit must wait: the first one starts
/// the drain, repeated quits during it are held, and only the drain's own exit passes.
pub(crate) fn hold_for_shutdown(app: &AppHandle) -> bool {
    if PHASE.get() == Phase::Running {
        start(app, Phase::Tauri);
    }
    PHASE.get() != Phase::Done
}

/// The one quit drain: close terminals, sign-in and saved requests, stop agents and drain hosting, all within `BUDGET`.
fn start(app: &AppHandle, phase: Phase) {
    PHASE.set(phase);
    let Some(state) = app.try_state::<AppState>() else {
        finish();
        return;
    };
    state.exiting.store(true, Ordering::SeqCst);
    let engine = state.engine.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let deadline = tokio::time::Instant::now() + BUDGET;
        let local = tokio::task::spawn_blocking(move || crate::close_local(&app, Duration::from_millis(500)));
        let _ = tokio::time::timeout_at(deadline, async { tokio::join!(engine.shutdown(), local) }).await;
        finish_on_main();
    });
}

/// Runs `finish` on the main run loop in its common modes, which include the modal mode AppKit runs while it waits for
/// a "later" reply (a Tauri event may not be delivered then).
fn finish_on_main() {
    let Some(main) = CFRunLoop::main() else { return };
    let block = RcBlock::new(finish);
    // SAFETY: CFRunLoopPerformBlock is thread-safe, copies the block (which captures nothing) and runs it once on the
    // main run loop; `kCFRunLoopCommonModes` is an immutable CFString constant.
    unsafe {
        let modes = kCFRunLoopCommonModes.map(AsRef::as_ref);
        main.perform_block(modes, Some(&block));
    }
    main.wake_up();
}

fn finish() {
    match PHASE.replace(Phase::Done) {
        Phase::AppKit => {
            if let Some(mtm) = MainThreadMarker::new() {
                NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(true);
            }
        }
        Phase::Tauri => {
            if let Some(app) = APP.with(|slot| slot.get().cloned()) {
                super::request_quit(&app);
            }
        }
        Phase::Running | Phase::Done => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::encode::Encode;
    use objc2::runtime::{ClassBuilder, NSObject};
    use objc2::ClassType;
    use serde_json::{json, Value};

    #[test]
    fn the_method_types_match_objc2s_encoding_of_the_reply() {
        assert_eq!(Reply::ENCODING.to_string(), "Q");
        assert!(TYPES.to_str().unwrap().starts_with("Q@:"));
    }

    #[test]
    fn the_hook_is_added_once_and_never_replaces_an_answer() {
        let class = ClassBuilder::new(c"VixQuitHookTest", NSObject::class()).unwrap().register();
        assert_eq!(add_method(class), Ok(()));
        assert!(class.instance_method(sel!(applicationShouldTerminate:)).is_some());
        assert_eq!(add_method(class), Err(Skipped::AlreadyAnswered));
        // A subclass inherits the answer: it isn't shadowed either.
        let sub = ClassBuilder::new(c"VixQuitHookTestSub", class).unwrap().register();
        assert_eq!(add_method(sub), Err(Skipped::AlreadyAnswered));
    }

    #[test]
    fn reads_quit_reasons_from_native_descriptors_without_sending_an_event() {
        // SAFETY: NSAppleEventDescriptor.h: two UInt32 codes, a target descriptor, an SInt16 return id and an SInt32
        // transaction id; the setters take a descriptor and a UInt32 keyword. The event is built, never sent.
        unsafe {
            let event: Retained<NSAppleEventDescriptor> = msg_send![
                NSAppleEventDescriptor::class(),
                appleEventWithEventClass: CORE_EVENT_CLASS,
                eventID: QUIT_APPLICATION,
                targetDescriptor: &*NSAppleEventDescriptor::currentProcessDescriptor(),
                returnID: -1i16,
                transactionID: 0i32
            ];
            assert_eq!(event_reason(&event), Reason::User);
            let restart = NSAppleEventDescriptor::descriptorWithEnumCode(code(b"rest"));
            let _: () = msg_send![&event, setParamDescriptor: &*restart, forKeyword: QUIT_REASON];
            assert_eq!(event_reason(&event), Reason::Restart);
            // The attribute wins over the parameter.
            let logout = NSAppleEventDescriptor::descriptorWithEnumCode(code(b"rlgo"));
            let _: () = msg_send![&event, setAttributeDescriptor: &*logout, forKeyword: QUIT_REASON];
            assert_eq!(event_reason(&event), Reason::Logout);

            let open: Retained<NSAppleEventDescriptor> = msg_send![
                NSAppleEventDescriptor::class(),
                appleEventWithEventClass: CORE_EVENT_CLASS,
                eventID: code(b"oapp"),
                targetDescriptor: &*NSAppleEventDescriptor::currentProcessDescriptor(),
                returnID: -1i16,
                transactionID: 0i32
            ];
            assert_eq!(event_reason(&open), Reason::Unknown);
        }
    }

    #[test]
    fn only_a_quit_event_names_a_reason() {
        assert_eq!(reason(CORE_EVENT_CLASS, QUIT_APPLICATION, None), Reason::User);
        for (why, expected) in [
            (b"quia", Reason::User),
            (b"rlgo", Reason::Logout),
            (b"rest", Reason::Restart),
            (b"shut", Reason::Shutdown),
            (b"logo", Reason::Unknown),
            (b"????", Reason::Unknown),
        ] {
            let why = Some(code(why));
            assert_eq!(reason(CORE_EVENT_CLASS, QUIT_APPLICATION, why), expected);
            assert_eq!(reason(0, QUIT_APPLICATION, why), Reason::Unknown);
            assert_eq!(reason(CORE_EVENT_CLASS, 0, why), Reason::Unknown);
        }
    }

    #[test]
    fn hosting_is_busy_only_with_work_to_hand_back() {
        for idle in [
            Value::Null,
            json!({}),
            json!({"online":true,"holdsWork":false,"isAnswering":false,"tasks":[{"state":"failed"}]}),
        ] {
            assert!(!hosting_busy(&idle), "{idle}");
        }
        for busy in [
            json!({"holdsWork":true}),
            json!({"isAnswering":true}),
            json!({"tasks":[{"state":"executing"}]}),
        ] {
            assert!(hosting_busy(&busy), "{busy}");
        }
    }

    #[test]
    fn the_decision_table() {
        use Decision::*;
        use Reason::*;
        // (why, agents here, hosting busy) -> answer
        let table = [
            (User, false, false, Now),
            (User, false, true, Drain),
            (User, true, false, Ask),
            (User, true, true, Ask),
            (Unknown, false, false, Now),
            (Unknown, false, true, Drain),
            (Unknown, true, false, Ask),
            (Unknown, true, true, Ask),
            (Logout, false, false, Now),
            (Logout, false, true, Drain),
            (Logout, true, false, Drain),
            (Logout, true, true, Drain),
            (Restart, false, false, Now),
            (Restart, false, true, Drain),
            (Restart, true, false, Drain),
            (Restart, true, true, Drain),
            (Shutdown, false, false, Now),
            (Shutdown, false, true, Drain),
            (Shutdown, true, false, Drain),
            (Shutdown, true, true, Drain),
        ];
        for (why, agents, busy, expected) in table {
            assert_eq!(decide(why, agents, busy), expected, "{why:?} agents={agents} busy={busy}");
        }
    }
}
