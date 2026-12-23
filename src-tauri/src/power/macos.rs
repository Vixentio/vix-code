//! The Mac side of `power.rs`: IOKit for the power source, the lid and the idle-sleep assertion; ServiceManagement for
//! the helper's registration; XPC to talk to it. Nothing here runs in tests: they use `power::tests`' fakes.

use std::ffi::{c_char, c_void, CString};
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::{NSError, NSString};

use super::helper::{PLIST, REQUIREMENT, SERVICE};
use super::{Hardware, Registration, SleepHelper};

/// libxpc and libdispatch (both in libSystem).
pub(crate) mod xpc {
    use std::ffi::{c_char, c_void};

    pub(crate) type Object = *mut c_void;
    pub(crate) type Handler = block2::Block<dyn Fn(Object)>;

    pub(crate) const MACH_SERVICE_LISTENER: u64 = 1 << 0;
    pub(crate) const MACH_SERVICE_PRIVILEGED: u64 = 1 << 1;

    extern "C" {
        static _xpc_type_connection: u8;
        static _xpc_type_dictionary: u8;
        static _xpc_type_error: u8;
        static _xpc_type_bool: u8;
        static _xpc_error_connection_invalid: u8;

        pub(crate) fn xpc_connection_create_mach_service(name: *const c_char, queue: *mut c_void, flags: u64) -> Object;
        pub(crate) fn xpc_connection_set_event_handler(connection: Object, handler: &Handler);
        pub(crate) fn xpc_connection_set_peer_code_signing_requirement(connection: Object, requirement: *const c_char) -> i32;
        pub(crate) fn xpc_connection_resume(connection: Object);
        pub(crate) fn xpc_connection_cancel(connection: Object);
        pub(crate) fn xpc_connection_get_euid(connection: Object) -> u32;
        pub(crate) fn xpc_connection_send_message(connection: Object, message: Object);
        pub(crate) fn xpc_connection_send_message_with_reply(connection: Object, message: Object, queue: *mut c_void, handler: &Handler);
        pub(crate) fn xpc_get_type(object: Object) -> *const c_void;
        pub(crate) fn xpc_retain(object: Object) -> Object;
        pub(crate) fn xpc_release(object: Object);
        pub(crate) fn xpc_dictionary_create(keys: *const *const c_char, values: *const Object, count: usize) -> Object;
        pub(crate) fn xpc_dictionary_create_reply(original: Object) -> Object;
        pub(crate) fn xpc_dictionary_get_count(dictionary: Object) -> usize;
        pub(crate) fn xpc_dictionary_get_value(dictionary: Object, key: *const c_char) -> Object;
        pub(crate) fn xpc_dictionary_get_bool(dictionary: Object, key: *const c_char) -> bool;
        pub(crate) fn xpc_dictionary_set_bool(dictionary: Object, key: *const c_char, value: bool);
        pub(crate) fn xpc_bool_get_value(object: Object) -> bool;
        pub(crate) fn dispatch_main() -> !;
    }

    // Only the addresses of libxpc's type descriptors and its invalid-connection error are taken: XPC hands out these
    // very objects, so a type or an error is known by its address.
    pub(crate) fn type_connection() -> *const c_void {
        (&raw const _xpc_type_connection).cast()
    }
    pub(crate) fn type_dictionary() -> *const c_void {
        (&raw const _xpc_type_dictionary).cast()
    }
    pub(crate) fn type_error() -> *const c_void {
        (&raw const _xpc_type_error).cast()
    }
    pub(crate) fn type_bool() -> *const c_void {
        (&raw const _xpc_type_bool).cast()
    }
    pub(crate) fn error_connection_invalid() -> Object {
        (&raw const _xpc_error_connection_invalid).cast_mut().cast()
    }
}

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOPMAssertionCreateWithName(kind: *const c_void, level: u32, name: *const c_void, id: *mut u32) -> i32;
    fn IOPMAssertionRelease(id: u32) -> i32;
    fn IOPSCopyPowerSourcesInfo() -> *const c_void;
    fn IOPSGetProvidingPowerSourceType(blob: *const c_void) -> *const c_void;
    fn IOServiceMatching(name: *const c_char) -> *mut c_void;
    fn IOServiceGetMatchingService(main_port: u32, matching: *mut c_void) -> u32;
    fn IORegistryEntryCreateCFProperty(entry: u32, key: *const c_void, allocator: *const c_void, options: u32) -> *const c_void;
    fn IOObjectRelease(object: u32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: *const c_void;
    fn CFRelease(object: *const c_void);
}

