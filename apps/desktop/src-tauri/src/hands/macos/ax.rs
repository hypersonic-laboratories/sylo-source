//! A window as accessibility gives it, for `look`: the target app's front window and the elements under it, through ApplicationServices.
//! And what the hands' own ops ask of one element (`input`): its label and role, whether it takes text or is a password field, the element
//! at a point, the app's menu bar, and pressing, focusing or typing into one, all through the same app's own process.
//! Only the app's own process is asked, so nothing of another app, of Sylo's own windows or of its Ask is ever in what comes back. A
//! password field is known by its role, and nothing else of it is asked for (`outline::walk`). Every question to the app times out
//! after half a second, and the whole walk after a second and a half, so an app that hangs holds a call no longer.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::ptr;
use std::thread;
use std::time::{Duration, Instant};

use core_foundation::array::{CFArray, CFArrayRef};
use core_foundation::base::{CFType, CFTypeID, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};

use super::super::commands::Unread;
use super::super::guide::Snap;
use super::super::outline::{self, Frame, Texts, Tree, Walked};

// SAFETY: ApplicationServices' declarations, as its HIServices headers give them: an AXUIElementRef and an AXValueRef are CoreFoundation
// objects, an AXError is an int32_t, `Boolean` an unsigned char, and each Copy or Create gives an object the caller owns.
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementCreateSystemWide() -> CFTypeRef;
    fn AXUIElementGetTypeID() -> CFTypeID;
    fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFStringRef, value: *mut CFTypeRef) -> i32;
    fn AXUIElementCopyMultipleAttributeValues(element: CFTypeRef, attributes: CFArrayRef, options: u32, values: *mut CFArrayRef) -> i32;
    fn AXUIElementSetAttributeValue(element: CFTypeRef, attribute: CFStringRef, value: CFTypeRef) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXUIElementCopyElementAtPosition(application: CFTypeRef, x: f32, y: f32, element: *mut CFTypeRef) -> i32;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFStringRef) -> i32;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
    fn AXValueGetTypeID() -> CFTypeID;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> u8;
}

const SUCCESS: i32 = 0;
// AXValue's kinds for a point and a size, each two doubles.
const POINT: u32 = 1;
const SIZE: u32 = 2;
/// How long one question to the app may take, and the whole walk.
const MESSAGE_TIMEOUT: f32 = 0.5;
const WALK_TIME: Duration = Duration::from_millis(1500);
/// How long an app gets to build its elements once it is told something reads them.
const SETTLE: Duration = Duration::from_millis(250);
/// What tells an app built on Electron, and a Chromium browser, to give its elements: they keep none until something asks.
const MANUAL: &str = "AXManualAccessibility";
const ENHANCED: &str = "AXEnhancedUserInterface";
const CHROMIUM: [&str; 4] = ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser", "company.thebrowser.Browser"];

/// One element of an app: the system's own handle for it, kept for as long as its number names it (`outline::Refs`).
#[derive(Clone, PartialEq)]
pub struct Element(CFType);

/// The roles that take typed text.
const TEXT_ROLES: [&str; 4] = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];
/// The roles a key or a click presses as a button.
const BUTTON_ROLES: [&str; 3] = ["AXButton", "AXMenuButton", "AXPopUpButton"];

// SAFETY: an AXUIElement is an immutable handle that names an element in another process. CoreFoundation retains and releases it safely
// from any thread, and the host asks about one from one thread at a time: the thread of the call that runs.
unsafe impl Send for Element {}

impl Element {
    // Takes an object this code owns, when it is an element.
    fn owned(object: CFTypeRef) -> Option<Self> {
        if object.is_null() {
            return None;
        }
        // SAFETY: a CoreFoundation object this code owns (the Create or Copy rule), not null, released when the wrapper drops.
        let object = unsafe { CFType::wrap_under_create_rule(object) };
        Self::of(object)
    }

    fn of(object: CFType) -> Option<Self> {
        // SAFETY: the call takes nothing and gives the type's id.
        (object.type_of() == unsafe { AXUIElementGetTypeID() }).then_some(Self(object))
    }

