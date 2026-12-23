//! Native notifications (design § 6.3). Which ones to send is the webview's rule (app/src/attention.ts); this side
//! only turns a notice into text and posts it. The text is fixed words and a request's title, bounded and flattened
//! to one line by `tray::title`: never code, paths, commands or an agent's words. One notification per request: a
//! newer notice for the same request replaces the one shown. Permission is asked when the first notice is due, never
//! at launch. Choosing a notification opens the window on its request.
//!
//! macOS posts through UserNotifications. Windows and Linux have no notifications yet: `available()` says so and the
//! webview hides the switch.

use serde::Deserialize;
use uuid::Uuid;

use crate::tray::ItemKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Event {
    /// A question, a plan to approve, a host ask, a rewind or publish blocker.
    NeedsYou,
    /// Finished and waiting for the person's review.
    NeedsReview,
    Failed,
    /// A bot on this computer wrote a new message (design § 20.2). Its name only, never the message.
    BotUpdate,
    /// A teammate's request this person follows was approved or finished. Its title only.
    Update,
    /// The connection to another Mac ended while an agent worked there. Its title names the machine.
    Away,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Notice {
    pub kind: ItemKind,
    pub id: Uuid,
    pub title: String,
    pub event: Event,
}

/// The whole notification: a request's (already bounded) title and fixed words.
pub fn text(event: Event, title: &str) -> String {
    match event {
        Event::NeedsYou => format!("{title} needs you"),
        Event::NeedsReview => format!("{title} is ready for review"),
        Event::Failed => format!("{title} failed"),
        Event::BotUpdate | Event::Update => format!("{title} has an update"),
        Event::Away => format!("{title}: the connection ended"),
    }
}

/// One identifier per request (or host ask, or hosted run), so a newer notice replaces the one shown.
pub fn identifier(kind: ItemKind, id: Uuid) -> String {
    format!("vix-code.{}.{id}", kind.word())
}

pub fn parse_identifier(identifier: &str) -> Option<(ItemKind, Uuid)> {
    let rest = identifier.strip_prefix("vix-code.")?;
    let (kind, id) = rest.split_once('.')?;
    Some((ItemKind::from_word(kind)?, id.parse().ok()?))
}

#[cfg(target_os = "macos")]
pub use mac::{available, install, post};

#[cfg(not(target_os = "macos"))]
pub fn available() -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub fn install(_opened: impl Fn(ItemKind, Uuid) + Send + Sync + 'static) {}

#[cfg(not(target_os = "macos"))]
pub fn post(_identifier: String, _text: String) {}

#[cfg(target_os = "macos")]
mod mac {
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, ProtocolObject};
    use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
    use objc2_foundation::{NSBundle, NSError, NSObjectProtocol, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use uuid::Uuid;

    use super::parse_identifier;
    use crate::tray::ItemKind;

    type Opened = Box<dyn Fn(ItemKind, Uuid) + Send + Sync>;

    pub struct Ivars {
        opened: Opened,
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements, and the delegate keeps no Objective-C state of its own.
        #[unsafe(super(NSObject))]
        #[name = "VixCodeNotificationDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Show it while Vix Code is in front too: the webview already leaves out the request on screen.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                handler.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                handler: &block2::DynBlock<dyn Fn()>,
            ) {
                let identifier = response.notification().request().identifier().to_string();
                if let Some((kind, id)) = parse_identifier(&identifier) {
                    (self.ivars().opened)(kind, id);
                }
                handler.call(());
            }
        }
    );

    /// UserNotifications needs a bundled, signed app; a bare development binary would raise instead.
    pub fn available() -> bool {
        NSBundle::mainBundle().bundleIdentifier().is_some()
    }

    pub fn install(opened: impl Fn(ItemKind, Uuid) + Send + Sync + 'static) {
        if !available() {
            return;
        }
        let delegate = Delegate::alloc().set_ivars(Ivars { opened: Box::new(opened) });
        // SAFETY: NSObject's init on a freshly allocated object.
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center holds its delegate weakly; this one lives as long as the app.
        std::mem::forget(delegate);
    }

    enum Permission {
        Unasked,
        /// Asked; notices due meanwhile wait here, the latest per request.
        Asking(Vec<(String, String)>),
        Granted,
        Refused,
    }

    static PERMISSION: Mutex<Permission> = Mutex::new(Permission::Unasked);

    pub fn post(identifier: String, text: String) {
        if !available() {
            return;
        }
        let mut permission = PERMISSION.lock().unwrap();
        match &mut *permission {
            Permission::Granted => deliver(&identifier, &text),
            Permission::Refused => {}
            Permission::Asking(waiting) => {
                waiting.retain(|(id, _)| *id != identifier);
                waiting.push((identifier, text));
            }
            Permission::Unasked => {
                *permission = Permission::Asking(vec![(identifier, text)]);
                // Quiet by default: banners only, no sound and no badge from here (the Dock badge is the app's own).
                let answered = RcBlock::new(|granted: Bool, _error: *mut NSError| {
                    let mut permission = PERMISSION.lock().unwrap();
                    let waiting = match std::mem::replace(&mut *permission, Permission::Refused) {
                        Permission::Asking(waiting) => waiting,
                        _ => Vec::new(),
                    };
                    if granted.as_bool() {
                        *permission = Permission::Granted;
                        for (identifier, text) in waiting {
                            deliver(&identifier, &text);
                        }
                    }
                });
                UNUserNotificationCenter::currentNotificationCenter()
                    .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &answered);
            }
        }
    }

    fn deliver(identifier: &str, text: &str) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(text));
        content.setThreadIdentifier(&NSString::from_str(identifier));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(identifier), &content, None);
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_fixed_words_around_the_title() {
        assert_eq!(
            text(Event::NeedsYou, "Partial refunds for EU orders"),
            "Partial refunds for EU orders needs you"
        );
        assert_eq!(text(Event::NeedsReview, "Filter tests"), "Filter tests is ready for review");
        assert_eq!(text(Event::Failed, "Revenue chart"), "Revenue chart failed");
        // A bot's notice is its name and fixed words, never what it wrote.
        assert_eq!(text(Event::BotUpdate, "Morning brief"), "Morning brief has an update");
    }

    #[test]
    fn identifiers_name_one_request_and_parse_back() {
        let id = Uuid::new_v4();
        for kind in [
            ItemKind::Request,
            ItemKind::Ask,
            ItemKind::Hosted,
            ItemKind::Bot,
            ItemKind::Work,
            ItemKind::Remote,
        ] {
            let identifier = identifier(kind, id);
            assert_eq!(parse_identifier(&identifier), Some((kind, id)));
        }
        assert_ne!(identifier(ItemKind::Request, id), identifier(ItemKind::Ask, id));
        let bad = [
            String::new(),
            "vix-code.".into(),
            "vix-code.request".into(),
            format!("vix-code.thread.{id}"),
            format!("other.request.{id}"),
            "vix-code.request.not-a-uuid".into(),
        ];
        for bad in bad {
            assert_eq!(parse_identifier(&bad), None, "{bad}");
        }
    }

    #[test]
    fn notices_accept_only_known_words() {
        let id = Uuid::new_v4();
        let notice: Notice = serde_json::from_value(serde_json::json!({"kind":"request","id":id,"title":"A","event":"needsYou"})).unwrap();
        assert_eq!((notice.kind, notice.event), (ItemKind::Request, Event::NeedsYou));
        let bot: Notice = serde_json::from_value(serde_json::json!({"kind":"bot","id":id,"title":"CI watch","event":"botUpdate"})).unwrap();
        assert_eq!((bot.kind, bot.event), (ItemKind::Bot, Event::BotUpdate));
        let followed: Notice =
            serde_json::from_value(serde_json::json!({"kind":"work","id":id,"title":"Fix login","event":"update"})).unwrap();
        assert_eq!(
            (followed.kind, text(followed.event, &followed.title).as_str()),
            (ItemKind::Work, "Fix login has an update")
        );
        let remote: Notice =
            serde_json::from_value(serde_json::json!({"kind":"remote","id":id,"title":"acme on studio","event":"away"})).unwrap();
        assert_eq!(
            (remote.kind, text(remote.event, &remote.title).as_str()),
            (ItemKind::Remote, "acme on studio: the connection ended")
        );
        for bad in [
            serde_json::json!({"kind":"request","id":id,"title":"A","event":"done"}),
            serde_json::json!({"kind":"thread","id":id,"title":"A","event":"failed"}),
            serde_json::json!({"kind":"request","id":"x","title":"A","event":"failed"}),
            serde_json::json!({"kind":"request","id":id,"title":"A","event":"failed","body":"code"}),
        ] {
            assert!(serde_json::from_value::<Notice>(bad).is_err());
        }
    }
}
