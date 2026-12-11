//! The hands' own ops, `click`, `type`, `key`, `scroll`, `menu` and `open` (device-host rules 26, 28 and 38; mac-hands.md "Hands"), as
//! pure Rust the tests reach on every system: what a call asks for, read once from its checked arguments; the keys and flags its events
//! carry; text cut into the chunks it is typed in; a point in a look's window turned into one on the screen; and the line its result says.
//! `macos::input` does the rest: it presses an element through accessibility when it can, which moves no pointer, and otherwise posts
//! events from a private event source, marked with this launch's tag, to the target app's own process.
//!
//! Every event is a commit point. Before each one the host asks the single entry (`exec::Started::before_event`), which refuses it once
//! the call was stopped, paused or ran out of time, while an Ask or a confirmation is open, or past the input rate (it waits for the rate
//! instead, within the budget), and `macos::input` checks that the person isn't using the Mac (`takeover`) and that the window is where the
//! look saw it.

use serde_json::{Map, Value};

use super::copy;
use super::keys::{self, Chord};
use super::ops::Code;
use super::outline::Frame;
use super::redact::ResultText;
use super::sensitive::Element;

/// The most UTF-16 units one typing event carries.
pub const CHUNK_UNITS: usize = 20;
/// How many lines a scroll moves when the call names no amount.
pub const SCROLL_LINES: u32 = 5;

