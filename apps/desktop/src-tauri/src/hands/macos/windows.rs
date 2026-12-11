//! The window server's own number for a window, which a picture of that window alone is taken by. Found among the windows the server
//! lists for the target app's process, by the place and size accessibility gave for the window that was read: never a window of
//! another process, and so never one of Sylo's own or its Ask. And the process whose window a click point lies under (`owner_at`), which
//! must be the target app's before any click is posted there: never Sylo's, never a protected app's, never one covering it.

#![allow(unsafe_code)]

use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_graphics::display::CGDisplay;
use core_graphics::window::{
    copy_window_info, kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly,
    kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID,
};

use super::super::input;
use super::super::outline::Frame;

/// How far, in points, the server's place for a window may be from accessibility's and still be the same window.
const SLACK: f64 = 2.0;
/// How small, in points, a window may be and still be one a person looks at: a smaller one is a helper's.
const SEEN: f64 = 100.0;

/// The levels the menu bar (24) and its extras (25) are drawn at.
const MENU_BAR_LAYERS: std::ops::RangeInclusive<i64> = 24..=25;
/// How tall, in points, the menu bar strip at the top of a display may be (the notch makes it taller than 24).
const MENU_BAR_HEIGHT: f64 = 40.0;

/// Who owns a window, as far as a click point cares: only these owners' windows are ever skipped as covering one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Owner {
    /// The window server, SystemUIServer or Control Center, whose windows make the menu bar and the system's menu bar extras, and Sylo's own
    /// process, whose status item is a menu bar extra.
    MenuBar,
    /// Notification Center, whose windows show the notification banners.
    Banners,
    /// Every other process: an app, Spotlight, a panel, a menu.
    Other,
}

fn owner_of(name: &str, pid: i64, own_pid: i64) -> Owner {
    match name {
        "Window Server" | "SystemUIServer" | "ControlCenter" | "Control Center" => Owner::MenuBar,
        "NotificationCenter" | "Notification Center" => Owner::Banners,
        _ if pid == own_pid => Owner::MenuBar,
        _ => Owner::Other,
    }
}

/// One window as the window server lists it.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Listed {
    number: i64,
    pid: i64,
    layer: i64,
    frame: Frame,
    /// How opaque the window is drawn: one at 0 shows nothing, and no click lands on it as the person sees it.
    alpha: f64,
    owner: Owner,
}

fn number(window: &CFDictionary<CFString, CFType>, key: &CFString) -> Option<CFNumber> {
    window.find(key).and_then(|value| value.downcast::<CFNumber>())
}

fn listed(window: &CFDictionary<CFString, CFType>, keys: &Keys) -> Option<Listed> {
    let pid = number(window, &keys.pid)?.to_i64()?;
    let name = window.find(&keys.owner_name).and_then(|name| name.downcast::<CFString>()).map(|name| name.to_string()).unwrap_or_default();
    let bounds = window.find(&keys.bounds).and_then(|bounds| bounds.downcast::<CFDictionary>())?;
    // SAFETY: the same dictionary, whose keys the window server gives as strings and whose values are CoreFoundation objects, held for
    // as long as `bounds` is.
    let bounds: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_get_rule(bounds.as_concrete_TypeRef()) };
    let part = |name: &'static str| number(&bounds, &CFString::from_static_string(name)).and_then(|part| part.to_f64());
    Some(Listed {
        number: number(window, &keys.number)?.to_i64()?,
        pid,
        layer: number(window, &keys.layer)?.to_i64()?,
        frame: Frame { x: part("X")?, y: part("Y")?, width: part("Width")?, height: part("Height")? },
        alpha: number(window, &keys.alpha).and_then(|alpha| alpha.to_f64()).unwrap_or(1.0),
        owner: owner_of(&name, pid, i64::from(std::process::id())),
    })
}

struct Keys {
    number: CFString,
    pid: CFString,
    layer: CFString,
    bounds: CFString,
    alpha: CFString,
    owner_name: CFString,
}

// The one window of `pid`, among the ordinary ones, that sits where `frame` says. Two that do (one exactly over the other) name none:
// a picture is taken only of a window the host can tell apart.
fn pick(windows: &[Listed], pid: i32, frame: Frame) -> Option<u32> {
    let near = |a: f64, b: f64| (a - b).abs() <= SLACK;
    let same = |listed: &&Listed| {
        listed.pid == i64::from(pid)
            && listed.layer == 0
            && near(listed.frame.x, frame.x)
            && near(listed.frame.y, frame.y)
            && near(listed.frame.width, frame.width)
            && near(listed.frame.height, frame.height)
    };
    let mut found = windows.iter().filter(same);
    let (first, second) = (found.next()?, found.next());
    if second.is_some() {
        return None;
    }
    u32::try_from(first.number).ok().filter(|number| *number != kCGNullWindowID)
}

