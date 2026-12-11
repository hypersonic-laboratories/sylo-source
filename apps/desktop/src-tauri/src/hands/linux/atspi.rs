//! The accessibility tree of the apps on a Linux desktop, through AT-SPI: libatspi is opened at run time (`dlopen`, as the PAM loader in
//! `keys::linux` does), so the program starts on a machine without it and every call says "unavailable" there. The functions are declared by
//! hand below, from atspi-accessible.h and its siblings; no header and no binding crate is involved.
//!
//! A GTK or Qt app answers AT-SPI only once the session's accessibility flag is on (`org.a11y.Status` `IsEnabled` on the session bus);
//! until then its window shows as a bare frame. `enable_accessibility` turns it on. It is a session-wide switch that desktop screen readers
//! turn on too, and it is called only from an op the person's Sylo started (`hands::linux`), never at startup.
//!
//! A `Handle` owns one reference to a GObject and is shared between threads: the reference count is atomic, and every call that uses it
//! goes through one `Atspi`, whose D-Bus calls the adapter makes from one op at a time.
#![allow(unsafe_code)]

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::sync::OnceLock;
use std::time::Duration;

use super::proc::run;
use super::tree::{Info, Rect, Source, States};

/// `GError`: a domain, a code and a message.
#[repr(C)]
struct GError {
    domain: u32,
    code: c_int,
    message: *mut c_char,
}

/// `AtspiRect`, the boxed rectangle `atspi_component_get_extents` gives.
#[repr(C)]
struct AtspiRect {
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
}

const COORD_SCREEN: c_int = 0;
// AtspiStateType's numbers (atspi-constants.h).
const STATE_ACTIVE: c_int = 1;
const STATE_CHECKED: c_int = 4;
const STATE_EDITABLE: c_int = 7;
const STATE_ENABLED: c_int = 8;
const STATE_SENSITIVE: c_int = 24;
const STATE_FOCUSABLE: c_int = 11;
const STATE_FOCUSED: c_int = 12;
const STATE_SELECTED: c_int = 23;
const STATE_SHOWING: c_int = 25;
const STATE_IS_DEFAULT: c_int = 39;
/// The most characters of a node's text one read takes.
const MOST_TEXT: c_int = 400;

type Err = *mut *mut GError;
type Obj = *mut c_void;

/// The C functions, found once.
struct Fns {
    init: unsafe extern "C" fn() -> c_int,
    get_desktop: unsafe extern "C" fn(c_int) -> Obj,
    child_count: unsafe extern "C" fn(Obj, Err) -> c_int,
    child_at: unsafe extern "C" fn(Obj, c_int, Err) -> Obj,
    name: unsafe extern "C" fn(Obj, Err) -> *mut c_char,
    description: unsafe extern "C" fn(Obj, Err) -> *mut c_char,
    role_name: unsafe extern "C" fn(Obj, Err) -> *mut c_char,
    role: unsafe extern "C" fn(Obj, Err) -> c_int,
    process_id: unsafe extern "C" fn(Obj, Err) -> c_int,
    state_set: unsafe extern "C" fn(Obj) -> Obj,
    state_contains: unsafe extern "C" fn(Obj, c_int) -> c_int,
    component: unsafe extern "C" fn(Obj) -> Obj,
    extents: unsafe extern "C" fn(Obj, c_int, Err) -> *mut AtspiRect,
    grab_focus: unsafe extern "C" fn(Obj, Err) -> c_int,
    at_point: unsafe extern "C" fn(Obj, c_int, c_int, c_int, Err) -> Obj,
    action: unsafe extern "C" fn(Obj) -> Obj,
    n_actions: unsafe extern "C" fn(Obj, Err) -> c_int,
    action_name: unsafe extern "C" fn(Obj, c_int, Err) -> *mut c_char,
    do_action: unsafe extern "C" fn(Obj, c_int, Err) -> c_int,
    text: unsafe extern "C" fn(Obj) -> Obj,
    character_count: unsafe extern "C" fn(Obj, Err) -> c_int,
    get_text: unsafe extern "C" fn(Obj, c_int, c_int, Err) -> *mut c_char,
    caret: unsafe extern "C" fn(Obj, Err) -> c_int,
    editable: unsafe extern "C" fn(Obj) -> Obj,
    insert_text: unsafe extern "C" fn(Obj, c_int, *const c_char, c_int, Err) -> c_int,
    set_text_contents: unsafe extern "C" fn(Obj, *const c_char, Err) -> c_int,
    object_ref: unsafe extern "C" fn(Obj) -> Obj,
    object_unref: unsafe extern "C" fn(Obj),
    free: unsafe extern "C" fn(*mut c_void),
    error_free: unsafe extern "C" fn(*mut GError),
}