/// Where a click lands: an element of the app's latest look, or a point in that look's window, in points from its top left.
#[derive(Clone, Debug, PartialEq)]
pub enum Spot {
    Ref(String),
    Point { x: f64, y: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

impl Direction {
    const fn name(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

/// What one call of the hands' ops asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Click {
        spot: Spot,
        double: bool,
        right: bool,
    },
    /// Text on one line, typed into the focused element, or into the element `into` names after focusing it.
    Type {
        text: String,
        into: Option<String>,
    },
    Key {
        chord: Chord,
        times: u32,
    },
    Scroll {
        direction: Direction,
        amount: u32,
        at: Option<String>,
    },
    /// The titles from the menu bar down to the item, at least two.
    Menu {
        titles: Vec<String>,
    },
    /// The app the call resolved to, brought to the front. `named` is the name the call gave, as it gave it: a system that resolves it again
    /// starts exactly the app the call named, never another program the same policy id stands for.
    OpenApp {
        named: String,
    },
    /// An https address, in the browser the call resolved to.
    OpenUrl {
        url: String,
    },
}

impl Input {
    /// What a call of `op` with checked arguments asks for, or `None` for another op or arguments the checks should have refused.
    pub fn of(op: &str, args: &Map<String, Value>) -> Option<Self> {
        let text = |name: &str| args.get(name).and_then(Value::as_str);
        let number = |name: &str| args.get(name).and_then(Value::as_u64);
        let flag = |name: &str| args.get(name) == Some(&Value::Bool(true));
        match op {
            "click" => {
                let spot = match (text("ref"), number("x"), number("y")) {
                    (Some(reference), None, None) => Spot::Ref(String::from(reference)),
                    (None, Some(x), Some(y)) => Spot::Point { x: f64::from(u32::try_from(x).ok()?), y: f64::from(u32::try_from(y).ok()?) },
                    _ => return None,
                };
                Some(Self::Click { spot, double: flag("double"), right: flag("right") })
            }
            "type" => {
                let typed = text("text")?;
                // `check_args` takes no line break in it; a text that slipped past it is never typed, as Return goes through `key`.
                if typed.is_empty() || typed.contains(['\n', '\r']) {
                    return None;
                }
                Some(Self::Type { text: String::from(typed), into: text("ref").map(String::from) })
            }
            "key" => Some(Self::Key { chord: keys::parse(text("keys")?)?, times: u32::try_from(number("times").unwrap_or(1)).ok()?.clamp(1, 20) }),
            "scroll" => {
                let direction = match text("direction")? {
                    "up" => Direction::Up,
                    "down" => Direction::Down,
                    "left" => Direction::Left,
                    "right" => Direction::Right,
                    _ => return None,
                };
                let amount = u32::try_from(number("amount").unwrap_or(u64::from(SCROLL_LINES))).ok()?.clamp(1, 50);
                Some(Self::Scroll { direction, amount, at: text("ref").map(String::from) })
            }
            "menu" => {
                let titles: Vec<String> = text("path")?.split(" > ").map(String::from).collect();
                (titles.len() >= 2 && titles.iter().all(|title| !title.trim().is_empty())).then_some(Self::Menu { titles })
            }
            "open" => match (text("app"), text("url")) {
                (Some(named), None) => Some(Self::OpenApp { named: String::from(named) }),
                (None, Some(url)) if url.starts_with("https://") => Some(Self::OpenUrl { url: String::from(url) }),
                _ => None,
            },
            _ => None,
        }
    }

    /// The element the call names by its number in a look, if it names one.
    pub fn reference(&self) -> Option<&str> {
        match self {
            Self::Click { spot: Spot::Ref(reference), .. } => Some(reference),
            Self::Type { into, .. } => into.as_deref(),
            Self::Scroll { at, .. } => at.as_deref(),
            _ => None,
        }
    }

    /// Whether the op posts input into a window, and so is watched for the person taking over and shown with the overlay. Opening an app or a
    /// page goes through the system's launcher instead.
    pub const fn drives_the_window(&self) -> bool {
        !matches!(self, Self::OpenApp { .. } | Self::OpenUrl { .. })
    }
}

/// The virtual key code of a key of the grammar (`keys`), as macOS's keyboard layout-independent codes name it.
pub fn key_code(key: &str) -> Option<u16> {
    const LETTERS: [(&str, u16); 26] = [
        ("a", 0),
        ("s", 1),
        ("d", 2),
        ("f", 3),
        ("h", 4),
        ("g", 5),
        ("z", 6),
        ("x", 7),
        ("c", 8),
        ("v", 9),
        ("b", 11),
        ("q", 12),
        ("w", 13),
        ("e", 14),
        ("r", 15),
        ("y", 16),
        ("t", 17),
        ("o", 31),
        ("u", 32),
        ("i", 34),
        ("p", 35),
        ("l", 37),
        ("j", 38),
        ("k", 40),
        ("n", 45),
        ("m", 46),
    ];
    const OTHERS: [(&str, u16); 48] = [
        ("1", 18),
        ("2", 19),
        ("3", 20),
        ("4", 21),
        ("6", 22),
        ("5", 23),
        ("=", 24),
        ("9", 25),
        ("7", 26),
        ("-", 27),
        ("8", 28),
        ("0", 29),
        ("]", 30),
        ("[", 33),
        ("'", 39),
        (";", 41),
        ("\\", 42),
        (",", 43),
        ("/", 44),
        (".", 47),
        ("`", 50),
        ("return", 36),
        ("tab", 48),
        ("space", 49),
        ("delete", 51),
        ("escape", 53),
        ("enter", 76),
        ("forward-delete", 117),
        ("home", 115),
        ("end", 119),
        ("page-up", 116),
        ("page-down", 121),
        ("left", 123),
        ("right", 124),
        ("down", 125),
        ("up", 126),
        ("f1", 122),
        ("f2", 120),
        ("f3", 99),
        ("f4", 118),
        ("f5", 96),
        ("f6", 97),
        ("f7", 98),
        ("f8", 100),
        ("f9", 101),
        ("f10", 109),
        ("f11", 103),
        ("f12", 111),
    ];
    LETTERS.iter().chain(&OTHERS).find(|(name, _)| *name == key).map(|(_, code)| *code)
}

/// The text cut into the pieces it is typed in: at most `CHUNK_UNITS` UTF-16 units each, never splitting a character's surrogate pair.
pub fn chunks(text: &str) -> Vec<Vec<u16>> {
    let mut chunks: Vec<Vec<u16>> = Vec::new();
    let mut units = [0_u16; 2];
    for c in text.chars() {
        let encoded = c.encode_utf16(&mut units);
        match chunks.last_mut() {
            Some(chunk) if chunk.len() + encoded.len() <= CHUNK_UNITS => chunk.extend_from_slice(encoded),
            _ => chunks.push(encoded.to_vec()),
        }
    }
    chunks
}

/// The point on the screen a point of a look's window stands for: the window's own place plus the point, in the global points both
/// accessibility and CoreGraphics use (from the top left of the main display, in points whatever the display's scale, and negative on a
/// display to the left of or above it). `None` for a point outside the window, which is never clicked.
pub fn on_screen(window: Frame, x: f64, y: f64) -> Option<(f64, f64)> {
    let inside = x.is_finite() && y.is_finite() && (0.0..window.width).contains(&x) && (0.0..window.height).contains(&y);
    inside.then_some((window.x + x, window.y + y))
}

/// The middle of an element's frame, where a click on it lands when it can't be pressed.
pub fn middle(frame: Frame) -> (f64, f64) {
    (frame.x + frame.width / 2.0, frame.y + frame.height / 2.0)
}

/// Whether a point on the screen is inside a window's frame.
pub fn within(frame: Frame, (x, y): (f64, f64)) -> bool {
    (frame.x..frame.x + frame.width).contains(&x) && (frame.y..frame.y + frame.height).contains(&y)
}

/// A frame in global points from the top left of the main display (accessibility's and CoreGraphics'), as AppKit places a window: from the
/// bottom left of that display, whose height is `primary_height`.
pub fn appkit_frame(frame: Frame, primary_height: f64) -> Frame {
    Frame { y: primary_height - frame.y - frame.height, ..frame }
}

/// The part of a window a click's Ask shows (mac-hands.md "The Ask"): `size` points wide and high around `target` (in window points), moved
/// inward so it stays inside the window, and no larger than it.
pub fn crop_around(window: (f64, f64), target: (f64, f64), size: (f64, f64)) -> Frame {
    let width = size.0.min(window.0).max(0.0);
    let height = size.1.min(window.1).max(0.0);
    let x = (target.0 - width / 2.0).clamp(0.0, window.0 - width);
    let y = (target.1 - height / 2.0).clamp(0.0, window.1 - height);
    Frame { x, y, width, height }
}

/// The two wheels a scroll moves, vertical then horizontal, in lines: up and left are positive, as the system's own events have them.
pub fn wheels(direction: Direction, amount: u32) -> (i32, i32) {
    let lines = i32::try_from(amount).unwrap_or(i32::MAX);
    match direction {
        Direction::Up => (lines, 0),
        Direction::Down => (-lines, 0),
        Direction::Left => (0, lines),
        Direction::Right => (0, -lines),
    }
}

/// The Services menu's title in the seven languages of the sensitive words (device-host rule 28): every app has one, and its items run other
/// apps' services, scripts included.
pub const SERVICES: [&str; 6] = ["services", "servicios", "dienste", "servizi", "serviços", "diensten"];

/// Whether a menu path reaches the system's own menu or the Services menu: its first title is the Apple menu's (the menu bar's first item,
/// `apple` when it is read from elsewhere), or a title under it is a Services menu's. Such an item is never chosen or clicked (rule 28).
pub fn reaches_system_menu(first_is_apple: bool, titles: &[&str]) -> bool {
    first_is_apple
        || titles.first().is_some_and(|first| first.trim().eq_ignore_ascii_case("apple"))
        || titles.iter().skip(1).any(|title| SERVICES.iter().any(|services| title.trim().to_lowercase() == *services))
}

/// What a call of the hands' own reads inside its app at the moment of the call, before the verdict (rules 26 and 28), and only once its
/// target is chosen and allowed to be worked in (`policy::reaches_facts`): the element a click lands on or a key would press, whether the
/// field typed into is a password field, whether the focused element takes text, and whether a click or a menu reaches the system's own menu
/// or the Services menu. What can't be read is the reading that refuses or asks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Inside {
    pub element: Option<Element>,
    pub secure_field: bool,
    pub text_field: bool,
    pub system_menu: bool,
}

impl Inside {
    /// What a host that could read nothing inside the app gives.
    pub const fn unread() -> Self {
        Self { element: None, secure_field: true, text_field: true, system_menu: true }
    }
}

/// The ops whose facts are read inside the app before the verdict.
pub fn reads_inside(op: &str) -> bool {
    matches!(op, "click" | "type" | "key" | "menu")
}

/// How an op of the hands' own was carried out, for its result.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Acted {
    /// The element's label as the host read it, for a click or a scroll on one: the app's own words, masked in the result.
    pub label: Option<String>,
}

