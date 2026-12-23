//! Launch at login (Settings › General; design § 8.9). On macOS it is the system's own login item for this app,
//! `SMAppService.mainAppService` (ServiceManagement, macOS 13 and later): nothing of Vix Code's own is written. The
//! state is read from the system every time, so a login item the person turned off in System Settings › General ›
//! Login Items reads as off here, and one waiting for their approval says so. Off by default: nothing is registered
//! until the person turns the switch on. Windows and Linux don't offer it yet (`unavailable`).
//!
//! The webview may read the state, turn it on or off and open Login Items; none of the three takes more than a
//! boolean. Turning it on only makes Vix Code open when the person logs in; what runs then is what they set up.

use serde_json::{json, Value};

use crate::failure::Failure;

// Only macOS answers with a code; the tests read every state on any system.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Status {
    Off,
    On,
    /// Registered, waiting for the person to allow it in System Settings › General › Login Items.
    NeedsApproval,
    /// Not on this platform, or the system can't find this app as one (a build that isn't an installed app bundle).
    Unavailable,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Status {
    /// `SMAppServiceStatus`: 0 not registered, 1 enabled, 2 requires approval, 3 not found. Anything else: unavailable.
    pub(crate) fn from_code(code: isize) -> Self {
        match code {
            0 => Status::Off,
            1 => Status::On,
            2 => Status::NeedsApproval,
            _ => Status::Unavailable,
        }
    }

    pub(crate) fn word(self) -> &'static str {
        match self {
            Status::Off => "off",
            Status::On => "on",
            Status::NeedsApproval => "approval",
            Status::Unavailable => "unavailable",
        }
    }

    fn registered(self) -> bool {
        matches!(self, Status::On | Status::NeedsApproval)
    }
}

/// What the system offers: its state, and registering or unregistering this app.
pub(crate) trait LoginItems {
    fn status(&self) -> Status;
    fn change(&self, on: bool) -> Result<(), ()>;
}

fn answer(status: Status) -> Value {
    json!({ "state": status.word() })
}

/// Turns it on or off, then answers the system's state as it is now. Asking for what already holds changes nothing.
pub(crate) fn set(items: &dyn LoginItems, on: bool) -> Result<Value, Failure> {
    let status = items.status();
    if status == Status::Unavailable {
        return Err(Failure::new(
            "loginItemUnavailable",
            "Launch at login works in the installed Vix Code app on a Mac.",
        ));
    }
    if status.registered() != on && items.change(on).is_err() {
        return Err(Failure::new(
            "loginItemFailed",
            if on {
                "Vix Code couldn't add itself to your login items. Try again, or add it in System Settings › General › Login Items."
            } else {
                "Vix Code couldn't remove itself from your login items. Remove it in System Settings › General › Login Items."
            },
        ));
    }
    Ok(answer(items.status()))
}

#[cfg(target_os = "macos")]
mod platform {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::NSError;

    use super::{LoginItems, Status};