fn load() -> Option<Fns> {
    let open = |name: &CStr| {
        // SAFETY: dlopen takes a NUL-terminated name and flags; the library stays loaded for the process's life (it is never closed).
        let library = unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_NOW | libc::RTLD_GLOBAL) };
        (!library.is_null()).then_some(library)
    };
    let atspi = open(c"libatspi.so.0")?;
    let gobject = open(c"libgobject-2.0.so.0")?;
    let glib = open(c"libglib-2.0.so.0")?;
    let find = |library: *mut c_void, name: &CStr| {
        // SAFETY: dlsym takes the handle dlopen gave and a NUL-terminated name, and gives the symbol's address or null.
        let found = unsafe { libc::dlsym(library, name.as_ptr()) };
        (!found.is_null()).then_some(found)
    };
    macro_rules! symbol {
        ($library:expr, $name:literal, $type:ty) => {{
            let address = find($library, $name)?;
            // SAFETY: the address is the library function of that name, whose C declaration (libatspi's headers) the type above matches.
            unsafe { std::mem::transmute::<*mut c_void, $type>(address) }
        }};
    }
    Some(Fns {
        init: symbol!(atspi, c"atspi_init", unsafe extern "C" fn() -> c_int),
        get_desktop: symbol!(atspi, c"atspi_get_desktop", unsafe extern "C" fn(c_int) -> Obj),
        child_count: symbol!(atspi, c"atspi_accessible_get_child_count", unsafe extern "C" fn(Obj, Err) -> c_int),
        child_at: symbol!(atspi, c"atspi_accessible_get_child_at_index", unsafe extern "C" fn(Obj, c_int, Err) -> Obj),
        name: symbol!(atspi, c"atspi_accessible_get_name", unsafe extern "C" fn(Obj, Err) -> *mut c_char),
        description: symbol!(atspi, c"atspi_accessible_get_description", unsafe extern "C" fn(Obj, Err) -> *mut c_char),
        role_name: symbol!(atspi, c"atspi_accessible_get_role_name", unsafe extern "C" fn(Obj, Err) -> *mut c_char),
        role: symbol!(atspi, c"atspi_accessible_get_role", unsafe extern "C" fn(Obj, Err) -> c_int),
        process_id: symbol!(atspi, c"atspi_accessible_get_process_id", unsafe extern "C" fn(Obj, Err) -> c_int),
        state_set: symbol!(atspi, c"atspi_accessible_get_state_set", unsafe extern "C" fn(Obj) -> Obj),
        state_contains: symbol!(atspi, c"atspi_state_set_contains", unsafe extern "C" fn(Obj, c_int) -> c_int),
        component: symbol!(atspi, c"atspi_accessible_get_component_iface", unsafe extern "C" fn(Obj) -> Obj),
        extents: symbol!(atspi, c"atspi_component_get_extents", unsafe extern "C" fn(Obj, c_int, Err) -> *mut AtspiRect),
        grab_focus: symbol!(atspi, c"atspi_component_grab_focus", unsafe extern "C" fn(Obj, Err) -> c_int),
        at_point: symbol!(atspi, c"atspi_component_get_accessible_at_point", unsafe extern "C" fn(Obj, c_int, c_int, c_int, Err) -> Obj),
        action: symbol!(atspi, c"atspi_accessible_get_action_iface", unsafe extern "C" fn(Obj) -> Obj),
        n_actions: symbol!(atspi, c"atspi_action_get_n_actions", unsafe extern "C" fn(Obj, Err) -> c_int),
        action_name: symbol!(atspi, c"atspi_action_get_action_name", unsafe extern "C" fn(Obj, c_int, Err) -> *mut c_char),
        do_action: symbol!(atspi, c"atspi_action_do_action", unsafe extern "C" fn(Obj, c_int, Err) -> c_int),
        text: symbol!(atspi, c"atspi_accessible_get_text_iface", unsafe extern "C" fn(Obj) -> Obj),
        character_count: symbol!(atspi, c"atspi_text_get_character_count", unsafe extern "C" fn(Obj, Err) -> c_int),
        get_text: symbol!(atspi, c"atspi_text_get_text", unsafe extern "C" fn(Obj, c_int, c_int, Err) -> *mut c_char),
        caret: symbol!(atspi, c"atspi_text_get_caret_offset", unsafe extern "C" fn(Obj, Err) -> c_int),
        editable: symbol!(atspi, c"atspi_accessible_get_editable_text_iface", unsafe extern "C" fn(Obj) -> Obj),
        insert_text: symbol!(atspi, c"atspi_editable_text_insert_text", unsafe extern "C" fn(Obj, c_int, *const c_char, c_int, Err) -> c_int),
        set_text_contents: symbol!(atspi, c"atspi_editable_text_set_text_contents", unsafe extern "C" fn(Obj, *const c_char, Err) -> c_int),
        object_ref: symbol!(gobject, c"g_object_ref", unsafe extern "C" fn(Obj) -> Obj),
        object_unref: symbol!(gobject, c"g_object_unref", unsafe extern "C" fn(Obj)),
        free: symbol!(glib, c"g_free", unsafe extern "C" fn(*mut c_void)),
        error_free: symbol!(glib, c"g_error_free", unsafe extern "C" fn(*mut GError)),
    })
}

