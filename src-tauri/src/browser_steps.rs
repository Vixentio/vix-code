//! Where a page in the lane browser is, as WebKit has it (macOS). An app that changes pages in its own code
//! (`history.pushState`, as React, Vue and Next do) loads nothing, so Tauri hears nothing of it: the address stayed the
//! first page's and Back stayed grey. WebKit tells whoever observes its `URL`, `canGoBack` and `canGoForward`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_foundation::NSString;
use uuid::Uuid;

const KEYS: [&str; 3] = ["URL", "canGoBack", "canGoForward"];

/// The page's address, and whether it can go back and forward.
type Told = Box<dyn Fn(Option<String>, bool, bool)>;

struct Ivars {
    page: Retained<AnyObject>,
    told: Told,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the observer keeps no Objective-C state of its own.
    #[unsafe(super(NSObject))]
    #[name = "VixCodePageSteps"]
    #[ivars = Ivars]
    struct Observer;

    impl Observer {
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn changed(&self, _: *mut AnyObject, _: *mut AnyObject, _: *mut AnyObject, _: *mut c_void) {
            let Ivars { page, told } = self.ivars();
            told(address(page), can(page, KEYS[1]), can(page, KEYS[2]));
        }
    }
);

fn value(page: &AnyObject, key: &str) -> Option<Retained<AnyObject>> {
    // SAFETY: key-value coding on a live object, for a key it has.
    unsafe { msg_send![page, valueForKey: &*NSString::from_str(key)] }
}

fn address(page: &AnyObject) -> Option<String> {
    let url = value(page, KEYS[0])?;
    // SAFETY: WebKit's `URL` is an NSURL.
    let text: Option<Retained<NSString>> = unsafe { msg_send![&*url, absoluteString] };
    text.map(|text| text.to_string())
}

fn can(page: &AnyObject, key: &str) -> bool {
    // SAFETY: WebKit's two are booleans, which key-value coding gives as an NSNumber.
    value(page, key).is_some_and(|number| unsafe { msg_send![&*number, boolValue] })
}

impl Observer {
    fn new(page: Retained<AnyObject>, told: Told) -> Retained<Self> {
        let this = Self::alloc().set_ivars(Ivars { page, told });
        // SAFETY: NSObject's own initializer; the observer is taken off again before it goes (`Following`).
        unsafe {
            let this: Retained<Self> = msg_send![super(this), init];
            for key in KEYS {
                let key = NSString::from_str(key);
                let _: () = msg_send![&*this.ivars().page, addObserver: &*this, forKeyPath: &*key, options: 0_usize, context: std::ptr::null_mut::<c_void>()];
            }
            this
        }
    }
}

/// Observes for as long as it's kept.
struct Following(Retained<Observer>);

impl Drop for Following {
    fn drop(&mut self) {
        for key in KEYS {
            let key = NSString::from_str(key);
            // SAFETY: the page is kept by the observer, which was added for each of these.
            unsafe {
                let _: () = msg_send![&*self.0.ivars().page, removeObserver: &*self.0, forKeyPath: &*key];
            }
        }
    }
}

thread_local! {
    /// The main thread's: one for each open tab, until its window is gone.
    static FOLLOWING: RefCell<HashMap<(Uuid, u64), Following>> = RefCell::default();
}

/// On the main thread, with a live web view.
pub(crate) fn follow(thread: Uuid, tab: u64, webview: *mut c_void, told: impl Fn(Option<String>, bool, bool) + 'static) {
    // SAFETY: a live WKWebView (Tauri's).
    let Some(page) = (unsafe { Retained::retain(webview.cast::<AnyObject>()) }) else {
        return;
    };
    let following = Following(Observer::new(page, Box::new(told)));
    let last = FOLLOWING.with_borrow_mut(|all| all.insert((thread, tab), following));
    drop(last);
}

/// The tab is gone. On the main thread.
pub(crate) fn unfollow(thread: Uuid, tab: u64) {
    let last = FOLLOWING.with_borrow_mut(|all| all.remove(&(thread, tab)));
    drop(last);
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use objc2::class;

    use super::*;

    fn set(page: &AnyObject, key: &str, value: &AnyObject) {
        // SAFETY: key-value coding on a dictionary, which takes any key.
        unsafe { msg_send![page, setValue: value, forKey: &*NSString::from_str(key)] }
    }

    /// A dictionary stands in for the web view: it can be observed by the same keys.
    #[test]
    fn a_step_on_the_page_is_told_until_the_tab_is_gone() {
        // SAFETY: Foundation's own constructors.
        let (page, url, yes): (Retained<AnyObject>, Retained<AnyObject>, Retained<AnyObject>) = unsafe {
            (
                msg_send![class!(NSMutableDictionary), new],
                msg_send![class!(NSURL), URLWithString: &*NSString::from_str("http://127.0.0.1:41000/budget")],
                msg_send![class!(NSNumber), numberWithBool: true],
            )
        };
        let heard = Rc::new(RefCell::new(Vec::new()));
        let told = heard.clone();
        let thread = Uuid::new_v4();
        follow(thread, 1, Retained::as_ptr(&page).cast_mut().cast(), move |url, back, forward| {
            told.borrow_mut().push((url, back, forward));
        });
        set(&page, "URL", &url);
        set(&page, "canGoBack", &yes);
        let budget = Some("http://127.0.0.1:41000/budget".to_string());
        assert_eq!(*heard.borrow(), [(budget.clone(), false, false), (budget, true, false)]);
        unfollow(thread, 1);
        set(&page, "canGoForward", &yes);
        assert_eq!(heard.borrow().len(), 2, "nothing is told once the tab is gone");
    }
}