/// Why an op of the hands' own did nothing more: its code and detail, and whether it had passed a commit point (an event posted, an element
/// pressed or a value set) before it stopped. One that had is failed, as it may have changed something; one that hadn't is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotActed {
    pub code: Code,
    pub detail: Option<&'static str>,
    pub started: bool,
}

impl NotActed {
    pub const fn before_anything(code: Code) -> Self {
        Self { code, detail: None, started: false }
    }

    pub const fn needs(permission: &'static str) -> Self {
        Self { code: Code::NeedsPermission, detail: Some(permission), started: false }
    }

    pub const fn after(self, started: bool) -> Self {
        Self { started: self.started || started, ..self }
    }
}

/// What the result says was done (rule 12: a line saying what was done), in the host's own words, with the app's name and the element's
/// label, which are text from the Mac, masked as such.
pub fn said(input: &Input, acted: &Acted, app: &str) -> ResultText {
    let mut text = ResultText::new();
    match input {
        Input::Click { spot, double, right } => {
            let verb = match (double, right) {
                (true, _) => "Double-clicked",
                (false, true) => "Right-clicked",
                (false, false) => "Clicked",
            };
            match (&acted.label, spot) {
                (Some(label), _) if !label.trim().is_empty() => {
                    text.id(verb).id(" “").read(label).id("” in ").read(app);
                }
                (_, Spot::Point { x, y }) => {
                    text.id(&format!("{verb} at {x}, {y} in ")).read(app);
                }
                (_, Spot::Ref(reference)) => {
                    text.id(&format!("{verb} {reference} in ")).read(app);
                }
            }
        }
        Input::Type { text: typed, .. } => {
            let count = typed.chars().count();
            text.id(&format!("Typed {count} character{} in ", if count == 1 { "" } else { "s" })).read(app);
        }
        Input::Key { chord, times } => {
            text.id(&format!("Pressed {}", chord_words(*chord))).id(if *times > 1 { " " } else { "" });
            if *times > 1 {
                text.id(&format!("{times} times"));
            }
            text.id(" in ").read(app);
        }
        Input::Scroll { direction, amount, .. } => {
            text.id(&format!("Scrolled {} {amount} line{} in ", direction.name(), if *amount == 1 { "" } else { "s" })).read(app);
        }
        Input::Menu { titles } => {
            text.id("Chose ").read(&titles.join(" > ")).id(" in ").read(app);
        }
        Input::OpenApp { .. } => {
            text.id("Opened ").read(app);
        }
        Input::OpenUrl { url } => {
            text.id("Opened ").read(url).id(" in ").read(app);
        }
    }
    text.id(".");
    if input.drives_the_window() {
        text.id(" Look again to see what changed.");
    }
    text
}

