//! The guide over System Settings (pure): what the card says at each moment, where the card and the arrow go, and which switch in System
//! Settings' own accessibility tree is Sylo's. The Mac's side (`macos::guide`) reads the window and the tree and draws the panels; every
//! decision they carry out is made here, so it is tested on every system.
//!
//! The guide only ever points. It never presses a switch, types, or reads anything of System Settings but where a switch is and whether it
//! is on, and its words are fixed in copy/en.json: the page names a pane, never a sentence.

use super::commands::Pane;
use super::copy;
use super::outline::Frame;

/// The panes the guide has anything to say about: the three whose switch lives in a list of apps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Accessibility,
    ScreenRecording,
    FullDiskAccess,
}

impl Kind {
    pub const ALL: [Self; 3] = [Self::Accessibility, Self::ScreenRecording, Self::FullDiskAccess];

    /// The guide for this pane, or `None` for a pane that has no list of apps to point into.
    pub const fn of(pane: Pane) -> Option<Self> {
        match pane {
            Pane::Accessibility => Some(Self::Accessibility),
            Pane::ScreenRecording => Some(Self::ScreenRecording),
            Pane::FullDiskAccess => Some(Self::FullDiskAccess),
            Pane::Calendars | Pane::Contacts | Pane::FilesAndFolders => None,
        }
    }

    /// Screen Recording and Full Disk Access reach a program only once it starts again; Accessibility reaches it at once.
    pub const fn needs_reopen(self) -> bool {
        !matches!(self, Self::Accessibility)
    }

    /// Whether a window's title names this pane, as System Settings words it in English ("Accessibility", "Screen & System Audio Recording",
    /// "Full Disk Access"). A title in another language names none, and then the guide only offers the drag: it never reads a list it can't
    /// tell is the right one.
    pub fn titled(self, title: &str) -> bool {
        let title = title.to_lowercase();
        match self {
            Self::Accessibility => title.contains("accessibility"),
            Self::ScreenRecording => title.contains("screen") && title.contains("record"),
            Self::FullDiskAccess => title.contains("full disk"),
        }
    }

    const fn key(self) -> &'static str {
        match self {
            Self::Accessibility => "accessibility",
            Self::ScreenRecording => "screen_recording",
            Self::FullDiskAccess => "full_disk",
        }
    }
}

/// What the card is doing now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Sylo's switch was found: the arrow and the ring sit on it.
    Point,
    /// It was not (not in the list yet, or the list can't be read): the card carries Sylo's icon to drag into the list.
    Drag,
    /// The switch is on and nothing more is needed.
    Done,
    /// The switch is on, and Sylo has to start again to use it.
    Reopen,
}

/// What the guide has read of the Mac this moment.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Seen {
    /// The system says the permission is granted to this program now.
    pub granted: bool,
    /// Where Sylo's switch is, in global points, when System Settings' tree could be read and held exactly one row for Sylo.
    pub switch: Option<Frame>,
    /// Whether that switch is on, as the row says.
    pub on: Option<bool>,
}

/// The stage the card is in. What System Settings' own row says is the word when it can be read, as the person just set it there:
/// Screen Recording and Full Disk Access go on reading as granted until the program starts again, even after the row is turned off, and
/// read as granted only once it has started again after the row is turned on. When the row can't be read, the system's answer stands.
pub fn stage(kind: Kind, seen: &Seen) -> Stage {
    match (seen.on, seen.granted) {
        // On in the list, and the system agrees: done, whether or not Sylo has started again since.
        (Some(true) | None, true) => Stage::Done,
        // On in the list, and the system doesn't say so yet: for these two, Sylo has to start again.
        (Some(true), false) if kind.needs_reopen() => Stage::Reopen,
        (Some(true), false) => Stage::Done,
        (_, _) if seen.switch.is_some() => Stage::Point,
        _ => Stage::Drag,
    }
}