// Whether a window is the menu bar or one of its extras: owned by who draws them, at their levels, and a strip no taller than the menu bar
// along the top edge of a display. Spotlight (23), a panel at 24, an app's window at 25 or a popover under a menu bar item are none of these.
fn in_menu_bar(window: &Listed, displays: &[Frame]) -> bool {
    window.owner == Owner::MenuBar
        && MENU_BAR_LAYERS.contains(&window.layer)
        && window.frame.height <= MENU_BAR_HEIGHT
        && displays.iter().any(|display| {
            (window.frame.y - display.y).abs() <= SLACK
                && window.frame.x >= display.x - SLACK
                && window.frame.x + window.frame.width <= display.x + display.width + SLACK
        })
}

// A notification banner: a window of Notification Center above the ordinary windows.
fn is_banner(window: &Listed) -> bool {
    window.owner == Owner::Banners && window.layer != 0
}

// The process of the frontmost window at a point, among those on screen front to back: past the overlay, which every click goes through,
// past windows drawn fully transparent, and past the menu bar, its extras and notification banners, which a person does not take for an
// app's window being in the way. Every other window counts, whatever its level.
fn top_at(windows: &[Listed], point: (f64, f64), overlay: Option<i64>, displays: &[Frame]) -> Option<i64> {
    windows
        .iter()
        .filter(|window| Some(window.number) != overlay && window.alpha > 0.0 && !in_menu_bar(window, displays) && !is_banner(window))
        .find(|window| input::within(window.frame, point))
        .map(|window| window.pid)
}

// Where each active display is, in global points from the top left of the main display.
fn displays() -> Vec<Frame> {
    CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| {
            let bounds = CGDisplay::new(id).bounds();
            Frame { x: bounds.origin.x, y: bounds.origin.y, width: bounds.size.width, height: bounds.size.height }
        })
        .collect()
}

/// The process whose window is frontmost at a point on the screen, in global points; `None` when the list can't be read or nothing is there.
pub fn owner_at(point: (f64, f64)) -> Option<i64> {
    top_at(&on_screen()?, point, super::overlay::number(), &displays())
}

// The frontmost ordinary window with a size a person would see, among those on screen front to back.
fn front(windows: &[Listed]) -> Option<i64> {
    windows.iter().find(|window| window.layer == 0 && window.alpha > 0.0 && window.frame.width >= SEEN && window.frame.height >= SEEN).map(|window| window.pid)
}

// The largest ordinary window of `pid`, which is the one a person looks at when the app has several.
fn largest(windows: &[Listed], pid: i32) -> Option<Frame> {
    windows
        .iter()
        .filter(|window| window.pid == i64::from(pid) && window.layer == 0 && window.alpha > 0.0 && window.frame.width >= SEEN && window.frame.height >= SEEN)
        .max_by(|a, b| (a.frame.width * a.frame.height).total_cmp(&(b.frame.width * b.frame.height)))
        .map(|window| window.frame)
}

/// The process of the frontmost ordinary window on screen: the app a person is looking at, whatever the system calls active.
pub fn front_pid() -> Option<i64> {
    front(&on_screen()?)
}

/// Where the largest ordinary window of `pid` is on screen, in global points from the top left of the main display.
pub fn frame_of(pid: i32) -> Option<Frame> {
    largest(&on_screen()?, pid)
}

/// The window server's number for the window of `pid` that is on screen at `frame`.
pub fn number_of(pid: i32, frame: Frame) -> Option<u32> {
    pick(&on_screen()?, pid, frame)
}

// The windows on screen, front to back.
fn on_screen() -> Option<Vec<Listed>> {
    let windows = copy_window_info(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID)?;
    // SAFETY: CoreGraphics' own constant strings, which live as long as the process, each read under the get rule.
    let keys = unsafe {
        Keys {
            number: CFString::wrap_under_get_rule(kCGWindowNumber),
            pid: CFString::wrap_under_get_rule(kCGWindowOwnerPID),
            layer: CFString::wrap_under_get_rule(kCGWindowLayer),
            bounds: CFString::wrap_under_get_rule(kCGWindowBounds),
            alpha: CFString::wrap_under_get_rule(kCGWindowAlpha),
            owner_name: CFString::wrap_under_get_rule(kCGWindowOwnerName),
        }
    };
    let listed: Vec<Listed> = windows
        .iter()
        .filter(|window| !window.is_null())
        .filter_map(|window| {
            // SAFETY: an item of the list, not null, which the list keeps alive; wrapping under the get rule retains it.
            let window = unsafe { CFType::wrap_under_get_rule(*window) }.downcast_into::<CFDictionary>()?;
            // SAFETY: the same dictionary, whose keys the window server gives as strings and whose values are CoreFoundation objects.
            let window: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_get_rule(window.as_concrete_TypeRef()) };
            self::listed(&window, &keys)
        })
        .collect();
    Some(listed)
}

