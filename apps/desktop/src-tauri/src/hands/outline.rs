//! What `look` says of a window (rules 12 and 14): its size in points, then one line for each element accessibility gives, numbered `e1`
//! onwards, and after them the text recognized in a picture of the window, each line with its place. Pure: the system's side gives the
//! tree through `Tree`, so the walk, its limits and what is never read (a password field's value) are tested on every system.
//!
//! An element's number names it back to the host for two minutes, or until the next look of the same app (`Refs`).

use std::collections::HashMap;

use serde_json::Value;

use super::ops::Code;
use super::redact::{Listed, ResultText};

/// The most elements one look lists, and how deep under the window it goes (rule 12).
pub const MAX_ELEMENTS: usize = 400;
pub const MAX_DEPTH: usize = 12;
/// How long an element's number, and a look's window points, stay valid (rule 14).
pub const REF_LIFE_MS: u64 = 120_000;
/// The most lines of recognized text one look gives.
pub const MAX_LINES: usize = 400;
/// The most code points of a title, a value or a recognized line that one line shows.
const MAX_SHOWN: usize = 200;
/// The line that says there was more than the limits let through (rule 12's own words for a cut result).
const MORE: &str = "[more not shown]";
/// The role, or subrole, accessibility gives a password field.
const SECURE: &str = "AXSecureTextField";

/// A window's place and size on the screen, in points.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What an element says of itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Texts {
    pub title: String,
    pub description: String,
    pub value: Option<String>,
}

/// One element of a look. A password field, and an element whose role couldn't be read, has no texts: nothing of it was read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Element {
    /// The role in words, such as `text field`.
    pub role: String,
    pub texts: Option<Texts>,
}

/// The elements of a window as accessibility gives them. `texts` and `children` are never asked of a password field.
pub trait Tree {
    type Node;
    /// The element's role and subrole, or `None` when they can't be read.
    fn role(&self, node: &Self::Node) -> Option<(String, String)>;
    fn texts(&self, node: &Self::Node) -> Texts;
    /// The element's first children, at most `most` of them: an app that says an element has a million gets no more kept than a look lists.
    fn children(&self, node: &Self::Node, most: usize) -> Vec<Self::Node>;
}

/// The most children the walk takes of one element: one more than a look lists, so that a cut still shows.
const MOST_CHILDREN: usize = MAX_ELEMENTS + 1;

/// A walk's elements in the order their numbers follow, with the nodes they came from, and whether a limit left some out.
#[derive(Debug)]
pub struct Walked<N> {
    pub elements: Vec<Element>,
    pub nodes: Vec<N>,
    pub more: bool,
}

/// Walks the elements under `window`, each before its children, up to the limits or until `stop` says so. Of a password field, and of an
/// element whose role can't be read (which may be one), only that it is there is taken: no title, no value and no children.
pub fn walk<T: Tree>(tree: &T, window: &T::Node, stop: &dyn Fn() -> bool) -> Walked<T::Node> {
    let mut walked = Walked { elements: Vec::new(), nodes: Vec::new(), more: false };
    // Each level is pushed last child first, so the next one taken is the first child of the element just listed.
    let mut waiting: Vec<(T::Node, usize)> = tree.children(window, MOST_CHILDREN).into_iter().rev().map(|node| (node, 1)).collect();
    while let Some((node, depth)) = waiting.pop() {
        if walked.elements.len() == MAX_ELEMENTS || stop() {
            walked.more = true;
            break;
        }
        let role = tree.role(&node);
        let secure = role.as_ref().is_none_or(|(role, subrole)| role == SECURE || subrole == SECURE);
        let texts = (!secure).then(|| tree.texts(&node));
        if !secure {
            let children = tree.children(&node, MOST_CHILDREN);
            if depth < MAX_DEPTH {
                waiting.extend(children.into_iter().rev().map(|child| (child, depth + 1)));
            } else if !children.is_empty() {
                walked.more = true;
            }
        }
        let words = match role {
            Some(_) if secure => String::from("password field"),
            Some((role, _)) => role_words(&role),
            None => String::from("element"),
        };
        walked.elements.push(Element { role: words, texts });
        walked.nodes.push(node);
    }
    walked
}