/// The card's words for a stage.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    pub title: String,
    pub line: String,
    /// Whether the card carries Sylo's icon as a drag source.
    pub drag: bool,
    /// Whether the card shows a tick (the permission is on).
    pub tick: bool,
    /// A button's label: Reopen, once the permission is on and needs it.
    pub button: Option<String>,
}

/// The card's words for `kind` at `stage`; `app` is what the list calls Sylo.
pub fn card(kind: Kind, stage: Stage, app: &str) -> Card {
    let pane = pane_name(kind);
    let values = [("app", app), ("pane", pane.as_str())];
    match stage {
        Stage::Point => Card {
            title: copy::fill("guide.point.title", &values),
            line: copy::fill(&format!("guide.point.{}", kind.key()), &values),
            drag: true,
            tick: false,
            button: None,
        },
        Stage::Drag => {
            Card { title: copy::fill("guide.drag.title", &values), line: copy::fill("guide.drag.line", &values), drag: true, tick: false, button: None }
        }
        Stage::Done => {
            Card { title: copy::fill("guide.done.title", &values), line: copy::fill("guide.done.line", &values), drag: false, tick: true, button: None }
        }
        Stage::Reopen => Card {
            title: copy::fill("guide.done.title", &values),
            line: copy::fill("guide.reopen.line", &values),
            drag: false,
            tick: true,
            button: Some(copy::fill("guide.reopen.button", &values)),
        },
    }
}

/// The arrow's label.
pub fn arrow_label() -> String {
    copy::template("guide.arrow").to_owned()
}

/// What the card's close button says to a screen reader.
pub fn close_label() -> String {
    copy::template("guide.close").to_owned()
}

fn pane_name(kind: Kind) -> String {
    copy::template(&format!("guide.pane.{}", kind.key())).to_owned()
}

/// The keys of copy/en.json the guide reads, each with the placeholders it fills.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    let mut keys: Vec<(String, Vec<&'static str>)> = vec![
        ("guide.point.title".into(), vec!["app"]),
        ("guide.drag.title".into(), vec!["app"]),
        ("guide.drag.line".into(), vec!["app"]),
        ("guide.done.title".into(), vec!["pane"]),
        ("guide.done.line".into(), vec![]),
        ("guide.reopen.line".into(), vec!["app"]),
        ("guide.reopen.button".into(), vec!["app"]),
        ("guide.arrow".into(), vec![]),
        ("guide.close".into(), vec![]),
    ];
    for kind in Kind::ALL {
        keys.push((format!("guide.point.{}", kind.key()), vec!["app"]));
        keys.push((format!("guide.pane.{}", kind.key()), vec![]));
    }
    keys
}

// ---- where things go ------------------------------------------------------------------------------------------------------------------

/// How wide and tall the card is.
pub const CARD: (f64, f64) = (500.0, 84.0);
/// How far the card stands from the window, and the pieces from the screen's and window's edge.
const GAP: f64 = 10.0;
const MARGIN: f64 = 12.0;
/// The label beside the arrow, and the arrow itself.
pub const LABEL: (f64, f64) = (136.0, 30.0);
pub const ARROW: (f64, f64) = (40.0, 24.0);
/// How far the ring stands off the switch on every side (across, down).
const RING_PAD: (f64, f64) = (10.0, 7.0);
const LINK: f64 = 6.0;

/// The pieces of the pointer, in global points from the top left of the main display, and each inside the pointer's own frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pointer {
    /// The panel that holds the ring, the label and the arrow.
    pub frame: Frame,
    /// Each piece, relative to `frame`'s top left.
    pub ring: Frame,
    pub label: Frame,
    pub arrow: Frame,
}

/// Where the card and the pointer go.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub card: Frame,
    pub pointer: Option<Pointer>,
}

