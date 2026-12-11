//! A window as UI Automation gives it, for `look`, and what the hands' own ops ask of one element: its role, name, value and place, whether it
//! is a password field, the element at a point or holding the keyboard's focus, a menu's items, and pressing, focusing or setting one. No
//! consent is asked for any of it, and only the process that owns the element is asked. A password field is known by `IsPassword`, and
//! nothing else of it is asked for (`model::walk`); a flag that can't be read counts as a password field. Every question to the app times
//! out after a second and a half, and a walk stops at the time the caller gives it.

#![allow(unsafe_code)]

use std::cell::RefCell;
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation, IUIAutomation6, IUIAutomationCacheRequest, IUIAutomationCondition, IUIAutomationElement, IUIAutomationExpandCollapsePattern,
    IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern, IUIAutomationTextPattern, IUIAutomationTogglePattern, IUIAutomationValuePattern,
    TextPatternRangeEndpoint, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, TreeScope_Children, TreeScope_Descendants, TreeScope_Subtree,
    UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId, UIA_ControlTypePropertyId, UIA_ExpandCollapsePatternId,
    UIA_HasKeyboardFocusPropertyId, UIA_InvokePatternId, UIA_IsEnabledPropertyId, UIA_IsExpandCollapsePatternAvailablePropertyId,
    UIA_IsInvokePatternAvailablePropertyId, UIA_IsPasswordPropertyId, UIA_IsScrollPatternAvailablePropertyId, UIA_IsSelectionItemPatternAvailablePropertyId,
    UIA_IsTextPatternAvailablePropertyId, UIA_IsTogglePatternAvailablePropertyId, UIA_IsValuePatternAvailablePropertyId, UIA_MenuBarControlTypeId,
    UIA_MenuItemControlTypeId, UIA_NamePropertyId, UIA_PROPERTY_ID, UIA_SelectionItemPatternId, UIA_TextPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
    UIA_ValueValuePropertyId,
};
use windows::core::{BSTR, Interface};

use super::model::{self, Limits, Node, Patterns, Rect, Source, Walked, control_type_name};
use super::system::PerMonitor;

/// How long one question to an app may take, and how long Invoke is waited for (a control that opens a dialog doesn't return until it closes).
const ASK_MS: i32 = 1500;
const INVOKE_WAIT: Duration = Duration::from_millis(2500);

/// Why a look gave nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LookError {
    NoWindow,
    Failed,
}

/// How far below a focused field the element with the focus may be and still be in it.
const WITHIN_LEVELS: usize = 3;

/// How typing by setting a field's value went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Typed {
    /// The field holds what typing would have left, read back.
    Set,
    /// Nothing was changed: the field takes no set value, or not as typing would; the text is typed key by key.
    Not,
    /// The field changed, but not to what was asked, and couldn't be put back as it was.
    Changed,
}

/// How a press went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pressed {
    /// Through this pattern: `invoke`, `toggle` or `select`.
    By(&'static str),
    /// The control took the press and hasn't returned, as one that opens a modal dialog doesn't.
    Pending,
    /// The element has the pattern and its call answered an error, which an Invoke that removed its own element or timed out behind the dialog
    /// it opened answers too: it may have acted, so nothing presses it again.
    Errored,
}

struct Client {
    automation: IUIAutomation,
    view: IUIAutomationCondition,
    light: IUIAutomationCacheRequest,
    full: IUIAutomationCacheRequest,
}

thread_local! {
    static CLIENT: RefCell<Option<Rc<Client>>> = const { RefCell::new(None) };
}

const PATTERN_PROPERTIES: [(UIA_PROPERTY_ID, Patterns); 7] = [
    (UIA_IsInvokePatternAvailablePropertyId, Patterns::INVOKE),
    (UIA_IsTogglePatternAvailablePropertyId, Patterns::TOGGLE),
    (UIA_IsSelectionItemPatternAvailablePropertyId, Patterns::SELECTION_ITEM),
    (UIA_IsValuePatternAvailablePropertyId, Patterns::VALUE),
    (UIA_IsExpandCollapsePatternAvailablePropertyId, Patterns::EXPAND_COLLAPSE),
    (UIA_IsScrollPatternAvailablePropertyId, Patterns::SCROLL),
    (UIA_IsTextPatternAvailablePropertyId, Patterns::TEXT),
];

