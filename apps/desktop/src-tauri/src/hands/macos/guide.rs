//! The guide over System Settings (mac-hands.md "The guide"): after the page opens one of the three panes whose switch lives in a list of
//! apps, a card floats under System Settings' window and, when Sylo's switch can be found, a ring, a label and an arrow point at it. Its
//! words and every decision about where things go are `hands::guide` (pure, tested everywhere); this draws them.
//!
//! The guide only points. It never presses a switch, types, or reads anything of System Settings but where Sylo's switch is and whether it
//! is on (`ax::snapshot`, read-only). Both panels are excluded from capture (`sharingType` none), never take the keyboard, join every
//! Space, and show only while System Settings is the window the person is looking at. The card carries Sylo's own icon, which drags only
//! Sylo.app's file into System Settings' list, where macOS adds it already switched on. Events the host posted itself never reach the card.
//!
//! A thread reads the Mac twice a second and tells the main thread what to draw; the panels are only ever touched there. It ends when the
//! permission is on (the card shows it for a moment, and Sylo's window comes forward), when the person closes the card or System Settings,
//! when a newer guide starts, or after a quarter of an hour.

#![allow(unsafe_code)]

use std::cell::RefCell;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSButton, NSColor, NSControl, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent, NSFloatingWindowLevel,
    NSFont, NSImage, NSImageScaling, NSImageView, NSPanel, NSResponder, NSScreen, NSTextField, NSView, NSVisualEffectBlendingMode, NSVisualEffectMaterial,
    NSVisualEffectState, NSVisualEffectView, NSWindow, NSWindowCollectionBehavior, NSWindowSharingType, NSWindowStyleMask,
};
use objc2_foundation::{NSArray, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, NSURL};
use tauri::{AppHandle, Manager};

use super::super::commands::Status;
use super::super::guide::{self, Kind, Seen, Stage};
use super::super::input::appkit_frame;
use super::super::outline::Frame;
use super::monitor::posted_by_the_host;
use super::overlay::{CgColor, layer_of};
use super::{apps, ax, tcc, windows};

/// System Settings' bundle id.
const SETTINGS: &str = "com.apple.systempreferences";
/// How often the guide reads the Mac, how long it waits for System Settings' window to appear, how long without it ends the guide, how
/// long the card shows an answer, and the longest a guide lasts.
const TICK: Duration = Duration::from_millis(350);
const APPEAR: Duration = Duration::from_secs(20);
const GONE: Duration = Duration::from_secs(3);
const DONE_SHOWN: Duration = Duration::from_millis(3000);
const LIMIT: Duration = Duration::from_secs(15 * 60);
/// How long a switch found a moment ago stays the one pointed at when System Settings can't be read just now: a sheet macOS raises (Quit &
/// Reopen) holds the window while the person answers it.
const HOLD: Duration = Duration::from_secs(20);
// AppKit's NSBackingStoreBuffered.
const BUFFERED: usize = 2;
const ICON: f64 = 52.0;
const EDGE: f64 = 16.0;
const CARD_RADIUS: f64 = 16.0;

/// The number of the guide that is running: a thread whose number isn't this has been replaced, and ends without touching the panels.
static RUN: AtomicU64 = AtomicU64::new(0);

fn current(run: u64) -> bool {
    RUN.load(Ordering::SeqCst) == run
}

thread_local! {
    // The panels and what is in them, made on first use and kept on the main thread for the app's life.
    static PARTS: RefCell<Option<Parts>> = const { RefCell::new(None) };
}

struct Parts {
    card: Retained<GuidePanel>,
    icon: Retained<DragIcon>,
    tick: Retained<NSImageView>,
    title: Retained<NSTextField>,
    line: Retained<NSTextField>,
    button: Retained<NSButton>,
    close: Retained<NSButton>,
    pointer: Retained<NSPanel>,
    ring: Retained<NSView>,
    pill: Retained<NSView>,
    said: Retained<NSTextField>,
    arrow: Retained<NSImageView>,
    // The buttons' target, which they hold only weakly.
    _target: Retained<Target>,
}