/// The card sits just under System Settings' window, centred, or inside its foot where the screen has no room below; the pointer, when the
/// switch is known and inside the window, is a ring round it with its label and arrow to its left.
pub fn place(window: Frame, screen: Frame, switch: Option<Frame>) -> Placement {
    let width = CARD.0.min(screen.width - 2.0 * MARGIN).max(0.0);
    let centred = window.x + (window.width - width) / 2.0;
    let x = centred.clamp(screen.x + MARGIN, (screen.x + screen.width - MARGIN - width).max(screen.x + MARGIN));
    let below = window.y + window.height + GAP;
    let y = if below + CARD.1 + MARGIN <= screen.y + screen.height { below } else { (window.y + window.height - CARD.1 - MARGIN).max(screen.y + MARGIN) };
    Placement { card: Frame { x, y, width, height: CARD.1 }, pointer: switch.and_then(|switch| pointer(window, switch)) }
}

/// The screen the window mostly lies on, among `screens`: the one its overlap is greatest with. `None` for no screens, or a window on none.
pub fn screen_of(window: Frame, screens: &[Frame]) -> Option<usize> {
    let overlap = |screen: &Frame| {
        let across = (window.x + window.width).min(screen.x + screen.width) - window.x.max(screen.x);
        let down = (window.y + window.height).min(screen.y + screen.height) - window.y.max(screen.y);
        if across > 0.0 && down > 0.0 { across * down } else { 0.0 }
    };
    screens
        .iter()
        .enumerate()
        .map(|(index, screen)| (index, overlap(screen)))
        .filter(|(_, area)| *area > 0.0)
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(index, _)| index)
}

fn pointer(window: Frame, switch: Frame) -> Option<Pointer> {
    let inside = switch.x >= window.x
        && switch.y >= window.y
        && switch.x + switch.width <= window.x + window.width
        && switch.y + switch.height <= window.y + window.height;
    if !inside {
        return None;
    }
    let ring = Frame { x: switch.x - RING_PAD.0, y: switch.y - RING_PAD.1, width: switch.width + 2.0 * RING_PAD.0, height: switch.height + 2.0 * RING_PAD.1 };
    // To the ring's left: the arrow touching the ring, the label before it. Where the window has no room for the pair there, none is drawn.
    let room = ring.x - window.x - MARGIN;
    if room < LABEL.0 + ARROW.0 + LINK {
        return None;
    }
    let mid = ring.y + ring.height / 2.0;
    let arrow = Frame { x: ring.x - LINK - ARROW.0, y: mid - ARROW.1 / 2.0, width: ARROW.0, height: ARROW.1 };
    let label = Frame { x: arrow.x - LINK - LABEL.0, y: mid - LABEL.1 / 2.0, width: LABEL.0, height: LABEL.1 };
    let left = label.x.min(ring.x);
    let top = label.y.min(ring.y);
    let right = (ring.x + ring.width).max(arrow.x + arrow.width);
    let bottom = (ring.y + ring.height).max(label.y + label.height);
    let frame = Frame { x: left, y: top, width: right - left, height: bottom - top };
    let rel = |f: Frame| Frame { x: f.x - frame.x, y: f.y - frame.y, width: f.width, height: f.height };
    Some(Pointer { frame, ring: rel(ring), label: rel(label), arrow: rel(arrow) })
}

// ---- which switch is Sylo's -----------------------------------------------------------------------------------------------------------

/// One element of System Settings' tree, as the Mac's side reads it: only what the guide asks of it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Snap {
    pub role: String,
    pub subrole: String,
    /// Its title, description and value: what it says of itself.
    pub texts: Vec<String>,
    /// Whether it reads on, for a switch.
    pub on: Option<bool>,
    pub frame: Option<Frame>,
    pub kids: Vec<Snap>,
}

/// A switch found, and whether it reads on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Found {
    pub frame: Frame,
    pub on: Option<bool>,
}