#[cfg(test)]
mod tests {
    use super::{Frame, Listed, Owner, front, largest, pick, top_at};

    const FRAME: Frame = Frame { x: 40.0, y: 60.0, width: 800.0, height: 600.0 };

    fn window(number: i64, pid: i64, layer: i64, frame: Frame) -> Listed {
        Listed { number, pid, layer, frame, alpha: 1.0, owner: Owner::Other }
    }

    fn owned(owner: Owner, number: i64, pid: i64, layer: i64, frame: Frame) -> Listed {
        Listed { owner, ..window(number, pid, layer, frame) }
    }

    const SCREEN: Frame = Frame { x: 0.0, y: 0.0, width: 1_600.0, height: 1_000.0 };
    const STRIP: Frame = Frame { x: 0.0, y: 0.0, width: 1_600.0, height: 24.0 };

    #[test]
    fn a_click_point_belongs_to_the_window_in_front_and_never_to_the_overlay() {
        let target = window(9, 500, 0, FRAME);
        let sylo = window(4, 77, 0, Frame { x: 600.0, y: 60.0, width: 300.0, height: 200.0 });
        let overlay = window(5, 77, 3, FRAME);
        let clear = Listed { alpha: 0.0, ..window(6, 88, 25, FRAME) };
        let front_to_back = [overlay, clear, sylo, target];
        assert_eq!(top_at(&front_to_back, (100.0, 100.0), Some(5), &[SCREEN]), Some(500), "past the overlay and a window nobody sees");
        assert_eq!(top_at(&front_to_back, (700.0, 100.0), Some(5), &[SCREEN]), Some(77), "Sylo's own window covers that point");
        assert_eq!(top_at(&front_to_back, (100.0, 100.0), None, &[SCREEN]), Some(77), "an overlay not known as such counts as covering");
        assert_eq!(top_at(&front_to_back, (5_000.0, 5.0), Some(5), &[SCREEN]), None);
    }

    #[test]
    fn the_menu_bar_its_extras_and_banners_do_not_cover_a_point_in_the_apps_window() {
        let text_area = window(9, 500, 0, Frame { x: 0.0, y: 0.0, width: 1_600.0, height: 1_000.0 });
        let at = (100.0, 10.0);
        let click = |front: &[Listed]| top_at(&[front, &[text_area]].concat(), at, None, &[SCREEN]);
        let menu_bar = owned(Owner::MenuBar, 20, 60, 24, STRIP);
        let system_extra = owned(Owner::MenuBar, 21, 61, 25, Frame { x: 50.0, y: 0.0, width: 80.0, height: 24.0 });
        let sylos_extra = owned(Owner::MenuBar, 22, 77, 25, Frame { x: 60.0, y: 0.0, width: 30.0, height: 24.0 });
        let banner = owned(Owner::Banners, 23, 62, 23, Frame { x: 40.0, y: 0.0, width: 400.0, height: 90.0 });
        assert_eq!(click(&[sylos_extra, system_extra, banner, menu_bar]), Some(500));
        // Under a notch the strip is taller, and on a second display it starts at that display's top.
        let notched = owned(Owner::MenuBar, 24, 60, 24, Frame { x: 0.0, y: 0.0, width: 1_600.0, height: 38.0 });
        assert_eq!(click(&[notched]), Some(500));
        let second = Frame { x: 1_600.0, y: 0.0, width: 1_200.0, height: 800.0 };
        let second_bar = owned(Owner::MenuBar, 25, 60, 24, Frame { x: 1_600.0, y: 0.0, width: 1_200.0, height: 24.0 });
        let on_the_second = window(26, 500, 0, second);
        assert_eq!(top_at(&[second_bar, on_the_second], (1_650.0, 10.0), None, &[SCREEN, second]), Some(500));
        assert_eq!(
            top_at(&[second_bar, on_the_second], (1_650.0, 10.0), None, &[SCREEN]),
            Some(60),
            "a strip on a display that is not known is not the menu bar"
        );
    }