    fn copy(&self, attribute: &'static str) -> Option<CFType> {
        let attribute = CFString::from_static_string(attribute);
        let mut value: CFTypeRef = ptr::null();
        // SAFETY: an element and a string, both alive through the call, and a place for one object, which the caller owns on success.
        let status = unsafe { AXUIElementCopyAttributeValue(self.0.as_CFTypeRef(), attribute.as_concrete_TypeRef(), &raw mut value) };
        if status != SUCCESS || value.is_null() {
            return None;
        }
        // SAFETY: an object this code owns (the Copy rule), not null.
        Some(unsafe { CFType::wrap_under_create_rule(value) })
    }

    // Several attributes in one question to the app: a value for each, in their order, or `None` for one the element hasn't got.
    fn copy_each(&self, attributes: &[&'static str]) -> Vec<Option<CFType>> {
        let names: Vec<CFString> = attributes.iter().map(|name| CFString::from_static_string(name)).collect();
        let names = CFArray::from_CFTypes(&names);
        let mut values: CFArrayRef = ptr::null();
        // SAFETY: an element and an array of strings, both alive through the call, and a place for one array, which the caller owns on
        // success. With no option set, an attribute the element hasn't got comes back as an error value in its place.
        let status = unsafe { AXUIElementCopyMultipleAttributeValues(self.0.as_CFTypeRef(), names.as_concrete_TypeRef(), 0, &raw mut values) };
        if status != SUCCESS || values.is_null() {
            return vec![None; attributes.len()];
        }
        // SAFETY: an array this code owns (the Copy rule), not null, whose items are CoreFoundation objects.
        let values: CFArray<CFType> = unsafe { CFArray::wrap_under_create_rule(values) };
        // SAFETY: the call takes nothing and gives the type's id.
        let error = unsafe { AXValueGetTypeID() };
        let mut found: Vec<Option<CFType>> = values.iter().map(|value| (value.type_of() != error).then(|| (*value).clone())).collect();
        found.resize(attributes.len(), None);
        found
    }

    fn set_flag(&self, attribute: &'static str, on: bool) -> bool {
        let attribute = CFString::from_static_string(attribute);
        let value = if on { CFBoolean::true_value() } else { CFBoolean::false_value() };
        // SAFETY: an element, a string and a boolean, all alive through the call, which keeps none of them.
        unsafe { AXUIElementSetAttributeValue(self.0.as_CFTypeRef(), attribute.as_concrete_TypeRef(), value.as_CFTypeRef()) == SUCCESS }
    }

    fn element(&self, attribute: &'static str) -> Option<Self> {
        self.copy(attribute).and_then(Self::of)
    }

    // The first `most` elements an attribute lists, such as an element's children; whatever else the list holds is left out.
    fn elements(&self, attribute: &'static str, most: usize) -> Vec<Self> {
        let Some(listed) = self.copy(attribute).and_then(|listed| listed.downcast_into::<CFArray>()) else {
            return Vec::new();
        };
        let item = |item: CFTypeRef| {
            // SAFETY: an item of the array, not null, which the array keeps alive; wrapping under the get rule retains it.
            (!item.is_null()).then(|| unsafe { CFType::wrap_under_get_rule(item) }).and_then(Self::of)
        };
        listed.iter().take(most).filter_map(|listed| item(*listed)).collect()
    }

    // A point or a size: two doubles, as the system packs them into a value.
    fn pair(&self, attribute: &'static str, kind: u32) -> Option<(f64, f64)> {
        let value = self.copy(attribute)?;
        // SAFETY: the call takes nothing and gives the type's id.
        if value.type_of() != unsafe { AXValueGetTypeID() } {
            return None;
        }
        let mut pair = [0.0f64; 2];
        // SAFETY: a value object, and room for the two doubles a CGPoint or a CGSize is on a 64-bit Mac; the call writes only when the
        // value is of `kind`, and says so.
        let read = unsafe { AXValueGetValue(value.as_CFTypeRef(), kind, pair.as_mut_ptr().cast::<c_void>()) };
        (read != 0 && pair.iter().all(|part| part.is_finite())).then_some((pair[0], pair[1]))
    }

    /// Where the element is on the screen, in global points.
    pub fn frame(&self) -> Option<Frame> {
        let ((x, y), (width, height)) = (self.pair("AXPosition", POINT)?, self.pair("AXSize", SIZE)?);
        (width > 0.0 && height > 0.0).then_some(Frame { x, y, width, height })
    }

    /// The app whose process is `pid`, as accessibility names it, with every question to it timing out as a look's do.
    pub fn app(pid: i32) -> Option<Self> {
        // SAFETY: the call takes nothing and gives an element this code owns.
        if let Some(system) = Self::owned(unsafe { AXUIElementCreateSystemWide() }) {
            // SAFETY: an element alive through the call, and a time, which then applies to every question this process asks.
            unsafe { AXUIElementSetMessagingTimeout(system.0.as_CFTypeRef(), MESSAGE_TIMEOUT) };
        }
        // SAFETY: the call takes a process id, of any value, and gives an element this code owns.
        Self::owned(unsafe { AXUIElementCreateApplication(pid) })
    }

    /// The element of this app at a point on the screen, in global points, when it is one of this app's own: an element of any other
    /// process at that point is none.
    pub fn at(&self, (x, y): (f64, f64), pid: i32) -> Option<Self> {
        let mut found: CFTypeRef = ptr::null();
        // SAFETY: an application element alive through the call, two coordinates, and a place for one element, owned by the caller on
        // success. Points fit an f32 with room to spare.
        #[allow(clippy::cast_possible_truncation, reason = "screen points are far inside an f32's range")]
        let status = unsafe { AXUIElementCopyElementAtPosition(self.0.as_CFTypeRef(), x as f32, y as f32, &raw mut found) };
        if status != SUCCESS {
            return None;
        }
        Self::owned(found).filter(|element| element.pid() == Some(pid))
    }

    /// The process the element belongs to.
    pub fn pid(&self) -> Option<i32> {
        let mut pid = 0_i32;
        // SAFETY: an element alive through the call, and a place for a pid_t.
        let status = unsafe { AXUIElementGetPid(self.0.as_CFTypeRef(), &raw mut pid) };
        (status == SUCCESS && pid > 0).then_some(pid)
    }

    /// The element's role and subrole, or `None` when they can't be read.
    pub fn role(&self) -> Option<(String, String)> {
        App.role(self)
    }

    /// Whether the element is a password field: by its role or subrole, and an element whose role can't be read counts as one.
    pub fn is_secure(&self) -> bool {
        self.role().is_none_or(|(role, subrole)| role == "AXSecureTextField" || subrole == "AXSecureTextField")
    }

    /// Whether the element takes typed text. One whose role can't be read counts as taking it, the reading that asks.
    pub fn takes_text(&self) -> bool {
        self.role().is_none_or(|(role, subrole)| TEXT_ROLES.contains(&role.as_str()) || TEXT_ROLES.contains(&subrole.as_str()) || self.is_secure())
    }

    /// Whether the element is a button of some kind.
    pub fn is_button(&self) -> bool {
        self.role().is_some_and(|(role, _)| BUTTON_ROLES.contains(&role.as_str()))
    }

    /// The element's label (device-host rule 26): its title, description and identifier, joined by spaces. Never asked of a password field.
    pub fn label(&self) -> String {
        if self.is_secure() {
            return String::new();
        }
        let found = self.copy_each(&["AXTitle", "AXDescription", "AXIdentifier"]);
        found.iter().filter_map(|value| text(value.as_ref())).filter(|part| !part.trim().is_empty()).collect::<Vec<_>>().join(" ")
    }

    /// The element's title alone, as a menu shows it.
    pub fn title(&self) -> Option<String> {
        text(self.copy("AXTitle").as_ref())
    }

    /// Whether the element says it is enabled; one that says nothing is taken as enabled, as the system draws it.
    pub fn enabled(&self) -> bool {
        flag(self, "AXEnabled") != Some(false)
    }

    /// The app's focused element.
    pub fn focused(&self) -> Option<Self> {
        self.element("AXFocusedUIElement")
    }

    /// The app's focused window, or its main one.
    pub fn window(&self) -> Option<Self> {
        self.element("AXFocusedWindow").or_else(|| self.element("AXMainWindow"))
    }

    /// The window's default button, which Return presses.
    pub fn default_button(&self) -> Option<Self> {
        self.element("AXDefaultButton")
    }

    /// The element that holds this one.
    pub fn parent(&self) -> Option<Self> {
        self.element("AXParent")
    }

    /// The app's menu bar.
    pub fn menu_bar(&self) -> Option<Self> {
        self.element("AXMenuBar")
    }

    /// The element's first children, up to `most`.
    pub fn children(&self, most: usize) -> Vec<Self> {
        self.elements("AXChildren", most)
    }

    /// Presses the element as a click would, without moving the pointer or taking the keyboard. False when the app doesn't take it.
    pub fn press(&self) -> bool {
        let action = CFString::from_static_string("AXPress");
        // SAFETY: an element and a string, both alive through the call, which keeps neither.
        unsafe { AXUIElementPerformAction(self.0.as_CFTypeRef(), action.as_concrete_TypeRef()) == SUCCESS }
    }

    /// Gives the element the keyboard's focus.
    pub fn focus(&self) -> bool {
        self.set_flag("AXFocused", true)
    }

    /// The element's value as text: what a field holds, or what a label says. Never asked of a password field.
    pub fn value(&self) -> Option<String> {
        if self.is_secure() {
            return None;
        }
        text(self.copy("AXValue").as_ref())
    }

    /// Puts `typed` in the element in place of everything it held. False when the app doesn't take it this way, or it is a password field.
    pub fn set_value(&self, typed: &str) -> bool {
        if self.is_secure() {
            return false;
        }
        let attribute = CFString::from_static_string("AXValue");
        let value = CFString::new(typed);
        // SAFETY: an element and two strings, all alive through the call, which keeps none of them.
        unsafe { AXUIElementSetAttributeValue(self.0.as_CFTypeRef(), attribute.as_concrete_TypeRef(), value.as_CFTypeRef()) == SUCCESS }
    }

    /// The window's elements, breadth first, as far as the limits let the walk go.
    pub fn descendants(&self, depth: usize, most: usize, stop: &dyn Fn() -> bool) -> Vec<Self> {
        let mut found = Vec::new();
        let mut level = vec![self.clone()];
        for _ in 0..depth {
            let mut next = Vec::new();
            for element in &level {
                if found.len() >= most || stop() {
                    return found;
                }
                for child in element.children(most - found.len()) {
                    found.push(child.clone());
                    next.push(child);
                }
            }
            if next.is_empty() {
                break;
            }
            level = next;
        }
        found
    }

    /// Puts text in place of the element's selection, where its caret is, as typing would. False when the app doesn't take it this way.
    pub fn insert(&self, typed: &str) -> bool {
        let attribute = CFString::from_static_string("AXSelectedText");
        let value = CFString::new(typed);
        // SAFETY: an element and two strings, all alive through the call, which keeps none of them.
        unsafe { AXUIElementSetAttributeValue(self.0.as_CFTypeRef(), attribute.as_concrete_TypeRef(), value.as_CFTypeRef()) == SUCCESS }
    }
}

fn text(value: Option<&CFType>) -> Option<String> {
    let value = value?;
    if let Some(text) = value.downcast::<CFString>() {
        return Some(text.to_string());
    }
    if let Some(flag) = value.downcast::<CFBoolean>() {
        return Some(String::from(if flag == CFBoolean::true_value() { "1" } else { "0" }));
    }
    let number = value.downcast::<CFNumber>()?;
    number.to_i64().map(|whole| whole.to_string()).or_else(|| number.to_f64().map(|part| part.to_string()))
}

/// The app's elements, asked of the app itself.
struct App;

impl Tree for App {
    type Node = Element;

