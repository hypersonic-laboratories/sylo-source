//! The Ask (rule 31): the host's own question about one call, in a panel of its own that floats over every app and every Space, whether or
//! not Sylo's window shows. It never stalls the app: the buttons tell what was pressed over a channel, and the single entry, on its own
//! thread, decides what that means. Its words come from `gate::AskSpec`, so from copy/en.json, the call's own arguments and the names the
//! system gives. Return reaches no button, Escape answers No, and the button that says yes has no key, never holds the keyboard's focus,
//! and takes a click only once the single entry arms it, a second after the panel showed.
//!
//! VoiceOver, Switch Control, Voice Control and Dwell Control press a button through accessibility (AXPress) or with clicks of their own, so
//! the yes button also takes that press, after the same second, but only while the person's settings say one is on (`a11y::assistive_running`;
//! `gate::Reached`); a press carries no poster and the settings are writable by a program of the same user, so a program holding Accessibility
//! can make it. Its own cell, which is what assistive apps press, and the button answer
//! every accessibility press themselves, and the button's action counts only a click it tracked from a mouse-down that was neither the host's
//! nor another program's: one whose source is the HID system, or one of the system's own assistive helpers that was already running when the
//! Ask showed, which click for the person who uses them (`monitor::refused_click`). Whatever else fires the button is refused. VoiceOver reads
//! the panel in its order (title, the picture of the window, the exact text, what raised the Ask, the task grant, the buttons) and is told the
//! Ask showed; while an assistive feature is on the panel also takes the keyboard as it shows, so their cursor lands on it, which still lets no key
//! reach yes.
//!
//! For a click, it shows the part of the window around where the click lands with a ring on the spot, when Screen Recording is granted: a
//! picture of that window alone, read into the panel and deleted before the panel shows, so it is never kept, logged or sent.
//!
//! Nothing but the person presses it: no capture shows it (its sharing type is none), it drops every event that carries the mark of the
//! host's own input, the host posts no input while it is open, and Sylo is a protected app, which no call can target.

#![allow(unsafe_code)]