fn make_client() -> Option<Client> {
    // SAFETY: the thread joins the multithreaded apartment, or already is in one; one that chose another apartment is no failure here, as the
    // elements are used from any thread.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok() };
    // SAFETY: the automation class's id, in this process.
    let automation: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }.ok()?;
    if let Ok(six) = automation.cast::<IUIAutomation6>() {
        // SAFETY: a number of milliseconds, which only sets how long this process waits on an app.
        unsafe {
            six.SetConnectionTimeout(ASK_MS as u32).ok();
            six.SetTransactionTimeout(ASK_MS as u32).ok();
        }
    }
    // SAFETY: the call takes nothing and gives the condition of the control view.
    let view = unsafe { automation.ControlViewCondition() }.ok()?;
    // SAFETY: the call takes nothing and gives a request this code owns.
    let light = unsafe { automation.CreateCacheRequest() }.ok()?;
    // SAFETY: the call takes nothing and gives a request this code owns.
    let full = unsafe { automation.CreateCacheRequest() }.ok()?;
    for property in [UIA_ControlTypePropertyId, UIA_IsPasswordPropertyId, UIA_BoundingRectanglePropertyId] {
        // SAFETY: a request alive through the call and a property id.
        unsafe { light.AddProperty(property) }.ok()?;
        // SAFETY: as above.
        unsafe { full.AddProperty(property) }.ok()?;
    }
    for property in [
        UIA_NamePropertyId,
        UIA_AutomationIdPropertyId,
        UIA_ClassNamePropertyId,
        UIA_IsEnabledPropertyId,
        UIA_HasKeyboardFocusPropertyId,
        UIA_ValueValuePropertyId,
    ]
    .into_iter()
    .chain(PATTERN_PROPERTIES.iter().map(|(property, _)| *property))
    {
        // SAFETY: a request alive through the call and a property id.
        unsafe { full.AddProperty(property) }.ok()?;
    }
    Some(Client { automation, view, light, full })
}

// The client's questions are asked aware of each display's scale (as `Element::bounds` is), so the places they give and take are the screen's pixels.
fn with_client<T>(use_it: impl FnOnce(&Client) -> Option<T>) -> Option<T> {
    let _aware = PerMonitor::enter();
    let client = CLIENT.with(|slot| {
        let mut slot = slot.borrow_mut();
        if slot.is_none() {
            *slot = make_client().map(Rc::new);
        }
        slot.clone()
    })?;
    use_it(&client)
}

/// One element of an app, kept for as long as its number names it. UI Automation's objects are agile in the multithreaded apartment, so one
/// made on one thread is used from another.
#[derive(Clone)]
pub struct Element(IUIAutomationElement);

// SAFETY: a UI Automation element is a handle to an element in another process, a proxy that the multithreaded apartment lets any thread call,
// and the host asks about one from one thread at a time: the thread of the call that runs.
unsafe impl Send for Element {}

// What each cached property reads as, for the elements the walk's two requests built.
fn text(read: windows::core::Result<BSTR>) -> String {
    read.map(|text| text.to_string()).unwrap_or_default()
}

fn flag(read: windows::core::Result<windows::core::BOOL>) -> Option<bool> {
    read.ok().map(|flag| flag.as_bool())
}

fn rect_of(read: windows::core::Result<windows::Win32::Foundation::RECT>) -> Option<Rect> {
    read.ok().map(|rect| Rect::from_edges(rect.left, rect.top, rect.right, rect.bottom)).filter(|rect| rect.visible())
}

fn variant_flag(element: &IUIAutomationElement, property: UIA_PROPERTY_ID) -> bool {
    // SAFETY: an element alive through the call and a property id that was cached; an element that has no such cache answers with an error.
    let value = unsafe { element.GetCachedPropertyValue(property) };
    value.ok().and_then(|value| bool::try_from(&value).ok()).unwrap_or(false)
}

struct Reader<'a>(&'a Client);

