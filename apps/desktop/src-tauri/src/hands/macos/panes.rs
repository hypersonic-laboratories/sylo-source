//! The panes of System Settings the page may open: a closed list of fixed addresses, opened with `/usr/bin/open` and no shell. The page names
//! a pane; it never gives an address.

use std::process::Command;
use std::thread;

use super::super::commands::Pane;

/// The pane's address in System Settings: its Privacy & Security page, at the pane's own anchor.
pub const fn url(pane: Pane) -> &'static str {
    match pane {
        Pane::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        Pane::ScreenRecording => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        Pane::FullDiskAccess => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        Pane::Calendars => "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
        Pane::Contacts => "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts",
        Pane::FilesAndFolders => "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    }
}

/// Opens the pane. `open` exits once System Settings has the address, and a thread waits for it so it leaves no zombie.
pub fn open(pane: Pane) -> bool {
    match Command::new("/usr/bin/open").arg(url(pane)).spawn() {
        Ok(mut opener) => {
            thread::spawn(move || opener.wait());
            true
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::url;
    use crate::hands::commands::Pane;

    #[test]
    fn settings_urls_are_fixed() {
        let anchors = ["Accessibility", "ScreenCapture", "AllFiles", "Calendars", "Contacts", "FilesAndFolders"];
        assert_eq!(Pane::ALL.len(), anchors.len());
        for (pane, anchor) in Pane::ALL.into_iter().zip(anchors) {
            assert_eq!(url(pane), format!("x-apple.systempreferences:com.apple.preference.security?Privacy_{anchor}"), "{pane:?}");
            assert_eq!(Pane::from_name(pane.name()), Some(pane));
        }
        // The page names a pane, never an address or anything near one.
        for name in ["", "Accessibility", "privacy_accessibility", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility", "general"] {
            assert_eq!(Pane::from_name(name), None, "{name}");
        }
    }
}