use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, NSObject};
use objc2::{AllocAnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSActionCell, NSApplication, NSAutoresizingMaskOptions, NSBorderType, NSButton, NSButtonCell, NSCell, NSColor, NSControl, NSEvent, NSFloatingWindowLevel,
    NSImage, NSImageView, NSPanel, NSResponder, NSScreen, NSScrollView, NSTextView, NSView, NSWindow, NSWindowCollectionBehavior, NSWindowSharingType,
    NSWindowStyleMask, NSWindowTitleVisibility, NSWorkspace,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use tauri::AppHandle;

use super::super::exec::{Panel, Presses};
use super::super::gate::{self, AskSpec, Button, Buttons, Pressed, Reached};
use super::super::input::crop_around;
use super::super::outline::Frame;
use super::a11y;
use super::monitor::{posted_by_the_host, refuses_click};

const WIDTH: f64 = 440.0;
const EDGE: f64 = 20.0;
const ICON: f64 = 48.0;
const TITLE_HEIGHT: f64 = 48.0;
const DETAILS_HEIGHT: f64 = 140.0;
const RAISED_HEIGHT: f64 = 36.0;
const OFFER_HEIGHT: f64 = 20.0;
const CROP_HEIGHT: f64 = 170.0;
/// The part of the window around a click the Ask shows, in points, and the ring's radius.
const CROP_SIZE: (f64, f64) = (400.0, 170.0);
const RING: f64 = 18.0;
// AppKit's NSCompositingOperationSourceOver.
const SOURCE_OVER: usize = 2;
const BUTTON_HEIGHT: f64 = 32.0;
const GAP: f64 = 12.0;
// The room the panel's own title bar takes above its content, which runs under it.
const TITLE_BAR: f64 = 12.0;
// How far below the top of the screen the panel sits.
const FROM_TOP: f64 = 120.0;
// As tall as the text system lets a text view grow.
const TALLEST: f64 = 1.0e7;
// AppKit's NSAccessibilityPressAction.
const PRESS: &str = "AXPress";
// AppKit's NSBackingStoreBuffered, NSControlStateValueOn and NSScrollerStyleLegacy.
const BUFFERED: usize = 2;
const ON: isize = 1;
const LEGACY_SCROLLER: isize = 0;

static NEXT_ASK: AtomicU64 = AtomicU64::new(1);

thread_local! {
    // The open Ask. AppKit's objects stay on the main thread, so they wait here until the Ask ends.
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
    // Set while the yes button tracks a mouse-down that reached it: its action fires within that, on the mouse-up, and only then is a click.
    static CLICKING: Cell<bool> = const { Cell::new(false) };
    // The processes that ran one of the system's assistive helpers when the open Ask showed, whose posted clicks are the person's.
    static HELPERS: RefCell<Vec<i64>> = const { RefCell::new(Vec::new()) };
}

// Whether a click event is one the yes button refuses, against the helpers read when the Ask showed.
fn refuses(event: &NSEvent) -> bool {
    HELPERS.with(|helpers| refuses_click(event, &helpers.borrow(), a11y::assistive_running))
}

// Holds CLICKING set for as long as it lives, and clears it however the tracking ends.
struct Clicking;

impl Clicking {
    fn start() -> Self {
        CLICKING.set(true);
        Self
    }
}

impl Drop for Clicking {
    fn drop(&mut self) {
        CLICKING.set(false);
    }
}

struct Open {
    ask: u64,
    panel: Retained<AskPanel>,
    yes: Retained<YesButton>,
    // A button doesn't keep its target, so the target lives as long as the panel does.
    _target: Retained<Target>,
}

/// What the buttons' target needs: where presses go, when the panel showed, the task grant's box when the Ask offers one, and how to tell
/// whether an assistive feature is on at the moment of a press.
struct Answers {
    presses: Presses,
    shown: Instant,
    for_task: Option<Retained<NSButton>>,
    assistive: fn() -> bool,
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, the class is used on the main thread alone, and it has no Drop of its own.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloAskTarget"]
    #[ivars = Answers]
    struct Target;

    impl Target {
        // Only a click reaches this as a yes: the button and its cell answer an accessibility press themselves, and whatever else fires the
        // button isn't the person's.
        #[unsafe(method(yes:))]
        fn yes(&self, _sender: Option<&AnyObject>) {
            let now = NSApplication::sharedApplication(self.mtm()).currentEvent();
            self.answer(clicked(CLICKING.get(), now.as_deref()), true);
        }

        #[unsafe(method(no:))]
        fn no(&self, _sender: Option<&AnyObject>) {
            self.ivars().presses.press(Pressed::No);
        }

        #[unsafe(method(pause:))]
        fn pause(&self, _sender: Option<&AnyObject>) {
            self.ivars().presses.press(Pressed::Pause);
        }
    }
);

impl Target {
    // A yes that comes before the panel has been up for a second, or that reached the button in a way that doesn't count, isn't told at all,
    // as the single entry counts none. True when it was told.
    fn answer(&self, reached: Reached, enabled: bool) -> bool {
        let answers = self.ivars();
        let counts = takes(reached, enabled, answers.shown.elapsed());
        if counts {
            answers.presses.press(Pressed::Yes { for_task: answers.for_task.as_deref().is_some_and(ticked) });
        }
        counts
    }

    // An accessibility press of the yes button: it counts only while the person's settings say an assistive feature is on, read at this moment.
    fn pressed_through_accessibility(&self, enabled: bool) -> bool {
        self.answer(Reached::Accessibility { assistive: (self.ivars().assistive)() }, enabled)
    }
}

/// Whether the yes button takes a press that reached it this way, while it is enabled or not, this long after the panel showed: armed means
/// both enabled (the single entry armed it) and a second up, by the panel's own clock too.
fn takes(reached: Reached, enabled: bool, shown_for: Duration) -> bool {
    reached.counts(enabled && super::counts(shown_for))
}

/// How the yes button's action was reached: a click while the button tracked a mouse-down, unless the event in hand is the host's own or
/// another program's (anything but the HID system's, or one of the system's own assistive helpers that was already running when the Ask showed), and otherwise something that isn't the person's.
fn clicked(clicking: bool, event: Option<&NSEvent>) -> Reached {
    if clicking { Reached::Click { posted: event.is_some_and(refuses) } } else { Reached::Other }
}

/// An accessibility press made of an element with this target and enabled state: told to the Ask's target, which decides. Refused when the
/// element's target isn't the Ask's.
fn accessibility_press(target: Option<Retained<AnyObject>>, enabled: bool) -> bool {
    target.as_deref().and_then(AnyObject::downcast_ref::<Target>).is_some_and(|target| target.pressed_through_accessibility(enabled))
}

fn is_press(action: &NSString) -> bool {
    action.to_string() == PRESS
}

define_class!(
    // SAFETY: NSButton may be subclassed. `cellClass` gives a subclass of NSButtonCell, which is what NSButton expects of it; `mouseDown:`
    // hands every event it doesn't drop to NSButton's own unchanged; the accessibility presses either press or refuse, which the protocol lets
    // an element do, and every other accessibility action goes on to NSButton's own. The class is used on the main thread alone, and it has
    // no Drop of its own.
    #[unsafe(super(NSButton, NSControl, NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloAskYesButton"]
    struct YesButton;

    impl YesButton {
        #[unsafe(method(cellClass))]
        fn cell_class() -> &'static AnyClass {
            YesCell::class()
        }

        // A mouse-down the host or another program posted never starts a click (the system's own assistive helpers, already running when the Ask showed, excepted); the person's is tracked as NSButton tracks it, and its action is a click.
        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if refuses(event) {
                return;
            }
            let _clicking = Clicking::start();
            // SAFETY: NSButton's own mouseDown:, with the event AppKit gave this button.
            unsafe { msg_send![super(self), mouseDown: event] }
        }

        #[unsafe(method(accessibilityPerformPress))]
        fn accessibility_perform_press(&self) -> bool {
            accessibility_press(control_target(self), self.isEnabled())
        }

        #[unsafe(method(accessibilityPerformAction:))]
        fn accessibility_perform_action(&self, action: &NSString) {
            if is_press(action) {
                accessibility_press(control_target(self), self.isEnabled());
            } else {
                // SAFETY: NSButton's own accessibilityPerformAction:, with the action's name it was given.
                unsafe { msg_send![super(self), accessibilityPerformAction: action] }
            }
        }
    }
);