impl Source for Reader<'_> {
    type Handle = Element;

    fn password(&self, element: &Element) -> Option<bool> {
        // SAFETY: an element alive through the call, whose password flag the light request cached.
        flag(unsafe { element.0.CachedIsPassword() })
    }

    fn bare(&self, element: &Element) -> (String, Option<Rect>) {
        // SAFETY: an element alive through the call, whose control type and place the light request cached.
        let (kind, bounds) = unsafe { (element.0.CachedControlType(), element.0.CachedBoundingRectangle()) };
        (String::from(control_type_name(kind.map_or(0, |kind| kind.0))), rect_of(bounds))
    }

    fn node(&self, element: &Element) -> Node {
        // SAFETY: an element alive through the call and a request this thread built; the answer is a copy with the full cache.
        let full = unsafe { element.0.BuildUpdatedCache(&self.0.full) }.unwrap_or_else(|_| element.0.clone());
        // SAFETY: an element alive through the calls, whose properties the full request cached; a missing one answers with an error.
        let (kind, name, id, bounds, enabled, focused) = unsafe {
            (
                full.CachedControlType(),
                full.CachedName(),
                full.CachedAutomationId(),
                full.CachedBoundingRectangle(),
                full.CachedIsEnabled(),
                full.CachedHasKeyboardFocus(),
            )
        };
        let mut patterns = Patterns::default();
        for (property, pattern) in PATTERN_PROPERTIES {
            if variant_flag(&full, property) {
                patterns = patterns.with(pattern);
            }
        }
        let value = patterns.contains(Patterns::VALUE).then(|| cached_value(&full)).flatten();
        Node {
            role: String::from(control_type_name(kind.map_or(0, |kind| kind.0))),
            name: text(name),
            value,
            automation_id: text(id),
            bounds: rect_of(bounds),
            enabled: flag(enabled).unwrap_or(true),
            focused: flag(focused).unwrap_or(false),
            password: false,
            patterns,
        }
    }

    fn children(&self, element: &Element, most: usize) -> Vec<Element> {
        // SAFETY: an element alive through the call, the control view's condition and the light request, all made by this thread's client.
        let found = unsafe { element.0.FindAllBuildCache(TreeScope_Children, &self.0.view, &self.0.light) };
        let Ok(found) = found else { return Vec::new() };
        // SAFETY: an array alive through the call.
        let length = unsafe { found.Length() }.unwrap_or(0);
        (0..length.min(i32::try_from(most).unwrap_or(i32::MAX)))
            // SAFETY: an array alive through the call and an index below its length.
            .filter_map(|at| unsafe { found.GetElement(at) }.ok().map(Element))
            .collect()
    }
}

fn cached_value(element: &IUIAutomationElement) -> Option<String> {
    // SAFETY: an element alive through the call, whose value the full request cached.
    let value = unsafe { element.GetCachedPropertyValue(UIA_ValueValuePropertyId) }.ok()?;
    BSTR::try_from(&value).ok().map(|text| text.to_string())
}

/// The top-level window with this handle, as an element.
pub fn window(hwnd: isize) -> Option<Element> {
    with_client(|client| {
        // SAFETY: the client's automation object and a window handle of any value.
        unsafe { client.automation.ElementFromHandle(HWND(hwnd as *mut c_void)) }.ok().map(Element)
    })
}

/// The window's place and the elements under it, up to `limits` and until `stop` says so. A Chromium app builds its tree when a client first
/// asks, so a first look that finds next to nothing is made once more.
pub fn look(hwnd: isize, limits: Limits, stop: &dyn Fn() -> bool) -> Result<(Rect, Walked<Element>), LookError> {
    let root = window(hwnd).ok_or(LookError::NoWindow)?;
    let bounds = root.bounds().ok_or(LookError::NoWindow)?;
    let mut walked = with_client(|client| Some(model::walk(&Reader(client), &root, limits, stop))).ok_or(LookError::Failed)?;
    if walked.nodes.len() < 4 && !stop() {
        thread::sleep(Duration::from_millis(300));
        if let Some(again) = with_client(|client| Some(model::walk(&Reader(client), &root, limits, stop))) {
            walked = again;
        }
    }
    Ok((bounds, walked))
}

impl Element {
    /// Where the element is on the screen, in pixels.
    pub fn bounds(&self) -> Option<Rect> {
        let _aware = PerMonitor::enter();
        // SAFETY: an element alive through the call.
        rect_of(unsafe { self.0.CurrentBoundingRectangle() })
    }