/// What the main thread draws.
struct View {
    window: Frame,
    switch: Option<Frame>,
    stage: Stage,
    card: guide::Card,
}

/// Starts the guide for `kind` over System Settings, in place of any guide already running. The pane has just been asked to open.
pub fn show(handle: &AppHandle, kind: Kind, home: Option<String>) {
    let run = RUN.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = handle.clone();
    thread::spawn(move || watch(&handle, kind, home.as_deref(), run));
}

// What System Settings' list calls Sylo: the app's folder name without `.app`, and its product name.
fn names() -> Vec<String> {
    let mut names = Vec::new();
    if let Some(stem) = super::bundle().as_deref().and_then(|bundle| bundle.file_stem()).and_then(|stem| stem.to_str()) {
        names.push(String::from(stem));
    }
    // Only a program that isn't running from a bundle goes by the product's name; a build named otherwise never answers to the release's row.
    if names.is_empty() {
        names.push(String::from("Sylo"));
    }
    names
}

// Whether the person's first language is English: System Settings' titles are matched by their English words.
fn english() -> bool {
    let out = Command::new("/usr/bin/defaults").args(["read", "-g", "AppleLanguages"]).stdin(Stdio::null()).stderr(Stdio::null()).output();
    let text = out.ok().and_then(|out| String::from_utf8(out.stdout).ok()).unwrap_or_default();
    // The list reads `( "en-US", "fr-FR" )`, one per line: the first is the one the person's Mac speaks.
    text.lines()
        .map(|line| line.trim().trim_matches(|c| c == '"' || c == ','))
        .find(|line| !line.is_empty() && *line != "(" && *line != ")")
        .is_some_and(|first| first.starts_with("en"))
}

fn granted(kind: Kind, home: Option<&str>) -> bool {
    let all = tcc::permissions(home);
    let status = match kind {
        Kind::Accessibility => all.accessibility,
        Kind::ScreenRecording => all.screen_recording,
        Kind::FullDiskAccess => all.full_disk_access,
    };
    status == Status::Granted
}

fn watch(handle: &AppHandle, kind: Kind, home: Option<&str>, run: u64) {
    let names = names();
    let wanted: Vec<&str> = names.iter().map(String::as_str).collect();
    let app = names.first().cloned().unwrap_or_else(|| String::from("Sylo"));
    let english = english();
    let began = Instant::now();
    let mut gone_since: Option<Instant> = None;
    let mut seen_window = false;
    let mut done_since: Option<Instant> = None;
    let mut last: Option<(guide::Found, Instant)> = None;
    while current(run) && began.elapsed() < LIMIT {
        thread::sleep(TICK);
        let pid = apps::pid(SETTINGS);
        let Some((pid, window)) = pid.and_then(|pid| windows::frame_of(pid).map(|window| (pid, window))) else {
            hide_for(handle, run);
            if seen_window {
                if gone_since.get_or_insert_with(Instant::now).elapsed() >= GONE {
                    break;
                }
            } else if began.elapsed() >= APPEAR {
                break;
            }
            continue;
        };
        seen_window = true;
        gone_since = None;
        // Only while System Settings is what the person is looking at.
        if windows::front_pid() != Some(i64::from(pid)) {
            hide_for(handle, run);
            continue;
        }
        let allowed = granted(kind, home);
        // Accessibility reads as granted at once, so there is nothing to look for in the list. For the other two the row is what the
        // person just set, and the system says so only after Sylo starts again.
        let finished = allowed && !kind.needs_reopen();
        // What the list said this time: `None` for a list that couldn't be read (held below), `Some` once it was, whether or not Sylo's row is
        // in it. A list read without Sylo's row is the row gone (removed, or another pane): the old switch's place is never kept.
        // Panes are told apart by their English titles, so in another language the list is not read: the card offers the drag alone.
        let snap = if finished || !english { None } else { ax::snapshot(pid) };
        // Read, and the person is on another page of System Settings: nothing to say until they come back.
        if snap.as_ref().is_some_and(|snap| !guide::on_pane(snap, kind)) {
            last = None;
            hide_for(handle, run);
            continue;
        }
        let listed = snap.map(|snap| guide::find_switch(&guide::pane_of(&snap, kind), &wanted));
        let read = listed.flatten();
        match listed {
            Some(Some(read)) => last = Some((read, Instant::now())),
            Some(None) => last = None,
            None if finished => last = None,
            None => {}
        }
        // Only a switch that was still to be turned on is held: one read as on is never taken for the row of a list it has left.
        let found = read.or_else(|| last.filter(|(held, at)| held.on != Some(true) && at.elapsed() < HOLD).map(|(held, _)| held));
        let seen = Seen { granted: allowed, switch: found.map(|found| found.frame), on: found.and_then(|found| found.on) };
        let stage = guide::stage(kind, &seen);
        if !current(run) {
            return;
        }
        draw(handle, run, View { window, switch: seen.switch, stage, card: guide::card(kind, stage, &app) });
        if stage == Stage::Done {
            if done_since.get_or_insert_with(Instant::now).elapsed() >= DONE_SHOWN {
                hide(handle);
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.set_focus();
                }
                break;
            }
        } else {
            done_since = None;
        }
    }
    if current(run) {
        hide(handle);
    }
}

