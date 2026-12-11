//! The hands' own ops on the Mac (device-host rules 26, 28 and 38; mac-hands.md "Hands"): `click`, `type`, `key`, `scroll`,
//! `menu` and `open`, carried out in the app the call resolved to, and what they read inside it before the verdict.
//!
//! - **Accessibility first.** A click on an element is an `AXPress`, typing puts text where the caret is (`AXSelectedText`), and a menu item
//!   is pressed where it sits in the app's menu bar: none of them moves the pointer or takes the keyboard. Events are only the fallback, and
//!   the way keys and scrolling go.
//! - **Events** come from a private event source, carry this launch's tag in their user data (`monitor::tag`), and are posted to the target
//!   app's own process, never to the system's event stream, so no shortcut of the system or of another app fires.
//! - **Before every event** the single entry says whether it may go (`Started::before_event`: stopped, paused, out of time, an Ask or a
//!   confirmation open, the input rate), the person must not have used the Mac in the last 1.5 seconds (`monitor::person_active`), and a
//!   click or a scroll at a point goes only where the window in front at that point is the target app's: never Sylo's, never a protected
//!   app's, never one covering it (`windows::owner_at`), and only while the window is where the look saw it.
//! - **The overlay** shows around the window from the op's start to its end (`overlay`).

use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use core_graphics::event::{CGEvent, CGEventFlags, CGEventType, CGMouseButton, EventField, ScrollEventUnit};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use serde_json::{Map, Value};
use tauri::AppHandle;

use super::super::exec::Started;
use super::super::input::{self, Acted, Input, Inside, NotActed, Spot};
use super::super::ops::{Code, Op};
use super::super::outline::{Frame, Refs};
use super::super::queue::Stop;
use super::super::sensitive;
use super::super::takeover;
use super::ax::Element;
use super::{apps, monitor, overlay, windows};

/// How far, in points, a window may sit from where its look saw it and still be where the look's points are measured from.
const SLACK: f64 = 2.0;
/// The pause between an event that goes down and the one that comes up, as a person's own press has.
const BETWEEN: Duration = Duration::from_millis(12);
/// The most top-level menus, and items in one menu, a path is looked for among.
const MOST_MENUS: usize = 64;
const MOST_ITEMS: usize = 200;

const fn stopped_code(stop: Stop) -> Code {
    match stop {
        Stop::Cancelled => Code::Cancelled,
        Stop::Paused => Code::Paused,
        Stop::Budget => Code::Budget,
    }
}

fn obscured() -> NotActed {
    NotActed::before_anything(Code::Obscured)
}

fn failed() -> NotActed {
    NotActed::before_anything(Code::Failed)
}

// The element a number of the app's latest look names, or `stale_ref`.
fn referred(refs: &Mutex<Refs<Element>>, bundle: &str, reference: &str, now: u64) -> Result<Element, NotActed> {
    refs.lock().unwrap_or_else(PoisonError::into_inner).get(bundle, reference, now).cloned().map_err(NotActed::before_anything)
}

// The window of the app's latest look, which a point is measured from, or `look_first`.
fn look_frame(refs: &Mutex<Refs<Element>>, bundle: &str, now: u64) -> Result<Frame, NotActed> {
    refs.lock().unwrap_or_else(PoisonError::into_inner).frame(bundle, now).map_err(NotActed::before_anything)
}

fn moved(seen: Frame, now: Frame) -> bool {
    let off = |a: f64, b: f64| (a - b).abs() > SLACK;
    off(seen.x, now.x) || off(seen.y, now.y) || off(seen.width, now.width) || off(seen.height, now.height)
}

// What the floors read of an element: whether it is a button, and its label. A password field's label is never read.
fn floor_element(element: &Element) -> sensitive::Element {
    sensitive::Element { button: element.is_button(), label: element.label() }
}

/// A menu item a path names, with whether the path reaches the system's own menu or the Services menu.
struct Found {
    item: Element,
    system: bool,
}

fn title_is(element: &Element, title: &str, exactly: bool) -> bool {
    element.title().is_some_and(|own| if exactly { own == title } else { own.to_lowercase() == title.to_lowercase() })
}

// The one element among `elements` with that title: written exactly as the menu shows it, or else ignoring case when only one matches.
fn titled(elements: Vec<Element>, title: &str) -> Option<(usize, Element)> {
    if let Some(found) = elements.iter().position(|element| title_is(element, title, true)) {
        return elements.into_iter().nth(found).map(|element| (found, element));
    }
    let mut matching = elements.into_iter().enumerate().filter(|(_, element)| title_is(element, title, false));
    let first = matching.next()?;
    matching.next().is_none().then_some(first)
}

