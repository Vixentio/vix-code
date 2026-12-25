//! A page's file chooser in the lane browser (macOS). WebKit asks the web view's delegate for files, and Tauri's answers
//! with the system's open panel, which stops the whole app until somebody closes it. A page asks for one from its own
//! code too (an Upload button that clicks a field), so an agent's click could put it on the screen from a page nobody
//! sees. This stands before Tauri's delegate and lets that one question through only when the person can be the one who
//! asked (`browser.rs` › `may_choose`); otherwise the page hears that nothing was chosen. All else is Tauri's as before.

use std::ffi::c_void;

use block2::DynBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, Sel};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};

struct Ivars {
    tauris: Retained<AnyObject>,
    allowed: Box<dyn Fn() -> bool>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the delegate keeps no Objective-C state of its own.
    #[unsafe(super(NSObject))]
    #[name = "VixCodePageDelegate"]
    #[ivars = Ivars]
    struct Delegate;

    impl Delegate {
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn choose(&self, page: *mut AnyObject, asked: *mut AnyObject, frame: *mut AnyObject, done: &DynBlock<dyn Fn(*mut AnyObject)>) {
            if !(self.ivars().allowed)() {
                return done.call((std::ptr::null_mut(),));
            }
            // SAFETY: Tauri's delegate has this method, and gets what WebKit sent, as it sent it.
            unsafe {
                msg_send![
                    &*self.ivars().tauris,
                    webView: page,
                    runOpenPanelWithParameters: asked,
                    initiatedByFrame: frame,
                    completionHandler: done
                ]
            }
        }

        /// WebKit asks once, when the delegate is set, what it can do.
        #[unsafe(method(respondsToSelector:))]
        fn responds(&self, selector: Sel) -> bool {
            // SAFETY: every object has it.
            unsafe { msg_send![super(self), respondsToSelector: selector] || msg_send![&*self.ivars().tauris, respondsToSelector: selector] }
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn forwards(&self, _: Sel) -> *const AnyObject {
            Retained::as_ptr(&self.ivars().tauris)
        }
    }
);

impl Delegate {
    fn new(tauris: Retained<AnyObject>, allowed: Box<dyn Fn() -> bool>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(Ivars { tauris, allowed });
        // SAFETY: NSObject's own initializer.
        unsafe { msg_send![super(this), init] }
    }
}

/// On the main thread, with a live web view.
pub(crate) fn guard(webview: *mut c_void, allowed: impl Fn() -> bool + 'static) {
    static KEPT: u8 = 0;
    // SAFETY: a live WKWebView (Tauri's). It doesn't keep its delegate, so ours goes with it as an associated object.
    unsafe {
        let webview = &*(webview as *const AnyObject);
        let tauris: Option<Retained<AnyObject>> = msg_send![webview, UIDelegate];
        let Some(tauris) = tauris else { return };
        let delegate = Delegate::new(tauris, Box::new(allowed));
        objc2::ffi::objc_setAssociatedObject(
            std::ptr::from_ref(webview).cast_mut(),
            std::ptr::from_ref(&KEPT).cast(),
            Retained::as_ptr(&delegate).cast_mut().cast(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        let _: () = msg_send![webview, setUIDelegate: &*delegate];
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::rc::Rc;

    use block2::RcBlock;
    use objc2::sel;

    use super::*;

    define_class!(
        // SAFETY: as above.
        #[unsafe(super(NSObject))]
        #[name = "VixCodeTestDelegate"]
        #[ivars = Rc<Cell<(u32, u32)>>]
        struct Tauris;

        /// How often it was asked for files, and told that a page closed itself.
        impl Tauris {
            #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
            fn choose(&self, _: *mut AnyObject, _: *mut AnyObject, _: *mut AnyObject, done: &DynBlock<dyn Fn(*mut AnyObject)>) {
                let (asked, closed) = self.ivars().get();
                self.ivars().set((asked + 1, closed));
                done.call((Retained::as_ptr(&NSObject::new()).cast_mut().cast(),));
            }

            #[unsafe(method(webViewDidClose:))]
            fn closed(&self, _: *mut AnyObject) {
                let (asked, closed) = self.ivars().get();
                self.ivars().set((asked, closed + 1));
            }
        }
    );

    /// A page gets the panel only when it may, and Tauri's delegate everything else.
    #[test]
    fn a_page_asks_for_files_only_when_it_may() {
        let heard = Rc::new(Cell::new((0, 0)));
        let tauris = Tauris::alloc().set_ivars(heard.clone());
        // SAFETY: NSObject's own initializer; the delegate is an object like any other.
        let tauris: Retained<AnyObject> = unsafe {
            let tauris: Retained<Tauris> = msg_send![super(tauris), init];
            Retained::cast_unchecked(tauris)
        };
        let may = Rc::new(Cell::new(false));
        let allowed = may.clone();
        let delegate = Delegate::new(tauris, Box::new(move || allowed.get()));
        let ask = || {
            let chosen = Rc::new(Cell::new(None));
            let answer = chosen.clone();
            let done = RcBlock::new(move |files: *mut AnyObject| answer.set(Some(!files.is_null())));
            let nobody = std::ptr::null_mut::<AnyObject>();
            // SAFETY: WebKit's own call, with nothing for what neither side looks at.
            let () = unsafe {
                msg_send![
                    &*delegate,
                    webView: nobody,
                    runOpenPanelWithParameters: nobody,
                    initiatedByFrame: nobody,
                    completionHandler: &*done
                ]
            };
            chosen.get()
        };
        assert_eq!((ask(), heard.get()), (Some(false), (0, 0)), "told at once that nothing was chosen");
        may.set(true);
        assert_eq!((ask(), heard.get()), (Some(true), (1, 0)));
        // SAFETY: as above.
        unsafe {
            for (selector, has) in [(sel!(webViewDidClose:), true), (sel!(webView:nothingLikeIt:), false)] {
                let answers: bool = msg_send![&*delegate, respondsToSelector: selector];
                assert_eq!(answers, has);
            }
            let () = msg_send![&*delegate, webViewDidClose: std::ptr::null_mut::<AnyObject>()];
        }
        assert_eq!(heard.get(), (1, 1));
    }
}