// Drawn on the main thread, where the close mark also runs, so a guide closed after this was queued is never drawn again.
fn draw(handle: &AppHandle, run: u64, view: View) {
    let again = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        if current(run)
            && let Some(main) = MainThreadMarker::new()
        {
            apply(main, &again, &view);
        }
    });
}

/// Ends the guide that is running, if any, and takes its panels away.
pub fn end(handle: &AppHandle) {
    RUN.fetch_add(1, Ordering::SeqCst);
    hide(handle);
}

// A guide that was replaced never takes the next one's panels away.
fn hide_for(handle: &AppHandle, run: u64) {
    if current(run) {
        hide(handle);
    }
}

fn hide(handle: &AppHandle) {
    let _ = handle.run_on_main_thread(hide_panels);
}

fn hide_panels() {
    PARTS.with(|parts| {
        if let Some(parts) = parts.borrow().as_ref() {
            parts.card.orderOut(None);
            parts.pointer.orderOut(None);
        }
    });
}

// ---- drawing --------------------------------------------------------------------------------------------------------------------------

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

fn ns(frame: Frame) -> NSRect {
    rect(frame.x, frame.y, frame.width, frame.height)
}

// A frame from the top left of a larger one, as AppKit places a subview: from its bottom left.
fn inside(frame: Frame, within: f64) -> NSRect {
    rect(frame.x, within - frame.y - frame.height, frame.width, frame.height)
}