define_class!(
    // SAFETY: NSButtonCell may be subclassed. The accessibility presses either press or refuse, which the protocol lets an element do, and
    // every other accessibility action goes on to NSButtonCell's own. The class is used on the main thread alone, and it has no Drop of its
    // own.
    #[unsafe(super(NSButtonCell, NSActionCell, NSCell, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloAskYesCell"]
    struct YesCell;

    impl YesCell {
        // The cell is the element VoiceOver and Switch Control see and press, so their press of the yes button comes here.
        #[unsafe(method(accessibilityPerformPress))]
        fn accessibility_perform_press(&self) -> bool {
            accessibility_press(cell_target(self), self.isEnabled())
        }

        #[unsafe(method(accessibilityPerformAction:))]
        fn accessibility_perform_action(&self, action: &NSString) {
            if is_press(action) {
                accessibility_press(cell_target(self), self.isEnabled());
            } else {
                // SAFETY: NSButtonCell's own accessibilityPerformAction:, with the action's name it was given.
                unsafe { msg_send![super(self), accessibilityPerformAction: action] }
            }
        }
    }
);

fn control_target(control: &NSControl) -> Option<Retained<AnyObject>> {
    // SAFETY: -[NSControl target] takes nothing and gives the control's target, or nil.
    unsafe { msg_send![control, target] }
}

fn cell_target(cell: &NSActionCell) -> Option<Retained<AnyObject>> {
    // SAFETY: -[NSActionCell target] takes nothing and gives the cell's target, which is its button's, or nil.
    unsafe { msg_send![cell, target] }
}

define_class!(
    // SAFETY: NSPanel may be subclassed. The two overrides keep its contract: every event it doesn't drop goes on to NSPanel's own
    // sendEvent: unchanged. The class is used on the main thread alone, and it has no Drop of its own.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloAskPanel"]
    struct AskPanel;

    impl AskPanel {
        // An event the host itself posted never reaches a button of the Ask.
        #[unsafe(method(sendEvent:))]
        fn send_event(&self, event: &NSEvent) {
            if posted_by_the_host(event) {
                return;
            }
            // SAFETY: NSPanel's own sendEvent:, with the event AppKit gave this panel.
            unsafe { msg_send![super(self), sendEvent: event] }
        }

        // A click in the panel gives it the keyboard, so Escape then answers No. Showing it never does.
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }
    }
);

fn ticked(button: &NSButton) -> bool {
    // SAFETY: -[NSButton state] takes nothing and gives an NSInteger.
    let state: isize = unsafe { msg_send![button, state] };
    state == ON
}

/// The Ask as the single entry holds it: only its number crosses threads, and the panel stays on the main thread.
struct Shown {
    handle: AppHandle,
    ask: u64,
}

impl Panel for Shown {
    // If the main thread can't be reached, the button stays as it started and takes no click.
    fn arm(&self) {
        let ask = self.ask;
        let _ = self.handle.run_on_main_thread(move || {
            OPEN.with(|open| {
                if let Some(open) = open.borrow().as_ref().filter(|open| open.ask == ask) {
                    open.yes.setEnabled(true);
                }
            });
        });
    }

    fn withdraw(&self) {
        let ask = self.ask;
        let _ = self.handle.run_on_main_thread(move || {
            let ended = OPEN.with(|open| {
                let mut open = open.borrow_mut();
                if open.as_ref().is_some_and(|open| open.ask == ask) { open.take() } else { None }
            });
            if let Some(ended) = ended {
                ended.panel.orderOut(None);
                ended.panel.close();
            }
        });
    }
}

impl Drop for Shown {
    fn drop(&mut self) {
        self.withdraw();
    }
}

/// A picture of the window a click lands in, for the Ask: the file, the window's size in points, and where the click lands in it.
pub struct Snapshot {
    pub path: PathBuf,
    pub window: Frame,
    pub target: (f64, f64),
}

/// Shows the Ask and returns at once; `None` when the main thread couldn't show it. A snapshot is read into the panel before this returns,
/// so its file can go as soon as it does.
pub fn show(handle: &AppHandle, ask: &AskSpec, presses: Presses, snapshot: Option<Snapshot>) -> Option<Box<dyn Panel>> {
    let number = NEXT_ASK.fetch_add(1, Ordering::Relaxed);
    let spec = ask.clone();
    super::on_main(handle, move |main| {
        // One Ask at a time: one still up was never answered, and goes.
        if let Some(earlier) = OPEN.with(|open| open.borrow_mut().take()) {
            earlier.panel.orderOut(None);
            earlier.panel.close();
        }
        HELPERS.with(|helpers| helpers.replace(super::monitor::assistive_pids()));
        let open = build(main, number, &spec, presses, snapshot.as_ref(), a11y::assistive_running)?;
        // In front of every app, without bringing Sylo forward, and without taking the keyboard unless an assistive feature is on:
        // their cursor follows the keyboard to it, and no key reaches yes.
        open.panel.orderFrontRegardless();
        if a11y::assistive_running() {
            open.panel.makeKeyWindow();
        }
        a11y::announce(main, &gate::ask_announcement(spec.words()));
        OPEN.with(|waits| waits.replace(Some(open)));
        Some(())
    })?;
    Some(Box::new(Shown { handle: handle.clone(), ask: number }))
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

// The key that presses `button`, from the one description of the Ask's keys. The yes button is never asked: no key reaches it.
fn key_of(button: Button) -> &'static str {
    let keys = Buttons::AS_SHOWN;
    if keys.on_escape == Some(button) {
        "\u{1b}"
    } else if keys.on_return == Some(button) {
        "\r"
    } else {
        ""
    }
}

