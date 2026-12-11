//! WhatsApp on the Mac, through accessibility (`hands::whatsapp` says what the host does with it, and when). WhatsApp has no scripting, so
//! its window is read and its elements pressed and filled through ApplicationServices, in WhatsApp's own process alone, as the hands' own ops
//! do (`input`): nothing moves the pointer or posts a key.
//!
//! - **A chat** opens by WhatsApp's own link for a phone number, which the system opens in WhatsApp and nowhere else, or by its title:
//!   WhatsApp's search field gets the title, and only a chat whose title is exactly that, and the only one, is pressed.
//! - **The compose field** is the field that takes text lowest in the window, which is where WhatsApp keeps it under a chat; the search field
//!   is never it. Its value is set whole, and read back as it is.
//! - **Send** is the one enabled button labelled with the send word.
//! - **Each step** that changes something waits for the single entry's yes (`Started::before_event`) and stops the moment the person uses the
//!   Mac, and the acting overlay shows around the window while it runs.

use std::thread;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::super::exec::Started;
use super::super::input::NotActed;
use super::super::ops::Code;
use super::super::whatsapp::{self, APP, Chat, WhatsApp};
use super::ax::Element;
use super::{apps, monitor, overlay};

/// How deep, and how many of WhatsApp's elements, a look for a field, a button or a chat reads.
const DEPTH: usize = 28;
const MOST: usize = 3000;
/// How long WhatsApp gets to show a chat, or the results of a search, before the host looks again.
const SETTLE: Duration = Duration::from_millis(400);
const SHOWN_WITHIN: Duration = Duration::from_secs(5);
/// The roles that hold a chat in WhatsApp's list, which a press opens.
const ROW_ROLES: [&str; 4] = ["AXCell", "AXRow", "AXButton", "AXGroup"];

/// WhatsApp on this Mac.
pub struct Desk {
    handle: AppHandle,
}

impl Desk {
    pub const fn new(handle: AppHandle) -> Self {
        Self { handle }
    }
}

// The commit point before each press and each value set: the single entry's yes, and the person not at the Mac.
fn step(started: &Started<'_>, acted: bool) -> Result<(), NotActed> {
    if monitor::person_active() {
        return Err(NotActed { code: Code::PersonActive, detail: None, started: acted });
    }
    started.before_event().map_err(|code| NotActed { code, detail: None, started: acted })?;
    monitor::posting();
    Ok(())
}

const fn not(code: Code, acted: bool) -> NotActed {
    NotActed { code, detail: None, started: acted }
}

// WhatsApp's front window, while it runs.
fn window() -> Option<Element> {
    Element::app(apps::pid(APP)?)?.window()
}

fn elements(window: &Element, started: &Started<'_>) -> Vec<Element> {
    window.descendants(DEPTH, MOST, &|| started.stopped().is_some())
}

fn role_of(element: &Element) -> (String, String) {
    element.role().unwrap_or_default()
}

fn lowest(found: impl Iterator<Item = Element>) -> Option<Element> {
    found.filter_map(|element| element.frame().map(|frame| (frame.y, element))).max_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, element)| element)
}

// The search field: by its subrole, or a field labelled with the search word; the highest one when there are several.
fn search_field(window: &Element, started: &Started<'_>) -> Option<Element> {
    let fields = elements(window, started).into_iter().filter(|element| {
        let (role, subrole) = role_of(element);
        !element.is_secure() && (subrole == "AXSearchField" || (element.takes_text() && role != "AXTextArea" && whatsapp::is_search_label(&element.label())))
    });
    fields.filter_map(|element| element.frame().map(|frame| (frame.y, element))).min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, element)| element)
}

// The compose field: the lowest field that takes text and isn't the search field or a password field.
fn compose_field(window: &Element, started: &Started<'_>) -> Option<Element> {
    lowest(elements(window, started).into_iter().filter(|element| {
        let (role, subrole) = role_of(element);
        matches!(role.as_str(), "AXTextArea" | "AXTextField")
            && subrole != "AXSearchField"
            && !element.is_secure()
            && !whatsapp::is_search_label(&element.label())
    }))
}