fn is_switch(node: &Snap) -> bool {
    matches!(node.role.as_str(), "AXSwitch" | "AXToggle") || (node.role == "AXCheckBox" && node.subrole == "AXSwitch")
}

fn says(node: &Snap, name: &str) -> bool {
    let name = name.trim();
    !name.is_empty() && node.texts.iter().any(|text| text.trim().eq_ignore_ascii_case(name))
}

/// The part of System Settings' windows that shows this pane: the windows titled for it and nothing else, so a list the person moved on to
/// (another pane, or the same name in Login Items) is never read for this one.
pub fn pane_of(snap: &Snap, kind: Kind) -> Snap {
    Snap {
        role: snap.role.clone(),
        kids: snap.kids.iter().filter(|window| window.texts.iter().any(|title| kind.titled(title))).cloned().collect(),
        ..Snap::default()
    }
}

/// Whether any window of the read shows this pane: false once the person has moved on to another page, when the guide has nothing to say.
pub fn on_pane(snap: &Snap, kind: Kind) -> bool {
    snap.kids.iter().any(|window| window.texts.iter().any(|title| kind.titled(title)))
}

/// The switch in the row that names the app (`names`: what the list calls it): the one switch of the smallest element that holds both the
/// name and exactly one switch. Two rows that name the app, or a name with no switch beside it, find none, so the guide never points at a
/// row it can't tell is Sylo's.
pub fn find_switch(root: &Snap, names: &[&str]) -> Option<Found> {
    let mut found = Vec::new();
    scan(root, names, &mut found);
    if found.len() == 1 { found[0] } else { None }
}

// What a subtree holds: its switches, and whether the name is said somewhere in it. A row is the smallest element holding both the name and
// one switch; once a row is found, nothing above it is a row of its own.
// A switch with no frame still counts as a switch, so a row never passes for another app's by having two of them; it just can't be pointed at.
fn scan(node: &Snap, names: &[&str], found: &mut Vec<Option<Found>>) -> (Vec<Option<Found>>, bool) {
    let mut switches: Vec<Option<Found>> = Vec::new();
    let mut named = names.iter().any(|name| says(node, name));
    let before = found.len();
    for kid in &node.kids {
        let (inner, said) = scan(kid, names, found);
        switches.extend(inner);
        named |= said;
    }
    if is_switch(node) {
        switches.push(node.frame.map(|frame| Found { frame, on: node.on }));
    }
    if found.len() == before && named && switches.len() == 1 {
        found.push(switches[0]);
    }
    (switches, named)
}

#[cfg(test)]
mod tests {
    use super::{ARROW, CARD, Found, Kind, LABEL, Seen, Snap, Stage, card, copy_keys, find_switch, on_pane, pane_of, place, screen_of, stage};
    use crate::hands::commands::Pane;
    use crate::hands::outline::Frame;