fn fns() -> Option<&'static Fns> {
    static FNS: OnceLock<Option<Fns>> = OnceLock::new();
    FNS.get_or_init(load).as_ref()
}

/// Why AT-SPI gave nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// libatspi or glib isn't installed here.
    Missing,
    /// There is no accessibility bus: the session has no AT-SPI, or no session bus.
    NoBus,
}

/// One reference to an accessible object (or to one of its interfaces). Dropping it gives the reference back.
pub struct Handle(Obj);

// SAFETY: a GObject's reference count is atomic, and the pointer is only passed to libatspi calls, which the adapter makes one op at a time.
unsafe impl Send for Handle {}
// SAFETY: as above: a shared handle is only ever passed to libatspi's own calls.
unsafe impl Sync for Handle {}

impl Clone for Handle {
    fn clone(&self) -> Self {
        if let Some(fns) = fns() {
            // SAFETY: the pointer is a live GObject this handle holds a reference to; g_object_ref adds one and gives the same object.
            unsafe { (fns.object_ref)(self.0) };
        }
        Self(self.0)
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        if let Some(fns) = fns() {
            // SAFETY: the pointer is a GObject this handle holds one reference to, given back once here.
            unsafe { (fns.object_unref)(self.0) };
        }
    }
}

impl std::fmt::Debug for Handle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Handle({:p})", self.0)
    }
}

/// A running app as AT-SPI lists it.
#[derive(Debug)]
pub struct App {
    pub handle: Handle,
    pub name: String,
    pub pid: Option<u32>,
}