    fn role(&self, node: &Element) -> Option<(String, String)> {
        let found = node.copy_each(&["AXRole", "AXSubrole"]);
        let role = text(found.first()?.as_ref())?;
        Some((role, found.get(1).and_then(|subrole| text(subrole.as_ref())).unwrap_or_default()))
    }

    fn texts(&self, node: &Element) -> Texts {
        let found = node.copy_each(&["AXTitle", "AXDescription", "AXValue"]);
        let at = |index: usize| found.get(index).and_then(|value| text(value.as_ref()));
        Texts { title: at(0).unwrap_or_default(), description: at(1).unwrap_or_default(), value: at(2) }
    }

    fn children(&self, node: &Element, most: usize) -> Vec<Element> {
        node.elements("AXChildren", most)
    }
}

/// Turns back what a look switched on in a Chromium browser, however the look ends.
struct Restore<'a>(Option<&'a Element>);

impl Drop for Restore<'_> {
    fn drop(&mut self) {
        if let Some(app) = self.0 {
            let _ = app.set_flag(ENHANCED, false);
        }
    }
}

fn flag(app: &Element, attribute: &'static str) -> Option<bool> {
    app.copy(attribute).and_then(|value| value.downcast::<CFBoolean>()).map(|flag| flag == CFBoolean::true_value())
}

