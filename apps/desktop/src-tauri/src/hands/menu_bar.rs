//! The menu bar item, and on Windows the tray icon, as pure Rust the tests reach on every system: what it shows for each state of the host, what
//! its menu holds, and its glyph. The glyph is the brand's shield, drawn here into raw RGBA (no image crate): an outline when Sylo is idle, filled
//! while it acts, with a dot while an Ask waits for the person, and slashed while paused. It is black with coverage in alpha, so macOS takes it as a
//! template image and draws it light or dark to suit the menu bar; Windows draws a tray icon as it is, so there it is black on a light taskbar and
//! white on a dark one, as the system's own icons are (`draw_for_taskbar`). `tray` makes the item and keeps it to what `shown` says.

use super::copy;

/// The host's state as the menu bar shows it: nothing an op read, only whether and where Sylo works.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Glance {
    pub paused: bool,
    /// This Mac works for a Sylo.
    pub linked: bool,
    /// Its own connection to that Sylo is up.
    pub online: bool,
    /// That Sylo lives on another computer, so this Mac's hands link nowhere (the device-host spec, rule 89).
    pub elsewhere: bool,
    /// Sylo is working in an app: its name as the system gives it, when it gives one.
    pub acting: Option<Option<String>>,
    /// The host's own Ask is open, waiting for the person.
    pub asking: bool,
    /// Where the person's Sylo lives, as the newest head the window named says.
    pub place: Place,
    /// The backend no longer takes the session this computer asks for its tokens with: the person signs in again.
    pub signed_out: bool,
}

/// Where the person's Sylo lives. Only what the host proved natively: the head it checked, and for another computer the name the window gave
/// that computer's id; anything less is `Unknown`, which the menu shows as no line at all.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Place {
    #[default]
    Unknown,
    Cloud,
    /// On this Mac itself.
    ThisComputer,
    /// On another computer, by the name the person gave it.
    Computer(String),
}

/// The one state the status line names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    NotLinked,
    Offline,
    SignedOut,
    Elsewhere,
    Ready,
    Working,
    Asking,
    Paused,
}

impl Mood {
    /// Pausing outranks everything, as nothing runs then; an Ask outranks the work it holds up.
    pub const fn of(glance: &Glance) -> Self {
        if glance.paused {
            Self::Paused
        } else if glance.asking {
            Self::Asking
        } else if glance.acting.is_some() {
            Self::Working
        } else if !glance.linked {
            Self::NotLinked
        } else if glance.elsewhere {
            Self::Elsewhere
        } else if !glance.online && glance.signed_out {
            Self::SignedOut
        } else if !glance.online {
            Self::Offline
        } else {
            Self::Ready
        }
    }

    pub const fn glyph(self) -> Glyph {
        match self {
            Self::NotLinked | Self::Offline | Self::SignedOut | Self::Elsewhere | Self::Ready => Glyph::Idle,
            Self::Working => Glyph::Acting,
            Self::Asking => Glyph::Asking,
            Self::Paused => Glyph::Paused,
        }
    }
}

/// The glyph's four forms.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Glyph {
    Idle,
    Acting,
    Asking,
    Paused,
}

impl Glyph {
    pub const ALL: [Self; 4] = [Self::Idle, Self::Acting, Self::Asking, Self::Paused];
}

/// What the menu shows for one state: the status line, where the Sylo lives, the glyph, and what VoiceOver says of the item. The menu's other
/// items never change. Pausing is not in the menu: the window offers it and its Resume.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shown {
    pub status: String,
    /// The item's name and its state in one line, which VoiceOver reads for the glyph: "Sylo, Working in Mail".
    pub label: String,
    /// "On Cloud", "On This Computer" or "On Beast": no line while where the Sylo lives is not known.
    pub place: Option<String>,
    pub glyph: Glyph,
}