fn apply(main: MainThreadMarker, handle: &AppHandle, view: &View) {
    let screens = NSScreen::screens(main);
    let Some(primary) = screens.iter().next() else { return };
    let height = primary.frame().size.height;
    // Each screen's usable area, from the top left of the main display as accessibility and the window server count.
    let visible: Vec<Frame> = screens
        .iter()
        .map(|screen| {
            let area = screen.visibleFrame();
            Frame { x: area.origin.x, y: height - area.origin.y - area.size.height, width: area.size.width, height: area.size.height }
        })
        .collect();
    let Some(screen) = guide::screen_of(view.window, &visible).and_then(|index| visible.get(index).copied()) else {
        hide_panels();
        return;
    };
    let placed = guide::place(view.window, screen, view.switch.filter(|_| view.stage == Stage::Point));
    if PARTS.with(|parts| parts.borrow().is_none()) {
        let Some(made) = build(main, handle) else { return };
        PARTS.with(|parts| parts.replace(Some(made)));
    }
    PARTS.with(|parts| {
        let parts = parts.borrow();
        let Some(parts) = parts.as_ref() else { return };
        fill_card(parts, view, placed.card.width);
        parts.card.setFrame_display(ns(appkit_frame(placed.card, height)), true);
        // The shadow follows the rounded edge, not the panel's square.
        parts.card.invalidateShadow();
        parts.card.orderFrontRegardless();
        match placed.pointer {
            Some(pointer) => {
                parts.ring.setFrame(inside(pointer.ring, pointer.frame.height));
                parts.pill.setFrame(inside(pointer.label, pointer.frame.height));
                parts.arrow.setFrame(inside(pointer.arrow, pointer.frame.height));
                parts.said.setStringValue(&NSString::from_str(&guide::arrow_label()));
                let pill = pointer.label;
                // SAFETY: -[NSControl sizeToFit], which the label is, takes nothing and gives nothing.
                let _: () = unsafe { msg_send![&*parts.said, sizeToFit] };
                let size = parts.said.frame().size;
                parts.said.setFrame(rect(
                    ((pill.width - size.width) / 2.0).max(0.0),
                    ((pill.height - size.height) / 2.0).max(0.0),
                    size.width.min(pill.width),
                    size.height.min(pill.height),
                ));
                parts.pointer.setFrame_display(ns(appkit_frame(pointer.frame, height)), true);
                parts.pointer.orderFrontRegardless();
            }
            None => parts.pointer.orderOut(None),
        }
    });
}

fn fill_card(parts: &Parts, view: &View, width: f64) {
    let card = &view.card;
    parts.title.setStringValue(&NSString::from_str(&card.title));
    parts.line.setStringValue(&NSString::from_str(&card.line));
    parts.icon.setHidden(!card.drag);
    parts.tick.setHidden(!card.tick);
    parts.button.setHidden(card.button.is_none());
    if let Some(label) = &card.button {
        parts.button.setTitle(&NSString::from_str(label));
    }
    let reach = width - 2.0 * EDGE - ICON - 12.0;
    let beside = if card.button.is_some() { 132.0 } else { 28.0 };
    parts.title.setFrame(rect(EDGE + ICON + 12.0, 46.0, reach - 28.0, 20.0));
    parts.line.setFrame(rect(EDGE + ICON + 12.0, 12.0, reach - beside, 32.0));
    parts.button.setFrame(rect(width - EDGE - 120.0, 26.0, 120.0, 28.0));
    parts.close.setFrame(rect(width - EDGE - 14.0, 84.0 - 12.0 - 14.0, 14.0, 14.0));
}