/// The front window of the app whose process is `pid`, and the elements under it. `stop` says when the call was stopped.
pub fn look(pid: i32, bundle_id: &str, stop: &dyn Fn() -> bool) -> Result<(Frame, Walked<Element>), Unread> {
    // SAFETY: the call takes nothing and gives an element this code owns.
    let system = Element::owned(unsafe { AXUIElementCreateSystemWide() }).ok_or(Unread::Failed)?;
    // SAFETY: an element alive through the call, and a time. On the system's own element it sets the time for every question this
    // process asks.
    unsafe { AXUIElementSetMessagingTimeout(system.0.as_CFTypeRef(), MESSAGE_TIMEOUT) };
    // SAFETY: the call takes a process id, of any value, and gives an element this code owns.
    let app = Element::owned(unsafe { AXUIElementCreateApplication(pid) }).ok_or(Unread::Failed)?;
    let mut woke = app.set_flag(MANUAL, true);
    let mut restore = Restore(None);
    if CHROMIUM.contains(&bundle_id) && flag(&app, ENHANCED) != Some(true) && app.set_flag(ENHANCED, true) {
        restore.0 = Some(&app);
        woke = true;
    }
    if woke {
        thread::sleep(SETTLE);
    }
    let window = app
        .element("AXFocusedWindow")
        .or_else(|| app.element("AXMainWindow"))
        .or_else(|| app.elements("AXWindows", 1).into_iter().next())
        .ok_or(Unread::NoWindow)?;
    let frame = window.frame().ok_or(Unread::NoWindow)?;
    let until = Instant::now() + WALK_TIME;
    let walked = outline::walk(&App, &window, &|| stop() || Instant::now() >= until);
    Ok((frame, walked))
}

