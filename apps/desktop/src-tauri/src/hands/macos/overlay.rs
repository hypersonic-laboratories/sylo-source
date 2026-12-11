//! The acting overlay: while Sylo's hands work in a window, a border in the person's accent colour runs around it and a small pill
//! at its top says Sylo is working there and that ⌃⌥⌘. stops it. It is drawn in a borderless panel of its own that every click goes
//! through (`ignoresMouseEvents`), that never takes the keyboard, that joins every Space, and that no capture of the screen shows
//! (`sharingType` none): a picture of the window for text recognition, or the person's own screenshot, never holds it, and the window under
//! a click point is found past it (`windows::top_at`).
//!
//! It shows from the first event of an op to its end, and goes however the op ends (`Showing` hides it when dropped). Everything here runs on
//! the main thread, asked from the call's thread without waiting: the overlay is only ever a picture, never in the path of an event.
//!
//! It takes no keyboard, so VoiceOver wouldn't notice it: as acting starts, it is told the pill's words once, and not again for each op of
//! the same work (`input::overlay_starts`).

#![allow(unsafe_code)]

use std::cell::RefCell;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use objc2::encode::{Encoding, RefEncode};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{MainThreadMarker, msg_send};
use objc2_app_kit::{NSColor, NSFloatingWindowLevel, NSPanel, NSScreen, NSView, NSWindowCollectionBehavior, NSWindowSharingType, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use tauri::AppHandle;

use super::super::input::{self, appkit_frame};
use super::super::outline::Frame;
use super::a11y;

// AppKit's NSBackingStoreBuffered.
const BUFFERED: usize = 2;
const BORDER: f64 = 3.0;
const CORNER: f64 = 10.0;
const PILL_HEIGHT: f64 = 24.0;
const PILL_PADDING: f64 = 12.0;
const PILL_FROM_TOP: f64 = 8.0;

thread_local! {
    // The overlay's panel, made once and kept on the main thread for the app's life; hidden between ops.
    static PANEL: RefCell<Option<Retained<NSPanel>>> = const { RefCell::new(None) };
}

/// The window server's number for the overlay's panel while it shows, and 0 while it doesn't.
static SHOWN: AtomicI64 = AtomicI64::new(0);
/// When the overlay last went, in milliseconds since 1970; `NEVER` before it first showed.
static HIDDEN_AT: AtomicU64 = AtomicU64::new(NEVER);
const NEVER: u64 = u64::MAX;

/// A CGColor, which this code only ever holds by pointer.
#[repr(C)]
pub(super) struct CgColor {
    _opaque: [u8; 0],
}

// SAFETY: a CGColorRef points to the opaque `struct CGColor`, which is the encoding given.
unsafe impl RefEncode for CgColor {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGColor", &[]));
}

/// The window server's number for the overlay while it shows: the one window of Sylo's that a click point may lie under.
pub fn number() -> Option<i64> {
    Some(SHOWN.load(Ordering::SeqCst)).filter(|number| *number > 0)
}

/// The overlay around one window, hidden again when this is dropped.
pub struct Showing(AppHandle);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX - 1))
}

impl Drop for Showing {
    fn drop(&mut self) {
        SHOWN.store(0, Ordering::SeqCst);
        HIDDEN_AT.store(now(), Ordering::SeqCst);
        let _ = self.0.run_on_main_thread(|| {
            PANEL.with(|panel| {
                if let Some(panel) = panel.borrow().as_ref() {
                    panel.orderOut(None);
                }
            });
        });
    }
}

/// Shows the overlay around `window`, a frame in global points from the top left of the main display, and gives what hides it.
pub fn show(handle: &AppHandle, window: Frame) -> Showing {
    let words = input::overlay_words();
    let hidden_at = Some(HIDDEN_AT.load(Ordering::SeqCst)).filter(|at| *at != NEVER);
    let starts = input::overlay_starts(number().is_some(), hidden_at, now());
    let _ = handle.run_on_main_thread(move || {
        if let Some(main) = MainThreadMarker::new() {
            place(main, window, &words);
            if starts {
                a11y::announce(main, &words);
            }
        }
    });
    Showing(handle.clone())
}