// The one enabled button labelled with the send word, or none when there isn't exactly one.
fn send_button(window: &Element, started: &Started<'_>) -> Option<Element> {
    let mut found =
        elements(window, started).into_iter().filter(|element| element.is_button() && element.enabled() && whatsapp::is_send_label(&element.label()));
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

// The row that holds a chat whose title is exactly `title`, or none when no chat has it or more than one does.
fn titled(window: &Element, title: &str, started: &Started<'_>) -> Option<Element> {
    let mut rows: Vec<Element> = Vec::new();
    for element in elements(window, started) {
        let (role, _) = role_of(&element);
        let says = element.title().as_deref() == Some(title) || (role == "AXStaticText" && element.value().as_deref() == Some(title));
        if !says || element.takes_text() {
            continue;
        }
        let mut row = element.clone();
        for _ in 0..4 {
            if ROW_ROLES.contains(&role_of(&row).0.as_str()) {
                break;
            }
            let Some(parent) = row.parent() else { break };
            row = parent;
        }
        if !rows.contains(&row) {
            rows.push(row);
        }
    }
    (rows.len() == 1).then(|| rows.remove(0))
}

// Looks again until `find` finds what it looks for, within the time WhatsApp gets to show it.
fn shown<T>(started: &Started<'_>, find: impl Fn() -> Option<T>) -> Option<T> {
    let until = Instant::now() + SHOWN_WITHIN;
    loop {
        if let Some(found) = find() {
            return Some(found);
        }
        if started.stopped().is_some() || Instant::now() >= until {
            return None;
        }
        thread::sleep(SETTLE);
    }
}

impl WhatsApp for Desk {
    fn open(&self, started: &Started<'_>, chat: Chat<'_>) -> Result<(), NotActed> {
        match chat {
            Chat::Phone(phone) => {
                let link = whatsapp::link(phone).ok_or(not(Code::Failed, false))?;
                step(started, false)?;
                if !apps::open_link(&link, &|| started.stopped().is_some()) {
                    return Err(not(Code::Failed, true));
                }
            }
            Chat::Title(title) => {
                step(started, false)?;
                if !apps::open(APP, &|child| started.wait(child), &|| started.stopped().is_some()) {
                    return Err(not(Code::Failed, true));
                }
                let window = shown(started, window).ok_or(not(Code::Obscured, true))?;
                let _overlay = window.frame().map(|frame| overlay::show(&self.handle, frame));
                let field = search_field(&window, started).ok_or(not(Code::Failed, true))?;
                step(started, true)?;
                let _ = field.focus();
                if !field.set_value(title) {
                    return Err(not(Code::Failed, true));
                }
                let row = shown(started, || titled(&window, title, started)).ok_or(not(Code::NotFound, true))?;
                step(started, true)?;
                if !row.press() {
                    return Err(not(Code::Failed, true));
                }
            }
        }
        // The chat is open once its compose field shows.
        shown(started, || window().and_then(|window| compose_field(&window, started))).map(|_| ()).ok_or(not(Code::Failed, true))
    }

    fn put(&self, started: &Started<'_>, text: &str) -> Result<(), NotActed> {
        let window = window().ok_or(not(Code::Obscured, false))?;
        let _overlay = window.frame().map(|frame| overlay::show(&self.handle, frame));
        let field = compose_field(&window, started).ok_or(not(Code::Failed, false))?;
        step(started, false)?;
        let _ = field.focus();
        if field.set_value(text) { Ok(()) } else { Err(not(Code::Failed, true)) }
    }

    fn compose(&self, started: &Started<'_>) -> Result<String, NotActed> {
        let window = window().ok_or(not(Code::Obscured, false))?;
        let field = compose_field(&window, started).ok_or(not(Code::Failed, false))?;
        Ok(field.value().unwrap_or_default())
    }

    fn press_send(&self, started: &Started<'_>) -> Result<(), NotActed> {
        let window = window().ok_or(not(Code::Obscured, false))?;
        let _overlay = window.frame().map(|frame| overlay::show(&self.handle, frame));
        let button = send_button(&window, started).ok_or(not(Code::Failed, false))?;
        step(started, false)?;
        if button.press() { Ok(()) } else { Err(not(Code::Failed, true)) }
    }
}