/// An `NSString` is a `CFStringRef` (toll-free bridged).
fn cf(string: &NSString) -> *const c_void {
    (string as *const NSString).cast()
}

#[derive(Default)]
pub(crate) struct Power {
    assertion: Mutex<Option<u32>>,
}

impl Hardware for Power {
    fn on_ac(&self) -> bool {
        // SAFETY: the blob is ours to release; the source type inside it is borrowed and read before that.
        unsafe {
            let blob = IOPSCopyPowerSourcesInfo();
            if blob.is_null() {
                return false;
            }
            let kind = IOPSGetProvidingPowerSourceType(blob);
            let ac = !kind.is_null() && (*kind.cast::<NSString>()).to_string() == "AC Power";
            CFRelease(blob);
            ac
        }
    }

    fn lid_closed(&self) -> bool {
        let key = NSString::from_str("AppleClamshellState");
        // SAFETY: IOServiceMatching's dictionary is consumed by IOServiceGetMatchingService; the entry and the copied
        // property are released here.
        unsafe {
            let entry = IOServiceGetMatchingService(0, IOServiceMatching(c"IOPMrootDomain".as_ptr()));
            if entry == 0 {
                return false;
            }
            let value = IORegistryEntryCreateCFProperty(entry, cf(&key), std::ptr::null(), 0);
            IOObjectRelease(entry);
            if value.is_null() {
                return false;
            }
            let closed = value == kCFBooleanTrue;
            CFRelease(value);
            closed
        }
    }

    fn prevent_idle_sleep(&self, on: bool) -> bool {
        let mut assertion = self.assertion.lock().unwrap();
        match (on, *assertion) {
            (true, None) => {
                let kind = NSString::from_str("PreventUserIdleSystemSleep");
                let name = NSString::from_str("Vix Code is hosting or running agents");
                let mut id = 0;
                // SAFETY: both strings outlive the call; 255 is kIOPMAssertionLevelOn.
                if unsafe { IOPMAssertionCreateWithName(cf(&kind), 255, cf(&name), &mut id) } == 0 {
                    *assertion = Some(id);
                }
            }
            (false, Some(id)) => {
                // SAFETY: an assertion this process created and hasn't released.
                unsafe { IOPMAssertionRelease(id) };
                *assertion = None;
            }
            _ => {}
        }
        assertion.is_some()
    }
}

// `SMAppService` lives in ServiceManagement (login_item.rs links it too).
#[link(name = "ServiceManagement", kind = "framework")]
extern "C" {}

fn service_class() -> Option<&'static AnyClass> {
    AnyClass::get(c"SMAppService")
}

fn daemon() -> Option<Retained<AnyObject>> {
    let name = NSString::from_str(PLIST);
    // SAFETY: `+[SMAppService daemonServiceWithPlistName:]` takes the plist's name and returns a service object.
    service_class().and_then(|class| unsafe { msg_send![class, daemonServiceWithPlistName: &*name] })
}

/// The open connection to the helper: while it's open, the helper knows Vix Code is alive.
struct Connection(xpc::Object);

// SAFETY: XPC connections may be used from any thread.
unsafe impl Send for Connection {}

impl Drop for Connection {
    fn drop(&mut self) {
        // SAFETY: a connection this process created; cancelling ends it at the helper too, which allows sleep.
        unsafe {
            xpc::xpc_connection_cancel(self.0);
            xpc::xpc_release(self.0);
        }
    }
}