/// How much of an app's window the guide reads: as deep and as many elements as a list of apps in System Settings needs, and no longer
/// than the guide can wait.
const SNAP_DEPTH: usize = 32;
const SNAP_NODES: usize = 3000;
const SNAP_KIDS: usize = 400;
const SNAP_WINDOWS: usize = 4;
const SNAP_TIME: Duration = Duration::from_millis(1200);
/// The longest text of an element the guide keeps: a name in a list is short, and nothing longer is wanted.
const SNAP_TEXT: usize = 120;

/// The front window of the app whose process is `pid`, as the guide reads it: each element's role, what it says of itself, whether a switch
/// is on, and where a switch is. Nothing is pressed, set or typed, no password field's words are read, and text beyond a name's length is
/// left out. `None` when accessibility isn't allowed for Sylo yet, the app has no window to read, or the walk was cut short by its limits
/// (a list read only in part could name a row and miss its switch, so none of it is trusted).
pub fn snapshot(pid: i32) -> Option<Snap> {
    let app = Element::app(pid)?;
    // Every window the app has, not only the focused one: a sheet that asks something of the person holds focus, and the list is still
    // behind it.
    let windows = app.elements("AXWindows", SNAP_WINDOWS);
    if windows.is_empty() {
        return None;
    }
    let mut left = SNAP_NODES;
    let until = Instant::now() + SNAP_TIME;
    let kids = windows.iter().map(|window| snap(window, 0, &mut left, until)).collect();
    if left == 0 || Instant::now() >= until {
        return None;
    }
    Some(Snap { role: String::from("AXApplication"), kids, ..Snap::default() })
}

