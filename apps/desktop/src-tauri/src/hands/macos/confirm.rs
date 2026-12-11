//! The native confirmation of a change that loosens the settings (rule 32): an alert sheet on the window, which doesn't hold up the app while
//! it waits. Its words come from `commands::describe`, so from copy/en.json and the names the system gives, and its default is "Don't Allow":
//! Return answers it, and no key reaches "Allow". Only the person's click on "Allow" makes `Confirmed`, and only once the sheet has been up
//! for a second.

use std::cell::RefCell;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSAlertStyle, NSButton, NSModalResponse};
use objc2_foundation::NSString;
use tauri::AppHandle;

use super::super::commands::{Confirm, Confirmation};
use super::super::store::Confirmed;
use super::ARMS_AFTER;

static NEXT_SHEET: AtomicU64 = AtomicU64::new(0);

thread_local! {
    // The open sheet's "Allow", greyed until it is armed or the sheet ends. AppKit's objects stay on the main thread, so it waits here.
    static UNARMED: RefCell<Option<(u64, Retained<NSButton>)>> = const { RefCell::new(None) };
}

// Takes the sheet's "Allow" back from where it waits, on the main thread; `None` once it was armed, or when another sheet's is there.
fn unarmed(sheet: u64) -> Option<Retained<NSButton>> {
    UNARMED.with(|unarmed| {
        let mut unarmed = unarmed.borrow_mut();
        if unarmed.as_ref().is_some_and(|(of, _)| *of == sheet) { unarmed.take().map(|(_, allow)| allow) } else { None }
    })
}

/// Shows `confirmation` on the window and waits for the person's answer: their yes, their no, or a sheet that closed or never showed.
pub fn confirm(handle: &AppHandle, confirmation: &Confirmation) -> Confirm {
    let (sender, receiver) = mpsc::channel::<(NSModalResponse, Duration)>();
    let words = confirmation.clone();
    let sheet = NEXT_SHEET.fetch_add(1, Ordering::Relaxed);
    let shown = super::on_window(handle, move |main, window| {
        let alert = NSAlert::new(main);
        alert.setAlertStyle(NSAlertStyle::Warning);
        alert.setMessageText(&NSString::from_str(&words.title));
        alert.setInformativeText(&NSString::from_str(&words.lines.join("\n")));
        // The first button is the default, so Return answers "Don't Allow". "Allow" has no key, never holds the keyboard's focus (so
        // Space and Tab don't reach it), and starts greyed: a click or key on its way when the page raised the sheet can't answer it.
        alert.addButtonWithTitle(&NSString::from_str(&words.dont));
        let allow = alert.addButtonWithTitle(&NSString::from_str(&words.allow));
        super::start_unarmed(&allow);
        UNARMED.with(|unarmed| unarmed.replace(Some((sheet, allow))));
        // The handler keeps the alert until the sheet ends, and AppKit drops the handler once it has run.
        let kept = alert.clone();
        let since = Instant::now();
        let answered = RcBlock::new(move |response: NSModalResponse| {
            let _ = &kept;
            drop(unarmed(sheet));
            let _ = sender.send((response, since.elapsed()));
        });
        alert.beginSheetModalForWindow_completionHandler(window, Some(&answered));
    });
    if !shown {
        return Confirm::Closed;
    }
    // This wait starts after the sheet did, so "Allow" takes a click no sooner than `answer` counts one.
    match receiver.recv_timeout(ARMS_AFTER) {
        Ok(answered) => return answer(Some(answered)),
        Err(RecvTimeoutError::Disconnected) => return Confirm::Closed,
        Err(RecvTimeoutError::Timeout) => {}
    }
    // If the main thread can't be reached, "Allow" stays greyed, and "Don't Allow" still answers.
    let _ = super::on_main(handle, move |_| {
        if let Some(allow) = unarmed(sheet) {
            allow.setEnabled(true);
        }
        Some(())
    });
    answer(receiver.recv().ok())
}

// Only the second button, "Allow", is a yes, and only after the sheet was up for `ARMS_AFTER`; the first is a No; anything else, an earlier
// yes, or a sheet that ended without a response, is neither.
fn answer(answered: Option<(NSModalResponse, Duration)>) -> Confirm {
    match answered {
        Some((response, shown_for)) if response == NSAlertSecondButtonReturn && super::counts(shown_for) => Confirm::Yes(Confirmed::by_the_person()),
        Some((response, _)) if response == NSAlertFirstButtonReturn => Confirm::No,
        _ => Confirm::Closed,
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use objc2_app_kit::{
        NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSAlertThirdButtonReturn, NSModalResponseAbort, NSModalResponseCancel, NSModalResponseOK,
    };

    use super::super::ARMS_AFTER;
    use super::answer;
    use crate::hands::commands::Confirm;

    #[test]
    fn only_allow_is_a_yes() {
        let minute = Duration::from_secs(60);
        assert!(matches!(answer(Some((NSAlertSecondButtonReturn, minute))), Confirm::Yes(_)));
        assert!(matches!(answer(Some((NSAlertFirstButtonReturn, minute))), Confirm::No));
        for response in [NSAlertThirdButtonReturn, NSModalResponseAbort, NSModalResponseCancel, NSModalResponseOK, -1, 0, 1002] {
            assert!(matches!(answer(Some((response, minute))), Confirm::Closed), "{response}");
        }
        assert!(matches!(answer(None), Confirm::Closed), "a sheet whose answer never came");
    }

    #[test]
    fn a_yes_counts_only_once_the_sheet_was_up_a_second() {
        assert_eq!(ARMS_AFTER, Duration::from_secs(1));
        for early in [Duration::ZERO, Duration::from_millis(200), ARMS_AFTER - Duration::from_millis(1)] {
            assert!(matches!(answer(Some((NSAlertSecondButtonReturn, early))), Confirm::Closed), "{early:?}: not a yes, and not a No either");
            assert!(matches!(answer(Some((NSAlertFirstButtonReturn, early))), Confirm::No), "{early:?}: a No counts at once");
        }
        assert!(matches!(answer(Some((NSAlertSecondButtonReturn, ARMS_AFTER))), Confirm::Yes(_)));
    }
}