    const fn f(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    fn node(role: &str, texts: &[&str], frame: Option<Frame>, kids: Vec<Snap>) -> Snap {
        Snap { role: role.into(), subrole: String::new(), texts: texts.iter().map(|t| (*t).into()).collect(), on: None, frame, kids }
    }

    fn switch(frame: Frame, on: bool) -> Snap {
        Snap { role: "AXCheckBox".into(), subrole: "AXSwitch".into(), texts: vec![], on: Some(on), frame: Some(frame), kids: vec![] }
    }

    fn row(name: &str, y: f64, on: bool) -> Snap {
        node(
            "AXGroup",
            &[],
            Some(f(0.0, y, 400.0, 30.0)),
            vec![node("AXStaticText", &[name], Some(f(10.0, y, 60.0, 20.0)), vec![]), switch(f(360.0, y + 5.0, 30.0, 18.0), on)],
        )
    }

    #[test]
    fn a_row_with_a_switch_that_has_no_frame_is_still_a_row_of_two_and_finds_none() {
        let mut other = switch(f(360.0, 5.0, 30.0, 18.0), true);
        other.frame = None;
        let both = node("AXGroup", &[], None, vec![node("AXStaticText", &["Sylo"], None, vec![]), switch(f(360.0, 40.0, 30.0, 18.0), false), other]);
        assert_eq!(find_switch(&node("AXWindow", &[], None, vec![both]), &["Sylo"]), None);
    }

    #[test]
    fn only_the_windows_titled_for_the_pane_are_read() {
        assert!(Kind::Accessibility.titled("Accessibility") && Kind::FullDiskAccess.titled("Full Disk Access"));
        assert!(Kind::ScreenRecording.titled("Screen & System Audio Recording") && Kind::ScreenRecording.titled("Screen Recording"));
        assert!(!Kind::ScreenRecording.titled("Accessibility") && !Kind::Accessibility.titled("Login Items & Extensions"));
        let mut other = node("AXWindow", &["Login Items & Extensions"], None, vec![row("Sylo", 0.0, true)]);
        other.role = "AXWindow".into();
        let mut here = node("AXWindow", &["Accessibility"], None, vec![row("Sylo", 100.0, false)]);
        here.role = "AXWindow".into();
        let both = node("AXApplication", &[], None, vec![other.clone(), here]);
        assert_eq!(find_switch(&pane_of(&both, Kind::Accessibility), &["Sylo"]).map(|found| found.on), Some(Some(false)));
        // Another pane's list is never taken for this one's.
        assert_eq!(find_switch(&pane_of(&node("AXApplication", &[], None, vec![other.clone()]), Kind::ScreenRecording), &["Sylo"]), None);
        assert!(!on_pane(&node("AXApplication", &[], None, vec![other]), Kind::ScreenRecording) && on_pane(&both, Kind::Accessibility));
    }

    #[test]
    fn only_three_panes_have_a_guide_and_two_need_a_reopen() {
        let guided: Vec<Pane> = Pane::ALL.into_iter().filter(|pane| Kind::of(*pane).is_some()).collect();
        assert_eq!(guided, [Pane::Accessibility, Pane::ScreenRecording, Pane::FullDiskAccess]);
        assert!(!Kind::Accessibility.needs_reopen());
        assert!(Kind::ScreenRecording.needs_reopen() && Kind::FullDiskAccess.needs_reopen());
    }

    #[test]
    fn the_stage_follows_what_was_read() {
        let found = f(360.0, 5.0, 30.0, 18.0);
        let sees = |granted, switch, on| Seen { granted, switch, on };
        assert_eq!(stage(Kind::Accessibility, &sees(false, None, None)), Stage::Drag, "no row: drag the icon");
        assert_eq!(stage(Kind::Accessibility, &sees(false, Some(found), Some(false))), Stage::Point);
        assert_eq!(stage(Kind::Accessibility, &sees(true, Some(found), Some(true))), Stage::Done);
        assert_eq!(stage(Kind::Accessibility, &sees(true, None, None)), Stage::Done, "a row that can't be read: the system's answer");
        assert_eq!(stage(Kind::ScreenRecording, &sees(false, Some(found), Some(true))), Stage::Reopen, "the row reads on before the system says so");
        assert_eq!(
            stage(Kind::ScreenRecording, &sees(true, Some(found), Some(true))),
            Stage::Done,
            "and once Sylo has started again, there is nothing more to do"
        );
        assert_eq!(stage(Kind::FullDiskAccess, &sees(true, None, None)), Stage::Done);
        assert_eq!(stage(Kind::FullDiskAccess, &sees(false, None, None)), Stage::Drag);
        assert_eq!(
            stage(Kind::ScreenRecording, &sees(true, Some(found), Some(false))),
            Stage::Point,
            "turned off, though the system reads it as on until Sylo starts again"
        );
        assert_eq!(stage(Kind::ScreenRecording, &sees(false, Some(found), None)), Stage::Point, "a switch that can't say stays to be turned on");
    }

    #[test]
    fn the_card_says_what_to_do_and_then_what_happened() {
        let point = card(Kind::ScreenRecording, Stage::Point, "Sylo");
        assert_eq!(point.title, "Turn on Sylo");
        assert!(point.drag && !point.tick && point.button.is_none());
        let drag = card(Kind::Accessibility, Stage::Drag, "Sylo");
        assert_eq!(drag.title, "Turn on Sylo");
        let done = card(Kind::Accessibility, Stage::Done, "Sylo");
        assert!(done.tick && !done.drag && done.button.is_none());
        assert_eq!(done.title, "Accessibility is on");
        let reopen = card(Kind::ScreenRecording, Stage::Reopen, "Sylo");
        assert_eq!(reopen.title, "Screen Recording is on");
        assert_eq!(reopen.button.as_deref(), Some("Reopen Sylo"));
        for kind in Kind::ALL {
            for stage in [Stage::Point, Stage::Drag, Stage::Done, Stage::Reopen] {
                let said = card(kind, stage, "Sylo");
                assert!(!said.title.contains('{') && !said.line.contains('{'), "{kind:?} {stage:?}");
                assert!(!said.title.is_empty() && !said.line.is_empty(), "{kind:?} {stage:?}");
            }
        }
    }

    #[test]
    fn every_key_the_guide_reads_is_listed() {
        let listed: Vec<String> = copy_keys().into_iter().map(|(key, _)| key).collect();
        for kind in Kind::ALL {
            assert!(listed.contains(&format!("guide.point.{}", kind.key())), "{kind:?}");
            assert!(listed.contains(&format!("guide.pane.{}", kind.key())), "{kind:?}");
        }
        assert_eq!(listed.len(), 9 + 2 * Kind::ALL.len());
    }

    #[test]
    fn the_card_sits_under_the_window_or_inside_its_foot() {
        let screen = f(0.0, 0.0, 1440.0, 900.0);
        let window = f(300.0, 100.0, 800.0, 560.0);
        let under = place(window, screen, None);
        assert_eq!(under.card.y, 100.0 + 560.0 + 10.0);
        assert_eq!(under.card.x, 300.0 + (800.0 - CARD.0) / 2.0);
        assert!(under.pointer.is_none());
        // a window that runs to the screen's foot: the card goes inside it
        let tall = place(f(300.0, 40.0, 800.0, 840.0), screen, None);
        assert_eq!(tall.card.y, 40.0 + 840.0 - CARD.1 - 12.0);
        // a window at the screen's edge: the card stays on the screen
        let edge = place(f(-200.0, 100.0, 400.0, 300.0), screen, None);
        assert!(edge.card.x >= 12.0 && edge.card.x + edge.card.width <= 1440.0 - 12.0);
    }

    #[test]
    fn the_pointer_rings_the_switch_with_its_label_and_arrow_to_its_left() {
        let screen = f(0.0, 0.0, 1440.0, 900.0);
        let window = f(300.0, 100.0, 800.0, 560.0);
        let switch = f(1010.0, 300.0, 38.0, 22.0);
        let placed = place(window, screen, Some(switch)).pointer.expect("a pointer");
        let abs = |inner: Frame| f(placed.frame.x + inner.x, placed.frame.y + inner.y, inner.width, inner.height);
        let (ring, label, arrow) = (abs(placed.ring), abs(placed.label), abs(placed.arrow));
        assert!(ring.x < switch.x && ring.y < switch.y && ring.x + ring.width > switch.x + switch.width, "the ring holds the switch");
        assert_eq!((arrow.width, arrow.height, label.width, label.height), (ARROW.0, ARROW.1, LABEL.0, LABEL.1));
        assert!(label.x + label.width < arrow.x && arrow.x + arrow.width < ring.x, "label, arrow, ring in a line, pointing right");
        assert!((arrow.y + arrow.height / 2.0 - (ring.y + ring.height / 2.0)).abs() < 0.001, "level with the switch");
        assert!(placed.frame.x >= window.x && placed.frame.x + placed.frame.width <= window.x + window.width, "inside the window");
        // a switch outside the window, or too near its left edge for the label, is not pointed at
        assert!(place(window, screen, Some(f(1200.0, 300.0, 38.0, 22.0))).pointer.is_none());
        assert!(place(window, screen, Some(f(310.0, 300.0, 38.0, 22.0))).pointer.is_none());
    }

    #[test]
    fn sylos_switch_is_the_one_in_its_own_row() {
        let list = node("AXList", &[], None, vec![row("Alfred", 0.0, true), row("Sylo", 40.0, false), row("Terminal", 80.0, true)]);
        let root = node("AXWindow", &[], None, vec![list]);
        assert_eq!(find_switch(&root, &["Sylo"]), Some(Found { frame: f(360.0, 45.0, 30.0, 18.0), on: Some(false) }));
        assert_eq!(find_switch(&root, &["sylo "]).map(|found| found.on), Some(Some(false)), "case and spaces don't matter");
        assert_eq!(find_switch(&root, &["Sylo Dev"]), None, "no row names it");
        assert_eq!(find_switch(&root, &[""]), None, "an empty name finds nothing");
        assert_eq!(find_switch(&root, &["Terminal", "Sylo"]), None, "two names for two rows is no one row");
    }

    #[test]
    fn two_rows_for_the_name_find_none() {
        let list = node("AXList", &[], None, vec![row("Sylo", 0.0, true), row("Sylo", 40.0, false)]);
        assert_eq!(find_switch(&node("AXWindow", &[], None, vec![list]), &["Sylo"]), None);
    }

    #[test]
    fn a_switch_that_names_itself_counts_and_a_name_without_a_switch_does_not() {
        let named = Snap { texts: vec!["Sylo".into()], ..switch(f(360.0, 5.0, 30.0, 18.0), true) };
        let root = node("AXWindow", &[], None, vec![node("AXList", &[], None, vec![row("Alfred", 40.0, true), named])]);
        assert_eq!(find_switch(&root, &["Sylo"]).map(|found| found.frame), Some(f(360.0, 5.0, 30.0, 18.0)));
        // the name in a heading, with every switch in other rows: nothing is Sylo's
        let heading = node(
            "AXWindow",
            &[],
            None,
            vec![node("AXStaticText", &["Sylo"], None, vec![]), node("AXList", &[], None, vec![row("Alfred", 0.0, true), row("Terminal", 40.0, true)])],
        );
        assert_eq!(find_switch(&heading, &["Sylo"]), None);
    }

    #[test]
    fn a_toggle_role_is_a_switch_too() {
        let mut toggle = switch(f(1.0, 2.0, 3.0, 4.0), false);
        toggle.role = "AXSwitch".into();
        toggle.subrole = String::new();
        let root = node("AXWindow", &[], None, vec![node("AXGroup", &["Sylo"], None, vec![toggle])]);
        assert!(find_switch(&root, &["Sylo"]).is_some());
    }

    #[test]
    fn the_window_belongs_to_the_screen_it_mostly_lies_on() {
        let main = f(0.0, 0.0, 1440.0, 900.0);
        let right = f(1440.0, 0.0, 1920.0, 1080.0);
        assert_eq!(screen_of(f(1300.0, 100.0, 400.0, 300.0), &[main, right]), Some(1), "260 points on the right, 140 on the main");
        assert_eq!(screen_of(f(100.0, 100.0, 400.0, 300.0), &[main, right]), Some(0));
        assert_eq!(screen_of(f(5000.0, 100.0, 400.0, 300.0), &[main, right]), None);
        assert_eq!(screen_of(f(100.0, 100.0, 400.0, 300.0), &[]), None);
    }
}
