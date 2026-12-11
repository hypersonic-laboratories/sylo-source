//! The host's native confirmation on a PC, as `macos/confirm.rs` is a Mac's sheet: the home's task dialog (`home::commands::dialog`), owned by the
//! window. Its words come from `commands::describe` and copy/en.json, never from the page; its default is the refusing button, which Return answers,
//! and its yes takes a click only once it has been up for a second. Only that yes makes `Confirmed`. With no window to own it, nothing shows.

use tauri::{AppHandle, Manager};

use super::super::commands::{Confirm, Confirmation};
use super::super::limits::Answer;
use super::super::store::Confirmed;
use crate::home::commands::dialog;

/// Shows `confirmation` on the window and waits for the person's answer: their yes, their no, or a dialog that closed or never showed.
pub fn confirm(app: Option<&AppHandle>, confirmation: &Confirmation) -> Confirm {
    let Some(window) = app.and_then(|app| app.get_webview_window("main")).and_then(|window| window.hwnd().ok()) else {
        return Confirm::Closed;
    };
    confirmed(dialog::ask(Some(window.0 as usize), confirmation))
}

/// The dialog's answer as the host takes it: only its yes is the person's.
fn confirmed(answer: Answer) -> Confirm {
    match answer {
        Answer::Yes => Confirm::Yes(Confirmed::by_the_person()),
        Answer::No => Confirm::No,
        Answer::Closed => Confirm::Closed,
    }
}

#[cfg(test)]
mod tests {
    use super::{Answer, Confirm, confirm, confirmed};
    use crate::hands::commands::Confirmation;

    #[test]
    fn only_the_dialogs_yes_is_a_yes_and_with_no_window_nothing_shows() {
        assert!(matches!(confirmed(Answer::Yes), Confirm::Yes(_)));
        assert!(matches!(confirmed(Answer::No), Confirm::No));
        assert!(matches!(confirmed(Answer::Closed), Confirm::Closed));
        let words = Confirmation { title: String::from("Allow?"), lines: Vec::new(), allow: String::from("Allow"), dont: String::from("Don't Allow") };
        assert!(matches!(confirm(None, &words), Confirm::Closed));
    }
}