    /// Whether the element is a password field: by its `IsPassword` flag, and an element whose flag can't be read counts as one.
    pub fn is_password(&self) -> bool {
        // SAFETY: an element alive through the call.
        flag(unsafe { self.0.CurrentIsPassword() }).is_none_or(|password| password)
    }

    pub fn pid(&self) -> Option<u32> {
        // SAFETY: an element alive through the call.
        unsafe { self.0.CurrentProcessId() }.ok().and_then(|pid| u32::try_from(pid).ok())
    }

    /// What the element says of itself, read now. A password field gives only that it is one (`Node::secret`).
    pub fn node(&self) -> Node {
        if self.is_password() {
            // SAFETY: an element alive through the call.
            let kind = unsafe { self.0.CurrentControlType() }.map_or(0, |kind| kind.0);
            return Node::secret(control_type_name(kind), self.bounds());
        }
        with_client(|client| Some(Reader(client).node(&Element(self.0.clone())))).unwrap_or_else(|| Node::secret("Element", None))
    }

    /// The first `most` children in the control view.
    pub fn children(&self, most: usize) -> Vec<Self> {
        with_client(|client| Some(Reader(client).children(self, most))).unwrap_or_default()
    }

    /// The element at a point of the screen, if it belongs to the process `pid`.
    pub fn at(point: (i32, i32), pid: u32) -> Option<Self> {
        let found = with_client(|client| {
            // SAFETY: the client's automation object and a point of any value.
            unsafe { client.automation.ElementFromPoint(POINT { x: point.0, y: point.1 }) }.ok().map(Self)
        })?;
        (found.pid() == Some(pid)).then_some(found)
    }

    /// The element holding the keyboard's focus, if it belongs to the process `pid`: only the window in front has one.
    pub fn focused(pid: u32) -> Option<Self> {
        let found = with_client(|client| {
            // SAFETY: the client's automation object.
            unsafe { client.automation.GetFocusedElement() }.ok().map(Self)
        })?;
        (found.pid() == Some(pid)).then_some(found)
    }