fn snap(element: &Element, depth: usize, left: &mut usize, until: Instant) -> Snap {
    *left = left.saturating_sub(1);
    let found = element.copy_each(&["AXRole", "AXSubrole", "AXTitle", "AXDescription"]);
    let at = |index: usize| found.get(index).and_then(|value| text(value.as_ref()));
    let role = at(0).unwrap_or_default();
    let subrole = at(1).unwrap_or_default();
    let mut node = Snap { role, subrole, ..Snap::default() };
    // A password field is known by its role; nothing of it is read, and no value is asked of it.
    if node.role == "AXSecureTextField" || node.subrole == "AXSecureTextField" {
        return node;
    }
    let switch = matches!(node.role.as_str(), "AXSwitch" | "AXToggle") || (node.role == "AXCheckBox" && node.subrole == "AXSwitch");
    // A value is asked only of what the guide uses it for: a switch's state and a label's words.
    let value =
        (switch || node.role == "AXStaticText").then(|| element.copy_each(&["AXValue"]).into_iter().next().flatten()).and_then(|value| text(value.as_ref()));
    node.texts = [at(2), at(3), value.clone().filter(|_| node.role == "AXStaticText")]
        .into_iter()
        .flatten()
        .filter(|part| !part.trim().is_empty() && part.chars().count() <= SNAP_TEXT)
        .collect();
    if switch {
        node.on = value.as_deref().map(|value| value == "1");
        node.frame = element.frame();
    }
    if depth < SNAP_DEPTH && *left > 0 && Instant::now() < until {
        for kid in element.children(SNAP_KIDS) {
            if *left == 0 || Instant::now() >= until {
                break;
            }
            node.kids.push(snap(&kid, depth + 1, left, until));
        }
    }
    node
}

#[cfg(test)]
mod tests {
    use core_foundation::base::TCFType;
    use core_foundation::boolean::CFBoolean;
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;

    use super::{AXUIElementCreateApplication, Element, text};

    // Nothing here asks an app anything: a handle is made for a process id that names no process, and values are read from plain objects.
    #[test]
    fn only_an_element_is_taken_for_one_and_values_read_as_text() {
        // SAFETY: the call takes a process id, of any value, and gives an element this code owns.
        let element = Element::owned(unsafe { AXUIElementCreateApplication(-1) }).expect("a handle");
        assert!(Element::of(CFString::from_static_string("not an element").as_CFType()).is_none());
        assert!(Element::owned(std::ptr::null()).is_none());
        // No process answers for it: every read gives nothing, and none of them hangs or crashes.
        assert!(element.copy("AXRole").is_none());
        assert_eq!(element.copy_each(&["AXRole", "AXSubrole"]).len(), 2);
        assert!(element.copy_each(&["AXRole", "AXSubrole"]).iter().all(Option::is_none));
        assert!(element.frame().is_none() && element.element("AXFocusedWindow").is_none());
        assert_eq!(text(Some(&CFString::from_static_string("Ana").as_CFType())).as_deref(), Some("Ana"));
        assert_eq!(text(Some(&CFNumber::from(7i64).as_CFType())).as_deref(), Some("7"));
        assert_eq!(text(Some(&CFBoolean::true_value().as_CFType())).as_deref(), Some("1"));
        assert_eq!(text(None), None);
    }
}