// `AXTextField` as `text field`. A role is the app's own text, so one that isn't plain letters is only called an element.
fn role_words(role: &str) -> String {
    let name = role.strip_prefix("AX").unwrap_or(role);
    if name.is_empty() || name.len() > 40 || !name.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return String::from("element");
    }
    let letters = name.as_bytes();
    let mut words = String::new();
    for (at, letter) in letters.iter().enumerate() {
        let after_lower = at > 0 && letters[at - 1].is_ascii_lowercase();
        let ends_capitals = at > 0 && letters.get(at + 1).is_some_and(u8::is_ascii_lowercase);
        if letter.is_ascii_uppercase() && (after_lower || ends_capitals) {
            words.push(' ');
        }
        words.push(char::from(letter.to_ascii_lowercase()));
    }
    words
}

// Text an app showed, on one line between quotes, and no longer than a line should be.
fn quoted(text: &str) -> String {
    let mut shown = String::from("\"");
    for (count, c) in text.chars().enumerate() {
        if count == MAX_SHOWN {
            shown.push('…');
            break;
        }
        match c {
            '"' | '\\' => {
                shown.push('\\');
                shown.push(c);
            }
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') => shown.push(' '),
            c => shown.push(c),
        }
    }
    shown.push('"');
    shown
}

fn holds(texts: &Texts, find: &str) -> bool {
    let find = find.to_lowercase();
    [Some(&texts.title), Some(&texts.description), texts.value.as_ref()].into_iter().flatten().any(|text| text.to_lowercase().contains(&find))
}

/// The look's result: the window's size, then a line for each element, or with `find` for each whose title, description or value holds it,
/// ignoring case. An element keeps its number whether or not it is listed.
pub fn text(frame: Frame, elements: &[Element], more: bool, find: Option<&str>) -> ResultText {
    let mut text = ResultText::new();
    text.read("Window: ").id(&format!("{} x {}", whole(frame.width), whole(frame.height))).read(" points\n");
    let listed = |element: &&Element| find.is_none_or(|find| element.texts.as_ref().is_some_and(|texts| holds(texts, find)));
    let lines: Vec<Listed> = elements
        .iter()
        .enumerate()
        .filter(|(_, element)| listed(element))
        .map(|(index, element)| Listed { before: format!("e{} {}", index + 1, element.role), read: said(element), after: String::new() })
        .collect();
    if lines.is_empty() {
        text.read(if find.is_some() { "Nothing in the window holds that text.\n" } else { "The window gives no elements.\n" });
    }
    text.list(&lines);
    if more {
        text.read(MORE).read("\n");
    }
    text
}

// ` "To:" = "Ana"`: the title, or the description of an element without one, and the value of one that has one.
fn said(element: &Element) -> String {
    let Some(texts) = &element.texts else { return String::new() };
    let mut said = String::new();
    let name = if texts.title.trim().is_empty() { &texts.description } else { &texts.title };
    if !name.trim().is_empty() {
        said.push(' ');
        said.push_str(&quoted(name));
    }
    if let Some(value) = texts.value.as_ref().filter(|value| !value.trim().is_empty()) {
        said.push_str(" = ");
        said.push_str(&quoted(value));
    }
    said
}

fn whole(points: f64) -> i64 {
    // A window's points fit an i64 many times over; a size that isn't a number shows as 0.
    if points.is_finite() { points.round().clamp(0.0, 1_000_000.0) as i64 } else { 0 }
}