fn build(main: MainThreadMarker, handle: &AppHandle) -> Option<Parts> {
    let accent = NSColor::controlAccentColor();

    // ---- the card
    let style = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
    let card: Retained<GuidePanel> = {
        let this = main.alloc::<GuidePanel>().set_ivars(());
        // SAFETY: NSPanel's designated initializer, with a rectangle, a style mask, NSBackingStoreBuffered and NO, as AppKit declares it.
        unsafe { msg_send![super(this), initWithContentRect: rect(0.0, 0.0, guide::CARD.0, guide::CARD.1), styleMask: style, backing: BUFFERED, defer: false] }
    };
    // SAFETY: PARTS holds the panel for the app's life, so AppKit must not release it on closing as well.
    unsafe { card.setReleasedWhenClosed(false) };
    quiet(&card);
    card.setHasShadow(true);
    let backdrop = NSVisualEffectView::initWithFrame(main.alloc(), rect(0.0, 0.0, guide::CARD.0, guide::CARD.1));
    backdrop.setMaterial(NSVisualEffectMaterial::Popover);
    backdrop.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    backdrop.setState(NSVisualEffectState::Active);
    backdrop.setWantsLayer(true);
    round(&backdrop, CARD_RADIUS);
    card.setContentView(Some(&backdrop));

    let target: Retained<Target> = {
        let this = main.alloc::<Target>().set_ivars(Controls { handle: handle.clone() });
        // SAFETY: NSObject's init, which takes nothing and gives the object.
        unsafe { msg_send![super(this), init] }
    };
    let pressed: &AnyObject = &target;

    let icon: Retained<DragIcon> = {
        let this = main.alloc::<DragIcon>().set_ivars(());
        // SAFETY: NSImageView's designated initializer, with a frame, as AppKit declares it.
        unsafe { msg_send![super(this), initWithFrame: rect(EDGE, 16.0, ICON, ICON)] }
    };
    icon.setImage(NSApplicationIcon::of(main).as_deref());
    icon.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);

    let tick = NSImageView::initWithFrame(main.alloc(), rect(EDGE, 16.0, ICON, ICON));
    tick.setImage(symbol("checkmark.circle.fill").as_deref());
    tick.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
    tick.setContentTintColor(Some(&NSColor::systemGreenColor()));
    tick.setHidden(true);

    let title = NSTextField::labelWithString(&NSString::from_str(""), main);
    title.setFont(Some(&NSFont::boldSystemFontOfSize(15.0)));
    let line = NSTextField::wrappingLabelWithString(&NSString::from_str(""), main);
    line.setFont(Some(&NSFont::systemFontOfSize(12.0)));
    line.setTextColor(Some(&NSColor::secondaryLabelColor()));

    // SAFETY: a push button whose target is this module's own, its selector one the class defines taking the sender, and `Parts` keeps the
    // target for as long as the panel.
    let button = unsafe { NSButton::buttonWithTitle_target_action(&NSString::from_str(""), Some(pressed), Some(sel!(reopen:)), main) };
    button.setHidden(true);
    let close_label = NSString::from_str(&guide::close_label());
    // SAFETY: as above, with the symbol for a close mark and the selector `close:`.
    let close =
        unsafe { NSButton::buttonWithImage_target_action(&*symbol_described("xmark.circle.fill", &close_label)?, Some(pressed), Some(sel!(close:)), main) };
    close.setBordered(false);
    close.setContentTintColor(Some(&NSColor::tertiaryLabelColor()));
    close.setToolTip(Some(&close_label));

    for subview in [&*icon as &NSView, &tick, &title, &line, &button, &close] {
        backdrop.addSubview(subview);
    }

    // ---- the pointer
    let pointer: Retained<NSPanel> = {
        let empty = rect(0.0, 0.0, 1.0, 1.0);
        // SAFETY: NSPanel's designated initializer, as above.
        unsafe { msg_send![main.alloc::<NSPanel>(), initWithContentRect: empty, styleMask: style, backing: BUFFERED, defer: false] }
    };
    // SAFETY: as above.
    unsafe { pointer.setReleasedWhenClosed(false) };
    quiet(&pointer);
    pointer.setHasShadow(false);
    // Every click goes through the pointer to System Settings beneath.
    pointer.setIgnoresMouseEvents(true);
    let content = NSView::initWithFrame(main.alloc(), rect(0.0, 0.0, 1.0, 1.0));
    pointer.setContentView(Some(&content));
    let ring = NSView::initWithFrame(main.alloc(), rect(0.0, 0.0, 1.0, 1.0));
    ring.setWantsLayer(true);
    paint(&ring, Some((&accent.colorWithAlphaComponent(0.10), 0.0)), Some((&accent, 3.0)), 12.0);
    let pill = NSView::initWithFrame(main.alloc(), rect(0.0, 0.0, 1.0, 1.0));
    pill.setWantsLayer(true);
    paint(&pill, Some((&accent, 0.0)), None, guide::LABEL.1 / 2.0);
    let said = NSTextField::labelWithString(&NSString::from_str(""), main);
    said.setFont(Some(&NSFont::boldSystemFontOfSize(13.0)));
    said.setTextColor(Some(&NSColor::whiteColor()));
    pill.addSubview(&said);
    let arrow = NSImageView::initWithFrame(main.alloc(), rect(0.0, 0.0, 1.0, 1.0));
    arrow.setImage(symbol("arrow.right").as_deref());
    arrow.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
    arrow.setContentTintColor(Some(&accent));
    for subview in [&*ring, &*pill, &**arrow as &NSView] {
        content.addSubview(subview);
    }

    Some(Parts { card, icon, tick, title, line, button, close, pointer, ring, pill, said, arrow, _target: target })
}