// The item a path names in the app's menu bar, from its top-level menu down. The Apple menu is the menu bar's first.
fn walk_menu(app: &Element, titles: &[String]) -> Result<Found, NotActed> {
    let not_found = NotActed::before_anything(Code::NotFound);
    let bar = app.menu_bar().ok_or(not_found)?;
    let (first, rest) = titles.split_first().ok_or(not_found)?;
    let (index, mut current) = titled(bar.children(MOST_MENUS), first).ok_or(not_found)?;
    for title in rest {
        let menu = current.children(4).into_iter().find(|child| child.role().is_some_and(|(role, _)| role == "AXMenu")).ok_or(not_found)?;
        current = titled(menu.children(MOST_ITEMS), title).ok_or(not_found)?.1;
    }
    let shown: Vec<&str> = titles.iter().map(String::as_str).collect();
    Ok(Found { item: current, system: input::reaches_system_menu(index == 0, &shown) })
}

// Whether an element sits in the system's own menu or the Services menu: its titles from the menu bar down, read by walking up to it.
fn in_system_menu(app: &Element, element: &Element) -> bool {
    let mut titles: Vec<String> = Vec::new();
    let mut current = element.clone();
    let mut top: Option<Element> = None;
    for _ in 0..16 {
        let role = current.role().map(|(role, _)| role);
        if role.as_deref() == Some("AXMenuBar") {
            break;
        }
        if role.as_deref() == Some("AXMenuBarItem") {
            top = Some(current.clone());
        }
        if matches!(role.as_deref(), Some("AXMenuItem" | "AXMenuBarItem")) {
            titles.push(current.title().unwrap_or_default());
        }
        let Some(parent) = current.parent() else { break };
        current = parent;
    }
    let Some(top) = top else { return false };
    titles.reverse();
    let first_is_apple = app.menu_bar().and_then(|bar| bar.children(1).into_iter().next()).is_some_and(|first| first == top);
    let shown: Vec<&str> = titles.iter().map(String::as_str).collect();
    input::reaches_system_menu(first_is_apple, &shown)
}

/// What a call of `click`, `type`, `key` or `menu` reads inside the running app before the verdict (`input::Inside`).
pub fn inside(op: &Op, args: &Map<String, Value>, bundle: &str, refs: &Mutex<Refs<Element>>, now: u64) -> Result<Inside, NotActed> {
    let input = Input::of(op.name, args).ok_or_else(failed)?;
    let pid = apps::pid(bundle).ok_or_else(obscured)?;
    let app = Element::app(pid).ok_or_else(failed)?;
    let nothing = Inside { element: None, secure_field: false, text_field: false, system_menu: false };
    match &input {
        Input::Click { spot, .. } => {
            let element = match spot {
                Spot::Ref(reference) => Some(referred(refs, bundle, reference, now)?),
                Spot::Point { x, y } => {
                    let point = input::on_screen(look_frame(refs, bundle, now)?, *x, *y).ok_or_else(obscured)?;
                    app.at(point, pid)
                }
            };
            let system_menu = element.as_ref().is_some_and(|element| in_system_menu(&app, element));
            Ok(Inside { element: element.as_ref().map(floor_element), system_menu, ..nothing })
        }
        Input::Type { into, .. } => {
            let element = match into {
                Some(reference) => referred(refs, bundle, reference, now)?,
                None => app.focused().ok_or_else(obscured)?,
            };
            Ok(Inside { secure_field: element.is_secure(), element: Some(floor_element(&element)), ..nothing })
        }
        Input::Key { chord, .. } => {
            let focused = app.focused();
            let text_field = focused.as_ref().is_none_or(Element::takes_text);
            // What a key presses, as a click would: the focused element, or for Return and Enter a window's default button.
            let presses = match chord.key {
                "return" | "enter" => focused.filter(Element::is_button).or_else(|| app.window().and_then(|window| window.default_button())),
                "space" => focused,
                _ => None,
            };
            Ok(Inside { element: presses.as_ref().map(floor_element), text_field, ..nothing })
        }
        Input::Menu { titles } => {
            let shown: Vec<&str> = titles.iter().map(String::as_str).collect();
            let system_menu = walk_menu(&app, titles).map_or_else(|_| input::reaches_system_menu(false, &shown), |found| found.system);
            Ok(Inside { system_menu, ..nothing })
        }
        Input::Scroll { .. } | Input::OpenApp { .. } | Input::OpenUrl { .. } => Ok(nothing),
    }
}