/// A line of text recognized in a picture of a window, with the middle of its box and the box's size, in the window's points from its
/// top left corner.
#[derive(Clone, Debug, PartialEq)]
pub struct Recognized {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What the text recognition script found, read strictly: a list of lines, each with its text and a box given as parts of the picture
/// from its bottom left corner, as the system's text recognition gives one. `None` for anything else.
pub fn recognized(found: &Value, frame: Frame) -> Option<Vec<Recognized>> {
    let part = |line: &Value, name: &str| line.get(name).and_then(Value::as_f64).filter(|part| (0.0..=1.0).contains(part));
    let mut lines = Vec::new();
    for line in found.as_array()? {
        let (text, x, y, width, height) = (line.get("text")?.as_str()?, part(line, "x")?, part(line, "y")?, part(line, "width")?, part(line, "height")?);
        if line.as_object()?.len() != 5 {
            return None;
        }
        lines.push(Recognized {
            text: String::from(text),
            x: (x + width / 2.0) * frame.width,
            y: (1.0 - y - height / 2.0) * frame.height,
            width: width * frame.width,
            height: height * frame.height,
        });
    }
    in_reading_order(&mut lines);
    Some(lines)
}

/// A line of text recognized in a picture of a window, with its box in the window's points from its top left corner: the box's own top
/// left corner, and its size.
#[derive(Clone, Debug, PartialEq)]
pub struct Boxed {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Lines given as boxes, each placed at the middle of its box, in the order `recognized` gives its lines.
pub fn placed(boxes: Vec<Boxed>) -> Vec<Recognized> {
    let mut lines: Vec<Recognized> = boxes
        .into_iter()
        .map(|line| Recognized { x: line.x + line.width / 2.0, y: line.y + line.height / 2.0, width: line.width, height: line.height, text: line.text })
        .collect();
    in_reading_order(&mut lines);
    lines
}

// As a person reads the window: down, then across, by whole points.
fn in_reading_order(lines: &mut [Recognized]) {
    lines.sort_by(|a, b| whole(a.y).cmp(&whole(b.y)).then(whole(a.x).cmp(&whole(b.x))));
}

/// Why no picture of a window could be had, for a reason that stands until something on the computer changes: a look keeps the elements
/// it read and says which, in the device-host spec's own words.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unpictured {
    Minimized,
    /// The window asks the system to keep it out of pictures, or drew nothing for one.
    KeptOut,
    /// The computer has no language installed that its text recognition reads.
    NoLanguage,
}

impl Unpictured {
    const fn words(self) -> &'static str {
        match self {
            Self::Minimized => "No picture of the window was taken: it is minimized.",
            Self::KeptOut => "No picture of the window was taken: it keeps itself out of pictures, or drew nothing for one.",
            Self::NoLanguage => "No text was read from a picture of the window: this computer has no language installed for reading text in pictures.",
        }
    }
}

/// Adds why a look gives no text from a picture of the window, where the recognized text would be.
pub fn add_unpictured(text: &mut ResultText, unpictured: Unpictured) {
    text.read(unpictured.words()).read("\n");
}

/// Adds the recognized text to a look's result, each line with its place.
pub fn add_recognized(text: &mut ResultText, lines: &[Recognized]) {
    if lines.is_empty() {
        text.read("No text was recognized in the picture of the window.\n");
        return;
    }
    text.read("Text recognized in a picture of the window, each line with the middle of its place and its size:\n");
    let listed: Vec<Listed> = lines
        .iter()
        .take(MAX_LINES)
        .map(|line| Listed {
            before: String::new(),
            read: quoted(&line.text),
            after: format!(" at {},{} ({} x {})", whole(line.x), whole(line.y), whole(line.width), whole(line.height)),
        })
        .collect();
    text.list(&listed);
    if lines.len() > MAX_LINES {
        text.read(MORE).read("\n");
    }
}

struct Look<T> {
    at: u64,
    frame: Frame,
    elements: Vec<T>,
}

/// The elements of each app's latest look, by their numbers (rule 14). A number is good for that app until its next look or for two
/// minutes, and so are the look's window points.
pub struct Refs<T> {
    looks: HashMap<String, Look<T>>,
}

impl<T> Default for Refs<T> {
    fn default() -> Self {
        Self { looks: HashMap::new() }
    }
}

impl<T> Refs<T> {
    /// Keeps the elements of a look of `app` made at `now`, in the order their numbers follow, in place of its earlier look. Looks past
    /// their two minutes are dropped, whichever app they were of.
    pub fn put(&mut self, app: &str, frame: Frame, elements: Vec<T>, now: u64) {
        self.looks.retain(|_, look| fresh(look.at, now));
        self.looks.insert(String::from(app), Look { at: now, frame, elements });
    }

    /// The element `reference` (`e13`) names in the latest look of `app`, or `stale_ref`.
    pub fn get(&self, app: &str, reference: &str, now: u64) -> Result<&T, Code> {
        let number: usize = reference.strip_prefix('e').and_then(|digits| digits.parse().ok()).ok_or(Code::StaleRef)?;
        let look = self.looks.get(app).filter(|look| fresh(look.at, now)).ok_or(Code::StaleRef)?;
        number.checked_sub(1).and_then(|index| look.elements.get(index)).ok_or(Code::StaleRef)
    }

    /// The window of the latest look of `app`, which a point given in window points is measured from, or `look_first`.
    pub fn frame(&self, app: &str, now: u64) -> Result<Frame, Code> {
        self.looks.get(app).filter(|look| fresh(look.at, now)).map(|look| look.frame).ok_or(Code::LookFirst)
    }
}