/// The menu for `glance`.
pub fn shown(glance: &Glance) -> Shown {
    let mood = Mood::of(glance);
    let status = match (mood, &glance.acting) {
        (Mood::Working, Some(Some(app))) => copy::fill("menu.working_in", &[("app", app)]),
        (Mood::Working, _) => String::from(copy::template("menu.working")),
        (Mood::NotLinked, _) => String::from(copy::template("menu.not_linked")),
        (Mood::Offline, _) => String::from(copy::template("menu.offline")),
        (Mood::SignedOut, _) => String::from(copy::template("menu.signed_out")),
        (Mood::Elsewhere, _) => String::from(copy::template("menu.elsewhere")),
        (Mood::Ready, _) => String::from(copy::template("menu.ready")),
        (Mood::Asking, _) => String::from(copy::template("menu.asking")),
        (Mood::Paused, _) => String::from(copy::template("menu.paused")),
    };
    let place = match &glance.place {
        Place::Unknown => None,
        Place::Cloud => Some(copy::fill("menu.place", &[("where", copy::template("menu.place_cloud"))])),
        Place::ThisComputer => Some(copy::fill("menu.place", &[("where", copy::template("menu.place_this"))])),
        Place::Computer(name) => Some(copy::fill("menu.place", &[("where", name)])),
    };
    // Read aloud, the status's trailing ellipsis says nothing.
    let label = copy::fill("menu.label", &[("status", status.trim_end_matches('…'))]);
    Shown { status, label, place, glyph: mood.glyph() }
}

/// Where the item lives: the Mac's menu bar, or the notification area of Windows' taskbar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tray {
    MenuBar,
    Taskbar,
}

/// One entry of the item's menu.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Item {
    Status,
    Line,
    Open,
    Settings,
    Updates,
    Quit,
}

/// Where the place line goes, while it is known: under the status line.
pub const PLACE_AT: usize = 1;

/// The menu's entries, in order, with no place line: with a host, its status, Open Sylo and Computer use settings…; without one, Open Sylo alone;
/// on a taskbar, Check for Updates… after them, as a Windows app has no menu of its own to hold it; and Quit Sylo last.
pub fn items(tray: Tray, host: bool) -> Vec<Item> {
    let mut items = if host { vec![Item::Status, Item::Line, Item::Open, Item::Settings] } else { vec![Item::Open] };
    if tray == Tray::Taskbar {
        items.push(Item::Updates);
    }
    items.extend([Item::Line, Item::Quit]);
    items
}

/// The words of an item that never changes: `open`, `settings`, `quit` or `tooltip`.
pub fn fixed(item: &str) -> String {
    String::from(copy::template(&format!("menu.{item}")))
}

/// The glyph's side, in pixels: an 18 pt menu bar at 2x.
pub const GLYPH_PX: u32 = 36;