    /// Presses the element as a click would, without moving the pointer: Invoke, else Toggle, else Select. A control that opens a modal
    /// dialog doesn't return from Invoke until the dialog closes, so the press is waited for briefly and then left to finish. `None` where the
    /// element gave none of the three, so none was called.
    pub fn press(&self) -> Option<Pressed> {
        let (sender, receiver) = mpsc::channel();
        let element = self.clone();
        thread::spawn(move || {
            // SAFETY: the thread joins the multithreaded apartment, as every thread that calls an element does.
            unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok() };
            sender.send(element.press_now()).ok();
        });
        match receiver.recv_timeout(INVOKE_WAIT) {
            Ok(done) => done,
            Err(_) => Some(Pressed::Pending),
        }
    }

    // The first of the patterns the element has takes the press, and its answer is the press's: past an error no other pattern is tried.
    fn press_now(&self) -> Option<Pressed> {
        let pressed = |done: windows::core::Result<()>, by| Some(if done.is_ok() { Pressed::By(by) } else { Pressed::Errored });
        // SAFETY: an element alive through the calls; each asks for one pattern, which an element without it answers with an error.
        unsafe {
            if let Ok(pattern) = self.0.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                return pressed(pattern.Invoke(), "invoke");
            }
            if let Ok(pattern) = self.0.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
                return pressed(pattern.Toggle(), "toggle");
            }
            if let Ok(pattern) = self.0.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                return pressed(pattern.Select(), "select");
            }
        }
        None
    }

    /// Opens a menu item or other element that expands: its Expand, else its Invoke.
    pub fn expand(&self) -> bool {
        // SAFETY: an element alive through the call; an element without the pattern answers with an error.
        let expanded = unsafe { self.0.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) }.ok().is_some_and(|pattern| {
            // SAFETY: a pattern alive through the call.
            unsafe { pattern.Expand() }.is_ok()
        });
        expanded || self.press() == Some(Pressed::By("invoke"))
    }

    /// Gives the element the keyboard's focus.
    pub fn focus(&self) -> bool {
        // SAFETY: an element alive through the call.
        unsafe { self.0.SetFocus() }.is_ok()
    }

    /// Whether the element says it is enabled; one that says nothing counts as enabled.
    pub fn enabled(&self) -> bool {
        // SAFETY: an element alive through the call.
        flag(unsafe { self.0.CurrentIsEnabled() }).unwrap_or(true)
    }

    /// The element's value as text, from its Value pattern. Never asked of a password field.
    pub fn value(&self) -> Option<String> {
        if self.is_password() {
            return None;
        }
        // SAFETY: an element alive through the call; an element without the pattern answers with an error.
        let pattern = unsafe { self.0.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }.ok()?;
        // SAFETY: a pattern alive through the call.
        unsafe { pattern.CurrentValue() }.ok().map(|text| text.to_string())
    }

    /// Puts `typed` in the element in place of everything it held. False for a password field, a read-only element, or one that refuses it.
    pub fn set_value(&self, typed: &str) -> bool {
        if self.is_password() {
            return false;
        }
        // SAFETY: an element alive through the call; an element without the pattern answers with an error.
        let Ok(pattern) = (unsafe { self.0.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }) else { return false };
        // SAFETY: a pattern alive through the calls.
        let writable = unsafe { pattern.CurrentIsReadOnly() }.is_ok_and(|read_only| !read_only.as_bool());
        // SAFETY: a pattern alive through the call and a string it copies.
        writable && unsafe { pattern.SetValue(&BSTR::from(typed)) }.is_ok()
    }

    /// Types `typed` into the field by setting its value, as the Mac puts text in through accessibility, where that leaves what typing would
    /// (`model::typed_value`, in a framework whose fields take a set value as their own text, `model::sets_value`), and reads it back. A value
    /// that doesn't read back as set is put back as it was, and the text is typed key by key instead.
    pub fn type_value(&self, typed: &str) -> Typed {
        // SAFETY: an element alive through the call.
        let framework = unsafe { self.0.CurrentFrameworkId() }.map(|name| name.to_string()).unwrap_or_default();
        if !model::sets_value(&framework) || self.is_password() {
            return Typed::Not;
        }
        let Some(before) = self.value() else { return Typed::Not };
        let Some(after) = model::typed_value(&before, self.caret(), typed) else { return Typed::Not };
        // Read again right before the set: a field that became a password field since is never set.
        if self.is_password() || !self.set_value(&after) {
            return if self.value().as_ref() == Some(&before) { Typed::Not } else { Typed::Changed };
        }
        if self.value().as_ref() == Some(&after) {
            self.caret_to_end();
            return Typed::Set;
        }
        if self.set_value(&before) && self.value().as_ref() == Some(&before) { Typed::Not } else { Typed::Changed }
    }

    // Where the caret is, from the text pattern: over all of the text, collapsed after its last character, or anywhere else, as a field that
    // won't say is taken to be.
    fn caret(&self) -> model::Caret {
        self.read_caret().unwrap_or(model::Caret::Elsewhere)
    }

    fn read_caret(&self) -> Option<model::Caret> {
        // SAFETY: an element alive through the call; an element without the pattern answers with an error.
        let text = unsafe { self.0.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) }.ok()?;
        // SAFETY: a pattern alive through the calls; each gives an array or a range this code holds.
        let (selection, whole) = unsafe { (text.GetSelection().ok()?, text.DocumentRange().ok()?) };
        // SAFETY: an array alive through the call.
        if unsafe { selection.Length() }.ok()? != 1 {
            return None;
        }
        // SAFETY: an array alive through the call, which holds one range.
        let range = unsafe { selection.GetElement(0) }.ok()?;
        let compare = |from: TextPatternRangeEndpoint, to: TextPatternRangeEndpoint| {
            // SAFETY: two ranges of the same text alive through the call.
            unsafe { range.CompareEndpoints(from, &whole, to) }.ok()
        };
        let all = compare(TextPatternRangeEndpoint_Start, TextPatternRangeEndpoint_Start)? == 0
            && compare(TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_End)? == 0;
        let at_end = compare(TextPatternRangeEndpoint_Start, TextPatternRangeEndpoint_End)? == 0;
        Some(if all {
            model::Caret::All
        } else if at_end {
            model::Caret::End
        } else {
            model::Caret::Elsewhere
        })
    }

    // Puts the caret after the last character, where typing would have left it; a field that won't say where it is keeps the caret it has.
    fn caret_to_end(&self) {
        // SAFETY: an element alive through the call; an element without the pattern answers with an error.
        let Ok(text) = (unsafe { self.0.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) }) else { return };
        // SAFETY: a pattern alive through the calls, and a range of its text collapsed onto its own end, then selected.
        unsafe {
            if let Ok(whole) = text.DocumentRange()
                && whole.MoveEndpointByRange(TextPatternRangeEndpoint_Start, &whole, TextPatternRangeEndpoint_End).is_ok()
            {
                whole.Select().ok();
            }
        }
    }

    /// Whether this is the same element as `other`, as UI Automation compares them.
    pub fn same_as(&self, other: &Self) -> bool {
        with_client(|client| {
            // SAFETY: the client's automation object and two elements alive through the call.
            unsafe { client.automation.CompareElements(&self.0, &other.0) }.ok().map(|same| same.as_bool())
        })
        .unwrap_or(false)
    }

    /// Whether this element is `field` or inside it, a few levels down: where the focus lands when a field is focused (a combo box's text).
    pub fn within(&self, field: &Self) -> bool {
        with_client(|client| {
            // SAFETY: the client's automation object; the walker is the raw view's.
            let walker = unsafe { client.automation.RawViewWalker() }.ok()?;
            let mut at = self.0.clone();
            for _ in 0..=WITHIN_LEVELS {
                // SAFETY: the client's automation object and two elements alive through the call.
                if unsafe { client.automation.CompareElements(&at, &field.0) }.is_ok_and(|same| same.as_bool()) {
                    return Some(true);
                }
                // SAFETY: a walker and an element alive through the call; the root's parent is an error.
                at = unsafe { walker.GetParentElement(&at) }.ok()?;
            }
            Some(false)
        })
        .unwrap_or(false)
    }

    /// The window's menu bar, if it has one.
    pub fn menu_bar(&self) -> Option<Self> {
        self.find_by(&[(UIA_ControlTypePropertyId, VARIANT::from(UIA_MenuBarControlTypeId.0))])
    }

    // The first element below this one whose properties are all these.
    fn find_by(&self, wanted: &[(UIA_PROPERTY_ID, VARIANT)]) -> Option<Self> {
        with_client(|client| {
            let mut condition: Option<IUIAutomationCondition> = None;
            for (property, value) in wanted {
                // SAFETY: the client's automation object, a property id and a value it copies.
                let next = unsafe { client.automation.CreatePropertyCondition(*property, value) }.ok()?;
                condition = Some(match condition {
                    // SAFETY: two conditions alive through the call.
                    Some(before) => unsafe { client.automation.CreateAndCondition(&before, &next) }.ok()?,
                    None => next,
                });
            }
            // SAFETY: an element, a condition made above and the scope, all alive through the call.
            unsafe { self.0.FindFirst(TreeScope_Descendants, &condition?) }.ok().map(Self)
        })
    }

    /// The first menu item below this element with this name.
    pub fn menu_item(&self, name: &str) -> Option<Self> {
        self.find_by(&[(UIA_ControlTypePropertyId, VARIANT::from(UIA_MenuItemControlTypeId.0)), (UIA_NamePropertyId, VARIANT::from(name))])
    }

    /// The menu items that the app's other windows show (a menu that opens is a window of its own in many apps), found from the desktop.
    pub fn popup_menu_item(pid: u32, name: &str) -> Option<Self> {
        with_client(|client| {
            // SAFETY: the client's automation object.
            let desktop = unsafe { client.automation.GetRootElement() }.ok()?;
            // SAFETY: an element, the control view's condition and the scope, alive through the call.
            let windows = unsafe { desktop.FindAll(TreeScope_Children, &client.view) }.ok()?;
            // SAFETY: an array alive through the call.
            let length = unsafe { windows.Length() }.unwrap_or(0);
            (0..length).find_map(|at| {
                // SAFETY: an array alive through the call and an index below its length.
                let popup = Self(unsafe { windows.GetElement(at) }.ok()?);
                if popup.pid() != Some(pid) {
                    return None;
                }
                popup.menu_item(name)
            })
        })
    }

    /// Every element below this one of this control type in the whole subtree, for the probe to find a button.
    pub fn find_all_named(&self, name: &str) -> Vec<Self> {
        with_client(|client| {
            // SAFETY: the client's automation object, a property id and a value it copies.
            let condition = unsafe { client.automation.CreatePropertyCondition(UIA_NamePropertyId, &VARIANT::from(name)) }.ok()?;
            // SAFETY: an element, a condition and the scope, alive through the call.
            let found = unsafe { self.0.FindAll(TreeScope_Subtree, &condition) }.ok()?;
            // SAFETY: an array alive through the call.
            let length = unsafe { found.Length() }.unwrap_or(0);
            // SAFETY: an array alive through the call and an index below its length.
            Some((0..length).filter_map(|at| unsafe { found.GetElement(at) }.ok().map(Self)).collect())
        })
        .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;
    use std::time::{Duration, Instant};

    use windows::Win32::UI::Accessibility::UIA_EditControlTypeId;

    use super::*;

    // The element with the keyboard's focus once `wanted` says it is the one, within `seconds`.
    fn focused_when(seconds: u64, wanted: impl Fn(&Element) -> bool) -> Option<Element> {
        let until = Instant::now() + Duration::from_secs(seconds);
        while Instant::now() < until {
            let found = with_client(|client| {
                // SAFETY: the client's automation object.
                unsafe { client.automation.GetFocusedElement() }.ok().map(Element)
            });
            if let Some(found) = found.filter(|found| wanted(found)) {
                return Some(found);
            }
            thread::sleep(Duration::from_millis(200));
        }
        None
    }

    #[test]
    #[ignore = "by hand: opens Character Map and types into its Characters to copy field"]
    fn a_win32_field_is_typed_into_by_its_value() {
        let root = std::env::var("SystemRoot").expect("SystemRoot");
        let mut child = Command::new(std::path::Path::new(&root).join("System32").join("charmap.exe")).spawn().expect("Character Map");
        let pid = child.id();
        let window = (0..50)
            .find_map(|_| {
                thread::sleep(Duration::from_millis(100));
                super::super::system::top_windows().into_iter().find(|window| window.pid == pid)
            })
            .expect("its window");
        let root = super::window(window.hwnd).expect("its element");
        let field = root.find_by(&[(UIA_ControlTypePropertyId, VARIANT::from(UIA_EditControlTypeId.0))]).expect("its field");
        assert_eq!(field.type_value("ab"), Typed::Set);
        assert_eq!(field.value().as_deref(), Some("ab"));
        assert_eq!(field.type_value("cd"), Typed::Set, "after its last character, where the set put the caret");
        assert_eq!(field.value().as_deref(), Some("abcd"));
        child.kill().ok();
        child.wait().ok();
    }

    #[test]
    #[ignore = "by hand: within 15 seconds, click into an empty text field of a page in Chrome or Edge"]
    fn a_web_field_is_typed_into_key_by_key() {
        let framework = |element: &Element| {
            // SAFETY: an element alive through the call.
            unsafe { element.0.CurrentFrameworkId() }.map(|name| name.to_string()).unwrap_or_default()
        };
        let field = focused_when(15, |element| framework(element) == "Chrome" && element.value().is_some()).expect("a web page's field");
        let before = field.value();
        assert_eq!(field.type_value("x"), Typed::Not);
        assert_eq!(field.value(), before, "nothing was set");
    }

    #[test]
    #[ignore = "by hand: within 15 seconds, click into a text field, then within 15 more into a password field"]
    fn focus_moving_into_a_password_field_stops_typing() {
        let typing = focused_when(15, |element| !element.is_password() && element.value().is_some()).expect("a text field");
        let now = focused_when(15, Element::is_password).expect("a password field");
        assert!(!now.same_as(&typing) && typing.same_as(&typing));
        assert!(!now.within(&typing));
        let focus = model::Focus { same: now.same_as(&typing), password: now.is_password() || typing.is_password() };
        assert_eq!(model::focus_moved(Some(focus)), Some(model::Moved::Secure));
    }
}
