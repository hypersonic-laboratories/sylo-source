//! Whether input is going to the app, for the update that goes in by itself when nobody is there (`Updates::install_when_idle`). The app
//! knows of its own window: a window in front is being used until the system says nobody has touched the keyboard or mouse for a while (a
//! window left in front all day while the person is away must not hold the update off for ever); once it isn't in front (another window is,
//! it is minimized or hidden), the time since then is how long the app has been idle.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// The window's focus, and since when it has been so.
pub struct Activity {
    state: Mutex<(bool, Instant)>,
}

impl Default for Activity {
    /// At the start the window is not yet in front, and the app is as idle as it has been running.
    fn default() -> Self {
        Self { state: Mutex::new((false, Instant::now())) }
    }
}

impl Activity {
    /// The window came to the front or lost it.
    pub fn focus(&self, focused: bool) {
        *self.state.lock().unwrap_or_else(PoisonError::into_inner) = (focused, Instant::now());
    }

    /// How long no input has gone to the app: while its window is in front, as long as the system says no key or mouse has been touched
    /// (`input`; nothing where it can't say, so a window in front is never idle there), otherwise the time since it stopped being in front.
    pub fn idle(&self, input: Option<Duration>) -> Duration {
        let (focused, since) = *self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if focused { input.unwrap_or(Duration::ZERO) } else { since.elapsed() }
    }
}