// A chord as the grammar writes it, from its own strings: nothing of the call's text.
fn chord_words(chord: Chord) -> String {
    use super::keys::Modifiers;
    let mut words = String::new();
    for (modifier, name) in [(Modifiers::CTRL, "ctrl+"), (Modifiers::OPT, "opt+"), (Modifiers::SHIFT, "shift+"), (Modifiers::CMD, "cmd+")] {
        if chord.modifiers.contains(modifier) {
            words.push_str(name);
        }
    }
    words.push_str(chord.key);
    words
}

/// The line the overlay's pill shows on the screen being acted on: that Sylo is working there, and the chord that stops it.
pub fn overlay_words() -> String {
    copy::fill("overlay.working", &[])
}

/// How long the overlay stays hidden before it showing again counts as acting starting anew: one piece of work's ops follow each other within
/// a few seconds, and each shows the overlay again.
pub const OVERLAY_QUIET_MS: u64 = 10_000;

/// Whether the overlay showing at `now` is acting starting, which VoiceOver is told once: not while it already shows, and otherwise the
/// first time, or once it was hidden (`hidden_at`, `None` before it ever showed) for `OVERLAY_QUIET_MS`. A clock that went back counts as
/// a start.
pub fn overlay_starts(showing: bool, hidden_at: Option<u64>, now: u64) -> bool {
    !showing && hidden_at.is_none_or(|hidden_at| now < hidden_at || now - hidden_at >= OVERLAY_QUIET_MS)
}