// What both panels share: no capture of the screen shows them, they never take the keyboard, they float over System Settings, and they
// follow the person to any Space.
fn quiet(panel: &NSPanel) {
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setSharingType(NSWindowSharingType::None);
    panel.setLevel(NSFloatingWindowLevel);
    panel.setHidesOnDeactivate(false);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
}

fn symbol(name: &str) -> Option<Retained<NSImage>> {
    NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None)
}

fn symbol_described(name: &str, description: &NSString) -> Option<Retained<NSImage>> {
    NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), Some(description))
}

// Sylo's own icon, which the card carries.
struct NSApplicationIcon;

impl NSApplicationIcon {
    fn of(main: MainThreadMarker) -> Option<Retained<NSImage>> {
        objc2_app_kit::NSApplication::sharedApplication(main).applicationIconImage()
    }
}

fn round(view: &NSView, radius: f64) {
    if let Some(layer) = layer_of(view) {
        // SAFETY: -[CALayer setCornerRadius:] and -[CALayer setMasksToBounds:] take a CGFloat and a BOOL and give nothing.
        unsafe {
            let _: () = msg_send![&layer, setCornerRadius: radius];
            let _: () = msg_send![&layer, setMasksToBounds: true];
        }
    }
}

// A view's fill and border in the colours given, with a rounded edge.
fn paint(view: &NSView, fill: Option<(&NSColor, f64)>, border: Option<(&NSColor, f64)>, radius: f64) {
    let Some(layer) = layer_of(view) else { return };
    // SAFETY: -[NSColor CGColor] gives a CGColor the colour keeps; -[CALayer setBackgroundColor:] and -[CALayer setBorderColor:] retain it,
    // and the other two take a CGFloat. All are NSColor's and CALayer's own, called on the main thread.
    unsafe {
        if let Some((colour, _)) = fill {
            let colour: *const CgColor = msg_send![colour, CGColor];
            let _: () = msg_send![&layer, setBackgroundColor: colour];
        }
        if let Some((colour, width)) = border {
            let colour: *const CgColor = msg_send![colour, CGColor];
            let _: () = msg_send![&layer, setBorderColor: colour];
            let _: () = msg_send![&layer, setBorderWidth: width];
        }
        let _: () = msg_send![&layer, setCornerRadius: radius];
    }
}

// ---- the classes ----------------------------------------------------------------------------------------------------------------------

struct Controls {
    handle: AppHandle,
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, the class is used on the main thread alone, and it has no Drop of its own.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloGuideTarget"]
    #[ivars = Controls]
    struct Target;

    impl Target {
        // The card's close button: the guide ends.
        #[unsafe(method(close:))]
        fn close(&self, _sender: Option<&AnyObject>) {
            RUN.fetch_add(1, Ordering::SeqCst);
            hide_panels();
        }

        // The card's Reopen button, once Screen Recording or Full Disk Access is on: Sylo starts again, which is when either applies.
        #[unsafe(method(reopen:))]
        fn reopen(&self, _sender: Option<&AnyObject>) {
            // Sylo exits when it starts again; when it can't (not run from its app), the card stays and the guide goes on.
            if super::relaunch(&self.ivars().handle) {
                RUN.fetch_add(1, Ordering::SeqCst);
                hide_panels();
            }
        }
    }
);