// The brand mark (assets/brand/sylo-logo.svg), in its own units: the shield, and the fold that is its white seam. The numbers below are
// written by tools/make-logo.py.
// BEGIN GENERATED logo:menubar (tools/make-logo.py from assets/brand/sylo-logo.svg; do not edit)
// The shield's rim is cubics from the start, each from the end of the one before (a straight side has both controls at its end); the
// fold is the seam as a polygon, knocked out of the shield when it is filled and inked when it is an outline. Both are about x = 304.0.
const START: (f32, f32) = (318.8, 127.4);
const RIM: [[(f32, f32); 3]; 12] = [
    [(375.8, 144.3), (375.8, 144.3), (375.8, 144.3)],
    [(386.0, 147.4), (393.0, 156.7), (393.0, 167.3)],
    [(393.0, 234.8), (393.0, 234.8), (393.0, 234.8)],
    [(393.0, 264.7), (375.4, 291.8), (348.1, 304.0)],
    [(317.8, 317.4), (317.8, 317.4), (317.8, 317.4)],
    [(309.0, 321.3), (299.0, 321.3), (290.2, 317.4)],
    [(259.9, 304.0), (259.9, 304.0), (259.9, 304.0)],
    [(232.6, 291.8), (215.0, 264.7), (215.0, 234.8)],
    [(215.0, 167.3), (215.0, 167.3), (215.0, 167.3)],
    [(215.0, 156.7), (222.0, 147.4), (232.2, 144.3)],
    [(289.2, 127.4), (289.2, 127.4), (289.2, 127.4)],
    [(298.9, 124.5), (309.1, 124.5), (318.8, 127.4)],
];
const FOLD: [(f32, f32); 75] = [
    (233.7, 158.6),
    (233.1, 158.2),
    (232.7, 157.8),
    (232.4, 157.3),
    (232.2, 156.7),
    (232.2, 156.1),
    (232.3, 155.4),
    (232.4, 155.1),
    (232.5, 154.8),
    (232.7, 154.5),
    (232.9, 154.2),
    (233.1, 154.0),
    (233.4, 153.8),
    (233.7, 153.6),
    (234.0, 153.5),
    (234.3, 153.4),
    (234.7, 153.4),
    (235.0, 153.4),
    (235.3, 153.4),
    (235.7, 153.5),
    (302.0, 177.5),
    (302.6, 177.7),
    (303.3, 177.8),
    (304.0, 177.8),
    (304.7, 177.8),
    (305.4, 177.7),
    (306.0, 177.5),
    (372.3, 153.5),
    (372.7, 153.4),
    (373.0, 153.4),
    (373.3, 153.4),
    (373.7, 153.4),
    (374.0, 153.5),
    (374.3, 153.6),
    (374.6, 153.8),
    (374.9, 154.0),
    (375.1, 154.2),
    (375.3, 154.5),
    (375.5, 154.8),
    (375.6, 155.1),
    (375.7, 155.4),
    (375.8, 156.1),
    (375.8, 156.7),
    (375.6, 157.3),
    (375.3, 157.8),
    (374.9, 158.2),
    (374.3, 158.6),
    (314.4, 187.4),
    (313.6, 187.9),
    (313.0, 188.5),
    (312.4, 189.2),
    (312.0, 189.9),
    (311.7, 190.8),
    (311.6, 191.7),
    (306.5, 284.1),
    (306.4, 284.7),
    (306.1, 285.2),
    (305.7, 285.7),
    (305.3, 286.0),
    (304.7, 286.3),
    (304.1, 286.3),
    (303.9, 286.3),
    (303.3, 286.3),
    (302.7, 286.0),
    (302.3, 285.7),
    (301.9, 285.2),
    (301.6, 284.7),
    (301.5, 284.1),
    (296.4, 191.7),
    (296.3, 190.8),
    (296.0, 189.9),
    (295.6, 189.2),
    (295.0, 188.5),
    (294.4, 187.9),
    (293.6, 187.4),
];
// Glyph pixels per unit of the mark, and where the mark's top centre lands: centred, the shield about 28.5 by 32 pixels.
const SCALE: f32 = 0.16;
const ORIGIN: (f32, f32) = (18.0 - 304.0 * SCALE, 2.0 - 125.2 * SCALE);
// END GENERATED logo:menubar
const STROKE: f32 = 2.4;
// The fold grows by this much each side, as at this size its thin stem would all but vanish.
const FOLD_GROW: f32 = 0.45;
const STEPS: usize = 16;
// The Ask's dot, at the shield's top right corner, with a clear ring around it.
const DOT: (f32, f32, f32) = (29.5, 8.0, 5.0);
const DOT_CLEAR: f32 = 7.4;
// The pause's slash, from top left to bottom right, with a clear band either side.
const SLASH: ((f32, f32), (f32, f32)) = ((6.0, 4.0), (30.0, 32.0));
const SLASH_HALF: f32 = 1.6;
const SLASH_CLEAR: f32 = 3.6;
// Samples per pixel along each side, for the edges' coverage.
const SAMPLES: u32 = 4;