fn set_font(text: &NSTextView, size: f64, bold: bool) {
    let Some(fonts) = AnyClass::get(c"NSFont") else {
        return;
    };
    // SAFETY: +[NSFont boldSystemFontOfSize:] and +[NSFont systemFontOfSize:] take a CGFloat and give a font; -[NSText setFont:], which
    // NSTextView inherits, takes one.
    unsafe {
        let font: Option<Retained<AnyObject>> = if bold { msg_send![fonts, boldSystemFontOfSize: size] } else { msg_send![fonts, systemFontOfSize: size] };
        if let Some(font) = font {
            let _: () = msg_send![text, setFont: &*font];
        }
    }
}

// Text the person reads and can't change: the title, and what raised the Ask. It follows light and dark through the system's colours, and
// assistive apps read it as words, not as a field.
fn words(main: MainThreadMarker, frame: NSRect, text: &str, size: f64, bold: bool) -> Retained<NSTextView> {
    let view = NSTextView::initWithFrame(main.alloc(), frame);
    view.setString(&NSString::from_str(text));
    view.setEditable(false);
    view.setSelectable(false);
    view.setDrawsBackground(false);
    set_font(&view, size, bold);
    let colour = if bold { NSColor::labelColor() } else { NSColor::secondaryLabelColor() };
    view.setTextColor(Some(&colour));
    a11y::role(&view, a11y::STATIC_TEXT);
    a11y::label(&view, text);
    view
}

fn icon(main: MainThreadMarker, bundle_id: Option<&str>) -> Option<Retained<NSImage>> {
    let workspace = NSWorkspace::sharedWorkspace();
    let of_app = bundle_id
        .and_then(|id| workspace.URLForApplicationWithBundleIdentifier(&NSString::from_str(id)))
        .and_then(|url| url.path())
        .map(|path| workspace.iconForFile(&path));
    of_app.or_else(|| NSApplication::sharedApplication(main).applicationIconImage())
}

// The part of the window around the click, with a ring on the spot, drawn into an image of its own; `None` when the picture can't be read.
fn cropped(snapshot: &Snapshot) -> Option<Retained<NSImage>> {
    let paths = AnyClass::get(c"NSBezierPath")?;
    let file = NSString::from_str(snapshot.path.to_str()?);
    // SAFETY: NSImage's own initializers and drawing, NSBezierPath's own path and stroke, and NSColor's -set, each with the arguments AppKit
    // declares (rectangles, sizes, a CGFloat, an NSCompositingOperation as an NSUInteger), on the main thread. Focus is locked on the new image
    // and unlocked again before it is used.
    unsafe {
        let picture: Option<Retained<NSImage>> = msg_send![NSImage::alloc(), initWithContentsOfFile: &*file];
        let picture = picture?;
        let size: NSSize = msg_send![&picture, size];
        if size.width <= 0.0 || snapshot.window.width <= 0.0 {
            return None;
        }
        let scale = size.width / snapshot.window.width;
        let crop = crop_around((snapshot.window.width, snapshot.window.height), snapshot.target, CROP_SIZE);
        // The picture's own coordinates count from its bottom left.
        let from = rect(crop.x * scale, size.height - (crop.y + crop.height) * scale, crop.width * scale, crop.height * scale);
        let into = rect(0.0, 0.0, crop.width, crop.height);
        let shown: Option<Retained<NSImage>> = msg_send![NSImage::alloc(), initWithSize: into.size];
        let shown = shown?;
        let _: () = msg_send![&shown, lockFocus];
        let _: () = msg_send![&picture, drawInRect: into, fromRect: from, operation: SOURCE_OVER, fraction: 1.0_f64];
        let (x, y) = (snapshot.target.0 - crop.x, crop.height - (snapshot.target.1 - crop.y));
        let ring: Option<Retained<AnyObject>> = msg_send![paths, bezierPathWithOvalInRect: rect(x - RING, y - RING, 2.0 * RING, 2.0 * RING)];
        if let Some(ring) = ring {
            let _: () = msg_send![&*NSColor::controlAccentColor(), set];
            let _: () = msg_send![&ring, setLineWidth: 3.0_f64];
            let _: () = msg_send![&ring, stroke];
        }
        let _: () = msg_send![&shown, unlockFocus];
        Some(shown)
    }
}