    #[test]
    fn everything_else_over_the_point_still_covers_it() {
        let text_area = window(9, 500, 0, SCREEN);
        let at = (100.0, 10.0);
        let click = |front: Listed| top_at(&[front, text_area], at, None, &[SCREEN]);
        // Spotlight (23), a clipboard panel (24) and another app's window at 25, in the strip or not, are other processes' windows.
        assert_eq!(click(window(30, 70, 23, Frame { x: 0.0, y: 0.0, width: 800.0, height: 60.0 })), Some(70), "Spotlight");
        assert_eq!(click(window(31, 71, 24, STRIP)), Some(71), "a panel at the menu bar's level, in its strip");
        assert_eq!(click(window(32, 72, 25, STRIP)), Some(72), "an app's window at the extras' level, in the strip");
        // What the menu bar's owners draw below the strip: a menu or popover hanging from it, or a window taller than the bar.
        assert_eq!(click(owned(Owner::MenuBar, 33, 61, 25, Frame { x: 0.0, y: 0.0, width: 400.0, height: 300.0 })), Some(61), "a popover under an extra");
        assert_eq!(click(owned(Owner::MenuBar, 34, 61, 101, STRIP)), Some(61), "a menu, at the menu level");
        let low = (100.0, 210.0);
        assert_eq!(
            top_at(&[owned(Owner::MenuBar, 35, 61, 25, Frame { x: 0.0, y: 200.0, width: 400.0, height: 24.0 }), text_area], low, None, &[SCREEN]),
            Some(61),
            "a thin window that is not along the top edge"
        );
        // Sylo's own ordinary window, and Notification Center's ordinary one (not a banner), cover the point.
        assert_eq!(click(owned(Owner::MenuBar, 36, 77, 0, SCREEN)), Some(77));
        assert_eq!(click(owned(Owner::Banners, 37, 62, 0, SCREEN)), Some(62));
    }
    #[test]
    fn a_picture_is_only_of_the_target_apps_own_window() {
        let ours = window(9, 500, 0, FRAME);
        let another_apps = window(7, 501, 0, FRAME);
        let a_panel_over_it = window(8, 502, 3, FRAME);
        let its_other_window = window(11, 500, 0, Frame { x: 400.0, ..FRAME });
        let all = [another_apps, a_panel_over_it, ours, its_other_window];
        assert_eq!(pick(&all, 500, FRAME), Some(9));
        // Half a point off, as the two systems round differently, is still the window; five points off isn't.
        assert_eq!(pick(&all, 500, Frame { y: 60.5, height: 599.5, ..FRAME }), Some(9));
        assert_eq!(pick(&all, 500, Frame { y: 65.0, ..FRAME }), None);
        // Another app's window in the same place is never taken, nor a panel that floats over it, nor a window of no process.
        assert_eq!(pick(&[another_apps, a_panel_over_it], 500, FRAME), None);
        assert_eq!(pick(&[window(9, 500, 3, FRAME)], 500, FRAME), None, "not a window on an ordinary level");
        assert_eq!(pick(&[], 500, FRAME), None);
        // Two of its windows exactly over each other can't be told apart: no picture.
        assert_eq!(pick(&[ours, window(10, 500, 0, FRAME)], 500, FRAME), None);
        // A number that is none is no window.
        assert_eq!(pick(&[window(0, 500, 0, FRAME)], 500, FRAME), None);
        assert_eq!(pick(&[window(-4, 500, 0, FRAME)], 500, FRAME), None);
        assert_eq!(pick(&[window(i64::from(u32::MAX) + 1, 500, 0, FRAME)], 500, FRAME), None);
    }

    #[test]
    fn the_frontmost_window_and_an_apps_largest_are_the_ordinary_ones_a_person_sees() {
        let settings = window(1, 600, 0, Frame { x: 100.0, y: 100.0, width: 800.0, height: 560.0 });
        let sheet = window(2, 600, 0, Frame { x: 150.0, y: 120.0, width: 300.0, height: 200.0 });
        let helper = window(3, 700, 0, Frame { x: 0.0, y: 0.0, width: 20.0, height: 20.0 });
        let panel = window(4, 77, 3, FRAME);
        let clear = Listed { alpha: 0.0, ..window(5, 88, 0, FRAME) };
        let other = window(6, 900, 0, FRAME);
        assert_eq!(front(&[panel, clear, helper, sheet, settings, other]), Some(600), "past panels, windows nobody sees and helpers");
        assert_eq!(front(&[other, settings]), Some(900));
        assert_eq!(front(&[panel, helper]), None);
        assert_eq!(largest(&[sheet, other, settings], 600), Some(settings.frame), "the big window, not its sheet");
        assert_eq!(largest(&[sheet, settings], 700), None);
        assert_eq!(largest(&[helper, panel], 700), None, "a helper's speck is not a window");
    }
}
