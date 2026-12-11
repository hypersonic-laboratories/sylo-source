//! The accessibility tree as plain nodes, and the walk that makes them with limits. Pure: a `Source` gives a node's facts and its children,
//! so the bounds, the order and what is never read (a password field's text) are tested on every system with a fixture.

/// A rectangle in screen coordinates, in pixels from the top left of the screen (X11's root window and AT-SPI's `SCREEN` coordinates).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }

    pub const fn middle(&self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }

    /// Whether the rectangle has an area. AT-SPI gives `-1` sizes, or a zero rectangle, for a node that is not drawn.
    pub const fn is_drawn(&self) -> bool {
        self.width > 0 && self.height > 0
    }
}

/// The states of a node that the hands read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct States {
    pub focused: bool,
    pub focusable: bool,
    pub enabled: bool,
    pub showing: bool,
    pub editable: bool,
    pub checked: bool,
    pub selected: bool,
    pub active: bool,
    /// A dialog's default button, which Return presses.
    pub default_button: bool,
}

/// What a node says of itself, read once.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Info {
    /// AT-SPI's own non-localized role name, such as `push button`.
    pub role: String,
    /// The role's number (`AtspiRole`), which the password check is made on.
    pub role_id: i32,
    pub name: String,
    pub description: String,
    pub value: Option<String>,
    pub bounds: Option<Rect>,
    pub states: States,
    /// The names of the node's actions, such as `click` or `press`.
    pub actions: Vec<String>,
}

/// `AtspiRole`'s numbers that the hands care about (atspi-constants.h).
pub mod role {
    pub const PASSWORD_TEXT: i32 = 40;
    pub const APPLICATION: i32 = 75;
    pub const FRAME: i32 = 23;
    pub const DIALOG: i32 = 16;
    pub const WINDOW: i32 = 69;
    pub const ALERT: i32 = 2;
    pub const FILE_CHOOSER: i32 = 19;
    pub const PUSH_BUTTON: i32 = 43;
    pub const PANEL: i32 = 39;
    pub const MENU_BAR: i32 = 34;
    pub const MENU: i32 = 33;
    pub const MENU_ITEM: i32 = 35;
    pub const ENTRY: i32 = 79;
    pub const TEXT: i32 = 61;
    pub const PARAGRAPH: i32 = 73;
    pub const TERMINAL: i32 = 60;
    pub const COMBO_BOX: i32 = 11;
    pub const SPIN_BUTTON: i32 = 52;
    pub const DOCUMENT_FRAME: i32 = 82;
}

impl Info {
    /// A password field: its text is never read, and never typed into.
    pub fn is_password(&self) -> bool {
        self.role_id == role::PASSWORD_TEXT || self.role == "password text"
    }

    /// A window the person can work in: a frame, a dialog, an alert, a file chooser or a plain window.
    pub const fn is_window(&self) -> bool {
        matches!(self.role_id, role::FRAME | role::DIALOG | role::WINDOW | role::ALERT | role::FILE_CHOOSER)
    }

    /// A node that takes typed text.
    pub const fn takes_text(&self) -> bool {
        self.states.editable || matches!(self.role_id, role::ENTRY | role::TEXT | role::PARAGRAPH | role::TERMINAL | role::PASSWORD_TEXT | role::SPIN_BUTTON)
    }

    /// A node a click presses: a button, or anything with a click-like action.
    pub fn is_button(&self) -> bool {
        self.role_id == role::PUSH_BUTTON || self.role == "push button" || self.role == "button"
    }

    /// The name of the action a plain click does (`click`, `press`, `activate`, `jump`), if the node has one.
    pub fn press_action(&self) -> Option<usize> {
        const CLICKS: [&str; 5] = ["click", "press", "activate", "jump", "open"];
        CLICKS.iter().find_map(|wanted| self.actions.iter().position(|action| action.eq_ignore_ascii_case(wanted)))
    }
}

/// The role as the Mac's accessibility writes it (`AXButton`, `AXTextField`), which the portable look turns into the words the model reads
/// (`outline::walk`): the Mac's own words for the roles both systems have, and AT-SPI's role name in CamelCase for the rest. A password field
/// is `AXSecureTextField`, which the portable walk reads nothing of, exactly as on the Mac.
pub fn ax_role(role_name: &str, role_id: i32) -> String {
    if role_id == role::PASSWORD_TEXT || role_name == "password text" {
        return String::from("AXSecureTextField");
    }
    let like_the_mac = match role_name {
        "push button" => "AXButton",
        "entry" | "text" => "AXTextField",
        "label" | "static" => "AXStaticText",
        "page tab" => "AXTab",
        "page tab list" => "AXTabGroup",
        "frame" | "window" => "AXWindow",
        "panel" | "filler" | "grouping" => "AXGroup",
        "tool bar" => "AXToolbar",
        "scroll pane" => "AXScrollArea",
        "list box" => "AXList",
        "spin button" => "AXIncrementor",
        "combo box" => "AXComboBox",
        "popup menu" => "AXMenu",
        _ => "",
    };
    if !like_the_mac.is_empty() {
        return String::from(like_the_mac);
    }
    let mut role = String::from("AX");
    for word in role_name.split(|c: char| !c.is_ascii_alphabetic()).filter(|word| !word.is_empty()) {
        let mut letters = word.chars();
        if let Some(first) = letters.next() {
            role.push(first.to_ascii_uppercase());
            role.extend(letters.map(|c| c.to_ascii_lowercase()));
        }
    }
    role
}

