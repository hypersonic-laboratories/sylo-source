//! The system's folder picker on a PC, as `macos/picker.rs` is a Mac's: the chooser (`device::chooser`) for a folder, owned by the host's window
//! and in the Mac's words, where nothing chosen in its first second counts. The pick is the person's yes (rule 32); the host walks it after.

use std::time::{Duration, Instant};

use crate::device::chooser::{self, Chosen, Wanted};
use crate::hands::commands::Picked;
use crate::hands::copy;
use crate::hands::store::Confirmed;

/// How long the folder picker is up before a choice in it counts: the Mac's second, as the page chooses the moment it shows.
pub(super) const ARMS_AFTER: Duration = Duration::from_millis(crate::hands::gate::YES_DELAY_MS);

/// The chooser for a folder, owned by the window `owner`, its time taken around it.
pub(super) fn pick(owner: usize) -> Picked {
    let since = Instant::now();
    let chosen = chooser::choose(Some(owner), Wanted::Folder, copy::template("picker.folder"));
    picked(chosen, since.elapsed())
}

// What the folder picker gave, as the host takes it, by the Mac's rules: nothing chosen in its first second counts, as Return already on its way
// when the page raised it would choose the folder it opened on. A path that isn't Unicode is unreadable, as no canonical path holds one.
fn picked(chosen: Chosen, shown_for: Duration) -> Picked {
    match chosen {
        Chosen::Path(_) | Chosen::Unreadable if shown_for < ARMS_AFTER => Picked::Cancelled,
        Chosen::Path(path) if path.to_str().is_some() => Picked::Folder { path, confirmed: Confirmed::by_the_person() },
        Chosen::Path(_) | Chosen::Unreadable => Picked::Unreadable,
        Chosen::Nothing => Picked::Cancelled,
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt as _;
    use std::path::PathBuf;
    use std::time::Duration;

    use super::{ARMS_AFTER, picked};
    use crate::device::chooser::Chosen;
    use crate::hands::commands::Picked;

    // The folder picker by the Mac's rules, read with no dialog: `pick` hands the chooser's answer and how long it was up to `picked`. A choice in its
    // first second is none, as Return already on its way would choose the folder it opened on; a path no canonical path can hold is unreadable.
    #[test]
    fn a_folder_picked_in_the_pickers_first_second_is_no_choice() {
        let folder = PathBuf::from(r"C:\Users\ana\Documents\Notes");
        assert_eq!(ARMS_AFTER, Duration::from_secs(1));
        for counts in [ARMS_AFTER, Duration::from_secs(60)] {
            let Picked::Folder { path, .. } = picked(Chosen::Path(folder.clone()), counts) else { panic!("a folder, {counts:?}") };
            assert_eq!(path, folder);
            assert!(matches!(picked(Chosen::Unreadable, counts), Picked::Unreadable), "{counts:?}");
        }
        for early in [Duration::ZERO, Duration::from_millis(200), ARMS_AFTER - Duration::from_millis(1)] {
            assert!(matches!(picked(Chosen::Path(folder.clone()), early), Picked::Cancelled), "{early:?}");
            assert!(matches!(picked(Chosen::Unreadable, early), Picked::Cancelled), "{early:?}");
        }
        assert!(matches!(picked(Chosen::Nothing, Duration::from_secs(60)), Picked::Cancelled), "closed");
        let odd: Vec<u16> = r"C:\Users\ana\x".encode_utf16().chain([0xD800]).collect();
        assert!(matches!(picked(Chosen::Path(PathBuf::from(OsString::from_wide(&odd))), ARMS_AFTER), Picked::Unreadable));
        // The chooser for a folder, in the Mac's words, its time taken around it.
        let code = include_str!("picker.rs").split("#[cfg(test)]").next().expect("the module's code");
        let pick = code.split("pub(super) fn pick(").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("pick");
        assert!(
            pick.contains("let since = Instant::now();\n    let chosen = chooser::choose(Some(owner), Wanted::Folder, copy::template(\"picker.folder\"));"),
            "{pick}"
        );
        assert!(pick.trim_end().ends_with("picked(chosen, since.elapsed())"), "{pick}");
    }
}