fn rect(frame: Frame) -> NSRect {
    NSRect::new(NSPoint::new(frame.x, frame.y), NSSize::new(frame.width, frame.height))
}

fn place(main: MainThreadMarker, window: Frame, words: &str) {
    // AppKit counts from the bottom left of the main display, the first of the screens.
    let screens = NSScreen::screens(main);
    let Some(primary) = screens.iter().next() else { return };
    let frame = appkit_frame(window, primary.frame().size.height);
    let built = PANEL.with(|panel| panel.borrow().is_some());
    if !built {
        let Some(made) = build(main) else { return };
        PANEL.with(|panel| panel.replace(Some(made)));
    }
    PANEL.with(|panel| {
        let panel = panel.borrow();
        let Some(panel) = panel.as_ref() else { return };
        panel.setFrame_display(rect(frame), true);
        if let Some(content) = panel.contentView() {
            fill(main, &content, frame, words);
        }
        a11y::label(panel, words);
        // Told before it shows, so the check of the window under a click point never takes it for one of Sylo's.
        SHOWN.store(i64::try_from(panel.windowNumber()).unwrap_or(0), Ordering::SeqCst);
        panel.orderFrontRegardless();
    });
}

fn build(main: MainThreadMarker) -> Option<Retained<NSPanel>> {
    let style = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
    let empty = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
    // SAFETY: NSPanel's designated initializer, with a rectangle, a style mask, NSBackingStoreBuffered and NO, as AppKit declares it.
    let panel: Retained<NSPanel> = unsafe { msg_send![main.alloc::<NSPanel>(), initWithContentRect: empty, styleMask: style, backing: BUFFERED, defer: false] };
    // SAFETY: PANEL holds the panel for the app's life, so AppKit must not release it on closing as well.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    // Every click goes through it to the window beneath, and no capture of the screen shows it.
    panel.setIgnoresMouseEvents(true);
    panel.setSharingType(NSWindowSharingType::None);
    panel.setLevel(NSFloatingWindowLevel);
    panel.setHidesOnDeactivate(false);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    let content = NSView::initWithFrame(main.alloc(), empty);
    content.setWantsLayer(true);
    panel.setContentView(Some(&content));
    Some(panel)
}

// The border on the panel's own view, and the pill as its one subview, made again for each window's size.
fn fill(main: MainThreadMarker, content: &NSView, frame: Frame, words: &str) {
    for old in content.subviews().iter() {
        old.removeFromSuperview();
    }
    if let Some(layer) = layer_of(content) {
        let accent = NSColor::controlAccentColor();
        // SAFETY: -[NSColor CGColor] gives a CGColor the colour keeps; -[CALayer setBorderColor:] retains it, and the other two take a
        // CGFloat. All three are CALayer's and NSColor's own, called on the main thread.
        unsafe {
            let colour: *const CgColor = msg_send![&accent, CGColor];
            let _: () = msg_send![&layer, setBorderColor: colour];
            let _: () = msg_send![&layer, setBorderWidth: BORDER];
            let _: () = msg_send![&layer, setCornerRadius: CORNER];
        }
    }
    let Some(label) = label(words) else { return };
    // SAFETY: -[NSControl sizeToFit], which the label is, takes nothing and gives nothing.
    let _: () = unsafe { msg_send![&label, sizeToFit] };
    let text = label.frame().size;
    let width = (text.width + 2.0 * PILL_PADDING).min(frame.width - 2.0 * BORDER).max(0.0);
    let pill = NSView::initWithFrame(
        main.alloc(),
        NSRect::new(NSPoint::new((frame.width - width) / 2.0, frame.height - PILL_FROM_TOP - PILL_HEIGHT), NSSize::new(width, PILL_HEIGHT)),
    );
    pill.setWantsLayer(true);
    if let Some(layer) = layer_of(&pill) {
        let shade = NSColor::colorWithWhite_alpha(0.0, 0.72);
        // SAFETY: as above, for the pill's background and its rounded ends.
        unsafe {
            let colour: *const CgColor = msg_send![&shade, CGColor];
            let _: () = msg_send![&layer, setBackgroundColor: colour];
            let _: () = msg_send![&layer, setCornerRadius: PILL_HEIGHT / 2.0];
        }
    }
    label.setFrame(NSRect::new(NSPoint::new((width - text.width) / 2.0, (PILL_HEIGHT - text.height) / 2.0), text));
    pill.addSubview(&label);
    content.addSubview(&pill);
}