fn place(point: (f32, f32)) -> (f32, f32) {
    (point.0 * SCALE + ORIGIN.0, point.1 * SCALE + ORIGIN.1)
}

fn shield() -> Vec<(f32, f32)> {
    let mut points = vec![place(START)];
    let mut from = START;
    for [one, two, to] in RIM {
        for step in 1..=STEPS {
            #[allow(clippy::cast_precision_loss, reason = "STEPS is 16")]
            let t = step as f32 / STEPS as f32;
            let u = 1.0 - t;
            let x = u * u * u * from.0 + 3.0 * u * u * t * one.0 + 3.0 * u * t * t * two.0 + t * t * t * to.0;
            let y = u * u * u * from.1 + 3.0 * u * u * t * one.1 + 3.0 * u * t * t * two.1 + t * t * t * to.1;
            points.push(place((x, y)));
        }
        from = to;
    }
    points
}

fn fold() -> Vec<(f32, f32)> {
    FOLD.into_iter().map(place).collect()
}

fn to_segment(point: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    let t = if length > 0.0 { (((point.0 - a.0) * dx + (point.1 - a.1) * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
    let (x, y) = (a.0 + t * dx - point.0, a.1 + t * dy - point.1);
    (x * x + y * y).sqrt()
}

// How far `point` is from the outline, negative inside it.
fn signed(outline: &[(f32, f32)], point: (f32, f32)) -> f32 {
    let mut nearest = f32::MAX;
    let mut inside = false;
    for (index, &a) in outline.iter().enumerate() {
        let b = outline[(index + 1) % outline.len()];
        nearest = nearest.min(to_segment(point, a, b));
        if (a.1 > point.1) != (b.1 > point.1) && point.0 < a.0 + (point.1 - a.1) / (b.1 - a.1) * (b.0 - a.0) {
            inside = !inside;
        }
    }
    if inside { -nearest } else { nearest }
}

// The mark as an outline: the shield's rim and the fold, which together read as a cube's edges.
fn inked(glyph: Glyph, outline: &[(f32, f32)], crease: &[(f32, f32)], point: (f32, f32)) -> bool {
    let distance = signed(outline, point);
    let rim = (-STROKE..=0.0).contains(&distance);
    let folded = signed(crease, point) <= FOLD_GROW;
    let near = |(x, y): (f32, f32)| ((point.0 - x).powi(2) + (point.1 - y).powi(2)).sqrt();
    match glyph {
        Glyph::Idle => rim || folded,
        Glyph::Acting => distance <= 0.0 && !folded,
        Glyph::Asking => {
            let from_dot = near((DOT.0, DOT.1));
            from_dot <= DOT.2 || ((rim || folded) && from_dot > DOT_CLEAR)
        }
        Glyph::Paused => {
            let from_slash = to_segment(point, SLASH.0, SLASH.1);
            from_slash <= SLASH_HALF || ((rim || folded) && from_slash > SLASH_CLEAR)
        }
    }
}

/// `glyph` as RGBA, `GLYPH_PX` square, row by row: black, with how much of each pixel the glyph covers in alpha.
pub fn draw(glyph: Glyph) -> Vec<u8> {
    let (outline, crease) = (shield(), fold());
    let mut rgba = Vec::with_capacity((GLYPH_PX * GLYPH_PX * 4) as usize);
    for row in 0..GLYPH_PX {
        for column in 0..GLYPH_PX {
            let mut hits = 0_u32;
            for sy in 0..SAMPLES {
                for sx in 0..SAMPLES {
                    #[allow(clippy::cast_precision_loss, reason = "every value here is below 200")]
                    let point = ((column * SAMPLES + sx) as f32 / SAMPLES as f32, (row * SAMPLES + sy) as f32 / SAMPLES as f32);
                    let centred = (point.0 + 0.5 / SAMPLES as f32, point.1 + 0.5 / SAMPLES as f32);
                    hits += u32::from(inked(glyph, &outline, &crease, centred));
                }
            }
            let alpha = u8::try_from(hits * 255 / (SAMPLES * SAMPLES)).unwrap_or(u8::MAX);
            rgba.extend_from_slice(&[0, 0, 0, alpha]);
        }
    }
    rgba
}

/// `glyph` for Windows' taskbar, which draws a tray icon as it is: the template's shape (`draw`) in black on a light taskbar (`light`), and in white
/// on a dark one, as the system's own icons are. RGBA, `GLYPH_PX` square, row by row.
pub fn draw_for_taskbar(glyph: Glyph, light: bool) -> Vec<u8> {
    let mut rgba = draw(glyph);
    if !light {
        for pixel in rgba.as_chunks_mut::<4>().0 {
            pixel[..3].fill(255);
        }
    }
    rgba
}

/// The copy keys this module shows, with the placeholders it fills in each.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    let mut keys: Vec<(String, Vec<&'static str>)> = [
        "menu.ready",
        "menu.working",
        "menu.asking",
        "menu.paused",
        "menu.not_linked",
        "menu.offline",
        "menu.signed_out",
        "menu.elsewhere",
        "menu.place_cloud",
        "menu.place_this",
        "menu.open",
        "menu.settings",
        "menu.quit",
        "menu.tooltip",
    ]
    .into_iter()
    .map(|key| (String::from(key), Vec::new()))
    .collect();
    keys.push((String::from("menu.working_in"), vec!["app"]));
    keys.push((String::from("menu.label"), vec!["status"]));
    keys.push((String::from("menu.place"), vec!["where"]));
    keys
}

#[cfg(test)]
mod tests {
    use super::{GLYPH_PX, Glance, Glyph, Item, Mood, PLACE_AT, Place, Tray, draw, draw_for_taskbar, items, shown};

    fn ready() -> Glance {
        Glance { paused: false, linked: true, online: true, elsewhere: false, acting: None, asking: false, place: Place::Cloud, signed_out: false }
    }

    #[test]
    fn names_one_state_at_a_time() {
        let cases = [
            (ready(), Mood::Ready, "Ready", Glyph::Idle),
            (Glance { linked: false, online: false, ..ready() }, Mood::NotLinked, "Not linked", Glyph::Idle),
            (Glance { online: false, ..ready() }, Mood::Offline, "Offline", Glyph::Idle),
            (Glance { online: false, signed_out: true, ..ready() }, Mood::SignedOut, "Signed out", Glyph::Idle),
            (Glance { online: true, signed_out: true, ..ready() }, Mood::Ready, "Ready", Glyph::Idle),
            (Glance { online: false, elsewhere: true, ..ready() }, Mood::Elsewhere, "Your Sylo lives on another computer", Glyph::Idle),
            (Glance { acting: Some(Some(String::from("Mail"))), ..ready() }, Mood::Working, "Working in Mail…", Glyph::Acting),
            (Glance { acting: Some(None), ..ready() }, Mood::Working, "Working…", Glyph::Acting),
            (Glance { acting: Some(Some(String::from("Mail"))), asking: true, ..ready() }, Mood::Asking, "Waiting for your OK", Glyph::Asking),
            (Glance { paused: true, ..ready() }, Mood::Paused, "Paused", Glyph::Paused),
            (Glance { paused: true, linked: false, asking: true, acting: Some(None), ..ready() }, Mood::Paused, "Paused", Glyph::Paused),
        ];
        for (glance, mood, status, glyph) in cases {
            assert_eq!(Mood::of(&glance), mood, "{glance:?}");
            let menu = shown(&glance);
            assert_eq!(menu.status, status, "{glance:?}");
            assert_eq!(menu.glyph, glyph, "{glance:?}");
        }
    }

    #[test]
    fn voice_over_reads_the_item_by_name_and_state() {
        let working = Glance { acting: Some(Some(String::from("Mail"))), ..ready() };
        assert_eq!(shown(&working).label, "Sylo, Working in Mail");
        assert_eq!(shown(&ready()).label, "Sylo, Ready");
        assert_eq!(shown(&Glance { acting: Some(None), ..ready() }).label, "Sylo, Working");
        assert_eq!(shown(&Glance { asking: true, ..ready() }).label, "Sylo, Waiting for your OK");
        assert_eq!(shown(&Glance { paused: true, ..ready() }).label, "Sylo, Paused");
        assert_ne!(shown(&working), shown(&ready()), "a change of state changes what VoiceOver reads too");
    }

    #[test]
    fn the_menu_has_no_pause_item() {
        // Pausing and its Resume live on the window (Computer use settings, the activity panel); the menu bar holds neither.
        let tray = include_str!("../tray.rs");
        assert!(!tray.contains("Request::Pause") && !tray.contains("menu.pause") && !tray.contains("menu.resume"), "the menu offers no pause");
        for glance in [ready(), Glance { paused: true, ..ready() }] {
            assert!(shown(&glance).status.to_lowercase().find("pause hands").is_none(), "{glance:?}");
        }
        let words = include_str!("../../copy/en.json");
        assert!(!words.contains("\"menu.pause\"") && !words.contains("\"menu.resume\""), "no copy for a pause item");
    }

    #[test]
    fn says_where_the_sylo_lives_or_nothing() {
        let cases = [
            (Place::Cloud, Some("On Cloud")),
            (Place::ThisComputer, Some("On This Computer")),
            (Place::Computer(String::from("Beast")), Some("On Beast")),
            (Place::Unknown, None),
        ];
        for (place, line) in cases {
            let menu = shown(&Glance { place: place.clone(), ..ready() });
            assert_eq!(menu.place.as_deref(), line, "{place:?}");
        }
        assert_eq!(shown(&Glance::default()).place, None, "a Mac that knows nothing yet shows no place");
        assert_ne!(shown(&ready()), shown(&Glance { place: Place::ThisComputer, ..ready() }), "a move of the Sylo changes the menu");
    }

    fn alpha(rgba: &[u8], column: u32, row: u32) -> u8 {
        rgba[((row * GLYPH_PX + column) * 4 + 3) as usize]
    }

    fn ink(rgba: &[u8]) -> u32 {
        rgba.chunks(4).map(|pixel| u32::from(pixel[3])).sum()
    }

    #[test]
    fn glyphs_are_templates() {
        for glyph in Glyph::ALL {
            let rgba = draw(glyph);
            assert_eq!(rgba.len(), (GLYPH_PX * GLYPH_PX * 4) as usize, "{glyph:?}");
            assert!(rgba.chunks(4).all(|pixel| pixel[..3] == [0, 0, 0]), "{glyph:?} is black, its shape in alpha alone");
            assert!(rgba.chunks(4).any(|pixel| pixel[3] == 255), "{glyph:?} has solid pixels");
            for edge in 0..GLYPH_PX {
                for (column, row) in [(edge, 0), (edge, GLYPH_PX - 1), (0, edge), (GLYPH_PX - 1, edge)] {
                    assert_eq!(alpha(&rgba, column, row), 0, "{glyph:?} leaves the edge clear at {column},{row}");
                }
            }
        }
    }

    #[test]
    fn each_state_looks_different() {
        let drawn: Vec<Vec<u8>> = Glyph::ALL.iter().map(|glyph| draw(*glyph)).collect();
        for (one, first) in drawn.iter().enumerate() {
            for second in &drawn[one + 1..] {
                assert_ne!(first, second);
            }
        }
        let (idle, acting) = (ink(&drawn[0]), ink(&drawn[1]));
        assert!(acting > idle * 2, "filled while acting: {acting} against {idle}");
        let (centre, beside) = (GLYPH_PX / 2, GLYPH_PX / 2 - 6);
        assert_eq!(alpha(&drawn[0], beside, centre), 0, "an outline when idle");
        assert_eq!(alpha(&drawn[1], beside, centre), 255, "filled while acting");
        assert_eq!(alpha(&drawn[1], centre, centre - 4), 0, "the fold is knocked out of the filled shield");
        assert_eq!(alpha(&drawn[0], centre, centre - 4), 255, "and inked on the outline, as the edges of a cube");
        assert_eq!(alpha(&drawn[2], 29, 8), 255, "a dot while asking");
        assert_eq!(alpha(&drawn[3], centre, centre - 1), 255, "a slash across the middle while paused");
    }

    // The Mac's menu is the one it always had; a PC's adds Check for Updates…, as it has no app menu to hold it.
    #[test]
    fn each_tray_holds_its_own_items_in_order() {
        use Item::{Line, Open, Quit, Settings, Status, Updates};
        assert_eq!(items(Tray::MenuBar, true), [Status, Line, Open, Settings, Line, Quit]);
        assert_eq!(items(Tray::MenuBar, false), [Open, Line, Quit], "where the host couldn't start");
        assert_eq!(items(Tray::Taskbar, true), [Status, Line, Open, Settings, Updates, Line, Quit]);
        assert_eq!(items(Tray::Taskbar, false), [Open, Updates, Line, Quit]);
        assert_eq!(items(Tray::Taskbar, true)[PLACE_AT - 1], Status, "the place line goes right under the status line");
    }

    /// What `rgba` looks like over a background of `grey`: each pixel's grey once blended.
    fn over(rgba: &[u8], grey: u8) -> Vec<u8> {
        let blend = |pixel: &[u8]| (u32::from(pixel[0]) * u32::from(pixel[3]) + u32::from(grey) * (255 - u32::from(pixel[3]))) / 255;
        rgba.chunks(4).map(|pixel| u8::try_from(blend(pixel)).unwrap_or(u8::MAX)).collect()
    }

    // On a light taskbar or a dark one, the taskbar's glyph shows as the Mac's template does on the light menu bar it was drawn for: the same pixels
    // stand out by half the scale. The template on a dark bar shows nothing, which is why a PC's follows its taskbar's colour.
    #[test]
    fn the_taskbars_glyph_reads_on_a_light_bar_and_a_dark_one() {
        let standing_out = |rgba: &[u8], bar: u8| over(rgba, bar).iter().filter(|grey| grey.abs_diff(bar) >= 128).count();
        for glyph in Glyph::ALL {
            let template = draw(glyph);
            let shown = standing_out(&template, 255);
            assert!(shown > 0, "{glyph:?}");
            assert_eq!(standing_out(&template, 0), 0, "{glyph:?}: why the template won't do on a dark taskbar");
            assert_eq!(draw_for_taskbar(glyph, true), template, "{glyph:?}: black on a light taskbar");
            let dark = draw_for_taskbar(glyph, false);
            assert_eq!(standing_out(&dark, 0), shown, "{glyph:?} on a dark taskbar");
            assert!(standing_out(&dark, 32) * 10 >= shown * 9, "{glyph:?} on Windows' dark grey");
            assert!(dark.chunks(4).zip(template.chunks(4)).all(|(white, black)| white == [255, 255, 255, black[3]]), "{glyph:?}: the same shape in white");
        }
    }

    #[test]
    fn the_shield_is_even() {
        for glyph in [Glyph::Idle, Glyph::Acting] {
            let rgba = draw(glyph);
            for row in 0..GLYPH_PX {
                for column in 0..GLYPH_PX / 2 {
                    let (left, right) = (alpha(&rgba, column, row), alpha(&rgba, GLYPH_PX - 1 - column, row));
                    assert!(left.abs_diff(right) <= 16, "{glyph:?} at row {row}, column {column}: {left} and {right}");
                }
            }
        }
    }
}