// Builds the panel bottom-up, in AppKit's coordinates, where the screen's top is up.
fn build(main: MainThreadMarker, ask: u64, spec: &AskSpec, presses: Presses, snapshot: Option<&Snapshot>, assistive: fn() -> bool) -> Option<Open> {
    let said = spec.words();
    let inner = WIDTH - 2.0 * EDGE;
    let mut y = EDGE;
    let buttons_y = y;
    y += BUTTON_HEIGHT + GAP;
    let for_task = said.offer.as_ref().map(|offer| {
        // SAFETY: a checkbox with no target and no action: it only keeps its own state.
        let offer = unsafe { NSButton::checkboxWithTitle_target_action(&NSString::from_str(offer), None, None, main) };
        offer.setFrame(rect(EDGE, y, inner, OFFER_HEIGHT));
        y += OFFER_HEIGHT + GAP;
        offer
    });
    let raised = said.raised.as_ref().map(|raised| {
        let raised = words(main, rect(EDGE, y, inner, RAISED_HEIGHT), raised, 12.0, false);
        y += RAISED_HEIGHT + GAP;
        raised
    });
    let details = (!spec.details().is_empty()).then(|| {
        let scroll = NSScrollView::initWithFrame(main.alloc(), rect(EDGE, y, inner, DETAILS_HEIGHT));
        scroll.setHasVerticalScroller(true);
        scroll.setAutohidesScrollers(true);
        scroll.setBorderType(NSBorderType::BezelBorder);
        // A scroller that stays in view while there is more text than fits, so nothing below the fold goes unnoticed: the overlay kind
        // shows only while scrolling.
        // SAFETY: -[NSScrollView setScrollerStyle:] takes an NSScrollerStyle, which is an NSInteger, and gives nothing.
        let _: () = unsafe { msg_send![&*scroll, setScrollerStyle: LEGACY_SCROLLER] };
        // As wide as the scroll view shows, so lines wrap and only the height scrolls.
        let shows = scroll.contentSize();
        let text = NSTextView::initWithFrame(main.alloc(), rect(0.0, 0.0, shows.width, shows.height));
        text.setString(&NSString::from_str(spec.details()));
        text.setEditable(false);
        text.setRichText(false);
        text.setVerticallyResizable(true);
        text.setHorizontallyResizable(false);
        text.setMinSize(NSSize::new(0.0, shows.height));
        text.setMaxSize(NSSize::new(shows.width, TALLEST));
        text.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable);
        text.setTextContainerInset(NSSize::new(4.0, 6.0));
        set_font(&text, 13.0, false);
        text.setTextColor(Some(&NSColor::labelColor()));
        scroll.setDocumentView(Some(&text));
        y += DETAILS_HEIGHT + GAP;
        scroll
    });
    let crop = snapshot.and_then(cropped).map(|image| {
        let view = NSImageView::initWithFrame(main.alloc(), rect(EDGE, y, inner, CROP_HEIGHT));
        view.setImage(Some(&image));
        a11y::label(&view, &gate::crop_label());
        y += CROP_HEIGHT + GAP;
        view
    });
    let title = words(main, rect(EDGE + ICON + GAP, y, inner - ICON - GAP, TITLE_HEIGHT), &said.title, 15.0, true);
    let picture = NSImageView::initWithFrame(main.alloc(), rect(EDGE, y, ICON, ICON));
    picture.setImage(icon(main, spec.icon()).as_deref());
    // The title names the app, so its icon says nothing more.
    a11y::decorative(&picture);
    let height = y + TITLE_HEIGHT + EDGE + TITLE_BAR;

    let target: Retained<Target> = {
        let this = main.alloc::<Target>().set_ivars(Answers { presses, shown: Instant::now(), for_task: for_task.clone(), assistive });
        // SAFETY: NSObject's init, which takes nothing and gives the object.
        unsafe { msg_send![super(this), init] }
    };
    let pressed: &AnyObject = &target;
    // SAFETY: for each of the three buttons, the target is this module's own, its selector is one the class above defines taking the
    // sender, and `Open` keeps the target for as long as the panel.
    let (pause, no) = unsafe {
        (
            NSButton::buttonWithTitle_target_action(&NSString::from_str(&said.pause), Some(pressed), Some(sel!(pause:)), main),
            NSButton::buttonWithTitle_target_action(&NSString::from_str(&said.no), Some(pressed), Some(sel!(no:)), main),
        )
    };
    let yes = yes_button(&said.yes, &target)?;
    pause.setKeyEquivalent(&NSString::from_str(key_of(Button::Pause)));
    no.setKeyEquivalent(&NSString::from_str(key_of(Button::No)));
    super::start_unarmed(&yes);
    let mut right = WIDTH - EDGE;
    let right_side: [&NSButton; 2] = [&yes, &no];
    for button in right_side {
        button.sizeToFit();
        let width = button.frame().size.width.max(88.0);
        right -= width;
        button.setFrame(rect(right, buttons_y, width, BUTTON_HEIGHT));
        right -= 8.0;
    }
    pause.sizeToFit();
    pause.setFrame(rect(EDGE, buttons_y, pause.frame().size.width.max(88.0), BUTTON_HEIGHT));

    let style = NSWindowStyleMask::Titled | NSWindowStyleMask::NonactivatingPanel | NSWindowStyleMask::FullSizeContentView;
    let panel: Retained<AskPanel> = {
        let this = main.alloc::<AskPanel>().set_ivars(());
        // SAFETY: NSPanel's designated initializer, with a rectangle, a style mask, NSBackingStoreBuffered and NO, as AppKit declares it.
        unsafe { msg_send![super(this), initWithContentRect: rect(0.0, 0.0, WIDTH, height), styleMask: style, backing: BUFFERED, defer: false] }
    };
    // SAFETY: `Open` holds the panel and lets go of it when the Ask ends, so AppKit must not release it on closing as well.
    unsafe { panel.setReleasedWhenClosed(false) };
    // No capture of the screen shows the Ask, so nothing that reads the screen can find its buttons.
    panel.setSharingType(NSWindowSharingType::None);
    panel.setFloatingPanel(true);
    panel.setLevel(NSFloatingWindowLevel);
    panel.setHidesOnDeactivate(false);
    panel.setBecomesKeyOnlyIfNeeded(false);
    panel.setCollectionBehavior(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary);
    panel.setTitleVisibility(NSWindowTitleVisibility::Hidden);
    panel.setTitlebarAppearsTransparent(true);
    panel.setMovableByWindowBackground(true);
    // An assistive app names the panel by its title.
    a11y::label(&panel, &said.title);
    let content = panel.contentView()?;
    // In the order VoiceOver reads them, which is the order they show in, from the top.
    let views: [Option<&NSView>; 9] = [
        Some(&title),
        Some(&picture),
        crop.as_deref().map(|view| &***view),
        details.as_deref().map(|view| &**view),
        raised.as_deref().map(|view| &***view),
        for_task.as_deref().map(|view| &***view),
        Some(&pause),
        Some(&no),
        Some(&yes),
    ];
    for view in views.into_iter().flatten() {
        content.addSubview(view);
    }
    // When the panel does get the keyboard, the focus starts on No.
    panel.setInitialFirstResponder(Some(&no));
    match NSScreen::mainScreen(main) {
        Some(screen) => {
            let visible = screen.visibleFrame();
            let x = visible.origin.x + (visible.size.width - WIDTH) / 2.0;
            let y = (visible.origin.y + visible.size.height - height - FROM_TOP).max(visible.origin.y);
            panel.setFrameOrigin(NSPoint::new(x, y));
        }
        None => panel.center(),
    }
    Some(Open { ask, panel, yes, _target: target })
}