/// Posts the op's events, each only after its commit point lets it go, and knows whether any went.
struct Poster<'a> {
    started: &'a Started<'a>,
    pid: i32,
    source: CGEventSource,
    /// The target window's number, which a mouse event names so the app takes it as the window's own.
    window: Option<i64>,
    acted: bool,
}

impl<'a> Poster<'a> {
    fn new(started: &'a Started<'a>, pid: i32, window: Option<i64>) -> Result<Self, NotActed> {
        let source = CGEventSource::new(CGEventSourceStateID::Private).map_err(|()| failed())?;
        Ok(Self { started, pid, source, window, acted: false })
    }

    const fn not(&self, code: Code) -> NotActed {
        NotActed { code, detail: None, started: self.acted }
    }

    // The commit point before each event, each press and each value set.
    fn step(&self) -> Result<(), NotActed> {
        if monitor::person_active() {
            return Err(self.not(Code::PersonActive));
        }
        self.started.before_event().map_err(|code| self.not(code))?;
        monitor::posting();
        Ok(())
    }

    fn post(&mut self, event: &CGEvent) {
        event.set_integer_value_field(EventField::EVENT_SOURCE_USER_DATA, monitor::tag());
        event.post_to_pid(self.pid);
        self.acted = true;
    }

    fn key(&mut self, code: u16, flags: u64) -> Result<(), NotActed> {
        self.step()?;
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(self.source.clone(), code, down).map_err(|()| self.not(Code::Failed))?;
            event.set_flags(CGEventFlags::from_bits_retain(flags));
            self.post(&event);
            if down {
                thread::sleep(BETWEEN);
            }
        }
        Ok(())
    }

    fn text(&mut self, chunk: &[u16]) -> Result<(), NotActed> {
        self.step()?;
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(self.source.clone(), 0, down).map_err(|()| self.not(Code::Failed))?;
            event.set_flags(CGEventFlags::empty());
            event.set_string_from_utf16_unchecked(chunk);
            self.post(&event);
        }
        Ok(())
    }

    // One press and release at `point`; the release always follows a press that went, so no button is left down in the app.
    fn click(&mut self, point: (f64, f64), right: bool, count: i64) -> Result<(), NotActed> {
        self.step()?;
        let (down, up, button) = if right {
            (CGEventType::RightMouseDown, CGEventType::RightMouseUp, CGMouseButton::Right)
        } else {
            (CGEventType::LeftMouseDown, CGEventType::LeftMouseUp, CGMouseButton::Left)
        };
        for (kind, pressing) in [(down, true), (up, false)] {
            let event = CGEvent::new_mouse_event(self.source.clone(), kind, CGPoint::new(point.0, point.1), button).map_err(|()| self.not(Code::Failed))?;
            event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
            if let Some(window) = self.window {
                event.set_integer_value_field(EventField::MOUSE_EVENT_WINDOW_UNDER_MOUSE_POINTER, window);
                event.set_integer_value_field(EventField::MOUSE_EVENT_WINDOW_UNDER_MOUSE_POINTER_THAT_CAN_HANDLE_THIS_EVENT, window);
            }
            self.post(&event);
            if pressing {
                thread::sleep(BETWEEN);
            }
        }
        Ok(())
    }

    fn scroll(&mut self, point: (f64, f64), (vertical, horizontal): (i32, i32)) -> Result<(), NotActed> {
        self.step()?;
        let event = CGEvent::new_scroll_event(self.source.clone(), ScrollEventUnit::LINE, 2, vertical, horizontal, 0).map_err(|()| self.not(Code::Failed))?;
        event.set_location(CGPoint::new(point.0, point.1));
        self.post(&event);
        Ok(())
    }

    // A point is clicked or scrolled only inside the target window, and only where that window is the one in front.
    fn may_reach(&self, window: Frame, point: (f64, f64)) -> Result<(), NotActed> {
        let ours = input::within(window, point) && windows::owner_at(point) == Some(i64::from(self.pid));
        if ours { Ok(()) } else { Err(self.not(Code::Obscured)) }
    }
}