/// Where facts about nodes come from: AT-SPI live, or a fixture in the tests.
pub trait Source {
    type Node;
    /// Everything about a node, except a password field's text, which an implementation never reads: `info` is asked first, and `children`
    /// and the text are skipped for a password field by `walk`.
    fn info(&self, node: &Self::Node) -> Info;
    /// The node's first children, at most `most`.
    fn children(&self, node: &Self::Node, most: usize) -> Vec<Self::Node>;
}

/// A node that only lays out its children: a group or panel with no name, no description, no action and no focus. GTK4 puts several of these
/// between a window and each button, which would use up the walk's depth and element limits before the buttons are reached.
pub fn is_passthrough(info: &Info) -> bool {
    matches!(info.role.as_str(), "panel" | "filler" | "section" | "generic" | "grouping")
        && info.name.is_empty()
        && info.description.is_empty()
        && info.actions.is_empty()
        && !info.states.focusable
        && info.value.is_none()
}

/// The children of `node`, with each pass-through child replaced by its own children (and theirs, to `depth` levels), at most `most` of them.
pub fn flatten<S: Source>(source: &S, node: &S::Node, most: usize, depth: usize) -> Vec<S::Node> {
    let mut found = Vec::new();
    for child in source.children(node, most) {
        if found.len() >= most {
            break;
        }
        if depth > 0 && is_passthrough(&source.info(&child)) {
            found.extend(flatten(source, &child, most - found.len(), depth - 1));
        } else {
            found.push(child);
        }
    }
    found.truncate(most);
    found
}

/// How much one walk takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub depth: usize,
    pub nodes: usize,
    pub children: usize,
}

impl Limits {
    pub const DEFAULT: Self = Self { depth: 12, nodes: 400, children: 401 };
}

/// One node of a walk, with where its parent is in the list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plain {
    pub info: Info,
    pub depth: usize,
    /// The index of the parent in the walk's list; `None` for a child of the walked node.
    pub parent: Option<usize>,
}

/// A walk's nodes in reading order (each before its children), and whether a limit left some out.
#[derive(Debug)]
pub struct Walked<N> {
    pub nodes: Vec<Plain>,
    pub handles: Vec<N>,
    pub more: bool,
}