    // `SMAppService` lives in ServiceManagement, which nothing else in the app links.
    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    fn class() -> Option<&'static AnyClass> {
        AnyClass::get(c"SMAppService")
    }

    fn service() -> Option<Retained<AnyObject>> {
        // SAFETY: `+[SMAppService mainAppService]` takes nothing and returns the app's own service object.
        class().and_then(|class| unsafe { msg_send![class, mainAppService] })
    }

    /// Running from `Name.app/Contents/MacOS`, rather than a development binary.
    fn in_app_bundle() -> bool {
        std::env::current_exe().is_ok_and(|exe| {
            exe.ancestors()
                .nth(3)
                .and_then(|bundle| bundle.extension())
                .is_some_and(|extension| extension == "app")
        })
    }

    pub(crate) struct System;

    impl LoginItems for System {
        fn status(&self) -> Status {
            let Some(service) = service() else { return Status::Unavailable };
            // SAFETY: `status` is an `SMAppServiceStatus` (NSInteger) property.
            let code: isize = unsafe { msg_send![&*service, status] };
            match Status::from_code(code) {
                // macOS also answers "not found" for an installed app that never registered: that is off, and registering
                // says whether it works.
                Status::Unavailable if in_app_bundle() => Status::Off,
                status => status,
            }
        }

        fn change(&self, on: bool) -> Result<(), ()> {
            let service = service().ok_or(())?;
            // SAFETY: both take only the error out-parameter and return BOOL. The error's words are never kept or logged.
            let result: Result<(), Retained<NSError>> = unsafe {
                if on {
                    msg_send![&*service, registerAndReturnError: _]
                } else {
                    msg_send![&*service, unregisterAndReturnError: _]
                }
            };
            result.map_err(|_| ())
        }
    }

    pub(crate) fn open_settings() {
        if let Some(class) = class() {
            // SAFETY: `+[SMAppService openSystemSettingsLoginItems]` takes nothing and returns nothing.
            let () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{LoginItems, Status};

    pub(crate) struct System;

    impl LoginItems for System {
        fn status(&self) -> Status {
            Status::Unavailable
        }

        fn change(&self, _on: bool) -> Result<(), ()> {
            Err(())
        }
    }

    pub(crate) fn open_settings() {}
}

/// The system's state now: `on`, `off`, `approval` or `unavailable`.
#[tauri::command]
pub async fn login_item_state() -> Result<Value, Failure> {
    tauri::async_runtime::spawn_blocking(|| answer(platform::System.status()))
        .await
        .map_err(|_| Failure::new("internal", "Something went wrong."))
}

#[tauri::command]
pub async fn login_item_set(on: bool) -> Result<Value, Failure> {
    tauri::async_runtime::spawn_blocking(move || set(&platform::System, on))
        .await
        .map_err(|_| Failure::new("internal", "Something went wrong."))?
}

/// System Settings › General › Login Items, where the person allows or removes it themselves.
#[tauri::command]
pub async fn login_item_open_settings() -> Result<(), Failure> {
    tauri::async_runtime::spawn_blocking(platform::open_settings)
        .await
        .map_err(|_| Failure::new("internal", "Something went wrong."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct Fake {
        status: Cell<Status>,
        fails: bool,
        /// After a registration: what the system says (enabled, or waiting for approval).
        registered_as: Status,
        calls: RefCell<Vec<bool>>,
    }

    impl Fake {
        fn new(status: Status) -> Self {
            Fake {
                status: Cell::new(status),
                fails: false,
                registered_as: Status::On,
                calls: RefCell::new(vec![]),
            }
        }
    }

    impl LoginItems for Fake {
        fn status(&self) -> Status {
            self.status.get()
        }

        fn change(&self, on: bool) -> Result<(), ()> {
            self.calls.borrow_mut().push(on);
            if self.fails {
                return Err(());
            }
            self.status.set(if on { self.registered_as } else { Status::Off });
            Ok(())
        }
    }

    #[test]
    fn the_systems_codes_read_as_four_states() {
        assert_eq!(Status::from_code(0), Status::Off);
        assert_eq!(Status::from_code(1), Status::On);
        assert_eq!(Status::from_code(2), Status::NeedsApproval);
        assert_eq!(Status::from_code(3), Status::Unavailable);
        assert_eq!(Status::from_code(-1), Status::Unavailable);
        assert_eq!(Status::from_code(42), Status::Unavailable);
    }

    #[test]
    fn turning_it_on_registers_once_and_answers_what_the_system_says() {
        let items = Fake::new(Status::Off);
        assert_eq!(set(&items, true).unwrap(), json!({ "state": "on" }));
        assert_eq!(set(&items, true).unwrap(), json!({ "state": "on" }), "already on: nothing changes");
        assert_eq!(*items.calls.borrow(), vec![true]);
        assert_eq!(set(&items, false).unwrap(), json!({ "state": "off" }));
        assert_eq!(set(&items, false).unwrap(), json!({ "state": "off" }));
        assert_eq!(*items.calls.borrow(), vec![true, false]);
    }

    #[test]
    fn one_waiting_for_approval_says_so_and_counts_as_on() {
        let mut items = Fake::new(Status::Off);
        items.registered_as = Status::NeedsApproval;
        assert_eq!(set(&items, true).unwrap(), json!({ "state": "approval" }));
        assert_eq!(set(&items, true).unwrap(), json!({ "state": "approval" }));
        assert_eq!(*items.calls.borrow(), vec![true]);
        // Turning it off takes the waiting registration away.
        assert_eq!(set(&items, false).unwrap(), json!({ "state": "off" }));
    }

    #[test]
    fn the_person_turning_it_off_in_system_settings_reads_as_off() {
        let items = Fake::new(Status::On);
        items.status.set(Status::Off);
        assert_eq!(answer(items.status()), json!({ "state": "off" }));
    }

    #[test]
    fn a_refusal_and_an_app_the_system_cant_find_change_nothing() {
        let mut items = Fake::new(Status::Off);
        items.fails = true;
        assert_eq!(set(&items, true).unwrap_err().reason, "loginItemFailed");
        assert_eq!(items.status(), Status::Off);
        let items = Fake::new(Status::Unavailable);
        assert_eq!(set(&items, true).unwrap_err().reason, "loginItemUnavailable");
        assert!(items.calls.borrow().is_empty());
    }

    /// The framework is linked and the class is there (the commands would answer `unavailable` otherwise). Reading the
    /// state changes nothing on this Mac.
    #[cfg(target_os = "macos")]
    #[test]
    fn service_management_is_linked() {
        assert!(objc2::runtime::AnyClass::get(c"SMAppService").is_some());
        let _ = platform::System.status();
    }
}