/// The button that says yes, with the Ask's target and its own cell, which is what assistive apps press. `None` when AppKit made none.
fn yes_button(title: &str, target: &Target) -> Option<Retained<YesButton>> {
    let pressed: &AnyObject = target;
    // SAFETY: +[NSButton buttonWithTitle:target:action:], sent to this subclass, makes one of it (with its `cellClass`); the target is this
    // module's own, its selector one the class defines taking the sender, and `Open` keeps the target for as long as the panel.
    unsafe { msg_send![YesButton::class(), buttonWithTitle: &*NSString::from_str(title), target: pressed, action: sel!(yes:)] }
}

#[cfg(test)]
mod tests {
    use std::ffi::c_void;
    use std::time::Duration;

    use core_graphics::event::EventField;
    use core_graphics::geometry::CGPoint;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{ClassType, msg_send, sel};
    use objc2_app_kit::{NSEvent, NSWindowStyleMask};
    use objc2_foundation::{NSRect, NSSize};

    use super::super::monitor::{self, CgEvent};
    use super::{AskPanel, Button, Reached, Target, YesButton, YesCell, clicked, key_of, takes};

    // SAFETY: CoreGraphics' declarations, as CGEvent.h gives them: a mouse event made from no source, a type, a point and a button (both
    // uint32_t), which the caller owns; a field of it set to a 64-bit integer; and CoreFoundation's release of what the caller owns.
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreateMouseEvent(source: *const c_void, kind: u32, at: CGPoint, button: u32) -> *mut CgEvent;
        fn CGEventSetIntegerValueField(event: *mut CgEvent, field: u32, value: i64);
        fn CFRelease(object: *const c_void);
    }

    // kCGEventLeftMouseDown and kCGMouseButtonLeft.
    const LEFT_MOUSE_DOWN: u32 = 1;
    const LEFT: u32 = 0;

    // A mouse-down as an NSEvent, carrying `user_data` where the host's own events carry its mark and `source` where the system puts the
    // process that posted it (0 for the HID system, which the person's own mouse is).
    fn mouse_down(user_data: i64, source: i64) -> Retained<NSEvent> {
        // SAFETY: the event is made, marked, wrapped and released here, and +[NSEvent eventWithCGEvent:] keeps its own copy.
        unsafe {
            let made = CGEventCreateMouseEvent(std::ptr::null(), LEFT_MOUSE_DOWN, CGPoint::new(10.0, 10.0), LEFT);
            assert!(!made.is_null(), "a mouse event");
            CGEventSetIntegerValueField(made, EventField::EVENT_SOURCE_USER_DATA, user_data);
            CGEventSetIntegerValueField(made, EventField::EVENT_SOURCE_UNIX_PROCESS_ID, source);
            let event: Option<Retained<NSEvent>> = msg_send![NSEvent::class(), eventWithCGEvent: made.cast_const()];
            CFRelease(made.cast_const().cast());
            event.expect("an NSEvent of it")
        }
    }

    #[test]
    fn the_yes_button_takes_a_click_or_an_assistive_press_only_once_armed() {
        let (early, late) = (Duration::from_millis(999), Duration::from_millis(1_000));
        let click = Reached::Click { posted: false };
        let voice_over = Reached::Accessibility { assistive: true };
        for yes in [click, voice_over] {
            assert!(takes(yes, true, late), "{yes:?}, armed and a second up");
            assert!(!takes(yes, true, early), "{yes:?} before the second");
            assert!(!takes(yes, false, Duration::from_secs(60)), "{yes:?} while the single entry hasn't armed it");
        }
        for never in [Reached::Click { posted: true }, Reached::Accessibility { assistive: false }, Reached::Other] {
            assert!(!takes(never, true, Duration::from_secs(60)), "{never:?}");
        }
    }

    // Each way a press reaches the yes button goes through the one decision: the cell's and the button's accessibility presses (an AXPress
    // of either) as an accessibility press, the action as a click only within the button's own tracking, and the assistive check read at
    // the press. AppKit's controls can't be made on a test's thread, so this is read from the code itself.
    #[test]
    fn every_way_in_goes_through_the_one_decision() {
        let source = include_str!("ask.rs");
        let code = source.split("#[cfg(test)]").next().expect("the module's code");
        let body = |of: &str, after: &str| -> String {
            let from = code.find(of).unwrap_or_else(|| panic!("{of}"));
            let rest = &code[from..];
            let at = rest.find(after).unwrap_or_else(|| panic!("{after} in {of}"));
            rest[at..].lines().take(12).collect::<Vec<_>>().join("\n")
        };
        for class in ["struct YesButton;", "struct YesCell;"] {
            let press = body(class, "fn accessibility_perform_press(&self) -> bool {");
            assert!(press.contains("accessibility_press("), "{class}: its accessibilityPerformPress decides");
            let action = body(class, "fn accessibility_perform_action(&self, action: &NSString) {");
            let (pressed, other) = action.split_once("} else {").expect("AXPress and the rest");
            assert!(pressed.contains("if is_press(action)") && pressed.contains("accessibility_press("), "{class}: its AXPress decides");
            assert!(!pressed.contains("super(self)") && other.contains("super(self), accessibilityPerformAction"), "{class}: only other actions go on");
        }
        assert!(body("impl Target {", "fn yes(&self").contains("clicked(CLICKING.get(),"), "the action is a click only while tracking");
        assert!(body("impl Target {", "fn pressed_through_accessibility").contains("Reached::Accessibility { assistive: (self.ivars().assistive)() }"));
        assert!(body("fn answer(&self", "fn answer(&self").contains("takes(reached, enabled,"));
        assert!(body("fn build(", "fn build(").contains("assistive: fn() -> bool"));
        assert!(code.contains("build(main, number, &spec, presses, snapshot.as_ref(), a11y::assistive_running)"), "the system's answer, read at the press");
        assert!(code.contains("fn cell_class() -> &'static AnyClass {\n            YesCell::class()"), "the yes button's cell is the Ask's own");
    }

    #[test]
    fn a_click_counts_unless_the_host_or_another_program_posted_it() {
        let (persons, ours, another) = (mouse_down(0, 0), mouse_down(monitor::tag(), 0), mouse_down(0, 4242));
        assert!(!monitor::posted_by_the_host(&persons) && monitor::posted_by_the_host(&ours), "the host's mark, read from the event");
        assert_eq!(monitor::source_process(&persons), Some(0), "the HID system's source process is 0");
        assert_eq!(monitor::source_process(&another), Some(4242), "another program's is its own id");
        for helpers in [&[][..], &[4242_i64][..]] {
            // Process 4242 runs no assistive helper here, so even when it is listed its click is refused.
            assert!(!monitor::refuses_click(&persons, helpers, || true), "the person's own click");
            assert!(monitor::refuses_click(&ours, helpers, || true), "the host's own click");
            assert!(monitor::refuses_click(&another, helpers, || true), "a click another program posted");
        }
        assert_eq!(clicked(true, Some(&persons)), Reached::Click { posted: false });
        assert_eq!(clicked(true, None), Reached::Click { posted: false }, "a click with no event in hand is still the button's tracking");
        assert_eq!(clicked(true, Some(&ours)), Reached::Click { posted: true });
        assert_eq!(clicked(true, Some(&another)), Reached::Click { posted: true });
        assert!(!clicked(true, Some(&ours)).counts(true), "the host's own click is never a yes");
        assert!(!clicked(true, Some(&another)).counts(true), "nor is a click another program posted");
        assert!(clicked(true, Some(&persons)).counts(true), "the person's own click, armed, is");
        assert_eq!(clicked(false, Some(&persons)), Reached::Other, "an action outside the button's tracking isn't a click");
        // The panel drops the host's events before any view sees them, and the button drops a mouse-down of the host's before tracking it.
        let source = include_str!("ask.rs");
        let code = source.split("#[cfg(test)]").next().expect("the module's code");
        for (method, first) in
            [("fn send_event(&self, event: &NSEvent) {", "if posted_by_the_host(event) {"), ("fn mouse_down(&self, event: &NSEvent) {", "if refuses(event) {")]
        {
            let body = code.split(method).nth(1).unwrap_or_else(|| panic!("{method}"));
            assert!(body.trim_start().starts_with(first), "{method} checks where the event came from first");
        }
    }

    #[test]
    fn return_reaches_no_button_and_escape_answers_no() {
        assert_eq!(key_of(Button::No), "\u{1b}");
        assert_eq!(key_of(Button::Pause), "");
        assert_eq!(key_of(Button::Yes), "", "and the yes button is never given a key at all");
    }

    // The messages this module sends by hand, checked against what AppKit itself declares for them, and its two classes, which the
    // runtime takes only if their methods fit the ones they override.
    #[test]
    fn messages_sent_by_hand_are_as_appkit_declares_them() {
        let class = |name| AnyClass::get(name).expect("an AppKit class");
        let init = sel!(initWithContentRect:styleMask:backing:defer:);
        class(c"NSPanel").verify_sel::<(NSRect, NSWindowStyleMask, usize, Bool), *mut AnyObject>(init).expect("NSPanel's initializer");
        class(c"NSPanel").verify_sel::<(&NSEvent,), ()>(sel!(sendEvent:)).expect("sendEvent:");
        class(c"NSPanel").verify_sel::<(), Bool>(sel!(canBecomeKeyWindow)).expect("canBecomeKeyWindow");
        class(c"NSEvent").verify_sel::<(), *const CgEvent>(sel!(CGEvent)).expect("-[NSEvent CGEvent]");
        class(c"NSButton").verify_sel::<(), isize>(sel!(state)).expect("-[NSButton state]");
        class(c"NSScrollView").verify_sel::<(isize,), ()>(sel!(setScrollerStyle:)).expect("setScrollerStyle:");
        class(c"NSTextView").verify_sel::<(*mut AnyObject,), ()>(sel!(setFont:)).expect("setFont:");
        for selector in [sel!(systemFontOfSize:), sel!(boldSystemFontOfSize:)] {
            class(c"NSFont").metaclass().verify_sel::<(f64,), *mut AnyObject>(selector).expect("NSFont's system fonts");
        }
        class(c"NSImage").verify_sel::<(*mut AnyObject,), *mut AnyObject>(sel!(initWithContentsOfFile:)).expect("initWithContentsOfFile:");
        class(c"NSImage").verify_sel::<(NSSize,), *mut AnyObject>(sel!(initWithSize:)).expect("initWithSize:");
        class(c"NSImage").verify_sel::<(), NSSize>(sel!(size)).expect("-[NSImage size]");
        class(c"NSImage").verify_sel::<(), ()>(sel!(lockFocus)).expect("lockFocus");
        class(c"NSImage").verify_sel::<(), ()>(sel!(unlockFocus)).expect("unlockFocus");
        class(c"NSImage")
            .verify_sel::<(NSRect, NSRect, usize, f64), ()>(sel!(drawInRect:fromRect:operation:fraction:))
            .expect("drawInRect:fromRect:operation:fraction:");
        class(c"NSBezierPath").metaclass().verify_sel::<(NSRect,), *mut AnyObject>(sel!(bezierPathWithOvalInRect:)).expect("bezierPathWithOvalInRect:");
        class(c"NSBezierPath").verify_sel::<(f64,), ()>(sel!(setLineWidth:)).expect("setLineWidth:");
        class(c"NSBezierPath").verify_sel::<(), ()>(sel!(stroke)).expect("stroke");
        class(c"NSColor").verify_sel::<(), ()>(sel!(set)).expect("-[NSColor set]");
        for selector in [sel!(yes:), sel!(no:), sel!(pause:)] {
            Target::class().verify_sel::<(*mut AnyObject,), ()>(selector).expect("the buttons' target");
        }
        class(c"NSButton")
            .metaclass()
            .verify_sel::<(*mut AnyObject, *mut AnyObject, objc2::runtime::Sel), *mut AnyObject>(sel!(buttonWithTitle:target:action:))
            .expect("buttonWithTitle:target:action:");
        class(c"NSApplication").verify_sel::<(), *mut AnyObject>(sel!(currentEvent)).expect("-[NSApplication currentEvent]");
        class(c"NSControl").verify_sel::<(), *mut AnyObject>(sel!(target)).expect("-[NSControl target]");
        class(c"NSActionCell").verify_sel::<(), *mut AnyObject>(sel!(target)).expect("-[NSActionCell target]");
        class(c"NSButton").metaclass().verify_sel::<(), *const AnyClass>(sel!(cellClass)).expect("+[NSControl cellClass]");
        YesButton::class().metaclass().verify_sel::<(), *const AnyClass>(sel!(cellClass)).expect("the yes button's cell class");
        YesButton::class().verify_sel::<(&NSEvent,), ()>(sel!(mouseDown:)).expect("the yes button's mouseDown:");
        // The accessibility presses the yes button and its cell override, as AppKit's own button and cell declare them.
        for (ours, appkit) in [(YesButton::class(), class(c"NSButton")), (YesCell::class(), class(c"NSButtonCell"))] {
            assert_eq!(ours.superclass(), Some(appkit), "the yes button's classes are AppKit's own button and cell");
            for of in [ours, appkit] {
                of.verify_sel::<(), Bool>(sel!(accessibilityPerformPress)).expect("accessibilityPerformPress");
                of.verify_sel::<(*mut AnyObject,), ()>(sel!(accessibilityPerformAction:)).expect("accessibilityPerformAction:");
            }
        }
        assert_eq!(AskPanel::class().superclass(), Some(class(c"NSPanel")), "the Ask's panel is an NSPanel");
        assert!(AskPanel::class().responds_to(sel!(sendEvent:)) && AskPanel::class().responds_to(sel!(setSharingType:)));
    }
}