define_class!(
    // SAFETY: NSPanel may be subclassed. The one override keeps its contract: every event it doesn't drop goes on to NSPanel's own sendEvent:
    // unchanged. The class is used on the main thread alone, and it has no Drop of its own.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloGuidePanel"]
    struct GuidePanel;

    impl GuidePanel {
        // An event the host itself posted never reaches the card: only the person presses its buttons or drags its icon.
        #[unsafe(method(sendEvent:))]
        fn send_event(&self, event: &NSEvent) {
            if posted_by_the_host(event) {
                return;
            }
            // SAFETY: NSPanel's own sendEvent:, with the event AppKit gave this panel.
            unsafe { msg_send![super(self), sendEvent: event] }
        }
    }
);

define_class!(
    // SAFETY: NSImageView may be subclassed. The overrides only decide whether a first click counts and what a press does; the class is used
    // on the main thread alone, and it has no Drop of its own.
    #[unsafe(super(NSImageView, NSControl, NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloGuideIcon"]
    struct DragIcon;

    impl DragIcon {
        // A press on the icon starts a drag of Sylo.app's file, and nothing else.
        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if posted_by_the_host(event) {
                return;
            }
            let Some(bundle) = super::bundle().and_then(|bundle| bundle.to_str().map(String::from)) else { return };
            let url = NSURL::fileURLWithPath(&NSString::from_str(&bundle));
            let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), ProtocolObject::from_ref(&*url));
            // SAFETY: the dragging frame is the icon's own bounds and its contents the icon's image, an NSImage.
            unsafe { item.setDraggingFrame_contents(self.bounds(), self.image().as_deref().map(|image| &***image)) };
            let items = NSArray::from_retained_slice(&[item]);
            let _ = self.beginDraggingSessionWithItems_event_source(&items, event, ProtocolObject::from_ref(self));
        }

        // The first click on the card counts, though System Settings is the app in front.
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }
    }

    unsafe impl NSObjectProtocol for DragIcon {}

    unsafe impl NSDraggingSource for DragIcon {
        // A copy: the file stays where it is, and System Settings adds the app to its list.
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn source_operation_mask(&self, _session: &NSDraggingSession, _context: NSDraggingContext) -> NSDragOperation {
            NSDragOperation::Copy
        }
    }
);

#[cfg(test)]
mod tests {
    use objc2::ClassType;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::sel;

    use super::{DragIcon, GuidePanel, Target};

    #[test]
    fn nothing_is_pressed_and_nothing_is_captured() {
        let source = include_str!("guide.rs");
        let code = source.split("#[cfg(test)]").next().expect("the module's code");
        assert!(code.contains("setSharingType(NSWindowSharingType::None)"), "excluded from capture");
        assert!(code.contains("setIgnoresMouseEvents(true)"), "the pointer lets every click through");
        assert!(!code.contains("makeKeyWindow") && !code.contains("canBecomeKeyWindow"), "it never takes the keyboard");
        assert!(code.matches("posted_by_the_host(event)").count() >= 2, "the host's own events reach neither the card nor its icon");
        // System Settings is only read: no press, no set, no typing, in what the guide calls.
        for word in [".press(", ".insert(", ".set_flag(", ".focus("] {
            assert!(!code.contains(word), "the guide never uses {word}");
        }
    }

    #[test]
    fn the_classes_are_what_appkit_expects() {
        let class = |name| AnyClass::get(name).expect("an AppKit class");
        assert_eq!(GuidePanel::class().superclass(), Some(class(c"NSPanel")));
        assert_eq!(DragIcon::class().superclass(), Some(class(c"NSImageView")));
        for selector in [sel!(close:), sel!(reopen:)] {
            Target::class().verify_sel::<(*mut AnyObject,), ()>(selector).expect("the buttons' target");
        }
    }
}
