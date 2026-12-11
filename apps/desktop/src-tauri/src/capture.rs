//! No page in the app's web views captures the screen: a page's `getDisplayMedia` is refused before any picker shows, in the window and in every
//! browser tab, whatever frame of the page asks. Nothing of the app asks for the screen (a voice message asks for the microphone alone), and a
//! picker shown under Sylo's name for a site in a tab would be that site borrowing the app's name.
//!
//! - macOS: WebKit asks the web view's UI delegate before it shows its picker when the delegate answers
//!   `_webView:requestDisplayCapturePermissionForOrigin:initiatedByFrame:withSystemAudio:decisionHandler:` (WKUIDelegatePrivate.h, macOS 13 and
//!   later; the app needs 14), for a request from any frame of the page, and refuses the request on `WKDisplayCapturePermissionDecisionDeny`
//!   (UIDelegate.mm, `decidePolicyForUserMediaPermissionRequest`). wry's delegate doesn't answer it, so `refuse` adds the answer to wry's delegate
//!   class: no user script is involved, so a frame WebKit runs none in (an `<iframe srcdoc>` whose navigation is refused) is refused the same.
//! - Windows: WebView2 raises `ScreenCaptureStarting` (ICoreWebView2_27, runtime 1.0.2903 and later) for a request from the page or any of its
//!   frames; `refuse` cancels it, which shows no picker and gives the page `NotAllowedError`.
//! - Linux: WebKitGTK asks through the permission request, which a tab refuses (`browser::page_permission`).

#![allow(unsafe_code)]

/// Makes `platform`'s web view refuse every request to capture the screen; false when this one can't be made to (a WebView2 runtime from before
/// ICoreWebView2_27), in which case a browser tab is not opened (`browser::browser_open`). Called on the main thread, in `with_webview`.
#[cfg(target_os = "macos")]
pub fn refuse(platform: &tauri::webview::PlatformWebview) -> bool {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;

    let web = platform.inner().cast::<AnyObject>();
    if web.is_null() {
        return false;
    }
    // SAFETY: wry's WKWebView, alive for the call Tauri makes on the main thread; `UIDelegate` is WKWebView's own property.
    let delegate: *mut AnyObject = unsafe { msg_send![&*web, UIDelegate] };
    // SAFETY: a delegate WebKit holds is a live object; null is checked first.
    unsafe { delegate.as_ref() }.is_some_and(|delegate| mac::add_refusal(delegate.class()))
}