#[derive(Default)]
pub(crate) struct Helper {
    connection: Mutex<Option<Connection>>,
    broken: Arc<std::sync::atomic::AtomicBool>,
}

impl Helper {
    fn connect(&self) -> xpc::Object {
        use std::sync::atomic::Ordering;
        let mut connection = self.connection.lock().unwrap();
        if self.broken.swap(false, Ordering::SeqCst) {
            *connection = None;
        }
        if let Some(open) = connection.as_ref() {
            return open.0;
        }
        let name = CString::new(SERVICE).unwrap();
        let requirement = CString::new(REQUIREMENT).unwrap();
        let broken = self.broken.clone();
        // SAFETY: the handler is copied by XPC; the connection is released by `Connection`'s drop.
        unsafe {
            let open = xpc::xpc_connection_create_mach_service(name.as_ptr(), std::ptr::null_mut(), xpc::MACH_SERVICE_PRIVILEGED);
            // Only the helper signed as Vix Code by Vixentio's team is talked to.
            xpc::xpc_connection_set_peer_code_signing_requirement(open, requirement.as_ptr());
            let handler = block2::RcBlock::new(move |event: xpc::Object| {
                if xpc::xpc_get_type(event) == xpc::type_error() {
                    broken.store(true, Ordering::SeqCst);
                }
            });
            xpc::xpc_connection_set_event_handler(open, &handler);
            xpc::xpc_connection_resume(open);
            *connection = Some(Connection(open));
            open
        }
    }
}

impl SleepHelper for Helper {
    fn registration(&self) -> Registration {
        let Some(service) = daemon() else {
            return Registration::Unavailable;
        };
        // SAFETY: `status` is an `SMAppServiceStatus` (NSInteger) property.
        let code: isize = unsafe { msg_send![&*service, status] };
        Registration::from_code(code)
    }

    fn register(&self) -> Result<(), ()> {
        let service = daemon().ok_or(())?;
        // SAFETY: takes only the error out-parameter and returns BOOL. The error's words are never kept or logged.
        let result: Result<(), Retained<NSError>> = unsafe { msg_send![&*service, registerAndReturnError: _] };
        result.map_err(|_| ())
    }

    fn unregister(&self) -> Result<(), ()> {
        *self.connection.lock().unwrap() = None;
        let service = daemon().ok_or(())?;
        // SAFETY: as `register`.
        let result: Result<(), Retained<NSError>> = unsafe { msg_send![&*service, unregisterAndReturnError: _] };
        result.map_err(|_| ())
    }

    fn open_login_items(&self) {
        if let Some(class) = service_class() {
            // SAFETY: `+[SMAppService openSystemSettingsLoginItems]` takes nothing and returns nothing.
            let () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
        }
    }

    fn keep_awake(&self, awake: bool) -> Option<bool> {
        let connection = self.connect();
        let (answer, wait) = sync_channel::<Option<bool>>(1);
        // SAFETY: the message is created, sent and released here; the reply is read in its handler and owned by XPC.
        unsafe {
            let message = xpc::xpc_dictionary_create(std::ptr::null(), std::ptr::null(), 0);
            xpc::xpc_dictionary_set_bool(message, c"awake".as_ptr(), awake);
            let handler = block2::RcBlock::new(move |reply: xpc::Object| {
                let confirmed = (xpc::xpc_get_type(reply) == xpc::type_dictionary() && xpc::xpc_dictionary_get_bool(reply, c"ok".as_ptr()))
                    .then(|| xpc::xpc_dictionary_get_bool(reply, c"awake".as_ptr()));
                let _ = answer.try_send(confirmed);
            });
            xpc::xpc_connection_send_message_with_reply(connection, message, std::ptr::null_mut(), &handler);
            xpc::xpc_release(message);
        }
        let confirmed = wait.recv_timeout(Duration::from_secs(4)).ok().flatten();
        if confirmed.is_none() {
            // No answer: drop the connection, so the helper allows sleep if it's there at all; the next call reconnects.
            *self.connection.lock().unwrap() = None;
        }
        confirmed
    }
}