pub(super) fn layer_of(view: &NSView) -> Option<Retained<AnyObject>> {
    // SAFETY: -[NSView layer] takes nothing and gives the view's layer, or nil before it wants one.
    unsafe { msg_send![view, layer] }
}

// A label of the system's own kind, in white on the pill.
fn label(words: &str) -> Option<Retained<NSView>> {
    let fields = AnyClass::get(c"NSTextField")?;
    let fonts = AnyClass::get(c"NSFont")?;
    let text = NSString::from_str(words);
    // SAFETY: +[NSTextField labelWithString:] gives a text field, an NSView, which is what it is cast to; -[NSControl setFont:] and
    // -[NSTextField setTextColor:] take a font and a colour; +[NSFont systemFontOfSize:] takes a CGFloat. All on the main thread.
    unsafe {
        let field: Option<Retained<AnyObject>> = msg_send![fields, labelWithString: &*text];
        let field = Retained::cast_unchecked::<NSView>(field?);
        let font: Option<Retained<AnyObject>> = msg_send![fonts, systemFontOfSize: 12.0_f64];
        if let Some(font) = font {
            let _: () = msg_send![&field, setFont: &*font];
        }
        let _: () = msg_send![&field, setTextColor: &*NSColor::whiteColor()];
        Some(field)
    }
}

#[cfg(test)]
mod tests {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::sel;
    use objc2_app_kit::NSWindowStyleMask;
    use objc2_foundation::NSRect;

    use super::{CgColor, number};

    #[test]
    fn no_capture_shows_it_and_every_click_goes_through() {
        let source = include_str!("overlay.rs");
        let code = source.split("#[cfg(test)]").next().expect("the module's code");
        assert!(code.contains("setSharingType(NSWindowSharingType::None)"), "excluded from capture");
        assert!(code.contains("setIgnoresMouseEvents(true)"), "click-through");
        assert!(!code.contains("makeKeyWindow") && !code.contains("canBecomeKeyWindow"), "it never takes the keyboard");
        assert_eq!(number(), None, "not showing until an op shows it");
    }

    #[test]
    fn messages_sent_by_hand_are_as_appkit_declares_them() {
        let class = |name| AnyClass::get(name).expect("an AppKit class");
        let init = sel!(initWithContentRect:styleMask:backing:defer:);
        class(c"NSPanel").verify_sel::<(NSRect, NSWindowStyleMask, usize, Bool), *mut AnyObject>(init).expect("NSPanel's initializer");
        class(c"NSColor").verify_sel::<(), *const CgColor>(sel!(CGColor)).expect("-[NSColor CGColor]");
        class(c"NSView").verify_sel::<(), *mut AnyObject>(sel!(layer)).expect("-[NSView layer]");
        class(c"NSTextField").metaclass().verify_sel::<(*mut AnyObject,), *mut AnyObject>(sel!(labelWithString:)).expect("labelWithString:");
        class(c"NSTextField").verify_sel::<(*mut AnyObject,), ()>(sel!(setTextColor:)).expect("setTextColor:");
        class(c"NSTextField").verify_sel::<(), ()>(sel!(sizeToFit)).expect("sizeToFit");
        class(c"CALayer").verify_sel::<(*const CgColor,), ()>(sel!(setBorderColor:)).expect("setBorderColor:");
        class(c"CALayer").verify_sel::<(*const CgColor,), ()>(sel!(setBackgroundColor:)).expect("setBackgroundColor:");
        for selector in [sel!(setBorderWidth:), sel!(setCornerRadius:)] {
            class(c"CALayer").verify_sel::<(f64,), ()>(selector).expect("a CALayer length");
        }
        class(c"NSFont").metaclass().verify_sel::<(f64,), *mut AnyObject>(sel!(systemFontOfSize:)).expect("systemFontOfSize:");
    }
}
