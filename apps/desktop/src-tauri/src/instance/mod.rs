//! One instance of the app for each person: opening Sylo again while it runs shows the window it already has, and the second launch ends
//! before it starts anything of its own (a second window would hold a second device host, a second connection and the same files).
//!
//! - **macOS:** Launch Services opens an app that runs by bringing it forward (Tauri's `Reopen`, which shows the window), but `open -n`, which
//!   a restart into an update uses, starts another run whatever runs. So a lock on a file in the app's data folder (`mac`), held for the whole
//!   run, is the place: a plain second launch ends; a run an earlier one started on purpose (`--relaunched`) waits for that one to end.
//! - **Windows:** a named mutex in the person's own session, `Local\<identifier>`, says an instance runs; a named event beside it,
//!   `Local\<identifier>.show`, is how a second launch asks it to show its window. The second launch lets the first take the foreground
//!   (`AllowSetForegroundWindow`, as the person just opened it), sets the event and ends; the first waits on the event on a thread of its
//!   own and shows the window when it fires. Both are kernel objects that go with the last process holding them, so a crash leaves none.
//! - **Linux:** an abstract socket, `\0<identifier>.<uid>`, which the kernel removes with the process that holds it. A second launch connects,
//!   checks the peer is a process of the same user (`SO_PEERCRED`), writes `show` and ends. The first takes a connection only from a process
//!   of its own user. An abstract name can be taken by any user on the machine, so one held by another user's process is never obeyed: that
//!   launch runs on as if alone.
//!
//! Each channel's build has its own identifier, so a tester's staging and production apps run side by side.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(target_os = "macos", test))]
pub mod mac;
#[cfg(any(target_os = "linux", all(test, unix)))]
mod socket;
#[cfg(target_os = "windows")]
mod windows;

/// What claiming the app's one place gave.
pub enum Claim {
    /// This is the person's one instance: it answers the next launch once its window is up (`Held::serve`).
    First(Held),
    /// Another instance runs for this person, and was asked to show its window unless the claim was a quiet one: this launch ends.
    Second,
}

/// The place this instance holds, kept for the whole run.
pub struct Held {
    #[cfg(target_os = "linux")]
    place: linux::Place,
    #[cfg(target_os = "windows")]
    event: Option<self::windows::Event>,
}

impl Held {
    /// Answers each later launch by calling `show`, on a thread of its own. Where this run couldn't hold its place (the socket or the event
    /// couldn't be made, or another user's process holds the name), there is nothing to answer.
    pub fn serve(self, show: impl Fn() + Send + 'static) {
        #[cfg(target_os = "linux")]
        self.place.serve(show);
        #[cfg(target_os = "windows")]
        if let Some(event) = self.event {
            event.serve(show);
        }
        #[cfg(target_os = "macos")]
        let _ = show;
    }
}

/// The app is about to end itself and start again (into an update): from now on a launch isn't this run's to answer, so the new run takes
/// the place once this one has gone.
pub fn leaving() {
    #[cfg(target_os = "linux")]
    linux::leaving();
    #[cfg(target_os = "windows")]
    self::windows::leaving();
    #[cfg(target_os = "macos")]
    mac::leaving();
}

/// Claims the one place of the app `identifier` for this person, before anything of the app starts.
#[cfg(target_os = "linux")]
pub use self::linux::{claim, claim_quietly};
// `self::`, as the `windows` crate shares the module's name.
#[cfg(target_os = "windows")]
pub use self::windows::{claim, claim_quietly};

/// Claims the one place of the app. Where the lock can't be made, this run goes on alone, as on the other systems.
#[cfg(target_os = "macos")]
pub fn claim(identifier: &str) -> Claim {
    let path = crate::diagnostics::folder(identifier).map(|dir| dir.join("instance.lock"));
    match path.and_then(|path| mac::take(&path, mac::relaunched(std::env::args_os()), std::thread::sleep)) {
        Some(false) => Claim::Second,
        _ => Claim::First(Held {}),
    }
}

/// The claim of a launch nobody opened (at login, a wake from the browser): an instance that runs keeps its window as it was. The Mac's
/// claim asks nothing of a run that lives on, so it is the same claim, and such a launch holds the place as any other does.
#[cfg(target_os = "macos")]
pub fn claim_quietly(identifier: &str) -> Claim {
    claim(identifier)
}

#[cfg(test)]
mod tests {
    // `main.rs` is the program's own file, compiled into no test: this reads it for the order the claim depends on.
    #[test]
    fn a_launch_at_login_claims_quietly_and_no_other_does() {
        let main = include_str!("../main.rs");
        let read = main.find("let at_login = hands::login::at_login(std::env::args_os());").expect("the launch's flag is read");
        let claimed = main.find("instance::claim").expect("the claim");
        assert!(read < claimed, "whether this is a launch at login is known before the place is claimed");
        assert!(main.contains("match if at_login { instance::claim_quietly(&identifier) } else { instance::claim(&identifier) } {"));
        assert_eq!(main.matches("instance::claim_quietly(").count(), 1);
        assert_eq!(main.matches("instance::claim(").count(), 1);
    }
}