// A clock that went back to before the look counts it as past.
const fn fresh(at: u64, now: u64) -> bool {
    now >= at && now - at < REF_LIFE_MS
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use serde_json::json;

    use super::{
        Boxed, Element, Frame, MAX_DEPTH, MAX_ELEMENTS, REF_LIFE_MS, Recognized, Refs, Texts, Tree, Unpictured, add_recognized, add_unpictured, placed,
        recognized, role_words, text, walk,
    };
    use crate::hands::ops::Code;
    use crate::hands::redact::ResultText;

    const FRAME: Frame = Frame { x: 40.0, y: 60.0, width: 800.0, height: 600.4 };

    /// An element of a fixture window.
    #[derive(Clone, Debug, Default)]
    struct Node {
        role: &'static str,
        subrole: &'static str,
        title: &'static str,
        description: &'static str,
        value: Option<&'static str>,
        children: Vec<Self>,
    }

    fn node(role: &'static str, title: &'static str) -> Node {
        Node { role, title, ..Node::default() }
    }

    /// A fixture tree that keeps the titles of the elements whose texts or children were asked for, and the most children asked of one.
    #[derive(Default)]
    struct Fixture {
        read: RefCell<Vec<&'static str>>,
        opened: RefCell<Vec<&'static str>>,
        most: RefCell<Vec<usize>>,
    }

    impl Tree for Fixture {
        type Node = Node;

        fn role(&self, node: &Node) -> Option<(String, String)> {
            (node.role != "unreadable").then(|| (String::from(node.role), String::from(node.subrole)))
        }

        fn texts(&self, node: &Node) -> Texts {
            self.read.borrow_mut().push(node.title);
            Texts { title: String::from(node.title), description: String::from(node.description), value: node.value.map(String::from) }
        }

        fn children(&self, node: &Node, most: usize) -> Vec<Node> {
            self.opened.borrow_mut().push(node.title);
            self.most.borrow_mut().push(most);
            node.children.iter().take(most).cloned().collect()
        }
    }

    fn sign_in() -> Node {
        let form = Node {
            children: vec![
                Node { value: Some("ana@example.com"), ..node("AXTextField", "Email") },
                Node { value: Some("hunter2"), children: vec![node("AXStaticText", "inside")], ..node("AXSecureTextField", "Password") },
                Node { subrole: "AXSecureTextField", value: Some("0000"), ..node("AXTextField", "PIN") },
                Node { value: Some("leaked"), ..node("unreadable", "Unknown") },
                Node { description: "Sign in", ..node("AXButton", "") },
            ],
            ..node("AXGroup", "")
        };
        Node { children: vec![node("AXStaticText", "Welcome \"back\""), form, node("AXURLField", "Address")], ..node("AXWindow", "Sign in") }
    }

    fn shown(result: ResultText) -> String {
        result.finish()
    }

    #[test]
    fn outline_of_fixture_tree() {
        let fixture = Fixture::default();
        let walked = walk(&fixture, &sign_in(), &|| false);
        assert!(!walked.more);
        assert_eq!(walked.nodes.len(), walked.elements.len(), "a node for every number");
        assert_eq!(
            shown(text(FRAME, &walked.elements, walked.more, None)),
            "Window: 800 x 600 points\n\
             e1 static text \"Welcome \\\"back\\\"\"\n\
             e2 group\n\
             e3 text field \"Email\" = \"ana@example.com\"\n\
             e4 password field\n\
             e5 password field\n\
             e6 element\n\
             e7 button \"Sign in\"\n\
             e8 url field \"Address\"\n"
        );
        // With `find`, only the elements that hold the text, in any case, under the numbers they have without it.
        assert_eq!(shown(text(FRAME, &walked.elements, false, Some("SIGN"))), "Window: 800 x 600 points\ne7 button \"Sign in\"\n");
        assert_eq!(
            shown(text(FRAME, &walked.elements, false, Some("example.com"))),
            "Window: 800 x 600 points\ne3 text field \"Email\" = \"ana@example.com\"\n"
        );
        assert_eq!(shown(text(FRAME, &walked.elements, false, Some("nowhere"))), "Window: 800 x 600 points\nNothing in the window holds that text.\n");
        assert_eq!(shown(text(FRAME, &[], true, None)), "Window: 800 x 600 points\nThe window gives no elements.\n[more not shown]\n");
    }

    #[test]
    fn secure_fields_show_no_value() {
        let fixture = Fixture::default();
        let walked = walk(&fixture, &sign_in(), &|| false);
        // Neither a password field (by its role or its subrole) nor an element whose role can't be read is asked for anything.
        for never in ["Password", "PIN", "Unknown"] {
            assert!(!fixture.read.borrow().contains(&never), "{never} was read");
            assert!(!fixture.opened.borrow().contains(&never), "{never}'s children were read");
        }
        assert!(fixture.read.borrow().contains(&"Email"));
        let secure: Vec<&Element> = walked.elements.iter().filter(|element| element.texts.is_none()).collect();
        assert_eq!(secure.len(), 3);
        let all = shown(text(FRAME, &walked.elements, false, None));
        for secret in ["hunter2", "0000", "leaked", "Password", "PIN", "inside"] {
            assert!(!all.contains(secret), "{secret} is in the result");
        }
        // And `find` can't tell what one holds: it never matches an element nothing was read of.
        assert_eq!(shown(text(FRAME, &walked.elements, false, Some("hunter2"))), "Window: 800 x 600 points\nNothing in the window holds that text.\n");
        assert_eq!(shown(text(FRAME, &walked.elements, false, Some("password"))), "Window: 800 x 600 points\nNothing in the window holds that text.\n");
    }

    #[test]
    fn a_walk_ends_at_its_limits_and_says_so() {
        // Wide: more elements than one look lists. No element is asked for more children than one look could list, plus the one that
        // shows the cut.
        let wide = Node { children: (0..MAX_ELEMENTS + 5).map(|_| node("AXButton", "b")).collect(), ..node("AXWindow", "") };
        let fixture = Fixture::default();
        let walked = walk(&fixture, &wide, &|| false);
        assert_eq!((walked.elements.len(), walked.more), (MAX_ELEMENTS, true));
        assert!(fixture.most.borrow().iter().all(|most| *most == MAX_ELEMENTS + 1), "{:?}", fixture.most.borrow());
        let nested = Node { children: vec![Node { children: wide.children.clone(), ..node("AXGroup", "g") }], ..node("AXWindow", "") };
        let fixture = Fixture::default();
        let walked = walk(&fixture, &nested, &|| false);
        assert_eq!((walked.elements.len(), walked.more), (MAX_ELEMENTS, true));
        assert_eq!(*fixture.most.borrow(), vec![MAX_ELEMENTS + 1; MAX_ELEMENTS + 1], "the window, then each element listed");
        let exact = Node { children: (0..MAX_ELEMENTS).map(|_| node("AXButton", "b")).collect(), ..node("AXWindow", "") };
        let walked = walk(&Fixture::default(), &exact, &|| false);
        assert_eq!((walked.elements.len(), walked.more), (MAX_ELEMENTS, false));
        // Deep: a chain one longer than the depth, then exactly the depth.
        let chain =
            |length: usize| (0..length).fold(None, |child: Option<Node>, _| Some(Node { children: child.into_iter().collect(), ..node("AXGroup", "g") }));
        let deep = Node { children: chain(MAX_DEPTH + 1).into_iter().collect(), ..node("AXWindow", "") };
        let walked = walk(&Fixture::default(), &deep, &|| false);
        assert_eq!((walked.elements.len(), walked.more), (MAX_DEPTH, true));
        let fits = Node { children: chain(MAX_DEPTH).into_iter().collect(), ..node("AXWindow", "") };
        let walked = walk(&Fixture::default(), &fits, &|| false);
        assert_eq!((walked.elements.len(), walked.more), (MAX_DEPTH, false));
        // Stopped: nothing more is read once the call was stopped or its time ran out.
        let fixture = Fixture::default();
        let walked = walk(&fixture, &sign_in(), &|| true);
        assert_eq!((walked.elements.len(), walked.more), (0, true));
        assert!(fixture.read.borrow().is_empty());
    }

    #[test]
    fn roles_in_words_and_text_on_one_line() {
        for (role, words) in [
            ("AXTextField", "text field"),
            ("AXButton", "button"),
            ("AXURLField", "url field"),
            ("AXWebArea", "web area"),
            ("AXDOMIdentifier", "dom identifier"),
            ("Custom", "custom"),
            ("AX", "element"),
            ("", "element"),
            ("AXRole 4111", "element"),
            ("AXButton\nSend", "element"),
        ] {
            assert_eq!(role_words(role), words, "{role}");
        }
        let long = Element {
            role: String::from("text"),
            texts: Some(Texts { title: String::from("Line one\nLine\ttwo\u{2028}three"), description: String::new(), value: Some("ab ".repeat(100)) }),
        };
        let line = shown(text(FRAME, &[long], false, None));
        assert_eq!(line.lines().count(), 2, "one line for the window and one for the element");
        assert!(line.contains("\"Line one Line two three\""));
        assert!(line.ends_with(&format!(" = \"{}ab…\"\n", "ab ".repeat(66))), "cut at 200 code points");
    }

    #[test]
    fn a_code_under_its_label_is_masked_though_each_is_its_own_element() {
        let element = |role: &str, title: &str, value: Option<&str>| Element {
            role: String::from(role),
            texts: Some(Texts { title: String::from(title), description: String::new(), value: value.map(String::from) }),
        };
        let elements = [
            element("static text", "Your verification code", None),
            element("static text", "482913", None),
            element("text field", "Card", Some("4111 1111 1111 1111")),
        ];
        let all = shown(text(FRAME, &elements, false, None));
        assert_eq!(
            all,
            "Window: 800 x 600 points\ne1 static text \"Your verification code\"\ne2 static text \"[code]\"\ne3 text field \"Card\" = \"[card number]\"\n"
        );
        let mut result = ResultText::new();
        let line = |text: &str, y: f64| Recognized { text: String::from(text), x: 1456.0, y, width: 88.0, height: 20.0 };
        add_recognized(&mut result, &[line("Enter the code we sent", 100.0), line("482913", 130.0)]);
        assert_eq!(
            shown(result),
            "Text recognized in a picture of the window, each line with the middle of its place and its size:\n\
             \"Enter the code we sent\" at 1456,100 (88 x 20)\n\"[code]\" at 1456,130 (88 x 20)\n"
        );
    }

    #[test]
    fn recognized_text_is_read_strictly_and_placed_in_window_points() {
        let frame = Frame { x: 0.0, y: 0.0, width: 1000.0, height: 500.0 };
        // The system measures a box from the picture's bottom left; a window's points run from its top left.
        let found = json!([
            {"text": "Below", "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1},
            {"text": "Above", "x": 0.5, "y": 0.8, "width": 0.1, "height": 0.1},
        ]);
        let lines = recognized(&found, frame).expect("lines");
        let rounded = |line: &Recognized| (line.text.clone(), line.x.round(), line.y.round(), line.width.round(), line.height.round());
        assert_eq!(rounded(&lines[0]), (String::from("Above"), 550.0, 75.0, 100.0, 50.0));
        assert_eq!(rounded(&lines[1]), (String::from("Below"), 200.0, 425.0, 200.0, 50.0));
        for wrong in [
            json!({"text": "x"}),
            json!([{"text": "x", "x": 0.1, "y": 0.1, "width": 0.2}]),
            json!([{"text": 7, "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1}]),
            json!([{"text": "x", "x": 1.5, "y": 0.1, "width": 0.2, "height": 0.1}]),
            json!([{"text": "x", "x": "0.1", "y": 0.1, "width": 0.2, "height": 0.1}]),
            json!([{"text": "x", "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.1, "path": "/tmp/p.png"}]),
        ] {
            assert_eq!(recognized(&wrong, frame), None, "{wrong}");
        }
        let mut none = ResultText::new();
        add_recognized(&mut none, &[]);
        assert_eq!(shown(none), "No text was recognized in the picture of the window.\n");
    }

    #[test]
    fn boxes_are_placed_and_ordered_as_recognized_text_is() {
        // Sides in powers of two, so the two ways of measuring the same box give the same numbers to the bit.
        let frame = Frame { x: 40.0, y: 60.0, width: 1024.0, height: 512.0 };
        let line = |text: &str, x: f64, y: f64, width: f64, height: f64| Boxed { text: String::from(text), x, y, width, height };
        // "Name" is a quarter point lower than "Total", the same whole point: the two read across, as one row.
        let boxes = vec![
            line("Total", 600.0, 200.0, 128.0, 32.0),
            line("Footer", 8.0, 448.0, 64.0, 16.0),
            line("Header", 512.0, 16.0, 256.0, 24.0),
            line("Name", 40.0, 200.25, 96.0, 32.0),
            line("Side", 900.0, 100.0, 64.0, 16.0),
        ];
        // The same boxes as the Mac's text recognition gives them: parts of the picture, from its bottom left.
        let found: Vec<_> = boxes
            .iter()
            .map(|line| {
                let (x, width) = (line.x / frame.width, line.width / frame.width);
                let (y, height) = (1.0 - (line.y + line.height) / frame.height, line.height / frame.height);
                json!({"text": line.text, "x": x, "y": y, "width": width, "height": height})
            })
            .collect();
        let lines = placed(boxes);
        assert_eq!(Some(&lines), recognized(&json!(found), frame).as_ref());
        assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["Header", "Side", "Name", "Total", "Footer"]);
        assert_eq!(lines[2], Recognized { text: String::from("Name"), x: 88.0, y: 216.25, width: 96.0, height: 32.0 });
        let mut result = ResultText::new();
        add_recognized(&mut result, &lines[2..4]);
        assert!(shown(result).ends_with("\n\"Name\" at 88,216 (96 x 32)\n\"Total\" at 664,216 (128 x 32)\n"));
    }

    // A look's reasons for no picture are the device-host spec's own words: each one, in its order, and nothing more.
    #[test]
    fn the_reasons_for_no_picture_are_the_specs_own_words() {
        let spec = include_str!("../../../../../docs/specs/device-host/v1.md");
        let listed = spec.split("one line saying so:").nth(1).and_then(|rest| rest.split("Where none can be had").next()).expect("the spec's");
        let reasons = [Unpictured::Minimized, Unpictured::KeptOut, Unpictured::NoLanguage];
        assert_eq!(listed.split('`').skip(1).step_by(2).collect::<Vec<_>>(), reasons.map(Unpictured::words));
        for reason in reasons {
            let mut result = ResultText::new();
            add_unpictured(&mut result, reason);
            assert_eq!(shown(result), format!("{}\n", reason.words()), "{reason:?}");
        }
    }

    #[test]
    fn refs_expire() {
        let mut refs = Refs::default();
        let start = 1_800_000_000_000;
        refs.put("com.apple.Notes", FRAME, vec!["new note", "search"], start);
        assert_eq!(refs.get("com.apple.Notes", "e1", start), Ok(&"new note"));
        assert_eq!(refs.get("com.apple.Notes", "e2", start + REF_LIFE_MS - 1), Ok(&"search"));
        assert_eq!(refs.frame("com.apple.Notes", start + REF_LIFE_MS - 1), Ok(FRAME));
        // Two minutes on, the numbers and the window points are gone.
        assert_eq!(refs.get("com.apple.Notes", "e1", start + REF_LIFE_MS), Err(Code::StaleRef));
        assert_eq!(refs.frame("com.apple.Notes", start + REF_LIFE_MS), Err(Code::LookFirst));
        // So are they when the clock went back to before the look.
        assert_eq!(refs.get("com.apple.Notes", "e1", start - 1), Err(Code::StaleRef));
        assert_eq!(refs.frame("com.apple.Notes", start - 1), Err(Code::LookFirst));
        // A number the look didn't give, and one of another app.
        for wrong in ["e0", "e3", "e", "1", "e-1", "E1", "e1 "] {
            assert_eq!(refs.get("com.apple.Notes", wrong, start), Err(Code::StaleRef), "{wrong}");
        }
        assert_eq!(refs.get("com.apple.TextEdit", "e1", start), Err(Code::StaleRef));
        assert_eq!(refs.frame("com.apple.TextEdit", start), Err(Code::LookFirst));
        // The next look of the app replaces its numbers, and leaves another app's alone while they last.
        refs.put("com.apple.TextEdit", FRAME, vec!["document"], start + 1000);
        refs.put("com.apple.Notes", FRAME, vec!["only"], start + 2000);
        assert_eq!(refs.get("com.apple.Notes", "e1", start + 2000), Ok(&"only"));
        assert_eq!(refs.get("com.apple.Notes", "e2", start + 2000), Err(Code::StaleRef));
        assert_eq!(refs.get("com.apple.TextEdit", "e1", start + 2000), Ok(&"document"));
        // A look past its time is dropped at the next look of any app, so nothing of it is kept.
        refs.put("com.apple.Notes", FRAME, vec!["later"], start + 1000 + REF_LIFE_MS);
        assert!(!refs.looks.contains_key("com.apple.TextEdit"));
    }
}
