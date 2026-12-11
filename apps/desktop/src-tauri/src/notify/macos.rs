//! Notifications on macOS: `UNUserNotificationCenter`, through the Objective-C runtime (the framework has no crate of its own in the
//! app's graph). The system asks the person the first time one is about to show, and keeps their answer in System Settings → Notifications;
//! it is asked again for each notification, which costs nothing once answered and follows a change the person made there. Each request
//! names its kind and its chat (`<kind>.<chat>.<n>`), the chat also as its thread, so the system groups a chat's notifications. Only
//! Sylo.app has a center: outside a bundle the system raises an exception, so a bare build shows none.

#![allow(unsafe_code)]

use std::fs;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use objc2::{AllocAnyThread, DefinedClass, define_class, msg_send};
use objc2_foundation::{NSError, NSString};
use tauri::AppHandle;

use super::{Kind, Shown, System};
use crate::hands::login;

// SAFETY: linking the framework the classes below live in; nothing is declared from it, as each class is looked up at run time.
#[link(name = "UserNotifications", kind = "framework")]
unsafe extern "C" {}

/// `UNAuthorizationOptionSound | UNAuthorizationOptionAlert`.
const AUTHORIZE: usize = (1 << 1) | (1 << 2);
/// `UNNotificationPresentationOptionSound | List | Banner`: shown while the app is in front too, as the page asks only while the window isn't
/// the one the person looks at.
const PRESENT: usize = (1 << 1) | (1 << 3) | (1 << 4);
/// The response to a click on the notification itself.
const DEFAULT_ACTION: &str = "com.apple.UNNotificationDefaultActionIdentifier";

fn class(name: &std::ffi::CStr) -> Option<&'static AnyClass> {
    AnyClass::get(name)
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, and the class has no Drop of its own. The center calls it on a queue of its own; all it
    // holds is the app's handle, which any thread may use.
    #[unsafe(super(NSObject))]
    #[name = "SyloNotifyDelegate"]
    #[ivars = AppHandle]
    struct Delegate;

    // SAFETY: the protocol asks nothing more than NSObject gives.
    unsafe impl NSObjectProtocol for Delegate {}

    // The two methods of `UNUserNotificationCenterDelegate` the app answers, with the types its header gives (objects, and the completion
    // blocks taking the presentation options, an NSUInteger, and nothing).
    impl Delegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(&self, _center: &AnyObject, _notification: &AnyObject, present: &DynBlock<dyn Fn(usize)>) {
            present.call((PRESENT,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn received(&self, _center: &AnyObject, response: &AnyObject, done: &DynBlock<dyn Fn()>) {
            if let Some(kind) = clicked(response) {
                super::opened(self.ivars(), kind);
            }
            done.call(());
        }
    }
);

impl Delegate {
    fn new(handle: AppHandle) -> Retained<Self> {
        let this = Self::alloc().set_ivars(handle);
        // SAFETY: NSObject's own `init`, on an object just allocated with its ivars set.
        unsafe { msg_send![super(this), init] }
    }
}

/// The kind of the notification a response is a click on, read from its request's identifier; `None` for any other response.
fn clicked(response: &AnyObject) -> Option<Kind> {
    // SAFETY: a `UNNotificationResponse`'s `actionIdentifier` and `notification` are non-null objects (an NSString and a UNNotification), a
    // notification's `request` a UNNotificationRequest, and its `identifier` an NSString, as the framework's headers declare them.
    let (action, identifier) = unsafe {
        let action: Retained<NSString> = msg_send![response, actionIdentifier];
        let notification: Retained<AnyObject> = msg_send![response, notification];
        let request: Retained<AnyObject> = msg_send![&*notification, request];
        let identifier: Retained<NSString> = msg_send![&*request, identifier];
        (action.to_string(), identifier.to_string())
    };
    if action != DEFAULT_ACTION {
        return None;
    }
    identifier.split('.').next().and_then(Kind::read)
}

/// The app's notification center, when the app runs as Sylo.app.
fn center() -> Option<Retained<AnyObject>> {
    let in_bundle = std::env::current_exe().ok().and_then(|exe| fs::canonicalize(exe).ok()).and_then(|exe| login::bundle_of(&exe)).is_some();
    if !in_bundle {
        return None;
    }
    let center = class(c"UNUserNotificationCenter")?;
    // SAFETY: the class method takes nothing and gives the process's center, which exists for an app bundle.
    unsafe { msg_send![center, currentNotificationCenter] }
}

/// The notifications of Sylo.app.
pub struct Center;

impl Center {
    /// The center, with the app's delegate set, so a click reaches the app (one that launched it included); `None` outside Sylo.app.
    pub fn start(handle: &AppHandle) -> Option<Self> {
        let center = center()?;
        let delegate = Delegate::new(handle.clone());
        // SAFETY: `setDelegate:` takes an object answering the delegate's methods, which `Delegate` does; the center holds it weakly.
        let () = unsafe { msg_send![&*center, setDelegate: &*delegate] };
        // The center keeps no strong reference, and the delegate is needed for the whole run: it is kept by letting it go unreleased, once.
        let _ = Retained::into_raw(delegate);
        Some(Self)
    }
}

// The request for `shown`, or `None` when a class or an object couldn't be made.
fn request(shown: &Shown, id: u64) -> Option<Retained<AnyObject>> {
    let (content_class, request_class, sound_class) =
        (class(c"UNMutableNotificationContent")?, class(c"UNNotificationRequest")?, class(c"UNNotificationSound")?);
    let identifier = NSString::from_str(&format!("{}.{}.{id}", shown.kind.name(), shown.chat));
    // SAFETY: each message is one the framework's headers declare on these classes, with these types: `new` gives an owned object; the
    // setters take NSStrings and a UNNotificationSound; `defaultSound` gives one; `requestWithIdentifier:content:trigger:` takes an
    // NSString, the content and no trigger (deliver now).
    unsafe {
        let content: Option<Retained<AnyObject>> = msg_send![content_class, new];
        let content = content?;
        let () = msg_send![&*content, setTitle: &*NSString::from_str(&shown.title)];
        let () = msg_send![&*content, setBody: &*NSString::from_str(&shown.body)];
        let () = msg_send![&*content, setThreadIdentifier: &*NSString::from_str(&shown.chat)];
        let sound: Option<Retained<AnyObject>> = msg_send![sound_class, defaultSound];
        if let Some(sound) = sound {
            let () = msg_send![&*content, setSound: &*sound];
        }
        msg_send![request_class, requestWithIdentifier: &*identifier, content: &*content, trigger: None::<&AnyObject>]
    }
}

impl System for Center {
    fn show(&self, shown: &Shown, id: u64) -> bool {
        let (Some(center), Some(request)) = (center(), request(shown, id)) else {
            return false;
        };
        let adding = center.clone();
        // Asked each time: the system prompts once, answers at once after, and follows what the person set in System Settings.
        let authorized = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            if granted.as_bool() {
                // SAFETY: `addNotificationRequest:withCompletionHandler:` takes a UNNotificationRequest and an optional block, here none.
                let () = unsafe { msg_send![&*adding, addNotificationRequest: &*request, withCompletionHandler: None::<&DynBlock<dyn Fn(*mut NSError)>>] };
            }
        });
        // SAFETY: the options are the framework's own flags, and the block has the completion handler's types (a BOOL and an NSError, which
        // may be null); the center keeps the block until it has called it.
        let () = unsafe { msg_send![&*center, requestAuthorizationWithOptions: AUTHORIZE, completionHandler: &*authorized] };
        true
    }
}
