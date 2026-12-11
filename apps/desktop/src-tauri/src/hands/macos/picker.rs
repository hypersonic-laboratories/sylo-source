//! The system's own picker for a folder, as a sheet on the window. What the person chooses in it is their own act, so it carries
//! `Confirmed` (rule 32); the page never sends a path. A choice counts only once the picker has been up for a second, as the
//! confirmation's "Allow" does.

#![allow(unsafe_code)]

use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_app_kit::{NSModalResponse, NSModalResponseOK, NSOpenPanel};
use objc2_foundation::{NSString, NSURL};
use tauri::AppHandle;

use super::super::commands::Picked;
use super::super::copy;
use super::super::store::Confirmed;
use crate::native::ExportPick;

/// What was chosen, read on the main thread as the sheet ended.
enum Chosen {
    Folder(PathBuf),
    Unreadable,
}

/// Shows the picker on the window and waits for the person.
pub fn pick(handle: &AppHandle) -> Picked {
    let (sender, receiver) = mpsc::channel::<Option<Chosen>>();
    let shown = super::on_window(handle, move |main, window| {
        let panel = NSOpenPanel::openPanel(main);
        panel.setAllowsMultipleSelection(false);
        panel.setResolvesAliases(true);
        panel.setCanChooseFiles(false);
        panel.setCanChooseDirectories(true);
        panel.setCanCreateDirectories(true);
        panel.setMessage(Some(&NSString::from_str(copy::template("picker.folder"))));
        // The handler keeps the panel until the sheet ends, and AppKit drops the handler once it has run.
        let kept = panel.clone();
        let since = Instant::now();
        let chosen = RcBlock::new(move |response: NSModalResponse| {
            let chosen = chose(response, since.elapsed()).then(|| kept.URL()).flatten().map(|url| read(&url));
            let _ = sender.send(chosen);
        });
        panel.beginSheetModalForWindow_completionHandler(window, &chosen);
    });
    if !shown {
        return Picked::Cancelled;
    }
    match receiver.recv().ok().flatten() {
        Some(Chosen::Folder(path)) => Picked::Folder { path, confirmed: Confirmed::by_the_person() },
        Some(Chosen::Unreadable) => Picked::Unreadable,
        None => Picked::Cancelled,
    }
}

// Whether the picker ended with a choice that counts. Its own button answers to Return, so a key already on its way when the page raised
// the picker would choose the folder it opened on: nothing chosen in its first second counts.
fn chose(response: NSModalResponse, shown_for: Duration) -> bool {
    response == NSModalResponseOK && super::counts(shown_for)
}

/// Shows the system's chooser for a password manager's export file as a sheet on the window, and waits for the person. What they choose is
/// their own act, so a choice counts only once the sheet has been up for a second, as the folder picker's does; the page never sends a path.
pub fn pick_export(handle: &AppHandle) -> ExportPick {
    let (sender, receiver) = mpsc::channel::<Option<ExportPick>>();
    let shown = super::on_window(handle, move |main, window| {
        let panel = NSOpenPanel::openPanel(main);
        panel.setAllowsMultipleSelection(false);
        panel.setResolvesAliases(true);
        panel.setCanChooseFiles(true);
        panel.setCanChooseDirectories(false);
        panel.setCanCreateDirectories(false);
        panel.setMessage(Some(&NSString::from_str(copy::template("picker.export"))));
        let kept = panel.clone();
        let since = Instant::now();
        let chosen = RcBlock::new(move |response: NSModalResponse| {
            let chosen = chose(response, since.elapsed())
                .then(|| kept.URL())
                .flatten()
                .map(|url| url.path().map_or(ExportPick::Unreadable, |path| ExportPick::File(PathBuf::from(path.to_string()))));
            let _ = sender.send(chosen);
        });
        panel.beginSheetModalForWindow_completionHandler(window, &chosen);
    });
    if !shown {
        return ExportPick::Cancelled;
    }
    receiver.recv().ok().flatten().unwrap_or(ExportPick::Cancelled)
}

fn read(url: &NSURL) -> Chosen {
    url.path().map_or(Chosen::Unreadable, |path| Chosen::Folder(PathBuf::from(path.to_string())))
}

/// The bundle id the app at `url` declares, read by the system from its bundle.
pub(super) fn bundle_id(url: &NSURL) -> Option<String> {
    let bundles = AnyClass::get(c"NSBundle")?;
    // SAFETY: +[NSBundle bundleWithURL:] takes a file URL and gives a bundle or nil; -bundleIdentifier gives a string or nil.
    let id: Option<Retained<NSString>> = unsafe {
        let bundle: Option<Retained<AnyObject>> = msg_send![bundles, bundleWithURL: url];
        match bundle {
            Some(bundle) => msg_send![&bundle, bundleIdentifier],
            None => None,
        }
    };
    id.map(|id| id.to_string())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK};

    use super::super::ARMS_AFTER;
    use super::chose;

    #[test]
    fn a_choice_counts_only_once_the_picker_was_up_a_second() {
        assert!(chose(NSModalResponseOK, ARMS_AFTER));
        assert!(chose(NSModalResponseOK, Duration::from_secs(60)));
        for early in [Duration::ZERO, Duration::from_millis(200), ARMS_AFTER - Duration::from_millis(1)] {
            assert!(!chose(NSModalResponseOK, early), "{early:?}");
        }
        assert!(!chose(NSModalResponseCancel, Duration::from_secs(60)), "Cancel chooses nothing");
    }
}