/// The copy keys this module shows, with the placeholders it fills in each.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    vec![(String::from("overlay.working"), Vec::new())]
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::{
        Acted, CHUNK_UNITS, Direction, Input, NotActed, OVERLAY_QUIET_MS, SCROLL_LINES, Spot, appkit_frame, chunks, crop_around, key_code, middle, on_screen,
        overlay_starts, reaches_system_menu, said, wheels, within,
    };
    use crate::hands::keys;
    use crate::hands::ops::{Code, check_args};
    use crate::hands::outline::Frame;

    fn of(op: &str, args: &Value) -> Option<Input> {
        let (_, members) = check_args(op, args).expect("arguments that check");
        Input::of(op, members)
    }

    fn members(args: &Value) -> Map<String, Value> {
        args.as_object().cloned().expect("an object")
    }

    #[test]
    fn each_op_is_read_once_from_its_checked_arguments() {
        assert_eq!(
            of("click", &json!({"app": "Notes", "ref": "e12"})),
            Some(Input::Click { spot: Spot::Ref(String::from("e12")), double: false, right: false })
        );
        assert_eq!(
            of("click", &json!({"app": "Notes", "x": 10, "y": 20, "double": true})),
            Some(Input::Click { spot: Spot::Point { x: 10.0, y: 20.0 }, double: true, right: false })
        );
        assert_eq!(
            of("type", &json!({"app": "Notes", "text": "oat milk", "ref": "e3"})),
            Some(Input::Type { text: String::from("oat milk"), into: Some(String::from("e3")) })
        );
        assert_eq!(of("key", &json!({"app": "Notes", "keys": "cmd+n"})), Some(Input::Key { chord: keys::parse("cmd+n").expect("a chord"), times: 1 }));
        assert_eq!(of("key", &json!({"app": "Notes", "keys": "down", "times": 3})).map(|input| matches!(input, Input::Key { times: 3, .. })), Some(true));
        assert_eq!(
            of("scroll", &json!({"app": "Notes", "direction": "down"})),
            Some(Input::Scroll { direction: Direction::Down, amount: SCROLL_LINES, at: None })
        );
        assert_eq!(
            of("menu", &json!({"app": "Notes", "path": "File > New Note"})),
            Some(Input::Menu { titles: vec![String::from("File"), String::from("New Note")] })
        );
        assert_eq!(of("open", &json!({"app": "Notes"})), Some(Input::OpenApp { named: String::from("Notes") }));
        assert_eq!(of("open", &json!({"url": "https://example.com/a"})), Some(Input::OpenUrl { url: String::from("https://example.com/a") }));
        assert_eq!(of("look", &json!({"app": "Notes"})), None, "not an op of the hands' own");
    }

    #[test]
    fn type_refuses_line_breaks_even_past_the_checks() {
        assert!(check_args("type", &json!({"app": "Notes", "text": "a\nb"})).is_err());
        assert!(check_args("type", &json!({"app": "Notes", "text": "a\rb"})).is_err());
        assert_eq!(Input::of("type", &members(&json!({"app": "Notes", "text": "a\nb"}))), None);
        assert_eq!(Input::of("type", &members(&json!({"app": "Notes", "text": "a\rb"}))), None);
        assert_eq!(Input::of("type", &members(&json!({"app": "Notes", "text": ""}))), None);
        // Only https opens anything, and a click names one spot.
        assert_eq!(Input::of("open", &members(&json!({"url": "http://example.com"}))), None);
        assert_eq!(Input::of("open", &members(&json!({"app": "Notes", "url": "https://example.com"}))), None);
        assert_eq!(Input::of("click", &members(&json!({"app": "Notes", "ref": "e1", "x": 1, "y": 1}))), None);
        assert_eq!(Input::of("menu", &members(&json!({"app": "Notes", "path": "File"}))), None);
    }

    #[test]
    fn every_key_of_the_grammar_has_a_code_and_codes_are_unique() {
        let named =
            ["return", "enter", "tab", "space", "escape", "delete", "forward-delete", "up", "down", "left", "right", "home", "end", "page-up", "page-down"];
        let mut seen = Vec::new();
        let characters = "abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;',./";
        let one: Vec<String> = characters.chars().map(String::from).collect();
        let functions: Vec<String> = (1..=12).map(|n| format!("f{n}")).collect();
        for key in one.iter().map(String::as_str).chain(named).chain(functions.iter().map(String::as_str)) {
            assert!(keys::parse(key).is_some(), "{key} is in the grammar");
            let code = key_code(key).unwrap_or_else(|| panic!("{key} has a code"));
            assert!(!seen.contains(&code), "{key}'s code twice");
            seen.push(code);
        }
        assert_eq!(key_code("."), Some(47));
        assert_eq!(key_code("return"), Some(36));
        assert_eq!(key_code("f13"), None);
    }

    #[test]
    fn text_is_typed_in_chunks_that_never_split_a_character() {
        assert!(chunks("").is_empty());
        let plain = "a".repeat(45);
        let cut = chunks(&plain);
        assert_eq!(cut.iter().map(Vec::len).collect::<Vec<_>>(), [20, 20, 5]);
        // An emoji is two units: a chunk never ends between them.
        let emoji = format!("{}😀b", "a".repeat(19));
        let cut = chunks(&emoji);
        assert_eq!(cut.iter().map(Vec::len).collect::<Vec<_>>(), [19, 3]);
        assert!(cut.iter().all(|chunk| chunk.len() <= CHUNK_UNITS && String::from_utf16(chunk).is_ok()));
        let joined: Vec<u16> = cut.concat();
        assert_eq!(String::from_utf16(&joined).expect("whole"), emoji);
    }

    #[test]
    fn a_point_maps_onto_the_screen_on_any_display() {
        let main = Frame { x: 100.0, y: 50.0, width: 800.0, height: 600.0 };
        assert_eq!(on_screen(main, 10.0, 20.0), Some((110.0, 70.0)));
        assert_eq!(on_screen(main, 0.0, 0.0), Some((100.0, 50.0)));
        assert_eq!(on_screen(main, 800.0, 10.0), None, "the right edge is outside");
        assert_eq!(on_screen(main, 10.0, 600.0), None);
        assert_eq!(on_screen(main, f64::NAN, 1.0), None);
        // A display to the left of the main one and above it: its windows sit at negative points, and points are points on a Retina display
        // too, never pixels.
        let left = Frame { x: -1440.5, y: -300.0, width: 1200.0, height: 800.0 };
        assert_eq!(on_screen(left, 40.0, 30.0), Some((-1400.5, -270.0)));
        assert!(within(left, (-1400.5, -270.0)) && !within(main, (-1400.5, -270.0)));
        assert_eq!(middle(Frame { x: -10.0, y: 0.0, width: 20.0, height: 10.0 }), (0.0, 5.0));
        // AppKit places the overlay from the bottom left of the main display: a window at its top sits at its height less its own.
        assert_eq!(appkit_frame(Frame { x: 100.0, y: 0.0, width: 800.0, height: 600.0 }, 900.0), Frame { x: 100.0, y: 300.0, width: 800.0, height: 600.0 });
        assert_eq!(appkit_frame(left, 900.0), Frame { y: 400.0, ..left }, "and one above the main display above its top");
    }

    #[test]
    fn a_clicks_picture_stays_inside_its_window() {
        assert_eq!(crop_around((800.0, 600.0), (400.0, 300.0), (360.0, 180.0)), Frame { x: 220.0, y: 210.0, width: 360.0, height: 180.0 });
        assert_eq!(crop_around((800.0, 600.0), (5.0, 590.0), (360.0, 180.0)), Frame { x: 0.0, y: 420.0, width: 360.0, height: 180.0 }, "near a corner");
        assert_eq!(crop_around((200.0, 100.0), (50.0, 50.0), (360.0, 180.0)), Frame { x: 0.0, y: 0.0, width: 200.0, height: 100.0 }, "a small window whole");
    }

    #[test]
    fn scroll_moves_one_wheel_each_way() {
        assert_eq!(wheels(Direction::Up, 3), (3, 0));
        assert_eq!(wheels(Direction::Down, 3), (-3, 0));
        assert_eq!(wheels(Direction::Left, 2), (0, 2));
        assert_eq!(wheels(Direction::Right, 2), (0, -2));
    }

    #[test]
    fn the_system_menu_and_services_are_found_in_any_language() {
        assert!(reaches_system_menu(true, &["About This Mac"]));
        assert!(reaches_system_menu(false, &["Apple", "Restart…"]));
        assert!(reaches_system_menu(false, &["Notes", "Services", "New Terminal at Folder"]));
        assert!(reaches_system_menu(false, &["Notizen", "Dienste", "x"]));
        assert!(reaches_system_menu(false, &["Notas", "Serviços", "x"]));
        assert!(!reaches_system_menu(false, &["File", "New Note"]));
        assert!(!reaches_system_menu(false, &["Services", "New"]), "an app's own top menu called Services");
    }

    #[test]
    fn results_say_what_was_done_and_mask_what_the_mac_said() {
        let click = Input::Click { spot: Spot::Ref(String::from("e4")), double: false, right: false };
        assert_eq!(
            said(&click, &Acted { label: Some(String::from("New Note")) }, "Notes").finish(),
            "Clicked “New Note” in Notes. Look again to see what changed."
        );
        assert_eq!(said(&click, &Acted::default(), "Notes").finish(), "Clicked e4 in Notes. Look again to see what changed.");
        let point = Input::Click { spot: Spot::Point { x: 5.0, y: 6.0 }, double: true, right: false };
        assert_eq!(said(&point, &Acted::default(), "Notes").finish(), "Double-clicked at 5, 6 in Notes. Look again to see what changed.");
        let typed = Input::Type { text: String::from("héllo"), into: None };
        assert_eq!(said(&typed, &Acted::default(), "Notes").finish(), "Typed 5 characters in Notes. Look again to see what changed.");
        let key = Input::Key { chord: keys::parse("shift+cmd+z").expect("a chord"), times: 2 };
        assert_eq!(said(&key, &Acted::default(), "TextEdit").finish(), "Pressed shift+cmd+z 2 times in TextEdit. Look again to see what changed.");
        let open = Input::OpenUrl { url: String::from("https://example.com") };
        assert_eq!(said(&open, &Acted::default(), "Safari").finish(), "Opened https://example.com in Safari.");
        // A card number on a button is the Mac's text, and masked as any other.
        let masked = said(&click, &Acted { label: Some(String::from("Pay 4242 4242 4242 4242")) }, "Safari").finish();
        assert!(!masked.contains("4242 4242"), "{masked}");
    }

    #[test]
    fn nothing_acted_is_refused_and_a_started_op_failed() {
        let stale = NotActed::before_anything(Code::StaleRef);
        assert!(!stale.started && stale.after(true).started && !stale.after(false).started);
        assert_eq!(NotActed::needs("accessibility").detail, Some("accessibility"));
    }

    #[test]
    fn voice_over_hears_acting_start_once_not_at_every_op() {
        assert!(overlay_starts(false, None, 5_000), "the first time it shows");
        assert!(!overlay_starts(true, None, 5_000) && !overlay_starts(true, Some(1_000), 60_000), "not while it already shows");
        assert!(!overlay_starts(false, Some(10_000), 10_000 + OVERLAY_QUIET_MS - 1), "the next op of the same work");
        assert!(overlay_starts(false, Some(10_000), 10_000 + OVERLAY_QUIET_MS), "work starting again after a quiet spell");
        assert!(overlay_starts(false, Some(10_000), 9_000), "a clock that went back");
    }
}
