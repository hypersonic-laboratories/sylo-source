//! Which kind of Linux session this is, and what the hands can reach in it. Pure: the environment is read through a closure, so every case is
//! tested on every system.
//!
//! On X11 the hands reach everything (the window list, XTEST input, XGetImage pictures, and AT-SPI for the tree). On Wayland a normal client
//! has no global input and no global capture: only the windows an X server (XWayland) shows can be driven with XTEST, and a native Wayland
//! window is out of reach until the ScreenCast and RemoteDesktop portals are wired (docs/architecture/linux-wayland-hands.md). The adapter
//! never acts on a guess: a call it can't reach says so, with the reason below.

/// What kind of session the process runs in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A plain X11 session.
    X11,
    /// A Wayland session that also runs XWayland: X clients are reachable, native Wayland windows are not.
    XWayland,
    /// A Wayland session with no X display at all.
    Wayland,
    /// Neither a display nor a Wayland socket (a console, SSH, or a service).
    Headless,
}

/// What `detect` read: the kind, and the X display name when there is one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Session {
    pub kind: Kind,
    pub display: Option<String>,
}

/// What the hands can do here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    /// Everything: the tree, input and pictures.
    Full,
    /// Only the windows an X server shows; a window the X server doesn't list is a Wayland window and isn't reached.
    XClientsOnly,
    /// Nothing, for this reason.
    Unavailable(&'static str),
}

impl Session {
    /// Reads the session from the environment: `get` gives the value of a variable, or `None` when it isn't set or is empty.
    pub fn detect(get: &dyn Fn(&str) -> Option<String>) -> Self {
        let value = |name: &str| get(name).filter(|value| !value.trim().is_empty());
        let display = value("DISPLAY");
        let wayland = value("WAYLAND_DISPLAY");
        let declared = value("XDG_SESSION_TYPE").map(|kind| kind.to_ascii_lowercase());
        let wayland_session = wayland.is_some() || declared.as_deref() == Some("wayland");
        let kind = match (wayland_session, display.is_some()) {
            (true, true) => Kind::XWayland,
            (true, false) => Kind::Wayland,
            (false, true) => Kind::X11,
            (false, false) => Kind::Headless,
        };
        Self { kind, display }
    }

    /// The session of this process.
    pub fn current() -> Self {
        Self::detect(&|name| std::env::var(name).ok())
    }

    pub const fn reach(&self) -> Reach {
        match self.kind {
            Kind::X11 => Reach::Full,
            Kind::XWayland => Reach::XClientsOnly,
            Kind::Wayland => Reach::Unavailable(
                "This is a Wayland session with no X display, and Wayland lets no program press or read another program's windows without the screen sharing portal.",
            ),
            Kind::Headless => Reach::Unavailable("There is no screen here: no X display and no Wayland session."),
        }
    }

    /// The words for a window of an app the X server doesn't list, in a session where only X clients are reached.
    pub const fn wayland_window_reason() -> &'static str {
        "This app draws with Wayland, which doesn't let another program press or read its windows without the screen sharing portal."
    }
}

#[cfg(test)]
mod tests {
    use super::{Kind, Reach, Session};

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| pairs.iter().find(|(key, _)| *key == name).map(|(_, value)| String::from(*value))
    }

    #[test]
    fn x11_session_reaches_everything() {
        let session = Session::detect(&env(&[("XDG_SESSION_TYPE", "x11"), ("DISPLAY", ":0")]));
        assert_eq!(session, Session { kind: Kind::X11, display: Some(String::from(":0")) });
        assert_eq!(session.reach(), Reach::Full);
        // A display alone, as under Xvfb or SSH X forwarding, is X11 too.
        assert_eq!(Session::detect(&env(&[("DISPLAY", ":97")])).kind, Kind::X11);
    }

    #[test]
    fn wayland_with_xwayland_reaches_x_clients_only() {
        let session = Session::detect(&env(&[("XDG_SESSION_TYPE", "wayland"), ("WAYLAND_DISPLAY", "wayland-0"), ("DISPLAY", ":0")]));
        assert_eq!(session.kind, Kind::XWayland);
        assert_eq!(session.reach(), Reach::XClientsOnly);
        // A session that says wayland but whose socket variable was scrubbed is still Wayland.
        assert_eq!(Session::detect(&env(&[("XDG_SESSION_TYPE", "Wayland"), ("DISPLAY", ":1")])).kind, Kind::XWayland);
    }

    #[test]
    fn wayland_without_x_and_no_display_are_unavailable_with_a_reason() {
        let wayland = Session::detect(&env(&[("WAYLAND_DISPLAY", "wayland-1")]));
        assert_eq!(wayland.kind, Kind::Wayland);
        assert!(matches!(wayland.reach(), Reach::Unavailable(reason) if reason.contains("Wayland")));
        let none = Session::detect(&env(&[("XDG_SESSION_TYPE", "tty")]));
        assert_eq!(none.kind, Kind::Headless);
        assert!(matches!(none.reach(), Reach::Unavailable(reason) if reason.contains("no screen")));
        // An empty variable is not set.
        assert_eq!(Session::detect(&env(&[("DISPLAY", " ")])).kind, Kind::Headless);
    }
}