#[cfg(target_os = "windows")]
pub fn refuse(platform: &tauri::webview::PlatformWebview) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_27;
    use webview2_com::ScreenCaptureStartingEventHandler;
    use windows::core::Interface;

    // SAFETY: wry's controller for this web view, alive for the call Tauri makes on its thread.
    let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
        return false;
    };
    // A runtime from before 1.0.2903 has no ICoreWebView2_27, and no way to refuse the screen before its picker.
    let Ok(core) = core.cast::<ICoreWebView2_27>() else {
        return false;
    };
    let handler = ScreenCaptureStartingEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            // SAFETY: the event's own arguments, valid for the handler's call.
            unsafe { args.SetCancel(true)? };
        }
        Ok(())
    }));
    let mut token = 0_i64;
    // SAFETY: the web view's own event; the handler lives as long as the web view holds it (the token is never removed).
    unsafe { core.add_ScreenCaptureStarting(&handler, &mut token) }.is_ok()
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::CString;

    use block2::Block;
    use objc2::Encode;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::sel;

    /// `WKDisplayCapturePermissionDecisionDeny`, the first of WKDisplayCapturePermissionDecision (WKUIDelegatePrivate.h).
    pub(super) const DENY: isize = 0;
    /// The method's Objective-C types: void (self, _cmd, the web view, the origin, the frame, a BOOL, a block). BOOL is `B` on Apple silicon and
    /// `c` on Intel, which the universal app also runs on.
    fn types() -> CString {
        CString::new(format!("v@:@@@{}@?", Bool::ENCODING)).unwrap_or_default()
    }

    /// The selector WebKit asks the delegate before its screen picker.
    pub(super) fn selector() -> Sel {
        sel!(_webView:requestDisplayCapturePermissionForOrigin:initiatedByFrame:withSystemAudio:decisionHandler:)
    }

    /// Gives `class` the answer that refuses every screen capture, unless it already has one; whether it answers now. Once is enough for every
    /// web view of the class (the window's and every tab's share wry's). wry 0.57 (pinned through tauri =2.12.1) answers the selector nowhere, so
    /// an answer already there is this one.
    pub(super) fn add_refusal(class: &AnyClass) -> bool {
        if class.instance_method(selector()).is_some() {
            return true;
        }
        let deny: unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject, Bool, *mut Block<dyn Fn(isize)>) = deny;
        // SAFETY: a function pointer cast to the runtime's untyped Imp, as class_addMethod takes it; `types` describes its real signature.
        let imp: Imp = unsafe { std::mem::transmute::<_, Imp>(deny) };
        let types = types();
        // SAFETY: class_addMethod is the runtime's own, safe on any thread; it adds nothing when the class already has the selector.
        unsafe { objc2::ffi::class_addMethod(std::ptr::from_ref(class).cast_mut(), selector(), imp, types.as_ptr()) }.as_bool()
            || class.instance_method(selector()).is_some()
    }

    /// WebKit's question before its screen picker, for any frame of the page: refused, always.
    unsafe extern "C-unwind" fn deny(
        _this: *mut AnyObject,
        _cmd: Sel,
        _web: *mut AnyObject,
        _origin: *mut AnyObject,
        _frame: *mut AnyObject,
        _audio: Bool,
        decision: *mut Block<dyn Fn(isize)>,
    ) {
        // SAFETY: WebKit's decision handler, valid for this call; null is checked.
        if let Some(decision) = unsafe { decision.as_ref() } {
            decision.call((DENY,));
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::cell::Cell;
    use std::rc::Rc;

    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, NSObject};

    use super::mac::{add_refusal, selector};

    /// A class of its own, as wry's delegate class is, with nothing answering the selector.
    fn fresh(name: &std::ffi::CStr) -> &'static AnyClass {
        AnyClass::get(name).unwrap_or_else(|| ClassBuilder::new(name, objc2::class!(NSObject)).expect("a new class").register())
    }

    #[test]
    fn a_delegate_class_given_the_refusal_answers_webkits_question_with_deny_every_time() {
        let class = fresh(c"SyloCaptureTestDelegate");
        assert!(class.instance_method(selector()).is_none(), "the fresh class answers nothing yet");
        assert!(add_refusal(class));
        assert!(class.instance_method(selector()).is_some());
        // a second web view of the same class: still answered, nothing added twice
        assert!(add_refusal(class));

        // SAFETY: a plain instance of the class just made, which NSObject's new allocates and initialises.
        let delegate: Retained<NSObject> = unsafe { msg_send![class, new] };
        for audio in [false, true] {
            let seen = Rc::new(Cell::new(None));
            let said = Rc::clone(&seen);
            let decision = RcBlock::new(move |answer: isize| said.set(Some(answer)));
            let none: *mut AnyObject = std::ptr::null_mut();
            // SAFETY: the selector with the types the method was added with; WebKit's arguments are never read, so nil stands for them.
            let () = unsafe {
                msg_send![&*delegate, _webView: none, requestDisplayCapturePermissionForOrigin: none, initiatedByFrame: none, withSystemAudio: Bool::new(audio), decisionHandler: &*decision]
            };
            // WKDisplayCapturePermissionDecisionDeny, the first of the enum in WKUIDelegatePrivate.h
            assert_eq!(seen.get(), Some(0), "screen capture with system audio {audio}: refused");
        }
    }
}