/// The AT-SPI connection: the functions, and that the registry was reached.
#[derive(Clone, Copy)]
pub struct Atspi(&'static Fns);

impl Atspi {
    /// Loads libatspi and connects to the accessibility bus (`atspi_init`).
    pub fn open() -> Result<Self, Error> {
        let fns = fns().ok_or(Error::Missing)?;
        // SAFETY: the call takes nothing; it connects to the accessibility registry, and gives 0 on success and 1 when already connected.
        let started = unsafe { (fns.init)() };
        if started > 1 { Err(Error::NoBus) } else { Ok(Self(fns)) }
    }

    // Runs a call that takes the error out parameter; `None` when it set one (which is freed).
    fn guarded<T>(&self, call: impl FnOnce(Err) -> T) -> Option<T> {
        let mut error: *mut GError = std::ptr::null_mut();
        let value = call(&raw mut error);
        if error.is_null() {
            Some(value)
        } else {
            // SAFETY: the pointer is the GError the call just set, freed once.
            unsafe { (self.0.error_free)(error) };
            None
        }
    }

    // A string the call gave, copied and freed with g_free; `None` for null or an error.
    fn string(&self, got: Option<*mut c_char>) -> Option<String> {
        let pointer = got.filter(|pointer| !pointer.is_null())?;
        // SAFETY: the pointer is a NUL-terminated string the call allocated, read and then freed once with g_free.
        let text = unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned();
        // SAFETY: the pointer came from a libatspi call that gives ownership of a GLib allocation.
        unsafe { (self.0.free)(pointer.cast()) };
        Some(text)
    }

    fn handle(object: Obj) -> Option<Handle> {
        // Lazily: `then_some` would build a `Handle` of null first and drop it, which unrefs null.
        (!object.is_null()).then(|| Handle(object))
    }

    pub fn desktop(&self) -> Option<Handle> {
        // SAFETY: the call takes the desktop's index (0) and gives a reference this code owns, or null.
        Self::handle(unsafe { (self.0.get_desktop)(0) })
    }

    pub fn child_count(&self, node: &Handle) -> usize {
        // SAFETY: a live accessible and the error out parameter `guarded` supplies.
        self.guarded(|error| unsafe { (self.0.child_count)(node.0, error) }).and_then(|count| usize::try_from(count).ok()).unwrap_or(0)
    }

    /// The first `most` children of a node.
    pub fn children(&self, node: &Handle, most: usize) -> Vec<Handle> {
        let count = self.child_count(node).min(most);
        (0..count)
            .filter_map(|index| {
                let index = c_int::try_from(index).ok()?;
                // SAFETY: a live accessible, an index below its child count, and the error out parameter `guarded` supplies; gives an owned reference.
                self.guarded(|error| unsafe { (self.0.child_at)(node.0, index, error) }).and_then(Self::handle)
            })
            .collect()
    }

    pub fn name(&self, node: &Handle) -> Option<String> {
        // SAFETY: a live accessible and the error out parameter.
        let got = self.guarded(|error| unsafe { (self.0.name)(node.0, error) });
        self.string(got)
    }

    pub fn description(&self, node: &Handle) -> Option<String> {
        // SAFETY: a live accessible and the error out parameter.
        let got = self.guarded(|error| unsafe { (self.0.description)(node.0, error) });
        self.string(got)
    }

    /// AT-SPI's own role name (not translated) and the role's number.
    pub fn role(&self, node: &Handle) -> (String, i32) {
        // SAFETY: a live accessible and the error out parameter.
        let name = self.guarded(|error| unsafe { (self.0.role_name)(node.0, error) });
        // SAFETY: a live accessible and the error out parameter.
        let id = self.guarded(|error| unsafe { (self.0.role)(node.0, error) });
        (self.string(name).unwrap_or_default(), id.unwrap_or(0))
    }

    pub fn pid(&self, node: &Handle) -> Option<u32> {
        // SAFETY: a live accessible and the error out parameter.
        self.guarded(|error| unsafe { (self.0.process_id)(node.0, error) }).and_then(|pid| u32::try_from(pid).ok()).filter(|pid| *pid > 0)
    }

    pub fn states(&self, node: &Handle) -> States {
        // SAFETY: a live accessible; gives an owned state set or null.
        let Some(set) = Self::handle(unsafe { (self.0.state_set)(node.0) }) else { return States::default() };
        let has = |state: c_int| {
            // SAFETY: a live state set and a state number.
            unsafe { (self.0.state_contains)(set.0, state) != 0 }
        };
        States {
            focused: has(STATE_FOCUSED),
            focusable: has(STATE_FOCUSABLE),
            // GTK3 and Qt say ENABLED; GTK4 says SENSITIVE only.
            enabled: has(STATE_ENABLED) || has(STATE_SENSITIVE),
            showing: has(STATE_SHOWING),
            editable: has(STATE_EDITABLE),
            checked: has(STATE_CHECKED),
            selected: has(STATE_SELECTED),
            active: has(STATE_ACTIVE),
            default_button: has(STATE_IS_DEFAULT),
        }
    }

    fn component(&self, node: &Handle) -> Option<Handle> {
        // SAFETY: a live accessible; gives an owned interface reference or null.
        Self::handle(unsafe { (self.0.component)(node.0) })
    }

    /// The node's rectangle in screen coordinates; `None` for a node with no component or one that isn't drawn.
    pub fn bounds(&self, node: &Handle) -> Option<Rect> {
        let component = self.component(node)?;
        // SAFETY: a live component, the screen coordinate type and the error out parameter; gives a boxed rectangle or null.
        let rect = self.guarded(|error| unsafe { (self.0.extents)(component.0, COORD_SCREEN, error) })?;
        if rect.is_null() {
            return None;
        }
        // SAFETY: the pointer is the AtspiRect libatspi allocated, copied here and then freed once with g_free.
        let found = unsafe { Rect { x: (*rect).x, y: (*rect).y, width: (*rect).width, height: (*rect).height } };
        // SAFETY: the rectangle is a GLib allocation this code owns.
        unsafe { (self.0.free)(rect.cast()) };
        found.is_drawn().then_some(found)
    }

    /// Gives the node the keyboard focus.
    pub fn focus(&self, node: &Handle) -> bool {
        let Some(component) = self.component(node) else { return false };
        // SAFETY: a live component and the error out parameter.
        self.guarded(|error| unsafe { (self.0.grab_focus)(component.0, error) }).is_some_and(|done| done != 0)
    }

    /// The deepest node of `node`'s subtree at a screen point, or `None` when the point is in none of its children.
    pub fn at_point(&self, node: &Handle, x: i32, y: i32) -> Option<Handle> {
        let mut current = node.clone();
        let mut found = None;
        for _ in 0..24 {
            let component = self.component(&current)?;
            // SAFETY: a live component, a point, the screen coordinate type and the error out parameter; gives an owned reference or null.
            let child = self.guarded(|error| unsafe { (self.0.at_point)(component.0, x, y, COORD_SCREEN, error) }).and_then(Self::handle);
            let Some(child) = child else { break };
            found = Some(child.clone());
            current = child;
        }
        found
    }

    /// The names of the node's actions, in AT-SPI's order (the index is what `do_action` takes).
    pub fn actions(&self, node: &Handle) -> Vec<String> {
        // SAFETY: a live accessible; gives an owned interface reference or null.
        let Some(action) = Self::handle(unsafe { (self.0.action)(node.0) }) else { return Vec::new() };
        // SAFETY: a live action interface and the error out parameter.
        let count = self.guarded(|error| unsafe { (self.0.n_actions)(action.0, error) }).unwrap_or(0).clamp(0, 16);
        (0..count)
            .filter_map(|index| {
                // SAFETY: a live action interface, an index below its count and the error out parameter.
                let got = self.guarded(|error| unsafe { (self.0.action_name)(action.0, index, error) });
                self.string(got)
            })
            .collect()
    }

    /// Does the node's `index`th action (a press, for a button).
    pub fn do_action(&self, node: &Handle, index: usize) -> bool {
        let Ok(index) = c_int::try_from(index) else { return false };
        // SAFETY: a live accessible; gives an owned interface reference or null.
        let Some(action) = Self::handle(unsafe { (self.0.action)(node.0) }) else { return false };
        // SAFETY: a live action interface, an index and the error out parameter.
        self.guarded(|error| unsafe { (self.0.do_action)(action.0, index, error) }).is_some_and(|done| done != 0)
    }

    /// The node's text, at most 400 characters. Never asked of a password field: the caller checks the role first.
    pub fn text(&self, node: &Handle) -> Option<String> {
        // SAFETY: a live accessible; gives an owned interface reference or null.
        let text = Self::handle(unsafe { (self.0.text)(node.0) })?;
        // SAFETY: a live text interface and the error out parameter.
        let count = self.guarded(|error| unsafe { (self.0.character_count)(text.0, error) })?;
        if count <= 0 {
            return Some(String::new());
        }
        // SAFETY: a live text interface, a range inside its text, and the error out parameter.
        let got = self.guarded(|error| unsafe { (self.0.get_text)(text.0, 0, count.min(MOST_TEXT), error) });
        self.string(got)
    }

    /// Puts `text` where the caret is in an editable text node, and says whether it went in.
    pub fn insert_text(&self, node: &Handle, text: &str) -> bool {
        let Ok(owned) = CString::new(text) else { return false };
        let Ok(length) = c_int::try_from(text.len()) else { return false };
        // SAFETY: a live accessible; gives an owned interface reference or null.
        let (Some(read), Some(edit)) = (Self::handle(unsafe { (self.0.text)(node.0) }), Self::handle(unsafe { (self.0.editable)(node.0) })) else {
            return false;
        };
        // SAFETY: a live text interface and the error out parameter.
        let Some(caret) = self.guarded(|error| unsafe { (self.0.caret)(read.0, error) }) else { return false };
        // SAFETY: a live editable text interface, a caret offset, a NUL-terminated text with its byte length, and the error out parameter.
        self.guarded(|error| unsafe { (self.0.insert_text)(edit.0, caret.max(0), owned.as_ptr(), length, error) }).is_some_and(|done| done != 0)
    }

    /// Replaces the whole text of an editable text node.
    pub fn set_text(&self, node: &Handle, text: &str) -> bool {
        let Ok(owned) = CString::new(text) else { return false };
        // SAFETY: a live accessible; gives an owned interface reference or null.
        let Some(edit) = Self::handle(unsafe { (self.0.editable)(node.0) }) else { return false };
        // SAFETY: a live editable text interface, a NUL-terminated text and the error out parameter.
        self.guarded(|error| unsafe { (self.0.set_text_contents)(edit.0, owned.as_ptr(), error) }).is_some_and(|done| done != 0)
    }

    /// The apps AT-SPI lists, with their names and process ids.
    pub fn applications(&self) -> Vec<App> {
        let Some(desktop) = self.desktop() else { return Vec::new() };
        self.children(&desktop, 256)
            .into_iter()
            .map(|handle| {
                let (name, pid) = (self.name(&handle).unwrap_or_default(), self.pid(&handle));
                App { handle, name, pid }
            })
            .collect()
    }

    /// The app's windows (frames, dialogs and the like), and for each whether it is the active one.
    pub fn windows(&self, app: &Handle) -> Vec<(Handle, Info)> {
        self.children(app, 64)
            .into_iter()
            .map(|handle| {
                let info = self.node_info(&handle);
                (handle, info)
            })
            .filter(|(_, info)| info.is_window())
            .collect()
    }

    /// Everything the hands read of a node. A password field gives its role, bounds and states and nothing it says.
    pub fn node_info(&self, node: &Handle) -> Info {
        let (role, role_id) = self.role(node);
        let mut info = Info { role, role_id, bounds: self.bounds(node), states: self.states(node), ..Info::default() };
        if info.is_password() {
            return info;
        }
        info.name = self.name(node).unwrap_or_default();
        info.description = self.description(node).unwrap_or_default();
        info.actions = self.actions(node);
        if info.takes_text() {
            info.value = self.text(node);
        }
        info
    }
}

impl Source for Atspi {
    type Node = Handle;

    fn info(&self, node: &Handle) -> Info {
        self.node_info(node)
    }

    fn children(&self, node: &Handle, most: usize) -> Vec<Handle> {
        Self::children(self, node, most)
    }
}

const BUS: [&str; 6] = ["call", "--session", "--dest", "org.a11y.Bus", "--object-path", "/org/a11y/bus"];

/// Whether the session's accessibility flag is on (`org.a11y.Status` `IsEnabled`), or `None` when the session has no accessibility bus.
pub fn accessibility_enabled() -> Option<bool> {
    let mut arguments = BUS.to_vec();
    arguments.extend(["--method", "org.freedesktop.DBus.Properties.Get", "org.a11y.Status", "IsEnabled"]);
    run("gdbus", &arguments, Duration::from_secs(3)).map(|out| out.contains("true"))
}

/// Turns the session's accessibility flag on, which is what makes GTK and Qt apps answer AT-SPI with their whole window, and says whether it
/// is on now. It is the one step this code takes that changes something outside itself, so it is made only when the person's Sylo asked to
/// work in an app, and is not turned off again: other programs (a screen reader) may rely on it, and an app that has been asked once keeps
/// answering. Needs `gdbus` (glib's tool, on every GNOME and most other desktops); falls back to `dbus-send`.
pub fn enable_accessibility() -> bool {
    if accessibility_enabled() == Some(true) {
        return true;
    }
    let mut arguments = BUS.to_vec();
    arguments.extend(["--method", "org.freedesktop.DBus.Properties.Set", "org.a11y.Status", "IsEnabled", "<true>"]);
    if run("gdbus", &arguments, Duration::from_secs(3)).is_some() {
        return accessibility_enabled() == Some(true);
    }
    let sent = run(
        "dbus-send",
        &[
            "--session",
            "--dest=org.a11y.Bus",
            "--print-reply",
            "/org/a11y/bus",
            "org.freedesktop.DBus.Properties.Set",
            "string:org.a11y.Status",
            "string:IsEnabled",
            "variant:boolean:true",
        ],
        Duration::from_secs(3),
    )
    .is_some();
    sent && accessibility_enabled() != Some(false)
}