/// Walks the nodes under `root`, each before its children, up to the limits. A password field is listed and nothing is read under it: its
/// `info` has no value, and its children aren't asked for.
pub fn walk<S: Source>(source: &S, root: &S::Node, limits: Limits, stop: &dyn Fn() -> bool) -> Walked<S::Node> {
    let mut walked = Walked { nodes: Vec::new(), handles: Vec::new(), more: false };
    let mut waiting: Vec<(S::Node, usize, Option<usize>)> = source.children(root, limits.children).into_iter().rev().map(|node| (node, 1, None)).collect();
    while let Some((node, depth, parent)) = waiting.pop() {
        if walked.nodes.len() >= limits.nodes || stop() {
            walked.more = true;
            break;
        }
        let mut info = source.info(&node);
        let index = walked.nodes.len();
        if info.is_password() {
            info.value = None;
        } else {
            let children = source.children(&node, limits.children);
            if depth < limits.depth {
                waiting.extend(children.into_iter().rev().map(|child| (child, depth + 1, Some(index))));
            } else if !children.is_empty() {
                walked.more = true;
            }
        }
        walked.nodes.push(Plain { info, depth, parent });
        walked.handles.push(node);
    }
    walked
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::{Info, Limits, Rect, Source, States, ax_role, flatten, role, walk};

    #[derive(Clone)]
    struct Fake {
        role_id: i32,
        name: &'static str,
        value: Option<&'static str>,
        kids: Vec<Self>,
    }

    fn fake(role_id: i32, name: &'static str, kids: Vec<Fake>) -> Fake {
        Fake { role_id, name, value: None, kids }
    }

    #[derive(Default)]
    struct Fixture {
        opened: RefCell<Vec<&'static str>>,
    }

    impl Source for Fixture {
        type Node = Fake;

        fn info(&self, node: &Fake) -> Info {
            Info {
                role: String::from(if node.role_id == role::PANEL { "panel" } else { "" }),
                role_id: node.role_id,
                name: String::from(node.name),
                value: node.value.map(String::from),
                ..Info::default()
            }
        }

        fn children(&self, node: &Fake, most: usize) -> Vec<Fake> {
            self.opened.borrow_mut().push(node.name);
            node.kids.iter().take(most).cloned().collect()
        }
    }

    fn names(walked: &super::Walked<Fake>) -> Vec<&str> {
        walked.nodes.iter().map(|plain| plain.info.name.as_str()).collect()
    }

    #[test]
    fn nodes_come_in_reading_order_with_their_parents() {
        let root = fake(
            role::FRAME,
            "win",
            vec![fake(role::PANEL, "a", vec![fake(role::PUSH_BUTTON, "a1", vec![]), fake(role::PUSH_BUTTON, "a2", vec![])]), fake(role::PANEL, "b", vec![])],
        );
        let walked = walk(&Fixture::default(), &root, Limits::DEFAULT, &|| false);
        assert_eq!(names(&walked), ["a", "a1", "a2", "b"]);
        assert_eq!(walked.nodes.iter().map(|plain| plain.parent).collect::<Vec<_>>(), [None, Some(0), Some(0), None]);
        assert_eq!(walked.nodes.iter().map(|plain| plain.depth).collect::<Vec<_>>(), [1, 2, 2, 1]);
        assert!(!walked.more);
    }

    #[test]
    fn the_walk_stops_at_its_limits_and_says_so() {
        let wide = fake(0, "root", (0..10).map(|_| fake(0, "x", vec![])).collect());
        let walked = walk(&Fixture::default(), &wide, Limits { depth: 3, nodes: 4, children: 100 }, &|| false);
        assert_eq!(walked.nodes.len(), 4);
        assert!(walked.more);
        let deep = fake(0, "root", vec![fake(0, "l1", vec![fake(0, "l2", vec![fake(0, "l3", vec![])])])]);
        let walked = walk(&Fixture::default(), &deep, Limits { depth: 2, nodes: 100, children: 100 }, &|| false);
        assert_eq!(names(&walked), ["l1", "l2"]);
        assert!(walked.more, "l2 has a child below the depth limit");
        let stopped = walk(&Fixture::default(), &deep, Limits::DEFAULT, &|| true);
        assert!(stopped.nodes.is_empty() && stopped.more);
    }

    #[test]
    fn a_password_field_is_listed_and_nothing_under_or_in_it_is_read() {
        let mut password = fake(role::PASSWORD_TEXT, "Password", vec![fake(0, "secret child", vec![])]);
        password.value = Some("hunter2");
        let root = fake(role::FRAME, "win", vec![password, fake(role::ENTRY, "Name", vec![])]);
        let fixture = Fixture::default();
        let walked = walk(&fixture, &root, Limits::DEFAULT, &|| false);
        assert_eq!(names(&walked), ["Password", "Name"]);
        assert_eq!(walked.nodes[0].info.value, None, "no value of a password field");
        assert!(!fixture.opened.borrow().contains(&"Password"), "its children are never asked for");
        assert!(walked.nodes[0].info.is_password());
    }

    #[test]
    fn layout_only_containers_are_flattened_but_named_ones_and_buttons_stay() {
        let layout = |kids| Fake { role_id: role::PANEL, name: "", value: None, kids };
        let button = |name| fake(role::PUSH_BUTTON, name, vec![]);
        let root = fake(
            role::FRAME,
            "win",
            vec![layout(vec![layout(vec![layout(vec![button("a"), button("b")])]), button("c")]), fake(role::PANEL, "Toolbar", vec![button("d")])],
        );
        // The fixture gives every panel the role name "panel" through `info`.
        let kids = flatten(&Fixture::default(), &root, 50, 8);
        assert_eq!(kids.iter().map(|kid| kid.name).collect::<Vec<_>>(), ["a", "b", "c", "Toolbar"], "anonymous panels vanish, a named one stays");
        assert_eq!(flatten(&Fixture::default(), &root, 2, 8).len(), 2, "at most `most`");
        let shallow = flatten(&Fixture::default(), &root, 50, 1);
        assert_eq!(shallow.len(), 3, "to the depth asked: one layer is flattened, the next stays as a node");
    }

    #[test]
    fn roles_read_as_the_macs_words_do() {
        assert_eq!(ax_role("push button", 43), "AXButton");
        assert_eq!(ax_role("password text", 40), "AXSecureTextField");
        assert_eq!(ax_role("entry", 79), "AXTextField");
        assert_eq!(ax_role("table column header", 57), "AXTableColumnHeader");
        assert_eq!(ax_role("radio menu item", 45), "AXRadioMenuItem");
        assert_eq!(ax_role("", 0), "AX");
        // A password is known by its number even when the toolkit gives it another name.
        assert_eq!(ax_role("entry", 40), "AXSecureTextField");
    }

    #[test]
    fn rectangles_and_roles() {
        let rect = Rect { x: 10, y: 20, width: 100, height: 40 };
        assert!(rect.contains(10, 20) && rect.contains(109, 59) && !rect.contains(110, 20) && !rect.contains(9, 20));
        assert_eq!(rect.middle(), (60, 40));
        assert!(rect.is_drawn() && !Rect { width: -1, height: -1, ..rect }.is_drawn());
        let button = Info { role_id: role::PUSH_BUTTON, actions: vec![String::from("click")], ..Info::default() };
        assert!(button.is_button() && !button.takes_text() && button.press_action() == Some(0));
        let entry = Info { role_id: role::ENTRY, states: States::default(), ..Info::default() };
        assert!(entry.takes_text() && entry.press_action().is_none());
        assert!(Info { role_id: role::DIALOG, ..Info::default() }.is_window());
    }
}