/// Carries out one op of the hands' own in the app `bundle` (its bundle id; the browser, for a page). `now` is read from the host's clock.
pub fn act(started: &Started<'_>, handle: &AppHandle, bundle: &str, input: &Input, refs: &Mutex<Refs<Element>>, now: u64) -> Result<Acted, NotActed> {
    match input {
        Input::OpenApp { .. } => {
            started.may_commit().map_err(NotActed::before_anything)?;
            let opened = apps::open(bundle, &|child| started.wait(child), &|| started.stopped().is_some());
            return opened.then(Acted::default).ok_or_else(|| NotActed {
                code: started.stopped().map_or(Code::Failed, stopped_code),
                detail: None,
                started: true,
            });
        }
        Input::OpenUrl { url } => {
            started.may_commit().map_err(NotActed::before_anything)?;
            let opened = apps::open_url(bundle, url, &|child| started.wait(child));
            return opened.then(Acted::default).ok_or_else(|| NotActed {
                code: started.stopped().map_or(Code::Failed, stopped_code),
                detail: None,
                started: true,
            });
        }
        _ => {}
    }
    let pid = apps::pid(bundle).ok_or_else(obscured)?;
    let app = Element::app(pid).ok_or_else(failed)?;
    let window = app.window().and_then(|window| window.frame()).ok_or_else(obscured)?;
    let _overlay = overlay::show(handle, window);
    let number = windows::number_of(pid, window).map(i64::from);
    let mut poster = Poster::new(started, pid, number)?;
    match input {
        Input::Click { spot, double, right } => {
            let (element, point) = match spot {
                Spot::Ref(reference) => {
                    let element = referred(refs, bundle, reference, now)?;
                    let point = element.frame().map(input::middle);
                    (Some(element), point)
                }
                Spot::Point { x, y } => {
                    let seen = look_frame(refs, bundle, now)?;
                    if moved(seen, window) {
                        return Err(obscured());
                    }
                    (None, Some(input::on_screen(seen, *x, *y).ok_or_else(obscured)?))
                }
            };
            // A plain click on an element is a press through accessibility, which moves no pointer and takes no focus.
            if let Some(element) = element.as_ref().filter(|_| !*double && !*right) {
                poster.step()?;
                if element.press() {
                    return Ok(Acted { label: Some(element.label()) });
                }
            }
            let point = point.ok_or_else(obscured)?;
            poster.may_reach(window, point)?;
            let label = element.or_else(|| app.at(point, pid)).map(|element| element.label());
            for count in if *double { 1..=2 } else { 1..=1 } {
                poster.click(point, *right, count)?;
            }
            Ok(Acted { label })
        }
        Input::Type { text, into } => {
            let field = match into {
                Some(reference) => {
                    let field = referred(refs, bundle, reference, now)?;
                    poster.step()?;
                    if !field.focus() {
                        return Err(poster.not(Code::Failed));
                    }
                    poster.acted = true;
                    field
                }
                None => app.focused().ok_or_else(obscured)?,
            };
            // Read again at the moment of typing: a field that became a password field since the verdict is never typed into.
            if field.is_secure() {
                return Err(poster.not(Code::SecureField));
            }
            poster.step()?;
            if field.insert(text) {
                return Ok(Acted::default());
            }
            for chunk in input::chunks(text) {
                poster.text(&chunk)?;
            }
            Ok(Acted::default())
        }
        Input::Key { chord, times } => {
            let code = input::key_code(chord.key).ok_or_else(failed)?;
            let flags = takeover::flags_of(chord.modifiers);
            for _ in 0..*times {
                poster.key(code, flags)?;
            }
            Ok(Acted::default())
        }
        Input::Scroll { direction, amount, at } => {
            let (point, label) = match at {
                Some(reference) => {
                    let element = referred(refs, bundle, reference, now)?;
                    (element.frame().map(input::middle).ok_or_else(obscured)?, Some(element.label()))
                }
                None => (input::middle(window), None),
            };
            poster.may_reach(window, point)?;
            poster.scroll(point, input::wheels(*direction, *amount))?;
            Ok(Acted { label })
        }
        Input::Menu { titles } => {
            let found = walk_menu(&app, titles)?;
            // Read again at the press: the system's own menu and the Services menu are never chosen (rule 28).
            if found.system || !found.item.enabled() {
                return Err(poster.not(Code::NotAllowed));
            }
            poster.step()?;
            if !found.item.press() {
                return Err(poster.not(Code::Failed));
            }
            Ok(Acted::default())
        }
        Input::OpenApp { .. } | Input::OpenUrl { .. } => Err(failed()),
    }
}

#[cfg(test)]
mod tests {
    use super::{Frame, moved};

    #[test]
    fn a_window_that_moved_is_not_where_its_look_saw_it() {
        let seen = Frame { x: 100.0, y: 50.0, width: 800.0, height: 600.0 };
        assert!(!moved(seen, seen));
        assert!(!moved(seen, Frame { x: 101.5, y: 49.0, ..seen }), "rounding between the two systems");
        assert!(moved(seen, Frame { x: 110.0, ..seen }));
        assert!(moved(seen, Frame { height: 500.0, ..seen }), "resized");
    }
}
